"""
Camera readers for the YOLO worker.

Each camera gets one thread that reads its SUBSTREAM with PyAV (FFmpeg) and
keeps only the latest decoded frame. To make hundreds of cameras affordable
on one server, a reader normally decodes KEYFRAMES ONLY: other packets are
dropped before the decoder, so a camera with a 2 s keyframe interval costs
one small decode every 2 s. While a camera is being verified after a hit, its
reader switches to full decoding (starting at the next keyframe, so frames
are never corrupt) and back again afterwards.

The old worker read the HD main stream with OpenCV and slept 1.5 s between
reads, so every camera was fully decoded in HD on the CPU and frames piled up
in OpenCV's buffer (stale frames, late alerts).
"""
from __future__ import annotations

import logging
import os
import re
import threading
import time
from dataclasses import dataclass

import av
import numpy as np

LOG = logging.getLogger("yolo.streams")

OPEN_TIMEOUT_S = float(os.environ.get("YOLO_OPEN_TIMEOUT_SECONDS", "8"))
READ_TIMEOUT_S = float(os.environ.get("YOLO_READ_TIMEOUT_SECONDS", "10"))
# Width frames are scaled to before detection. YOLO resizes to 640 anyway.
FRAME_WIDTH = int(os.environ.get("YOLO_FRAME_WIDTH", "640"))
# "cuda" to decode on the GPU (NVDEC). Empty = CPU; keyframe-only decoding
# of substreams is cheap enough on CPU for hundreds of cameras.
HWACCEL = os.environ.get("YOLO_HWACCEL", "").strip() or None
USE_SUBSTREAM = os.environ.get("YOLO_USE_SUBSTREAM", "1") != "0"
RETRY_MIN_S = 2.0
RETRY_MAX_S = 60.0


def substream_url(rtsp: str) -> str:
    """Substream of a camera when the URL follows a known vendor pattern.

    Hikvision: /Streaming/Channels/N01 -> N02 (also /ISAPI/Streaming/channels/)
    Dahua:     /cam/realmonitor?...subtype=0 -> subtype=1
    Axis:      /axis-media/media.amp -> ...resolution=640x360
    Anything else is returned unchanged.
    """
    if not rtsp:
        return rtsp
    hik = re.sub(r"(/Streaming/Channels/\d+?)01(?=\b|$|\?)", r"\g<1>02", rtsp, flags=re.I)
    if hik != rtsp:
        return hik
    if re.search(r"/cam/realmonitor", rtsp, re.I):
        if re.search(r"subtype=\d", rtsp, re.I):
            return re.sub(r"subtype=\d", "subtype=1", rtsp, flags=re.I)
        return rtsp + ("&" if "?" in rtsp else "?") + "subtype=1"
    if re.search(r"/axis-media/media\.amp", rtsp, re.I) and not re.search(r"[?&]resolution=", rtsp, re.I):
        return rtsp + ("&" if "?" in rtsp else "?") + "resolution=640x360"
    return rtsp


@dataclass
class Frame:
    image: np.ndarray  # BGR uint8, like OpenCV
    seq: int
    ts: float  # time.time() when decoded


class CameraReader(threading.Thread):
    """Reads one camera continuously; `latest()` returns the newest frame."""

    def __init__(self, cam_id: str, url: str, *, use_substream: bool = USE_SUBSTREAM):
        super().__init__(daemon=True, name=f"reader:{cam_id}")
        self.cam_id = cam_id
        self.main_url = url
        self.url = substream_url(url) if use_substream else url
        self._lock = threading.Lock()
        self._frame: Frame | None = None
        self._seq = 0
        self._stop = threading.Event()
        self._full_until = 0.0  # decode every frame until this time
        self._tried_main = False
        self.connected = False
        self.last_error = ""

    # -- API used by the detector thread --------------------------------------

    def latest(self) -> Frame | None:
        with self._lock:
            return self._frame

    def decode_all_frames_for(self, seconds: float) -> None:
        """Decode every frame (not only keyframes) for a while, e.g. to verify a hit."""
        self._full_until = max(self._full_until, time.time() + seconds)

    def stop(self) -> None:
        self._stop.set()

    # -- reader thread ---------------------------------------------------------

    def run(self) -> None:
        delay = RETRY_MIN_S
        while not self._stop.is_set():
            try:
                self._read()
                delay = RETRY_MIN_S
            except Exception as e:  # noqa: BLE001 - any failure means reconnect
                self.last_error = str(e) or type(e).__name__
                LOG.warning("%s: %s", self.cam_id, self.last_error)
                # The substream guess may be wrong for this device: fall back
                # to the URL as configured once.
                if self.url != self.main_url and not self._tried_main and self._seq == 0:
                    LOG.info("%s: substream failed, using configured stream", self.cam_id)
                    self.url = self.main_url
                    self._tried_main = True
                    continue
            self.connected = False
            if self._stop.wait(delay):
                break
            delay = min(delay * 2, RETRY_MAX_S)

    def _open(self):
        kwargs = {"timeout": (OPEN_TIMEOUT_S, READ_TIMEOUT_S)}
        if self.url.lower().startswith("rtsp"):
            kwargs["options"] = {"rtsp_transport": "tcp", "fflags": "nobuffer", "flags": "low_delay"}
        if HWACCEL:
            from av.codec.hwaccel import HWAccel
            kwargs["hwaccel"] = HWAccel(HWACCEL, allow_software_fallback=True)
        return av.open(self.url, **kwargs)

    def _read(self) -> None:
        container = self._open()
        try:
            stream = container.streams.video[0]
            # Slice threading only: frame threading holds frames back until
            # more packets arrive, which in keyframe-only mode means seconds.
            stream.codec_context.thread_type = "SLICE"
            self.connected = True
            self.last_error = ""
            # After keyframe-only mode the decoder lacks reference frames, so
            # full decoding (re)starts at a keyframe.
            synced = False
            for packet in container.demux(stream):
                if self._stop.is_set():
                    return
                if packet.size == 0:
                    continue
                full = time.time() < self._full_until
                if not packet.is_keyframe:
                    if not full or not synced:
                        continue
                synced = full
                for frame in packet.decode():
                    if full and not frame.key_frame and not self._due():
                        continue  # decoded for references only
                    self._publish(frame)
            raise ConnectionError("stream ended")
        finally:
            container.close()

    def _due(self) -> bool:
        """In full-decode mode, convert at most ~5 frames/s to numpy."""
        last = self._frame
        return last is None or time.time() - last.ts >= 0.2

    def _publish(self, frame: "av.VideoFrame") -> None:
        width = min(FRAME_WIDTH, frame.width) // 2 * 2
        height = max(2, round(frame.height * width / frame.width) // 2 * 2)
        image = frame.to_ndarray(width=width, height=height, format="bgr24")
        with self._lock:
            self._seq += 1
            self._frame = Frame(image=image, seq=self._seq, ts=time.time())

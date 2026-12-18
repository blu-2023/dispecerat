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
from collections import deque
from dataclasses import dataclass
from pathlib import Path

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
# Event clips: the reader keeps the last CLIP_PRE seconds of packets (not
# decoded, ~0.3 MB per camera on a 512 kbit/s substream), so a clip starts a
# few seconds BEFORE the detection. Clips are remuxed, never re-encoded.
CLIP_PRE_S = float(os.environ.get("YOLO_CLIP_PRE_SECONDS", "5"))
CLIP_TOTAL_S = float(os.environ.get("YOLO_CLIP_SECONDS", "30"))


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
        # (stream time s, packet, pts, dts) of the last CLIP_PRE seconds, from a keyframe
        self._buffer: deque = deque()
        self._clip_lock = threading.Lock()
        self._clip_request: tuple[str, float] | None = None
        self._clip: dict | None = None
        self.last_packet_at = 0.0  # time.time() of the last packet received

    # -- API used by the detector thread --------------------------------------

    def latest(self) -> Frame | None:
        with self._lock:
            return self._frame

    def decode_all_frames_for(self, seconds: float) -> None:
        """Decode every frame (not only keyframes) for a while, e.g. to verify a hit."""
        self._full_until = max(self._full_until, time.time() + seconds)

    def start_clip(self, path: str, seconds: float = CLIP_TOTAL_S) -> str:
        """Record a clip that starts CLIP_PRE seconds in the past. Returns the
        clip's final path; while recording, the file is `<path>.part`.
        If a clip is already being recorded, returns that one's path."""
        with self._clip_lock:
            if self._clip is not None:
                return self._clip["path"]
            if self._clip_request is not None:
                return self._clip_request[0]
            self._clip_request = (path, seconds)
            return path

    def cancel_clip(self, path: str) -> None:
        """Stop and delete a clip (e.g. the detection was not confirmed)."""
        with self._clip_lock:
            if self._clip_request and self._clip_request[0] == path:
                self._clip_request = None
            if self._clip and self._clip["path"] == path:
                self._clip["cancel"] = True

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
            self._buffer.clear()
            for packet in container.demux(stream):
                if self._stop.is_set():
                    return
                if packet.size == 0:
                    continue
                self.last_packet_at = time.time()
                self._record(stream, packet)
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
            self._finish_clip()  # a clip can't continue across reconnects
            container.close()

    # -- clips ------------------------------------------------------------------

    def _record(self, stream, packet) -> None:
        if packet.pts is None:
            return
        t = float(packet.pts * packet.time_base)
        self._buffer.append((t, packet, packet.pts, packet.dts))
        # Keep at least CLIP_PRE seconds, starting at a keyframe.
        while len(self._buffer) > 1:
            # drop the head only if the next keyframe still leaves CLIP_PRE seconds
            idx = next((i for i in range(1, len(self._buffer)) if self._buffer[i][1].is_keyframe), None)
            if idx is None or t - self._buffer[idx][0] < CLIP_PRE_S:
                break
            for _ in range(idx):
                self._buffer.popleft()
        with self._clip_lock:
            req, self._clip_request = self._clip_request, None
            clip = self._clip
        if req is not None and clip is None:
            clip = self._open_clip(stream, *req, now_t=t)
        if clip is None:
            return
        if clip.get("cancel"):
            self._finish_clip()
            return
        if not clip["started"]:
            # first write: the buffered packets from the keyframe CLIP_PRE s before now
            start = 0
            for i, (bt, bp, _, _) in enumerate(self._buffer):
                if bp.is_keyframe and bt <= t - CLIP_PRE_S:
                    start = i
            for item in list(self._buffer)[start:]:
                self._write(clip, item)
            clip["started"] = True
        else:
            self._write(clip, self._buffer[-1])
        if t >= clip["end_t"]:
            self._finish_clip()

    def _open_clip(self, stream, path: str, seconds: float, now_t: float) -> dict | None:
        try:
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            out = av.open(path + ".part", "w", format="mp4")
            ostream = out.add_stream_from_template(stream)
        except Exception as e:  # noqa: BLE001
            LOG.warning("%s: cannot start clip %s: %s", self.cam_id, path, e)
            return None
        clip = {"path": path, "out": out, "stream": ostream, "offset": None, "last_dts": None,
                "end_t": now_t - CLIP_PRE_S + seconds, "started": False, "cancel": False, "packets": 0}
        with self._clip_lock:
            self._clip = clip
        LOG.info("%s: recording clip %s", self.cam_id, Path(path).name)
        return clip

    def _write(self, clip: dict, item) -> None:
        _t, packet, pts, dts = item
        if clip["offset"] is None:
            if not packet.is_keyframe:
                return  # a clip must start on a keyframe
            clip["offset"] = dts if dts is not None else pts
        off = clip["offset"]
        new_dts = (dts if dts is not None else pts) - off
        if clip["last_dts"] is not None and new_dts <= clip["last_dts"]:
            return  # non-monotonic timestamps (camera glitch): skip
        clip["last_dts"] = new_dts
        in_stream = packet.stream
        packet.stream = clip["stream"]
        packet.pts = pts - off
        packet.dts = new_dts
        try:
            clip["out"].mux(packet)
            clip["packets"] += 1
        except Exception as e:  # noqa: BLE001
            LOG.warning("%s: clip mux error: %s", self.cam_id, e)
        finally:
            # the same packet is still decoded / may be written to a later clip
            packet.stream = in_stream
            packet.pts, packet.dts = pts, dts

    def _finish_clip(self) -> None:
        with self._clip_lock:
            clip, self._clip = self._clip, None
        if clip is None:
            return
        part = clip["path"] + ".part"
        try:
            clip["out"].close()
        except Exception as e:  # noqa: BLE001
            LOG.warning("%s: clip close error: %s", self.cam_id, e)
        try:
            if clip["cancel"] or clip["packets"] == 0:
                os.remove(part)
                LOG.info("%s: clip %s discarded", self.cam_id, Path(clip["path"]).name)
            else:
                os.replace(part, clip["path"])
                LOG.info("%s: clip %s saved (%d packets)", self.cam_id, Path(clip["path"]).name, clip["packets"])
        except OSError as e:
            LOG.warning("%s: clip finalize error: %s", self.cam_id, e)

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

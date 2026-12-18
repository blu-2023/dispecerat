"""Camera control over HTTP: PTZ presets, continuous moves and audio talk-down.

Supported APIs:
  * Hikvision ISAPI  (/ISAPI/PTZCtrl, /ISAPI/System/TwoWayAudio)
  * Dahua CGI        (/cgi-bin/ptz.cgi, /cgi-bin/audio.cgi)
  * Axis VAPIX       (/axis-cgi/com/ptz.cgi, /axis-cgi/audio/transmit.cgi)
    (Axis network horns such as the C1310/C1410 use the same audio endpoint.)

The device address and login come from the camera's RTSP URL
(rtsp://user:pass@host:554/...), unless the camera config gives an explicit
``http://user:pass@host:port`` URL (e.g. for a horn that has no video).

Speeds are normalized: pan/tilt/zoom in -1..1, positive = right / up / zoom in.
Everything here is blocking; callers run it in a thread.
"""
from __future__ import annotations

import io
import logging
import time
from dataclasses import dataclass
from urllib.parse import unquote, urlsplit

import numpy as np
import requests
from requests.auth import HTTPBasicAuth, HTTPDigestAuth

LOG = logging.getLogger("devices")

VENDORS = ("hikvision", "dahua", "axis")
AUDIO_RATE = 8000  # G.711, 8 kHz mono — what camera speakers accept


def guess_vendor(rtsp_url: str | None) -> str | None:
    """Recognise the vendor from the usual RTSP paths."""
    u = (rtsp_url or "").lower()
    if "/streaming/channels" in u or "/isapi" in u:
        return "hikvision"
    if "/cam/realmonitor" in u:
        return "dahua"
    if "axis-media" in u or "/axis-cgi" in u:
        return "axis"
    return None


@dataclass
class DeviceInfo:
    vendor: str
    host: str
    port: int
    user: str
    password: str
    channel: int = 1
    scheme: str = "http"

    @property
    def base(self) -> str:
        return f"{self.scheme}://{self.host}:{self.port}"


def device_from_camera(cam: dict, url: str | None = None, vendor: str | None = None) -> DeviceInfo | None:
    """Build the HTTP address of a camera (or of the explicit ``url``)."""
    vendor = (vendor or cam.get("vendor") or guess_vendor(cam.get("rtspUrl")) or "").lower()
    if vendor not in VENDORS:
        return None
    src = url or cam.get("rtspUrl") or ""
    parts = urlsplit(src)
    if not parts.hostname:
        return None
    scheme = "https" if parts.scheme == "https" else "http"
    if url:
        port = parts.port or (443 if scheme == "https" else 80)
    else:
        port = int(cam.get("httpPort") or 80)
    return DeviceInfo(
        vendor=vendor,
        host=parts.hostname,
        port=port,
        user=unquote(parts.username or ""),
        password=unquote(parts.password or ""),
        channel=int(cam.get("ptzChannel") or 1),
        scheme=scheme,
    )


class PacedBody:
    """Request body that sends audio at real-time speed (cameras play what
    they receive and drop what overflows their buffer)."""

    def __init__(self, data: bytes, bytes_per_sec: int, chunk: int = 800, lead: float = 0.5):
        self.data, self.rate, self.chunk, self.lead = data, bytes_per_sec, chunk, lead

    def __len__(self) -> int:
        return len(self.data)

    def __iter__(self):
        start = time.monotonic()
        for i in range(0, len(self.data), self.chunk):
            due = start + i / self.rate - self.lead
            wait = due - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            yield self.data[i:i + self.chunk]


class Device:
    """One camera or horn. Keeps one HTTP session, so Digest auth is
    negotiated once and later requests (and audio bodies) go out pre-signed."""

    def __init__(self, info: DeviceInfo, timeout: float = 4.0):
        self.info = info
        self.timeout = timeout
        self.s = requests.Session()
        self.s.auth = HTTPDigestAuth(info.user, info.password)
        self._basic_tried = False

    # -- HTTP ----------------------------------------------------------------

    def _req(self, method: str, path: str, **kw) -> requests.Response:
        kw.setdefault("timeout", self.timeout)
        r = self.s.request(method, self.info.base + path, **kw)
        if r.status_code == 401 and not self._basic_tried \
                and "basic" in r.headers.get("www-authenticate", "").lower() \
                and "digest" not in r.headers.get("www-authenticate", "").lower():
            self._basic_tried = True
            self.s.auth = HTTPBasicAuth(self.info.user, self.info.password)
            r = self.s.request(method, self.info.base + path, **kw)
        if r.status_code >= 400:
            raise RuntimeError(f"{self.info.vendor} {method} {path} → HTTP {r.status_code}: {r.text[:200]}")
        return r

    # -- PTZ -----------------------------------------------------------------

    def goto_preset(self, preset: int) -> None:
        v, ch = self.info.vendor, self.info.channel
        if v == "hikvision":
            self._req("PUT", f"/ISAPI/PTZCtrl/channels/{ch}/presets/{int(preset)}/goto")
        elif v == "dahua":
            self._req("GET", f"/cgi-bin/ptz.cgi?action=start&channel={ch}&code=GotoPreset"
                             f"&arg1=0&arg2={int(preset)}&arg3=0")
        elif v == "axis":
            self._req("GET", f"/axis-cgi/com/ptz.cgi?camera={ch}&gotoserverpresetno={int(preset)}")

    def move(self, pan: float, tilt: float, zoom: float = 0.0) -> None:
        """Continuous move; speeds -1..1. (0, 0, 0) stops."""
        pan, tilt, zoom = (max(-1.0, min(1.0, float(x))) for x in (pan, tilt, zoom))
        v, ch = self.info.vendor, self.info.channel
        if v == "hikvision":
            body = (f"<PTZData><pan>{round(pan * 100)}</pan><tilt>{round(tilt * 100)}</tilt>"
                    f"<zoom>{round(zoom * 100)}</zoom></PTZData>")
            self._req("PUT", f"/ISAPI/PTZCtrl/channels/{ch}/continuous", data=body,
                      headers={"Content-Type": "application/xml"})
        elif v == "dahua":
            if pan == 0 and tilt == 0 and zoom == 0:
                self._req("GET", f"/cgi-bin/ptz.cgi?action=stopMove&channel={ch}")
                return
            # Speeds -8..8; arg4 = safety timeout (s) in case the stop is lost.
            self._req("GET", f"/cgi-bin/ptz.cgi?action=moveContinuously&channel={ch}&code=Continuously"
                             f"&arg1={round(pan * 8)}&arg2={round(tilt * 8)}&arg3={round(zoom * 8)}&arg4=5")
        elif v == "axis":
            self._req("GET", f"/axis-cgi/com/ptz.cgi?camera={ch}"
                             f"&continuouspantiltmove={round(pan * 100)},{round(tilt * 100)}"
                             f"&continuouszoommove={round(zoom * 100)}")

    def stop(self) -> None:
        self.move(0, 0, 0)

    # -- audio ---------------------------------------------------------------

    def play_audio(self, pcm16: np.ndarray) -> None:
        """Play 8 kHz mono int16 samples on the device speaker."""
        v, ch = self.info.vendor, self.info.channel
        if v == "hikvision":
            # The camera says which G.711 flavour its two-way audio uses.
            codec = "G.711ulaw"
            try:
                info = self._req("GET", f"/ISAPI/System/TwoWayAudio/channels/{ch}").text
                if "G.711alaw" in info:
                    codec = "G.711alaw"
            except Exception as e:  # noqa: BLE001
                LOG.debug("two-way audio info: %s", e)
            data = encode_g711(pcm16, "alaw" if codec == "G.711alaw" else "ulaw")
            self._req("PUT", f"/ISAPI/System/TwoWayAudio/channels/{ch}/open")
            try:
                self._req("PUT", f"/ISAPI/System/TwoWayAudio/channels/{ch}/audioData",
                          data=PacedBody(data, AUDIO_RATE),
                          headers={"Content-Type": "application/octet-stream"},
                          timeout=len(data) / AUDIO_RATE + 10)
            finally:
                try:
                    self._req("PUT", f"/ISAPI/System/TwoWayAudio/channels/{ch}/close")
                except Exception:  # noqa: BLE001
                    pass
        elif v == "dahua":
            data = encode_g711(pcm16, "alaw")
            self._req("POST", f"/cgi-bin/audio.cgi?action=postAudio&httptype=singlepart&channel={ch}",
                      data=PacedBody(data, AUDIO_RATE),
                      headers={"Content-Type": "Audio/G.711A"},
                      timeout=len(data) / AUDIO_RATE + 10)
        elif v == "axis":
            data = encode_g711(pcm16, "ulaw")
            self._req("POST", "/axis-cgi/audio/transmit.cgi",
                      data=PacedBody(data, AUDIO_RATE),
                      headers={"Content-Type": "audio/basic"},
                      timeout=len(data) / AUDIO_RATE + 10)


# -- audio helpers ------------------------------------------------------------

def encode_g711(pcm16: np.ndarray, law: str) -> bytes:
    """int16 → G.711 µ-law or A-law bytes (ITU-T G.711)."""
    x = pcm16.astype(np.int32)
    if law == "ulaw":
        BIAS, CLIP = 0x84, 32635
        sign = np.where(x < 0, 0x80, 0)
        mag = np.minimum(np.abs(x), CLIP) + BIAS
        exp = np.floor(np.log2(mag)).astype(np.int32) - 7
        exp = np.clip(exp, 0, 7)
        mant = (mag >> (exp + 3)) & 0x0F
        return (~(sign | (exp << 4) | mant) & 0xFF).astype(np.uint8).tobytes()
    if law == "alaw":
        sign = np.where(x >= 0, 0x80, 0)
        mag = np.minimum(np.where(x < 0, -x - 1, x), 32767) >> 3  # 13-bit magnitude
        exp = np.where(mag >= 32, np.floor(np.log2(np.maximum(mag, 1))).astype(np.int32) - 4, 0)
        exp = np.clip(exp, 0, 7)
        mant = np.where(exp == 0, mag >> 1, mag >> exp) & 0x0F
        return ((sign | (exp << 4) | mant) ^ 0x55).astype(np.uint8).tobytes()
    raise ValueError(law)


def load_audio(data: bytes) -> np.ndarray:
    """Any audio file PyAV can read (mp3, wav, ogg, m4a…) → 8 kHz mono int16."""
    import av  # local import: tests that don't need audio skip PyAV
    out = []
    with av.open(io.BytesIO(data)) as c:
        stream = next(s for s in c.streams if s.type == "audio")
        rs = av.AudioResampler(format="s16", layout="mono", rate=AUDIO_RATE)
        for frame in c.decode(stream):
            for f in rs.resample(frame):
                out.append(f.to_ndarray().reshape(-1))
        for f in rs.resample(None):
            out.append(f.to_ndarray().reshape(-1))
    return np.concatenate(out).astype(np.int16) if out else np.zeros(0, np.int16)


def default_warning(seconds: float = 6.0) -> np.ndarray:
    """Two-tone warning siren, used until a recorded message is uploaded."""
    t = np.arange(int(seconds * AUDIO_RATE)) / AUDIO_RATE
    freq = np.where((t * 2).astype(int) % 2 == 0, 960.0, 770.0)
    phase = 2 * np.pi * np.cumsum(freq) / AUDIO_RATE
    return (np.sin(phase) * 0.6 * 32767).astype(np.int16)

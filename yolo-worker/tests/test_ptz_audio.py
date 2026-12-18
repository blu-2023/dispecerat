"""PTZ tracking, camera HTTP commands and talk-down audio (no real cameras)."""
import io
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import av
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import detector as D  # noqa: E402
import devices as V  # noqa: E402
from responder import Responder  # noqa: E402
from test_detector import FakeReader, _Result  # noqa: E402


# --- G.711 -----------------------------------------------------------------------

@pytest.mark.parametrize("law,codec", [("ulaw", "pcm_mulaw"), ("alaw", "pcm_alaw")])
def test_g711_matches_ffmpeg_decoder(law, codec):
    x = (np.sin(np.linspace(0, 200, 8000)) * 20000).astype(np.int16)
    x[:5] = [0, 1, -1, 32767, -32768]
    data = V.encode_g711(x, law)
    assert len(data) == len(x)
    ctx = av.CodecContext.create(codec, "r")
    ctx.sample_rate, ctx.layout = 8000, "mono"
    out = np.concatenate([f.to_ndarray().reshape(-1) for f in ctx.decode(av.Packet(data))]).astype(int)
    err = np.abs(out - x.astype(int))
    # G.711 keeps ~13 bits: error stays within one quantisation step (≤ ~3 %)
    assert np.all(err <= np.maximum(16, np.abs(x.astype(int)) * 0.07))


def test_load_audio_resamples_to_8k_mono():
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(44100)
        w.writeframes((np.random.default_rng(1).integers(-9000, 9000, 44100 * 2 * 2)).astype("<i2").tobytes())
    pcm = V.load_audio(buf.getvalue())
    assert pcm.dtype == np.int16 and abs(len(pcm) - 16000) < 400


# --- devices: fake Hikvision / Dahua / Axis ---------------------------------------------

class FakeCam(BaseHTTPRequestHandler):
    log: list = []
    auth = "digest"

    def _handle(self, method):
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        a = self.headers.get("authorization") or ""
        if self.auth == "digest" and not a.startswith("Digest "):
            self.send_response(401)
            self.send_header("WWW-Authenticate", 'Digest realm="cam", nonce="abc", qop="auth"')
            self.send_header("content-length", "0")
            self.end_headers()
            return
        if self.auth == "basic" and not a.startswith("Basic "):
            self.send_response(401)
            self.send_header("WWW-Authenticate", 'Basic realm="cam"')
            self.send_header("content-length", "0")
            self.end_headers()
            return
        FakeCam.log.append((method, self.path, self.headers.get("content-type"), body, time.monotonic()))
        out = b"<TwoWayAudioChannel><audioCompressionType>G.711alaw</audioCompressionType></TwoWayAudioChannel>" \
            if self.path.endswith("TwoWayAudio/channels/1") else b"OK"
        self.send_response(200)
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def do_GET(self): self._handle("GET")
    def do_PUT(self): self._handle("PUT")
    def do_POST(self): self._handle("POST")
    def log_message(self, *a): pass


@pytest.fixture
def fake_cam():
    FakeCam.log = []
    srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeCam)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv
    srv.shutdown()


def cam(vendor_path, port, **kw):
    return {"id": "c", "rtspUrl": f"rtsp://admin:p%40ss@127.0.0.1:554{vendor_path}", "httpPort": port, **kw}


def test_vendor_and_address_from_rtsp_url():
    i = V.device_from_camera(cam("/Streaming/Channels/101", 8080))
    assert (i.vendor, i.host, i.port, i.user, i.password) == ("hikvision", "127.0.0.1", 8080, "admin", "p@ss")
    assert V.device_from_camera(cam("/cam/realmonitor?channel=1", 80)).vendor == "dahua"
    assert V.device_from_camera(cam("/axis-media/media.amp", 80)).vendor == "axis"
    assert V.device_from_camera(cam("/live", 80)) is None  # unknown and not chosen
    assert V.device_from_camera(cam("/live", 80, vendor="Dahua")).vendor == "dahua"
    horn = V.device_from_camera(cam("/live", 80), url="http://u:x@10.0.0.9:8081", vendor="axis")
    assert (horn.host, horn.port, horn.user) == ("10.0.0.9", 8081, "u")


def test_hikvision_commands(fake_cam):
    FakeCam.auth = "digest"
    d = V.Device(V.device_from_camera(cam("/Streaming/Channels/101", fake_cam.server_port)))
    d.goto_preset(3)
    d.move(0.5, -0.25, 0)
    d.stop()
    t0 = time.monotonic()
    d.play_audio(np.zeros(8000 * 2, np.int16))  # 2 s
    took = time.monotonic() - t0
    paths = [(m, p) for m, p, *_ in FakeCam.log]
    assert ("PUT", "/ISAPI/PTZCtrl/channels/1/presets/3/goto") in paths
    moves = [b for m, p, _, b, _ in FakeCam.log if p.endswith("/continuous")]
    assert moves[0] == b"<PTZData><pan>50</pan><tilt>-25</tilt><zoom>0</zoom></PTZData>"
    assert moves[1] == b"<PTZData><pan>0</pan><tilt>0</tilt><zoom>0</zoom></PTZData>"
    audio = [x for x in FakeCam.log if x[1].endswith("/audioData")][0]
    assert len(audio[3]) == 16000
    assert audio[3][:1] == bytes([0xD5])  # A-law silence: the camera asked for G.711alaw
    assert paths.index(("PUT", "/ISAPI/System/TwoWayAudio/channels/1/open")) \
        < paths.index(("PUT", "/ISAPI/System/TwoWayAudio/channels/1/audioData")) \
        < paths.index(("PUT", "/ISAPI/System/TwoWayAudio/channels/1/close"))
    assert took >= 1.3  # sent at real-time speed, not all at once


def test_dahua_and_axis_commands(fake_cam):
    FakeCam.auth = "digest"
    d = V.Device(V.device_from_camera(cam("/cam/realmonitor?channel=1", fake_cam.server_port)))
    d.goto_preset(2)
    d.move(-1, 0.5, 0)
    d.stop()
    d.play_audio(np.zeros(800, np.int16))
    FakeCam.auth = "basic"
    a = V.Device(V.device_from_camera(cam("/axis-media/media.amp", fake_cam.server_port)))
    a.goto_preset(4)
    a.move(0.3, 0.3, 0.3)
    a.play_audio(np.zeros(800, np.int16))
    paths = [p for _, p, *_ in FakeCam.log]
    assert "/cgi-bin/ptz.cgi?action=start&channel=1&code=GotoPreset&arg1=0&arg2=2&arg3=0" in paths
    assert "/cgi-bin/ptz.cgi?action=moveContinuously&channel=1&code=Continuously&arg1=-8&arg2=4&arg3=0&arg4=5" in paths
    assert "/cgi-bin/ptz.cgi?action=stopMove&channel=1" in paths
    dahua_audio = [x for x in FakeCam.log if x[1].startswith("/cgi-bin/audio.cgi")][0]
    assert dahua_audio[2] == "Audio/G.711A" and len(dahua_audio[3]) == 800
    assert "/axis-cgi/com/ptz.cgi?camera=1&gotoserverpresetno=4" in paths
    assert "/axis-cgi/com/ptz.cgi?camera=1&continuouspantiltmove=30,30&continuouszoommove=30" in paths
    axis_audio = [x for x in FakeCam.log if x[1] == "/axis-cgi/audio/transmit.cgi"][0]
    assert axis_audio[2] == "audio/basic" and axis_audio[3][:1] == bytes([0xFF])  # µ-law silence


# --- tracking ------------------------------------------------------------------------

class BoxModel:
    """One person box at self.box (normalized xyxy), or none."""
    def __init__(self, box):
        self.box = box

    def predict(self, source, **kw):
        out = []
        for img in source:
            h, w = img.shape[:2]
            if self.box is None:
                out.append(_Result([]))
            else:
                x1, y1, x2, y2 = self.box
                out.append(_Result([(0, 0.9, [x1 * w, y1 * h, x2 * w, y2 * h])]))
        return out


def test_track_command_centres_the_target():
    B = D.Box
    assert D.track_command(B(0, 0.9, 0.1, (0.45, 0.4, 0.55, 0.6)), zoom=False) == (0, 0, 0)
    pan, tilt, z = D.track_command(B(0, 0.9, 0.1, (0.8, 0.7, 0.9, 0.9)), zoom=False)
    assert pan > 0 and tilt < 0 and z == 0  # right and below: pan right, tilt down
    assert D.track_command(B(0, 0.9, 0.1, (0.45, 0.45, 0.55, 0.55)))[2] > 0  # centred & small: zoom in
    assert D.track_command(B(0, 0.9, 0.1, (0.1, 0.05, 0.3, 0.95)))[2] < 0    # too big: zoom out


def make_ptz_detector(box):
    model = BoxModel(box)
    events = []
    det = D.Detector(model, "cpu", events.append, lambda cid, img: None, reader_factory=lambda c: FakeReader())
    det.set_cameras([{"id": "ptz", "rtspUrl": "rtsp://h/ptz", "alarmType": "person"}])
    return det, model, events


def test_tracking_moves_then_stops_and_ends():
    det, model, events = make_ptz_detector((0.05, 0.1, 0.2, 0.5))  # left, up
    cmds, ended = [], []
    assert det.start_track("ptz", {0}, 20, lambda *c: cmds.append(c), ended.append, now=1000.0)
    assert not det.start_track("nope", {0}, 20, lambda *c: None, now=1000.0)
    t = 1000.0
    for _ in range(5):
        det.step(now=t)
        t += 0.5
    assert cmds and cmds[0][0] < 0 and cmds[0][1] > 0  # pan left, tilt up
    model.box = None  # target gone
    for _ in range(8):
        det.step(now=t)
        t += 0.5
    assert cmds[-1] == (0, 0, 0)  # stopped after TRACK_LOST_S
    assert not ended
    while t < 1000.0 + D.TRACK_GIVE_UP_S + 5:
        det.step(now=t)
        t += 0.5
    assert ended == ["lost"] and det.states["ptz"].track is None
    assert not events  # a moving PTZ raises no alerts


def test_track_only_camera_never_alerts():
    det, model, events = make_ptz_detector((0.3, 0.3, 0.5, 0.8))
    det.set_cameras([{"id": "ptz", "rtspUrl": "rtsp://h/ptz", "alarmType": "person", "trackOnly": True}])
    t = 1000.0
    while t < 1030:
        det.step(now=t)
        t += 0.25
    assert events == []


# --- responder ---------------------------------------------------------------------

class FakeDetector:
    def __init__(self):
        self.tracks = []

    def start_track(self, cam_id, classes, seconds, control, on_end=None, zoom=True):
        self.tracks.append((cam_id, classes, seconds))
        return True

    def stop_track(self, cam_id):
        self.tracks.append(("stop", cam_id))


def test_responder_runs_actions(monkeypatch):
    calls = []

    class Dev:
        def __init__(self, info):
            self.info = info
        def goto_preset(self, n): calls.append(("preset", self.info.host, n))
        def move(self, *a): calls.append(("move",) + a)
        def play_audio(self, pcm): calls.append(("audio", self.info.host, len(pcm)))

    import responder as R
    monkeypatch.setattr(R, "Device", Dev)
    monkeypatch.setattr(R, "PTZ_SETTLE_S", 0)
    det = FakeDetector()
    notes = []
    r = Responder(det, fetch_audio=lambda name: None, notify=notes.append)
    r.set_cameras([
        {"id": "fix", "rtspUrl": "rtsp://a:b@10.0.0.1/Streaming/Channels/101", "alarmType": "vehicle",
         "alertActions": {"ptz": {"cameraId": "ptz", "preset": 5, "track": True, "trackSeconds": 30},
                          "talkdown": {"mode": "auto", "target": "url", "url": "http://u:p@10.0.0.9",
                                       "vendor": "axis", "repeat": 2}}},
        {"id": "ptz", "rtspUrl": "rtsp://a:b@10.0.0.2/cam/realmonitor?channel=1"},
        {"id": "plain", "rtspUrl": "rtsp://a:b@10.0.0.3/Streaming/Channels/101"},
    ])
    r.ptz("fix")
    r.talkdown("fix", "auto")
    r.talkdown("fix", "auto")  # cooldown: not played twice
    assert ("preset", "10.0.0.2", 5) in calls
    assert det.tracks == [("ptz", D.detect_classes("vehicle"), 30.0)]
    audio = [c for c in calls if c[0] == "audio"]
    assert len(audio) == 1 and audio[0][1] == "10.0.0.9"
    assert audio[0][2] > 2 * len(V.default_warning())  # repeated twice, with a pause
    assert r.command("plain", "talkdown")[0] is False
    assert r.command("plain", "ptz")[0] is False
    assert r.command("fix", "ptz_stop") == (True, "urmărire oprită")
    assert r.command("zzz", "ptz")[0] is False


def test_linked_ptz_is_read_for_tracking_only():
    import importlib
    main = importlib.import_module("main")
    cams = [
        {"id": "a", "rtspUrl": "rtsp://x/1", "yoloEnabled": True, "alertActions": {"ptz": {"cameraId": "p"}}},
        {"id": "p", "rtspUrl": "rtsp://x/2", "yoloEnabled": False},
        {"id": "q", "rtspUrl": "rtsp://x/3", "yoloEnabled": False},
    ]
    out = {c["id"]: c for c in main.detection_cameras(cams)}
    assert set(out) == {"a", "p"} and out["p"]["trackOnly"] and not out["a"].get("trackOnly")

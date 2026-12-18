"""Tests for the YOLO worker pipeline, with a fake model (no GPU/ultralytics needed).

Run from yolo-worker/:  python -m pytest tests
"""
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import detector as D  # noqa: E402
from streams import CameraReader, Frame, substream_url  # noqa: E402


# --- substream URLs ----------------------------------------------------------

@pytest.mark.parametrize("url,expected", [
    ("rtsp://u:p@1.2.3.4:554/Streaming/Channels/101", "rtsp://u:p@1.2.3.4:554/Streaming/Channels/102"),
    ("rtsp://h/Streaming/Channels/1601", "rtsp://h/Streaming/Channels/1602"),
    ("rtsp://h/ISAPI/Streaming/channels/101?transportmode=unicast", "rtsp://h/ISAPI/Streaming/channels/102?transportmode=unicast"),
    ("rtsp://h/cam/realmonitor?channel=3&subtype=0", "rtsp://h/cam/realmonitor?channel=3&subtype=1"),
    ("rtsp://h/cam/realmonitor?channel=3", "rtsp://h/cam/realmonitor?channel=3&subtype=1"),
    ("rtsp://h/axis-media/media.amp", "rtsp://h/axis-media/media.amp?resolution=640x360"),
    ("rtsp://h/live/ch0", "rtsp://h/live/ch0"),
])
def test_substream_url(url, expected):
    assert substream_url(url) == expected


# --- reader: keyframe-only decoding ------------------------------------------

@pytest.fixture(scope="module")
def ts_file(tmp_path_factory):
    path = tmp_path_factory.mktemp("v") / "cam.ts"
    # 20 s at 10 fps, keyframe every 20 frames -> 10 keyframes
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=10",
                    "-t", "20", "-c:v", "libx264", "-g", "20", "-keyint_min", "20", "-sc_threshold", "0",
                    "-bf", "0", str(path)], check=True)
    return str(path)


class CountingReader(CameraReader):
    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.published = 0

    def _publish(self, frame):
        super()._publish(frame)
        self.published += 1
        if self.published == 1 and getattr(self, "go_full", False):
            self.decode_all_frames_for(60)

    def _due(self):  # no wall-clock throttling in tests
        return True

    def run(self):  # read the file once, no reconnect loop
        try:
            self._read()
        except ConnectionError:
            pass


def test_reader_decodes_only_keyframes(ts_file):
    r = CountingReader("c1", ts_file, use_substream=False)
    r.run()
    assert r.published == 10
    f = r.latest()
    assert f.image.shape == (360, 640, 3) and f.image.dtype == np.uint8


def test_reader_full_decoding_when_verifying(ts_file):
    r = CountingReader("c1", ts_file, use_substream=False)
    r.go_full = True
    r.run()
    # first keyframe in keyframe-only mode, then full decoding starts at the
    # next keyframe (frame 20), so frames 20..199 are all decoded
    assert r.published == 1 + 180


# --- detector with a fake model ----------------------------------------------

class _T:
    def __init__(self, a): self.a = np.asarray(a, dtype=float)
    def cpu(self): return self
    def numpy(self): return self.a


class _Boxes:
    def __init__(self, boxes):
        self.conf = _T([b[1] for b in boxes])
        self.cls = _T([b[0] for b in boxes])
        self.xyxy = _T(np.array([b[2] for b in boxes], dtype=float).reshape(-1, 4))

    def __len__(self):
        return len(self.conf.a)


class _Result:
    def __init__(self, boxes):
        self.boxes = _Boxes(boxes)


class FakeModel:
    """Returns a person box (conf 0.9, ~20% of the frame) while `person` is True."""
    def __init__(self):
        self.person = True
        self.calls = []

    def predict(self, source, **kw):
        self.calls.append(len(source))
        out = []
        for img in source:
            h, w = img.shape[:2]
            out.append(_Result([(0, 0.9, [0, 0, w * 0.4, h * 0.5])] if self.person else []))
        return out


class FakeReader:
    def __init__(self):
        self.seq = 0
        self.full = 0
        self.connected = True
        self.rng = np.random.default_rng(0)

    def start(self): pass
    def stop(self): pass
    def decode_all_frames_for(self, s): self.full += 1

    clips: list = []
    cancelled: list = []

    def start_clip(self, path, seconds=30):
        self.clips = self.clips + [path]
        return path

    def cancel_clip(self, path):
        self.cancelled = self.cancelled + [path]

    def latest(self):
        self.seq += 1  # a new, different frame every time (motion)
        return Frame(self.rng.integers(0, 255, (90, 160, 3), dtype=np.uint8), self.seq, time.time())


def make_detector(n_cams=3, alarm="person", clips_dir=None):
    events = []
    model = FakeModel()
    readers = {}

    def factory(cam):
        readers[cam["id"]] = FakeReader()
        return readers[cam["id"]]

    det = D.Detector(model, "cpu", events.append, lambda cid, img: f"/snap/{cid}.jpg", reader_factory=factory,
                     clips_dir=clips_dir)
    det.set_cameras([{"id": f"cam{i}", "rtspUrl": f"rtsp://h/{i}", "alarmType": alarm} for i in range(n_cams)])
    return det, model, events, readers


def run_for(det, start, seconds, dt=0.25):
    t = start
    while t < start + seconds:
        det.step(now=t)
        t += dt
    return t


def test_batches_all_cameras_and_alerts_after_verification():
    det, model, events, readers = make_detector(n_cams=20)
    run_for(det, 1000.0, 30)
    # all 20 cameras are inferred together: batches of up to BATCH_SIZE
    assert max(model.calls) == min(20, D.BATCH_SIZE)
    alerts = [e for e in events if e.get("verification", {}).get("verified")]
    assert {e["cameraId"] for e in alerts} == {f"cam{i}" for i in range(20)}
    assert all(e["label"] == "person" for e in alerts)
    assert all(r.full >= 1 for r in readers.values())  # switched to full decode to verify


def test_no_alert_when_verification_disagrees():
    det, model, events, _ = make_detector(n_cams=1)
    t = run_for(det, 1000.0, D.SAMPLE_EVERY * (D.REQUIRED_HITS + 1))
    assert det.states["cam0"].verify is not None
    model.person = False  # the "person" disappears during verification
    run_for(det, t, D.VERIFY_DURATION + 3)
    assert not [e for e in events if e.get("verification", {}).get("verified")]


def test_motion_alarm_needs_no_model():
    det, model, events, _ = make_detector(n_cams=2, alarm="motion")
    run_for(det, 1000.0, 5)
    assert model.calls == []
    assert {e["cameraId"] for e in events} == {"cam0", "cam1"}
    assert all(e["label"] == "motion" for e in events)


def test_camera_list_changes_restart_readers():
    det, _, _, readers = make_detector(n_cams=2)
    det.set_cameras([{"id": "cam0", "rtspUrl": "rtsp://h/0", "alarmType": "person"},
                     {"id": "cam9", "rtspUrl": "rtsp://h/9", "alarmType": "person"}])
    assert set(det.states) == {"cam0", "cam9"}
    old = det.states["cam0"].reader
    det.set_cameras([{"id": "cam0", "rtspUrl": "rtsp://h/0b", "alarmType": "person"}])
    assert set(det.states) == {"cam0"} and det.states["cam0"].reader is not old


# --- zones & schedule ----------------------------------------------------------

from datetime import datetime  # noqa: E402

import rules  # noqa: E402


def test_point_in_polygon_and_box_foot():
    square = [(0.5, 0.5), (1.0, 0.5), (1.0, 1.0), (0.5, 1.0)]
    assert rules.point_in_polygon(0.75, 0.75, square)
    assert not rules.point_in_polygon(0.25, 0.75, square)
    # box whose feet stand in the lower-right square
    assert rules.box_in_zones((0.6, 0.1, 0.8, 0.9), [square])
    # same box shifted left: head area irrelevant, feet outside
    assert not rules.box_in_zones((0.1, 0.1, 0.3, 0.9), [square])
    assert rules.box_in_zones((0.1, 0.1, 0.3, 0.9), [])  # no zones = whole image


def test_schedule_with_overnight_range():
    sched = rules.parse_schedule([{"days": [5], "start": "18:00", "end": "07:00"}])  # Friday night
    fri = datetime(2026, 12, 18, 20, 0)  # Friday
    assert rules.is_armed(sched, fri)
    assert rules.is_armed(sched, datetime(2026, 12, 19, 6, 59))  # Saturday morning, still Friday's range
    assert not rules.is_armed(sched, datetime(2026, 12, 19, 7, 0))
    assert not rules.is_armed(sched, datetime(2026, 12, 18, 17, 59))
    assert not rules.is_armed(sched, datetime(2026, 12, 19, 20, 0))  # Saturday evening not listed
    assert rules.is_armed([], fri)  # no schedule = always armed


def test_invalid_rules_are_ignored():
    assert rules.parse_zones("not json") == []
    assert rules.parse_zones([{"points": [[0, 0], [1, 1]]}]) == []  # < 3 points
    assert rules.parse_schedule([{"days": [], "start": "10:00", "end": "11:00"}]) == []


class EdgeModel(FakeModel):
    """Person standing on the left edge of the image."""
    def predict(self, source, **kw):
        self.calls.append(len(source))
        return [_Result([(0, 0.9, [0, 0, img.shape[1] * 0.2, img.shape[0] * 0.9])]) for img in source]


def test_detection_outside_zone_is_ignored():
    det, model, events, _ = make_detector(n_cams=1)
    det.model = EdgeModel()
    right_half = [[0.5, 0], [1, 0], [1, 1], [0.5, 1]]
    det.set_cameras([{"id": "cam0", "rtspUrl": "rtsp://h/0", "alarmType": "person",
                      "detectionZones": [{"name": "dreapta", "points": right_half}]}])
    run_for(det, 1000.0, 30)
    assert det.model.calls  # it did look
    assert events == []  # but the person was outside the zone


def test_disarmed_camera_is_not_analysed():
    det, model, events, _ = make_detector(n_cams=1)
    now = datetime(2026, 12, 18, 12, 0).timestamp()  # Friday noon
    det.set_cameras([{"id": "cam0", "rtspUrl": "rtsp://h/0", "alarmType": "person",
                      "armSchedule": [{"days": [1, 2, 3, 4, 5], "start": "18:00", "end": "07:00"}]}])
    run_for(det, now, 30)
    assert model.calls == [] and events == []


# --- event clips with pre-event buffer ----------------------------------------

class ClipReader(CountingReader):
    def __init__(self, *a, clip_path, clip_seconds, at=10.0, **kw):
        super().__init__(*a, **kw)
        self.clip_path, self.clip_seconds, self.at, self.requested = clip_path, clip_seconds, at, False

    def _record(self, stream, packet):
        if not self.requested and packet.pts is not None and float(packet.pts * packet.time_base) >= self.at:
            self.requested = True
            self.start_clip(self.clip_path, self.clip_seconds)
        super()._record(stream, packet)


def _duration(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
                         capture_output=True, text=True, check=True).stdout
    return float(out.strip())


def test_clip_includes_seconds_before_the_event(ts_file, tmp_path):
    path = str(tmp_path / "clip.mp4")
    r = ClipReader("c1", ts_file, use_substream=False, clip_path=path, clip_seconds=8)
    r.run()
    assert Path(path).exists() and not Path(path + ".part").exists()
    # requested at t=10 s with 5 s pre-buffer: starts at the keyframe at 4 s, ends at 13 s
    assert 8.5 <= _duration(path) <= 10.5


def test_cancelled_clip_is_deleted(ts_file, tmp_path):
    path = str(tmp_path / "clip.mp4")

    class Cancelling(ClipReader):
        def _record(self, stream, packet):
            super()._record(stream, packet)
            if self._clip is not None and self._clip["packets"] > 30:
                self.cancel_clip(self.clip_path)

    Cancelling("c1", ts_file, use_substream=False, clip_path=path, clip_seconds=8).run()
    assert not Path(path).exists() and not Path(path + ".part").exists()


def test_alert_carries_clip_and_suppressed_clip_is_cancelled():
    det, model, events, readers = make_detector(n_cams=1, clips_dir="/clips")
    run_for(det, 1000.0, 30)
    alert = next(e for e in events if e.get("verification", {}).get("verified"))
    assert alert["clipPath"].startswith("/clips/cam0-") and alert["clipPath"] in readers["cam0"].clips

    det, model, events, readers = make_detector(n_cams=1, clips_dir="/clips")
    t = run_for(det, 1000.0, D.SAMPLE_EVERY * (D.REQUIRED_HITS + 1))
    model.person = False
    run_for(det, t, D.VERIFY_DURATION + 3)
    assert readers["cam0"].cancelled == readers["cam0"].clips[:1]


def test_marked_snapshot_draws_the_box():
    img = np.zeros((90, 160, 3), dtype=np.uint8)
    marked = D.mark_frame(img, D.Box(0, 0.9, 0.2, (0.25, 0.25, 0.75, 0.75)), "person", [])
    assert marked[22, 60].tolist() == [0, 0, 255] or marked[23, 60].tolist() == [0, 0, 255]  # red top edge
    assert img.sum() == 0  # original untouched

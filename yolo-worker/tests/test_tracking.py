"""Loitering, line crossing and abandoned objects."""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import detector as D  # noqa: E402
import tracking as T  # noqa: E402
from test_detector import FakeReader, _Result  # noqa: E402

B = D.Box


def person(cx, foot_y, h=0.3, cls=0, w=0.1):
    return B(cls, 0.9, w * h, (cx - w / 2, foot_y - h, cx + w / 2, foot_y))


def run(rules, frames, zones=(), watch=("person",), dt=0.5):
    tr = T.Tracker()
    events, t = [], 1000.0
    for boxes in frames:
        tracks = tr.update(boxes, t, 0.45)
        events += T.evaluate(tracks, rules, list(zones), set(watch), t)
        t += dt
    return events


def test_crossing_direction_and_segment():
    a, b = (0.5, 0.0), (0.5, 1.0)  # vertical line, top to bottom
    assert T.crossing(a, b, (0.4, 0.5), (0.6, 0.5)) == "backward"  # left→right of the image
    assert T.crossing(a, b, (0.6, 0.5), (0.4, 0.5)) == "forward"
    assert T.crossing(a, b, (0.4, 0.5), (0.45, 0.5)) is None
    short = ((0.5, 0.0), (0.5, 0.3))
    assert T.crossing(*short, (0.4, 0.5), (0.6, 0.5)) is None  # passes below the segment
    # the arrow drawn in the web UI points to side(...) > 0, i.e. "forward"
    mid, n = (0.5, 0.5), (-(b[1] - a[1]), b[0] - a[0])
    assert T.side(a, b, (mid[0] + 0.1 * n[0], mid[1] + 0.1 * n[1])) > 0


def test_line_crossing_fires_once_and_respects_direction():
    line = {"name": "Gard", "a": [0.5, 0.0], "b": [0.5, 1.0], "direction": "backward"}
    rules = T.parse_advanced({"lines": [line]})
    walk = [[person(x, 0.8)] for x in np.linspace(0.2, 0.8, 10)]
    ev = run(rules, walk)
    assert [e["kind"] for e in ev] == ["line_crossing"] and "Gard" in ev[0]["detail"]
    assert run(rules, walk[::-1]) == []  # other direction: no alert
    both = T.parse_advanced({"lines": [{**line, "direction": "both"}]})
    assert len(run(both, walk + walk[::-1])) == 2  # there and back


def test_loitering_in_zone():
    zone = [("Poartă", [(0.0, 0.5), (0.5, 0.5), (0.5, 1.0), (0.0, 1.0)])]
    rules = T.parse_advanced({"loiter": {"seconds": 10}})
    stay = [[person(0.25 + 0.005 * (i % 3), 0.8)] for i in range(30)]  # 15 s, small moves
    ev = run(rules, stay, zones=zone)
    assert [e["kind"] for e in ev] == ["loitering"] and "Poartă" in ev[0]["detail"]
    outside = [[person(0.8, 0.8)] for _ in range(30)]
    assert run(rules, outside, zones=zone) == []
    passing = [[person(x, 0.8)] for x in np.linspace(0.05, 0.95, 30)]
    assert run(rules, passing, zones=zone) == []  # walks through in < 10 s


def test_abandoned_bag_only_when_owner_leaves():
    rules = T.parse_advanced({"abandoned": {"seconds": 20}})
    bag = B(24, 0.8, 0.01, (0.48, 0.7, 0.52, 0.78))
    with_owner = [[bag, person(0.55, 0.85)] for _ in range(60)]  # owner stays 30 s
    assert run(rules, with_owner) == []
    owner_leaves = [[bag, person(0.55 + 0.03 * i, 0.85)] for i in range(10)] + [[bag] for _ in range(50)]
    ev = run(rules, owner_leaves)
    assert [e["kind"] for e in ev] == ["abandoned"] and "rucsac" in ev[0]["detail"]


def test_vehicle_rules_ignore_people():
    rules = T.parse_advanced({"lines": [{"a": [0.5, 0], "b": [0.5, 1]}]})
    walk = [[person(x, 0.8)] for x in np.linspace(0.2, 0.8, 10)]
    assert run(rules, walk, watch=("vehicle",)) == []
    cars = [[person(x, 0.8, cls=2, w=0.2)] for x in np.linspace(0.1, 0.9, 6)]
    assert len(run(rules, cars, watch=("vehicle",))) == 1


def test_parse_advanced_defaults_and_bad_input():
    r = T.parse_advanced(None)
    assert r.intrusion and not r.active
    r = T.parse_advanced('{"intrusion": false, "lines": [{"a": [0, 0]}, {"a": [0,0], "b": [1,1], "direction": "x"}]}')
    assert not r.intrusion and len(r.lines) == 1 and r.lines[0][3] == "both"
    assert not T.parse_advanced("not json").active


class WalkingModel:
    """A person walking left→right across the image, 0.06 per frame."""
    def __init__(self):
        self.x = 0.1

    def predict(self, source, **kw):
        out = []
        for img in source:
            h, w = img.shape[:2]
            x = min(self.x, 0.9)
            out.append(_Result([(0, 0.9, [(x - 0.05) * w, 0.5 * h, (x + 0.05) * w, 0.8 * h])]))
            self.x += 0.06
        return out


def test_detector_raises_line_alert_without_intrusion():
    events = []
    det = D.Detector(WalkingModel(), "cpu", events.append, lambda cid, img: "/snap.jpg",
                     reader_factory=lambda c: FakeReader(), clips_dir="/clips")
    det.set_cameras([{"id": "c", "rtspUrl": "rtsp://h/1", "alarmType": "person",
                      "advancedRules": {"intrusion": False,
                                        "lines": [{"name": "Gard", "a": [0.5, 0], "b": [0.5, 1]}]}}])
    t = 1000.0
    for _ in range(40):
        det.step(now=t)
        t += 0.25
    assert [e["label"] for e in events] == ["line_crossing"]
    assert events[0]["detail"] == "a trecut linia Gard" and events[0]["clipPath"].startswith("/clips/c-")

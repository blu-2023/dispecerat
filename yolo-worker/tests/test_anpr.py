"""Licence plate reading: AI path with a fake model, Hikvision push parsing."""
import sys
from pathlib import Path
from types import SimpleNamespace as NS

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import anpr as A  # noqa: E402
from test_detector import FakeReader  # noqa: E402


def test_normalize_and_near():
    assert A.normalize_plate("b-123 abc") == "B123ABC"
    assert A.near("B123ABC", "B123ABC") and A.near("B123ABC", "8123ABC")
    assert A.near("B123ABC", "B12ABC") and not A.near("B123ABC", "CJ01XYZ")


XML = """<?xml version="1.0" encoding="UTF-8"?>
<EventNotificationAlert version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">
<ipAddress>10.0.0.7</ipAddress><eventType>ANPR</eventType>
<ANPR><country>RO</country><licensePlate>B 123 ABC</licensePlate><confidenceLevel>96</confidenceLevel></ANPR>
</EventNotificationAlert>"""


def multipart(parts):
    b = "BOUNDARY42"
    body = b""
    for name, ctype, data in parts:
        body += (f"--{b}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{name}\"\r\n"
                 f"Content-Type: {ctype}\r\nContent-Length: {len(data)}\r\n\r\n").encode() + data + b"\r\n"
    body += f"--{b}--\r\n".encode()
    return body, f"multipart/form-data; boundary={b}"


def jpeg(w=320, h=240):
    return cv2.imencode(".jpg", np.full((h, w, 3), 128, np.uint8))[1].tobytes()


def test_parse_hikvision_push():
    body, ctype = multipart([("anpr.xml", "application/xml", XML.encode()),
                             ("licensePlatePicture.jpg", "image/jpeg", jpeg(100, 30)),
                             ("detectionPicture.jpg", "image/jpeg", jpeg())])
    ev = A.parse_hikvision(body, ctype)
    assert ev["plate"] == "B123ABC" and ev["confidence"] == pytest.approx(0.96) and ev["ip"] == "10.0.0.7"
    assert cv2.imdecode(np.frombuffer(ev["picture"], np.uint8), cv2.IMREAD_COLOR).shape == (240, 320, 3)
    assert A.parse_hikvision(XML.encode(), "application/xml")["plate"] == "B123ABC"
    heartbeat = b"<EventNotificationAlert><eventType>videoloss</eventType><eventState>inactive</eventState></EventNotificationAlert>"
    assert A.parse_hikvision(heartbeat, "application/xml") is None


class FakeAlpr:
    def __init__(self):
        self.text, self.conf = "B123ABC", 0.95
        self.calls = 0

    def predict(self, img):
        self.calls += 1
        if not self.text:
            return []
        return [NS(detection=NS(bounding_box=NS(x1=10, y1=10, x2=60, y2=25)),
                   ocr=NS(text=self.text, confidence=[self.conf] * len(self.text) + [0.1, 0.1]))]


def make(answer):
    posted, pushed = [], []
    alpr = FakeAlpr()

    def post(read):
        posted.append(read)
        return answer(read)

    m = A.AnprManager(post, pushed.append, lambda cid, img: f"/snap/{cid}.jpg",
                      reader_factory=lambda cam: FakeReader(), alpr_factory=lambda: alpr, clips_dir="/clips")
    m.set_cameras([
        {"id": "gate", "rtspUrl": "rtsp://u:p@10.0.0.5/Streaming/Channels/101", "anprMode": "ai"},
        {"id": "lpr", "rtspUrl": "rtsp://u:p@10.0.0.7/Streaming/Channels/101", "anprMode": "camera"},
        {"id": "other", "rtspUrl": "rtsp://u:p@10.0.0.8/Streaming/Channels/101", "anprMode": "off"},
    ])
    return m, alpr, posted, pushed


def test_ai_read_black_list_alerts_once():
    m, alpr, posted, pushed = make(lambda r: {"id": "pr1", "list": "BLACK", "alert": True,
                                              "reason": "listă neagră", "label": "furt", "fuzzy": False})
    assert set(m.readers) == {"gate"} and set(m.native) == {"10.0.0.7"}
    t = 1000.0
    for _ in range(10):
        m.step(now=t)
        t += 0.5
    assert alpr.calls >= 4
    assert len(posted) == 1  # same plate again: not re-posted within ANPR_REPEAT_S
    assert posted[0] == {"cameraId": "gate", "plate": "B123ABC", "confidence": 0.95, "source": "ai",
                         "snapshotPath": "/snap/gate.jpg"}
    ev = pushed[0]
    assert ev["label"] == "plate" and ev["plateReadId"] == "pr1" and ev["detail"] == "B123ABC: listă neagră (furt)"
    assert ev["clipPath"].startswith("/clips/gate-") and ev["verification"]["verified"]
    alpr.text = "8123ABC"  # OCR noise on the same car: still the same plate
    m.step(now=t)
    assert len(posted) == 1
    m.step(now=t + A.ANPR_REPEAT_S + 5)
    assert len(posted) == 2


def test_white_list_and_low_confidence_do_not_alert():
    m, alpr, posted, pushed = make(lambda r: {"id": "x", "list": "WHITE", "alert": False})
    alpr.conf = 0.5
    m.step(now=1000.0)
    m.step(now=1001.0)
    assert posted == []
    alpr.conf = 0.97
    m.step(now=1002.0)
    m.step(now=1003.0)
    assert len(posted) == 1 and pushed == []


def test_camera_push_is_matched_by_ip():
    m, _, posted, pushed = make(lambda r: {"id": "p", "list": None, "alert": True, "reason": "nu e pe lista albă"})
    body, ctype = multipart([("anpr.xml", "application/xml", XML.encode()), ("detectionPicture.jpg", "image/jpeg", jpeg())])
    assert m.handle_push(body, ctype, "10.0.0.7")
    assert posted[0]["cameraId"] == "lpr" and posted[0]["source"] == "camera" and posted[0]["confidence"] == 0.96
    assert pushed[0]["detail"] == "B123ABC: nu e pe lista albă" and pushed[0]["clipPath"] is None
    # Behind NAT the source IP differs: matched by <ipAddress>; same plate → not posted again
    assert m.handle_push(body, ctype, "10.9.9.9") and len(posted) == 1
    other = XML.replace("10.0.0.7", "10.9.9.9").encode()
    assert not m.handle_push(other, "application/xml", "10.9.9.9")


def test_real_model_reads_a_plate():
    pytest.importorskip("fast_alpr")
    try:
        alpr = A.load_alpr()
    except Exception as e:  # model download blocked, etc.
        pytest.skip(f"fast-alpr models unavailable: {e}")
    img = np.full((480, 800, 3), 90, np.uint8)
    cv2.rectangle(img, (300, 300), (520, 350), (255, 255, 255), -1)
    cv2.putText(img, "B 123 ABC", (310, 340), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (0, 0, 0), 3)
    texts = [A.normalize_plate(r.ocr.text) for r in alpr.predict(img) if r.ocr]
    assert "B123ABC" in texts

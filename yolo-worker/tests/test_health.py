import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import health as H  # noqa: E402

rng = np.random.default_rng(1)
NORMAL = rng.integers(0, 255, (90, 160, 3), dtype=np.uint8)
GREY = np.full((90, 160, 3), 128, dtype=np.uint8)
BLACK = np.zeros((90, 160, 3), dtype=np.uint8)


def test_picture_problem():
    assert H.picture_problem(NORMAL) is None
    assert H.picture_problem(GREY) == "tamper_uniform"
    assert H.picture_problem(BLACK) == "tamper_dark"
    assert H.picture_problem(None) is None


def test_offline_and_back_online():
    m = H.HealthMonitor(started_at=0)
    assert m.update([{"cameraId": "c", "lastPacketAt": 100, "image": NORMAL}], now=100) == []
    ch = m.update([{"cameraId": "c", "lastPacketAt": 100, "image": NORMAL}], now=100 + H.OFFLINE_S + 1)
    assert [c["status"] for c in ch] == ["offline"] and ch[0]["changed"]
    ch = m.update([{"cameraId": "c", "lastPacketAt": 200, "image": NORMAL}], now=200)
    assert [c["status"] for c in ch] == ["online"]


def test_tamper_only_after_it_lasts():
    m = H.HealthMonitor(started_at=0)
    t = 1000
    assert m.update([{"cameraId": "c", "lastPacketAt": t, "image": GREY}], now=t) == []
    assert m.update([{"cameraId": "c", "lastPacketAt": t + 10, "image": GREY}], now=t + 10) == []
    ch = m.update([{"cameraId": "c", "lastPacketAt": t + H.TAMPER_S + 1, "image": GREY}], now=t + H.TAMPER_S + 1)
    assert ch and ch[0]["status"] == "tamper" and ch[0]["reason"] == "tamper_uniform"
    # a single normal frame ends it
    ch = m.update([{"cameraId": "c", "lastPacketAt": t + 50, "image": NORMAL}], now=t + 50)
    assert ch[0]["status"] == "online"


def test_startup_grace_and_never_connected():
    m = H.HealthMonitor(started_at=0)
    assert m.update([{"cameraId": "c", "lastPacketAt": 0, "image": None}], now=5) == []
    ch = m.update([{"cameraId": "c", "lastPacketAt": 0, "image": None}], now=H.STARTUP_GRACE_S + H.OFFLINE_S + 1)
    assert ch[0]["status"] == "offline"


def test_removed_camera_leaves_report():
    m = H.HealthMonitor(started_at=0)
    m.update([{"cameraId": "a", "lastPacketAt": 1, "image": NORMAL}, {"cameraId": "b", "lastPacketAt": 1, "image": NORMAL}], now=1)
    m.update([{"cameraId": "a", "lastPacketAt": 2, "image": NORMAL}], now=2)
    assert [r["cameraId"] for r in m.report()] == ["a"]

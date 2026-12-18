"""Alarm panel / access control alerts on a camera, and AI following the panel."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_detector import make_detector, run_for  # noqa: E402


def test_capture_gives_snapshot_and_clip_for_a_read_camera(tmp_path):
    det, _, _, readers = make_detector(n_cams=2, clips_dir=str(tmp_path))
    snap, clip = det.capture("cam1")
    assert snap == "/snap/cam1.jpg"
    assert clip and clip.startswith(str(tmp_path)) and readers["cam1"].clips == [clip]
    assert det.capture("unknown") == (None, None)


def test_follow_panel_disarmed_site_raises_no_alerts():
    det, model, events, _ = make_detector(n_cams=1, alarm="motion")
    det.set_cameras([{"id": "cam0", "rtspUrl": "rtsp://h/0", "alarmType": "motion",
                      "followPanel": True, "siteArmState": "DISARMED"}])
    run_for(det, 1000.0, 5)
    assert events == []
    # panel armed again (next camera reload): alerts come back
    det.set_cameras([{"id": "cam0", "rtspUrl": "rtsp://h/0", "alarmType": "motion",
                      "followPanel": True, "siteArmState": "ARMED"}])
    run_for(det, 1010.0, 5)
    assert events and events[0]["label"] == "motion"


def test_panel_state_ignored_without_follow_panel():
    det, _, events, _ = make_detector(n_cams=1, alarm="motion")
    det.set_cameras([{"id": "cam0", "rtspUrl": "rtsp://h/0", "alarmType": "motion", "siteArmState": "DISARMED"}])
    run_for(det, 1000.0, 5)
    assert events


def test_external_alert_goes_through_the_alert_path(monkeypatch, tmp_path):
    import asyncio
    import main as M

    det, _, _, _ = make_detector(n_cams=1, clips_dir=str(tmp_path))
    loop = asyncio.new_event_loop()
    monkeypatch.setattr(M, "detector", det)
    monkeypatch.setattr(M, "loop_ref", loop)
    monkeypatch.setattr(M, "event_queue", asyncio.Queue())
    out = M.external_alert({"cameraId": "cam0", "label": "alarm", "detail": "Efracție · zona 3"})
    assert out["ok"] and out["snapshot"] and out["clip"]
    loop.run_until_complete(asyncio.sleep(0))
    ev = M.event_queue.get_nowait()
    assert ev["label"] == "alarm" and ev["detail"] == "Efracție · zona 3" and ev["verification"]["verified"]
    assert ev["snapshotPath"] == "/snap/cam0.jpg"
    loop.close()
    try:
        M.external_alert({"cameraId": "cam0", "label": "person"})
        raise AssertionError("only alarm / access labels")
    except ValueError:
        pass

"""Primary / standby: only the worker holding the lease reads cameras."""
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main  # noqa: E402


class Rec:
    def __init__(self):
        self.calls = []

    def set_cameras(self, cams):
        self.calls.append(len(cams))

    def set_config(self, cfg, cams):
        self.calls.append(cfg)


def setup(monkeypatch):
    det, anpr, resp, notif, thermal = Rec(), Rec(), Rec(), Rec(), Rec()
    monkeypatch.setattr(main, "thermal", thermal)
    monkeypatch.setattr(main, "detector", det)
    monkeypatch.setattr(main, "anpr", anpr)
    monkeypatch.setattr(main, "responder", resp)
    monkeypatch.setattr(main, "notifier", notif)
    monkeypatch.setattr(main, "load_notify_config", lambda: {"telegram": ["cfg"]})
    return det, anpr, notif


CAMS = [{"id": "a", "rtspUrl": "rtsp://x/1", "yoloEnabled": True}, {"id": "b", "rtspUrl": "rtsp://x/2", "yoloEnabled": True}]


def test_standby_reads_nothing_and_takes_over(monkeypatch):
    det, anpr, notif = setup(monkeypatch)
    monkeypatch.setattr(main, "is_leader", False)
    main.apply_cameras(CAMS)
    assert det.calls == [0] and anpr.calls == [0] and notif.calls == [{"telegram": []}]

    answers = iter([False, None, True])  # standby, web down (keep state), lease granted
    monkeypatch.setattr(main, "ask_lease", lambda: next(answers))
    monkeypatch.setattr(main, "last_cams", CAMS)
    monkeypatch.setattr(main, "LEASE_EVERY", 0)

    async def run():
        task = asyncio.create_task(main.lease_loop())
        for _ in range(20):
            await asyncio.sleep(0.01)
            if main.is_leader:
                break
        task.cancel()
    try:
        asyncio.run(run())
    except StopIteration:
        pass
    assert main.is_leader
    assert det.calls[-1] == 2 and notif.calls[-1] == {"telegram": ["cfg"]}


def test_lease_payload_and_old_web(monkeypatch):
    monkeypatch.setattr(main, "WORKER_PUBLIC_HOST", "10.0.0.3")
    p = main.lease_payload()
    assert p["wsUrl"] == f"ws://10.0.0.3:{main.WS_PORT}" and p["actionsUrl"].startswith("http://10.0.0.3:")

    class R:
        status_code = 404
    monkeypatch.setattr(main.requests, "post", lambda *a, **k: R())
    assert main.ask_lease() is True  # web app without failover: behave as before

"""Telegram notifications against a fake Bot API server."""
import json
import sys
import threading
import time
from email.parser import BytesParser
from email.policy import HTTP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import notify as N  # noqa: E402


class FakeTelegram(BaseHTTPRequestHandler):
    calls: list = []
    updates: list = []

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        method = self.path.rsplit("/", 1)[-1]
        ctype = self.headers.get("content-type", "")
        if ctype.startswith("multipart"):
            msg = BytesParser(policy=HTTP).parsebytes(b"Content-Type: " + ctype.encode() + b"\r\n\r\n" + body)
            params, files = {}, {}
            for part in msg.iter_parts():
                name = part.get_param("name", header="content-disposition")
                if part.get_filename():
                    files[name] = len(part.get_payload(decode=True))
                else:
                    params[name] = part.get_payload(decode=True).decode()
            params["_files"] = files
        else:
            params = json.loads(body or b"{}")
        if method == "getUpdates":
            res, FakeTelegram.updates = FakeTelegram.updates, []
            if not res:
                time.sleep(0.2)
        else:
            FakeTelegram.calls.append((method, params))
            res = {"message_id": len(FakeTelegram.calls)} if method.startswith("send") else True
        out = json.dumps({"ok": True, "result": res}).encode()
        self.send_response(200)
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *a):
        pass


@pytest.fixture
def tg(monkeypatch):
    FakeTelegram.calls, FakeTelegram.updates = [], []
    srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeTelegram)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setattr(N, "TELEGRAM_API", f"http://127.0.0.1:{srv.server_port}")
    yield FakeTelegram
    srv.shutdown()


def wait(cond, s=5):
    end = time.time() + s
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.05)
    return False


CFG = {"baseUrl": "http://dispecerat.local", "telegram": [{"organizationId": "o1", "botToken": "1:abc", "chats": ["111", "-222"]}]}
CAMS = [{"id": "c1", "name": "Poarta", "siteName": "D01 · Depozit", "organizationId": "o1"},
        {"id": "c2", "name": "Alt client", "organizationId": "o2"}]


def test_alert_photo_buttons_and_clip(tg, tmp_path):
    decisions = []
    n = N.TelegramNotifier(lambda d, s, w: decisions.append((d, s, w)) or {"ok": True, "label": "Confirmat"})
    n.set_config(CFG, CAMS)
    snap = tmp_path / "s.jpg"
    snap.write_bytes(b"\xff\xd8jpeg")
    clip = tmp_path / "c.mp4"
    (tmp_path / "c.mp4.part").write_bytes(b"x")
    n.on_alert({"cameraId": "c1", "label": "plate", "detail": "B123ABC: listă neagră", "detectionId": "det1",
                "snapshotPath": str(snap), "clipPath": str(clip)})
    n.on_alert({"cameraId": "c2", "label": "person", "detectionId": "det2"})  # org without Telegram
    assert wait(lambda: len([c for c in tg.calls if c[0] == "sendPhoto"]) == 2)
    m, p = [c for c in tg.calls if c[0] == "sendPhoto"][0]
    assert p["chat_id"] == "111" and p["_files"]["photo"] == 6
    assert p["caption"].startswith("🔢 Număr auto\nD01 · Depozit · Poarta\n")
    assert "B123ABC: listă neagră" in p["caption"] and "http://dispecerat.local/detections/det1/report" in p["caption"]
    kb = json.loads(p["reply_markup"])["inline_keyboard"]
    assert kb[0][0]["callback_data"] == "d:det1:C" and kb[1][0]["callback_data"] == "d:det1:E"
    clip.write_bytes(b"0" * 1000)  # recording finished
    (tmp_path / "c.mp4.part").unlink()
    assert wait(lambda: len([c for c in tg.calls if c[0] == "sendVideo"]) == 2)
    v = [c for c in tg.calls if c[0] == "sendVideo"][0][1]
    assert v["_files"]["video"] == 1000 and v["reply_to_message_id"]

    # a button pressed on the phone
    tg.updates = [{"update_id": 5, "callback_query": {
        "id": "cb1", "data": "d:det1:F", "from": {"first_name": "Ion", "username": "ion_patrula"},
        "message": {"message_id": 1, "chat": {"id": 111}, "caption": "x"}}}]
    assert wait(lambda: any(c[0] == "editMessageCaption" for c in tg.calls))
    assert decisions == [("det1", "FALSE_ALARM", "Ion (@ion_patrula)")]
    edits = [c[1] for c in tg.calls if c[0] == "editMessageCaption"]
    assert len(edits) == 2 and all("❌ Alarmă falsă de Ion (@ion_patrula) (telefon)" in e["caption"] for e in edits)
    assert all(e["reply_markup"] == {"inline_keyboard": []} for e in edits)
    assert any(c[0] == "answerCallbackQuery" and c[1]["text"] == "Salvat: Confirmat" for c in tg.calls)


def test_already_decided_unauthorized_chat_and_start(tg):
    n = N.TelegramNotifier(lambda d, s, w: {"error": "already decided", "by": "Maria", "label": "Confirmat"})
    n.bots["1:abc"] = N.Bot("1:abc")
    n.orgs = {"o1": {"token": "1:abc", "chats": ["111"]}}
    msg = {"message_id": 9, "chat": {"id": 111}, "text": "alertă"}
    n.handle_update("1:abc", {"update_id": 1, "callback_query": {"id": "a", "data": "d:x:C", "from": {}, "message": msg}})
    edit = [c[1] for c in tg.calls if c[0] == "editMessageText"][0]
    assert edit["text"].endswith("Deja preluat de Maria: Confirmat")
    n.handle_update("1:abc", {"update_id": 2, "callback_query": {
        "id": "b", "data": "d:x:C", "from": {}, "message": {**msg, "chat": {"id": 999}}}})
    assert tg.calls[-1] == ("answerCallbackQuery", {"callback_query_id": "b", "text": "Chat neautorizat."})
    n.handle_update("1:abc", {"update_id": 3, "message": {"chat": {"id": -100123}, "text": "/start"}})
    assert tg.calls[-1][0] == "sendMessage" and "-100123" in tg.calls[-1][1]["text"]

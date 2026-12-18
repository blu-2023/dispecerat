"""Phone notifications over Telegram.

Each alert goes to the chats set in Setări → Notificări pe telefon: the marked
snapshot with the camera, time and detail, and buttons Confirmă / Alarmă falsă
/ Escaladează. When the 30 s clip is ready it follows as a video. A button
press is saved as the dispatcher's decision (first decision wins; the message
then shows who decided). Writing /start to the bot answers with the chat id to
put in Setări.

Telegram is reached by long polling (getUpdates), so the server needs only
outgoing internet access, no public address.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from typing import Callable

import requests

LOG = logging.getLogger("notify")

TELEGRAM_API = os.environ.get("TELEGRAM_API", "https://api.telegram.org").rstrip("/")
CLIP_WAIT_S = float(os.environ.get("NOTIFY_CLIP_WAIT_SECONDS", "60"))
MAX_VIDEO_BYTES = 45 * 1024 * 1024  # bots may upload up to 50 MB

TITLES = {
    "person": "🚶 Persoană detectată", "vehicle": "🚗 Vehicul detectat", "car": "🚗 Vehicul detectat",
    "truck": "🚚 Vehicul detectat", "motion": "〰 Mișcare detectată", "plate": "🔢 Număr auto",
    "loitering": "⏱ Staționare suspectă", "line_crossing": "➖ Trecere linie", "abandoned": "🎒 Obiect abandonat",
    "alarm": "🚨 Alarmă centrală", "access": "🚪 Control acces",
    "fire": "🔥 Foc / fum detectat", "temperature": "🌡 Alarmă de temperatură",
}
DECISIONS = {"C": ("CONFIRMED", "✅ Confirmat"), "F": ("FALSE_ALARM", "❌ Alarmă falsă"),
             "E": ("ESCALATED", "🚨 Escaladat")}


def caption(ev: dict, cam: dict, base_url: str | None) -> str:
    when = datetime.now().strftime("%d.%m.%Y %H:%M:%S")
    lines = [TITLES.get(ev.get("label") or "", "⚠ Alertă"),
             f"{cam.get('siteName', '')} · {cam.get('name', ev.get('cameraId'))}".strip(" ·"), when]
    if ev.get("detail"):
        lines.append(str(ev["detail"]))
    if base_url and ev.get("detectionId"):
        lines.append(f"{base_url}/detections/{ev['detectionId']}/report")
    return "\n".join(lines)


def keyboard(detection_id: str) -> dict:
    return {"inline_keyboard": [
        [{"text": "✅ Confirmă", "callback_data": f"d:{detection_id}:C"},
         {"text": "❌ Alarmă falsă", "callback_data": f"d:{detection_id}:F"}],
        [{"text": "🚨 Escaladează", "callback_data": f"d:{detection_id}:E"}],
    ]}


class Bot:
    def __init__(self, token: str, timeout: float = 15):
        self.token = token
        self.timeout = timeout
        self.s = requests.Session()

    def call(self, method: str, files=None, timeout: float | None = None, **params):
        url = f"{TELEGRAM_API}/bot{self.token}/{method}"
        if files:
            r = self.s.post(url, data={k: v if isinstance(v, str) else json.dumps(v)
                                       for k, v in params.items()}, files=files, timeout=timeout or 120)
        else:
            r = self.s.post(url, json=params, timeout=timeout or self.timeout)
        out = r.json()
        if not out.get("ok"):
            raise RuntimeError(f"telegram {method}: {out.get('description', r.status_code)}")
        return out.get("result")


class TelegramNotifier:
    def __init__(self, decide: Callable[[str, str, str], dict | None], bot_factory: Callable[[str], Bot] = Bot):
        """decide(detection_id, status, who) → web app answer (see /api/integrations/detection-decision)."""
        self.decide = decide
        self.bot_factory = bot_factory
        self.orgs: dict[str, dict] = {}      # organizationId -> {"token", "chats"}
        self.cams: dict[str, dict] = {}
        self.base_url: str | None = None
        self.bots: dict[str, Bot] = {}
        self.sent: dict[str, list] = {}      # detectionId -> [(token, chat_id, message_id, caption)]
        self._pollers: dict[str, threading.Event] = {}
        self._pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="notify")
        self._lock = threading.Lock()

    # -- config ------------------------------------------------------------------

    def set_config(self, cfg: dict | None, cams: list[dict]) -> None:
        self.cams = {c["id"]: c for c in cams}
        if cfg is None:
            return
        self.base_url = (cfg.get("baseUrl") or "").rstrip("/") or None
        self.orgs = {o["organizationId"]: {"token": o["botToken"], "chats": [str(c) for c in o["chats"]]}
                     for o in cfg.get("telegram", []) if o.get("botToken") and o.get("chats")}
        tokens = {o["token"] for o in self.orgs.values()}
        for tok in tokens:
            if tok not in self.bots:
                self.bots[tok] = self.bot_factory(tok)
            if tok not in self._pollers:
                stop = threading.Event()
                self._pollers[tok] = stop
                threading.Thread(target=self._poll, args=(tok, stop), daemon=True, name="telegram-poll").start()
                LOG.info("telegram notifications on (%d chat(s))",
                         sum(len(o["chats"]) for o in self.orgs.values() if o["token"] == tok))
        for tok in list(self._pollers):
            if tok not in tokens:
                self._pollers.pop(tok).set()

    def _chats_for_token(self, token: str) -> set[str]:
        return {c for o in self.orgs.values() if o["token"] == token for c in o["chats"]}

    # -- sending -------------------------------------------------------------------

    def on_alert(self, ev: dict) -> None:
        cam = self.cams.get(ev.get("cameraId") or "")
        org = self.orgs.get((cam or {}).get("organizationId") or "")
        if not cam or not org:
            return
        self._pool.submit(self._send, ev, cam, org)

    def _send(self, ev: dict, cam: dict, org: dict) -> None:
        bot = self.bots[org["token"]]
        text = caption(ev, cam, self.base_url)
        markup = keyboard(ev["detectionId"]) if ev.get("detectionId") else None
        snap = ev.get("snapshotPath")
        photo = snap if snap and os.path.isfile(snap) else None
        sent = []
        for chat in org["chats"]:
            try:
                extra = {"reply_markup": markup} if markup else {}
                if photo:
                    with open(photo, "rb") as f:
                        msg = bot.call("sendPhoto", files={"photo": ("alerta.jpg", f, "image/jpeg")},
                                       chat_id=chat, caption=text, **extra)
                else:
                    msg = bot.call("sendMessage", chat_id=chat, text=text, **extra)
                sent.append((org["token"], chat, msg["message_id"], text, bool(photo)))
            except Exception as e:  # noqa: BLE001
                LOG.warning("telegram send to %s: %s", chat, e)
        if ev.get("detectionId"):
            with self._lock:
                self.sent[ev["detectionId"]] = sent
                if len(self.sent) > 500:
                    self.sent.pop(next(iter(self.sent)))
        clip = ev.get("clipPath")
        if clip and sent:
            self._send_clip(bot, clip, sent)

    def _send_clip(self, bot: Bot, clip: str, sent: list) -> None:
        deadline = time.time() + CLIP_WAIT_S
        while time.time() < deadline and not os.path.isfile(clip):
            if not os.path.isfile(clip + ".part"):
                return  # cancelled
            time.sleep(1)
        if not os.path.isfile(clip) or os.path.getsize(clip) > MAX_VIDEO_BYTES:
            return
        for _tok, chat, mid, _text, _photo in sent:
            try:
                with open(clip, "rb") as f:
                    bot.call("sendVideo", files={"video": ("clip.mp4", f, "video/mp4")}, chat_id=chat,
                             reply_to_message_id=str(mid), supports_streaming="true", caption="Clip 30 s")
            except Exception as e:  # noqa: BLE001
                LOG.warning("telegram clip to %s: %s", chat, e)

    # -- buttons & commands ----------------------------------------------------------

    def _poll(self, token: str, stop: threading.Event) -> None:
        bot = self.bots[token]
        offset = 0
        while not stop.is_set():
            try:
                updates = self._get_updates(bot, offset)
            except Exception as e:  # noqa: BLE001
                LOG.warning("telegram poll: %s", e)
                stop.wait(10)
                continue
            for u in updates or []:
                offset = max(offset, u["update_id"] + 1)
                try:
                    self.handle_update(token, u)
                except Exception as e:  # noqa: BLE001
                    LOG.warning("telegram update: %s", e)

    @staticmethod
    def _get_updates(bot: Bot, offset: int):
        url = f"{TELEGRAM_API}/bot{bot.token}/getUpdates"
        r = bot.s.post(url, json={"offset": offset, "timeout": 25,
                                  "allowed_updates": ["message", "callback_query"]}, timeout=35)
        out = r.json()
        if not out.get("ok"):
            raise RuntimeError(out.get("description", r.status_code))
        return out["result"]

    def handle_update(self, token: str, u: dict) -> None:
        bot = self.bots[token]
        msg = u.get("message")
        if msg and str(msg.get("text", "")).split("@")[0] in ("/start", "/id"):
            chat = msg["chat"]
            bot.call("sendMessage", chat_id=chat["id"],
                     text=f"ID-ul acestui chat: {chat['id']}\nAdaugă-l în Dispecerat → Setări → Notificări pe telefon.")
            return
        cq = u.get("callback_query")
        if not cq:
            return
        chat_id = str(((cq.get("message") or {}).get("chat") or {}).get("id"))
        if chat_id not in self._chats_for_token(token):
            bot.call("answerCallbackQuery", callback_query_id=cq["id"], text="Chat neautorizat.")
            return
        parts = str(cq.get("data", "")).split(":")
        if len(parts) != 3 or parts[0] != "d" or parts[2] not in DECISIONS:
            bot.call("answerCallbackQuery", callback_query_id=cq["id"])
            return
        detection_id, (status, label) = parts[1], DECISIONS[parts[2]]
        user = cq.get("from") or {}
        who = " ".join(x for x in (user.get("first_name"), user.get("last_name")) if x) or "telefon"
        if user.get("username"):
            who += f" (@{user['username']})"
        res = self.decide(detection_id, status, who)
        if res is None:
            bot.call("answerCallbackQuery", callback_query_id=cq["id"], text="Serverul nu răspunde, încearcă din nou.")
            return
        if res.get("ok"):
            line = f"{label} de {who} (telefon)"
            bot.call("answerCallbackQuery", callback_query_id=cq["id"], text=f"Salvat: {res.get('label', label)}")
        else:
            line = f"Deja preluat de {res.get('by', 'dispecer')}: {res.get('label', res.get('status', ''))}"
            bot.call("answerCallbackQuery", callback_query_id=cq["id"], text=line)
        self._mark_decided(detection_id, line, fallback=(token, chat_id, cq["message"]["message_id"],
                                                         cq["message"].get("caption") or cq["message"].get("text") or "",
                                                         "caption" in cq["message"]))

    def _mark_decided(self, detection_id: str, line: str, fallback: tuple) -> None:
        with self._lock:
            sent = list(self.sent.get(detection_id) or [fallback])
        for tok, chat, mid, text, is_photo in sent:
            try:
                new_text = f"{text}\n\n{line}"
                if is_photo:
                    self.bots[tok].call("editMessageCaption", chat_id=chat, message_id=mid, caption=new_text,
                                        reply_markup={"inline_keyboard": []})
                else:
                    self.bots[tok].call("editMessageText", chat_id=chat, message_id=mid, text=new_text,
                                        reply_markup={"inline_keyboard": []})
            except Exception as e:  # noqa: BLE001
                LOG.debug("telegram edit: %s", e)

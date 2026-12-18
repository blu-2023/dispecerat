"""
Dispecerat YOLO worker — rulează DOAR pe server (placa video a serverului).

Serverul nu mai transmite video către PC-uri: fiecare PC își ia camerele
direct. Worker-ul își trage singur camerele, doar pentru detecție, și trimite
la PC-uri numai alertele.

Per cameră (dintre cele cu yoloEnabled=true):
  - streams.CameraReader citește SUBSTREAM-ul cu PyAV și decodează doar
    cadrele cheie (keyframes) — ieftin pentru sute de camere; decodare
    completă doar cât timp se verifică o detecție.
  - Motion gating: YOLO rulează doar când cadrul diferă de precedentul.
  - detector.Detector rulează YOLO în loturi (batch) pe GPU pentru toate
    camerele, apoi verificarea pe ~8 s (vot majoritar) înainte de alertă.
  - Alerta: broadcast pe WebSocket (:4002) către consola web/Electron +
    POST audit la /api/integrations/yolo.

Reload periodic al listei de camere (la 60s) — pickup pentru camere noi.
"""
import os
import socket
import json
import time
import asyncio
import threading
import logging
from pathlib import Path

# Load .env from project root (one level up).
try:
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parents[1] / ".env")
except Exception:
    pass

from datetime import datetime, timezone

import requests
import cv2
import websockets

try:
    import torch
except Exception:
    torch = None

try:
    from ultralytics import YOLO
except Exception:
    YOLO = None

from detector import Detector
from health import HealthMonitor
from responder import Responder
from anpr import AnprManager
from notify import TelegramNotifier
from thermal import TemperatureMonitor

LOG = logging.getLogger("yolo")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")

WEB = os.environ.get("WEB_BASE_URL", "http://127.0.0.1:3000")
TOKEN = os.environ.get("YOLO_INGEST_TOKEN", "dev-token")
WS_HOST = os.environ.get("YOLO_WS_HOST", "0.0.0.0")
WS_PORT = int(os.environ.get("YOLO_WS_PORT", "4002"))
MODEL_NAME = os.environ.get("YOLO_MODEL", "yolov8n.pt")
# Detection thresholds (YOLO_CONFIDENCE, YOLO_SAMPLE_SECONDS, ...) live in detector.py.
SNAPSHOTS_DIR = Path(os.environ.get("YOLO_SNAPSHOTS_DIR", str(Path(__file__).resolve().parent / "snapshots")))
SNAPSHOTS_DIR.mkdir(parents=True, exist_ok=True)
# 30 s event clips (with a few seconds before the event), served by the web app.
CLIPS_DIR = Path(os.environ.get("YOLO_CLIPS_DIR", str(Path(__file__).resolve().parent / "clips")))
CLIPS_DIR.mkdir(parents=True, exist_ok=True)


def pick_device():
    requested = os.environ.get("YOLO_DEVICE")
    if requested:
        LOG.info("device explicitly set: %s", requested)
        return requested
    if torch is not None and torch.cuda.is_available():
        try:
            name = torch.cuda.get_device_name(0)
        except Exception:
            name = "?"
        LOG.info("CUDA detected (%s) — using cuda:0", name)
        return "cuda:0"
    LOG.warning("No CUDA — falling back to CPU. Detection latency on many cameras may be high.")
    return "cpu"


DEVICE = pick_device()

clients: set = set()
clients_lock = threading.Lock()
loop_ref: asyncio.AbstractEventLoop = None  # set by main()
event_queue: "asyncio.Queue[dict]" = None
detector: "Detector" = None
responder: "Responder" = None
anpr: "AnprManager" = None
notifier: "TelegramNotifier" = None
thermal: "TemperatureMonitor" = None
model = None


def detection_cameras(cams: list[dict]) -> list[dict]:
    """Cameras the detector reads: those with YOLO on, plus PTZ cameras linked
    for tracking (read only to follow a target, never to raise alerts)."""
    ptz_ids = {((c.get("alertActions") or {}).get("ptz") or {}).get("cameraId") for c in cams}
    out = []
    for c in cams:
        if not c.get("rtspUrl"):
            continue
        if c.get("yoloEnabled"):
            out.append(c)
        elif c["id"] in ptz_ids:
            out.append({**c, "trackOnly": True})
    return out


def load_cameras():
    """Fetch the full camera list from the web app (token-protected endpoint).

    Returns None when the web app can't be reached, so running cameras are
    kept instead of all being stopped.
    """
    try:
        r = requests.get(f"{WEB}/api/cameras/public", headers={"x-yolo-token": TOKEN}, timeout=5)
        if r.ok:
            return r.json()
        LOG.warning("cameras endpoint returned %s", r.status_code)
    except Exception as e:
        LOG.warning("cannot fetch cameras: %s", e)
    return None


def post_audit(ev) -> str | None:
    """Save the event in the web app; returns the detection id, if saved."""
    try:
        r = requests.post(f"{WEB}/api/integrations/yolo", json=ev, headers={"x-yolo-token": TOKEN}, timeout=2)
        if r.ok:
            return r.json().get("id")
    except Exception:
        pass
    return None


def save_snapshot(camera_id: str, frame) -> str | None:
    try:
        fname = SNAPSHOTS_DIR / f"{camera_id}-{int(time.time())}.jpg"
        cv2.imwrite(str(fname), frame, [int(cv2.IMWRITE_JPEG_QUALITY), 80])
        return str(fname)
    except Exception:
        return None


def push_factory():
    def push(ev):
        if loop_ref is None:
            return
        loop_ref.call_soon_threadsafe(event_queue.put_nowait, ev)
    return push


async def ws_handler(ws):
    with clients_lock:
        clients.add(ws)
    LOG.info("ws client connected (%d total)", len(clients))
    try:
        async for _ in ws:
            pass
    finally:
        with clients_lock:
            clients.discard(ws)


async def broadcaster():
    while True:
        ev = await event_queue.get()
        if ev.get("type") in ("health", "action"):
            msg = json.dumps(ev)
            with clients_lock:
                targets = list(clients)
            for ws in targets:
                try:
                    await ws.send(msg)
                except Exception:
                    pass
            continue
        # Save first, so the alert carries detectionId and the dispatcher's
        # decision (confirmed / false alarm / escalated) lands on the record.
        # If the web app is down the alert still goes out, without an id.
        detection_id = await asyncio.to_thread(post_audit, ev)
        if detection_id:
            ev = {**ev, "detectionId": detection_id}
        try:
            notifier.on_alert(ev)  # phones (Telegram), in its own threads
        except Exception as e:  # noqa: BLE001
            LOG.warning("phone notification: %s", e)
        # PTZ to the target / talk-down, as set on the camera (own threads).
        try:
            responder.on_alert(ev)
        except Exception as e:  # noqa: BLE001
            LOG.warning("alert actions: %s", e)
        with clients_lock:
            targets = list(clients)
        msg = json.dumps(ev)
        for ws in targets:
            try:
                await ws.send(msg)
            except Exception:
                pass


# -- primary / standby ----------------------------------------------------------
# Several workers can run (e.g. a second GPU server); only the one holding the
# lease from the web app reads cameras and raises alerts. If it stops, a
# standby takes over within WORKER_LEASE_SECONDS (30 s); a primary that comes
# back takes the work back.
WORKER_NAME = os.environ.get("WORKER_NAME") or socket.gethostname()
WORKER_ROLE = "standby" if os.environ.get("WORKER_ROLE", "primary").lower() == "standby" else "primary"
# Address other machines use to reach this worker (consoles' WebSocket, the
# web app's PTZ / talk-down buttons). Empty = same machine as the web app.
WORKER_PUBLIC_HOST = os.environ.get("WORKER_PUBLIC_HOST", "")
LEASE_EVERY = float(os.environ.get("WORKER_LEASE_CHECK_SECONDS", "10"))
is_leader = False
last_cams: list | None = None


def lease_payload() -> dict:
    p = {"name": WORKER_NAME, "role": WORKER_ROLE, "info": {"device": DEVICE}}
    if WORKER_PUBLIC_HOST:
        p["wsUrl"] = f"ws://{WORKER_PUBLIC_HOST}:{WS_PORT}"
        p["actionsUrl"] = f"http://{WORKER_PUBLIC_HOST}:{ACTIONS_PORT}"
    return p


def ask_lease() -> bool | None:
    """True / False = leader or not; None = web app unreachable (keep the current state)."""
    try:
        r = requests.post(f"{WEB}/api/integrations/worker-lease", json=lease_payload(),
                          headers={"x-yolo-token": TOKEN}, timeout=5)
        if r.status_code == 404:  # older web app without failover: run as before
            return True
        if r.ok:
            return bool(r.json().get("leader"))
        LOG.warning("lease: HTTP %s", r.status_code)
    except Exception as e:  # noqa: BLE001
        LOG.warning("lease: %s", e)
    return None


def apply_cameras(cams: list) -> None:
    responder.set_cameras(cams)
    if is_leader:
        anpr.set_cameras(cams)
        thermal.set_cameras(cams)
        notifier.set_config(load_notify_config(), cams)
        detector.set_cameras(detection_cameras(cams))
    else:  # standby: read nothing, answer no Telegram buttons
        anpr.set_cameras([])
        thermal.set_cameras([])
        notifier.set_config({"telegram": []}, cams)
        detector.set_cameras([])


async def lease_loop():
    global is_leader
    while True:
        leader = await asyncio.to_thread(ask_lease)
        if leader is not None and leader != is_leader:
            is_leader = leader
            LOG.warning("%s is now %s", WORKER_NAME, "ACTIVE (running detection)" if leader else "STANDBY")
            if last_cams is not None:
                await asyncio.to_thread(apply_cameras, last_cams)
        await asyncio.sleep(LEASE_EVERY)


async def reload_loop():
    """Periodically reload cameras; the detector starts/stops their readers."""
    global last_cams
    while True:
        cams = await asyncio.to_thread(load_cameras)
        if cams is not None:
            last_cams = cams
            await asyncio.to_thread(apply_cameras, cams)
        await asyncio.sleep(60)


def fetch_audio(name: str) -> bytes | None:
    """The talk-down message uploaded in Setări."""
    try:
        r = requests.get(f"{WEB}/api/audio/{name}", headers={"x-yolo-token": TOKEN}, timeout=10)
        if r.ok:
            return r.content
        LOG.warning("talk-down audio %s: HTTP %s", name, r.status_code)
    except Exception as e:  # noqa: BLE001
        LOG.warning("talk-down audio %s: %s", name, e)
    return None


def load_notify_config() -> dict | None:
    try:
        r = requests.get(f"{WEB}/api/integrations/notify-config", headers={"x-yolo-token": TOKEN}, timeout=5)
        if r.ok:
            return r.json()
    except Exception as e:  # noqa: BLE001
        LOG.warning("notify config: %s", e)
    return None


def decide_from_phone(detection_id: str, status: str, who: str) -> dict | None:
    """A Telegram button: save the decision; 409 = someone already decided."""
    try:
        r = requests.post(f"{WEB}/api/integrations/detection-decision", headers={"x-yolo-token": TOKEN},
                          json={"detectionId": detection_id, "status": status, "by": who}, timeout=5)
        if r.status_code in (200, 409):
            return r.json()
    except Exception as e:  # noqa: BLE001
        LOG.warning("phone decision: %s", e)
    return None


def post_plate(read: dict) -> dict | None:
    """Save a plate read; the web app answers with the list match and whether to alert."""
    try:
        r = requests.post(f"{WEB}/api/integrations/plate", json=read, headers={"x-yolo-token": TOKEN}, timeout=3)
        if r.ok:
            return r.json()
        LOG.warning("plate %s: HTTP %s", read.get("plate"), r.status_code)
    except Exception as e:  # noqa: BLE001
        LOG.warning("plate %s: %s", read.get("plate"), e)
    return None


ANPR_LISTEN_HOST = os.environ.get("ANPR_LISTEN_HOST", "0.0.0.0")
ANPR_LISTEN_PORT = int(os.environ.get("ANPR_LISTEN_PORT", "4004"))


def start_anpr_listener():
    """ANPR cameras push their reads here (Hikvision "HTTP Listening"):
    POST http://<server>:4004/anpr/<YOLO_INGEST_TOKEN>.
    Thermal cameras push temperature / fire events to /event/<YOLO_INGEST_TOKEN>."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers.get("content-length") or 0))
            path = self.path.split("?")[0].rstrip("/")
            if path not in (f"/anpr/{TOKEN}", f"/event/{TOKEN}"):
                self.send_response(404)
                self.end_headers()
                return
            try:
                target = anpr if path.startswith("/anpr/") else thermal
                target.handle_push(body, self.headers.get("content-type") or "", self.client_address[0])
            except Exception as e:  # noqa: BLE001
                LOG.warning("camera push %s: %s", path.split("/")[1], e)
            self.send_response(200)
            self.send_header("content-length", "0")
            self.end_headers()

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer((ANPR_LISTEN_HOST, ANPR_LISTEN_PORT), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True, name="anpr-http").start()
    LOG.info("ANPR listener on %s:%d", ANPR_LISTEN_HOST, ANPR_LISTEN_PORT)
    return srv


ACTIONS_HOST = os.environ.get("YOLO_ACTIONS_HOST", "0.0.0.0" if os.environ.get("WORKER_PUBLIC_HOST") else "127.0.0.1")
ACTIONS_PORT = int(os.environ.get("YOLO_ACTIONS_PORT", "4003"))


EXTERNAL_LABELS = {"alarm", "access", "fire", "temperature"}


def external_alert(body: dict) -> dict:
    cam_id = str(body.get("cameraId") or "")
    label = str(body.get("label") or "")
    if not cam_id or label not in EXTERNAL_LABELS:
        raise ValueError("cameraId and label (alarm | access | fire | temperature) required")
    snap, clip = detector.capture(cam_id) if detector is not None else (None, None)
    ev = {"cameraId": cam_id, "label": label, "detail": str(body.get("detail") or "")[:200],
          "confidence": 1.0, "ts": datetime.now(timezone.utc).isoformat(),
          "snapshotPath": snap, "clipPath": clip,
          "verification": {"verified": True, "category": label}}
    LOG.info("EXTERNAL %s %s: %s", cam_id, label, ev["detail"])
    loop_ref.call_soon_threadsafe(event_queue.put_nowait, ev)
    return {"ok": True, "message": "alert sent", "snapshot": bool(snap), "clip": bool(clip)}


def start_actions_server():
    """Dispatcher's buttons (talk-down, PTZ), forwarded by the web app:
    POST /action {"cameraId": "...", "action": "talkdown" | "ptz" | "ptz_stop"}.
    Alarms from the alarm panel / access control, linked to a camera:
    POST /alert {"cameraId": "...", "label": "alarm" | "access", "detail": "..."}
    → same path as an AI alert (saved, consoles, phones, PTZ / talk-down),
    with a snapshot and a 30 s clip if this worker reads the camera."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.headers.get("x-yolo-token") != TOKEN:
                return self._reply(401, {"ok": False, "message": "unauthorized"})
            if self.path not in ("/action", "/alert"):
                return self._reply(404, {"ok": False, "message": "not found"})
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
                if self.path == "/alert":
                    return self._reply(200, external_alert(body))
                ok, message = responder.command(str(body.get("cameraId") or ""), str(body.get("action") or ""))
            except Exception as e:  # noqa: BLE001
                return self._reply(400, {"ok": False, "message": str(e)[:200]})
            self._reply(200 if ok else 409, {"ok": ok, "message": message})

        def _reply(self, code, obj):
            data = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer((ACTIONS_HOST, ACTIONS_PORT), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True, name="actions-http").start()
    LOG.info("actions server on %s:%d", ACTIONS_HOST, ACTIONS_PORT)
    return srv


HEALTH_CHECK_EVERY = float(os.environ.get("HEALTH_CHECK_SECONDS", "5"))
HEALTH_REPORT_EVERY = float(os.environ.get("HEALTH_REPORT_SECONDS", "30"))


async def health_loop():
    """Watch every camera (offline / covered) and report to the consoles and the web app."""
    monitor = HealthMonitor()
    last_report = 0.0
    while True:
        await asyncio.sleep(HEALTH_CHECK_EVERY)
        try:
            changes = await asyncio.to_thread(monitor.update, detector.health_samples())
        except Exception as e:
            LOG.warning("health check failed: %s", e)
            continue
        for c in changes:
            # "healthCameraId", not "cameraId": older wall pages treat any
            # message with cameraId as a detection.
            msg = {"type": "health", "healthCameraId": c["cameraId"], "status": c["status"],
                   "reason": c["reason"], "message": c["message"],
                   "ts": datetime.now(timezone.utc).isoformat()}
            loop_ref.call_soon_threadsafe(event_queue.put_nowait, msg)
        now = time.time()
        if changes or now - last_report >= HEALTH_REPORT_EVERY:
            last_report = now
            if not is_leader:
                continue
            payload = {"cameras": monitor.report(), "changes": changes,
                       "worker": {"device": DEVICE, "name": WORKER_NAME, "role": WORKER_ROLE}}
            try:
                await asyncio.to_thread(requests.post, f"{WEB}/api/integrations/health", json=payload,
                                        headers={"x-yolo-token": TOKEN}, timeout=5)
            except Exception as e:
                LOG.warning("health report failed: %s", e)


DAILY_REPORT_AT = os.environ.get("DAILY_REPORT_AT", "07:00").strip()  # "" = off


async def daily_report_loop():
    """Each day at DAILY_REPORT_AT (server time) ask the web app to e-mail
    yesterday's AI events report to the recipients set in Setări."""
    if not DAILY_REPORT_AT:
        return
    try:
        hh, mm = (int(x) for x in DAILY_REPORT_AT.split(":"))
    except ValueError:
        LOG.warning("DAILY_REPORT_AT=%r invalid (use HH:MM) — daily report off", DAILY_REPORT_AT)
        return
    from datetime import datetime, timedelta
    while True:
        now = datetime.now()
        nxt = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if nxt <= now:
            nxt += timedelta(days=1)
        await asyncio.sleep((nxt - now).total_seconds())
        if not is_leader:
            await asyncio.sleep(61)
            continue
        try:
            r = await asyncio.to_thread(
                requests.post, f"{WEB}/api/reports/daily", headers={"x-yolo-token": TOKEN}, timeout=60)
            LOG.info("daily report: %s %s", r.status_code, r.text[:300])
        except Exception as e:
            LOG.warning("daily report failed: %s", e)
        if datetime.now().day == 1:
            # monthly indicators for the month that just ended
            try:
                r = await asyncio.to_thread(
                    requests.post, f"{WEB}/api/reports/monthly", headers={"x-yolo-token": TOKEN}, timeout=120)
                LOG.info("monthly report: %s %s", r.status_code, r.text[:300])
            except Exception as e:
                LOG.warning("monthly report failed: %s", e)
        await asyncio.sleep(61)


RETENTION_AT = os.environ.get("RETENTION_AT", "03:30").strip()  # "" = off


async def retention_loop():
    """Once a day ask the web app to delete data older than each
    organization's retention (Setări → Securitate): alerts with their clips
    and snapshots, plate reads, access events, old audit entries."""
    if not RETENTION_AT:
        return
    try:
        hh, mm = (int(x) for x in RETENTION_AT.split(":"))
    except ValueError:
        LOG.warning("RETENTION_AT=%r invalid (use HH:MM) — retention off", RETENTION_AT)
        return
    from datetime import datetime, timedelta
    while True:
        now = datetime.now()
        nxt = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if nxt <= now:
            nxt += timedelta(days=1)
        await asyncio.sleep((nxt - now).total_seconds())
        if is_leader:
            try:
                r = await asyncio.to_thread(
                    requests.post, f"{WEB}/api/maintenance/retention", headers={"x-yolo-token": TOKEN}, timeout=300)
                LOG.info("retention: %s %s", r.status_code, r.text[:300])
            except Exception as e:
                LOG.warning("retention failed: %s", e)
        await asyncio.sleep(61)


async def main():
    global loop_ref, event_queue, model, detector, responder, anpr, notifier, thermal
    loop_ref = asyncio.get_running_loop()
    event_queue = asyncio.Queue()

    if YOLO is None:
        LOG.error("ultralytics not installed — install with `pip install ultralytics` and restart.")
    else:
        LOG.info("loading model %s on %s", MODEL_NAME, DEVICE)
        model = YOLO(MODEL_NAME)

    detector = Detector(model, DEVICE, push_factory(), save_snapshot, clips_dir=str(CLIPS_DIR))
    detector.start()
    responder = Responder(detector, fetch_audio=fetch_audio, notify=push_factory())
    start_actions_server()
    notifier = TelegramNotifier(decide_from_phone)
    anpr = AnprManager(post_plate, push_factory(), save_snapshot, clips_dir=str(CLIPS_DIR))
    anpr.start()
    thermal = TemperatureMonitor(
        lambda cam_id, label, detail: external_alert({"cameraId": cam_id, "label": label, "detail": detail}))
    thermal.start()
    start_anpr_listener()

    asyncio.create_task(broadcaster())
    asyncio.create_task(lease_loop())
    asyncio.create_task(reload_loop())
    asyncio.create_task(daily_report_loop())
    asyncio.create_task(retention_loop())
    asyncio.create_task(health_loop())

    LOG.info("ws server on %s:%d", WS_HOST, WS_PORT)
    async with websockets.serve(ws_handler, WS_HOST, WS_PORT):
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())

"""Licence plate reading (ANPR).

Two sources, same flow afterwards:
  * "ai":     the server reads the camera's MAIN stream (plates are too small
              on the substream) and runs fast-alpr (plate detector + OCR, ONNX)
              on frames with motion.
  * "camera": a Hikvision ANPR camera pushes its own reads to the worker
              ("HTTP Listening", port 4004, URL /anpr/<YOLO_INGEST_TOKEN>).

Each read goes to the web app (/api/integrations/plate), which matches the
white / black lists and says whether to alert. An alert goes out like any
detection (label "plate"), with a snapshot and, for "ai", a 30 s clip.
"""
from __future__ import annotations

import logging
import os
import re
import threading
import time
from email.parser import BytesParser
from email.policy import HTTP
from typing import Callable
from urllib.parse import urlsplit

import cv2
import numpy as np

from detector import motion_changed, now_iso, small_gray
from streams import CameraReader

LOG = logging.getLogger("anpr")

ANPR_EVERY = float(os.environ.get("ANPR_SAMPLE_SECONDS", "1.0"))
ANPR_MIN_CONF = float(os.environ.get("ANPR_MIN_CONFIDENCE", "0.8"))   # mean OCR confidence
ANPR_REPEAT_S = float(os.environ.get("ANPR_REPEAT_SECONDS", "120"))   # same plate, same camera
ANPR_DETECTOR = os.environ.get("ANPR_DETECTOR_MODEL", "yolo-v9-t-384-license-plate-end2end")
ANPR_OCR = os.environ.get("ANPR_OCR_MODEL", "cct-xs-v2-global-model")
PLATE_RE = re.compile(r"^[A-Z0-9]{4,12}$")


def normalize_plate(p: str | None) -> str:
    return re.sub(r"[^A-Z0-9]", "", (p or "").upper())[:12]


def near(a: str, b: str) -> bool:
    """Same plate or one character off (OCR noise between frames)."""
    if a == b:
        return True
    if abs(len(a) - len(b)) > 1:
        return False
    if len(a) == len(b):
        return sum(x != y for x, y in zip(a, b)) <= 1
    short, long_ = (a, b) if len(a) < len(b) else (b, a)
    return any(long_[:i] + long_[i + 1:] == short for i in range(len(long_)))


def load_alpr():
    from fast_alpr import ALPR  # optional dependency: pip install "fast-alpr[onnx]"
    return ALPR(detector_model=ANPR_DETECTOR, ocr_model=ANPR_OCR, ocr_device="auto")


def mark_plate(image: np.ndarray, box: tuple | None, text: str) -> np.ndarray:
    out = image.copy()
    if box:
        x1, y1, x2, y2 = (int(v) for v in box)
        cv2.rectangle(out, (x1, y1), (x2, y2), (0, 0, 255), 3)
        cv2.putText(out, text, (x1, max(25, y1 - 10)), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0, 0, 255), 3)
    return out


# -- Hikvision ANPR push ----------------------------------------------------------

def _tag(xml: str, name: str) -> str | None:
    m = re.search(rf"<(?:\w+:)?{name}>\s*([^<]*?)\s*</(?:\w+:)?{name}>", xml)
    return m.group(1) if m else None


def parse_hikvision(body: bytes, content_type: str) -> dict | None:
    """Plate, confidence (0..1) and best picture from a Hikvision event push.
    Returns None for heartbeats and other events."""
    xml, pictures = "", {}
    if "multipart" in (content_type or "").lower():
        msg = BytesParser(policy=HTTP).parsebytes(b"Content-Type: " + content_type.encode() + b"\r\n\r\n" + body)
        for part in msg.iter_parts():
            data = part.get_payload(decode=True) or b""
            ctype = part.get_content_type()
            name = (part.get_param("name", header="content-disposition") or part.get_filename() or "").lower()
            if "xml" in ctype or name.endswith(".xml"):
                xml = data.decode("utf-8", "replace")
            elif ctype.startswith("image/") or name.endswith(".jpg"):
                pictures[name or f"img{len(pictures)}"] = data
    else:
        xml = body.decode("utf-8", "replace")
    plate = normalize_plate(_tag(xml, "licensePlate"))
    if not PLATE_RE.match(plate):
        return None
    conf = _tag(xml, "confidenceLevel")
    try:
        confidence = max(0.0, min(1.0, float(conf) / 100.0)) if conf else 0.9
    except ValueError:
        confidence = 0.9
    pic = None
    for key in ("detectionpicture.jpg", "licenseplatepicture.jpg"):
        if key in pictures:
            pic = pictures[key]
            break
    if pic is None and pictures:
        pic = max(pictures.values(), key=len)
    return {"plate": plate, "confidence": confidence, "picture": pic,
            "ip": _tag(xml, "ipAddress")}


# -- manager ----------------------------------------------------------------------

class AnprManager(threading.Thread):
    def __init__(self, post_plate: Callable[[dict], dict | None], push: Callable[[dict], None],
                 save_snapshot: Callable[[str, np.ndarray], str | None],
                 reader_factory: Callable[[dict], CameraReader] | None = None,
                 alpr_factory: Callable[[], object] = load_alpr, clips_dir: str | None = None):
        super().__init__(daemon=True, name="anpr")
        self.post_plate = post_plate
        self.push = push
        self.save_snapshot = save_snapshot
        self.reader_factory = reader_factory or (
            lambda cam: CameraReader(cam["id"] + ":anpr", cam["rtspUrl"], use_substream=False))
        self.alpr_factory = alpr_factory
        self.clips_dir = clips_dir
        self.alpr = None
        self._alpr_failed = False
        self.readers: dict[str, dict] = {}   # cameraId -> {cam, reader, last_seq, last_run, last_gray}
        self.native: dict[str, dict] = {}    # camera IP -> cam
        self.recent: dict[str, dict[str, float]] = {}
        self._lock = threading.Lock()
        self._stop = threading.Event()

    def set_cameras(self, cams: list[dict]) -> None:
        ai = {c["id"]: c for c in cams if c.get("anprMode") == "ai" and c.get("rtspUrl")}
        with self._lock:
            for cid, st in list(self.readers.items()):
                if cid not in ai or ai[cid]["rtspUrl"] != st["cam"]["rtspUrl"]:
                    st["reader"].stop()
                    del self.readers[cid]
                    LOG.info("ANPR stopped on %s", cid)
            for cid, cam in ai.items():
                if cid in self.readers:
                    self.readers[cid]["cam"] = cam
                    continue
                reader = self.reader_factory(cam)
                reader.start()
                self.readers[cid] = {"cam": cam, "reader": reader, "last_seq": 0, "last_run": 0.0, "last_gray": None}
                LOG.info("ANPR (AI) started on %s (%s)", cid, cam.get("name", ""))
            self.native = {}
            for c in cams:
                if c.get("anprMode") == "camera":
                    host = urlsplit(c.get("rtspUrl") or "").hostname
                    if host:
                        self.native[host] = c

    def stop(self) -> None:
        self._stop.set()
        with self._lock:
            for st in self.readers.values():
                st["reader"].stop()

    # -- AI reading --------------------------------------------------------------

    def _model(self):
        if self.alpr is None and not self._alpr_failed:
            try:
                self.alpr = self.alpr_factory()
                LOG.info("ANPR model loaded (%s + %s)", ANPR_DETECTOR, ANPR_OCR)
            except Exception as e:  # noqa: BLE001
                self._alpr_failed = True
                LOG.error("ANPR unavailable — install with: pip install \"fast-alpr[onnx]\" (%s)", e)
        return self.alpr

    def run(self) -> None:
        while not self._stop.is_set():
            if not self.step():
                self._stop.wait(0.1)

    def step(self, now: float | None = None) -> int:
        now = time.time() if now is None else now
        with self._lock:
            states = list(self.readers.values())
        done = 0
        for st in states:
            frame = st["reader"].latest()
            if frame is None or frame.seq == st["last_seq"] or now - st["last_run"] < ANPR_EVERY:
                continue
            st["last_seq"], st["last_run"] = frame.seq, now
            gray = small_gray(frame.image)
            moved = motion_changed(gray, st["last_gray"])
            st["last_gray"] = gray
            if not moved:
                continue
            model = self._model()
            if model is None:
                continue
            try:
                results = model.predict(frame.image)
            except Exception as e:  # noqa: BLE001
                LOG.warning("ANPR error on %s: %s", st["cam"]["id"], e)
                continue
            done += 1
            for r in results:
                ocr = getattr(r, "ocr", None)
                if not ocr or not ocr.text:
                    continue
                confs = ocr.confidence if isinstance(ocr.confidence, (list, tuple)) else [ocr.confidence]
                text = normalize_plate(ocr.text)
                conf = float(np.mean(confs[:len(text)] or [0]))
                bb = r.detection.bounding_box
                self.handle_plate(st["cam"], text, conf, "ai", image=frame.image,
                                  box=(bb.x1, bb.y1, bb.x2, bb.y2), reader=st["reader"], now=now)
        return done

    # -- camera push --------------------------------------------------------------

    def handle_push(self, body: bytes, content_type: str, client_ip: str) -> bool:
        ev = parse_hikvision(body, content_type)
        if ev is None:
            return False
        cam = self.native.get(client_ip) or (self.native.get(ev["ip"]) if ev.get("ip") else None)
        if cam is None:
            LOG.warning("ANPR push from %s (%s) — no camera with ANPR mode 'camera' at that IP", client_ip, ev["plate"])
            return False
        image = None
        if ev["picture"]:
            image = cv2.imdecode(np.frombuffer(ev["picture"], np.uint8), cv2.IMREAD_COLOR)
        self.handle_plate(cam, ev["plate"], ev["confidence"], "camera", image=image)
        return True

    # -- common -------------------------------------------------------------------

    def handle_plate(self, cam: dict, plate: str, conf: float, source: str, image: np.ndarray | None = None,
                     box: tuple | None = None, reader: CameraReader | None = None,
                     now: float | None = None) -> dict | None:
        now = time.time() if now is None else now
        plate = normalize_plate(plate)
        if not PLATE_RE.match(plate) or (source == "ai" and conf < ANPR_MIN_CONF):
            return None
        recent = self.recent.setdefault(cam["id"], {})
        for p, t in list(recent.items()):
            if now - t > ANPR_REPEAT_S:
                del recent[p]
        if any(near(plate, p) for p in recent):
            recent[plate] = now
            return None
        recent[plate] = now
        snap = self.save_snapshot(cam["id"], mark_plate(image, box, plate)) if image is not None else None
        LOG.info("PLATE %s %s conf=%.2f (%s)", cam["id"], plate, conf, source)
        res = self.post_plate({"cameraId": cam["id"], "plate": plate, "confidence": round(conf, 3),
                               "source": source, "snapshotPath": snap})
        if not res or not res.get("alert"):
            return res
        clip = None
        if reader is not None and self.clips_dir:
            clip = reader.start_clip(os.path.join(self.clips_dir, f"{cam['id']}-{int(now)}.mp4"))
        who = f" ({res['label']})" if res.get("label") else ""
        near_txt = f" ≈ {res['matched']}" if res.get("fuzzy") and res.get("matched") else ""
        self.push({
            "cameraId": cam["id"], "label": "plate", "plate": plate,
            "plateList": res.get("list"), "plateReadId": res.get("id"),
            "detail": f"{plate}{near_txt}: {res.get('reason') or 'alertă'}{who}",
            "confidence": round(conf, 3), "ts": now_iso(), "snapshotPath": snap, "clipPath": clip,
            "verification": {"verified": not res.get("fuzzy"), "category": "plate"},
        })
        return res

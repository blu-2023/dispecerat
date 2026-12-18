"""
Detection loop of the YOLO worker: one thread for all cameras.

For every camera it takes the newest frame from its CameraReader, runs a cheap
motion check, and collects the frames that need YOLO. Those frames are run
through the model together, in batches, which keeps the GPU busy instead of
making one small call per camera.

Detection rules are the same as before this rewrite:
  * alarmType person / vehicle / both: a hit needs conf >= YOLO_HIGH_CONFIDENCE
    and a plausible box size; YOLO_REQUIRED_HITS hits in a row (no gap > 5 s)
    start a verification;
  * verification samples YOLO_VERIFY_FRAMES frames over YOLO_VERIFY_SECONDS
    and alerts only if the majority (>= YOLO_VERIFY_THRESHOLD) agrees;
  * alarmType motion: alert on motion alone, no YOLO.
Verification now reuses the camera's existing substream connection, so it no
longer opens a second RTSP session or waits in a queue behind other cameras.

Per-camera rules (rules.py): only detections whose box stands inside the
camera's zones count, motion is measured only inside the zones, and nothing
is analysed while the camera is outside its arming schedule.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable

import cv2
import numpy as np

from rules import box_in_zones, is_armed, parse_schedule, parse_zones
from streams import CameraReader, Frame

LOG = logging.getLogger("yolo.detector")

CONF = float(os.environ.get("YOLO_CONFIDENCE", "0.45"))
SAMPLE_EVERY = float(os.environ.get("YOLO_SAMPLE_SECONDS", "1.5"))
COOLDOWN = float(os.environ.get("YOLO_COOLDOWN_SECONDS", "8"))
MOTION_THRESHOLD = float(os.environ.get("YOLO_MOTION_THRESHOLD", "0.012"))  # frac of pixels changed
REQUIRED_HITS = int(os.environ.get("YOLO_REQUIRED_HITS", "2"))
HIGH_CONF = float(os.environ.get("YOLO_HIGH_CONFIDENCE", "0.65"))
MIN_BBOX_RATIO = float(os.environ.get("YOLO_MIN_BBOX_RATIO", "0.01"))
MAX_BBOX_RATIO = float(os.environ.get("YOLO_MAX_BBOX_RATIO", "0.6"))
VERIFY_DURATION = float(os.environ.get("YOLO_VERIFY_SECONDS", "8"))
VERIFY_FRAMES = int(os.environ.get("YOLO_VERIFY_FRAMES", "12"))
VERIFY_THRESHOLD = float(os.environ.get("YOLO_VERIFY_THRESHOLD", "0.50"))
VERIFY_HIGH_CONF = float(os.environ.get("YOLO_VERIFY_HIGH_CONF", "0.55"))
VERIFY_PREDICT_CONF = 0.30
MAX_VERIFYING = int(os.environ.get("YOLO_MAX_VERIFYING", "32"))
BATCH_SIZE = int(os.environ.get("YOLO_BATCH_SIZE", "16"))
IMGSZ = int(os.environ.get("YOLO_IMGSZ", "640"))
HIT_GAP_RESET = 5.0

LABELS = {0: "person", 1: "bicycle", 2: "car", 3: "motorcycle", 5: "bus", 7: "truck",
          14: "bird", 15: "cat", 16: "dog", 17: "horse", 18: "sheep", 19: "cow",
          20: "elephant", 21: "bear", 22: "zebra", 23: "giraffe"}
PERSON_IDS = {0}
VEHICLE_IDS = {1, 2, 3, 5, 7}
ANIMAL_IDS = {14, 15, 16, 17, 18, 19, 20, 21, 22, 23}
ALL_CLASSES = sorted(LABELS)


def detect_classes(alarm_type: str) -> set[int]:
    if alarm_type == "person":
        return set(PERSON_IDS)
    if alarm_type == "vehicle":
        return set(VEHICLE_IDS)
    if alarm_type == "both":
        return PERSON_IDS | VEHICLE_IDS
    return set()


def verify_classes(alarm_type: str) -> set[int]:
    return detect_classes(alarm_type) or set(ALL_CLASSES)


def category(cls_id: int) -> str:
    if cls_id in PERSON_IDS:
        return "person"
    if cls_id in VEHICLE_IDS:
        return "vehicle"
    if cls_id in ANIMAL_IDS:
        return "animal"
    return "other"


@dataclass
class Box:
    cls: int
    conf: float
    area_ratio: float
    xyxy: tuple[float, float, float, float] = (0.0, 0.0, 1.0, 1.0)  # normalized 0..1


@dataclass
class Verification:
    started: float
    until: float
    primary_label: str
    snapshot_path: str | None
    next_sample: float = 0.0
    samples: int = 0
    counts: dict = field(default_factory=lambda: {"person": 0, "vehicle": 0, "animal": 0, "other": 0, "empty": 0})
    per_frame: list = field(default_factory=list)
    best_conf: float = 0.0
    best_label: str | None = None
    best_frame: np.ndarray | None = None
    best_box: "Box | None" = None
    clip_path: str | None = None


@dataclass
class CameraState:
    cam: dict
    reader: CameraReader
    alarm_type: str
    last_seq: int = 0
    last_sample: float = 0.0
    last_gray: np.ndarray | None = None
    consecutive_hits: int = 0
    last_hit_at: float = 0.0
    last_emit: float = 0.0
    verify: Verification | None = None
    zones: list = field(default_factory=list)
    schedule: list = field(default_factory=list)
    motion_mask: np.ndarray | None = None  # 90x160, True inside the zones
    armed: bool = True

    @property
    def id(self) -> str:
        return self.cam["id"]

    def apply_rules(self, cam: dict) -> None:
        self.cam = cam
        self.zones = parse_zones(cam.get("detectionZones"))
        self.schedule = parse_schedule(cam.get("armSchedule"))
        self.motion_mask = zone_mask(self.zones)
        self.last_gray = None


def zone_mask(zones: list, size: tuple[int, int] = (160, 90)) -> np.ndarray | None:
    if not zones:
        return None
    w, h = size
    mask = np.zeros((h, w), dtype=np.uint8)
    for z in zones:
        pts = np.array([[round(x * (w - 1)), round(y * (h - 1))] for x, y in z], dtype=np.int32)
        cv2.fillPoly(mask, [pts], 1)
    return mask.astype(bool)


def motion_changed(gray: np.ndarray, last_gray: np.ndarray | None, mask: np.ndarray | None = None) -> bool:
    """Fraction of changed pixels (inside the zones, if any) above the threshold."""
    if last_gray is None or last_gray.shape != gray.shape:
        return False
    changed = cv2.absdiff(gray, last_gray) > 15
    if mask is not None and mask.shape == changed.shape:
        area = int(mask.sum())
        return area > 0 and np.count_nonzero(changed & mask) / area > MOTION_THRESHOLD
    return np.count_nonzero(changed) / changed.size > MOTION_THRESHOLD


def small_gray(image: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(cv2.resize(image, (160, 90)), cv2.COLOR_BGR2GRAY)


def mark_frame(image: np.ndarray, box: "Box | None", label: str, zones: list) -> np.ndarray:
    """Copy of the frame with the detection box, its label and the zones drawn on it."""
    out = image.copy()
    h, w = out.shape[:2]
    for z in zones:
        pts = np.array([[round(x * (w - 1)), round(y * (h - 1))] for x, y in z], dtype=np.int32)
        cv2.polylines(out, [pts], True, (80, 200, 80), 1, cv2.LINE_AA)
    if box is not None:
        x1, y1, x2, y2 = box.xyxy
        p1, p2 = (round(x1 * w), round(y1 * h)), (round(x2 * w), round(y2 * h))
        cv2.rectangle(out, p1, p2, (0, 0, 255), 2)
        text = f"{label} {box.conf:.2f}"
        (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 0.5, 1)
        ty = max(th + 4, p1[1])
        cv2.rectangle(out, (p1[0], ty - th - 4), (p1[0] + tw + 4, ty), (0, 0, 255), -1)
        cv2.putText(out, text, (p1[0] + 2, ty - 3), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    cv2.putText(out, stamp, (6, h - 8), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 0), 3, cv2.LINE_AA)
    cv2.putText(out, stamp, (6, h - 8), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 1, cv2.LINE_AA)
    return out


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class Detector(threading.Thread):
    def __init__(self, model, device: str, push: Callable[[dict], None],
                 save_snapshot: Callable[[str, np.ndarray], str | None],
                 reader_factory: Callable[[dict], CameraReader] | None = None,
                 clips_dir: str | None = None):
        super().__init__(daemon=True, name="detector")
        self.clips_dir = clips_dir
        self.model = model
        self.device = device
        self.push = push
        self.save_snapshot = save_snapshot
        self.reader_factory = reader_factory or (lambda cam: CameraReader(cam["id"], cam["rtspUrl"]))
        self.states: dict[str, CameraState] = {}
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self.inferences = 0
        self.batches = 0

    # -- camera list ----------------------------------------------------------

    def set_cameras(self, cams: list[dict]) -> None:
        """Start readers for new cameras, stop removed or changed ones."""
        wanted = {c["id"]: c for c in cams}
        with self._lock:
            for cid, st in list(self.states.items()):
                cam = wanted.get(cid)
                if cam is None or cam.get("rtspUrl") != st.cam.get("rtspUrl") \
                        or (cam.get("alarmType") or "person") != (st.cam.get("alarmType") or "person"):
                    st.reader.stop()
                    del self.states[cid]
                    LOG.info("stopped camera %s", cid)
            for cid, cam in wanted.items():
                st = self.states.get(cid)
                if st is not None:
                    # Zones / schedule edits apply without reconnecting.
                    if (cam.get("detectionZones"), cam.get("armSchedule")) != \
                            (st.cam.get("detectionZones"), st.cam.get("armSchedule")):
                        st.apply_rules(cam)
                        LOG.info("updated rules for %s: %d zone(s), %d schedule range(s)",
                                 cid, len(st.zones), len(st.schedule))
                    continue
                reader = self.reader_factory(cam)
                reader.start()
                alarm_type = (cam.get("alarmType") or "person").lower()
                st = CameraState(cam=cam, reader=reader, alarm_type=alarm_type)
                st.apply_rules(cam)
                self.states[cid] = st
                LOG.info("started camera %s (%s) alarm=%s zones=%d schedule=%d",
                         cid, cam.get("name", ""), alarm_type, len(st.zones), len(st.schedule))

    def health_samples(self) -> list[dict]:
        """Per camera: last packet time and latest frame, for the health monitor."""
        with self._lock:
            states = list(self.states.values())
        out = []
        for st in states:
            f = st.reader.latest()
            out.append({"cameraId": st.id, "lastPacketAt": getattr(st.reader, "last_packet_at", 0.0),
                        "image": f.image if f is not None else None})
        return out

    def stop(self) -> None:
        self._stop.set()
        with self._lock:
            for st in self.states.values():
                st.reader.stop()

    # -- main loop ------------------------------------------------------------

    def run(self) -> None:
        LOG.info("detector started: batch=%d imgsz=%d sample=%.1fs device=%s",
                 BATCH_SIZE, IMGSZ, SAMPLE_EVERY, self.device)
        last_stats = time.time()
        while not self._stop.is_set():
            work = self.step()
            now = time.time()
            if now - last_stats >= 60:
                self._log_stats(now - last_stats)
                last_stats = now
            if not work:
                self._stop.wait(0.05)

    def step(self, now: float | None = None) -> int:
        """One pass over all cameras. Returns the number of frames run through YOLO."""
        now = time.time() if now is None else now
        local = datetime.fromtimestamp(now)
        with self._lock:
            states = list(self.states.values())
        jobs: list[tuple[CameraState, Frame, str]] = []
        verifying = sum(1 for s in states if s.verify)
        for st in states:
            if st.verify and (now >= st.verify.until or st.verify.samples >= VERIFY_FRAMES):
                self._finish_verification(st, now)
            frame = st.reader.latest()
            if frame is None or frame.seq == st.last_seq:
                continue
            if st.verify:
                if now >= st.verify.next_sample and self.model is not None:
                    st.last_seq = frame.seq
                    st.verify.next_sample = now + VERIFY_DURATION / max(1, VERIFY_FRAMES)
                    jobs.append((st, frame, "verify"))
                continue
            if now - st.last_sample < SAMPLE_EVERY:
                continue
            st.last_seq = frame.seq
            st.last_sample = now
            armed = is_armed(st.schedule, local)
            if armed != st.armed:
                st.armed = armed
                st.last_gray = None  # don't compare with a frame from hours ago
                st.consecutive_hits = 0
                LOG.info("%s %s", st.id, "armed" if armed else "disarmed (outside schedule)")
            if not armed:
                continue
            gray = small_gray(frame.image)
            moved = motion_changed(gray, st.last_gray, st.motion_mask)
            st.last_gray = gray
            if st.alarm_type == "motion":
                if moved and now - st.last_emit > COOLDOWN:
                    st.last_emit = now
                    LOG.info("MOTION %s", st.id)
                    self.push({"cameraId": st.id, "label": "motion", "confidence": 1.0, "ts": now_iso(),
                               "snapshotPath": self.save_snapshot(st.id, frame.image)})
                continue
            if moved and self.model is not None:
                jobs.append((st, frame, "detect"))

        for i in range(0, len(jobs), BATCH_SIZE):
            chunk = jobs[i:i + BATCH_SIZE]
            try:
                results = self._infer([f.image for _, f, _ in chunk])
            except Exception as e:  # noqa: BLE001
                LOG.warning("inference error (%d frames): %s", len(chunk), e)
                continue
            for (st, frame, kind), boxes in zip(chunk, results):
                if kind == "verify":
                    self._verify_sample(st, frame, boxes)
                else:
                    verifying += self._detect(st, frame, boxes, now, verifying)
        return len(jobs)

    def _infer(self, images: list[np.ndarray]) -> list[list[Box]]:
        results = self.model.predict(
            source=images, conf=min(CONF, VERIFY_PREDICT_CONF), device=self.device, verbose=False,
            classes=ALL_CLASSES, imgsz=IMGSZ, half=str(self.device).startswith("cuda"),
        )
        self.inferences += len(images)
        self.batches += 1
        out: list[list[Box]] = []
        for img, r in zip(images, results):
            h, w = img.shape[:2]
            area = float(h * w) or 1.0
            boxes = r.boxes
            if boxes is None or len(boxes) == 0:
                out.append([])
                continue
            confs = boxes.conf.cpu().numpy()
            clss = boxes.cls.cpu().numpy().astype(int)
            xyxy = boxes.xyxy.cpu().numpy()
            frame_boxes = []
            for c, k, (x1, y1, x2, y2) in zip(confs, clss, xyxy):
                frame_boxes.append(Box(int(k), float(c), max(0.0, x2 - x1) * max(0.0, y2 - y1) / area,
                                       (x1 / w, y1 / h, x2 / w, y2 / h)))
            out.append(frame_boxes)
        return out

    # -- detection & verification --------------------------------------------

    def _detect(self, st: CameraState, frame: Frame, boxes: list[Box], now: float, verifying: int) -> int:
        """Returns 1 if a verification was started."""
        wanted = detect_classes(st.alarm_type)
        best, best_label, valid_hit, best_box = 0.0, "object", False, None
        for b in boxes:
            if b.cls not in wanted or b.conf < CONF:
                continue
            if not box_in_zones(b.xyxy, st.zones):
                continue  # outside the camera's detection zones
            if b.area_ratio < MIN_BBOX_RATIO or b.area_ratio > MAX_BBOX_RATIO:
                continue  # implausible size
            if b.conf > best:
                best, best_label, best_box = b.conf, LABELS.get(b.cls, f"class_{b.cls}"), b
                valid_hit = valid_hit or b.conf >= HIGH_CONF
        if now - st.last_hit_at > HIT_GAP_RESET:
            st.consecutive_hits = 0
        if not valid_hit:
            return 0
        st.consecutive_hits += 1
        st.last_hit_at = now
        LOG.info("HIT %s %s conf=%.2f (%d/%d)", st.id, best_label, best, st.consecutive_hits, REQUIRED_HITS)
        if st.consecutive_hits < REQUIRED_HITS or now - st.last_emit <= COOLDOWN:
            return 0
        st.last_emit = now
        st.consecutive_hits = 0
        snap = self.save_snapshot(st.id, mark_frame(frame.image, best_box, best_label, st.zones))
        # The clip starts now, with the reader's pre-event buffer in front.
        clip = None
        if self.clips_dir:
            clip = st.reader.start_clip(os.path.join(self.clips_dir, f"{st.id}-{int(now)}.mp4"))
        if verifying >= MAX_VERIFYING:
            LOG.warning("too many verifications running — emitting direct (unverified) %s", st.id)
            self.push({"cameraId": st.id, "label": best_label, "confidence": round(best, 3), "ts": now_iso(),
                       "snapshotPath": snap, "clipPath": clip,
                       "verification": {"verified": False, "reason": "queue_full"}})
            return 0
        st.verify = Verification(started=now, until=now + VERIFY_DURATION + 2.0,
                                 primary_label=best_label, snapshot_path=snap, next_sample=now,
                                 clip_path=clip)
        st.reader.decode_all_frames_for(VERIFY_DURATION + 3.0)
        LOG.info("DETECT-PENDING %s %s conf=%.2f → verifying", st.id, best_label, best)
        return 1

    def _verify_sample(self, st: CameraState, frame: Frame, boxes: list[Box]) -> None:
        v = st.verify
        if v is None:
            return
        wanted = verify_classes(st.alarm_type)
        best_cls, best_conf, best_box = None, 0.0, None
        for b in boxes:
            if b.cls in wanted and b.conf >= VERIFY_HIGH_CONF and b.conf > best_conf \
                    and box_in_zones(b.xyxy, st.zones):
                best_cls, best_conf, best_box = b.cls, b.conf, b
        i = v.samples
        v.samples += 1
        if best_cls is None:
            v.counts["empty"] += 1
            v.per_frame.append({"i": i, "cls": None})
            return
        lbl = LABELS.get(best_cls, f"cls_{best_cls}")
        v.counts[category(best_cls)] += 1
        v.per_frame.append({"i": i, "cls": lbl, "conf": round(best_conf, 3)})
        if best_conf > v.best_conf:
            v.best_conf, v.best_label, v.best_frame, v.best_box = best_conf, lbl, frame.image, best_box

    def _finish_verification(self, st: CameraState, now: float) -> None:
        v, st.verify = st.verify, None
        if v is None:
            return
        # Samples that never came (stream stalled) count as empty, as before.
        v.counts["empty"] += max(0, VERIFY_FRAMES - v.samples)
        total = sum(v.counts.values()) or 1
        non_empty = total - v.counts["empty"]
        majority, majority_count = None, 0
        for cat in ("person", "vehicle", "animal", "other"):
            if v.counts[cat] > majority_count:
                majority, majority_count = cat, v.counts[cat]
        verdict = None
        if non_empty >= 2 and majority and majority_count / total >= VERIFY_THRESHOLD:
            if st.alarm_type in ("person", "vehicle") and majority == st.alarm_type:
                verdict = majority
            elif st.alarm_type == "both" and majority in ("person", "vehicle"):
                verdict = majority
            elif st.alarm_type == "motion":
                verdict = majority
        elapsed = now - v.started
        if verdict is None:
            LOG.info("VERIFIED-SUPPRESSED %s: %s (counts=%s, elapsed=%.1fs) — would have been false alert",
                     st.id, v.primary_label, v.counts, elapsed)
            if v.clip_path:
                st.reader.cancel_clip(v.clip_path)
            return
        snap = (self.save_snapshot(st.id, mark_frame(v.best_frame, v.best_box, v.best_label or verdict, st.zones))
                if v.best_frame is not None else v.snapshot_path)
        LOG.info("VERIFIED-ALERT %s: %s (counts=%s, ratio=%.2f, conf=%.2f, elapsed=%.1fs)",
                 st.id, verdict, v.counts, majority_count / total, v.best_conf, elapsed)
        self.push({
            "cameraId": st.id,
            "label": verdict or v.best_label or v.primary_label,
            "confidence": round(v.best_conf, 3),
            "ts": now_iso(),
            "snapshotPath": snap,
            # Still recording when the alert goes out: the file appears when
            # the 30 s are done (``<clip>.part`` until then).
            "clipPath": v.clip_path,
            "verification": {
                "verified": True,
                "category": majority,
                "counts": v.counts,
                "frames": VERIFY_FRAMES,
                "duration_sec": round(elapsed, 1),
                "ratio": round(majority_count / total, 3),
                "primary_label": v.primary_label,
                "per_frame": v.per_frame[:20],
            },
        })

    def _log_stats(self, seconds: float) -> None:
        with self._lock:
            states = list(self.states.values())
        connected = sum(1 for s in states if s.reader.connected)
        LOG.info("stats: cameras=%d connected=%d verifying=%d inferences/s=%.1f avg_batch=%.1f",
                 len(states), connected, sum(1 for s in states if s.verify),
                 self.inferences / seconds, self.inferences / max(1, self.batches))
        self.inferences = self.batches = 0

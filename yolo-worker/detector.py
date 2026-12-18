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
from thermal import THERMAL_CONF_SCALE, thermal_mode, thermal_prep
from tracking import BAG_IDS, Rules, Tracker, evaluate, parse_advanced, parse_named_zones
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
# Bags are only used by the "abandoned object" rule.
PREDICT_CLASSES = sorted(set(LABELS) | BAG_IDS)
RULES_EVERY = float(os.environ.get("YOLO_RULES_SAMPLE_SECONDS", "0.5"))
RULE_LABEL = {"loitering": "stationare", "line_crossing": "linie", "abandoned": "abandonat"}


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


# PTZ tracking: the PTZ camera's own stream is run through YOLO a few times a
# second and the camera is turned so the target stays in the middle.
TRACK_EVERY = float(os.environ.get("PTZ_TRACK_SAMPLE_SECONDS", "0.4"))
TRACK_GAIN = float(os.environ.get("PTZ_TRACK_GAIN", "1.2"))      # speed per unit of offset
TRACK_DEADZONE = float(os.environ.get("PTZ_TRACK_DEADZONE", "0.1"))  # offset (0..0.5) left alone
TRACK_MIN_SPEED = float(os.environ.get("PTZ_TRACK_MIN_SPEED", "0.15"))
TRACK_LOST_S = float(os.environ.get("PTZ_TRACK_LOST_SECONDS", "2"))     # stop moving
TRACK_GIVE_UP_S = float(os.environ.get("PTZ_TRACK_GIVE_UP_SECONDS", "12"))  # end tracking
TRACK_QUIET_S = float(os.environ.get("PTZ_QUIET_SECONDS", "15"))  # no alerts from the PTZ after


@dataclass
class Track:
    until: float
    classes: set
    control: Callable[[float, float, float], None]  # pan, tilt, zoom in -1..1 (non-blocking)
    on_end: Callable[[str], None] | None = None     # reason: "done" | "lost"
    zoom: bool = True
    last_seen: float = 0.0
    next_sample: float = 0.0
    target: tuple | None = None
    last_cmd: tuple = (0.0, 0.0, 0.0)
    last_cmd_at: float = 0.0


def _axis_speed(offset: float) -> float:
    if abs(offset) < TRACK_DEADZONE:
        return 0.0
    v = offset * TRACK_GAIN
    v = max(TRACK_MIN_SPEED, min(1.0, abs(v)))
    return round(v if offset > 0 else -v, 2)


def track_command(box: "Box", zoom: bool = True) -> tuple[float, float, float]:
    """Pan/tilt/zoom speeds that bring the box to the middle of the image."""
    x1, y1, x2, y2 = box.xyxy
    dx, dy = (x1 + x2) / 2 - 0.5, (y1 + y2) / 2 - 0.5
    pan, tilt = _axis_speed(dx), _axis_speed(-dy)  # image y grows downwards
    z = 0.0
    if zoom:
        h = y2 - y1
        if pan == 0 and tilt == 0 and h < 0.3:
            z = 0.3   # centred and small: get closer
        elif h > 0.7:
            z = -0.3  # too close: back off
    return pan, tilt, z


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
    track: "Track | None" = None
    adv: Rules = field(default_factory=Rules)
    named_zones: list = field(default_factory=list)
    tracker: Tracker = field(default_factory=Tracker)
    # A PTZ that moves sees motion everywhere: no detection until then.
    quiet_until: float = 0.0

    @property
    def id(self) -> str:
        return self.cam["id"]

    def apply_rules(self, cam: dict) -> None:
        self.cam = cam
        self.zones = parse_zones(cam.get("detectionZones"))
        self.schedule = parse_schedule(cam.get("armSchedule"))
        self.motion_mask = zone_mask(self.zones)
        self.last_gray = None
        self.adv = parse_advanced(cam.get("advancedRules"))
        self.named_zones = parse_named_zones(cam.get("detectionZones"))
        self.tracker = Tracker()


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
                    if (cam.get("detectionZones"), cam.get("armSchedule"), cam.get("advancedRules")) != \
                            (st.cam.get("detectionZones"), st.cam.get("armSchedule"), st.cam.get("advancedRules")):
                        st.apply_rules(cam)
                        LOG.info("updated rules for %s: %d zone(s), %d schedule range(s)",
                                 cid, len(st.zones), len(st.schedule))
                    st.cam = cam  # e.g. trackOnly / alert actions changed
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
            if st.track and now >= st.track.until:
                self._end_track(st, "done", now)
            if st.verify and (now >= st.verify.until or st.verify.samples >= VERIFY_FRAMES):
                self._finish_verification(st, now)
            frame = st.reader.latest()
            if frame is None or frame.seq == st.last_seq:
                continue
            if st.track:
                if now >= st.track.next_sample and self.model is not None:
                    st.last_seq = frame.seq
                    st.track.next_sample = now + TRACK_EVERY
                    jobs.append((st, frame, "track"))
                continue
            if st.cam.get("trackOnly") or now < st.quiet_until:
                st.last_gray = None
                continue
            if st.verify:
                if now >= st.verify.next_sample and self.model is not None:
                    st.last_seq = frame.seq
                    st.verify.next_sample = now + VERIFY_DURATION / max(1, VERIFY_FRAMES)
                    jobs.append((st, frame, "verify"))
                continue
            if now - st.last_sample < (RULES_EVERY if st.adv.active else SAMPLE_EVERY):
                continue
            st.last_seq = frame.seq
            st.last_sample = now
            armed = is_armed(st.schedule, local) and not (
                st.cam.get("followPanel") and st.cam.get("siteArmState") == "DISARMED")
            if armed != st.armed:
                st.armed = armed
                st.last_gray = None  # don't compare with a frame from hours ago
                st.consecutive_hits = 0
                LOG.info("%s %s", st.id, "armed" if armed else "disarmed (schedule / alarm panel)")
            if not armed:
                continue
            gray = small_gray(frame.image)
            moved = motion_changed(gray, st.last_gray, st.motion_mask)
            st.last_gray = gray
            if st.alarm_type == "motion" and st.adv.intrusion:
                if moved and now - st.last_emit > COOLDOWN:
                    st.last_emit = now
                    LOG.info("MOTION %s", st.id)
                    self.push({"cameraId": st.id, "label": "motion", "confidence": 1.0, "ts": now_iso(),
                               "snapshotPath": self.save_snapshot(st.id, frame.image)})
                if not st.adv.active:
                    continue
            if st.adv.active and self.model is not None:
                # Loitering / lines / abandoned objects follow objects over
                # time: every RULES_EVERY while something moves or is tracked.
                if moved or st.tracker.tracks:
                    st.reader.decode_all_frames_for(3.0)
                    jobs.append((st, frame, "rules+detect" if moved and st.adv.intrusion
                                 and st.alarm_type != "motion" else "rules"))
                continue
            if moved and self.model is not None:
                jobs.append((st, frame, "detect"))

        for i in range(0, len(jobs), BATCH_SIZE):
            chunk = jobs[i:i + BATCH_SIZE]
            try:
                results = self._infer([thermal_prep(f.image, thermal_mode(st.cam)) for st, f, _ in chunk])
            except Exception as e:  # noqa: BLE001
                LOG.warning("inference error (%d frames): %s", len(chunk), e)
                continue
            for (st, frame, kind), boxes in zip(chunk, results):
                if kind == "track":
                    self._track_sample(st, boxes, now)
                elif kind == "verify":
                    self._verify_sample(st, frame, boxes)
                    if st.adv.active:
                        self._rules_sample(st, frame, boxes, now)
                elif kind.startswith("rules"):
                    self._rules_sample(st, frame, boxes, now)
                    if kind == "rules+detect":
                        verifying += self._detect(st, frame, boxes, now, verifying)
                else:
                    verifying += self._detect(st, frame, boxes, now, verifying)
        return len(jobs)

    # -- loitering / line crossing / abandoned objects --------------------------

    def _rules_sample(self, st: CameraState, frame: Frame, boxes: list[Box], now: float) -> None:
        tracks = st.tracker.update(boxes, now, CONF)
        watch = {"person"} if st.alarm_type == "person" else {"vehicle"} if st.alarm_type == "vehicle" \
            else {"person", "vehicle"}
        for ev in evaluate(tracks, st.adv, st.named_zones, watch, now):
            t = ev["track"]
            box = Box(t.cls, 1.0, 0.0, t.xyxy)
            img = mark_frame(frame.image, box, RULE_LABEL[ev["kind"]], st.zones)
            h, w = img.shape[:2]
            for i, (_name, a, b, _d) in enumerate(st.adv.lines):
                color = (0, 0, 255) if ev.get("line") == i else (0, 200, 255)
                cv2.line(img, (round(a[0] * w), round(a[1] * h)), (round(b[0] * w), round(b[1] * h)), color, 2)
            snap = self.save_snapshot(st.id, img)
            clip = None
            if self.clips_dir:
                clip = st.reader.start_clip(os.path.join(self.clips_dir, f"{st.id}-{int(now)}.mp4"))
            LOG.info("RULE %s %s: %s", st.id, ev["kind"], ev["detail"])
            self.push({"cameraId": st.id, "label": ev["kind"], "detail": ev["detail"], "confidence": 1.0,
                       "ts": now_iso(), "snapshotPath": snap, "clipPath": clip,
                       "verification": {"verified": True, "category": ev["kind"]}})

    # -- events from outside (alarm panel, access control) ---------------------

    def capture(self, cam_id: str) -> tuple[str | None, str | None]:
        """Snapshot of the latest frame and a 30 s clip (with the pre-event
        buffer) of a camera this worker reads; (None, None) otherwise."""
        with self._lock:
            st = self.states.get(cam_id)
        if st is None:
            return None, None
        frame = st.reader.latest()
        snap = self.save_snapshot(st.id, frame.image) if frame is not None else None
        clip = None
        if self.clips_dir:
            clip = st.reader.start_clip(os.path.join(self.clips_dir, f"{st.id}-{int(time.time())}.mp4"))
        return snap, clip

    # -- PTZ tracking ---------------------------------------------------------

    def start_track(self, cam_id: str, classes: set, seconds: float,
                    control: Callable[[float, float, float], None],
                    on_end: Callable[[str], None] | None = None, zoom: bool = True,
                    now: float | None = None) -> bool:
        """Follow a person/vehicle with the PTZ camera ``cam_id`` for ``seconds``.
        Returns False if the worker doesn't read that camera."""
        with self._lock:
            st = self.states.get(cam_id)
        if st is None:
            return False
        now = time.time() if now is None else now
        if st.track:  # already following: just extend
            st.track.until = max(st.track.until, now + seconds)
        else:
            st.track = Track(until=now + seconds, classes=set(classes), control=control,
                             on_end=on_end, zoom=zoom, last_seen=now, next_sample=now)
            if st.verify:
                st.verify = None
        st.quiet_until = st.track.until + TRACK_QUIET_S
        st.reader.decode_all_frames_for(seconds + 2)
        LOG.info("TRACK %s for %.0fs", cam_id, seconds)
        return True

    def stop_track(self, cam_id: str) -> None:
        with self._lock:
            st = self.states.get(cam_id)
        if st and st.track:
            self._end_track(st, "stopped", time.time())

    def _send(self, t: Track, cmd: tuple, now: float) -> None:
        # Repeat a moving command every second (some cameras stop on their own).
        if cmd != t.last_cmd or (any(cmd) and now - t.last_cmd_at >= 1.0):
            t.last_cmd, t.last_cmd_at = cmd, now
            try:
                t.control(*cmd)
            except Exception as e:  # noqa: BLE001
                LOG.warning("ptz control: %s", e)

    def _track_sample(self, st: CameraState, boxes: list[Box], now: float) -> None:
        t = st.track
        if t is None:
            return
        cands = [b for b in boxes if b.cls in t.classes and b.conf >= CONF]
        if not cands:
            if now - t.last_seen > TRACK_GIVE_UP_S:
                self._end_track(st, "lost", now)
            elif now - t.last_seen > TRACK_LOST_S:
                self._send(t, (0.0, 0.0, 0.0), now)
            return
        def centre(b):
            return ((b.xyxy[0] + b.xyxy[2]) / 2, (b.xyxy[1] + b.xyxy[3]) / 2)
        if t.target:  # stay on the same person: nearest to where it was
            box = min(cands, key=lambda b: (centre(b)[0] - t.target[0]) ** 2 + (centre(b)[1] - t.target[1]) ** 2)
        else:
            box = max(cands, key=lambda b: b.area_ratio)
        t.target, t.last_seen = centre(box), now
        self._send(t, track_command(box, t.zoom), now)

    def _end_track(self, st: CameraState, reason: str, now: float) -> None:
        t, st.track = st.track, None
        if t is None:
            return
        st.quiet_until = now + TRACK_QUIET_S
        st.last_gray = None
        LOG.info("TRACK-END %s (%s)", st.id, reason)
        self._send(t, (0.0, 0.0, 0.0), now)
        if t.on_end:
            try:
                t.on_end(reason)
            except Exception as e:  # noqa: BLE001
                LOG.warning("track end: %s", e)

    def _infer(self, images: list[np.ndarray]) -> list[list[Box]]:
        results = self.model.predict(
            source=images, conf=min(CONF, VERIFY_PREDICT_CONF), device=self.device, verbose=False,
            classes=PREDICT_CLASSES, imgsz=IMGSZ, half=str(self.device).startswith("cuda"),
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
        k = THERMAL_CONF_SCALE if thermal_mode(st.cam) else 1.0  # thermal: lower thresholds
        best, best_label, valid_hit, best_box = 0.0, "object", False, None
        for b in boxes:
            if b.cls not in wanted or b.conf < CONF * k:
                continue
            if not box_in_zones(b.xyxy, st.zones):
                continue  # outside the camera's detection zones
            if b.area_ratio < MIN_BBOX_RATIO or b.area_ratio > MAX_BBOX_RATIO:
                continue  # implausible size
            if b.conf > best:
                best, best_label, best_box = b.conf, LABELS.get(b.cls, f"class_{b.cls}"), b
                valid_hit = valid_hit or b.conf >= HIGH_CONF * k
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
        k = THERMAL_CONF_SCALE if thermal_mode(st.cam) else 1.0
        best_cls, best_conf, best_box = None, 0.0, None
        for b in boxes:
            if b.cls in wanted and b.conf >= VERIFY_HIGH_CONF * k and b.conf > best_conf \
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

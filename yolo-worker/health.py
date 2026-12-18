"""
Camera health, watched by the YOLO worker for every camera it reads:

  * offline  — no video packets for HEALTH_OFFLINE_SECONDS (cable, power, network, NVR);
  * tamper   — the picture stays uniform (lens covered, sprayed, camera turned to a wall)
               or black for HEALTH_TAMPER_SECONDS;
  * online   — everything fine.

Changes are sent to the consoles over the alert WebSocket as
  {"type": "health", "healthCameraId": ..., "status": ..., "message": ...}
(no "cameraId" key, so older wall pages ignore them) and the full list is
posted to the web app every HEALTH_REPORT_SECONDS for the "Stare sistem" page.
"""
from __future__ import annotations

import logging
import os
import time
from dataclasses import dataclass

import cv2
import numpy as np

LOG = logging.getLogger("yolo.health")

OFFLINE_S = float(os.environ.get("HEALTH_OFFLINE_SECONDS", "20"))
TAMPER_S = float(os.environ.get("HEALTH_TAMPER_SECONDS", "30"))
STARTUP_GRACE_S = float(os.environ.get("HEALTH_STARTUP_GRACE_SECONDS", "30"))
UNIFORM_STD = float(os.environ.get("HEALTH_UNIFORM_STD", "6"))  # grey-level std below this = uniform image
DARK_MEAN = float(os.environ.get("HEALTH_DARK_MEAN", "8"))  # mean below this = black image

MESSAGES = {
    "online": "Video OK",
    "offline": "Fără video (camera nu răspunde)",
    "tamper_uniform": "Imagine uniformă — cameră acoperită sau mutată?",
    "tamper_dark": "Imagine neagră — obiectiv acoperit?",
}


def picture_problem(image: np.ndarray | None) -> str | None:
    """'tamper_dark', 'tamper_uniform' or None for a normal picture."""
    if image is None:
        return None
    gray = cv2.cvtColor(cv2.resize(image, (160, 90)), cv2.COLOR_BGR2GRAY)
    mean, std = float(gray.mean()), float(gray.std())
    if mean < DARK_MEAN:
        return "tamper_dark"
    if std < UNIFORM_STD:
        return "tamper_uniform"
    return None


@dataclass
class CamHealth:
    status: str = "online"  # online | offline | tamper
    reason: str = "online"
    since: float = 0.0
    problem_since: float | None = None  # when the current picture problem started
    last_packet_at: float = 0.0


class HealthMonitor:
    def __init__(self, started_at: float | None = None):
        self.started_at = time.time() if started_at is None else started_at
        self.cams: dict[str, CamHealth] = {}

    def update(self, samples: list[dict], now: float | None = None) -> list[dict]:
        """samples: [{"cameraId", "lastPacketAt", "image"}]. Returns status changes."""
        now = time.time() if now is None else now
        changes = []
        seen = set()
        for s in samples:
            cid = s["cameraId"]
            seen.add(cid)
            h = self.cams.setdefault(cid, CamHealth(since=now))
            h.last_packet_at = s.get("lastPacketAt") or 0.0
            reason = self._reason(h, s, now)
            status = "tamper" if reason.startswith("tamper") else reason
            if reason != h.reason:
                h.reason, h.status, h.since = reason, status, now
                changes.append(self.entry(cid, h, changed=True))
                LOG.info("health %s: %s", cid, MESSAGES[reason])
        for cid in list(self.cams):
            if cid not in seen:
                del self.cams[cid]
        return changes

    def _reason(self, h: CamHealth, s: dict, now: float) -> str:
        last = s.get("lastPacketAt") or 0.0
        if now - self.started_at < STARTUP_GRACE_S and not last:
            return h.reason  # still connecting after a worker restart
        if now - (last or self.started_at) > OFFLINE_S:
            h.problem_since = None
            return "offline"
        problem = picture_problem(s.get("image"))
        if problem is None:
            h.problem_since = None
            return "online"
        if h.problem_since is None:
            h.problem_since = now
        return problem if now - h.problem_since >= TAMPER_S else (h.reason if h.reason != "offline" else "online")

    def entry(self, cid: str, h: CamHealth, changed: bool = False) -> dict:
        return {
            "cameraId": cid,
            "status": h.status,
            "reason": h.reason,
            "message": MESSAGES[h.reason],
            "since": h.since,
            "lastPacketAt": h.last_packet_at or None,
            "changed": changed,
        }

    def report(self) -> list[dict]:
        return [self.entry(cid, h) for cid, h in self.cams.items()]

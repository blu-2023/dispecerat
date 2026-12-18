"""Thermal cameras.

  * Detection on the thermal image: the picture is turned into a contrasted
    grey image (black-hot is inverted to white-hot) before YOLO, and the
    confidence thresholds are lowered (THERMAL_CONF_SCALE), since people and
    vehicles on thermal look less like the photos the model learnt from.
  * Temperature alarm:
      - polling: the worker reads the hottest point of each measurement rule
        (Hikvision thermographic cameras, ISAPI) every TEMP_POLL_SECONDS and
        raises an alert above the camera's limit (Camera.tempLimit, °C);
      - push: Hikvision "HTTP listening" events — temperature alarm (TMA),
        pre-alarm (TMPA), fire / smoke detection — sent to
        http://<server>:4004/event/<YOLO_INGEST_TOKEN>.
Not tested on real thermal cameras yet.
"""
from __future__ import annotations

import json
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

from devices import Device, device_from_camera

LOG = logging.getLogger("thermal")

THERMAL_CONF_SCALE = float(os.environ.get("THERMAL_CONF_SCALE", "0.75"))
TEMP_POLL_S = float(os.environ.get("TEMP_POLL_SECONDS", "10"))
TEMP_REPEAT_S = float(os.environ.get("TEMP_REPEAT_SECONDS", "300"))
THERMAL_MODES = {"white", "black"}

_clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))


def thermal_mode(cam: dict) -> str | None:
    m = (cam.get("thermal") or "off").lower()
    return m if m in THERMAL_MODES else None


def thermal_prep(image: np.ndarray, mode: str | None) -> np.ndarray:
    """Grey, contrast-stretched, white-hot image for YOLO (BGR, same size)."""
    if mode is None:
        return image
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if image.ndim == 3 else image
    if mode == "black":
        gray = 255 - gray
    gray = _clahe.apply(gray)
    return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)


# -- reading the temperature (polling) ------------------------------------------

def _numbers_for(obj, keys: set[str]) -> list[float]:
    out: list[float] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in keys and isinstance(v, (int, float)):
                out.append(float(v))
            else:
                out += _numbers_for(v, keys)
    elif isinstance(obj, list):
        for v in obj:
            out += _numbers_for(v, keys)
    return out


def parse_max_temperature(text: str) -> float | None:
    """Hottest value in a Hikvision rulesTemperatureInfo answer (JSON or XML)."""
    keys = {"maxTemperature", "maxTemp", "MaxTemperature"}
    try:
        vals = _numbers_for(json.loads(text), keys)
    except ValueError:
        vals = [float(m) for m in re.findall(r"<(?:\w+:)?maxTemperature>\s*(-?[\d.]+)\s*<", text)]
    return max(vals) if vals else None


def read_max_temperature(dev: Device, channel: int) -> float | None:
    if dev.info.vendor != "hikvision":
        return None
    r = dev._req("GET", f"/ISAPI/Thermal/channels/{channel}/thermometry/1/rulesTemperatureInfo?format=json")
    return parse_max_temperature(r.text)


# -- push events ----------------------------------------------------------------

def _tag(xml: str, name: str) -> str | None:
    m = re.search(rf"<(?:\w+:)?{name}>\s*([^<]*?)\s*</(?:\w+:)?{name}>", xml)
    return m.group(1) if m else None


PUSH_TYPES = {
    "tma": ("temperature", "Alarmă de temperatură"),
    "tmpa": ("temperature", "Prealarmă de temperatură"),
    "firedetection": ("fire", "Foc detectat"),
    "smokedetection": ("fire", "Fum detectat"),
    "smokeandfiredetection": ("fire", "Foc / fum detectat"),
}


def parse_event(body: bytes, content_type: str) -> dict | None:
    """A Hikvision event push (XML or multipart XML + pictures) → label, text,
    temperature, camera IP. None for heartbeats and other events."""
    xml = ""
    if "multipart" in (content_type or "").lower():
        msg = BytesParser(policy=HTTP).parsebytes(b"Content-Type: " + content_type.encode() + b"\r\n\r\n" + body)
        for part in msg.iter_parts():
            if "xml" in part.get_content_type() or "json" in part.get_content_type():
                xml = (part.get_payload(decode=True) or b"").decode("utf-8", "replace")
                break
    else:
        xml = body.decode("utf-8", "replace")
    etype = (_tag(xml, "eventType") or "").strip().lower()
    if etype not in PUSH_TYPES:
        return None
    if (_tag(xml, "eventState") or "active").lower() != "active":
        return None
    label, text = PUSH_TYPES[etype]
    temp = None
    for name in ("currTemperature", "maxTemperature", "temperature", "alarmTemperature"):
        v = _tag(xml, name)
        if v:
            try:
                temp = float(v)
                break
            except ValueError:
                pass
    rule = _tag(xml, "ruleName") or _tag(xml, "presetName")
    detail = text + (f" {temp:.1f} °C" if temp is not None else "") + (f" · {rule}" if rule else "")
    return {"label": label, "detail": detail, "temperature": temp, "ip": _tag(xml, "ipAddress")}


# -- manager --------------------------------------------------------------------

class TemperatureMonitor(threading.Thread):
    """Polls the cameras with a temperature limit; handles pushed events."""

    def __init__(self, alert: Callable[[str, str, str], None],
                 device_factory: Callable[[dict], Device | None] | None = None):
        super().__init__(daemon=True, name="thermal")
        self.alert = alert  # (cameraId, label, detail)
        self.device_factory = device_factory or (lambda cam: (lambda i: Device(i) if i else None)(device_from_camera(cam)))
        self.cams: dict[str, dict] = {}
        self.by_ip: dict[str, dict] = {}
        self.devices: dict[str, Device] = {}
        self.last_alert: dict[tuple[str, str], float] = {}
        self.last_temp: dict[str, float] = {}
        self._lock = threading.Lock()
        self._stop = threading.Event()

    def set_cameras(self, cams: list[dict]) -> None:
        with self._lock:
            self.cams = {c["id"]: c for c in cams if c.get("tempLimit") is not None}
            self.devices = {k: v for k, v in self.devices.items() if k in self.cams}
            self.by_ip = {}
            for c in cams:
                host = urlsplit(c.get("rtspUrl") or "").hostname
                if host:
                    # a thermal camera wins over others at the same address (NVR channels)
                    if host not in self.by_ip or thermal_mode(c) or c.get("tempLimit") is not None:
                        self.by_ip[host] = c

    def stop(self) -> None:
        self._stop.set()

    def run(self) -> None:
        while not self._stop.wait(TEMP_POLL_S):
            self.poll()

    def _fire(self, cam_id: str, label: str, detail: str, now: float) -> bool:
        key = (cam_id, label)
        last = self.last_alert.get(key)
        if last is not None and now - last < TEMP_REPEAT_S:
            return False
        self.last_alert[key] = now
        LOG.warning("THERMAL %s %s: %s", cam_id, label, detail)
        self.alert(cam_id, label, detail)
        return True

    def poll(self, now: float | None = None) -> int:
        now = time.time() if now is None else now
        with self._lock:
            cams = list(self.cams.values())
        fired = 0
        for cam in cams:
            dev = self.devices.get(cam["id"])
            if dev is None:
                dev = self.device_factory(cam)
                if dev is None:
                    continue
                self.devices[cam["id"]] = dev
            try:
                t = read_max_temperature(dev, int(cam.get("thermalChannel") or 2))
            except Exception as e:  # noqa: BLE001
                LOG.debug("temperature %s: %s", cam["id"], e)
                continue
            if t is None:
                continue
            self.last_temp[cam["id"]] = t
            limit = float(cam["tempLimit"])
            if t >= limit and self._fire(cam["id"], "temperature", f"Temperatură {t:.1f} °C (limită {limit:g} °C)", now):
                fired += 1
        return fired

    def handle_push(self, body: bytes, content_type: str, client_ip: str, now: float | None = None) -> bool:
        ev = parse_event(body, content_type)
        if ev is None:
            return False
        with self._lock:
            cam = self.by_ip.get(client_ip) or (self.by_ip.get(ev["ip"]) if ev.get("ip") else None)
        if cam is None:
            LOG.warning("thermal event from %s (%s) — no camera at that IP", client_ip, ev["detail"])
            return False
        return self._fire(cam["id"], ev["label"], ev["detail"], time.time() if now is None else now)

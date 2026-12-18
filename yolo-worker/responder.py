"""What happens on an alert besides the notification:

  * PTZ: a PTZ camera linked to the alerting camera goes to a preset, then
    follows the person/vehicle (YOLO on the PTZ's own stream) and finally
    returns to its home preset.
  * Talk-down: a warning message is played on the camera's speaker or on an
    IP horn — automatically, or when the dispatcher presses the button.

Per-camera settings come from the web app (camera.alertActions), e.g.:
  {"ptz": {"cameraId": "…", "preset": 3, "track": true, "trackSeconds": 60, "returnPreset": 1},
   "talkdown": {"mode": "auto", "target": "self" | "camera" | "url",
                "cameraId": "…", "url": "http://user:pass@10.0.0.9", "vendor": "axis", "repeat": 2}}
"""
from __future__ import annotations

import logging
import os
import threading
import time
from typing import Callable

import numpy as np

from detector import detect_classes
from devices import Device, default_warning, device_from_camera, load_audio

LOG = logging.getLogger("responder")

PTZ_SETTLE_S = float(os.environ.get("PTZ_SETTLE_SECONDS", "3"))    # time to reach the preset
TALKDOWN_COOLDOWN_S = float(os.environ.get("TALKDOWN_COOLDOWN_SECONDS", "30"))


class Mover(threading.Thread):
    """Sends PTZ moves to one camera without blocking the detector: only the
    latest command is kept, older ones are dropped."""

    def __init__(self, device: Device):
        super().__init__(daemon=True, name=f"ptz-{device.info.host}")
        self.device = device
        self._cond = threading.Condition()
        self._cmd: tuple | None = None
        self.start()

    def __call__(self, pan: float, tilt: float, zoom: float) -> None:
        with self._cond:
            self._cmd = (pan, tilt, zoom)
            self._cond.notify()

    def run(self) -> None:
        while True:
            with self._cond:
                while self._cmd is None:
                    self._cond.wait()
                cmd, self._cmd = self._cmd, None
            try:
                self.device.move(*cmd)
            except Exception as e:  # noqa: BLE001
                LOG.warning("ptz move %s: %s", self.device.info.host, e)


class Responder:
    def __init__(self, detector, fetch_audio: Callable[[str], bytes | None] | None = None,
                 notify: Callable[[dict], None] | None = None):
        self.detector = detector
        self.fetch_audio = fetch_audio
        self.notify = notify or (lambda msg: None)
        self.cams: dict[str, dict] = {}
        self._devices: dict[tuple, Device] = {}
        self._movers: dict[tuple, Mover] = {}
        self._last_talk: dict[str, float] = {}
        self._audio_cache: dict[str, np.ndarray] = {}
        self._lock = threading.Lock()

    def set_cameras(self, cams: list[dict]) -> None:
        self.cams = {c["id"]: c for c in cams}

    # -- devices ---------------------------------------------------------------

    def _device(self, cam: dict, url: str | None = None, vendor: str | None = None) -> Device | None:
        info = device_from_camera(cam, url=url, vendor=vendor)
        if info is None:
            return None
        key = (info.vendor, info.base, info.user, info.password, info.channel)
        with self._lock:
            dev = self._devices.get(key)
            if dev is None:
                dev = self._devices[key] = Device(info)
            return dev

    def _mover(self, dev: Device) -> Mover:
        key = (dev.info.base, dev.info.channel)
        with self._lock:
            m = self._movers.get(key)
            if m is None or m.device is not dev:
                m = self._movers[key] = Mover(dev)
            return m

    # -- entry points --------------------------------------------------------------

    def on_alert(self, alert: dict) -> None:
        """Called for each detection alert (not for health messages)."""
        cam = self.cams.get(alert.get("cameraId") or "")
        if not cam:
            return
        actions = cam.get("alertActions") or {}
        if (actions.get("ptz") or {}).get("cameraId"):
            self._spawn(self.ptz, cam["id"], "auto")
        if (actions.get("talkdown") or {}).get("mode") == "auto":
            self._spawn(self.talkdown, cam["id"], "auto")

    def command(self, camera_id: str, action: str) -> tuple[bool, str]:
        """Dispatcher's buttons. Starts the action and returns at once."""
        cam = self.cams.get(camera_id)
        if not cam:
            return False, "camera necunoscută"
        actions = cam.get("alertActions") or {}
        if action == "talkdown":
            if (actions.get("talkdown") or {}).get("mode", "off") == "off":
                return False, "avertizarea audio nu e configurată pentru această cameră"
            self._spawn(self.talkdown, camera_id, "manual")
            return True, "avertizare pornită"
        if action == "ptz":
            if not (actions.get("ptz") or {}).get("cameraId"):
                return False, "nicio cameră PTZ legată de această cameră"
            self._spawn(self.ptz, camera_id, "manual")
            return True, "PTZ pornit"
        if action == "ptz_stop":
            ptz_id = (actions.get("ptz") or {}).get("cameraId")
            if not ptz_id:
                return False, "nicio cameră PTZ legată de această cameră"
            self.detector.stop_track(ptz_id)
            return True, "urmărire oprită"
        return False, f"acțiune necunoscută: {action}"

    def _spawn(self, fn, camera_id: str, how: str) -> None:
        def run():
            try:
                fn(camera_id, how)
            except Exception as e:  # noqa: BLE001
                LOG.warning("%s %s (%s): %s", fn.__name__, camera_id, how, e)
                self.notify({"type": "action", "actionCameraId": camera_id, "action": fn.__name__,
                             "ok": False, "message": str(e)[:200]})
        threading.Thread(target=run, daemon=True, name=f"{fn.__name__}-{camera_id}").start()

    # -- PTZ -----------------------------------------------------------------------

    def ptz(self, camera_id: str, how: str = "auto") -> None:
        cam = self.cams[camera_id]
        cfg = (cam.get("alertActions") or {}).get("ptz") or {}
        ptz_cam = self.cams.get(cfg.get("cameraId") or "")
        if not ptz_cam:
            raise RuntimeError("camera PTZ nu mai există")
        dev = self._device(ptz_cam)
        if dev is None:
            raise RuntimeError(f"nu știu cum să comand {ptz_cam.get('name')}: alege producătorul (Hikvision/Dahua/Axis)")
        preset = cfg.get("preset")
        if preset:
            dev.goto_preset(int(preset))
            LOG.info("PTZ %s → preset %s (%s, from %s)", ptz_cam["id"], preset, how, camera_id)
        self.notify({"type": "action", "actionCameraId": camera_id, "action": "ptz", "ok": True,
                     "message": f"{ptz_cam.get('name', 'PTZ')}: preset {preset or '-'}"})
        if not cfg.get("track"):
            return
        time.sleep(PTZ_SETTLE_S if preset else 0)
        classes = detect_classes((cam.get("alarmType") or "person").lower())
        if not classes:  # "motion" cameras: follow people and vehicles
            classes = detect_classes("both")
        ret = cfg.get("returnPreset")

        def on_end(reason: str):
            if ret:
                try:
                    dev.goto_preset(int(ret))
                    LOG.info("PTZ %s back to preset %s (%s)", ptz_cam["id"], ret, reason)
                except Exception as e:  # noqa: BLE001
                    LOG.warning("PTZ return: %s", e)

        seconds = float(cfg.get("trackSeconds") or 60)
        if not self.detector.start_track(ptz_cam["id"], classes, seconds, self._mover(dev), on_end,
                                         zoom=cfg.get("zoom", True)):
            raise RuntimeError(f"{ptz_cam.get('name')} nu e citită de serverul AI, nu o pot urmări")

    # -- talk-down -------------------------------------------------------------------

    def _message(self, name: str | None) -> np.ndarray:
        if name and self.fetch_audio:
            if name not in self._audio_cache:
                data = self.fetch_audio(name)
                if data:
                    self._audio_cache = {name: load_audio(data)}  # keep only the current one
            if name in self._audio_cache:
                return self._audio_cache[name]
        return default_warning()

    def talkdown(self, camera_id: str, how: str = "auto") -> None:
        cam = self.cams[camera_id]
        cfg = (cam.get("alertActions") or {}).get("talkdown") or {}
        target = cfg.get("target") or "self"
        if target == "url":
            dev = self._device(cam, url=cfg.get("url"), vendor=cfg.get("vendor"))
        elif target == "camera":
            other = self.cams.get(cfg.get("cameraId") or "")
            dev = self._device(other) if other else None
        else:
            dev = self._device(cam)
        if dev is None:
            raise RuntimeError("difuzorul nu e configurat corect (producător / adresă)")
        key = f"{dev.info.base}/{dev.info.channel}"
        now = time.time()
        if how == "auto" and now - self._last_talk.get(key, 0) < TALKDOWN_COOLDOWN_S:
            return
        self._last_talk[key] = now
        pcm = self._message(cam.get("talkdownAudio"))
        repeat = max(1, min(5, int(cfg.get("repeat") or 1)))
        gap = np.zeros(int(0.8 * 8000), np.int16)
        audio = np.concatenate([np.concatenate([pcm, gap]) for _ in range(repeat)])
        LOG.info("TALKDOWN %s on %s (%s, %.1fs)", camera_id, dev.info.host, how, len(audio) / 8000)
        self.notify({"type": "action", "actionCameraId": camera_id, "action": "talkdown", "ok": True,
                     "message": "avertizare audio în curs"})
        dev.play_audio(audio)

"""
Per-camera detection rules, set in the camera page of the web app:

  * zones (detectionZones): polygons in image coordinates 0..1,
      [{"name": "Poartă", "points": [[x, y], ...]}]
    A detection counts only if the bottom-centre of its box (where a person or
    vehicle touches the ground) is inside one of the zones. No zones = whole image.

  * arming schedule (armSchedule): when the camera is armed, in the server's
    local time (set TZ=Europe/Bucharest for the worker),
      [{"days": [1, 2, 3, 4, 5], "start": "18:00", "end": "07:00"}]
    days: 1 = Monday ... 7 = Sunday. A range that ends at or before its start
    runs past midnight and belongs to the day it starts on. No ranges = always armed.

Keep in sync with src/lib/detection-rules.ts.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime

LOG = logging.getLogger("yolo.rules")

Polygon = list[tuple[float, float]]


def _load(value):
    if value is None or value == "":
        return None
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            LOG.warning("invalid rules JSON ignored: %.80s", value)
            return None
    return value


def parse_zones(value) -> list[Polygon]:
    zones = []
    for z in _load(value) or []:
        try:
            pts = [(float(p[0]), float(p[1])) for p in z.get("points", [])]
        except (TypeError, ValueError, IndexError, AttributeError):
            continue
        if len(pts) >= 3:
            zones.append(pts)
    return zones


def point_in_polygon(x: float, y: float, poly: Polygon) -> bool:
    """Ray casting; points on the edge may fall either way."""
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def box_in_zones(xyxy_norm: tuple[float, float, float, float], zones: list[Polygon]) -> bool:
    """True if the box's bottom-centre is in any zone (or there are no zones)."""
    if not zones:
        return True
    x1, _y1, x2, y2 = xyxy_norm
    fx, fy = (x1 + x2) / 2.0, y2
    return any(point_in_polygon(fx, fy, z) for z in zones)


def _minutes(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def parse_schedule(value) -> list[tuple[set[int], int, int]]:
    ranges = []
    for r in _load(value) or []:
        try:
            days = {int(d) for d in r.get("days", []) if 1 <= int(d) <= 7}
            start, end = _minutes(r["start"]), _minutes(r["end"])
        except (TypeError, ValueError, KeyError, AttributeError):
            continue
        if days:
            ranges.append((days, start, end))
    return ranges


def is_armed(schedule: list[tuple[set[int], int, int]], when: datetime) -> bool:
    if not schedule:
        return True
    day = when.isoweekday()
    prev_day = 7 if day == 1 else day - 1
    minute = when.hour * 60 + when.minute
    for days, start, end in schedule:
        if start < end:
            if day in days and start <= minute < end:
                return True
        else:  # past midnight (or 24h when start == end)
            if day in days and minute >= start:
                return True
            if prev_day in days and minute < end:
                return True
    return False

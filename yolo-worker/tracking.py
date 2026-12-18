"""Finer rules that need an object followed over time:

  * loitering:      a person (or vehicle) stays in a zone longer than N seconds;
  * line crossing:  a person / vehicle crosses a line, optionally in one
                    direction only (the arrow in the camera page);
  * abandoned:      a bag / backpack / suitcase stays still for N seconds with
                    nobody next to it.

Settings (camera.advancedRules, JSON, edited in the camera page):
  {"intrusion": true,                       # the usual "someone in the zone" alert
   "loiter": {"seconds": 30},               # null = off; applies to the zones
   "lines": [{"name": "Gard", "a": [x, y], "b": [x, y], "direction": "both|forward|backward"}],
   "abandoned": {"seconds": 60}}            # null = off

"forward" = crossing towards the side the arrow in the camera page points to
(side() > 0). Keep in sync with src/lib/detection-rules.ts.
"""
from __future__ import annotations

import itertools
import math
from dataclasses import dataclass, field

from rules import _load, point_in_polygon

PERSON_IDS = {0}
VEHICLE_IDS = {1, 2, 3, 5, 7}
BAG_IDS = {24, 26, 28}  # backpack, handbag, suitcase
BAG_LABELS = {24: "rucsac", 26: "geantă", 28: "valiză"}

MATCH_DIST = {"person": 0.15, "vehicle": 0.25, "bag": 0.08}  # max centre jump between samples
LOST_S = {"person": 3.0, "vehicle": 3.0, "bag": 15.0}       # forget after not seen
STILL_DIST = 0.03          # a bag moving less than this is "still"
OWNER_DIST = 0.2           # a person closer than this to the bag = owner present


def category(cls: int) -> str | None:
    if cls in PERSON_IDS:
        return "person"
    if cls in VEHICLE_IDS:
        return "vehicle"
    if cls in BAG_IDS:
        return "bag"
    return None


@dataclass
class Rules:
    intrusion: bool = True
    loiter_s: float | None = None
    lines: list = field(default_factory=list)   # [(name, (ax, ay), (bx, by), direction)]
    abandoned_s: float | None = None

    @property
    def active(self) -> bool:
        return bool(self.loiter_s or self.lines or self.abandoned_s)


def parse_advanced(value) -> Rules:
    d = _load(value) or {}
    if not isinstance(d, dict):
        return Rules()
    r = Rules(intrusion=d.get("intrusion", True) is not False)
    try:
        if d.get("loiter"):
            r.loiter_s = max(3.0, float(d["loiter"].get("seconds", 30)))
        if d.get("abandoned"):
            r.abandoned_s = max(5.0, float(d["abandoned"].get("seconds", 60)))
    except (TypeError, ValueError, AttributeError):
        pass
    for ln in d.get("lines") or []:
        try:
            a = (float(ln["a"][0]), float(ln["a"][1]))
            b = (float(ln["b"][0]), float(ln["b"][1]))
        except (TypeError, ValueError, KeyError, IndexError):
            continue
        direction = ln.get("direction") if ln.get("direction") in ("forward", "backward") else "both"
        r.lines.append((str(ln.get("name") or f"Linia {len(r.lines) + 1}"), a, b, direction))
    return r


def parse_named_zones(value) -> list[tuple[str, list]]:
    out = []
    for i, z in enumerate(_load(value) or []):
        try:
            pts = [(float(p[0]), float(p[1])) for p in z.get("points", [])]
        except (TypeError, ValueError, IndexError, AttributeError):
            continue
        if len(pts) >= 3:
            out.append((str(z.get("name") or f"Zona {i + 1}"), pts))
    return out


def side(a, b, p) -> float:
    """Sign tells which side of A→B the point is on; > 0 = the side the UI arrow points to."""
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])


def crossing(a, b, p0, p1) -> str | None:
    """'forward' / 'backward' if the move p0→p1 crosses segment AB, else None."""
    s0, s1 = side(a, b, p0), side(a, b, p1)
    if s0 == 0 or s1 == 0 or (s0 > 0) == (s1 > 0):
        return None
    t0, t1 = side(p0, p1, a), side(p0, p1, b)
    if (t0 > 0) == (t1 > 0) and t0 != 0 and t1 != 0:
        return None  # crosses the line's extension, not the segment
    return "forward" if s0 < 0 < s1 else "backward"


@dataclass
class Track:
    id: int
    cat: str
    cls: int
    xyxy: tuple
    first: float
    last: float
    prev_foot: tuple | None = None
    zone_since: dict = field(default_factory=dict)
    fired: set = field(default_factory=set)
    still_since: float = 0.0
    still_ref: tuple | None = None

    @property
    def centre(self):
        x1, y1, x2, y2 = self.xyxy
        return ((x1 + x2) / 2, (y1 + y2) / 2)

    @property
    def foot(self):
        x1, _, x2, y2 = self.xyxy
        return ((x1 + x2) / 2, y2)


class Tracker:
    """Nearest-centre tracking, good enough at 2 samples/s for people and cars."""

    def __init__(self):
        self.tracks: list[Track] = []
        self._ids = itertools.count(1)

    def update(self, boxes, now: float, conf: float) -> list[Track]:
        dets = [(category(b.cls), b) for b in boxes if b.conf >= conf]
        dets = [(c, b) for c, b in dets if c]
        free = set(range(len(self.tracks)))
        pairs = []
        for di, (cat, b) in enumerate(dets):
            cx, cy = (b.xyxy[0] + b.xyxy[2]) / 2, (b.xyxy[1] + b.xyxy[3]) / 2
            for ti in free:
                t = self.tracks[ti]
                if t.cat != cat:
                    continue
                d = math.dist((cx, cy), t.centre)
                if d <= MATCH_DIST[cat]:
                    pairs.append((d, di, ti))
        pairs.sort()
        used_d, used_t = set(), set()
        for _, di, ti in pairs:
            if di in used_d or ti in used_t:
                continue
            used_d.add(di)
            used_t.add(ti)
            t = self.tracks[ti]
            t.prev_foot = t.foot
            t.xyxy, t.last, t.cls = dets[di][1].xyxy, now, dets[di][1].cls
        for di, (cat, b) in enumerate(dets):
            if di not in used_d:
                self.tracks.append(Track(next(self._ids), cat, b.cls, b.xyxy, now, now,
                                         still_since=now))
        self.tracks = [t for t in self.tracks if now - t.last <= LOST_S[t.cat]]
        return self.tracks


def evaluate(tracks: list[Track], rules: Rules, zones: list[tuple[str, list]], watch: set[str],
             now: float) -> list[dict]:
    """Rule events for this sample. ``watch`` = categories that count
    (person / vehicle, from the camera's alarm type)."""
    events = []
    people = [t for t in tracks if t.cat == "person" and now - t.last < 1.5]
    for t in tracks:
        seen_now = t.last == now
        if t.cat in watch and seen_now:
            # -- loitering ------------------------------------------------------
            if rules.loiter_s:
                areas = zones or [("zona supravegheată", None)]
                for i, (name, pts) in enumerate(areas):
                    inside = pts is None or point_in_polygon(*t.foot, pts)
                    if not inside:
                        t.zone_since.pop(i, None)
                        continue
                    since = t.zone_since.setdefault(i, now)
                    key = ("loiter", i)
                    if now - since >= rules.loiter_s and key not in t.fired:
                        t.fired.add(key)
                        events.append({"kind": "loitering", "track": t,
                                       "detail": f"stă de {int(now - since)} s în {name}"})
            # -- line crossing ---------------------------------------------------
            if rules.lines and t.prev_foot:
                for i, (name, a, b, direction) in enumerate(rules.lines):
                    d = crossing(a, b, t.prev_foot, t.foot)
                    if d is None or (direction != "both" and d != direction):
                        continue
                    key = ("line", i, d)
                    if key in t.fired:
                        continue
                    t.fired.add(key)
                    arrow = "" if direction == "both" else " (în sensul săgeții)" if d == "forward" else " (sens invers)"
                    events.append({"kind": "line_crossing", "track": t,
                                   "detail": f"a trecut linia {name}{arrow}", "line": i})
        # -- abandoned object ---------------------------------------------------
        if t.cat == "bag" and rules.abandoned_s:
            c = t.centre
            if t.still_ref is None or math.dist(c, t.still_ref) > STILL_DIST:
                t.still_ref, t.still_since = c, now
            owner_near = any(math.dist(c, p.centre) < OWNER_DIST for p in people)
            if owner_near:  # the clock restarts while someone is next to it
                t.still_since = now
            if now - t.still_since >= rules.abandoned_s and ("abandoned",) not in t.fired:
                t.fired.add(("abandoned",))
                events.append({"kind": "abandoned", "track": t,
                               "detail": f"{BAG_LABELS.get(t.cls, 'obiect')} lăsat nesupravegheat de "
                                         f"{int(now - t.still_since)} s"})
    return events

// Per-camera detection rules (zones + arming schedule) and the dispatcher's
// decision on a detection. The YOLO worker applies the same rules in
// yolo-worker/rules.py; keep the two in sync.

export type Point = [number, number]; // x, y in 0..1 of the image
export type DetectionZone = { name: string; points: Point[] };
export type ArmRange = { days: number[]; start: string; end: string }; // days: 1 = Monday … 7 = Sunday
// forward = crossing towards the side the arrow (drawn in the camera page) points to
export type LineDirection = "both" | "forward" | "backward";
export type RuleLine = { name: string; a: Point; b: Point; direction: LineDirection };
export type AdvancedRules = {
  intrusion: boolean;
  loiter: { seconds: number } | null;
  lines: RuleLine[];
  abandoned: { seconds: number } | null;
};
export const DEFAULT_ADVANCED: AdvancedRules = { intrusion: true, loiter: null, lines: [], abandoned: null };

export const DETECTION_STATUSES = ["NEW", "CONFIRMED", "FALSE_ALARM", "ESCALATED"] as const;
export type DetectionStatus = (typeof DETECTION_STATUSES)[number];

export const STATUS_LABEL: Record<DetectionStatus, string> = {
  NEW: "Nepreluat",
  CONFIRMED: "Confirmat",
  FALSE_ALARM: "Alarmă falsă",
  ESCALATED: "Escaladat",
};

const LABEL_RO: Record<string, string> = {
  person: "persoană", vehicle: "vehicul", car: "mașină", truck: "camion", bus: "autobuz",
  motorcycle: "motocicletă", bicycle: "bicicletă", motion: "mișcare", plate: "număr auto",
  loitering: "staționare suspectă", line_crossing: "trecere linie", abandoned: "obiect abandonat",
  alarm: "alarmă centrală", access: "control acces", fire: "foc / fum", temperature: "temperatură",
};

/** "persoană", "număr auto · B123ABC: listă neagră" … for lists and reports. */
export function detectionText(label: string, detail?: string | null): string {
  const l = LABEL_RO[label] ?? label;
  return detail ? `${l} · ${detail}` : l;
}

export const DAY_LABELS = ["Lu", "Ma", "Mi", "Jo", "Vi", "Sâ", "Du"];

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_ZONES = 16;
const MAX_POINTS = 64;
const MAX_RANGES = 28;

export function isDetectionStatus(v: unknown): v is DetectionStatus {
  return typeof v === "string" && (DETECTION_STATUSES as readonly string[]).includes(v);
}

/** Validates zones from a request. Returns null for "whole image". Throws on bad input. */
export function normalizeZones(input: unknown): DetectionZone[] | null {
  if (input == null || input === "") return null;
  const list = typeof input === "string" ? JSON.parse(input) : input;
  if (!Array.isArray(list)) throw new Error("zonele trebuie să fie o listă");
  if (list.length > MAX_ZONES) throw new Error(`maxim ${MAX_ZONES} zone`);
  const zones = list.map((z, i): DetectionZone => {
    const points = Array.isArray(z?.points) ? z.points : [];
    if (points.length < 3 || points.length > MAX_POINTS) {
      throw new Error(`zona ${i + 1}: între 3 și ${MAX_POINTS} puncte`);
    }
    return {
      name: String(z?.name ?? `Zona ${i + 1}`).slice(0, 60),
      points: points.map((p: unknown) => {
        const [x, y] = Array.isArray(p) ? p : [];
        if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error(`zona ${i + 1}: punct invalid`);
        }
        return [clamp01(x), clamp01(y)] as Point;
      }),
    };
  });
  return zones.length ? zones : null;
}

/** Validates an arming schedule. Returns null for "always armed". Throws on bad input. */
export function normalizeSchedule(input: unknown): ArmRange[] | null {
  if (input == null || input === "") return null;
  const list = typeof input === "string" ? JSON.parse(input) : input;
  if (!Array.isArray(list)) throw new Error("programul trebuie să fie o listă");
  if (list.length > MAX_RANGES) throw new Error(`maxim ${MAX_RANGES} intervale`);
  const ranges = list.map((r, i): ArmRange => {
    const days = Array.isArray(r?.days)
      ? [...new Set<number>(r.days.map(Number))].filter(d => d >= 1 && d <= 7).sort()
      : [];
    if (!days.length) throw new Error(`intervalul ${i + 1}: alege cel puțin o zi`);
    if (!TIME_RE.test(r?.start) || !TIME_RE.test(r?.end)) {
      throw new Error(`intervalul ${i + 1}: ora trebuie să fie HH:MM`);
    }
    return { days, start: r.start, end: r.end };
  });
  return ranges.length ? ranges : null;
}

/** Validates loitering / line / abandoned-object rules. Null = defaults (intrusion only). */
export function normalizeAdvancedRules(input: unknown): AdvancedRules | null {
  if (input == null || input === "") return null;
  const r = (typeof input === "string" ? JSON.parse(input) : input) as Record<string, unknown>;
  if (typeof r !== "object" || Array.isArray(r)) throw new Error("reguli invalide");
  const secs = (v: unknown, min: number, what: string) => {
    const s = Number((v as { seconds?: unknown })?.seconds);
    if (!Number.isFinite(s) || s < min || s > 3600) throw new Error(`${what}: între ${min} și 3600 s`);
    return { seconds: Math.round(s) };
  };
  const lines = Array.isArray(r.lines) ? r.lines : [];
  if (lines.length > 8) throw new Error("maxim 8 linii");
  const out: AdvancedRules = {
    intrusion: r.intrusion !== false,
    loiter: r.loiter ? secs(r.loiter, 3, "staționare") : null,
    abandoned: r.abandoned ? secs(r.abandoned, 5, "obiect abandonat") : null,
    lines: lines.map((l: Record<string, unknown>, i: number): RuleLine => {
      const pt = (p: unknown): Point => {
        const [x, y] = Array.isArray(p) ? p : [];
        if (typeof x !== "number" || typeof y !== "number") throw new Error(`linia ${i + 1}: punct invalid`);
        return [clamp01(x), clamp01(y)];
      };
      const a = pt(l?.a), b = pt(l?.b);
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.02) throw new Error(`linia ${i + 1}: prea scurtă`);
      const d = l?.direction;
      return {
        name: String(l?.name ?? `Linia ${i + 1}`).slice(0, 60),
        a, b,
        direction: d === "forward" || d === "backward" ? d : "both",
      };
    }),
  };
  if (!out.intrusion && !out.loiter && !out.abandoned && !out.lines.length) {
    throw new Error("alege cel puțin o regulă (intruziune, staționare, linie sau obiect abandonat)");
  }
  return out.intrusion && !out.loiter && !out.abandoned && !out.lines.length ? null : out;
}

export function parseStored<T>(value: string | null | undefined): T | null {
  if (!value) return null;
  try { return JSON.parse(value) as T; } catch { return null; }
}

function clamp01(n: number) {
  return Math.min(1, Math.max(0, Math.round(n * 10000) / 10000));
}

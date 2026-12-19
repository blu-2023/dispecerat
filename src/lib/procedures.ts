// Procedures (SOP) per event type: the steps a dispatcher follows on an
// alert, who to call, and the reaction-time targets. Each alert keeps its
// own copy of the steps and a log of what was done and when
// (CameraDetection.procedureLog), so later edits don't rewrite history.

export const EVENT_TYPES: { key: string; label: string }[] = [
  { key: "person", label: "Persoană" },
  { key: "vehicle", label: "Vehicul" },
  { key: "plate", label: "Număr auto (listă)" },
  { key: "loitering", label: "Staționare suspectă" },
  { key: "line_crossing", label: "Trecere linie" },
  { key: "abandoned", label: "Obiect abandonat" },
  { key: "motion", label: "Mișcare" },
  { key: "alarm", label: "Alarmă centrală" },
  { key: "access", label: "Control acces (ușă forțată…)" },
  { key: "fire", label: "Foc / fum (cameră termică)" },
  { key: "temperature", label: "Temperatură peste limită" },
  { key: "offline", label: "Cameră fără video" },
  { key: "tamper", label: "Cameră acoperită / mutată" },
];
const EVENT_KEYS = new Set(EVENT_TYPES.map(e => e.key));

export const CONTACT_ROLES: { key: string; label: string }[] = [
  { key: "POLITIE", label: "Poliție" },
  { key: "POMPIERI", label: "Pompieri (ISU)" },
  { key: "AMBULANTA", label: "Ambulanță" },
  { key: "ENGIE", label: "Dispecerat ENGIE" },
  { key: "ECHIPAJ", label: "Echipaj intervenție" },
  { key: "RESPONSABIL", label: "Responsabil obiectiv" },
  { key: "ALTUL", label: "Altul" },
];
const ROLE_KEYS = new Set(CONTACT_ROLES.map(r => r.key));
export const roleLabel = (k: string) => CONTACT_ROLES.find(r => r.key === k)?.label ?? k;

export type ProcedureStep = { text: string; contactRole?: string | null };
export type LogEntry = {
  at: string; // ISO
  kind: "ack" | "step" | "undo" | "call" | "crew";
  step?: number;
  text: string;
  by: string | null;
};
export type ProcedureLog = {
  procedureId: string | null;
  name: string;
  steps: ProcedureStep[];
  ackTargetS: number;
  closeTargetS: number;
  log: LogEntry[];
};

const VEHICLE_LABELS = new Set(["vehicle", "car", "truck", "bus", "motorcycle", "bicycle"]);

/** The event type a procedure is matched on, from a detection label. */
export function eventTypeOf(label: string): string {
  if (VEHICLE_LABELS.has(label)) return "vehicle";
  return label;
}

export function parseTriggers(s: string | null | undefined): string[] {
  return String(s ?? "").split(",").map(t => t.trim()).filter(Boolean);
}

/** Validates triggers from a request: known types or "*". Throws on bad input. */
export function normalizeTriggers(input: unknown): string {
  const list = Array.isArray(input) ? input.map(String) : parseTriggers(String(input ?? ""));
  if (list.includes("*")) return "*";
  const out = [...new Set(list.filter(t => EVENT_KEYS.has(t)))];
  if (!out.length) throw new Error("alege cel puțin un tip de eveniment");
  return out.join(",");
}

/** Validates steps from a request. Throws on bad input. */
export function normalizeSteps(input: unknown): ProcedureStep[] {
  const list = typeof input === "string" ? JSON.parse(input) : input;
  if (!Array.isArray(list)) throw new Error("pașii trebuie să fie o listă");
  const steps = list
    .map((s): ProcedureStep => ({
      text: String(s?.text ?? "").trim().slice(0, 300),
      contactRole: ROLE_KEYS.has(s?.contactRole) ? s.contactRole : null,
    }))
    .filter(s => s.text);
  if (!steps.length) throw new Error("adaugă cel puțin un pas");
  if (steps.length > 30) throw new Error("maxim 30 de pași");
  return steps;
}

export function normalizeRole(v: unknown): string {
  if (typeof v === "string" && ROLE_KEYS.has(v)) return v;
  throw new Error("rol invalid");
}

export function parseSteps(s: string | null | undefined): ProcedureStep[] {
  try { return normalizeSteps(s ?? "[]"); } catch { return []; }
}

export function parseLog(s: string | null | undefined): ProcedureLog | null {
  if (!s) return null;
  try {
    const v = JSON.parse(s);
    if (!v || !Array.isArray(v.steps) || !Array.isArray(v.log)) return null;
    return v as ProcedureLog;
  } catch { return null; }
}

type ProcedureRow = {
  id: string; siteId: string | null; sector?: string | null; name: string; triggers: string; steps: string;
  ackTargetS: number; closeTargetS: number; updatedAt: Date;
};

/**
 * The procedure for an event: one of the site's own first, then one of the
 * site's sector (gas / photovoltaic), then a general one; within each, a
 * procedure naming the type wins over a "*" one.
 */
export function pickProcedure<T extends ProcedureRow>(
  list: T[], eventType: string, siteId: string | null, sector: string | null = null
): T | null {
  const score = (p: T) => {
    const t = parseTriggers(p.triggers);
    const exact = t.includes(eventType);
    if (!exact && !t.includes("*")) return -1;
    if (p.siteId && p.siteId !== siteId) return -1;
    if (p.sector && p.sector !== sector) return -1;
    return (p.siteId ? 4 : 0) + (p.sector ? 2 : 0) + (exact ? 1 : 0);
  };
  let best: T | null = null;
  let bestScore = -1;
  for (const p of list) {
    const s = score(p);
    if (s > bestScore || (s === bestScore && best && p.updatedAt > best.updatedAt)) { best = p; bestScore = s; }
  }
  return bestScore >= 0 ? best : null;
}

/** Done steps from the log (a later "undo" clears a step). */
export function doneSteps(log: ProcedureLog | null): Map<number, LogEntry> {
  const done = new Map<number, LogEntry>();
  for (const e of log?.log ?? []) {
    if (e.step == null) continue;
    if (e.kind === "step") done.set(e.step, e);
    else if (e.kind === "undo") done.delete(e.step);
  }
  return done;
}

/** Seconds between two times, or null. */
export function secondsBetween(a: Date | null | undefined, b: Date | null | undefined): number | null {
  if (!a || !b) return null;
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 1000));
}

export function fmtDuration(s: number | null | undefined): string {
  if (s == null) return "—";
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

type DefaultProcedure = {
  name: string; sector: string | null; triggers: string; steps: ProcedureStep[]; ackTargetS: number; closeTargetS: number;
};

/** Standard procedures for gas sites (SRM / SRGN); the dispatcher edits them after. */
export const DEFAULT_PROCEDURES: DefaultProcedure[] = [
  {
    name: "Intruziune în perimetru",
    sector: "GAZ",
    triggers: "person,line_crossing,loitering",
    ackTargetS: 30, closeTargetS: 600,
    steps: [
      { text: "Verifică pe camere: câte persoane, unde sunt, ce fac. Urmărește-le pe PTZ." },
      { text: "Pornește avertizarea audio pe difuzorul obiectivului." },
      { text: "Trimite echipajul de intervenție la obiectiv.", contactRole: "ECHIPAJ" },
      { text: "Dacă persoanele nu pleacă sau forțează accesul: anunță Poliția (112).", contactRole: "POLITIE" },
      { text: "Anunță dispeceratul ENGIE.", contactRole: "ENGIE" },
      { text: "Notează sosirea echipajului și concluzia, apoi decide alerta." },
    ],
  },
  {
    name: "Vehicul în zonă / număr pe lista neagră",
    sector: "GAZ",
    triggers: "vehicle,plate",
    ackTargetS: 60, closeTargetS: 600,
    steps: [
      { text: "Verifică vehiculul pe camere: număr, câte persoane coboară, direcție." },
      { text: "Verifică dacă e o intervenție programată (lucrări, citire, mentenanță)." },
      { text: "Dacă nu e autorizat: trimite echipajul.", contactRole: "ECHIPAJ" },
      { text: "Anunță responsabilul obiectivului.", contactRole: "RESPONSABIL" },
    ],
  },
  {
    name: "Obiect abandonat",
    sector: null,
    triggers: "abandoned",
    ackTargetS: 30, closeTargetS: 900,
    steps: [
      { text: "Derulează clipul: cine a lăsat obiectul și în ce direcție a plecat." },
      { text: "Nu trimite pe nimeni să atingă obiectul." },
      { text: "Anunță Poliția (112) dacă obiectul e suspect.", contactRole: "POLITIE" },
      { text: "Anunță dispeceratul ENGIE.", contactRole: "ENGIE" },
    ],
  },
  {
    name: "Alarmă centrală / ușă forțată",
    sector: "GAZ",
    triggers: "alarm,access",
    ackTargetS: 30, closeTargetS: 900,
    steps: [
      { text: "Verifică pe camera adusă în față și pe celelalte camere ale obiectivului." },
      { text: "Verifică starea centralei (armat / dezarmat) și dacă e personal programat pe obiectiv." },
      { text: "Trimite echipajul de intervenție.", contactRole: "ECHIPAJ" },
      { text: "La efracție confirmată sau incendiu: 112.", contactRole: "POLITIE" },
      { text: "Anunță dispeceratul ENGIE.", contactRole: "ENGIE" },
    ],
  },
  {
    name: "Foc sau temperatură peste limită",
    sector: "GAZ",
    triggers: "fire,temperature",
    ackTargetS: 20, closeTargetS: 900,
    steps: [
      { text: "Verifică imediat pe camera termică și pe cea vizibilă: flacără, fum, ce echipament e fierbinte." },
      { text: "Foc sau fum confirmat: sună ISU (112).", contactRole: "POMPIERI" },
      { text: "Anunță dispeceratul ENGIE (posibilă scurgere / oprire stație).", contactRole: "ENGIE" },
      { text: "Trimite echipajul doar la distanță de siguranță; nu intră pe stație.", contactRole: "ECHIPAJ" },
      { text: "Temperatură mare fără foc: anunță responsabilul obiectivului.", contactRole: "RESPONSABIL" },
    ],
  },
  {
    name: "Cameră căzută sau acoperită",
    sector: null,
    triggers: "offline,tamper",
    ackTargetS: 120, closeTargetS: 1800,
    steps: [
      { text: "Verifică celelalte camere ale obiectivului: e căzut tot obiectivul (curent, rețea)?" },
      { text: "Dacă e acoperită sau mutată: tratează ca sabotaj, trimite echipajul.", contactRole: "ECHIPAJ" },
      { text: "Deschide un tichet tehnic pentru cameră." },
    ],
  },
];

/** Standard procedures for photovoltaic parks: wide perimeters, cable and panel theft. */
export const PV_PROCEDURES: DefaultProcedure[] = [
  {
    name: "Intruziune în parcul fotovoltaic",
    sector: "FOTOVOLTAIC",
    triggers: "person,line_crossing,loitering",
    ackTargetS: 30, closeTargetS: 900,
    steps: [
      { text: "Localizează persoanele pe camere și pe planul parcului: lângă ce rând de panouri, invertor sau post de transformare." },
      { text: "Urmărește-le pe PTZ și pornește avertizarea audio, dacă parcul are difuzoare." },
      { text: "Trimite echipajul; spune-i pe ce poartă să intre și unde sunt persoanele.", contactRole: "ECHIPAJ" },
      { text: "Furt de cabluri sau panouri în curs: anunță Poliția (112).", contactRole: "POLITIE" },
      { text: "Anunță responsabilul parcului.", contactRole: "RESPONSABIL" },
      { text: "Notează ce lipsește sau e tăiat (rânduri, cabluri) și concluzia echipajului." },
    ],
  },
  {
    name: "Vehicul în parc în afara programului",
    sector: "FOTOVOLTAIC",
    triggers: "vehicle,plate",
    ackTargetS: 60, closeTargetS: 900,
    steps: [
      { text: "Verifică vehiculul: număr, câte persoane, încarcă ceva (cabluri, panouri)?" },
      { text: "Verifică dacă e o echipă de mentenanță sau curățare programată." },
      { text: "Dacă nu e autorizat: trimite echipajul și notează direcția de plecare.", contactRole: "ECHIPAJ" },
      { text: "Încărcare de materiale confirmată: anunță Poliția (112) cu numărul vehiculului.", contactRole: "POLITIE" },
      { text: "Anunță responsabilul parcului.", contactRole: "RESPONSABIL" },
    ],
  },
  {
    name: "Alarmă centrală / poartă forțată în parc",
    sector: "FOTOVOLTAIC",
    triggers: "alarm,access",
    ackTargetS: 30, closeTargetS: 900,
    steps: [
      { text: "Verifică pe camera adusă în față și pe camerele de perimetru din aceeași zonă." },
      { text: "Verifică dacă e personal programat în parc." },
      { text: "Trimite echipajul de intervenție.", contactRole: "ECHIPAJ" },
      { text: "Efracție confirmată: 112.", contactRole: "POLITIE" },
      { text: "Anunță responsabilul parcului.", contactRole: "RESPONSABIL" },
    ],
  },
  {
    name: "Foc în parc (panouri, invertoare, vegetație)",
    sector: "FOTOVOLTAIC",
    triggers: "fire,temperature",
    ackTargetS: 20, closeTargetS: 900,
    steps: [
      { text: "Verifică pe camera termică: panou, invertor, post de transformare sau vegetație." },
      { text: "Foc sau fum confirmat: sună ISU (112) și spune că e parc fotovoltaic (tensiune continuă, nu se stinge cu apă).", contactRole: "POMPIERI" },
      { text: "Anunță responsabilul parcului pentru deconectare.", contactRole: "RESPONSABIL" },
      { text: "Echipajul rămâne la poartă și ghidează pompierii; nu intră între panouri.", contactRole: "ECHIPAJ" },
    ],
  },
];

export function defaultProceduresFor(sector: string | null): DefaultProcedure[] {
  if (sector === "FOTOVOLTAIC") return PV_PROCEDURES;
  if (sector === "GAZ") return DEFAULT_PROCEDURES;
  return [...DEFAULT_PROCEDURES, ...PV_PROCEDURES];
}

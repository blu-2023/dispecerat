import { sectorLabel } from "./sectors";
// Monthly indicators for the dispatch center, per site: alerts and how they
// were decided, reaction times against the procedure targets, camera
// availability, alarm-panel events and incidents. Used by /kpi and by the
// monthly e-mail report.
import { prisma } from "@/lib/prisma";
import { eventTypeOf, parseLog, EVENT_TYPES } from "@/lib/procedures";

export type Stat = { median: number | null; p90: number | null; avg: number | null; n: number };

export function stat(values: number[]): Stat {
  if (!values.length) return { median: null, p90: null, avg: null, n: 0 };
  const v = [...values].sort((a, b) => a - b);
  const q = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))];
  return { median: q(0.5), p90: q(0.9), avg: Math.round(v.reduce((a, b) => a + b, 0) / v.length), n: v.length };
}

export type SiteKpi = {
  siteId: string;
  code: string;
  name: string;
  sector?: string;
  alerts: number;
  confirmed: number;
  falseAlarm: number;
  escalated: number;
  undecided: number;
  ack: Stat;
  decide: Stat;
  arrive: Stat; // crew sent → arrived, seconds
  ackOnTime: number | null; // share of taken alerts within the procedure target, 0..1
  cameras: number;
  downtimeMin: number; // camera-minutes without video / covered
  availability: number | null; // 0..1
  alarmEvents: number;
  incidents: number;
};

export type Kpis = {
  from: Date;
  to: Date;
  totals: Omit<SiteKpi, "siteId" | "code" | "name" | "sector">;
  sites: SiteKpi[];
  byType: { type: string; label: string; count: number; falseAlarm: number }[];
  byDay: { day: string; count: number }[];
  byDispatcher: { name: string; decided: number; ack: Stat }[];
};

const secs = (a: Date, b: Date | null) => (b ? Math.max(0, Math.round((b.getTime() - a.getTime()) / 1000)) : null);

/** Month range in server local time: "2026-12" → [1 Dec 00:00, 1 Jan 00:00). */
export function monthRange(month?: string | null): { from: Date; to: Date; month: string } {
  const now = new Date();
  const m = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [y, mo] = m.split("-").map(Number);
  return { from: new Date(y, mo - 1, 1), to: new Date(y, mo, 1), month: m };
}

export function previousMonth(d = new Date()): string {
  const p = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  return `${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, "0")}`;
}

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Minutes each camera spent offline / covered inside [from, to), from the
 * health history. The state at `from` is the camera's last change before it.
 */
export function downtimeMinutes(
  events: { cameraId: string; status: string; createdAt: Date }[],
  before: Map<string, string>,
  from: Date,
  to: Date,
): Map<string, number> {
  const end = Math.min(to.getTime(), Date.now());
  const out = new Map<string, number>();
  const byCam = new Map<string, { status: string; at: number }[]>();
  for (const e of events) {
    const list = byCam.get(e.cameraId) ?? [];
    list.push({ status: e.status, at: e.createdAt.getTime() });
    byCam.set(e.cameraId, list);
  }
  for (const cam of new Set([...before.keys(), ...byCam.keys()])) {
    let state = before.get(cam) ?? "online";
    let since = from.getTime();
    let down = 0;
    for (const e of (byCam.get(cam) ?? []).sort((a, b) => a.at - b.at)) {
      if (state !== "online") down += e.at - since;
      state = e.status;
      since = e.at;
    }
    if (state !== "online" && end > since) down += end - since;
    out.set(cam, Math.round(down / 60000));
  }
  return out;
}

export async function computeKpis(
  organizationId: string, from: Date, to: Date, siteId?: string | null, sector?: string | null
): Promise<Kpis> {
  const siteFilter = { ...(siteId && { id: siteId }), ...(sector && { sector }) };
  const sites = await prisma.site.findMany({
    where: { organizationId, active: true, ...siteFilter },
    select: { id: true, code: true, name: true, sector: true, cameras: { select: { id: true, enabled: true } } },
    orderBy: { code: "asc" },
  });
  const siteIds = sites.map(s => s.id);
  const cameraSite = new Map<string, string>();
  for (const s of sites) for (const c of s.cameras) cameraSite.set(c.id, s.id);
  const cameraIds = [...cameraSite.keys()];
  // availability counts only cameras that are on; alerts count from all
  const liveCams = (s: (typeof sites)[number]) => s.cameras.filter(c => c.enabled).map(c => c.id);

  const [detections, healthEvents, lastBefore, alarms, dispatches, incidents] = await Promise.all([
    prisma.cameraDetection.findMany({
      where: { cameraId: { in: cameraIds }, createdAt: { gte: from, lt: to } },
      select: {
        cameraId: true, label: true, status: true, createdAt: true, ackAt: true, handledAt: true,
        procedureLog: true, handledBy: { select: { name: true } },
      },
    }),
    prisma.cameraHealthEvent.findMany({
      where: { cameraId: { in: cameraIds }, createdAt: { gte: from, lt: to } },
      select: { cameraId: true, status: true, createdAt: true },
    }),
    prisma.cameraHealthEvent.findMany({
      where: { cameraId: { in: cameraIds }, createdAt: { lt: from } },
      orderBy: { createdAt: "desc" },
      distinct: ["cameraId"],
      select: { cameraId: true, status: true },
    }),
    prisma.sekaEvent.groupBy({
      by: ["siteId"], _count: true,
      where: { organizationId, siteId: { in: siteIds }, eventQualifier: "E", createdAt: { gte: from, lt: to } },
    }),
    prisma.dispatch.findMany({
      where: { organizationId, siteId: { in: siteIds }, createdAt: { gte: from, lt: to }, arrivedAt: { not: null } },
      select: { siteId: true, createdAt: true, arrivedAt: true },
    }),
    prisma.incident.groupBy({
      by: ["siteId"], _count: true,
      where: { organizationId, siteId: { in: siteIds }, eventTime: { gte: from, lt: to } },
    }),
  ]);

  const down = downtimeMinutes(healthEvents, new Map(lastBefore.map(e => [e.cameraId, e.status])), from, to);
  const periodMin = Math.max(0, Math.round((Math.min(to.getTime(), Date.now()) - from.getTime()) / 60000));

  type Acc = { alerts: number; confirmed: number; falseAlarm: number; escalated: number; undecided: number; ack: number[]; decide: number[]; onTime: number; withTarget: number };
  const blank = (): Acc => ({ alerts: 0, confirmed: 0, falseAlarm: 0, escalated: 0, undecided: 0, ack: [], decide: [], onTime: 0, withTarget: 0 });
  const perSite = new Map<string, Acc>(siteIds.map(id => [id, blank()]));
  const all = blank();
  const types = new Map<string, { count: number; falseAlarm: number }>();
  const days = new Map<string, number>();
  const people = new Map<string, { decided: number; ack: number[] }>();

  for (const d of detections) {
    const site = cameraSite.get(d.cameraId);
    const acc = site ? perSite.get(site) : undefined;
    const ack = secs(d.createdAt, d.ackAt);
    const decide = secs(d.createdAt, d.handledAt);
    const target = parseLog(d.procedureLog)?.ackTargetS ?? 0;
    for (const a of acc ? [acc, all] : [all]) {
      a.alerts++;
      if (d.status === "CONFIRMED") a.confirmed++;
      else if (d.status === "FALSE_ALARM") a.falseAlarm++;
      else if (d.status === "ESCALATED") a.escalated++;
      else a.undecided++;
      if (ack != null) a.ack.push(ack);
      if (decide != null) a.decide.push(decide);
      if (ack != null && target > 0) { a.withTarget++; if (ack <= target) a.onTime++; }
    }
    const t = eventTypeOf(d.label);
    const ty = types.get(t) ?? { count: 0, falseAlarm: 0 };
    ty.count++;
    if (d.status === "FALSE_ALARM") ty.falseAlarm++;
    types.set(t, ty);
    const day = localDay(d.createdAt);
    days.set(day, (days.get(day) ?? 0) + 1);
    if (d.handledBy?.name) {
      const p = people.get(d.handledBy.name) ?? { decided: 0, ack: [] };
      p.decided++;
      if (ack != null) p.ack.push(ack);
      people.set(d.handledBy.name, p);
    }
  }

  const arriveBy = new Map<string, number[]>();
  for (const d of dispatches) {
    const s = secs(d.createdAt, d.arrivedAt)!;
    for (const k of [d.siteId, "*"]) arriveBy.set(k, [...(arriveBy.get(k) ?? []), s]);
  }
  const alarmBy = new Map(alarms.map(a => [a.siteId, a._count]));
  const incidentBy = new Map(incidents.map(i => [i.siteId, i._count]));
  const finish = (a: Acc, cams: string[], alarmEvents: number, incidentsN: number, arrive: number[]) => {
    const downtimeMin = cams.reduce((s, c) => s + (down.get(c) ?? 0), 0);
    const possible = cams.length * periodMin;
    return {
      alerts: a.alerts, confirmed: a.confirmed, falseAlarm: a.falseAlarm, escalated: a.escalated, undecided: a.undecided,
      ack: stat(a.ack), decide: stat(a.decide), arrive: stat(arrive),
      ackOnTime: a.withTarget ? a.onTime / a.withTarget : null,
      cameras: cams.length, downtimeMin,
      availability: possible ? Math.max(0, 1 - downtimeMin / possible) : null,
      alarmEvents, incidents: incidentsN,
    };
  };

  const siteRows: SiteKpi[] = sites.map(s => ({
    siteId: s.id, code: s.code, name: s.name, sector: s.sector,
    ...finish(perSite.get(s.id)!, liveCams(s), alarmBy.get(s.id) ?? 0, incidentBy.get(s.id) ?? 0, arriveBy.get(s.id) ?? []),
  }));

  const byDay: { day: string; count: number }[] = [];
  for (let d = new Date(from); d < to; d.setDate(d.getDate() + 1)) byDay.push({ day: localDay(d), count: days.get(localDay(d)) ?? 0 });

  return {
    from, to,
    totals: finish(all, sites.flatMap(liveCams), alarms.reduce((s, a) => s + a._count, 0), incidents.reduce((s, i) => s + i._count, 0), arriveBy.get("*") ?? []),
    sites: siteRows,
    byType: [...types].map(([type, v]) => ({ type, label: EVENT_TYPES.find(e => e.key === type)?.label ?? type, ...v })).sort((a, b) => b.count - a.count),
    byDay,
    byDispatcher: [...people].map(([name, p]) => ({ name, decided: p.decided, ack: stat(p.ack) })).sort((a, b) => b.decided - a.decided),
  };
}

export const pct = (v: number | null | undefined, digits = 0) => (v == null ? "—" : `${(v * 100).toFixed(digits)}%`);

const dur = (s: number | null) => {
  if (s == null) return "—";
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
};
export { dur as fmtSeconds };

export function monthLabel(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 15).toLocaleDateString("ro-RO", { month: "long", year: "numeric" });
}

/** Rows for the per-site table: same columns on the page, in the e-mail and the CSV. */
export function siteColumns(): { head: string; cell: (s: Omit<SiteKpi, "siteId" | "code" | "name" | "sector">) => string }[] {
  return [
    { head: "Alerte", cell: s => String(s.alerts) },
    { head: "Confirmate", cell: s => String(s.confirmed) },
    { head: "Escaladate", cell: s => String(s.escalated) },
    { head: "Alarme false", cell: s => `${s.falseAlarm} (${pct(s.alerts ? s.falseAlarm / s.alerts : null)})` },
    { head: "Nepreluate", cell: s => String(s.undecided) },
    { head: "Preluare (mediană)", cell: s => dur(s.ack.median) },
    { head: "Preluare (90%)", cell: s => dur(s.ack.p90) },
    { head: "În țintă", cell: s => pct(s.ackOnTime) },
    { head: "Decizie (mediană)", cell: s => dur(s.decide.median) },
    { head: "Sosire echipaj (mediană)", cell: s => (s.arrive.n ? `${dur(s.arrive.median)} (${s.arrive.n})` : "—") },
    { head: "Disponibilitate camere", cell: s => pct(s.availability, 1) },
    { head: "Alarme centrală", cell: s => String(s.alarmEvents) },
    { head: "Sesizări", cell: s => String(s.incidents) },
  ];
}

export function kpiCsv(k: Kpis): string {
  const cols = siteColumns();
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const lines = [["Cod", "Obiectiv", "Sector", ...cols.map(c => c.head)].map(q).join(";")];
  for (const s of k.sites) lines.push([s.code, s.name, sectorLabel(s.sector, true), ...cols.map(c => c.cell(s))].map(q).join(";"));
  lines.push(["", "TOTAL", ...cols.map(c => c.cell(k.totals))].map(q).join(";"));
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

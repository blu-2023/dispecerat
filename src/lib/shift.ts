// Shift handover: the current shift's window and what happened in it.
import { prisma } from "@/lib/prisma";
import { DETECTION_STATUSES, detectionText, type DetectionStatus } from "@/lib/detection-rules";

export const DEFAULT_SHIFT_CHANGES = "07:00,19:00";

export function parseShiftChanges(v?: string | null): number[] {
  const mins = String(v || DEFAULT_SHIFT_CHANGES).split(/[\s,;]+/)
    .map(t => t.match(/^([01]?\d|2[0-3]):([0-5]\d)$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map(m => Number(m[1]) * 60 + Number(m[2]));
  return [...new Set(mins)].sort((a, b) => a - b);
}

/** Start of the shift that contains `now` (server local time). */
export function shiftStart(now: Date, changes: number[]): Date {
  const list = changes.length ? changes : parseShiftChanges(DEFAULT_SHIFT_CHANGES);
  for (let back = 0; back <= 1; back++) {
    const day = new Date(now);
    day.setDate(day.getDate() - back);
    for (const m of [...list].reverse()) {
      const t = new Date(day);
      t.setHours(Math.floor(m / 60), m % 60, 0, 0);
      if (t <= now) return t;
    }
  }
  return new Date(now.getTime() - 12 * 3600 * 1000);
}

export type ShiftItem = { id: string; at: string; camera: string; text: string; status: string; note?: string | null };
export type ShiftSummary = {
  detections: { total: number; byStatus: Record<DetectionStatus, number>; byType: Record<string, number> };
  pending: ShiftItem[];
  escalated: ShiftItem[];
  plates: { reads: number; black: number };
  health: { events: number; problems: { camera: string; status: string; message: string | null; since: string }[] };
  pcsOffline: string[];
  incidents: { opened: number; open: number };
};

const PC_ONLINE_MS = 90 * 1000;

export async function buildShiftSummary(orgId: string, from: Date, to: Date): Promise<ShiftSummary> {
  const inRange = { gte: from, lte: to };
  const [dets, pendingAll, plateReads, blackHits, healthEvents, problems, pcs, opened, open] = await Promise.all([
    prisma.cameraDetection.findMany({
      where: { camera: { organizationId: orgId }, createdAt: inRange },
      select: { id: true, label: true, detail: true, status: true, note: true, createdAt: true, camera: { select: { name: true, site: { select: { code: true } } } } },
      orderBy: { createdAt: "asc" },
    }),
    // Not handled yet, from this shift or earlier ones (last 7 days).
    prisma.cameraDetection.findMany({
      where: { camera: { organizationId: orgId }, status: "NEW", createdAt: { gte: new Date(to.getTime() - 7 * 86400000), lte: to } },
      select: { id: true, label: true, detail: true, status: true, note: true, createdAt: true, camera: { select: { name: true, site: { select: { code: true } } } } },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.plateRead.count({ where: { camera: { organizationId: orgId }, createdAt: inRange } }),
    prisma.plateRead.count({ where: { camera: { organizationId: orgId }, createdAt: inRange, list: "BLACK" } }),
    prisma.cameraHealthEvent.count({ where: { camera: { organizationId: orgId }, createdAt: inRange } }),
    prisma.cameraHealth.findMany({
      where: { camera: { organizationId: orgId }, status: { not: "online" } },
      select: { status: true, message: true, since: true, camera: { select: { name: true, site: { select: { code: true } } } } },
    }),
    prisma.systemNode.findMany({ where: { kind: "pc" }, select: { name: true, lastSeen: true } }),
    prisma.incident.count({ where: { organizationId: orgId, eventTime: inRange } }),
    prisma.incident.count({ where: { organizationId: orgId, status: { in: ["NEW", "IN_PROGRESS"] } } }),
  ]);
  const byStatus = Object.fromEntries(DETECTION_STATUSES.map(s => [s, 0])) as Record<DetectionStatus, number>;
  const byType: Record<string, number> = {};
  for (const d of dets) {
    if (d.status in byStatus) byStatus[d.status as DetectionStatus]++;
    const t = detectionText(d.label);
    byType[t] = (byType[t] ?? 0) + 1;
  }
  const item = (d: (typeof dets)[number]): ShiftItem => ({
    id: d.id, at: d.createdAt.toISOString(), camera: `${d.camera.site.code} · ${d.camera.name}`,
    text: detectionText(d.label, d.detail), status: d.status, note: d.note,
  });
  return {
    detections: { total: dets.length, byStatus, byType },
    pending: pendingAll.map(item),
    escalated: dets.filter(d => d.status === "ESCALATED").map(item),
    plates: { reads: plateReads, black: blackHits },
    health: {
      events: healthEvents,
      problems: problems.map(p => ({ camera: `${p.camera.site.code} · ${p.camera.name}`, status: p.status, message: p.message, since: p.since.toISOString() })),
    },
    pcsOffline: pcs.filter(p => to.getTime() - p.lastSeen.getTime() > PC_ONLINE_MS).map(p => p.name),
    incidents: { opened, open },
  };
}

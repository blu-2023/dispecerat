// Alarm panel (SEKA / Contact ID) and access control → camera alerts.
//  - An alarm on a zone / door linked to a camera raises an alert on that
//    camera, through the AI worker (snapshot, 30 s clip, consoles, phones,
//    PTZ / talk-down), like an AI detection. Without a link: the site's first
//    camera. If the worker is down, the alert is saved directly.
//  - Open / close reports keep the site's armed state.
import { prisma } from "@/lib/prisma";
import { activeWorker } from "@/lib/worker-lease";

const WORKER = process.env.YOLO_ACTIONS_URL || "http://127.0.0.1:4003";

/** "003" → "3", "Ușa 1 " → "Ușa 1" (zone numbers are compared without leading zeros). */
export function normalizeZone(z: string | null | undefined): string {
  const s = String(z ?? "").trim();
  return /^\d+$/.test(s) ? String(Number(s)) : s.slice(0, 60);
}

// Contact ID open / close (by user, remote, quick, keyswitch…).
const OPEN_CLOSE = new Set(["400", "401", "402", "403", "404", "405", "407", "408", "409", "441"]);

/** New armed state for a Contact ID report, or null if it isn't an open / close. */
export function armStateFor(eventCode: string, qualifier: string): "ARMED" | "DISARMED" | null {
  if (!OPEN_CLOSE.has(eventCode)) return null;
  if (qualifier === "E") return "DISARMED"; // 1xxx = opening
  if (qualifier === "R") return "ARMED"; // 3xxx = closing
  return null;
}

export async function raiseSiteAlarm(opts: {
  organizationId: string; siteId: string; source: "seka" | "access"; zone: string | null;
  label: "alarm" | "access"; detail: string;
}): Promise<{ cameraId: string | null; via: "worker" | "direct" | null; zoneName: string | null }> {
  const zone = normalizeZone(opts.zone);
  const link = zone
    ? await prisma.alarmLink.findUnique({ where: { siteId_source_zone: { siteId: opts.siteId, source: opts.source, zone } } })
    : null;
  let cameraId = link?.cameraId ?? null;
  if (cameraId) {
    const ok = await prisma.camera.findFirst({ where: { id: cameraId, organizationId: opts.organizationId }, select: { id: true } });
    if (!ok) cameraId = null;
  }
  if (!cameraId) {
    const first = await prisma.camera.findFirst({
      where: { siteId: opts.siteId, organizationId: opts.organizationId, enabled: true },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      select: { id: true },
    });
    cameraId = first?.id ?? null;
  }
  const zoneName = link?.name ?? null;
  if (!cameraId) return { cameraId: null, via: null, zoneName };
  const detail = (zoneName ? `${opts.detail} · ${zoneName}` : opts.detail).slice(0, 200);

  try {
    const target = (await activeWorker())?.actionsUrl || WORKER;
    const r = await fetch(`${target}/alert`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-yolo-token": process.env.YOLO_INGEST_TOKEN || "dev-token" },
      body: JSON.stringify({ cameraId, label: opts.label, detail }),
      signal: AbortSignal.timeout(4000),
    });
    if (r.ok) return { cameraId, via: "worker", zoneName };
  } catch {
    // worker down: keep the alert anyway
  }
  await prisma.cameraDetection.create({
    data: { cameraId, label: opts.label, confidence: 1, verified: true, detail },
  });
  return { cameraId, via: "direct", zoneName };
}

type SekaInfo = { type: string; label: string };
type SekaParsed = { eventCode: string; qualifier: string; zone: string };

/**
 * What a SEKA / Contact ID event does besides the incident: armed state on
 * open / close, camera alert on an alarm. Called by the TCP ingest and the poller.
 */
export async function afterSekaEvent(site: { id: string; organizationId: string } | null, parsed: SekaParsed, info: SekaInfo) {
  if (!site) return null;
  const arm = armStateFor(parsed.eventCode, parsed.qualifier);
  if (arm) {
    await prisma.site.update({
      where: { id: site.id },
      data: { armState: arm, armChangedAt: new Date(), armUser: normalizeZone(parsed.zone) || null },
    });
    return { arm };
  }
  if (parsed.qualifier !== "E" || ["ARM_DISARM", "TEST", "BYPASS"].includes(info.type)) return null;
  const zone = normalizeZone(parsed.zone);
  const alert = await raiseSiteAlarm({
    organizationId: site.organizationId, siteId: site.id, source: "seka", zone,
    label: "alarm", detail: `${info.label}${zone && zone !== "0" ? ` · zona ${zone}` : ""}`,
  });
  return { alert };
}

export const ACCESS_EVENTS: Record<string, { label: string; alarm: boolean }> = {
  forced: { label: "Ușă forțată", alarm: true },
  held_open: { label: "Ușă ținută deschisă", alarm: true },
  tamper: { label: "Sabotaj cititor", alarm: true },
  duress: { label: "Cod de constrângere", alarm: true },
  denied: { label: "Acces refuzat", alarm: false },
  granted: { label: "Acces permis", alarm: false },
  other: { label: "Eveniment acces", alarm: false },
};

// Repeated denied badges at the same door within this window raise an alarm.
const DENIED_WINDOW_MS = 2 * 60 * 1000;
const DENIED_ALARM_COUNT = 3;

export async function handleAccessEvent(opts: {
  organizationId: string; siteId: string; door: string; event: string; person?: string | null; raw?: string | null;
}) {
  const event = opts.event in ACCESS_EVENTS ? opts.event : "other";
  const door = normalizeZone(opts.door) || "?";
  let alarm = ACCESS_EVENTS[event].alarm;
  if (event === "denied") {
    const recent = await prisma.accessEvent.count({
      where: { siteId: opts.siteId, door, event: "denied", createdAt: { gte: new Date(Date.now() - DENIED_WINDOW_MS) } },
    });
    alarm = recent + 1 >= DENIED_ALARM_COUNT;
  }
  const saved = await prisma.accessEvent.create({
    data: {
      organizationId: opts.organizationId, siteId: opts.siteId, door, event,
      person: opts.person?.slice(0, 120) || null, raw: opts.raw?.slice(0, 2000) || null, alarm,
    },
  });
  if (!alarm) return { saved, alert: null };
  const label = event === "denied" ? `${DENIED_ALARM_COUNT}× acces refuzat` : ACCESS_EVENTS[event].label;
  const alert = await raiseSiteAlarm({
    organizationId: opts.organizationId, siteId: opts.siteId, source: "access", zone: door,
    label: "access", detail: `${label} · ușa ${door}${opts.person ? ` · ${opts.person}` : ""}`,
  });
  return { saved, alert };
}

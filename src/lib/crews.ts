// Intervention crews: position, distance / ETA to a site, dispatch life cycle
// (sent → accepted → arrived → closed). Shared by the dispatcher console,
// the crew's phone page and the GPS endpoint.
import { randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { telegram } from "@/lib/telegram";
import { appendProcedureLog } from "@/lib/procedures-db";
import { publicBaseUrl } from "@/lib/reports";

export const CREW_STATUS: Record<string, string> = {
  AVAILABLE: "Disponibil",
  DISPATCHED: "Trimis",
  ON_SITE: "La obiectiv",
  OFF: "În afara turei",
};

// Average speed for the estimate (straight-line distance × 1.3 for roads).
const AVG_KMH = Number(process.env.CREW_AVG_KMH || 45);
// A position older than this is shown as stale.
export const POSITION_STALE_MS = 5 * 60 * 1000;

export function newCrewToken() {
  return randomBytes(18).toString("base64url");
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function etaMinutes(km: number) {
  return Math.max(1, Math.round(((km * 1.3) / AVG_KMH) * 60));
}

export function mapsLink(lat: number, lng: number) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
}

type CrewRow = { id: string; name: string; status: string; lat: number | null; lng: number | null; positionAt: Date | null; active: boolean };

/** Crews for a site: available first, then by distance. */
export function rankCrews<T extends CrewRow>(crews: T[], site: { lat: number | null; lng: number | null }) {
  const now = Date.now();
  return crews
    .filter(c => c.active && c.status !== "OFF")
    .map(c => {
      const km = c.lat != null && c.lng != null && site.lat != null && site.lng != null
        ? distanceKm({ lat: c.lat, lng: c.lng }, { lat: site.lat, lng: site.lng }) : null;
      return {
        ...c,
        distanceKm: km == null ? null : Math.round(km * 10) / 10,
        etaMin: km == null ? null : etaMinutes(km),
        stale: !c.positionAt || now - c.positionAt.getTime() > POSITION_STALE_MS,
      };
    })
    .sort((a, b) =>
      (a.status === "AVAILABLE" ? 0 : 1) - (b.status === "AVAILABLE" ? 0 : 1) ||
      (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9));
}

async function notifyCrew(organizationId: string, crew: { telegramChat: string | null; token: string }, text: string) {
  if (!crew.telegramChat) return;
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { telegramBotToken: true } });
  if (!org?.telegramBotToken) return;
  const base = publicBaseUrl();
  await telegram(org.telegramBotToken, "sendMessage", {
    chat_id: crew.telegramChat,
    text: base ? `${text}\n\nPagina echipajului: ${base}/crew/${crew.token}` : text,
    disable_web_page_preview: true,
  }).catch(e => console.error("crew telegram failed", e));
}

export async function createDispatch(opts: {
  organizationId: string; crewId: string; siteId: string; detectionId?: string | null;
  reason?: string | null; userId: string | null; userName: string | null;
}) {
  const [crew, site] = await Promise.all([
    prisma.crew.findFirst({ where: { id: opts.crewId, organizationId: opts.organizationId, active: true } }),
    prisma.site.findFirst({ where: { id: opts.siteId, organizationId: opts.organizationId } }),
  ]);
  if (!crew) throw new Error("echipaj necunoscut");
  if (!site) throw new Error("obiectiv necunoscut");
  const open = await prisma.dispatch.findFirst({ where: { crewId: crew.id, closedAt: null } });
  if (open) throw new Error(`${crew.name} are deja o intervenție deschisă`);
  const km = crew.lat != null && crew.lng != null && site.lat != null && site.lng != null
    ? distanceKm({ lat: crew.lat, lng: crew.lng }, { lat: site.lat, lng: site.lng }) : null;
  const d = await prisma.dispatch.create({
    data: {
      organizationId: opts.organizationId, crewId: crew.id, siteId: site.id,
      detectionId: opts.detectionId || null, reason: opts.reason?.slice(0, 300) || null,
      distanceKm: km == null ? null : Math.round(km * 10) / 10, etaMin: km == null ? null : etaMinutes(km),
      createdById: opts.userId,
    },
  });
  await prisma.crew.update({ where: { id: crew.id }, data: { status: "DISPATCHED" } });
  if (d.detectionId) {
    // sending a crew also takes the alert
    await prisma.cameraDetection.updateMany({
      where: { id: d.detectionId, ackAt: null },
      data: { ackAt: d.createdAt, ackById: opts.userId },
    });
    await appendProcedureLog(d.detectionId, opts.organizationId, [{
      at: d.createdAt.toISOString(), kind: "crew", by: opts.userName,
      text: `Trimis echipajul ${crew.name}${d.etaMin != null ? ` (${d.distanceKm} km, ~${d.etaMin} min)` : ""}`,
    }]);
  }
  const where = [site.address, site.lat != null && site.lng != null ? mapsLink(site.lat, site.lng) : null].filter(Boolean).join("\n");
  await notifyCrew(opts.organizationId, crew, `🚨 Intervenție: ${site.code} · ${site.name}\n${opts.reason ?? ""}\n${where}`.trim());
  return d;
}

export const DISPATCH_ACTIONS = ["accept", "arrive", "close", "cancel"] as const;
export type DispatchAction = (typeof DISPATCH_ACTIONS)[number];

const ACTION_TEXT: Record<DispatchAction, string> = {
  accept: "a preluat intervenția",
  arrive: "a ajuns la obiectiv",
  close: "a terminat intervenția",
  cancel: "intervenție anulată",
};

/** Moves a dispatch forward (from the console or the crew's phone). */
export async function advanceDispatch(opts: {
  dispatchId: string; organizationId: string; action: DispatchAction; outcome?: string | null; by: string | null;
}) {
  const d = await prisma.dispatch.findFirst({
    where: { id: opts.dispatchId, organizationId: opts.organizationId },
    include: { crew: true },
  });
  if (!d) throw new Error("intervenție necunoscută");
  if (d.closedAt) throw new Error("intervenția e închisă");
  const now = new Date();
  const data: Record<string, unknown> = {};
  let crewStatus: string | null = null;
  if (opts.action === "accept") data.acceptedAt = d.acceptedAt ?? now;
  if (opts.action === "arrive") { data.acceptedAt = d.acceptedAt ?? now; data.arrivedAt = d.arrivedAt ?? now; crewStatus = "ON_SITE"; }
  if (opts.action === "close" || opts.action === "cancel") {
    data.closedAt = now;
    data.cancelled = opts.action === "cancel";
    crewStatus = "AVAILABLE";
  }
  const outcome = opts.outcome?.trim().slice(0, 1000);
  if (outcome) data.outcome = outcome;
  const updated = await prisma.dispatch.update({ where: { id: d.id }, data });
  if (crewStatus) await prisma.crew.update({ where: { id: d.crewId }, data: { status: crewStatus } });
  if (d.detectionId) {
    const mins = Math.round((now.getTime() - d.createdAt.getTime()) / 60000);
    await appendProcedureLog(d.detectionId, opts.organizationId, [{
      at: now.toISOString(), kind: "crew", by: opts.by,
      text: `Echipajul ${d.crew.name} ${ACTION_TEXT[opts.action]}${opts.action === "arrive" ? ` (după ${mins} min)` : ""}${outcome ? `: ${outcome}` : ""}`,
    }]);
  }
  return updated;
}

// A dispatched crew closer than this to the site is marked "arrived".
const ARRIVE_M = Number(process.env.CREW_ARRIVE_METERS || 150);

/**
 * Saves a GPS position for a crew (by its token) and marks the open dispatch
 * as arrived when the crew reaches the site. Returns false for an unknown token.
 */
export async function savePosition(token: string, lat: number, lng: number, speedKmh?: number | null) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  const crew = await prisma.crew.findFirst({ where: { token, active: true } });
  if (!crew) return false;
  await prisma.crew.update({
    where: { id: crew.id },
    data: { lat, lng, positionAt: new Date(), speedKmh: speedKmh != null && Number.isFinite(speedKmh) ? Math.round(speedKmh) : null },
  });
  if (crew.status === "DISPATCHED") {
    const d = await prisma.dispatch.findFirst({
      where: { crewId: crew.id, closedAt: null, arrivedAt: null },
      include: { site: { select: { lat: true, lng: true } } },
    });
    if (d?.site.lat != null && d.site.lng != null && distanceKm({ lat, lng }, { lat: d.site.lat, lng: d.site.lng }) * 1000 <= ARRIVE_M) {
      await advanceDispatch({ dispatchId: d.id, organizationId: crew.organizationId, action: "arrive", by: "GPS" });
    }
  }
  return true;
}

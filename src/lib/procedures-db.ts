import { normalizeSector } from "./sectors";
import { prisma } from "@/lib/prisma";
import {
  eventTypeOf, normalizeRole, normalizeSteps, normalizeTriggers, parseLog, parseSteps, pickProcedure,
  type LogEntry, type ProcedureLog,
} from "@/lib/procedures";

// Server-side: procedures and contacts from the database, request validation.

export async function loadProcedureFor(organizationId: string, label: string, siteId: string) {
  const site = await prisma.site.findUnique({ where: { id: siteId }, select: { sector: true } });
  const sector = site?.sector ?? null;
  const list = await prisma.procedure.findMany({
    where: {
      organizationId, active: true,
      AND: [{ OR: [{ siteId: null }, { siteId }] }, { OR: [{ sector: null }, ...(sector ? [{ sector }] : [])] }],
    },
  });
  return pickProcedure(list, eventTypeOf(label), siteId, sector);
}

export async function loadContacts(organizationId: string, siteId: string | null) {
  return prisma.emergencyContact.findMany({
    where: { organizationId, OR: [{ siteId: null }, ...(siteId ? [{ siteId }] : [])] },
    orderBy: [{ siteId: { sort: "desc", nulls: "last" } }, { position: "asc" }, { createdAt: "asc" }],
  });
}

/** A detection with its procedure log (a fresh snapshot of the matching procedure if none yet). */
export async function detectionProcedure(id: string, organizationId: string) {
  const d = await prisma.cameraDetection.findFirst({
    where: { id, camera: { organizationId } },
    include: { camera: { select: { siteId: true, site: { select: { sector: true } } } } },
  });
  if (!d) return null;
  let log = parseLog(d.procedureLog);
  if (!log) {
    const p = await loadProcedureFor(organizationId, d.label, d.camera.siteId);
    log = {
      procedureId: p?.id ?? null,
      name: p?.name ?? "",
      steps: p ? parseSteps(p.steps) : [],
      ackTargetS: p?.ackTargetS ?? 60,
      closeTargetS: p?.closeTargetS ?? 600,
      log: [],
    };
  }
  return { d, log };
}

/** Adds entries to an alert's log (system events: crew sent / arrived …). */
export async function appendProcedureLog(detectionId: string, organizationId: string, entries: LogEntry[]) {
  const x = await detectionProcedure(detectionId, organizationId);
  if (!x || !entries.length) return;
  const next: ProcedureLog = { ...x.log, log: [...x.log.log, ...entries].slice(-500) };
  await prisma.cameraDetection.update({ where: { id: detectionId }, data: { procedureLog: JSON.stringify(next) } });
}

function seconds(v: unknown, def: number) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 && n <= 86400 ? n : def;
}

export async function validateProcedure(body: Record<string, unknown> | null, organizationId: string) {
  const name = String(body?.name ?? "").trim().slice(0, 120);
  if (!name) throw new Error("numele lipsește");
  let siteId: string | null = null;
  if (body?.siteId) {
    const site = await prisma.site.findFirst({ where: { id: String(body.siteId), organizationId }, select: { id: true } });
    if (!site) throw new Error("obiectiv necunoscut");
    siteId = site.id;
  }
  return {
    name,
    siteId,
    sector: normalizeSector(body?.sector),
    triggers: normalizeTriggers(body?.triggers),
    steps: JSON.stringify(normalizeSteps(body?.steps)),
    ackTargetS: seconds(body?.ackTargetS, 60),
    closeTargetS: seconds(body?.closeTargetS, 600),
    active: body?.active !== false,
  };
}

export async function validateContact(body: Record<string, unknown> | null, organizationId: string) {
  const name = String(body?.name ?? "").trim().slice(0, 120);
  const phone = String(body?.phone ?? "").trim().slice(0, 40);
  if (!name) throw new Error("numele lipsește");
  if (!/^[+\d][\d\s()./-]{1,39}$/.test(phone)) throw new Error("telefon invalid");
  let siteId: string | null = null;
  if (body?.siteId) {
    const site = await prisma.site.findFirst({ where: { id: String(body.siteId), organizationId }, select: { id: true } });
    if (!site) throw new Error("obiectiv necunoscut");
    siteId = site.id;
  }
  const position = Math.round(Number(body?.position ?? 0));
  return {
    name, phone, siteId,
    role: normalizeRole(body?.role),
    notes: String(body?.notes ?? "").trim().slice(0, 300) || null,
    position: Number.isFinite(position) ? position : 0,
  };
}


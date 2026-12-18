import { prisma } from "@/lib/prisma";
import { eventTypeOf, normalizeRole, normalizeSteps, normalizeTriggers, pickProcedure } from "@/lib/procedures";

// Server-side: procedures and contacts from the database, request validation.

export async function loadProcedureFor(organizationId: string, label: string, siteId: string) {
  const list = await prisma.procedure.findMany({
    where: { organizationId, active: true, OR: [{ siteId: null }, { siteId }] },
  });
  return pickProcedure(list, eventTypeOf(label), siteId);
}

export async function loadContacts(organizationId: string, siteId: string | null) {
  return prisma.emergencyContact.findMany({
    where: { organizationId, OR: [{ siteId: null }, ...(siteId ? [{ siteId }] : [])] },
    orderBy: [{ siteId: { sort: "desc", nulls: "last" } }, { position: "asc" }, { createdAt: "asc" }],
  });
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


import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  doneSteps, parseLog, parseSteps, roleLabel,
  type LogEntry, type ProcedureLog,
} from "@/lib/procedures";
import { loadContacts, loadProcedureFor } from "@/lib/procedures-db";

type Ctx = { params: Promise<{ id: string }> };

async function load(id: string, organizationId: string) {
  const d = await prisma.cameraDetection.findFirst({
    where: { id, camera: { organizationId } },
    include: { camera: { select: { siteId: true } } },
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

async function view(id: string, organizationId: string) {
  const x = await load(id, organizationId);
  if (!x) return null;
  const { d, log } = x;
  const [contacts, ackBy] = await Promise.all([
    loadContacts(organizationId, d.camera.siteId),
    d.ackById ? prisma.user.findUnique({ where: { id: d.ackById }, select: { name: true } }) : null,
  ]);
  return {
    procedure: log,
    done: Object.fromEntries(doneSteps(log)),
    contacts: contacts.map(c => ({ id: c.id, role: c.role, roleLabel: roleLabel(c.role), name: c.name, phone: c.phone, notes: c.notes, site: !!c.siteId })),
    createdAt: d.createdAt,
    ackAt: d.ackAt,
    ackBy: ackBy?.name ?? null,
    handledAt: d.handledAt,
    status: d.status,
    now: new Date(),
  };
}

export async function GET(_request: NextRequest, { params }: Ctx) {
  const session = await getServerSession(authOptions);
  const orgId = session?.user?.organizationId;
  if (!orgId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const { id } = await params;
  const v = await view(id, orgId);
  return v ? NextResponse.json(v) : NextResponse.json({ error: "Not found" }, { status: 404 });
}

// POST { action: "ack" } | { action: "step" | "undo", step } | { action: "call", contactId }
// Any action also takes the alert ("Preiau"), which starts the reaction clock.
export async function POST(request: NextRequest, { params }: Ctx) {
  const session = await getServerSession(authOptions);
  const user = session?.user;
  if (!user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const action = body?.action;
  const x = await load(id, user.organizationId);
  if (!x) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { d, log } = x;
  const now = new Date();
  const by = user.name ?? null;
  const entries: LogEntry[] = [];

  if (!d.ackAt) entries.push({ at: now.toISOString(), kind: "ack", text: "Alertă preluată", by });
  if (action === "step" || action === "undo") {
    const step = Number(body?.step);
    if (!Number.isInteger(step) || step < 0 || step >= log.steps.length) {
      return NextResponse.json({ error: "pas invalid" }, { status: 400 });
    }
    const isDone = doneSteps(log).has(step);
    if ((action === "step") !== isDone) {
      entries.push({ at: now.toISOString(), kind: action, step, text: log.steps[step].text, by });
    }
  } else if (action === "call") {
    const c = await prisma.emergencyContact.findFirst({
      where: { id: String(body?.contactId ?? ""), organizationId: user.organizationId },
    });
    if (!c) return NextResponse.json({ error: "contact necunoscut" }, { status: 400 });
    entries.push({ at: now.toISOString(), kind: "call", text: `Apel ${roleLabel(c.role)}: ${c.name} ${c.phone}`, by });
  } else if (action !== "ack") {
    return NextResponse.json({ error: "acțiune invalidă" }, { status: 400 });
  }

  if (entries.length) {
    const next: ProcedureLog = { ...log, log: [...log.log, ...entries].slice(-500) };
    await prisma.cameraDetection.update({
      where: { id },
      data: {
        procedureLog: JSON.stringify(next),
        ...(!d.ackAt && { ackAt: now, ackById: user.id }),
      },
    });
    if (!d.ackAt) {
      await prisma.auditLog.create({
        data: {
          organizationId: user.organizationId, userId: user.id, action: "DETECTION_ACK",
          entityType: "CameraDetection", entityId: id,
          details: JSON.stringify({ seconds: Math.round((now.getTime() - d.createdAt.getTime()) / 1000) }),
        },
      }).catch(() => {});
    }
  }
  return NextResponse.json(await view(id, user.organizationId));
}

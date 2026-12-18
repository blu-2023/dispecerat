import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import { sendEmail } from "@/lib/email";
import { publicBaseUrl } from "@/lib/reports";
import { STATUS_LABEL, isDetectionStatus } from "@/lib/detection-rules";
import type { ShiftSummary } from "@/lib/shift";

const fmt = (d: Date | string) => new Date(d).toLocaleString("ro-RO", { timeZone: process.env.TZ || "Europe/Bucharest" });

// POST { to? } — email the handover report (default: the daily report recipients).
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  let orgId: string;
  try { orgId = await getOrgId(); } catch { return NextResponse.json({ error: "Neautorizat" }, { status: 401 }); }
  const { id } = await params;
  const h = await prisma.shiftHandover.findUnique({ where: { id }, include: { organization: { select: { name: true, dailyReportTo: true } } } });
  if (!h || h.organizationId !== orgId) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await request.json().catch(() => ({}));
  const to = String(body.to || h.organization.dailyReportTo || "").trim();
  if (!to) return NextResponse.json({ error: "completează adresa (sau destinatarii raportului zilnic din Setări)" }, { status: 400 });
  const s = JSON.parse(h.summary) as ShiftSummary;
  const st = (x: string) => (isDetectionStatus(x) ? STATUS_LABEL[x] : x);
  const lines = [
    `Raport de predare a turei — ${h.organization.name}`,
    `Tura: ${fmt(h.from)} – ${fmt(h.to)}`,
    `Predă: ${h.outgoingName}${h.incomingName ? ` · Preia: ${h.incomingName}` : ""}`,
    "",
    "Observații:", h.notes || "—", "",
    `Alerte AI: ${s.detections.total} (${Object.entries(s.detections.byType).map(([k, v]) => `${k}: ${v}`).join(", ") || "—"})`,
    `Decizii: ${(["CONFIRMED", "FALSE_ALARM", "ESCALATED", "NEW"] as const).map(k => `${STATUS_LABEL[k]} ${s.detections.byStatus[k]}`).join(", ")}`,
    `Numere auto: ${s.plates.reads} citite, ${s.plates.black} pe lista neagră`,
    `Incidente: ${s.incidents.opened} în tură, ${s.incidents.open} deschise`,
    "",
    `Nepreluate (${s.pending.length}):`, ...s.pending.map(i => `  ${fmt(i.at)}  ${i.camera}  ${i.text}`),
    "", `Escaladate (${s.escalated.length}):`, ...s.escalated.map(i => `  ${fmt(i.at)}  ${i.camera}  ${i.text}  ${st(i.status)}`),
    "", "Stare sistem:", ...(s.health.problems.length ? s.health.problems.map(p => `  ${p.camera}: ${p.status}${p.message ? ` (${p.message})` : ""}`) : ["  toate camerele OK"]),
    ...(s.pcsOffline.length ? [`  PC-uri fără semnal: ${s.pcsOffline.join(", ")}`] : []),
    ...(publicBaseUrl() ? ["", `${publicBaseUrl()}/shift/${h.id}`] : []),
  ];
  const r = await sendEmail({ to, subject: `Predare tură ${fmt(h.to)} — ${h.outgoingName}`, body: lines.join("\n") });
  return r.success ? NextResponse.json({ ok: true, to }) : NextResponse.json({ error: r.error || "eroare la trimitere" }, { status: 502 });
}

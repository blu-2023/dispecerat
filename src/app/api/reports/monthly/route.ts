import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { computeKpis, monthRange, previousMonth } from "@/lib/kpi";
import { monthlyEmail } from "@/lib/kpi-email";
import { USER_ADMIN_ROLES } from "@/lib/constants";

// Monthly indicators by e-mail, for last month (or ?month=YYYY-MM).
//  - With the worker token (x-yolo-token): every organization with monthly
//    recipients. The YOLO worker calls it on the 1st, with the daily report.
//  - With an admin session: the user's own organization, now; body { to? }.
export async function POST(request: NextRequest) {
  const token = request.headers.get("x-yolo-token");
  const expected = process.env.YOLO_INGEST_TOKEN || "dev-token";
  let orgIds: string[];
  let toOverride: string | null = null;
  if (token) {
    if (token !== expected) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    orgIds = (await prisma.organization.findMany({
      where: { active: true, monthlyReportTo: { not: null } }, select: { id: true },
    })).map(o => o.id);
  } else {
    const session = await getServerSession(authOptions);
    if (!session?.user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
    if (!USER_ADMIN_ROLES.includes(session.user.role)) return NextResponse.json({ error: "Interzis" }, { status: 403 });
    orgIds = [session.user.organizationId];
    const body = await request.json().catch(() => null);
    toOverride = typeof body?.to === "string" && body.to.trim() ? body.to.trim() : null;
  }

  const { from, to, month } = monthRange(request.nextUrl.searchParams.get("month") || previousMonth());
  const results = [];
  for (const orgId of orgIds) {
    const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { name: true, monthlyReportTo: true } });
    const rcpt = (toOverride || org?.monthlyReportTo || "").split(/[,;\s]+/).filter(Boolean);
    if (!rcpt.length) { results.push({ orgId, sent: false, reason: "fără destinatari (Setări)" }); continue; }
    const k = await computeKpis(orgId, from, to);
    const m = monthlyEmail(k, org?.name ?? "", month);
    const sent = await sendEmail({ to: rcpt.join(", "), subject: m.subject, body: m.text, html: m.html, attachments: m.attachments });
    results.push({ orgId, month, sent: sent.success, alerts: k.totals.alerts, ...(sent.success ? {} : { reason: sent.error }) });
  }
  return NextResponse.json({ results });
}

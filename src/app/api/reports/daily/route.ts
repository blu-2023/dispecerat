import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { dailySummary } from "@/lib/reports";
import { USER_ADMIN_ROLES } from "@/lib/constants";

// Daily AI events report by e-mail, for the previous day (or ?date=YYYY-MM-DD).
//  - With the worker token (x-yolo-token): every organization that has
//    recipients set in Setări. The YOLO worker calls this each morning
//    (DAILY_REPORT_AT, default 07:00); a cron job with curl works as well.
//  - With an admin session: the user's own organization, now ("Trimite acum").
export async function POST(request: NextRequest) {
  const token = request.headers.get("x-yolo-token");
  const expected = process.env.YOLO_INGEST_TOKEN || "dev-token";
  let orgIds: string[];
  if (token) {
    if (token !== expected) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    orgIds = (await prisma.organization.findMany({
      where: { active: true, dailyReportTo: { not: null } }, select: { id: true },
    })).map((o) => o.id);
  } else {
    const session = await getServerSession(authOptions);
    if (!session?.user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
    if (!USER_ADMIN_ROLES.includes(session.user.role)) return NextResponse.json({ error: "Interzis" }, { status: 403 });
    orgIds = [session.user.organizationId];
  }

  const dateParam = request.nextUrl.searchParams.get("date");
  const day = dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
    ? new Date(`${dateParam}T12:00:00`)
    : new Date(Date.now() - 24 * 3600 * 1000);

  const results = [];
  for (const orgId of orgIds) {
    const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { dailyReportTo: true } });
    const to = (org?.dailyReportTo || "").split(/[,;\s]+/).filter(Boolean);
    if (!to.length) { results.push({ orgId, sent: false, reason: "fără destinatari (Setări)" }); continue; }
    const r = await dailySummary(orgId, day);
    const sent = await sendEmail({ to: to.join(", "), subject: r.subject, body: r.text, html: r.html });
    results.push({ orgId, sent: sent.success, total: r.total, ...(sent.success ? {} : { reason: sent.error }) });
  }
  return NextResponse.json({ results });
}

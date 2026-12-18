import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { eventEmail, loadDetectionForReport } from "@/lib/reports";

// Sends one event's report (marked snapshot inline + 30 s clip attached).
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  const user = session?.user;
  if (!user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const to = typeof body?.to === "string" ? body.to.trim() : "";
  const list = to.split(/[,;\s]+/).filter(Boolean);
  if (!list.length || list.some((a: string) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a))) {
    return NextResponse.json({ error: "adresă de email invalidă" }, { status: 400 });
  }
  const d = await loadDetectionForReport(id, user.organizationId);
  if (!d) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const mail = await eventEmail(d);
  const result = await sendEmail({ to: list.join(", "), subject: mail.subject, body: mail.text, html: mail.html, attachments: mail.attachments });
  await prisma.auditLog.create({
    data: {
      organizationId: user.organizationId, userId: user.id, action: "DETECTION_REPORT_EMAIL",
      entityType: "CameraDetection", entityId: id, details: JSON.stringify({ to: list, ok: result.success }),
    },
  }).catch(() => {});
  if (!result.success) return NextResponse.json({ error: result.error || "trimiterea a eșuat" }, { status: 502 });
  return NextResponse.json({ ok: true });
}

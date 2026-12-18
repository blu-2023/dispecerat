import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import { adminOrResponse } from "@/lib/admin-guard";
import { clientIp } from "@/lib/login-guard";

// The SMTP password never leaves the server: GET sends this placeholder and a
// PUT that sends it back keeps the stored password.
const MASK = "********";

export async function GET() {
  try {
    const orgId = await getOrgId();
    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      select: {
        id: true,
        name: true,
        slug: true,
        email: true,
        phone: true,
        address: true,
        plan: true,
        smtpHost: true,
        smtpPort: true,
        smtpUser: true,
        smtpPass: true,
        smtpFrom: true,
        dailyReportTo: true,
        monthlyReportTo: true,
        talkdownAudio: true,
      },
    });
    if (!org) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ ...org, smtpPass: org.smtpPass ? MASK : null });
  } catch {
    return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  }
}

export async function PUT(request: Request) {
  const { user, error } = await adminOrResponse();
  if (error) return error;
  try {
    const orgId = user.organizationId;
    const { name, email, phone, address, smtpHost, smtpPort, smtpUser, smtpPass, smtpFrom, dailyReportTo, monthlyReportTo } =
      await request.json();

    const org = await prisma.organization.update({
      where: { id: orgId },
      data: {
        name: name || undefined,
        email: email || null,
        phone: phone || null,
        address: address || null,
        smtpHost: smtpHost || null,
        smtpPort: smtpPort || null,
        smtpUser: smtpUser || null,
        ...(smtpPass !== MASK && { smtpPass: smtpPass || null }),
        smtpFrom: smtpFrom || null,
        ...(dailyReportTo !== undefined && { dailyReportTo: String(dailyReportTo).trim() || null }),
        ...(monthlyReportTo !== undefined && { monthlyReportTo: String(monthlyReportTo).trim() || null }),
      },
    });

    await prisma.auditLog.create({
      data: {
        organizationId: orgId,
        userId: user.id,
        action: "SETTINGS_UPDATED",
        entityType: "Organization",
        entityId: orgId,
        ip: clientIp(request.headers),
        details: JSON.stringify({ smtpPassChanged: smtpPass !== MASK }),
      },
    });
    return NextResponse.json({ ...org, smtpPass: org.smtpPass ? MASK : null });
  } catch {
    return NextResponse.json({ error: "Date invalide" }, { status: 400 });
  }
}

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { adminOrResponse } from "@/lib/admin-guard";
import { clientIp } from "@/lib/login-guard";

// Admin: reset a user's 2FA (lost phone) or lift a login lockout.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { user: admin, error } = await adminOrResponse();
  if (error) return error;
  const { id } = await params;
  const target = await prisma.user.findFirst({ where: { id, organizationId: admin.organizationId } });
  if (!target) return NextResponse.json({ error: "Utilizator inexistent" }, { status: 404 });

  const { action } = await request.json().catch(() => ({}));
  if (action === "reset2fa") {
    await prisma.user.update({ where: { id }, data: { totpEnabled: false, totpSecret: null } });
  } else if (action === "unlock") {
    await prisma.user.update({ where: { id }, data: { failedLogins: 0, lockedUntil: null } });
  } else {
    return NextResponse.json({ error: "Acțiune necunoscută" }, { status: 400 });
  }
  await prisma.auditLog.create({
    data: {
      organizationId: admin.organizationId,
      userId: admin.id,
      action: action === "reset2fa" ? "2FA_RESET" : "USER_UNLOCKED",
      entityType: "User",
      entityId: id,
      ip: clientIp(request.headers),
      details: JSON.stringify({ user: target.email }),
    },
  });
  return NextResponse.json({ ok: true });
}

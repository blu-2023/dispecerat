import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { newTotpSecret, otpauthUrl, verifyTotp } from "@/lib/totp";
import { clientIp } from "@/lib/login-guard";

async function me() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return null;
  return prisma.user.findUnique({
    where: { id: session.user.id },
    include: { organization: { select: { require2fa: true, name: true } } },
  });
}

const unauthorized = () => NextResponse.json({ error: "Neautorizat" }, { status: 401 });

export async function GET() {
  const user = await me();
  if (!user) return unauthorized();
  return NextResponse.json({
    enabled: user.totpEnabled,
    required: user.organization.require2fa,
    lastLoginAt: user.lastLoginAt,
  });
}

export async function POST(request: Request) {
  const user = await me();
  if (!user) return unauthorized();
  const body = await request.json().catch(() => ({}));
  const step = body?.step;

  if (step === "setup") {
    if (user.totpEnabled) {
      return NextResponse.json({ error: "2FA este deja activ" }, { status: 409 });
    }
    const secret = newTotpSecret();
    await prisma.user.update({ where: { id: user.id }, data: { totpSecret: secret } });
    const url = otpauthUrl(secret, user.email, user.organization.name || "Dispecerat");
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 220 });
    return NextResponse.json({ secret, otpauth: url, qr });
  }

  if (step === "enable") {
    if (user.totpEnabled) return NextResponse.json({ ok: true });
    if (!user.totpSecret) {
      return NextResponse.json({ error: "Generează întâi codul QR" }, { status: 400 });
    }
    if (!verifyTotp(user.totpSecret, String(body?.code ?? ""))) {
      return NextResponse.json({ error: "Cod incorect. Verifică ora telefonului și încearcă din nou." }, { status: 400 });
    }
    await prisma.user.update({ where: { id: user.id }, data: { totpEnabled: true } });
    await prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        userId: user.id,
        action: "2FA_ENABLED",
        entityType: "User",
        entityId: user.id,
        ip: clientIp(request.headers),
      },
    });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Pas necunoscut" }, { status: 400 });
}

export async function DELETE(request: Request) {
  const user = await me();
  if (!user) return unauthorized();
  if (!user.totpEnabled || !user.totpSecret) return NextResponse.json({ ok: true });
  if (user.organization.require2fa) {
    return NextResponse.json({ error: "Organizația cere 2FA pentru toți utilizatorii" }, { status: 409 });
  }
  const body = await request.json().catch(() => ({}));
  if (!verifyTotp(user.totpSecret, String(body?.code ?? ""))) {
    return NextResponse.json({ error: "Cod incorect" }, { status: 400 });
  }
  await prisma.user.update({ where: { id: user.id }, data: { totpEnabled: false, totpSecret: null } });
  await prisma.auditLog.create({
    data: {
      organizationId: user.organizationId,
      userId: user.id,
      action: "2FA_DISABLED",
      entityType: "User",
      entityId: user.id,
      ip: clientIp(request.headers),
    },
  });
  return NextResponse.json({ ok: true });
}

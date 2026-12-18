import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { adminOrResponse } from "@/lib/admin-guard";
import { clientIp } from "@/lib/login-guard";
import { RETENTION_LIMITS, clampPolicy } from "@/lib/retention";

const SELECT = {
  require2fa: true,
  sessionHours: true,
  retentionDays: true,
  plateRetentionDays: true,
  accessRetentionDays: true,
  auditRetentionDays: true,
} as const;

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const policy = await prisma.organization.findUnique({ where: { id: session.user.organizationId }, select: SELECT });
  const users = await prisma.user.groupBy({
    by: ["totpEnabled"],
    where: { organizationId: session.user.organizationId, active: true },
    _count: true,
  });
  return NextResponse.json({
    policy,
    limits: RETENTION_LIMITS,
    users2fa: users.find((u) => u.totpEnabled)?._count ?? 0,
    usersTotal: users.reduce((a, u) => a + u._count, 0),
  });
}

export async function PUT(request: Request) {
  const { user, error } = await adminOrResponse();
  if (error) return error;
  const body = await request.json().catch(() => ({}));
  const data: Record<string, number | boolean> = {};
  for (const key of Object.keys(RETENTION_LIMITS) as (keyof typeof RETENTION_LIMITS)[]) {
    if (body[key] === undefined) continue;
    const v = clampPolicy(key, body[key]);
    if (v === null) {
      const { min, max } = RETENTION_LIMITS[key];
      return NextResponse.json({ error: `${key}: între ${min} și ${max}` }, { status: 400 });
    }
    data[key] = v;
  }
  if (body.require2fa !== undefined) {
    if (body.require2fa === true) {
      const me = await prisma.user.findUnique({ where: { id: user.id }, select: { totpEnabled: true } });
      if (!me?.totpEnabled) {
        return NextResponse.json(
          { error: "Activează întâi 2FA pe contul tău, ca să nu rămâi blocat" },
          { status: 409 }
        );
      }
    }
    data.require2fa = Boolean(body.require2fa);
  }
  const before = await prisma.organization.findUnique({ where: { id: user.organizationId }, select: SELECT });
  const policy = await prisma.organization.update({ where: { id: user.organizationId }, data, select: SELECT });
  const changed = Object.fromEntries(
    Object.entries(policy).filter(([k, v]) => before && before[k as keyof typeof before] !== v)
  );
  if (Object.keys(changed).length) {
    await prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        userId: user.id,
        action: "SECURITY_POLICY",
        entityType: "Organization",
        entityId: user.organizationId,
        ip: clientIp(request.headers),
        details: JSON.stringify({ before, after: changed }),
      },
    });
  }
  return NextResponse.json({ policy });
}

// Login hardening shared by next-auth authorize(): lockout, 2FA, audit.
import { prisma } from "./prisma";

export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

export function clientIp(headers: Record<string, unknown> | Headers | undefined): string | null {
  if (!headers) return null;
  const get = (k: string) =>
    headers instanceof Headers ? headers.get(k) : (headers[k] as string | undefined) ?? null;
  const fwd = get("x-forwarded-for");
  if (fwd) return String(fwd).split(",")[0].trim();
  return (get("x-real-ip") as string | null) ?? null;
}

export async function auditLogin(
  organizationId: string,
  userId: string | null,
  action: "LOGIN" | "LOGIN_FAILED" | "LOGIN_LOCKED" | "LOGIN_2FA_FAILED",
  ip: string | null,
  details: Record<string, unknown> = {}
) {
  await prisma.auditLog
    .create({
      data: { organizationId, userId, action, entityType: "User", entityId: userId, ip, details: JSON.stringify(details) },
    })
    .catch((e) => console.error("audit login failed", e));
}

export async function registerFailure(user: { id: string; organizationId: string; failedLogins: number }, ip: string | null, reason: string) {
  const failed = user.failedLogins + 1;
  const lock = failed >= MAX_FAILED_LOGINS;
  await prisma.user.update({
    where: { id: user.id },
    data: {
      failedLogins: lock ? 0 : failed,
      ...(lock && { lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) }),
    },
  });
  await auditLogin(user.organizationId, user.id, lock ? "LOGIN_LOCKED" : reason === "otp" ? "LOGIN_2FA_FAILED" : "LOGIN_FAILED", ip, {
    attempt: failed,
    ...(lock && { lockedMinutes: LOCK_MINUTES }),
  });
}

/** Users of the organization that are locked out right now. */
export async function lockedUserIds(organizationId: string): Promise<Set<string>> {
  const rows = await prisma.user.findMany({
    where: { organizationId, lockedUntil: { gt: new Date() } },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

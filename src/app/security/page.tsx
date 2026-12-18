import { getSessionUser } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { USER_ADMIN_ROLES } from "@/lib/constants";
import { RETENTION_LIMITS } from "@/lib/retention";
import SecurityClient from "./client";

export const dynamic = "force-dynamic";

// Account 2FA for everyone; organization policy (2FA, session length,
// retention), audit chain check and GDPR notes for administrators.
export default async function SecurityPage() {
  const user = await getSessionUser();
  const me = await prisma.user.findUnique({
    where: { id: user.id },
    select: { totpEnabled: true, lastLoginAt: true },
  });
  const org = await prisma.organization.findUnique({
    where: { id: user.organizationId },
    select: {
      require2fa: true, sessionHours: true, retentionDays: true, plateRetentionDays: true,
      accessRetentionDays: true, auditRetentionDays: true,
    },
  });
  const users = await prisma.user.findMany({
    where: { organizationId: user.organizationId, active: true },
    select: { totpEnabled: true },
  });
  return (
    <SecurityClient
      isAdmin={USER_ADMIN_ROLES.includes(user.role)}
      totpEnabled={Boolean(me?.totpEnabled)}
      policy={org!}
      limits={RETENTION_LIMITS}
      users2fa={users.filter((u) => u.totpEnabled).length}
      usersTotal={users.length}
    />
  );
}

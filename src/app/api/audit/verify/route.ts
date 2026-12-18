import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { verifyChain } from "@/lib/audit-chain";

// Checks that no audit entry was changed or removed from the middle.
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const rows = await prisma.auditLog.findMany({
    where: { organizationId: session.user.organizationId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true, organizationId: true, userId: true, action: true, entityType: true, entityId: true,
      details: true, ip: true, createdAt: true, prevHash: true, hash: true,
    },
  });
  return NextResponse.json(verifyChain(rows));
}

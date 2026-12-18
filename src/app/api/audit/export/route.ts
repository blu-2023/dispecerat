import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { USER_ADMIN_ROLES } from "@/lib/constants";

function cell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// The whole audit log as CSV, with the hashes, for an external auditor.
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  if (!USER_ADMIN_ROLES.includes(session.user.role) && session.user.role !== "OBSERVATOR") {
    return NextResponse.json({ error: "Interzis" }, { status: 403 });
  }
  const rows = await prisma.auditLog.findMany({
    where: { organizationId: session.user.organizationId },
    orderBy: { createdAt: "asc" },
    include: { user: { select: { name: true, email: true } } },
  });
  const head = ["createdAt", "user", "email", "action", "entityType", "entityId", "ip", "details", "prevHash", "hash"];
  const lines = rows.map((r) =>
    [r.createdAt.toISOString(), r.user?.name ?? "sistem", r.user?.email ?? "", r.action, r.entityType, r.entityId,
      r.ip, r.details, r.prevHash, r.hash].map(cell).join(",")
  );
  const csv = "\uFEFF" + [head.join(","), ...lines].join("\n");
  const name = `audit-${new Date().toISOString().slice(0, 10)}.csv`;
  return new NextResponse(csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"` },
  });
}

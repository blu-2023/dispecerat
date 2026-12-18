import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { buildShiftSummary, parseShiftChanges, shiftStart } from "@/lib/shift";

// POST { incomingName?, notes? } — hand over the current shift: freezes the summary.
export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  const user = session?.user;
  if (!user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const org = await prisma.organization.findUnique({ where: { id: user.organizationId }, select: { shiftChanges: true } });
  const to = new Date();
  const from = shiftStart(to, parseShiftChanges(org?.shiftChanges));
  const summary = await buildShiftSummary(user.organizationId, from, to);
  const h = await prisma.shiftHandover.create({
    data: {
      organizationId: user.organizationId,
      from, to,
      outgoingId: user.id,
      outgoingName: user.name || user.email || "dispecer",
      incomingName: String(body.incomingName ?? "").trim().slice(0, 80) || null,
      notes: String(body.notes ?? "").trim().slice(0, 5000) || null,
      summary: JSON.stringify(summary),
    },
  });
  await prisma.auditLog.create({
    data: { organizationId: user.organizationId, userId: user.id, action: "SHIFT_HANDOVER", entityType: "ShiftHandover", entityId: h.id, details: JSON.stringify({ incoming: h.incomingName }) },
  }).catch((e) => console.error("audit log failed", e));
  return NextResponse.json({ id: h.id });
}

import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isDetectionStatus } from "@/lib/detection-rules";
import { applyDecision } from "@/lib/decisions";

// Dispatcher decision on a detection: CONFIRMED | FALSE_ALARM | ESCALATED,
// with an optional note. Saved on the detection (for reports), in the audit
// log, and on the timeline of an open incident of the same site.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  const user = session?.user;
  if (!user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });

  const { id } = await params;
  const body = await request.json().catch(() => null);
  const status = body?.status;
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 1000) : undefined;
  if (!isDetectionStatus(status) || status === "NEW") {
    return NextResponse.json({ error: "status invalid" }, { status: 400 });
  }

  const result = await applyDecision({
    detectionId: id, organizationId: user.organizationId, status, note, userId: user.id,
    userAgent: request.headers.get("user-agent"),
  });
  if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { updated } = result;

  return NextResponse.json({
    id: updated.id,
    status: updated.status,
    note: updated.note,
    handledAt: updated.handledAt,
    handledBy: updated.handledBy?.name ?? null,
  });
}

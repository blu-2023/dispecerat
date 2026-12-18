import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { prisma } from "@/lib/prisma";
import { authOptions } from "@/lib/auth";
import { isDetectionStatus, STATUS_LABEL } from "@/lib/detection-rules";
import { logIncidentAction, ActionKind } from "@/lib/incident-log";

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

  const detection = await prisma.cameraDetection.findUnique({
    where: { id },
    include: { camera: { select: { id: true, name: true, organizationId: true, siteId: true } } },
  });
  if (!detection || detection.camera.organizationId !== user.organizationId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const updated = await prisma.cameraDetection.update({
    where: { id },
    data: { status, note: note || null, handledById: user.id, handledAt: new Date() },
    include: { handledBy: { select: { name: true } } },
  });

  await prisma.auditLog.create({
    data: {
      organizationId: user.organizationId,
      userId: user.id,
      action: `DETECTION_${status}`,
      entityType: "CameraDetection",
      entityId: id,
      details: JSON.stringify({ camera: detection.camera.name, label: detection.label, note: note || null }),
    },
  }).catch((e) => console.error("audit log failed", e));

  const openIncident = await prisma.incident.findFirst({
    where: {
      organizationId: user.organizationId,
      siteId: detection.camera.siteId,
      status: { in: ["NEW", "IN_PROGRESS"] },
      eventTime: { gte: new Date(detection.createdAt.getTime() - 30 * 60 * 1000) },
    },
    orderBy: { eventTime: "desc" },
  });
  if (openIncident) {
    await logIncidentAction({
      incidentId: openIncident.id,
      userId: user.id,
      kind: status === "ESCALATED" ? ActionKind.ESCALATE : ActionKind.NOTE,
      reason: `Alertă ${detection.camera.name} (${detection.label}): ${STATUS_LABEL[status]}${note ? ` — ${note}` : ""}`,
      payload: { detectionId: id, cameraId: detection.camera.id, status, note: note || null },
      userAgent: request.headers.get("user-agent"),
    });
  }

  return NextResponse.json({
    id: updated.id,
    status: updated.status,
    note: updated.note,
    handledAt: updated.handledAt,
    handledBy: updated.handledBy?.name ?? null,
  });
}

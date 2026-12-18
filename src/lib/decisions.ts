// The dispatcher's decision on an AI alert (from the console or from a phone).
// Saved on the detection (reports), in the audit log and on the timeline of
// an open incident of the same site.
import { prisma } from "@/lib/prisma";
import { STATUS_LABEL, type DetectionStatus } from "@/lib/detection-rules";
import { logIncidentAction, ActionKind } from "@/lib/incident-log";

export async function applyDecision(opts: {
  detectionId: string;
  organizationId: string;
  status: Exclude<DetectionStatus, "NEW">;
  note?: string | null;
  userId: string | null;
  userAgent?: string | null;
  source?: string;
}) {
  const { detectionId: id, organizationId, status, userId } = opts;
  const note = opts.note?.trim().slice(0, 1000) || null;
  const detection = await prisma.cameraDetection.findUnique({
    where: { id },
    include: { camera: { select: { id: true, name: true, organizationId: true, siteId: true } } },
  });
  if (!detection || detection.camera.organizationId !== organizationId) return null;

  const updated = await prisma.cameraDetection.update({
    where: { id },
    // deciding also takes the alert, if nobody pressed "Preiau" before
    data: { status, note, handledById: userId, handledAt: new Date(), ...(!detection.ackAt && { ackAt: new Date(), ackById: userId }) },
    include: { handledBy: { select: { name: true } } },
  });

  await prisma.auditLog.create({
    data: {
      organizationId,
      userId,
      action: `DETECTION_${status}`,
      entityType: "CameraDetection",
      entityId: id,
      details: JSON.stringify({ camera: detection.camera.name, label: detection.label, note, source: opts.source ?? "console" }),
    },
  }).catch((e) => console.error("audit log failed", e));

  const openIncident = await prisma.incident.findFirst({
    where: {
      organizationId,
      siteId: detection.camera.siteId,
      status: { in: ["NEW", "IN_PROGRESS"] },
      eventTime: { gte: new Date(detection.createdAt.getTime() - 30 * 60 * 1000) },
    },
    orderBy: { eventTime: "desc" },
  });
  if (openIncident) {
    await logIncidentAction({
      incidentId: openIncident.id,
      userId,
      kind: status === "ESCALATED" ? ActionKind.ESCALATE : ActionKind.NOTE,
      reason: `Alertă ${detection.camera.name} (${detection.label}): ${STATUS_LABEL[status]}${note ? ` — ${note}` : ""}`,
      payload: { detectionId: id, cameraId: detection.camera.id, status, note },
      userAgent: opts.userAgent ?? null,
    });
  }
  return { previous: detection, updated };
}

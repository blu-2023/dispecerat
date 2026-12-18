import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isDetectionStatus, STATUS_LABEL } from "@/lib/detection-rules";
import { applyDecision } from "@/lib/decisions";

// YOLO worker → a decision taken from a phone (Telegram buttons).
// The first decision wins: if the dispatcher (or another phone) already
// handled the alert, answers 409 with who did what.
export async function POST(request: NextRequest) {
  if (request.headers.get("x-yolo-token") !== (process.env.YOLO_INGEST_TOKEN || "dev-token")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = await request.json().catch(() => null);
  const status = body?.status;
  if (!body?.detectionId || !isDetectionStatus(status) || status === "NEW") {
    return NextResponse.json({ error: "invalid payload" }, { status: 400 });
  }
  const d = await prisma.cameraDetection.findUnique({
    where: { id: String(body.detectionId) },
    include: { camera: { select: { organizationId: true } }, handledBy: { select: { name: true } } },
  });
  if (!d) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (d.status !== "NEW") {
    const by = d.handledBy?.name || (d.note?.match(/^\[telefon: ([^\]]+)\]/)?.[1]) || "dispecer";
    return NextResponse.json({
      error: "already decided", status: d.status,
      label: isDetectionStatus(d.status) ? STATUS_LABEL[d.status] : d.status, by,
    }, { status: 409 });
  }
  const who = String(body.by || "telefon").slice(0, 80);
  await applyDecision({
    detectionId: d.id, organizationId: d.camera.organizationId, status,
    note: `[telefon: ${who}]${body.note ? ` ${String(body.note)}` : ""}`,
    userId: null, userAgent: "telegram", source: "telegram",
  });
  return NextResponse.json({ ok: true, status, label: STATUS_LABEL[status] });
}

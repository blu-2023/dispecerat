import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { matchPlate, normalizePlate, plateAlert } from "@/lib/plates";

// YOLO worker → a plate was read (by the server AI or by an ANPR camera).
// Saves the read, matches the white / black lists and tells the worker
// whether to raise an alert.
export async function POST(request: NextRequest) {
  if (request.headers.get("x-yolo-token") !== (process.env.YOLO_INGEST_TOKEN || "dev-token")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = await request.json().catch(() => null);
  const plate = normalizePlate(body?.plate);
  if (!body?.cameraId || plate.length < 4) return NextResponse.json({ error: "invalid payload" }, { status: 400 });
  const camera = await prisma.camera.findUnique({
    where: { id: String(body.cameraId) },
    select: { id: true, organizationId: true, anprAlert: true },
  });
  if (!camera) return NextResponse.json({ error: "camera not found" }, { status: 404 });

  const m = await matchPlate(camera.organizationId, plate);
  const { alert, reason } = plateAlert(camera.anprAlert, m);
  const read = await prisma.plateRead.create({
    data: {
      cameraId: camera.id,
      plate,
      confidence: Math.max(0, Math.min(1, Number(body.confidence) || 0)),
      source: body.source === "camera" ? "camera" : "ai",
      list: m?.list ?? null,
      fuzzy: !!m?.fuzzy,
      matched: m && m.plate !== plate ? m.plate : null,
      snapshotPath: typeof body.snapshotPath === "string" ? body.snapshotPath : null,
    },
  });
  return NextResponse.json({
    id: read.id, plate, list: m?.list ?? null, fuzzy: !!m?.fuzzy, matched: m?.plate ?? null,
    label: m?.label ?? null, alert, reason,
  });
}

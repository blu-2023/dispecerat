import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

type Entry = { cameraId: string; status: string; reason: string; message?: string; since: number; lastPacketAt?: number | null; changed?: boolean };

const STATUSES = new Set(["online", "offline", "tamper"]);
const toDate = (s?: number | null) => (typeof s === "number" && s > 0 ? new Date(s * 1000) : null);

// YOLO worker → camera health (every 30 s and on every change).
export async function POST(request: NextRequest) {
  if (request.headers.get("x-yolo-token") !== (process.env.YOLO_INGEST_TOKEN || "dev-token")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = await request.json().catch(() => null);
  const cameras: Entry[] = Array.isArray(body?.cameras) ? body.cameras : [];
  const changes: Entry[] = Array.isArray(body?.changes) ? body.changes : [];
  const known = new Set((await prisma.camera.findMany({ select: { id: true } })).map((c) => c.id));
  const valid = (e: Entry) => e && known.has(e.cameraId) && STATUSES.has(e.status);

  const ops = cameras.filter(valid).map((e) => {
    const data = {
      status: e.status,
      reason: String(e.reason || e.status),
      message: e.message ? String(e.message).slice(0, 200) : null,
      since: toDate(e.since) ?? new Date(),
      lastPacketAt: toDate(e.lastPacketAt),
    };
    return prisma.cameraHealth.upsert({ where: { cameraId: e.cameraId }, create: { cameraId: e.cameraId, ...data }, update: data });
  });
  const events = changes.filter(valid).map((e) =>
    prisma.cameraHealthEvent.create({
      data: { cameraId: e.cameraId, status: e.status, reason: String(e.reason || e.status), message: e.message ? String(e.message).slice(0, 200) : null },
    }),
  );
  const workerName = typeof body?.worker?.name === "string" && body.worker.name ? body.worker.name.slice(0, 80) : "yolo-worker";
  const worker = prisma.systemNode.upsert({
    where: { kind_name: { kind: "worker", name: workerName } },
    create: { kind: "worker", name: workerName, lastSeen: new Date(), info: JSON.stringify(body?.worker ?? {}) },
    update: { lastSeen: new Date(), info: JSON.stringify(body?.worker ?? {}) },
  });
  await prisma.$transaction([...ops, ...events, worker]);
  return NextResponse.json({ ok: true, cameras: ops.length, events: events.length });
}

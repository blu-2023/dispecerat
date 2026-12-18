import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { activeWorker } from "@/lib/worker-lease";

// Desktop app on each dispatcher PC → heartbeat every 30 s.
export async function POST(request: NextRequest) {
  const token = request.headers.get("x-yolo-token") || request.headers.get("x-stream-token");
  if (token !== (process.env.YOLO_INGEST_TOKEN || "dev-token")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 80) : "";
  if (!name) return NextResponse.json({ error: "name lipsă" }, { status: 400 });
  const ip = (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() || request.headers.get("x-real-ip") || null;
  const data = {
    version: typeof body.version === "string" ? body.version.slice(0, 40) : null,
    ip: (typeof body.ip === "string" && body.ip) || ip,
    info: JSON.stringify(body.info ?? {}).slice(0, 4000),
    lastSeen: new Date(),
  };
  await prisma.systemNode.upsert({
    where: { kind_name: { kind: "pc", name } },
    create: { kind: "pc", name, ...data },
    update: data,
  });
  // For local recording when the server is down: the cameras of the walls
  // open on this PC (the PC caches them), and whether detection runs now.
  const wallIds: string[] = Array.isArray(body.info?.walls) ? body.info.walls.filter((w: unknown) => typeof w === "string").slice(0, 20) : [];
  const record = wallIds.length
    ? (await prisma.wallPageSite.findMany({
        where: { wallPageId: { in: wallIds } },
        select: { site: { select: { code: true, cameras: { where: { enabled: true }, select: { id: true, name: true, rtspUrl: true }, orderBy: { position: "asc" } } } } },
      })).flatMap(ws => ws.site.cameras.map(c => ({ ...c, name: `${ws.site.code} ${c.name}` })))
    : [];
  const unique = [...new Map(record.map(c => [c.id, c])).values()];
  return NextResponse.json({ ok: true, detection: !!(await activeWorker()), record: unique });
}

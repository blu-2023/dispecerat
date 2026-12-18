import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { prisma } from "@/lib/prisma";
import { authOptions } from "@/lib/auth";
import { activeWorker } from "@/lib/worker-lease";

// The YOLO worker runs the actions (it talks to the cameras); it listens on
// localhost only, so the browser goes through this route.
const WORKER = process.env.YOLO_ACTIONS_URL || "http://127.0.0.1:4003";
const ACTIONS = new Set(["talkdown", "ptz", "ptz_stop"]);
const LABEL: Record<string, string> = { talkdown: "TALKDOWN", ptz: "PTZ_TRACK", ptz_stop: "PTZ_STOP" };

// POST { action: "talkdown" | "ptz" | "ptz_stop" } — the dispatcher's buttons.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  const user = session?.user;
  if (!user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const { id } = await params;
  const camera = await prisma.camera.findUnique({ where: { id }, select: { id: true, name: true, organizationId: true } });
  if (!camera || camera.organizationId !== user.organizationId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const body = await request.json().catch(() => null);
  const action = String(body?.action || "");
  if (!ACTIONS.has(action)) return NextResponse.json({ error: "acțiune invalidă" }, { status: 400 });

  let res: Response;
  try {
    const target = (await activeWorker())?.actionsUrl || WORKER;
    res = await fetch(`${target}/action`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-yolo-token": process.env.YOLO_INGEST_TOKEN || "dev-token" },
      body: JSON.stringify({ cameraId: id, action }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return NextResponse.json({ ok: false, message: "serverul AI nu răspunde" }, { status: 502 });
  }
  const out = await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }));
  if (out.ok) {
    await prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        userId: user.id,
        action: LABEL[action],
        entityType: "Camera",
        entityId: id,
        details: JSON.stringify({ camera: camera.name }),
      },
    }).catch((e) => console.error("audit log failed", e));
  }
  return NextResponse.json(out, { status: res.ok ? 200 : res.status === 409 ? 409 : 502 });
}

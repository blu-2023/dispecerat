import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { createDispatch } from "@/lib/crews";
import { detectionText } from "@/lib/detection-rules";

// POST { crewId, siteId? , detectionId?, reason? } — send a crew.
export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  const user = session?.user;
  if (!user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const body = await request.json().catch(() => null);
  let siteId = body?.siteId ? String(body.siteId) : null;
  const detectionId = body?.detectionId ? String(body.detectionId) : null;
  let reason = body?.reason ? String(body.reason) : null;
  if (detectionId) {
    const d = await prisma.cameraDetection.findFirst({
      where: { id: detectionId, camera: { organizationId: user.organizationId } },
      select: { label: true, detail: true, camera: { select: { siteId: true, name: true } } },
    });
    if (!d) return NextResponse.json({ error: "alertă necunoscută" }, { status: 404 });
    siteId = d.camera.siteId;
    reason = reason || `Alertă ${d.camera.name}: ${detectionText(d.label, d.detail)}`;
  }
  if (!siteId) return NextResponse.json({ error: "obiectivul lipsește" }, { status: 400 });
  try {
    const d = await createDispatch({
      organizationId: user.organizationId, crewId: String(body?.crewId ?? ""), siteId, detectionId, reason,
      userId: user.id, userName: user.name ?? null,
    });
    return NextResponse.json(d);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "eroare" }, { status: 400 });
  }
}

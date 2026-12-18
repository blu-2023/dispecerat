import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { adminOrResponse } from "@/lib/admin-guard";
import { normalizeZone } from "@/lib/alarm-bridge";

type Ctx = { params: Promise<{ id: string }> };

// POST { source: "seka" | "access", zone, name, cameraId? } — add / update a link.
export async function POST(request: NextRequest, { params }: Ctx) {
  const { user, error } = await adminOrResponse();
  if (!user) return error;
  const { id } = await params;
  const site = await prisma.site.findFirst({ where: { id, organizationId: user.organizationId }, select: { id: true } });
  if (!site) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await request.json().catch(() => null);
  const source = body?.source === "access" ? "access" : body?.source === "seka" ? "seka" : null;
  const zone = normalizeZone(body?.zone);
  const name = String(body?.name ?? "").trim().slice(0, 80);
  if (!source) return NextResponse.json({ error: "sursă invalidă" }, { status: 400 });
  if (!zone) return NextResponse.json({ error: "zona / ușa lipsește" }, { status: 400 });
  if (!name) return NextResponse.json({ error: "numele lipsește" }, { status: 400 });
  let cameraId: string | null = null;
  if (body?.cameraId) {
    const cam = await prisma.camera.findFirst({ where: { id: String(body.cameraId), organizationId: user.organizationId, siteId: site.id }, select: { id: true } });
    if (!cam) return NextResponse.json({ error: "camera nu e a acestui obiectiv" }, { status: 400 });
    cameraId = cam.id;
  }
  const link = await prisma.alarmLink.upsert({
    where: { siteId_source_zone: { siteId: site.id, source, zone } },
    create: { organizationId: user.organizationId, siteId: site.id, source, zone, name, cameraId },
    update: { name, cameraId },
  });
  return NextResponse.json(link);
}

// DELETE ?linkId=…
export async function DELETE(request: NextRequest, { params }: Ctx) {
  const { user, error } = await adminOrResponse();
  if (!user) return error;
  const { id } = await params;
  const linkId = request.nextUrl.searchParams.get("linkId") ?? "";
  const out = await prisma.alarmLink.deleteMany({ where: { id: linkId, siteId: id, organizationId: user.organizationId } });
  return NextResponse.json({ ok: out.count > 0 });
}

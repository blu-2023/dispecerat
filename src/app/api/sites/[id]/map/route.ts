import { NextRequest, NextResponse } from "next/server";
import { mkdir, unlink, writeFile } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import { MAPS_DIR, safeFile } from "@/lib/media";

const MAX_BYTES = 15 * 1024 * 1024;
const TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg" };

async function ownSite(id: string) {
  const orgId = await getOrgId();
  const site = await prisma.site.findUnique({ where: { id }, select: { id: true, organizationId: true, mapImage: true } });
  return site && site.organizationId === orgId ? site : null;
}

// POST multipart (field "file"): upload / replace the site plan image.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const site = await ownSite(id).catch(() => null);
  if (!site) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "lipsește fișierul" }, { status: 400 });
  const ext = TYPES[file.type];
  if (!ext) return NextResponse.json({ error: "doar PNG, JPG, WEBP sau SVG" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "maxim 15 MB" }, { status: 400 });

  await mkdir(MAPS_DIR, { recursive: true });
  const name = `${site.id}-${Date.now()}.${ext}`;
  await writeFile(path.join(MAPS_DIR, name), Buffer.from(await file.arrayBuffer()));
  if (site.mapImage) {
    const old = safeFile(MAPS_DIR, site.mapImage, /\.(png|jpe?g|webp|svg)$/i);
    if (old) await unlink(old).catch(() => {});
  }
  await prisma.site.update({ where: { id: site.id }, data: { mapImage: name } });
  return NextResponse.json({ mapImage: name });
}

// PATCH { positions: [{ cameraId, x, y }] } — x/y null removes a camera from the map.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const site = await ownSite(id).catch(() => null);
  if (!site) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await request.json().catch(() => null);
  const positions = Array.isArray(body?.positions) ? body.positions : null;
  if (!positions) return NextResponse.json({ error: "positions lipsă" }, { status: 400 });
  const cams = new Set((await prisma.camera.findMany({ where: { siteId: site.id }, select: { id: true } })).map(c => c.id));
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);
  const updates = positions
    .filter((p: { cameraId?: unknown }) => typeof p?.cameraId === "string" && cams.has(p.cameraId))
    .map((p: { cameraId: string; x?: unknown; y?: unknown }) => {
      const x = num(p.x), y = num(p.y);
      return prisma.camera.update({
        where: { id: p.cameraId },
        data: x === null || y === null ? { mapX: null, mapY: null } : { mapX: x, mapY: y },
      });
    });
  await prisma.$transaction(updates);
  return NextResponse.json({ ok: true, updated: updates.length });
}

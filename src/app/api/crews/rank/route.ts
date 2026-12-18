import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { rankCrews } from "@/lib/crews";

// GET ?siteId=… or ?detectionId=… — crews for that site, nearest available first.
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  const orgId = session?.user?.organizationId;
  if (!orgId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const sp = request.nextUrl.searchParams;
  let siteId = sp.get("siteId");
  const detectionId = sp.get("detectionId");
  if (!siteId && detectionId) {
    const d = await prisma.cameraDetection.findFirst({ where: { id: detectionId, camera: { organizationId: orgId } }, select: { camera: { select: { siteId: true } } } });
    siteId = d?.camera.siteId ?? null;
  }
  const site = siteId ? await prisma.site.findFirst({ where: { id: siteId, organizationId: orgId }, select: { id: true, code: true, name: true, lat: true, lng: true } }) : null;
  if (!site) return NextResponse.json({ error: "obiectiv necunoscut" }, { status: 404 });
  const [crews, open] = await Promise.all([
    prisma.crew.findMany({ where: { organizationId: orgId, active: true } }),
    detectionId ? prisma.dispatch.findMany({ where: { detectionId, organizationId: orgId }, include: { crew: { select: { name: true } } }, orderBy: { createdAt: "asc" } }) : [],
  ]);
  return NextResponse.json({
    site,
    crews: rankCrews(crews, site).map(c => ({
      id: c.id, name: c.name, phone: c.phone, status: c.status, distanceKm: c.distanceKm, etaMin: c.etaMin, stale: c.stale,
    })),
    dispatches: open.map(d => ({
      id: d.id, crew: d.crew.name, createdAt: d.createdAt, acceptedAt: d.acceptedAt, arrivedAt: d.arrivedAt, closedAt: d.closedAt, etaMin: d.etaMin, cancelled: d.cancelled,
    })),
  });
}

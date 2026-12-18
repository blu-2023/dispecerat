import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { adminOrResponse } from "@/lib/admin-guard";
import { newCrewToken, POSITION_STALE_MS } from "@/lib/crews";

// GET — crews with position and open dispatch, sites with GPS (live map, polled).
export async function GET() {
  const session = await getServerSession(authOptions);
  const orgId = session?.user?.organizationId;
  if (!orgId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const [crews, sites, dispatches] = await Promise.all([
    prisma.crew.findMany({ where: { organizationId: orgId, active: true }, orderBy: { name: "asc" } }),
    prisma.site.findMany({ where: { organizationId: orgId, active: true, lat: { not: null } }, select: { id: true, code: true, name: true, address: true, lat: true, lng: true } }),
    prisma.dispatch.findMany({
      where: { organizationId: orgId, OR: [{ closedAt: null }, { closedAt: { gte: new Date(Date.now() - 12 * 3600 * 1000) } }] },
      include: { crew: { select: { name: true } }, site: { select: { code: true, name: true } } },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
  ]);
  const now = Date.now();
  return NextResponse.json({
    now: new Date(),
    crews: crews.map(c => ({
      id: c.id, name: c.name, phone: c.phone, status: c.status, lat: c.lat, lng: c.lng, speedKmh: c.speedKmh,
      positionAt: c.positionAt, stale: !c.positionAt || now - c.positionAt.getTime() > POSITION_STALE_MS,
    })),
    sites,
    dispatches: dispatches.map(d => ({
      id: d.id, crewId: d.crewId, crew: d.crew.name, siteId: d.siteId, site: `${d.site.code} · ${d.site.name}`,
      detectionId: d.detectionId, reason: d.reason, distanceKm: d.distanceKm, etaMin: d.etaMin,
      createdAt: d.createdAt, acceptedAt: d.acceptedAt, arrivedAt: d.arrivedAt, closedAt: d.closedAt,
      outcome: d.outcome, cancelled: d.cancelled,
    })),
  });
}

// POST { name, phone?, telegramChat? } — admin.
export async function POST(request: NextRequest) {
  const { user, error } = await adminOrResponse();
  if (!user) return error;
  const body = await request.json().catch(() => null);
  const name = String(body?.name ?? "").trim().slice(0, 80);
  if (!name) return NextResponse.json({ error: "numele lipsește" }, { status: 400 });
  const crew = await prisma.crew.create({
    data: {
      organizationId: user.organizationId, name, token: newCrewToken(),
      phone: String(body?.phone ?? "").trim().slice(0, 40) || null,
      telegramChat: String(body?.telegramChat ?? "").trim().slice(0, 40) || null,
    },
  });
  return NextResponse.json(crew);
}

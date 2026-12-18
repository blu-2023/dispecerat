import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { advanceDispatch, CREW_STATUS, DISPATCH_ACTIONS, mapsLink, type DispatchAction } from "@/lib/crews";

type Ctx = { params: Promise<{ token: string }> };

async function crewView(token: string) {
  const crew = await prisma.crew.findFirst({ where: { token, active: true } });
  if (!crew) return null;
  const d = await prisma.dispatch.findFirst({
    where: { crewId: crew.id, closedAt: null },
    include: { site: { select: { code: true, name: true, address: true, lat: true, lng: true, client: { select: { name: true } } } } },
  });
  return {
    organizationId: crew.organizationId,
    crew: { name: crew.name, status: crew.status, statusLabel: CREW_STATUS[crew.status] ?? crew.status, positionAt: crew.positionAt },
    dispatch: d && {
      id: d.id, reason: d.reason, createdAt: d.createdAt, acceptedAt: d.acceptedAt, arrivedAt: d.arrivedAt, etaMin: d.etaMin,
      site: { code: d.site.code, name: d.site.name, client: d.site.client.name, address: d.site.address,
        maps: d.site.lat != null && d.site.lng != null ? mapsLink(d.site.lat, d.site.lng) : null },
    },
  };
}

// The crew's phone page: its current dispatch (no login, the token is the key).
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { token } = await params;
  const v = await crewView(token);
  if (!v) return NextResponse.json({ error: "necunoscut" }, { status: 404 });
  return NextResponse.json({ crew: v.crew, dispatch: v.dispatch });
}

// POST { action: accept | arrive | close, outcome? }
export async function POST(request: NextRequest, { params }: Ctx) {
  const { token } = await params;
  const v = await crewView(token);
  if (!v) return NextResponse.json({ error: "necunoscut" }, { status: 404 });
  if (!v.dispatch) return NextResponse.json({ error: "nicio intervenție deschisă" }, { status: 409 });
  const body = await request.json().catch(() => null);
  const action = body?.action;
  if (action === "cancel" || !(DISPATCH_ACTIONS as readonly string[]).includes(action)) {
    return NextResponse.json({ error: "acțiune invalidă" }, { status: 400 });
  }
  await advanceDispatch({
    dispatchId: v.dispatch.id, organizationId: v.organizationId, action: action as DispatchAction,
    outcome: typeof body?.outcome === "string" ? body.outcome : null, by: v.crew.name,
  });
  return NextResponse.json({ ok: true });
}

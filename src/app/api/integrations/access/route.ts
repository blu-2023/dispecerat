import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ACCESS_EVENTS, handleAccessEvent } from "@/lib/alarm-bridge";

// Access control events, pushed by the controller (HTTP webhook) or a small
// bridge. Header x-access-token (ACCESS_INGEST_TOKEN, else YOLO_INGEST_TOKEN).
// Body (JSON): { site: "<site code>", door: "1" | "Ușa tehnică", event, person?, raw? }
//   event: forced | held_open | tamper | duress (alarm) | denied (alarm after 3 in 2 min) | granted | other
export async function POST(request: NextRequest) {
  const expected = process.env.ACCESS_INGEST_TOKEN || process.env.YOLO_INGEST_TOKEN || "dev-token";
  const token = request.headers.get("x-access-token") || request.nextUrl.searchParams.get("token");
  if (token !== expected) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  const code = String(body?.site ?? "").trim();
  if (!code || !body?.door) return NextResponse.json({ error: "site și door sunt obligatorii" }, { status: 400 });
  const site = await prisma.site.findFirst({ where: { code, active: true }, select: { id: true, organizationId: true } });
  if (!site) return NextResponse.json({ error: "obiectiv necunoscut" }, { status: 404 });
  const event = String(body.event ?? "other");
  const out = await handleAccessEvent({
    organizationId: site.organizationId, siteId: site.id, door: String(body.door), event,
    person: body.person ? String(body.person) : null,
    raw: body.raw ? (typeof body.raw === "string" ? body.raw : JSON.stringify(body.raw)) : null,
  });
  return NextResponse.json({
    ok: true, id: out.saved.id, known: event in ACCESS_EVENTS, alarm: out.saved.alarm,
    cameraId: out.alert?.cameraId ?? null, via: out.alert?.via ?? null,
  });
}

import { NextRequest, NextResponse } from "next/server";
import { savePosition } from "@/lib/crews";

// Crew GPS position, no login: the crew token identifies the crew.
//  - OsmAnd protocol (Traccar Client app): GET or POST ?id=<token>&lat=…&lon=…&speed=<knots>
//  - crew page: POST JSON { token, lat, lng, speedKmh? }
async function handle(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  let token = sp.get("id") || sp.get("deviceid");
  let lat = Number(sp.get("lat"));
  let lng = Number(sp.get("lon") ?? sp.get("lng"));
  let speedKmh: number | null = sp.get("speed") != null ? Number(sp.get("speed")) * 1.852 : null;
  if (!token && request.method === "POST" && request.headers.get("content-type")?.includes("json")) {
    const b = await request.json().catch(() => null);
    token = b?.token ?? null;
    lat = Number(b?.lat); lng = Number(b?.lng);
    speedKmh = b?.speedKmh != null ? Number(b.speedKmh) : null;
  }
  if (!token) return NextResponse.json({ error: "token lipsă" }, { status: 400 });
  const ok = await savePosition(token, lat, lng, speedKmh);
  return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "necunoscut sau poziție invalidă" }, { status: 404 });
}

export const GET = handle;
export const POST = handle;

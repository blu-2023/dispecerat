import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import { parsePlateLine, PLATE_LISTS, type PlateList } from "@/lib/plates";

const MAX_BULK = 2000;

// POST { list: "WHITE" | "BLACK", text: "B123ABC Ion Popescu\nCJ01XYZ" , validUntil?: "2027-01-31" }
// or   { list, plate, label?, validUntil? }. One plate per line; the rest of
// the line is the label. An existing plate is moved / updated.
export async function POST(request: NextRequest) {
  let orgId: string;
  try { orgId = await getOrgId(); } catch { return NextResponse.json({ error: "Neautorizat" }, { status: 401 }); }
  const body = await request.json().catch(() => null);
  const list = body?.list as PlateList;
  if (!(PLATE_LISTS as readonly string[]).includes(list)) return NextResponse.json({ error: "listă invalidă" }, { status: 400 });
  let validUntil: Date | null = null;
  if (body?.validUntil) {
    validUntil = new Date(String(body.validUntil) + (String(body.validUntil).length === 10 ? "T23:59:59" : ""));
    if (Number.isNaN(validUntil.getTime())) return NextResponse.json({ error: "dată invalidă" }, { status: 400 });
  }
  const lines: string[] = typeof body?.text === "string"
    ? body.text.split(/\r?\n/)
    : [`${body?.plate ?? ""}\t${body?.label ?? ""}`];
  const items = new Map<string, string | null>();
  for (const line of lines) {
    const { plate, label } = parsePlateLine(line);
    if (plate.length >= 4) items.set(plate, label);
  }
  if (!items.size) return NextResponse.json({ error: "niciun număr valid (minim 4 caractere)" }, { status: 400 });
  if (items.size > MAX_BULK) return NextResponse.json({ error: `maxim ${MAX_BULK} numere odată` }, { status: 400 });
  await prisma.$transaction([...items].map(([plate, label]) =>
    prisma.plateEntry.upsert({
      where: { organizationId_plate: { organizationId: orgId, plate } },
      create: { organizationId: orgId, plate, list, label, validUntil },
      update: { list, label, validUntil },
    })));
  return NextResponse.json({ ok: true, saved: items.size });
}

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { adminOrResponse } from "@/lib/admin-guard";
import { defaultProceduresFor } from "@/lib/procedures";
import { normalizeSector } from "@/lib/sectors";
import { validateProcedure } from "@/lib/procedures-db";

// POST { name, triggers: ["person", …] | "*", steps: [{ text, contactRole? }], siteId?, ackTargetS?, closeTargetS? }
// or   { defaults: true, sector?: "GAZ" | "FOTOVOLTAIC" } to add the standard
//      procedures of a sector (both sectors when none is given).
export async function POST(request: NextRequest) {
  const { user, error } = await adminOrResponse();
  if (!user) return error;
  const body = await request.json().catch(() => null);
  if (body?.defaults) {
    const list = defaultProceduresFor(normalizeSector(body.sector));
    await prisma.procedure.createMany({
      data: list.map(p => ({
        organizationId: user.organizationId, name: p.name, sector: p.sector, triggers: p.triggers,
        steps: JSON.stringify(p.steps), ackTargetS: p.ackTargetS, closeTargetS: p.closeTargetS,
      })),
    });
    return NextResponse.json({ ok: true, created: list.length });
  }
  try {
    const data = await validateProcedure(body, user.organizationId);
    const p = await prisma.procedure.create({ data: { ...data, organizationId: user.organizationId } });
    return NextResponse.json(p);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "date invalide" }, { status: 400 });
  }
}

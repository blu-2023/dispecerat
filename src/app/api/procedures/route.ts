import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { adminOrResponse } from "@/lib/admin-guard";
import { DEFAULT_PROCEDURES } from "@/lib/procedures";
import { validateProcedure } from "@/lib/procedures-db";

// POST { name, triggers: ["person", …] | "*", steps: [{ text, contactRole? }], siteId?, ackTargetS?, closeTargetS? }
// or   { defaults: true } to add the standard procedures for gas sites.
export async function POST(request: NextRequest) {
  const { user, error } = await adminOrResponse();
  if (!user) return error;
  const body = await request.json().catch(() => null);
  if (body?.defaults) {
    await prisma.procedure.createMany({
      data: DEFAULT_PROCEDURES.map(p => ({
        organizationId: user.organizationId, name: p.name, triggers: p.triggers,
        steps: JSON.stringify(p.steps), ackTargetS: p.ackTargetS, closeTargetS: p.closeTargetS,
      })),
    });
    return NextResponse.json({ ok: true, created: DEFAULT_PROCEDURES.length });
  }
  try {
    const data = await validateProcedure(body, user.organizationId);
    const p = await prisma.procedure.create({ data: { ...data, organizationId: user.organizationId } });
    return NextResponse.json(p);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "date invalide" }, { status: 400 });
  }
}

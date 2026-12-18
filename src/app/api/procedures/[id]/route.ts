import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { adminOrResponse } from "@/lib/admin-guard";
import { validateProcedure } from "@/lib/procedures-db";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const { user, error } = await adminOrResponse();
  if (!user) return error;
  const { id } = await params;
  const existing = await prisma.procedure.findFirst({ where: { id, organizationId: user.organizationId } });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const data = await validateProcedure(await request.json().catch(() => null), user.organizationId);
    return NextResponse.json(await prisma.procedure.update({ where: { id }, data }));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "date invalide" }, { status: 400 });
  }
}

export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const { user, error } = await adminOrResponse();
  if (!user) return error;
  const { id } = await params;
  const out = await prisma.procedure.deleteMany({ where: { id, organizationId: user.organizationId } });
  return NextResponse.json({ ok: out.count > 0 });
}

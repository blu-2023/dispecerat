import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  let orgId: string;
  try { orgId = await getOrgId(); } catch { return NextResponse.json({ error: "Neautorizat" }, { status: 401 }); }
  const { id } = await params;
  const r = await prisma.plateEntry.deleteMany({ where: { id, organizationId: orgId } });
  return r.count ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Not found" }, { status: 404 });
}

import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { USER_ADMIN_ROLES } from "@/lib/constants";
import { adminOrResponse } from "@/lib/admin-guard";
import { newCrewToken } from "@/lib/crews";

type Ctx = { params: Promise<{ id: string }> };

// PATCH { status } (any dispatcher: on / off shift) or
//       { name, phone, telegramChat, active, newToken } (admin).
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const session = await getServerSession(authOptions);
  const user = session?.user;
  if (!user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const { id } = await params;
  const crew = await prisma.crew.findFirst({ where: { id, organizationId: user.organizationId } });
  if (!crew) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await request.json().catch(() => ({}));
  const data: Record<string, unknown> = {};
  if (body.status !== undefined) {
    if (body.status !== "AVAILABLE" && body.status !== "OFF") return NextResponse.json({ error: "stare invalidă" }, { status: 400 });
    const open = await prisma.dispatch.findFirst({ where: { crewId: id, closedAt: null } });
    if (open) return NextResponse.json({ error: "echipajul are o intervenție deschisă" }, { status: 409 });
    data.status = body.status;
  }
  const adminFields = ["name", "phone", "telegramChat", "active", "newToken"].filter(k => body[k] !== undefined);
  if (adminFields.length) {
    if (!USER_ADMIN_ROLES.includes(user.role)) return NextResponse.json({ error: "Doar administratorii pot modifica" }, { status: 403 });
    if (body.name !== undefined) {
      const name = String(body.name).trim().slice(0, 80);
      if (!name) return NextResponse.json({ error: "numele lipsește" }, { status: 400 });
      data.name = name;
    }
    if (body.phone !== undefined) data.phone = String(body.phone).trim().slice(0, 40) || null;
    if (body.telegramChat !== undefined) data.telegramChat = String(body.telegramChat).trim().slice(0, 40) || null;
    if (body.active !== undefined) data.active = !!body.active;
    if (body.newToken) data.token = newCrewToken();
  }
  return NextResponse.json(await prisma.crew.update({ where: { id }, data }));
}

export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const { user, error } = await adminOrResponse();
  if (!user) return error;
  const { id } = await params;
  const out = await prisma.crew.deleteMany({ where: { id, organizationId: user.organizationId } });
  return NextResponse.json({ ok: out.count > 0 });
}

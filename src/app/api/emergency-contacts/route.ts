import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { adminOrResponse } from "@/lib/admin-guard";
import { validateContact } from "@/lib/procedures-db";

// POST { role, name, phone, siteId?, notes?, position? }
export async function POST(request: NextRequest) {
  const { user, error } = await adminOrResponse();
  if (!user) return error;
  try {
    const data = await validateContact(await request.json().catch(() => null), user.organizationId);
    return NextResponse.json(await prisma.emergencyContact.create({ data: { ...data, organizationId: user.organizationId } }));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "date invalide" }, { status: 400 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import { parseShiftChanges } from "@/lib/shift";

// PUT { shiftChanges: "07:00, 19:00" }
export async function PUT(request: NextRequest) {
  let orgId: string;
  try { orgId = await getOrgId(); } catch { return NextResponse.json({ error: "Neautorizat" }, { status: 401 }); }
  const body = await request.json().catch(() => ({}));
  const mins = parseShiftChanges(String(body.shiftChanges ?? "").trim() || "x");
  if (!mins.length) return NextResponse.json({ error: "format: 07:00, 19:00" }, { status: 400 });
  const value = mins.map(m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`).join(",");
  await prisma.organization.update({ where: { id: orgId }, data: { shiftChanges: value } });
  return NextResponse.json({ shiftChanges: value });
}

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { parseSteps } from "@/lib/procedures";
import { loadContacts, loadProcedureFor } from "@/lib/procedures-db";

// GET ?cameraId=…&type=offline → the procedure and contacts for an event that
// has no saved alert (camera offline / covered). Read only.
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  const orgId = session?.user?.organizationId;
  if (!orgId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const cameraId = request.nextUrl.searchParams.get("cameraId") ?? "";
  const type = request.nextUrl.searchParams.get("type") ?? "";
  const cam = await prisma.camera.findFirst({ where: { id: cameraId, organizationId: orgId }, select: { siteId: true } });
  if (!cam) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const [p, contacts] = await Promise.all([loadProcedureFor(orgId, type, cam.siteId), loadContacts(orgId, cam.siteId)]);
  return NextResponse.json({
    procedure: p ? { id: p.id, name: p.name, steps: parseSteps(p.steps) } : null,
    contacts: contacts.map(c => ({ id: c.id, role: c.role, name: c.name, phone: c.phone, notes: c.notes })),
  });
}

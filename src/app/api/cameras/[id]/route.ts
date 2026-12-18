import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import { normalizeAdvancedRules, normalizeSchedule, normalizeZones } from "@/lib/detection-rules";
import { isVendor, normalizeAlertActions } from "@/lib/alert-actions";
import { ANPR_ALERTS, ANPR_MODES } from "@/lib/plates";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const orgId = await getOrgId();
    const { id } = await params;
    const camera = await prisma.camera.findUnique({
      where: { id },
      include: { site: { include: { client: true } } },
    });
    if (!camera || camera.organizationId !== orgId) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return NextResponse.json(camera);
  } catch {
    return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const orgId = await getOrgId();
    const { id } = await params;
    const existing = await prisma.camera.findUnique({ where: { id } });
    if (!existing || existing.organizationId !== orgId) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const body = await request.json();
    const { siteId, nvrId, channel, name, rtspUrl, enabled, yoloEnabled, alarmType, position, monitor, notes } = body;
    let zones: string | null | undefined;
    let schedule: string | null | undefined;
    let actions: string | null | undefined;
    let advanced: string | null | undefined;
    let device: { vendor?: string | null; httpPort?: number | null; ptzChannel?: number | null } = {};
    try {
      if (body.alertActions !== undefined) {
        const ids = new Set((await prisma.camera.findMany({ where: { organizationId: orgId }, select: { id: true } })).map(c => c.id));
        const a = normalizeAlertActions(body.alertActions, ids, id);
        actions = a ? JSON.stringify(a) : null;
      }
      if (body.vendor !== undefined) {
        if (body.vendor && !isVendor(body.vendor)) throw new Error("producător necunoscut");
        device = { ...device, vendor: body.vendor || null };
      }
      if (body.anprMode !== undefined && !(ANPR_MODES as readonly string[]).includes(body.anprMode)) {
        throw new Error("mod ANPR invalid");
      }
      if (body.anprAlert !== undefined && !(ANPR_ALERTS as readonly string[]).includes(body.anprAlert)) {
        throw new Error("regulă ANPR invalidă");
      }
      for (const [key, max] of [["httpPort", 65535], ["ptzChannel", 64]] as const) {
        if (body[key] === undefined) continue;
        const v = body[key] === null || body[key] === "" ? null : Number(body[key]);
        if (v !== null && (!Number.isInteger(v) || v < 1 || v > max)) throw new Error(`${key}: între 1 și ${max}`);
        device = { ...device, [key]: v };
      }
      if (body.detectionZones !== undefined) {
        const z = normalizeZones(body.detectionZones);
        zones = z ? JSON.stringify(z) : null;
      }
      if (body.advancedRules !== undefined) {
        const a = normalizeAdvancedRules(body.advancedRules);
        advanced = a ? JSON.stringify(a) : null;
      }
      if (body.armSchedule !== undefined) {
        const r = normalizeSchedule(body.armSchedule);
        schedule = r ? JSON.stringify(r) : null;
      }
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : "date invalide" }, { status: 400 });
    }
    const camera = await prisma.camera.update({
      where: { id },
      data: {
        ...(siteId && { siteId }),
        ...(nvrId !== undefined && { nvrId: nvrId || null }),
        ...(channel !== undefined && { channel: channel != null ? Number(channel) : null }),
        ...(name !== undefined && { name }),
        ...(rtspUrl !== undefined && { rtspUrl }),
        ...(alarmType !== undefined && { alarmType }),
        ...(enabled !== undefined && { enabled }),
        ...(yoloEnabled !== undefined && { yoloEnabled }),
        ...(position !== undefined && { position }),
        ...(monitor !== undefined && { monitor }),
        ...(notes !== undefined && { notes }),
        ...(zones !== undefined && { detectionZones: zones }),
        ...(schedule !== undefined && { armSchedule: schedule }),
        ...(advanced !== undefined && { advancedRules: advanced }),
        ...(actions !== undefined && { alertActions: actions }),
        ...device,
        ...(body.anprMode !== undefined && { anprMode: body.anprMode }),
        ...(body.anprAlert !== undefined && { anprAlert: body.anprAlert }),
        ...(typeof body.followPanel === "boolean" && { followPanel: body.followPanel }),
        ...thermalFields(body),
      },
    });
    return NextResponse.json(camera);
  } catch (error) {
    console.error("update camera failed", error);
    return NextResponse.json({ error: "Failed to update" }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const orgId = await getOrgId();
    const { id } = await params;
    const existing = await prisma.camera.findUnique({ where: { id } });
    if (!existing || existing.organizationId !== orgId) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    await prisma.camera.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Failed to delete" }, { status: 500 });
  }
}

// Thermal settings from a PATCH body (only the fields that are present).
function thermalFields(body: Record<string, unknown>) {
  const out: { thermal?: string; tempLimit?: number | null; thermalChannel?: number | null } = {};
  if (body.thermal === "off" || body.thermal === "white" || body.thermal === "black") out.thermal = body.thermal;
  if (body.tempLimit !== undefined) {
    const v = body.tempLimit === null || body.tempLimit === "" ? null : Number(body.tempLimit);
    if (v === null || (Number.isFinite(v) && v > -40 && v < 1500)) out.tempLimit = v;
  }
  if (body.thermalChannel !== undefined) {
    const v = body.thermalChannel === null || body.thermalChannel === "" ? null : Number(body.thermalChannel);
    if (v === null || (Number.isInteger(v) && v >= 1 && v <= 64)) out.thermalChannel = v;
  }
  return out;
}

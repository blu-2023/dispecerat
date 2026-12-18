import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseStored } from "@/lib/detection-rules";

// Token-protected camera list for the stream proxy + YOLO worker.
// Returns RTSP URLs across all organizations (the proxy runs on the same host
// and is trusted infrastructure, not user-facing).
export async function GET(request: NextRequest) {
  const token =
    request.headers.get("x-stream-token") ||
    request.headers.get("x-yolo-token") ||
    "";
  const expected = process.env.YOLO_INGEST_TOKEN || "dev-token";
  if (token !== expected) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const cameras = await prisma.camera.findMany({
    where: { enabled: true },
    select: {
      id: true,
      name: true,
      rtspUrl: true,
      yoloEnabled: true,
      alarmType: true,
      monitor: true,
      position: true,
      siteId: true,
      organizationId: true,
      detectionZones: true,
      armSchedule: true,
      followPanel: true,
      thermal: true,
      tempLimit: true,
      thermalChannel: true,
      advancedRules: true,
      vendor: true,
      httpPort: true,
      ptzChannel: true,
      alertActions: true,
      anprMode: true,
      anprAlert: true,
      organization: { select: { talkdownAudio: true } },
      site: { select: { code: true, name: true, armState: true } },
    },
    orderBy: [{ monitor: "asc" }, { position: "asc" }],
  });
  // Zones and schedule are stored as JSON text; the worker gets them parsed.
  return NextResponse.json(cameras.map(({ organization, site, ...c }) => ({
    ...c,
    detectionZones: parseStored(c.detectionZones),
    armSchedule: parseStored(c.armSchedule),
    advancedRules: parseStored(c.advancedRules),
    alertActions: parseStored(c.alertActions),
    talkdownAudio: organization.talkdownAudio,
    siteName: `${site.code} · ${site.name}`,
    siteArmState: site.armState,
  })));
}

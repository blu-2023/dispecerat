import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import { notFound } from "next/navigation";
import CameraForm from "../camera-form";
import DetectionRules from "./detection-rules";
import AlertActionsEditor from "./alert-actions";
import AnprSettings from "./anpr-settings";
import ThermalSettings from "./thermal-settings";
import { guessVendor, isVendor, type AlertActions } from "@/lib/alert-actions";
import { parseStored, type AdvancedRules, type ArmRange, type DetectionZone } from "@/lib/detection-rules";

export const dynamic = "force-dynamic";

export default async function CameraEditPage({ params }: { params: Promise<{ id: string }> }) {
  const orgId = await getOrgId();
  const { id } = await params;
  const camera = await prisma.camera.findUnique({ where: { id } });
  if (!camera || camera.organizationId !== orgId) notFound();
  const sites = await prisma.site.findMany({
    where: { organizationId: orgId },
    select: { id: true, name: true, code: true, client: { select: { name: true } } },
    orderBy: { name: "asc" },
  });
  const lastSnapshot = await prisma.cameraDetection.findFirst({
    where: { cameraId: camera.id, snapshotPath: { not: null } },
    orderBy: { createdAt: "desc" },
    select: { snapshotPath: true },
  });
  const orgCameras = await prisma.camera.findMany({
    where: { organizationId: orgId },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  const snapName = lastSnapshot?.snapshotPath?.split(/[/\\]/).pop();
  return (
    <div className="space-y-6 max-w-4xl">
      <h1 className="text-2xl font-bold">Editează cameră</h1>
      <CameraForm
        sites={sites.map(s => ({ id: s.id, label: `[${s.code}] ${s.name} — ${s.client.name}` }))}
        initial={{
          id: camera.id, siteId: camera.siteId, name: camera.name, rtspUrl: camera.rtspUrl,
          enabled: camera.enabled, yoloEnabled: camera.yoloEnabled,
          position: camera.position, monitor: camera.monitor, notes: camera.notes,
        }}
      />
      <DetectionRules
        cameraId={camera.id}
        initialZones={parseStored<DetectionZone[]>(camera.detectionZones) ?? []}
        initialSchedule={parseStored<ArmRange[]>(camera.armSchedule) ?? []}
        initialFollowPanel={camera.followPanel}
        initialAdvanced={parseStored<AdvancedRules>(camera.advancedRules)}
        snapshotUrl={snapName ? `/api/snapshots/${encodeURIComponent(snapName)}` : null}
        proxyBase={process.env.NEXT_PUBLIC_STREAM_PROXY || ""}
      />
      <AlertActionsEditor
        cameraId={camera.id}
        cameras={orgCameras}
        initial={parseStored<AlertActions>(camera.alertActions)}
        device={{
          vendor: isVendor(camera.vendor) ? camera.vendor : null,
          httpPort: camera.httpPort,
          ptzChannel: camera.ptzChannel,
        }}
        guessedVendor={guessVendor(camera.rtspUrl)}
      />
      <AnprSettings cameraId={camera.id} initialMode={camera.anprMode} initialAlert={camera.anprAlert} />
      <ThermalSettings cameraId={camera.id} initial={{ thermal: camera.thermal, tempLimit: camera.tempLimit, thermalChannel: camera.thermalChannel }} />
    </div>
  );
}

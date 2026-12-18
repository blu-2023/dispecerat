import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DETECTION_STATUSES, STATUS_LABEL, detectionText, isDetectionStatus, type DetectionStatus } from "@/lib/detection-rules";
import DetectionsTable, { type DetectionRow } from "./client";
import SendDailyReport from "./send-daily";

export const dynamic = "force-dynamic";

const PERIODS = [
  { days: 1, label: "Ultimele 24 h" },
  { days: 7, label: "7 zile" },
  { days: 30, label: "30 zile" },
];

type SP = { days?: string; status?: string; camera?: string };

function daysAgo(days: number) {
  return new Date(Date.now() - days * 24 * 3600 * 1000);
}

function hrefWith(sp: SP, patch: Partial<SP>) {
  const q = new URLSearchParams();
  const merged = { ...sp, ...patch };
  for (const [k, v] of Object.entries(merged)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `/detections?${s}` : "/detections";
}

export default async function DetectionsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const orgId = await getOrgId();
  const sp = await searchParams;
  const days = PERIODS.some(p => String(p.days) === sp.days) ? Number(sp.days) : 1;
  const status = isDetectionStatus(sp.status) ? sp.status : undefined;
  const since = daysAgo(days);

  const base = { camera: { organizationId: orgId }, createdAt: { gte: since } };
  const where = { ...base, ...(status && { status }), ...(sp.camera && { cameraId: sp.camera }) };

  const [rows, byStatus, byCamera] = await Promise.all([
    prisma.cameraDetection.findMany({
      where,
      include: {
        camera: { select: { id: true, name: true, site: { select: { code: true, name: true } } } },
        handledBy: { select: { name: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 500,
    }),
    prisma.cameraDetection.groupBy({ by: ["status"], where: { ...base, ...(sp.camera && { cameraId: sp.camera }) }, _count: true }),
    prisma.cameraDetection.groupBy({ by: ["cameraId", "status"], where: base, _count: true }),
  ]);

  const counts = Object.fromEntries(DETECTION_STATUSES.map(s => [s, 0])) as Record<DetectionStatus, number>;
  for (const g of byStatus) if (isDetectionStatus(g.status)) counts[g.status] = g._count;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const decided = counts.CONFIRMED + counts.FALSE_ALARM + counts.ESCALATED;

  // Cameras with the most false alarms: where zones / schedule need work.
  const perCamera = new Map<string, { total: number; falseAlarms: number }>();
  for (const g of byCamera) {
    const e = perCamera.get(g.cameraId) ?? { total: 0, falseAlarms: 0 };
    e.total += g._count;
    if (g.status === "FALSE_ALARM") e.falseAlarms += g._count;
    perCamera.set(g.cameraId, e);
  }
  const cameraIds = [...perCamera.keys()];
  const cameraNames = new Map(
    (await prisma.camera.findMany({
      where: { id: { in: cameraIds }, organizationId: orgId },
      select: { id: true, name: true, site: { select: { code: true } } },
    })).map(c => [c.id, `${c.site.code} · ${c.name}`]),
  );
  const noisy = [...perCamera.entries()]
    .filter(([, e]) => e.falseAlarms > 0)
    .sort((a, b) => b[1].falseAlarms - a[1].falseAlarms)
    .slice(0, 8);

  const tableRows: DetectionRow[] = rows.map(r => ({
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    cameraId: r.camera.id,
    cameraName: r.camera.name,
    siteLabel: `${r.camera.site.code} · ${r.camera.site.name}`,
    label: detectionText(r.label, r.detail),
    confidence: r.confidence,
    verified: r.verified,
    snapshotPath: r.snapshotPath,
    hasClip: Boolean(r.clipPath),
    status: isDetectionStatus(r.status) ? r.status : "NEW",
    note: r.note,
    handledBy: r.handledBy?.name ?? null,
    handledAt: r.handledAt?.toISOString() ?? null,
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Evenimente AI</h1>
          <p className="text-sm text-muted-foreground">
            Detecțiile camerelor și decizia dispecerului pe fiecare.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SendDailyReport />
          {PERIODS.map(p => (
            <Link
              key={p.days}
              href={hrefWith(sp, { days: String(p.days) })}
              className={`rounded border px-3 py-1.5 text-sm ${p.days === days ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
            >
              {p.label}
            </Link>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Link href={hrefWith(sp, { status: undefined })}>
          <Card className={!status ? "ring-2 ring-primary" : ""}>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">Total</div>
              <div className="text-2xl font-bold">{total}</div>
              <div className="text-xs text-muted-foreground">{total ? Math.round((decided / total) * 100) : 0}% preluate</div>
            </CardContent>
          </Card>
        </Link>
        {DETECTION_STATUSES.map(s => (
          <Link key={s} href={hrefWith(sp, { status: s })}>
            <Card className={status === s ? "ring-2 ring-primary" : ""}>
              <CardContent className="p-4">
                <div className="text-xs text-muted-foreground">{STATUS_LABEL[s]}</div>
                <div className="text-2xl font-bold">{counts[s]}</div>
                {s === "FALSE_ALARM" && decided > 0 && (
                  <div className="text-xs text-muted-foreground">{Math.round((counts.FALSE_ALARM / decided) * 100)}% din cele preluate</div>
                )}
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      {noisy.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Camere cu cele mai multe alarme false</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {noisy.map(([id, e]) => (
              <span key={id} className="inline-flex items-center gap-2 rounded border px-2.5 py-1 text-sm">
                <Link href={hrefWith(sp, { camera: id, status: undefined })} className="hover:underline">
                  {cameraNames.get(id) ?? id}
                </Link>
                <span className="text-muted-foreground">{e.falseAlarms}/{e.total}</span>
                <Link href={`/cameras/${id}#reguli`} className="text-xs text-blue-400 hover:underline">zone →</Link>
              </span>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base">
            {status ? STATUS_LABEL[status] : "Toate"}
            {sp.camera && <> · {cameraNames.get(sp.camera) ?? "cameră"}</>}
            <span className="ml-2 text-sm font-normal text-muted-foreground">({rows.length}{rows.length === 500 ? "+" : ""})</span>
          </CardTitle>
          {sp.camera && (
            <Link href={hrefWith(sp, { camera: undefined })} className="text-sm text-blue-400 hover:underline">toate camerele</Link>
          )}
        </CardHeader>
        <CardContent>
          <DetectionsTable rows={tableRows} />
        </CardContent>
      </Card>
    </div>
  );
}

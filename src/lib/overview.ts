// Live state of every site, for the overview wall: alarm / fault / ok, armed
// state, cameras online, open alerts, incidents and crews on the way.
import { prisma } from "@/lib/prisma";

export type SiteState = "alarm" | "fault" | "ok";

export type SiteOverview = {
  id: string; code: string; name: string; client: string; address: string | null;
  sector: string;
  state: SiteState;
  armState: string | null; armChangedAt: Date | null;
  cameras: number; online: number; offline: number; tamper: number;
  openAlerts: number; lastAlert: { label: string; detail: string | null; at: Date; cameraId: string } | null;
  incidents: number;
  panelAlarms24h: number;
  crew: { name: string; arrived: boolean; since: Date } | null;
  hasMap: boolean;
};

const OPEN_ALERT_WINDOW_MS = 24 * 3600 * 1000;

export async function loadOverview(organizationId: string): Promise<SiteOverview[]> {
  const since = new Date(Date.now() - OPEN_ALERT_WINDOW_MS);
  const [sites, alerts, incidents, dispatches, panel] = await Promise.all([
    prisma.site.findMany({
      where: { organizationId, active: true },
      select: {
        id: true, code: true, name: true, address: true, sector: true, armState: true, armChangedAt: true, mapImage: true,
        client: { select: { name: true } },
        cameras: { where: { enabled: true }, select: { id: true, health: { select: { status: true } } } },
      },
      orderBy: { code: "asc" },
    }),
    prisma.cameraDetection.findMany({
      where: { status: "NEW", createdAt: { gte: since }, camera: { organizationId } },
      select: { label: true, detail: true, createdAt: true, cameraId: true, camera: { select: { siteId: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.incident.groupBy({ by: ["siteId"], _count: true, where: { organizationId, status: { in: ["NEW", "IN_PROGRESS"] } } }),
    prisma.dispatch.findMany({
      where: { organizationId, closedAt: null },
      select: { siteId: true, createdAt: true, arrivedAt: true, crew: { select: { name: true } } },
    }),
    prisma.sekaEvent.groupBy({
      by: ["siteId"], _count: true,
      where: { organizationId, eventQualifier: "E", createdAt: { gte: since }, eventType: { notIn: ["ARM_DISARM", "TEST", "BYPASS"] } },
    }),
  ]);

  const alertsBy = new Map<string, typeof alerts>();
  for (const a of alerts) alertsBy.set(a.camera.siteId, [...(alertsBy.get(a.camera.siteId) ?? []), a]);
  const incidentsBy = new Map(incidents.map(i => [i.siteId, i._count]));
  const panelBy = new Map(panel.map(p => [p.siteId, p._count]));
  const crewBy = new Map(dispatches.map(d => [d.siteId, d]));

  const rank: Record<SiteState, number> = { alarm: 0, fault: 1, ok: 2 };
  return sites.map((s): SiteOverview => {
    const statuses = s.cameras.map(c => c.health?.status ?? "online");
    const offline = statuses.filter(x => x === "offline").length;
    const tamper = statuses.filter(x => x === "tamper").length;
    const open = alertsBy.get(s.id) ?? [];
    const inc = incidentsBy.get(s.id) ?? 0;
    const d = crewBy.get(s.id);
    const state: SiteState = open.length || inc || d ? "alarm" : offline || tamper ? "fault" : "ok";
    return {
      id: s.id, code: s.code, name: s.name, client: s.client.name, address: s.address,
      sector: s.sector,
      state, armState: s.armState, armChangedAt: s.armChangedAt,
      cameras: s.cameras.length, online: s.cameras.length - offline - tamper, offline, tamper,
      openAlerts: open.length,
      lastAlert: open[0] ? { label: open[0].label, detail: open[0].detail, at: open[0].createdAt, cameraId: open[0].cameraId } : null,
      incidents: inc,
      panelAlarms24h: panelBy.get(s.id) ?? 0,
      crew: d ? { name: d.crew.name, arrived: !!d.arrivedAt, since: d.arrivedAt ?? d.createdAt } : null,
      hasMap: !!s.mapImage,
    };
  }).sort((a, b) => rank[a.state] - rank[b.state] || a.code.localeCompare(b.code));
}

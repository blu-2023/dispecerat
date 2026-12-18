import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { activeWorker } from "@/lib/worker-lease";
import { getOrgId } from "@/lib/session";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import AutoRefresh from "./auto-refresh";

export const dynamic = "force-dynamic";

const PC_ONLINE_MS = 90_000; // heartbeat every 30 s
const HEALTH_STALE_MS = 120_000; // worker reports every 30 s

const STATUS = {
  online: { label: "OK", cls: "bg-green-600/20 text-green-300 border-green-700" },
  offline: { label: "Fără video", cls: "bg-red-600/20 text-red-300 border-red-700" },
  tamper: { label: "Acoperită / mutată?", cls: "bg-amber-500/20 text-amber-300 border-amber-600" },
  unknown: { label: "Necunoscut", cls: "bg-neutral-600/20 text-neutral-300 border-neutral-600" },
} as const;
type Status = keyof typeof STATUS;

const fmt = (d: Date) => d.toLocaleString("ro-RO", { timeZone: process.env.TZ || "Europe/Bucharest" });
function ago(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} zile`;
}
function parse(info: string | null): Record<string, unknown> {
  try { return info ? JSON.parse(info) : {}; } catch { return {}; }
}
function nowMs() { return Date.now(); }

export default async function SystemPage() {
  const orgId = await getOrgId();
  const now = nowMs();
  const [cameras, events, nodes] = await Promise.all([
    prisma.camera.findMany({
      where: { organizationId: orgId },
      select: {
        id: true, name: true, enabled: true, yoloEnabled: true,
        site: { select: { id: true, code: true, name: true } },
        health: true,
      },
      orderBy: [{ siteId: "asc" }, { position: "asc" }],
    }),
    prisma.cameraHealthEvent.findMany({
      where: { camera: { organizationId: orgId } },
      include: { camera: { select: { name: true, site: { select: { code: true } } } } },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    prisma.systemNode.findMany({ orderBy: [{ kind: "asc" }, { name: "asc" }] }),
  ]);

  const rows = cameras.map((c) => {
    const watched = c.enabled && c.yoloEnabled; // the AI worker reads only these
    const fresh = c.health && now - c.health.updatedAt.getTime() < HEALTH_STALE_MS;
    const status: Status = !watched ? "unknown" : fresh ? (c.health!.status as Status) in STATUS ? (c.health!.status as Status) : "unknown" : "unknown";
    return { ...c, watched, status };
  });
  const count = (s: Status) => rows.filter((r) => r.status === s).length;
  const problems = rows.filter((r) => r.status === "offline" || r.status === "tamper");
  const pcs = nodes.filter((n) => n.kind === "pc");
  // With a standby server there are several workers: show the active one.
  const lease = await activeWorker();
  const workers = nodes.filter((n) => n.kind === "worker" && now - n.lastSeen.getTime() < HEALTH_STALE_MS * 5);
  const worker = (lease && nodes.find((n) => n.kind === "worker" && n.name === lease.holder))
    ?? nodes.filter((n) => n.kind === "worker").sort((a, b) => b.lastSeen.getTime() - a.lastSeen.getTime())[0];
  const workerOk = worker && now - worker.lastSeen.getTime() < HEALTH_STALE_MS;
  const standby = workers.filter((w) => w.name !== worker?.name && now - w.lastSeen.getTime() < HEALTH_STALE_MS);

  return (
    <div className="space-y-6">
      <AutoRefresh seconds={20} />
      <div>
        <h1 className="text-2xl font-bold">Stare sistem</h1>
        <p className="text-sm text-muted-foreground">Camere, PC-uri de dispecerat și serverul AI. Se actualizează singur la 20 s.</p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Card><CardContent className="p-4">
          <div className="text-xs text-muted-foreground">Server AI</div>
          <div className={`text-lg font-bold ${workerOk ? "text-green-400" : "text-red-400"}`}>{workerOk ? "Activ" : "Nu raportează"}</div>
          <div className="text-xs text-muted-foreground">
            {worker ? `${workers.length > 1 || lease ? `${worker.name} · ` : ""}acum ${ago(now - worker.lastSeen.getTime())}` : "niciodată"}
          </div>
          {standby.length > 0 && <div className="text-xs text-muted-foreground">rezervă: {standby.map((w) => w.name).join(", ")}</div>}
        </CardContent></Card>
        {(["online", "offline", "tamper", "unknown"] as Status[]).map((s) => (
          <Card key={s}><CardContent className="p-4">
            <div className="text-xs text-muted-foreground">Camere · {STATUS[s].label}</div>
            <div className="text-2xl font-bold">{count(s)}</div>
          </CardContent></Card>
        ))}
      </div>

      {problems.length > 0 && (
        <Card className="border-red-700">
          <CardHeader><CardTitle className="text-base text-red-300">Camere cu probleme ({problems.length})</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-sm">
            {problems.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-2">
                <span className={`rounded border px-1.5 py-0.5 text-xs ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
                <Link href={`/cameras/${r.id}`} className="font-medium hover:underline">{r.site.code} · {r.name}</Link>
                <span className="text-muted-foreground">{r.health?.message} · de {ago(now - r.health!.since.getTime())}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">PC-uri de dispecerat ({pcs.length})</CardTitle></CardHeader>
        <CardContent>
          {pcs.length === 0 ? (
            <p className="text-sm text-muted-foreground">Niciun PC nu a raportat încă. PC-urile apar aici după ce pornesc aplicația desktop v0.3+.</p>
          ) : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground">
                <th className="py-2 pr-3">PC</th><th className="py-2 pr-3">Stare</th><th className="py-2 pr-3">Ultimul semnal</th>
                <th className="py-2 pr-3">IP</th><th className="py-2 pr-3">Versiune</th><th className="py-2 pr-3">Monitoare</th>
                <th className="py-2 pr-3">Ferestre wall</th><th className="py-2 pr-3">Fluxuri video locale</th>
              </tr></thead>
              <tbody>
                {pcs.map((pc) => {
                  const info = parse(pc.info);
                  const online = now - pc.lastSeen.getTime() < PC_ONLINE_MS;
                  return (
                    <tr key={pc.id} className="border-b">
                      <td className="py-2 pr-3 font-medium">{pc.name}</td>
                      <td className="py-2 pr-3">
                        <span className={`rounded border px-1.5 py-0.5 text-xs ${online ? STATUS.online.cls : STATUS.offline.cls}`}>{online ? "Pornit" : "Oprit / fără rețea"}</span>
                      </td>
                      <td className="py-2 pr-3">acum {ago(now - pc.lastSeen.getTime())}</td>
                      <td className="py-2 pr-3">{pc.ip ?? "—"}</td>
                      <td className="py-2 pr-3">{pc.version ?? "—"}</td>
                      <td className="py-2 pr-3">{String(info.displays ?? "—")}</td>
                      <td className="py-2 pr-3">{String(info.wallWindows ?? "—")}</td>
                      <td className="py-2 pr-3">{info.proxyStreams == null ? "—" : String(info.proxyStreams)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Camere ({rows.length})</CardTitle></CardHeader>
          <CardContent className="max-h-[60vh] overflow-y-auto">
            <table className="w-full text-sm">
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b">
                    <td className="py-1.5 pr-3"><Link href={`/cameras/${r.id}`} className="hover:underline">{r.site.code} · {r.name}</Link></td>
                    <td className="py-1.5 pr-3">
                      <span className={`rounded border px-1.5 py-0.5 text-xs ${STATUS[r.status].cls}`}>
                        {r.watched ? STATUS[r.status].label : "neurmărită (AI oprit)"}
                      </span>
                    </td>
                    <td className="py-1.5 text-xs text-muted-foreground">
                      {r.health?.lastPacketAt ? `video acum ${ago(now - r.health.lastPacketAt.getTime())}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Istoric (ultimele 50)</CardTitle></CardHeader>
          <CardContent className="max-h-[60vh] overflow-y-auto space-y-1 text-sm">
            {events.length === 0 && <p className="text-muted-foreground">Nicio schimbare înregistrată.</p>}
            {events.map((e) => {
              const st = (e.status in STATUS ? e.status : "unknown") as Status;
              return (
                <div key={e.id} className="flex flex-wrap items-center gap-2">
                  <span className="w-36 text-xs text-muted-foreground">{fmt(e.createdAt)}</span>
                  <span className={`rounded border px-1.5 py-0.5 text-xs ${STATUS[st].cls}`}>{STATUS[st].label}</span>
                  <span>{e.camera.site.code} · {e.camera.name}</span>
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

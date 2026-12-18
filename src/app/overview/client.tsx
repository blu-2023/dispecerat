"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { detectionText } from "@/lib/detection-rules";

type Site = {
  id: string; code: string; name: string; client: string; address: string | null;
  state: "alarm" | "fault" | "ok";
  armState: string | null; armChangedAt: string | null;
  cameras: number; online: number; offline: number; tamper: number;
  openAlerts: number; lastAlert: { label: string; detail: string | null; at: string; cameraId: string } | null;
  incidents: number; panelAlarms24h: number;
  crew: { name: string; arrived: boolean; since: string } | null;
  hasMap: boolean;
};

const STATE: Record<Site["state"], { box: string; label: string; dot: string }> = {
  alarm: { box: "border-red-600 bg-red-950/40", label: "ALARMĂ", dot: "bg-red-500 animate-pulse" },
  fault: { box: "border-amber-500 bg-amber-950/30", label: "DEFECT", dot: "bg-amber-400" },
  ok: { box: "border-border", label: "OK", dot: "bg-green-500" },
};

function ago(iso: string, now: number) {
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : new Date(iso).toLocaleDateString("ro-RO");
}

export default function OverviewLive({ initial }: { initial: Site[] }) {
  const [sites, setSites] = useState<Site[]>(initial);
  const [now, setNow] = useState(() => Date.now());
  const [q, setQ] = useState("");
  const [onlyProblems, setOnlyProblems] = useState(false);
  // times are shown only in the browser (server clock / time zone differ)
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);
  const since = (iso: string) => (hydrated ? ago(iso, now) : "…");

  useEffect(() => {
    const t = setInterval(async () => {
      const r = await fetch("/api/overview", { cache: "no-store" }).catch(() => null);
      if (r?.ok) { const d = await r.json(); setSites(d.sites); }
      setNow(Date.now());
    }, 10000);
    return () => clearInterval(t);
  }, []);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return sites.filter(x => (!onlyProblems || x.state !== "ok") &&
      (!s || `${x.code} ${x.name} ${x.client} ${x.address ?? ""}`.toLowerCase().includes(s)));
  }, [sites, q, onlyProblems]);
  const count = (st: Site["state"]) => sites.filter(x => x.state === st).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Obiective live</h1>
          <p className="text-sm text-muted-foreground">Se actualizează la 10 s. Roșu = alertă nepreluată, sesizare deschisă sau echipaj trimis; galben = camere căzute / acoperite.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="rounded bg-red-600 px-2 py-1 text-white">{count("alarm")} alarmă</span>
          <span className="rounded bg-amber-500 px-2 py-1 text-black">{count("fault")} defect</span>
          <span className="rounded bg-green-700 px-2 py-1 text-white">{count("ok")} OK</span>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="caută obiectiv / client" className="h-9 w-52 rounded-md border border-input bg-background px-2" />
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={onlyProblems} onChange={e => setOnlyProblems(e.target.checked)} /> doar probleme</label>
        </div>
      </div>

      <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(260px,1fr))]">
        {shown.map(s => {
          const st = STATE[s.state];
          return (
            <div key={s.id} className={`rounded-lg border-2 p-3 space-y-2 ${st.box}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <Link href={`/sites/${s.id}`} className="font-semibold hover:underline">{s.code} · {s.name}</Link>
                  <div className="text-xs text-muted-foreground truncate">{s.client}{s.address ? ` · ${s.address}` : ""}</div>
                </div>
                <span className="flex items-center gap-1.5 text-xs font-bold whitespace-nowrap">
                  <span className={`h-2.5 w-2.5 rounded-full ${st.dot}`} />{st.label}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                <span className={`rounded px-1.5 py-0.5 text-white ${s.armState === "ARMED" ? "bg-red-700" : s.armState === "DISARMED" ? "bg-green-700" : "bg-neutral-600"}`}
                  title={hydrated && s.armChangedAt ? `din ${new Date(s.armChangedAt).toLocaleString("ro-RO")}` : undefined}>
                  {s.armState === "ARMED" ? "armat" : s.armState === "DISARMED" ? "dezarmat" : "centrală ?"}
                </span>
                <span className={`rounded px-1.5 py-0.5 ${s.offline || s.tamper ? "bg-amber-500 text-black" : "bg-muted"}`}>
                  camere {s.online}/{s.cameras}{s.tamper ? ` · ${s.tamper} acoperite` : ""}
                </span>
                {s.panelAlarms24h > 0 && <span className="rounded bg-muted px-1.5 py-0.5">{s.panelAlarms24h} alarme centrală 24 h</span>}
              </div>
              {s.lastAlert && (
                <div className="text-sm">
                  <span className="font-semibold text-red-400">{s.openAlerts} {s.openAlerts === 1 ? "alertă nepreluată" : "alerte nepreluate"}</span>
                  <div className="text-xs">{detectionText(s.lastAlert.label, s.lastAlert.detail)} · acum {since(s.lastAlert.at)}</div>
                </div>
              )}
              {s.incidents > 0 && <div className="text-xs text-red-300">{s.incidents} {s.incidents === 1 ? "sesizare deschisă" : "sesizări deschise"}</div>}
              {s.crew && (
                <div className="text-xs">🚓 {s.crew.name} · {s.crew.arrived ? `la obiectiv de ${since(s.crew.since)}` : `pe drum de ${since(s.crew.since)}`}</div>
              )}
              <div className="flex gap-3 text-xs pt-1">
                {s.openAlerts > 0 && <Link href={`/detections?site=${s.id}&status=NEW`} className="underline">alerte</Link>}
                {s.hasMap && <Link href={`/sites/${s.id}/map`} className="underline">plan</Link>}
                <Link href={`/kpi?site=${s.id}`} className="underline">indicatori</Link>
              </div>
            </div>
          );
        })}
        {!shown.length && <div className="text-muted-foreground italic">Niciun obiectiv{onlyProblems ? " cu probleme" : ""}.</div>}
      </div>
    </div>
  );
}

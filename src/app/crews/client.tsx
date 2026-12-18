"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { MapCrew, MapSite } from "./map";

const CrewMap = dynamic(() => import("./map"), { ssr: false, loading: () => <div className="h-[480px] rounded-lg border" /> });

type Crew = MapCrew & { phone: string | null; speedKmh: number | null; positionAt: string | null };
type Dispatch = {
  id: string; crewId: string; crew: string; siteId: string; site: string; detectionId: string | null; reason: string | null;
  distanceKm: number | null; etaMin: number | null; createdAt: string; acceptedAt: string | null; arrivedAt: string | null;
  closedAt: string | null; outcome: string | null; cancelled: boolean;
};
type Live = { now: string; crews: Crew[]; sites: MapSite[]; dispatches: Dispatch[] };
type AdminCrew = { id: string; name: string; phone: string | null; telegramChat: string | null; token: string; active: boolean };

const STATUS: Record<string, [string, string]> = {
  AVAILABLE: ["Disponibil", "bg-green-600"],
  DISPATCHED: ["Trimis", "bg-amber-500 text-black"],
  ON_SITE: ["La obiectiv", "bg-red-600"],
  OFF: ["În afara turei", "bg-neutral-500"],
};
const input = "h-9 rounded-md border border-input bg-background px-2 text-sm";

function mins(a: string, b: string | number) {
  const ms = (typeof b === "number" ? b : new Date(b).getTime()) - new Date(a).getTime();
  return Math.max(0, Math.round(ms / 60000));
}
function ago(iso: string | null, now: number) {
  if (!iso) return "fără poziție";
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  return s < 60 ? `acum ${s} s` : s < 3600 ? `acum ${Math.round(s / 60)} min` : new Date(iso).toLocaleString("ro-RO");
}

async function post(url: string, body: unknown, method = "POST") {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || `eroare ${r.status}`);
  return out;
}

export default function CrewsLive({ sites, admin }: { sites: { id: string; label: string }[]; admin: AdminCrew[] | null }) {
  const [live, setLive] = useState<Live | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sendSite, setSendSite] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Record<string, string>>({});
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    const r = await fetch("/api/crews", { cache: "no-store" });
    if (r.ok) setLive(await r.json());
  }, []);
  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(() => { load(); setNow(Date.now()); }, 5000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try { await fn(); await load(); } catch (e) { setError(e instanceof Error ? e.message : "eroare"); }
  }

  const open = live?.dispatches.filter(d => !d.closedAt) ?? [];
  const closed = live?.dispatches.filter(d => d.closedAt) ?? [];
  const lines = open.map(d => ({ crewId: d.crewId, siteId: d.siteId }));
  const mapSites = (live?.sites ?? []).map(s => ({ ...s, alert: open.some(d => d.siteId === s.id) }));

  return (
    <div className="space-y-4">
      {error && <div className="rounded border border-red-500 bg-red-500/10 px-3 py-2 text-sm text-red-600">{error}</div>}
      <div className="grid lg:grid-cols-[1.6fr_1fr] gap-4 items-start">
        <CrewMap crews={live?.crews ?? []} sites={mapSites} lines={lines} />
        <Card>
          <CardHeader><CardTitle className="text-base">Echipaje ({live?.crews.length ?? 0})</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            {(live?.crews ?? []).map(c => {
              const [label, cls] = STATUS[c.status] ?? [c.status, "bg-neutral-500"];
              const busy = open.some(d => d.crewId === c.id);
              return (
                <div key={c.id} className="rounded border p-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold">{c.name}</div>
                    <span className={`rounded px-1.5 py-0.5 text-[11px] text-white ${cls}`}>{label}</span>
                  </div>
                  <div className={`text-xs ${c.stale ? "text-amber-600" : "text-muted-foreground"}`}>
                    {ago(c.positionAt, now)}{c.speedKmh != null ? ` · ${c.speedKmh} km/h` : ""}{c.phone ? ` · ${c.phone}` : ""}
                  </div>
                  {!busy && (
                    <div className="flex flex-wrap gap-1.5 items-center">
                      {c.status !== "OFF" && (
                        <>
                          <select className={`${input} flex-1 min-w-32 h-8`} value={sendSite[c.id] ?? ""} onChange={e => setSendSite({ ...sendSite, [c.id]: e.target.value })}>
                            <option value="">obiectiv…</option>
                            {sites.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                          </select>
                          <Button size="sm" disabled={!sendSite[c.id]} onClick={() => run(() => post("/api/dispatches", { crewId: c.id, siteId: sendSite[c.id] }))}>Trimite</Button>
                        </>
                      )}
                      <Button size="sm" variant="outline" onClick={() => run(() => post(`/api/crews/${c.id}`, { status: c.status === "OFF" ? "AVAILABLE" : "OFF" }, "PATCH"))}>
                        {c.status === "OFF" ? "Intră în tură" : "Iese din tură"}
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
            {live && !live.crews.length && <div className="text-muted-foreground italic">Niciun echipaj. {admin ? "Adaugă unul mai jos." : "Cere unui administrator să adauge echipajele."}</div>}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Intervenții în curs ({open.length})</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {open.map(d => {
            const elapsed = mins(d.createdAt, now);
            const late = d.etaMin != null && !d.arrivedAt && elapsed > d.etaMin + 5;
            return (
              <div key={d.id} className={`rounded border p-2 ${late ? "border-red-500" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div><span className="font-semibold">{d.crew}</span> → {d.site}</div>
                  <div className="text-xs text-muted-foreground">
                    trimis {new Date(d.createdAt).toLocaleTimeString("ro-RO")} · {elapsed} min
                    {d.etaMin != null && ` · estimat ${d.etaMin} min (${d.distanceKm} km)`}
                    {d.acceptedAt && ` · preluat după ${mins(d.createdAt, d.acceptedAt)} min`}
                    {d.arrivedAt && ` · ajuns după ${mins(d.createdAt, d.arrivedAt)} min`}
                    {late && <span className="text-red-600 font-semibold"> · întârziat</span>}
                  </div>
                </div>
                {d.reason && <div className="text-xs text-muted-foreground">{d.reason}</div>}
                <div className="mt-1.5 flex flex-wrap gap-1.5 items-center">
                  {!d.acceptedAt && <Button size="sm" variant="outline" onClick={() => run(() => post(`/api/dispatches/${d.id}`, { action: "accept" }))}>A preluat</Button>}
                  {!d.arrivedAt && <Button size="sm" variant="outline" onClick={() => run(() => post(`/api/dispatches/${d.id}`, { action: "arrive" }))}>A ajuns</Button>}
                  <input className={`${input} h-8 flex-1 min-w-40`} placeholder="Concluzie (ce a găsit echipajul)" value={outcome[d.id] ?? ""} onChange={e => setOutcome({ ...outcome, [d.id]: e.target.value })} />
                  <Button size="sm" onClick={() => run(() => post(`/api/dispatches/${d.id}`, { action: "close", outcome: outcome[d.id] }))}>Închide</Button>
                  <Button size="sm" variant="outline" className="text-red-600" onClick={() => run(() => post(`/api/dispatches/${d.id}`, { action: "cancel", outcome: outcome[d.id] }))}>Anulează</Button>
                  {d.detectionId && <a href={`/detections/${d.detectionId}/report`} className="text-xs underline">alerta</a>}
                </div>
              </div>
            );
          })}
          {!open.length && <div className="text-muted-foreground italic">Nicio intervenție în curs.</div>}
          {closed.length > 0 && (
            <details className="pt-2">
              <summary className="cursor-pointer text-muted-foreground">Închise în ultimele 12 ore ({closed.length})</summary>
              <table className="w-full mt-2 text-xs">
                <tbody>
                  {closed.map(d => (
                    <tr key={d.id} className="border-t">
                      <td className="py-1">{new Date(d.createdAt).toLocaleTimeString("ro-RO")}</td>
                      <td>{d.crew} → {d.site}</td>
                      <td>{d.cancelled ? "anulată" : d.arrivedAt ? `ajuns în ${mins(d.createdAt, d.arrivedAt)} min` : "fără sosire"}</td>
                      <td className="text-muted-foreground">{d.outcome}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </CardContent>
      </Card>

      {admin && <CrewAdmin crews={admin} />}
    </div>
  );
}

function CrewAdmin({ crews }: { crews: AdminCrew[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [chat, setChat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const origin = useSyncExternalStore(() => () => {}, () => window.location.origin, () => "");

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try { await fn(); router.refresh(); } catch (e) { setError(e instanceof Error ? e.message : "eroare"); }
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Administrare echipaje</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">
          Fiecare echipaj are un link secret. Pe telefon: deschide linkul și lasă pagina deschisă (trimite poziția, arată intervenția),
          sau pune aplicația Traccar Client cu adresa serverului <span className="font-mono">{origin}/api/crew/position</span> și identificatorul = codul echipajului.
          Pagina telefonului are nevoie de HTTPS ca browserul să dea locația. Cu chat Telegram (botul din Setări), echipajul primește și mesaj la trimitere.
        </p>
        <table className="w-full">
          <tbody>
            {crews.map(c => (
              <tr key={c.id} className={`border-t align-top ${c.active ? "" : "opacity-50"}`}>
                <td className="py-1.5 font-medium">{c.name}<div className="text-xs text-muted-foreground">{c.phone}{c.telegramChat ? ` · Telegram ${c.telegramChat}` : ""}</div></td>
                <td className="py-1.5 text-xs">
                  <div className="font-mono break-all">{origin}/crew/{c.token}</div>
                  <div className="text-muted-foreground">cod: <span className="font-mono">{c.token}</span></div>
                </td>
                <td className="py-1.5 text-right whitespace-nowrap space-x-2 text-xs">
                  <button className="text-blue-600 hover:underline" onClick={() => navigator.clipboard?.writeText(`${origin}/crew/${c.token}`)}>copiază link</button>
                  <button className="text-blue-600 hover:underline" onClick={() => run(() => post(`/api/crews/${c.id}`, { newToken: true }, "PATCH"))}>link nou</button>
                  <button className="text-blue-600 hover:underline" onClick={() => run(() => post(`/api/crews/${c.id}`, { active: !c.active }, "PATCH"))}>{c.active ? "dezactivează" : "activează"}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap gap-2">
          <input className={`${input} flex-1 min-w-32`} placeholder="Nume (ex. Echipaj 1 Ploiești)" value={name} onChange={e => setName(e.target.value)} />
          <input className={`${input} w-36`} placeholder="Telefon" value={phone} onChange={e => setPhone(e.target.value)} />
          <input className={`${input} w-36`} placeholder="Chat Telegram (opț.)" value={chat} onChange={e => setChat(e.target.value)} />
          <Button disabled={!name.trim()} onClick={() => run(async () => { await post("/api/crews", { name, phone, telegramChat: chat }); setName(""); setPhone(""); setChat(""); })}>Adaugă echipaj</Button>
        </div>
        {error && <div className="text-red-600 text-xs">{error}</div>}
      </CardContent>
    </Card>
  );
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type View = {
  crew: { name: string; status: string; statusLabel: string; positionAt: string | null };
  dispatch: null | {
    id: string; reason: string | null; createdAt: string; acceptedAt: string | null; arrivedAt: string | null; etaMin: number | null;
    site: { code: string; name: string; client: string; address: string | null; maps: string | null };
  };
};

const SEND_EVERY_MS = 15000;

export default function CrewClient({ token }: { token: string }) {
  const [v, setV] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gps, setGps] = useState<string>("pornește…");
  const [outcome, setOutcome] = useState("");
  const [busy, setBusy] = useState(false);
  const lastSent = useRef(0);
  const lastId = useRef<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/crew/${encodeURIComponent(token)}`, { cache: "no-store" });
    if (!r.ok) { setError("Link invalid sau echipaj dezactivat."); return; }
    const d: View = await r.json();
    // a new intervention: vibrate / beep
    if (d.dispatch && d.dispatch.id !== lastId.current && lastId.current !== null) {
      try { navigator.vibrate?.([400, 200, 400]); } catch {}
    }
    lastId.current = d.dispatch?.id ?? "";
    setV(d);
  }, [token]);

  useEffect(() => {
    // first load right away, then every 10 s
    const first = setTimeout(load, 0);
    const t = setInterval(load, 10000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [load]);

  useEffect(() => {
    if (!("geolocation" in navigator)) { setTimeout(() => setGps("telefonul nu are GPS în browser"), 0); return; }
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const now = Date.now();
        setGps(`activ · precizie ${Math.round(p.coords.accuracy)} m`);
        if (now - lastSent.current < SEND_EVERY_MS) return;
        lastSent.current = now;
        fetch("/api/crew/position", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, lat: p.coords.latitude, lng: p.coords.longitude, speedKmh: p.coords.speed != null ? p.coords.speed * 3.6 : null }),
        }).then(() => load()).catch(() => {});
      },
      (e) => setGps(e.code === 1 ? "permisiune refuzată: permite locația pentru această pagină" : `eroare GPS: ${e.message}`),
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [token, load]);

  async function act(action: string) {
    setBusy(true);
    await fetch(`/api/crew/${encodeURIComponent(token)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, outcome: action === "close" ? outcome : undefined }),
    }).catch(() => {});
    if (action === "close") setOutcome("");
    setBusy(false);
    load();
  }

  if (error) return <div className="min-h-screen bg-neutral-950 text-white p-6">{error}</div>;
  if (!v) return <div className="min-h-screen bg-neutral-950 text-white p-6">Se încarcă…</div>;
  const d = v.dispatch;
  const big = "w-full rounded-xl py-4 text-lg font-bold disabled:opacity-50";

  return (
    <div className="min-h-screen bg-neutral-950 text-white p-4 space-y-4 max-w-md mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-xl font-bold">{v.crew.name}</div>
          <div className="text-sm text-neutral-400">{v.crew.statusLabel}</div>
        </div>
        <div className="text-right text-xs text-neutral-400">GPS: {gps}</div>
      </div>

      {d ? (
        <div className="rounded-xl border-2 border-red-600 bg-red-950/60 p-4 space-y-3">
          <div className="text-xs uppercase tracking-wide text-red-300 font-bold">Intervenție</div>
          <div className="text-2xl font-bold">{d.site.code} · {d.site.name}</div>
          <div className="text-sm text-neutral-300">{d.site.client}</div>
          {d.site.address && <div>{d.site.address}</div>}
          {d.reason && <div className="text-sm">{d.reason}</div>}
          <div className="text-xs text-neutral-400">
            trimis la {new Date(d.createdAt).toLocaleTimeString("ro-RO")}{d.etaMin != null ? ` · estimat ${d.etaMin} min` : ""}
          </div>
          {d.site.maps && (
            <a href={d.site.maps} target="_blank" rel="noreferrer" className={`${big} block text-center bg-blue-600`}>Navigare</a>
          )}
          {!d.acceptedAt && <button disabled={busy} onClick={() => act("accept")} className={`${big} bg-amber-500 text-black`}>Am preluat, plec</button>}
          {!d.arrivedAt && <button disabled={busy} onClick={() => act("arrive")} className={`${big} bg-green-600`}>Am ajuns</button>}
          {d.arrivedAt && (
            <div className="space-y-2">
              <div className="text-sm text-green-300">ajuns la {new Date(d.arrivedAt).toLocaleTimeString("ro-RO")}</div>
              <textarea value={outcome} onChange={e => setOutcome(e.target.value)} rows={3} placeholder="Ce ați găsit (opțional)"
                className="w-full rounded-lg bg-neutral-900 border border-neutral-700 p-2 text-white" />
              <button disabled={busy} onClick={() => act("close")} className={`${big} bg-neutral-200 text-black`}>Terminat</button>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-neutral-700 p-6 text-center text-neutral-300">
          Nicio intervenție. Țineți pagina deschisă: poziția se trimite la dispecerat și intervențiile apar aici.
        </div>
      )}
    </div>
  );
}

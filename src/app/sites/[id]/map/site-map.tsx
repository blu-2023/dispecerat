"use client";

import { useEffect, useRef, useState } from "react";
import { workerWsUrl } from "@/lib/worker-ws";
import Link from "next/link";
import { Button } from "@/components/ui/button";

type Cam = { id: string; name: string; alarmType: string; mapX: number | null; mapY: number | null };
type LiveAlert = { label: string; at: number; detectionId?: string };

const BLINK_MS = 60_000; // a camera blinks for a minute after its last alert

/**
 * Site plan with the cameras on it. View mode: a camera blinks red when it
 * raises an alert (YOLO worker WebSocket). Edit mode: place cameras on the plan.
 */
export default function SiteMap({ siteId, mapUrl: initialMap, cameras: initialCams }: {
  siteId: string; mapUrl: string | null; cameras: Cam[];
}) {
  const [mapUrl, setMapUrl] = useState(initialMap);
  const [cams, setCams] = useState(initialCams);
  const [editing, setEditing] = useState(!initialMap);
  const [placing, setPlacing] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<Record<string, LiveAlert>>({});
  const [down, setDown] = useState<Record<string, string>>({}); // cameraId -> health message
  const [selected, setSelected] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const boxRef = useRef<HTMLDivElement | null>(null);
  const camIds = useRef(new Set(initialCams.map(c => c.id)));

  // Live alerts from the YOLO worker.
  useEffect(() => {
    let ws: WebSocket | null = null;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function connect() {
      if (stop) return;
      const url = await workerWsUrl();
      if (stop) return;
      try { ws = new WebSocket(url); } catch { timer = setTimeout(connect, 3000); return; }
      ws.onmessage = (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (d?.type === "health" && camIds.current.has(d.healthCameraId)) {
            setDown(prev => {
              const next = { ...prev };
              if (d.status === "online") delete next[d.healthCameraId];
              else next[d.healthCameraId] = d.message || d.status;
              return next;
            });
            return;
          }
          if (!d?.cameraId || !camIds.current.has(d.cameraId)) return;
          setAlerts(prev => ({ ...prev, [d.cameraId]: { label: d.label || "alertă", at: Date.now(), detectionId: d.detectionId } }));
        } catch {}
      };
      ws.onclose = () => { if (!stop) timer = setTimeout(connect, 3000); };
      ws.onerror = () => { try { ws?.close(); } catch {} };
    }
    connect();
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { stop = true; if (timer) clearTimeout(timer); clearInterval(tick); try { ws?.close(); } catch {} };
  }, []);

  function posFromEvent(e: React.PointerEvent | React.MouseEvent) {
    const r = boxRef.current?.getBoundingClientRect();
    if (!r) return null;
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  }

  function setPos(id: string, x: number | null, y: number | null) {
    setCams(prev => prev.map(c => (c.id === id ? { ...c, mapX: x, mapY: y } : c)));
    setDirty(true);
    setMsg(null);
  }

  async function upload(file: File) {
    const fd = new FormData();
    fd.append("file", file);
    setMsg("Se încarcă planul…");
    const r = await fetch(`/api/sites/${siteId}/map`, { method: "POST", body: fd });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setMsg(d.error || "eroare la încărcare"); return; }
    setMapUrl(`/api/maps/${encodeURIComponent(d.mapImage)}`);
    setMsg("Plan încărcat. Pune camerele pe el.");
  }

  async function save() {
    const r = await fetch(`/api/sites/${siteId}/map`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ positions: cams.map(c => ({ cameraId: c.id, x: c.mapX, y: c.mapY })) }),
    });
    setMsg(r.ok ? "Salvat." : "Nu s-a salvat.");
    if (r.ok) { setDirty(false); setEditing(false); }
  }

  const placed = cams.filter(c => c.mapX != null && c.mapY != null);
  const active = (id: string) => alerts[id] && now - alerts[id].at < BLINK_MS;
  const sel = cams.find(c => c.id === selected);

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
      <div className="space-y-2">
        <div
          ref={boxRef}
          className={`relative w-full overflow-hidden rounded border bg-neutral-950 ${placing ? "cursor-crosshair" : ""}`}
          style={mapUrl ? undefined : { aspectRatio: "16 / 9" }}
          onClick={(e) => {
            if (!editing || !placing) return;
            const p = posFromEvent(e);
            if (p) { setPos(placing, p.x, p.y); setPlacing(null); }
          }}
          onPointerMove={(e) => {
            if (!dragging) return;
            const p = posFromEvent(e);
            if (p) setPos(dragging, p.x, p.y);
          }}
          onPointerUp={() => setDragging(null)}
          onPointerLeave={() => setDragging(null)}
        >
          {mapUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={mapUrl} alt="Plan obiectiv" className="block w-full select-none" draggable={false} />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center text-sm text-neutral-400">
              Încarcă planul obiectivului (PNG, JPG, WEBP sau SVG).
            </div>
          )}
          {placed.map(c => {
            const hot = active(c.id);
            return (
              <button
                key={c.id}
                type="button"
                title={c.name}
                onPointerDown={(e) => { if (editing) { e.preventDefault(); setDragging(c.id); } }}
                onClick={(e) => { e.stopPropagation(); if (!editing) setSelected(c.id); }}
                className="absolute -translate-x-1/2 -translate-y-1/2"
                style={{ left: `${c.mapX! * 100}%`, top: `${c.mapY! * 100}%` }}
              >
                <span className={`block h-5 w-5 rounded-full border-2 border-white shadow ${hot ? "bg-red-600 map-blink" : down[c.id] ? "bg-neutral-500" : "bg-blue-600"}`} title={down[c.id]} />
                <span className={`absolute left-1/2 top-6 -translate-x-1/2 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-white ${hot ? "bg-red-700" : "bg-black/70"}`}>
                  {c.name}{hot ? ` · ${alerts[c.id].label}` : ""}
                </span>
              </button>
            );
          })}
        </div>
        <style>{`@keyframes mapblink{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.8);opacity:.45}} .map-blink{animation:mapblink .8s infinite}`}</style>
        {msg && <p className="text-sm text-muted-foreground">{msg}</p>}
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {editing ? (
            <>
              <Button onClick={save} disabled={!dirty}>Salvează poziții</Button>
              <Button variant="outline" onClick={() => { setEditing(false); setPlacing(null); }}>Gata</Button>
            </>
          ) : (
            <Button variant="outline" onClick={() => setEditing(true)}>Editează harta</Button>
          )}
        </div>

        {editing && (
          <div className="space-y-2 rounded border p-3">
            <label className="block text-sm font-medium">Plan obiectiv</label>
            <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml"
              onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} className="text-sm" />
            <p className="text-xs text-muted-foreground">
              Alege o cameră, apoi click pe plan unde se află. Camerele puse se pot trage cu mouse-ul.
            </p>
          </div>
        )}

        <ul className="space-y-1">
          {cams.map(c => {
            const on = c.mapX != null;
            const hot = active(c.id);
            return (
              <li key={c.id} className={`flex items-center justify-between gap-2 rounded border px-2 py-1.5 text-sm ${placing === c.id ? "ring-2 ring-primary" : ""} ${hot ? "border-red-600" : ""}`}>
                <button className="truncate text-left" onClick={() => editing ? setPlacing(c.id) : setSelected(c.id)}>
                  <span className={`mr-1.5 inline-block h-2 w-2 rounded-full ${hot ? "bg-red-500" : on ? "bg-blue-500" : "bg-neutral-500"}`} />
                  {c.name}
                </button>
                {editing && (on
                  ? <button className="text-xs text-muted-foreground hover:text-white" onClick={() => setPos(c.id, null, null)}>scoate</button>
                  : <button className="text-xs text-blue-400" onClick={() => setPlacing(c.id)}>pune pe hartă</button>)}
              </li>
            );
          })}
          {cams.length === 0 && <li className="text-sm text-muted-foreground">Obiectivul nu are camere active.</li>}
        </ul>

        {sel && !editing && (
          <div className="space-y-2 rounded border p-3 text-sm">
            <div className="font-semibold">{sel.name}</div>
            {alerts[sel.id] ? (
              <div className={active(sel.id) ? "text-red-400" : "text-muted-foreground"}>
                Ultima alertă: {alerts[sel.id].label}, {new Date(alerts[sel.id].at).toLocaleTimeString("ro-RO")}
              </div>
            ) : <div className="text-muted-foreground">Nicio alertă de când e deschisă harta.</div>}
            <div className="flex gap-2">
              <Link href={`/cameras/${sel.id}/live`}><Button size="sm">Live</Button></Link>
              {alerts[sel.id]?.detectionId && (
                <Link href={`/detections/${alerts[sel.id].detectionId}/report`}><Button size="sm" variant="outline">Raport</Button></Link>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

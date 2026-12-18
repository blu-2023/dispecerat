"use client";

import { useEffect, useRef, useState } from "react";
import Script from "next/script";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DAY_LABELS, DEFAULT_ADVANCED, type AdvancedRules, type ArmRange, type DetectionZone, type LineDirection, type Point,
} from "@/lib/detection-rules";

const ZONE_COLORS = ["#22c55e", "#3b82f6", "#f59e0b", "#ec4899", "#14b8a6", "#a855f7"];
const LINE_COLOR = "#facc15";

/** Arrow(s) at the middle of line AB pointing to the side that "forward" crosses into. */
function lineArrows(a: Point, b: Point, direction: LineDirection) {
  const mid: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const n: Point = [(-(b[1] - a[1]) / len) * 0.06, ((b[0] - a[0]) / len) * 0.06];
  const t: Point = [((b[0] - a[0]) / len) * 0.015, ((b[1] - a[1]) / len) * 0.015];
  const arrow = (sign: number) => {
    const tip: Point = [mid[0] + sign * n[0], mid[1] + sign * n[1]];
    const base: Point = [mid[0] + sign * n[0] * 0.6, mid[1] + sign * n[1] * 0.6];
    return { mid, tip, head: [[tip[0], tip[1]], [base[0] + t[0], base[1] + t[1]], [base[0] - t[0], base[1] - t[1]]] as Point[] };
  };
  if (direction === "forward") return [arrow(1)];
  if (direction === "backward") return [arrow(-1)];
  return [arrow(1), arrow(-1)];
}

/**
 * Detection zones drawn on the camera image + arming schedule.
 * Background: the live stream (stream proxy), or the latest snapshot.
 */
export default function DetectionRules({
  cameraId, initialZones, initialSchedule, initialAdvanced, snapshotUrl, proxyBase, initialFollowPanel = false,
}: {
  cameraId: string;
  initialZones: DetectionZone[];
  initialSchedule: ArmRange[];
  initialFollowPanel?: boolean;
  initialAdvanced: AdvancedRules | null;
  snapshotUrl: string | null;
  proxyBase: string;
}) {
  const [zones, setZones] = useState<DetectionZone[]>(initialZones);
  const [schedule, setSchedule] = useState<ArmRange[]>(initialSchedule);
  const [followPanel, setFollowPanel] = useState(initialFollowPanel);
  const [drawing, setDrawing] = useState<Point[] | null>(null);
  const [adv, setAdv] = useState<AdvancedRules>(initialAdvanced ?? DEFAULT_ADVANCED);
  const [drawingLine, setDrawingLine] = useState<Point[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);

  function change<T>(setter: (v: T) => void) {
    return (v: T) => { setter(v); setDirty(true); setMessage(null); };
  }
  const updateZones = change(setZones);
  const updateSchedule = change(setSchedule);
  const updateAdv = change(setAdv);

  function pointFromEvent(e: React.MouseEvent): Point | null {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    return [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];
  }

  function finishDrawing() {
    if (drawing && drawing.length >= 3) {
      updateZones([...zones, { name: `Zona ${zones.length + 1}`, points: drawing }]);
    }
    setDrawing(null);
  }

  useEffect(() => {
    if (!drawingLine) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDrawingLine(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawingLine]);

  useEffect(() => {
    if (!drawing) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setDrawing(null);
      if (e.key === "Enter") finishDrawing();
      if (e.key === "Backspace") setDrawing(d => (d ? d.slice(0, -1) : d));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      const r = await fetch(`/api/cameras/${cameraId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ detectionZones: zones, armSchedule: schedule, advancedRules: adv, followPanel }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `eroare ${r.status}`);
      setDirty(false);
      setMessage({ ok: true, text: "Salvat. Worker-ul AI preia regulile în maxim un minut." });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "nu s-a salvat" });
    } finally {
      setSaving(false);
    }
  }

  const poly = (pts: Point[]) => pts.map(([x, y]) => `${x},${y}`).join(" ");

  return (
    <Card id="reguli">
      <CardHeader>
        <CardTitle className="text-base">Zone de detecție și program de armare</CardTitle>
        <p className="text-sm text-muted-foreground">
          Alerta pornește doar dacă persoana sau vehiculul stă cu picioarele (roțile) într-o zonă și doar în
          intervalele armate. Fără zone = toată imaginea; fără program = armat mereu.
        </p>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="relative w-full overflow-hidden rounded border bg-black" style={{ aspectRatio: "16 / 9" }}>
          <CameraBackground cameraId={cameraId} snapshotUrl={snapshotUrl} proxyBase={proxyBase} />
          <svg
            ref={svgRef}
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            className={`absolute inset-0 h-full w-full ${drawing || drawingLine ? "cursor-crosshair" : ""}`}
            onClick={(e) => {
              const p = pointFromEvent(e);
              if (!p) return;
              if (drawingLine) {
                if (drawingLine.length === 0) { setDrawingLine([p]); return; }
                updateAdv({ ...adv, lines: [...adv.lines, { name: `Linia ${adv.lines.length + 1}`, a: drawingLine[0], b: p, direction: "both" }] });
                setDrawingLine(null);
                return;
              }
              if (drawing) setDrawing([...drawing, p]);
            }}
            onDoubleClick={() => drawing && finishDrawing()}
          >
            {zones.map((z, i) => (
              <polygon
                key={i}
                points={poly(z.points)}
                fill={ZONE_COLORS[i % ZONE_COLORS.length]}
                fillOpacity={0.25}
                stroke={ZONE_COLORS[i % ZONE_COLORS.length]}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {adv.lines.map((l, i) => (
              <g key={`l${i}`}>
                <line x1={l.a[0]} y1={l.a[1]} x2={l.b[0]} y2={l.b[1]} stroke={LINE_COLOR} strokeWidth={3} vectorEffect="non-scaling-stroke" />
                {lineArrows(l.a, l.b, l.direction).map((ar, j) => (
                  <g key={j}>
                    <line x1={ar.mid[0]} y1={ar.mid[1]} x2={ar.tip[0]} y2={ar.tip[1]} stroke={LINE_COLOR} strokeWidth={2} vectorEffect="non-scaling-stroke" />
                    <polygon points={poly(ar.head)} fill={LINE_COLOR} />
                  </g>
                ))}
              </g>
            ))}
            {drawingLine?.length === 1 && <circle cx={drawingLine[0][0]} cy={drawingLine[0][1]} r={0.008} fill={LINE_COLOR} />}
            {drawing && drawing.length > 0 && (
              <>
                <polyline points={poly(drawing)} fill="none" stroke="#fff" strokeWidth={2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
                {drawing.map(([x, y], i) => (
                  <circle key={i} cx={x} cy={y} r={0.008} fill="#fff" />
                ))}
              </>
            )}
          </svg>
          {zones.map((z, i) => {
            const [x, y] = z.points[0];
            return (
              <span
                key={i}
                className="pointer-events-none absolute rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white"
                style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
              >
                {z.name}
              </span>
            );
          })}
          {adv.lines.map((l, i) => (
            <span key={`ln${i}`} className="pointer-events-none absolute rounded bg-yellow-400/90 px-1.5 py-0.5 text-[11px] text-black"
              style={{ left: `${l.a[0] * 100}%`, top: `${l.a[1] * 100}%` }}>
              {l.name}
            </span>
          ))}
          {drawingLine && (
            <div className="absolute left-2 top-2 rounded bg-black/75 px-2 py-1 text-xs text-white">
              Click pe primul capăt al liniei, apoi pe al doilea · Esc = renunță
            </div>
          )}
          {drawing && (
            <div className="absolute left-2 top-2 rounded bg-black/75 px-2 py-1 text-xs text-white">
              Click = punct nou · dublu-click sau Enter = gata · Backspace = șterge punctul · Esc = renunță
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {drawing ? (
            <>
              <Button type="button" onClick={finishDrawing} disabled={drawing.length < 3}>
                Gata zona ({drawing.length} puncte)
              </Button>
              <Button type="button" variant="outline" onClick={() => setDrawing(null)}>Renunță</Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => { setDrawingLine(null); setDrawing([]); }}>+ Desenează zonă</Button>
              <Button type="button" variant="outline" onClick={() => setDrawingLine(drawingLine ? null : [])}>
                {drawingLine ? "Renunță la linie" : "+ Desenează linie"}
              </Button>
            </>
          )}
          {zones.length > 0 && !drawing && (
            <Button type="button" variant="ghost" onClick={() => updateZones([])}>Șterge toate zonele</Button>
          )}
        </div>

        {zones.length > 0 && (
          <ul className="space-y-2">
            {zones.map((z, i) => (
              <li key={i} className="flex items-center gap-2">
                <span className="h-3 w-3 rounded-sm" style={{ background: ZONE_COLORS[i % ZONE_COLORS.length] }} />
                <Input
                  className="max-w-xs"
                  value={z.name}
                  onChange={(e) => updateZones(zones.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                />
                <span className="text-xs text-muted-foreground">{z.points.length} puncte</span>
                <Button type="button" variant="ghost" size="sm" onClick={() => updateZones(zones.filter((_, j) => j !== i))}>
                  Șterge
                </Button>
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-3 rounded border p-3 text-sm">
          <div className="font-medium">Ce dă alertă</div>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={adv.intrusion} onChange={(e) => updateAdv({ ...adv, intrusion: e.target.checked })} />
            Intruziune: orice persoană / vehicul în zone (alerta obișnuită)
          </label>
          <label className="flex flex-wrap items-center gap-2">
            <input type="checkbox" checked={!!adv.loiter} onChange={(e) => updateAdv({ ...adv, loiter: e.target.checked ? { seconds: 30 } : null })} />
            Staționare suspectă: stă în zonă mai mult de
            <Input type="number" className="w-20 h-8" disabled={!adv.loiter} value={adv.loiter?.seconds ?? 30}
              onChange={(e) => updateAdv({ ...adv, loiter: { seconds: Number(e.target.value) } })} /> s
          </label>
          <label className="flex flex-wrap items-center gap-2">
            <input type="checkbox" checked={!!adv.abandoned} onChange={(e) => updateAdv({ ...adv, abandoned: e.target.checked ? { seconds: 60 } : null })} />
            Obiect abandonat (rucsac, geantă, valiză) lăsat fără nimeni lângă el mai mult de
            <Input type="number" className="w-20 h-8" disabled={!adv.abandoned} value={adv.abandoned?.seconds ?? 60}
              onChange={(e) => updateAdv({ ...adv, abandoned: { seconds: Number(e.target.value) } })} /> s
          </label>
          <div className="space-y-2">
            <div>Linii de trecere {adv.lines.length === 0 && <span className="text-muted-foreground">(niciuna: „+ Desenează linie”)</span>}</div>
            {adv.lines.map((l, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <span className="h-3 w-3 rounded-sm" style={{ background: LINE_COLOR }} />
                <Input className="max-w-[12rem] h-8" value={l.name}
                  onChange={(e) => updateAdv({ ...adv, lines: adv.lines.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                <select className="h-8 rounded-md border border-input bg-background px-2" value={l.direction}
                  onChange={(e) => updateAdv({ ...adv, lines: adv.lines.map((x, j) => (j === i ? { ...x, direction: e.target.value as LineDirection } : x)) })}>
                  <option value="both">ambele sensuri</option>
                  <option value="forward">doar în sensul săgeții</option>
                  <option value="backward">doar în sens invers săgeții</option>
                </select>
                <Button type="button" variant="ghost" size="sm" onClick={() => updateAdv({ ...adv, lines: adv.lines.filter((_, j) => j !== i) })}>
                  Șterge
                </Button>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Staționarea, liniile și obiectele abandonate urmăresc obiectele în timp (de 2 ori pe secundă cât e mișcare),
            deci folosesc ceva mai mult serverul AI decât alerta obișnuită.
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-medium text-sm">Program de armare {schedule.length === 0 && <span className="text-muted-foreground font-normal">(armat mereu)</span>}</div>
            <label className="flex items-center gap-1.5 text-xs w-full order-last">
              <input type="checkbox" checked={followPanel} onChange={(e) => { setFollowPanel(e.target.checked); setDirty(true); }} />
              Urmează centrala de alarmă: alerte AI doar când obiectivul e armat (personalul dezarmează când e pe obiectiv)
            </label>
            <div className="flex gap-2">
              <Button type="button" variant="outline" size="sm"
                onClick={() => updateSchedule([...schedule, { days: [1, 2, 3, 4, 5, 6, 7], start: "18:00", end: "07:00" }])}>
                + Noaptea, zilnic
              </Button>
              <Button type="button" variant="outline" size="sm"
                onClick={() => updateSchedule([...schedule, { days: [6, 7], start: "00:00", end: "00:00" }])}>
                + Weekend, toată ziua
              </Button>
              <Button type="button" variant="outline" size="sm"
                onClick={() => updateSchedule([...schedule, { days: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" }])}>
                + Interval
              </Button>
            </div>
          </div>
          {schedule.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded border p-2">
              <div className="flex gap-1">
                {DAY_LABELS.map((d, idx) => {
                  const day = idx + 1;
                  const on = r.days.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => updateSchedule(schedule.map((x, j) => j === i
                        ? { ...x, days: on ? x.days.filter(v => v !== day) : [...x.days, day].sort() }
                        : x))}
                      className={`h-7 w-8 rounded text-xs border ${on ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
              <Input type="time" className="w-28" value={r.start}
                onChange={(e) => updateSchedule(schedule.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} />
              <span className="text-sm">–</span>
              <Input type="time" className="w-28" value={r.end}
                onChange={(e) => updateSchedule(schedule.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} />
              <span className="text-xs text-muted-foreground">
                {r.start === r.end ? "toată ziua" : r.end < r.start ? "trece peste miezul nopții" : ""}
              </span>
              <Button type="button" variant="ghost" size="sm" onClick={() => updateSchedule(schedule.filter((_, j) => j !== i))}>
                Șterge
              </Button>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <Button type="button" onClick={save} disabled={saving || !dirty || drawing !== null || drawingLine !== null}>
            {saving ? "Se salvează…" : "Salvează regulile"}
          </Button>
          {message && <span className={`text-sm ${message.ok ? "text-green-500" : "text-red-500"}`}>{message.text}</span>}
        </div>
      </CardContent>
    </Card>
  );
}

function CameraBackground({ cameraId, snapshotUrl, proxyBase }: { cameraId: string; snapshotUrl: string | null; proxyBase: string }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [libReady, setLibReady] = useState(false);
  const [live, setLive] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!libReady || !video || !window.mpegts?.isSupported()) return;
    let host = `${window.location.hostname}:4011`;
    if (proxyBase) { try { host = new URL(proxyBase).host; } catch {} }
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    let player: ReturnType<NonNullable<typeof window.mpegts>["createPlayer"]> | null = null;
    try {
      player = window.mpegts.createPlayer(
        { type: "mpegts", isLive: true, url: `${scheme}://${host}/ws/${encodeURIComponent(cameraId)}` },
        { enableWorker: true, enableStashBuffer: false, liveBufferLatencyChasing: true },
      );
      player.attachMediaElement(video);
      player.load();
      player.play().catch(() => {});
    } catch {}
    return () => { try { player?.destroy(); } catch {} };
  }, [libReady, cameraId, proxyBase]);

  return (
    <>
      <Script src="/vendor/mpegts.min.js" strategy="afterInteractive" onReady={() => setLibReady(true)} onLoad={() => setLibReady(true)} />
      {snapshotUrl && !live && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={snapshotUrl} alt="" className="absolute inset-0 h-full w-full object-fill" />
      )}
      <video
        ref={videoRef}
        muted
        playsInline
        autoPlay
        onCanPlay={() => setLive(true)}
        className="absolute inset-0 h-full w-full"
        style={{ objectFit: "fill", visibility: live ? "visible" : "hidden" }}
      />
      {!live && !snapshotUrl && (
        <div className="absolute inset-0 flex items-center justify-center text-sm text-neutral-400">
          Se încarcă imaginea camerei… (poți desena zonele și fără ea)
        </div>
      )}
    </>
  );
}

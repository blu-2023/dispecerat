"use client";

import { SECTOR_BADGE, sectorLabel } from "@/lib/sectors";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Phone, Check, Timer } from "lucide-react";
import { fmtDuration, type ProcedureLog, type LogEntry } from "@/lib/procedures";

type Contact = { id: string; role: string; roleLabel: string; name: string; phone: string; notes: string | null; site: boolean };
type View = {
  procedure: ProcedureLog;
  sector?: string;
  done: Record<string, LogEntry>;
  contacts: Contact[];
  createdAt: string;
  ackAt: string | null;
  ackBy: string | null;
  handledAt: string | null;
  status: string;
  now: string;
};

const secs = (a: string, b: number) => Math.max(0, Math.round((b - new Date(a).getTime()) / 1000));

/**
 * The procedure for one alert: "Preiau" (starts the reaction clock), the
 * steps to tick, the phones to call (each call is logged), and the time
 * since the alert against the procedure's targets.
 */
export default function ProcedurePanel({ detectionId, dark = true }: { detectionId: string; dark?: boolean }) {
  const [v, setV] = useState<View | null>(null);
  const [skew, setSkew] = useState(0); // server clock - local clock
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = useCallback((data: View) => {
    setV(data);
    setSkew(new Date(data.now).getTime() - Date.now());
  }, []);

  const reload = useCallback(() => {
    fetch(`/api/detections/${encodeURIComponent(detectionId)}/procedure`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d) apply(d); })
      .catch(() => {});
  }, [detectionId, apply]);
  useEffect(() => {
    const t = setTimeout(reload, 0);
    return () => clearTimeout(t);
  }, [reload]);

  const closed = !!v?.handledAt;
  useEffect(() => {
    if (closed) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [closed]);

  async function act(body: Record<string, unknown>) {
    setBusy(true); setError(null);
    try {
      const r = await fetch(`/api/detections/${encodeURIComponent(detectionId)}/procedure`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) throw new Error(d?.error || `eroare ${r.status}`);
      apply(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : "nu s-a salvat");
    } finally {
      setBusy(false);
    }
  }

  if (!v) return null;
  const p = v.procedure;
  const serverNow = now + skew;
  const elapsed = v.handledAt ? secs(v.createdAt, new Date(v.handledAt).getTime()) : secs(v.createdAt, serverNow);
  const ackS = v.ackAt ? secs(v.createdAt, new Date(v.ackAt).getTime()) : null;
  const ackLate = p.ackTargetS > 0 && (ackS ?? elapsed) > p.ackTargetS;
  const closeLate = p.closeTargetS > 0 && elapsed > p.closeTargetS;
  const muted = dark ? "text-red-200/80" : "text-muted-foreground";
  const box = dark ? "border-red-800/70 bg-black/20" : "border-border bg-muted/30";
  const byRole = (role?: string | null) => (role ? v.contacts.filter(c => c.role === role) : []);
  const doneCount = Object.keys(v.done).length;

  const callButton = (c: Contact) => (
    <a
      key={c.id}
      href={`tel:${c.phone.replace(/[^\d+]/g, "")}`}
      onClick={() => act({ action: "call", contactId: c.id })}
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] ${dark ? "border-red-700 hover:bg-red-900/60 text-white" : "hover:bg-muted"}`}
      title={c.notes ?? undefined}
    >
      <Phone className="w-3 h-3" /> {c.name} <span className="font-mono">{c.phone}</span>
    </a>
  );

  return (
    <div className={`rounded border p-2 space-y-2 text-xs ${box}`} onClick={e => e.stopPropagation()}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold">
          <Timer className="w-3.5 h-3.5" />
          <span className={`font-mono ${closeLate && !v.handledAt ? "text-red-400" : ""}`}>{fmtDuration(elapsed)}</span>
          <span className={`font-normal ${muted}`}>{v.handledAt ? "până la decizie" : "de la alertă"}</span>
        </div>
        {v.ackAt ? (
          <span className={`rounded px-1.5 py-0.5 ${ackLate ? "bg-red-700 text-white" : "bg-green-700 text-white"}`}>
            preluat în {fmtDuration(ackS)}{v.ackBy ? ` · ${v.ackBy}` : ""}
          </span>
        ) : (
          <button
            type="button" disabled={busy} onClick={() => act({ action: "ack" })}
            className={`rounded px-2 py-1 font-bold ${ackLate ? "bg-red-600 animate-pulse" : "bg-blue-600"} text-white hover:opacity-90 disabled:opacity-50`}
          >
            Preiau
          </button>
        )}
      </div>

      {p.steps.length ? (
        <div>
          <div className={`mb-1 ${muted}`}>
            {v.sector && <span className={`mr-1.5 rounded px-1.5 py-0.5 text-[11px] font-medium ${SECTOR_BADGE[v.sector] ?? ""}`}>{sectorLabel(v.sector, true)}</span>}
            Procedură: <span className="font-semibold">{p.name}</span> ({doneCount}/{p.steps.length})
          </div>
          <ol className="space-y-1">
            {p.steps.map((s, i) => {
              const d = v.done[String(i)];
              return (
                <li key={i} className="flex gap-1.5 items-start">
                  <button
                    type="button" disabled={busy || closed}
                    onClick={() => act({ action: d ? "undo" : "step", step: i })}
                    className={`mt-0.5 w-4 h-4 flex-shrink-0 rounded border flex items-center justify-center ${d ? "bg-green-600 border-green-500" : dark ? "border-red-600" : "border-input"}`}
                    aria-label={d ? "debifează" : "bifează"}
                  >
                    {d && <Check className="w-3 h-3 text-white" />}
                  </button>
                  <div className="min-w-0">
                    <div className={d ? "line-through opacity-70" : ""}>{i + 1}. {s.text}</div>
                    {d && <div className={`text-[10px] ${muted}`}>{new Date(d.at).toLocaleTimeString("ro-RO")}{d.by ? ` · ${d.by}` : ""}</div>}
                    {!d && byRole(s.contactRole).length > 0 && (
                      <div className="mt-0.5 flex flex-wrap gap-1">{byRole(s.contactRole).map(callButton)}</div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ) : (
        <div className={muted}>
          Nicio procedură pentru acest tip de alertă. <Link href="/procedures" className="underline">Adaugă</Link>
        </div>
      )}

      <CrewDispatch detectionId={detectionId} dark={dark} onChange={reload} />

      {v.contacts.length > 0 && (
        <details>
          <summary className={`cursor-pointer ${muted}`}>Telefoane ({v.contacts.length})</summary>
          <div className="mt-1 space-y-1">
            {v.contacts.map(c => (
              <div key={c.id} className="flex items-center gap-1.5">
                <span className={`w-28 flex-shrink-0 truncate ${muted}`}>{c.roleLabel}</span>
                {callButton(c)}
              </div>
            ))}
          </div>
        </details>
      )}
      {error && <div className="text-red-400">{error}</div>}
    </div>
  );
}

type Match = { procedure: { name: string; steps: { text: string }[] } | null; contacts: Omit<Contact, "roleLabel" | "site">[] };

/** Read-only procedure for camera health problems (offline / tamper), which have no saved alert. */
export function HealthProcedure({ cameraId, type }: { cameraId: string; type: string }) {
  const [m, setM] = useState<Match | null>(null);
  useEffect(() => {
    let off = false;
    fetch(`/api/procedures/match?${new URLSearchParams({ cameraId, type })}`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!off) setM(d); })
      .catch(() => {});
    return () => { off = true; };
  }, [cameraId, type]);
  if (!m?.procedure) return null;
  return (
    <details className="mt-1.5 text-[11px] text-neutral-200">
      <summary className="cursor-pointer">Procedură: {m.procedure.name}</summary>
      <ol className="mt-1 list-decimal pl-4 space-y-0.5">
        {m.procedure.steps.map((s, i) => <li key={i}>{s.text}</li>)}
      </ol>
      {m.contacts.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {m.contacts.map(c => (
            <a key={c.id} href={`tel:${c.phone.replace(/[^\d+]/g, "")}`} className="rounded border border-neutral-600 px-1.5 py-0.5">
              {c.name} <span className="font-mono">{c.phone}</span>
            </a>
          ))}
        </div>
      )}
    </details>
  );
}

type Ranked = { id: string; name: string; status: string; distanceKm: number | null; etaMin: number | null; stale: boolean };
type AlertDispatch = { id: string; crew: string; createdAt: string; acceptedAt: string | null; arrivedAt: string | null; closedAt: string | null; etaMin: number | null; cancelled: boolean };

/** "Trimite echipaj": nearest available crews for the alert's site, and the crews already sent. */
function CrewDispatch({ detectionId, dark, onChange }: { detectionId: string; dark: boolean; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ crews: Ranked[]; dispatches: AlertDispatch[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(() => {
    setNow(Date.now());
    fetch(`/api/crews/rank?detectionId=${encodeURIComponent(detectionId)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d) setData(d); })
      .catch(() => {});
  }, [detectionId]);
  useEffect(() => {
    const t = setTimeout(load, 0);
    const i = setInterval(load, 15000);
    return () => { clearTimeout(t); clearInterval(i); };
  }, [load]);

  async function send(crewId: string) {
    setBusy(true); setError(null);
    const r = await fetch("/api/dispatches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ crewId, detectionId }) });
    const out = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setError(out.error || "eroare"); return; }
    setOpen(false);
    load();
    onChange();
  }

  if (!data || (!data.crews.length && !data.dispatches.length)) return null;
  const muted = dark ? "text-red-200/80" : "text-muted-foreground";
  const btn = dark ? "border-red-700 hover:bg-red-900/60" : "hover:bg-muted";
  const mins = (a: string, b?: string | null) => Math.max(0, Math.round(((b ? new Date(b).getTime() : now) - new Date(a).getTime()) / 60000));

  return (
    <div className="space-y-1">
      {data.dispatches.map(d => (
        <div key={d.id} className="flex items-center gap-1.5">
          <span className="font-semibold">🚓 {d.crew}</span>
          <span className={muted}>
            {d.cancelled ? "anulat" : d.closedAt ? "terminat" : d.arrivedAt ? `ajuns după ${mins(d.createdAt, d.arrivedAt)} min` : d.acceptedAt ? `pe drum · ${mins(d.createdAt)} min` : `trimis acum ${mins(d.createdAt)} min`}
            {!d.arrivedAt && !d.closedAt && d.etaMin != null ? ` · estimat ${d.etaMin} min` : ""}
          </span>
        </div>
      ))}
      <button type="button" onClick={() => setOpen(o => !o)} className={`rounded border px-2 py-0.5 ${btn}`}>
        {open ? "Închide lista" : data.dispatches.length ? "Trimite încă un echipaj" : "Trimite echipaj"}
      </button>
      {open && (
        <div className="space-y-1">
          {data.crews.map(c => (
            <div key={c.id} className="flex items-center justify-between gap-2">
              <span>
                {c.name}{" "}
                <span className={muted}>
                  {c.status === "AVAILABLE" ? "" : "ocupat · "}
                  {c.distanceKm != null ? `${c.distanceKm} km · ~${c.etaMin} min` : "fără poziție"}{c.stale && c.distanceKm != null ? " (poziție veche)" : ""}
                </span>
              </span>
              <button type="button" disabled={busy || c.status !== "AVAILABLE"} onClick={() => send(c.id)}
                className={`rounded border px-2 py-0.5 disabled:opacity-40 ${btn}`}>Trimite</button>
            </div>
          ))}
          {!data.crews.length && <div className={muted}>Niciun echipaj în tură.</div>}
          <Link href="/crews" className={`underline ${muted}`}>harta echipajelor</Link>
        </div>
      )}
      {error && <div className="text-red-400">{error}</div>}
    </div>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { CONTACT_ROLES, EVENT_TYPES, type ProcedureStep } from "@/lib/procedures";
import { SECTORS } from "@/lib/sectors";

type SiteOption = { id: string; label: string };
const input = "h-9 rounded-md border border-input bg-background px-2 text-sm";

async function send(url: string, method: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || `eroare ${r.status}`);
  return out;
}

/** Adds the standard procedures of one sector (gas or photovoltaic). */
export function AddDefaults({ sector, label }: { sector: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await send("/api/procedures", "POST", { defaults: true, sector }); router.refresh(); } finally { setBusy(false); }
    }}>
      {label}
    </Button>
  );
}

type ProcedureValue = {
  id?: string; name: string; siteId: string | null; sector: string | null; triggers: string[]; steps: ProcedureStep[];
  ackTargetS: number; closeTargetS: number; active: boolean;
};
const EMPTY: ProcedureValue = { name: "", siteId: null, sector: null, triggers: ["person"], steps: [{ text: "" }], ackTargetS: 60, closeTargetS: 600, active: true };

export function ProcedureEditor({ sites, initial }: { sites: SiteOption[]; initial?: ProcedureValue }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<ProcedureValue>(initial ?? EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return initial
      ? <button className="text-xs text-blue-600 hover:underline" onClick={() => setOpen(true)}>modifică</button>
      : <Button variant="outline" onClick={() => setOpen(true)}>+ Procedură nouă</Button>;
  }

  const setStep = (i: number, s: Partial<ProcedureStep>) => setV({ ...v, steps: v.steps.map((x, j) => (j === i ? { ...x, ...s } : x)) });
  const toggle = (t: string) => {
    if (t === "*") { setV({ ...v, triggers: v.triggers.includes("*") ? [] : ["*"] }); return; }
    const list = v.triggers.filter(x => x !== "*");
    setV({ ...v, triggers: list.includes(t) ? list.filter(x => x !== t) : [...list, t] });
  };

  async function save() {
    setBusy(true); setError(null);
    try {
      await send(initial?.id ? `/api/procedures/${initial.id}` : "/api/procedures", initial?.id ? "PATCH" : "POST", v);
      setOpen(false);
      if (!initial) setV(EMPTY);
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "eroare"); } finally { setBusy(false); }
  }

  async function remove() {
    if (!initial?.id) return;
    setBusy(true);
    try { await send(`/api/procedures/${initial.id}`, "DELETE"); router.refresh(); } finally { setBusy(false); }
  }

  return (
    <div className="w-full rounded border p-3 space-y-3 bg-muted/20 text-sm">
      <div className="flex flex-wrap gap-2">
        <input className={`${input} flex-1 min-w-48`} placeholder="Nume procedură" value={v.name} onChange={e => setV({ ...v, name: e.target.value })} />
        <select className={input} value={v.sector ?? ""} onChange={e => setV({ ...v, sector: e.target.value || null })} aria-label="Sector">
          <option value="">Toate sectoarele</option>
          {SECTORS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <select className={input} value={v.siteId ?? ""} onChange={e => setV({ ...v, siteId: e.target.value || null })}>
          <option value="">Toate obiectivele</option>
          {sites.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </div>
      <div>
        <div className="text-xs text-muted-foreground mb-1">Se aplică la</div>
        <div className="flex flex-wrap gap-1.5">
          {[{ key: "*", label: "Orice alertă" }, ...EVENT_TYPES].map(t => (
            <button key={t.key} type="button" onClick={() => toggle(t.key)}
              className={`rounded border px-2 py-0.5 text-xs ${v.triggers.includes(t.key) ? "bg-blue-600 text-white border-blue-600" : ""}`}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-1.5">
        <div className="text-xs text-muted-foreground">Pași</div>
        {v.steps.map((s, i) => (
          <div key={i} className="flex gap-1.5">
            <span className="w-5 pt-2 text-xs text-muted-foreground">{i + 1}.</span>
            <input className={`${input} flex-1`} value={s.text} onChange={e => setStep(i, { text: e.target.value })} placeholder="Ce face dispecerul" />
            <select className={`${input} w-40`} value={s.contactRole ?? ""} onChange={e => setStep(i, { contactRole: e.target.value || null })}>
              <option value="">fără telefon</option>
              {CONTACT_ROLES.map(r => <option key={r.key} value={r.key}>☎ {r.label}</option>)}
            </select>
            <button type="button" className="text-xs text-red-500 px-1" onClick={() => setV({ ...v, steps: v.steps.filter((_, j) => j !== i) })}>✕</button>
          </div>
        ))}
        <button type="button" className="text-xs text-blue-600 hover:underline" onClick={() => setV({ ...v, steps: [...v.steps, { text: "" }] })}>+ pas</button>
      </div>
      <div className="flex flex-wrap gap-3 items-center text-xs">
        <label className="flex items-center gap-1">preluare în max.
          <input type="number" min={0} className={`${input} w-20`} value={v.ackTargetS} onChange={e => setV({ ...v, ackTargetS: Number(e.target.value) })} /> s
        </label>
        <label className="flex items-center gap-1">rezolvare în max.
          <input type="number" min={0} className={`${input} w-20`} value={Math.round(v.closeTargetS / 60)} onChange={e => setV({ ...v, closeTargetS: Number(e.target.value) * 60 })} /> min
        </label>
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={v.active} onChange={e => setV({ ...v, active: e.target.checked })} /> activă
        </label>
      </div>
      {error && <div className="text-red-600 text-xs">{error}</div>}
      <div className="flex gap-2">
        <Button size="sm" onClick={save} disabled={busy}>Salvează</Button>
        <Button size="sm" variant="outline" onClick={() => { setOpen(false); setV(initial ?? EMPTY); }}>Renunță</Button>
        {initial?.id && <Button size="sm" variant="outline" className="ml-auto text-red-600" onClick={remove} disabled={busy}>Șterge</Button>}
      </div>
    </div>
  );
}

type ContactValue = { id?: string; role: string; name: string; phone: string; siteId: string | null; notes: string; position: number };
const EMPTY_CONTACT: ContactValue = { role: "POLITIE", name: "", phone: "", siteId: null, notes: "", position: 0 };

export function ContactEditor({ sites, initial }: { sites: SiteOption[]; initial?: ContactValue }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<ContactValue>(initial ?? EMPTY_CONTACT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return initial
      ? <button className="text-xs text-blue-600 hover:underline" onClick={() => setOpen(true)}>modifică</button>
      : <Button variant="outline" size="sm" onClick={() => setOpen(true)}>+ Telefon</Button>;
  }

  async function save() {
    setBusy(true); setError(null);
    try {
      await send(initial?.id ? `/api/emergency-contacts/${initial.id}` : "/api/emergency-contacts", initial?.id ? "PATCH" : "POST", v);
      setOpen(false);
      if (!initial) setV(EMPTY_CONTACT);
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "eroare"); } finally { setBusy(false); }
  }

  return (
    <div className="rounded border p-2 space-y-2 bg-muted/20 text-left">
      <div className="flex flex-wrap gap-1.5">
        <select className={input} value={v.role} onChange={e => setV({ ...v, role: e.target.value })}>
          {CONTACT_ROLES.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
        </select>
        <input className={`${input} flex-1 min-w-32`} placeholder="Nume" value={v.name} onChange={e => setV({ ...v, name: e.target.value })} />
        <input className={`${input} w-36 font-mono`} placeholder="Telefon" value={v.phone} onChange={e => setV({ ...v, phone: e.target.value })} />
      </div>
      <div className="flex flex-wrap gap-1.5">
        <select className={input} value={v.siteId ?? ""} onChange={e => setV({ ...v, siteId: e.target.value || null })}>
          <option value="">Toate obiectivele</option>
          {sites.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <input className={`${input} flex-1`} placeholder="Notă (program, interior…)" value={v.notes} onChange={e => setV({ ...v, notes: e.target.value })} />
        <input type="number" className={`${input} w-16`} title="ordine" value={v.position} onChange={e => setV({ ...v, position: Number(e.target.value) })} />
      </div>
      {error && <div className="text-red-600 text-xs">{error}</div>}
      <div className="flex gap-2">
        <Button size="sm" onClick={save} disabled={busy}>Salvează</Button>
        <Button size="sm" variant="outline" onClick={() => { setOpen(false); setV(initial ?? EMPTY_CONTACT); }}>Renunță</Button>
        {initial?.id && (
          <Button size="sm" variant="outline" className="ml-auto text-red-600" disabled={busy}
            onClick={async () => { setBusy(true); try { await send(`/api/emergency-contacts/${initial.id}`, "DELETE"); router.refresh(); } finally { setBusy(false); } }}>
            Șterge
          </Button>
        )}
      </div>
    </div>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function HandoverForm() {
  const router = useRouter();
  const [incomingName, setIncoming] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    setBusy(true); setErr(null);
    const r = await fetch("/api/shift", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ incomingName, notes }),
    });
    const out = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(out.error || "eroare"); return; }
    router.push(`/shift/${out.id}`);
  }

  return (
    <div className="rounded-lg border p-3 space-y-2">
      <h3 className="font-semibold">Predă tura</h3>
      <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={4}
        placeholder="Observații pentru tura următoare: ce s-a întâmplat, ce e de urmărit, chei, patrule, defecte…"
        className="w-full rounded-md border border-input bg-background p-2 text-sm" />
      <div className="flex flex-wrap gap-2 items-center">
        <Input className="max-w-xs" value={incomingName} onChange={e => setIncoming(e.target.value)} placeholder="Predat către (nume dispecer)" />
        <Button onClick={submit} disabled={busy}>{busy ? "Se salvează…" : "Predă tura și generează raportul"}</Button>
        {err && <span className="text-sm text-red-600">{err}</span>}
      </div>
    </div>
  );
}

export function ShiftChangesForm({ initial }: { initial: string }) {
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [msg, setMsg] = useState<string | null>(null);
  async function save() {
    const r = await fetch("/api/shift/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shiftChanges: value }),
    });
    const out = await r.json().catch(() => ({}));
    setMsg(r.ok ? "salvat" : out.error || "eroare");
    if (r.ok) { setValue(out.shiftChanges); router.refresh(); }
  }
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">Schimburi de tură:</span>
      <Input className="w-36 h-8" value={value} onChange={e => setValue(e.target.value)} placeholder="07:00, 19:00" />
      <Button size="sm" variant="outline" onClick={save}>Salvează</Button>
      {msg && <span className="text-xs text-muted-foreground">{msg}</span>}
    </div>
  );
}

export function ShiftActions({ id }: { id: string }) {
  const [to, setTo] = useState("");
  const [state, setState] = useState<string | null>(null);
  async function send() {
    setState("se trimite…");
    const r = await fetch(`/api/shift/${id}/email`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to }),
    });
    const out = await r.json().catch(() => ({}));
    setState(r.ok ? `trimis la ${out.to}` : out.error || "eroare");
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <button onClick={() => window.print()} className="rounded bg-black px-3 py-1.5 font-medium text-white">Salvează PDF / Printează</button>
      <input value={to} onChange={e => setTo(e.target.value)} placeholder="email (gol = destinatarii raportului zilnic)"
        className="w-72 rounded border px-2 py-1.5" />
      <button onClick={send} className="rounded border px-3 py-1.5">Trimite pe email</button>
      {state && <span>{state}</span>}
    </div>
  );
}

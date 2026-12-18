"use client";

import { useState } from "react";

export function KpiActions({ month, canSend }: { month: string; canSend: boolean }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true); setMsg(null);
    const r = await fetch(`/api/reports/monthly?month=${month}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const out = await r.json().catch(() => ({}));
    setBusy(false);
    const res = out.results?.[0];
    setMsg(r.ok && res?.sent ? "trimis" : res?.reason || out.error || "eroare");
  }
  return (
    <>
      <button onClick={() => window.print()} className="h-9 rounded-md border px-3">Salvează PDF</button>
      {canSend && <button onClick={send} disabled={busy} className="h-9 rounded-md border px-3">{busy ? "…" : "Trimite pe e-mail"}</button>}
      {msg && <span className="text-xs text-muted-foreground">{msg}</span>}
    </>
  );
}

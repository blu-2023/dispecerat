"use client";

import { useState } from "react";

/** Sends yesterday's daily report now, to the recipients set in Setări (admins only). */
export default function SendDailyReport() {
  const [state, setState] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    setState(null);
    try {
      const r = await fetch("/api/reports/daily", { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setState(d.error || `eroare ${r.status}`);
      else {
        const res = d.results?.[0];
        setState(res?.sent ? `Trimis (${res.total} evenimente ieri).` : res?.reason || "netrimis");
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="inline-flex items-center gap-2">
      <button onClick={send} disabled={busy} className="rounded border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50">
        {busy ? "Se trimite…" : "Trimite raportul zilnic (ieri)"}
      </button>
      {state && <span className="text-xs text-muted-foreground">{state}</span>}
    </span>
  );
}

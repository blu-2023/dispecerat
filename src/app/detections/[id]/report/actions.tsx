"use client";

import { useEffect, useState } from "react";

export default function ReportActions({ detectionId, clipUrl }: { detectionId: string; clipUrl: string | null }) {
  const [to, setTo] = useState("");
  const [state, setState] = useState<{ ok: boolean; text: string } | null>(null);
  const [sending, setSending] = useState(false);

  async function send() {
    setSending(true);
    setState(null);
    try {
      const r = await fetch(`/api/detections/${detectionId}/email`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to }),
      });
      const d = await r.json().catch(() => ({}));
      setState(r.ok ? { ok: true, text: "Trimis." } : { ok: false, text: d.error || "eroare" });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <button onClick={() => window.print()} className="rounded bg-black px-3 py-1.5 font-medium text-white">
        Salvează PDF / Printează
      </button>
      {clipUrl && (
        <a href={`${clipUrl}?download=1`} className="rounded border px-3 py-1.5">Descarcă clip</a>
      )}
      <input
        value={to}
        onChange={(e) => setTo(e.target.value)}
        placeholder="email@client.ro"
        className="w-48 rounded border px-2 py-1.5"
      />
      <button onClick={send} disabled={sending || !to} className="rounded border px-3 py-1.5 disabled:opacity-50">
        {sending ? "Se trimite…" : "Trimite pe email"}
      </button>
      {state && <span className={state.ok ? "text-green-700" : "text-red-700"}>{state.text}</span>}
    </div>
  );
}

/** Plays the clip; while the worker is still recording it (202), retries. */
export function ClipPlayer({ clipUrl }: { clipUrl: string | null }) {
  const [state, setState] = useState<"checking" | "ready" | "recording" | "missing">(clipUrl ? "checking" : "missing");

  useEffect(() => {
    if (!clipUrl) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      try {
        const r = await fetch(clipUrl!, { method: "GET", headers: { Range: "bytes=0-0" } });
        if (stop) return;
        if (r.status === 202) { setState("recording"); timer = setTimeout(check, 5000); return; }
        setState(r.ok ? "ready" : "missing");
      } catch {
        if (!stop) setState("missing");
      }
    }
    check();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [clipUrl]);

  if (state === "ready") return <video src={clipUrl!} controls className="w-full rounded border bg-black" />;
  if (state === "recording") return <p className="text-sm text-gray-600">Clipul se înregistrează (30 s)… se încarcă automat.</p>;
  if (state === "checking") return <p className="text-sm text-gray-600">Se verifică clipul…</p>;
  return <p className="text-sm text-gray-600">Fără clip pentru acest eveniment.</p>;
}

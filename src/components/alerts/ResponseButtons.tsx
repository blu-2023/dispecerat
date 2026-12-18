"use client";

import { useState } from "react";
import { Crosshair, Megaphone, Square } from "lucide-react";

// The dispatcher's buttons on an alert: play the talk-down warning, send the
// linked PTZ to the target, stop following. Only what the camera has set up.
export default function ResponseButtons({ cameraId, actions }: { cameraId: string; actions?: string | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  let cfg: { ptz?: unknown; talkdown?: { mode?: string } } = {};
  try { cfg = actions ? JSON.parse(actions) : {}; } catch {}
  const hasPtz = !!cfg.ptz;
  const hasTalk = !!cfg.talkdown && cfg.talkdown.mode !== "off";
  if (!hasPtz && !hasTalk) return null;

  async function run(action: string) {
    setBusy(action);
    setMsg(null);
    try {
      const r = await fetch(`/api/cameras/${cameraId}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const out = await r.json().catch(() => ({}));
      setMsg({ ok: !!out.ok, text: out.message || out.error || `eroare ${r.status}` });
    } catch {
      setMsg({ ok: false, text: "fără conexiune" });
    } finally {
      setBusy(null);
    }
  }

  const btn = "inline-flex items-center gap-1 rounded border border-red-400/60 px-2 py-1 text-xs text-white hover:bg-red-800 disabled:opacity-50";
  return (
    <div className="mt-2 space-y-1">
      <div className="flex flex-wrap gap-1.5">
        {hasTalk && (
          <button className={btn} disabled={!!busy} onClick={() => run("talkdown")}>
            <Megaphone className="w-3.5 h-3.5" /> Avertizare
          </button>
        )}
        {hasPtz && (
          <>
            <button className={btn} disabled={!!busy} onClick={() => run("ptz")}>
              <Crosshair className="w-3.5 h-3.5" /> PTZ la țintă
            </button>
            <button className={btn} disabled={!!busy} onClick={() => run("ptz_stop")}>
              <Square className="w-3.5 h-3.5" /> Stop PTZ
            </button>
          </>
        )}
      </div>
      {msg && <div className={`text-[11px] ${msg.ok ? "text-green-300" : "text-amber-300"}`}>{msg.text}</div>}
    </div>
  );
}

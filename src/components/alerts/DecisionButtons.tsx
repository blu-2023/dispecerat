"use client";

import { useState } from "react";
import { STATUS_LABEL, type DetectionStatus } from "@/lib/detection-rules";

export type Decision = { status: DetectionStatus; note: string | null; handledBy: string | null; handledAt: string | null };

const BUTTONS: { status: Exclude<DetectionStatus, "NEW">; className: string }[] = [
  { status: "CONFIRMED", className: "bg-red-600 hover:bg-red-500 text-white" },
  { status: "FALSE_ALARM", className: "bg-neutral-700 hover:bg-neutral-600 text-white" },
  { status: "ESCALATED", className: "bg-amber-500 hover:bg-amber-400 text-black" },
];

export const STATUS_BADGE: Record<DetectionStatus, string> = {
  NEW: "bg-blue-600/20 text-blue-300 border-blue-700",
  CONFIRMED: "bg-red-600/20 text-red-300 border-red-700",
  FALSE_ALARM: "bg-neutral-600/20 text-neutral-300 border-neutral-600",
  ESCALATED: "bg-amber-500/20 text-amber-300 border-amber-600",
};

/**
 * Confirmat / Alarmă falsă / Escaladat, with an optional note.
 * Saves the dispatcher's decision on the detection (PATCH /api/detections/:id).
 */
export default function DecisionButtons({
  detectionId, onDecided, compact = false, autoFocusNote = false,
}: {
  detectionId: string;
  onDecided?: (d: Decision) => void;
  compact?: boolean;
  autoFocusNote?: boolean;
}) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState<DetectionStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decide(status: DetectionStatus) {
    setSaving(status);
    setError(null);
    try {
      const r = await fetch(`/api/detections/${encodeURIComponent(detectionId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, note }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `eroare ${r.status}`);
      const d = await r.json();
      onDecided?.({ status: d.status, note: d.note, handledBy: d.handledBy, handledAt: d.handledAt });
    } catch (e) {
      setError(e instanceof Error ? e.message : "nu s-a salvat");
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Notă (opțional)…"
        autoFocus={autoFocusNote}
        maxLength={1000}
        className="w-full rounded border border-neutral-700 bg-neutral-900/80 px-2 py-1 text-xs text-white placeholder:text-neutral-500"
      />
      <div className={`flex gap-1.5 ${compact ? "" : "flex-wrap"}`}>
        {BUTTONS.map((b) => (
          <button
            key={b.status}
            type="button"
            disabled={saving !== null}
            onClick={() => decide(b.status)}
            className={`rounded px-2 py-1 text-xs font-semibold disabled:opacity-50 ${b.className}`}
          >
            {saving === b.status ? "…" : STATUS_LABEL[b.status]}
          </button>
        ))}
      </div>
      {error && <div className="text-[11px] text-red-300">{error}</div>}
    </div>
  );
}

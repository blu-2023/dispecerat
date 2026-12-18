"use client";

import { useState } from "react";
import Link from "next/link";
import DecisionButtons, { STATUS_BADGE } from "@/components/alerts/DecisionButtons";
import { STATUS_LABEL, type DetectionStatus } from "@/lib/detection-rules";

export type DetectionRow = {
  id: string;
  createdAt: string;
  cameraId: string;
  cameraName: string;
  siteLabel: string;
  label: string;
  confidence: number;
  verified: boolean;
  snapshotPath: string | null;
  hasClip: boolean;
  status: DetectionStatus;
  note: string | null;
  handledBy: string | null;
  handledAt: string | null;
};

function snapshotUrl(p: string | null) {
  const name = p?.split(/[/\\]/).pop();
  return name ? `/api/snapshots/${encodeURIComponent(name)}` : null;
}

const fmt = (iso: string) => new Date(iso).toLocaleString("ro-RO", { dateStyle: "short", timeStyle: "medium" });

export default function DetectionsTable({ rows: initial }: { rows: DetectionRow[] }) {
  const [rows, setRows] = useState(initial);
  const [editing, setEditing] = useState<string | null>(null);

  if (rows.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground">Niciun eveniment în perioada aleasă.</p>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            <th className="py-2 pr-3">Ora</th>
            <th className="py-2 pr-3">Imagine</th>
            <th className="py-2 pr-3">Cameră</th>
            <th className="py-2 pr-3">Detecție</th>
            <th className="py-2 pr-3">Decizie dispecer</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => {
            const snap = snapshotUrl(r.snapshotPath);
            const open = r.status === "NEW" || editing === r.id;
            return (
              <tr key={r.id} className="border-b align-top">
                <td className="py-2 pr-3 whitespace-nowrap">{fmt(r.createdAt)}</td>
                <td className="py-2 pr-3">
                  {snap ? (
                    <a href={snap} target="_blank" rel="noopener">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={snap} alt="" className="h-14 w-20 rounded border object-cover" />
                    </a>
                  ) : <div className="flex h-14 w-20 items-center justify-center rounded border text-muted-foreground">—</div>}
                </td>
                <td className="py-2 pr-3">
                  <div className="font-medium">{r.cameraName}</div>
                  <div className="text-xs text-muted-foreground">{r.siteLabel}</div>
                </td>
                <td className="py-2 pr-3 whitespace-nowrap">
                  <div>{r.label} · {r.confidence.toFixed(2)}</div>
                  <div className="text-xs text-muted-foreground">{r.verified ? "verificat AI" : "neverificat"}</div>
                  <Link href={`/detections/${r.id}/report`} className="text-xs text-blue-400 hover:underline">
                    raport{r.hasClip ? " + clip" : ""} →
                  </Link>
                </td>
                <td className="py-2 pr-3 min-w-[260px]">
                  {open ? (
                    <DecisionButtons
                      detectionId={r.id}
                      onDecided={(d) => {
                        setRows(prev => prev.map(x => (x.id === r.id ? { ...x, ...d } : x)));
                        setEditing(null);
                      }}
                    />
                  ) : (
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className={`rounded border px-1.5 py-0.5 text-xs ${STATUS_BADGE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                        <button className="text-xs text-blue-400 hover:underline" onClick={() => setEditing(r.id)}>schimbă</button>
                      </div>
                      {r.note && <div className="text-xs">{r.note}</div>}
                      <div className="text-xs text-muted-foreground">
                        {r.handledBy}{r.handledAt && ` · ${fmt(r.handledAt)}`}
                      </div>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

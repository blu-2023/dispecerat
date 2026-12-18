"use client";

import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

const sel = "h-9 rounded-md border border-input bg-background px-2 text-sm";

export default function AnprSettings({ cameraId, initialMode, initialAlert }: {
  cameraId: string; initialMode: string; initialAlert: string;
}) {
  const [mode, setMode] = useState(initialMode);
  const [alert, setAlert] = useState(initialAlert);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true); setMsg(null);
    const r = await fetch(`/api/cameras/${cameraId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ anprMode: mode, anprAlert: alert }),
    });
    setBusy(false);
    const out = await r.json().catch(() => ({}));
    setMsg(r.ok ? { ok: true, text: "Salvat. Serverul AI preia setarea în maxim un minut." } : { ok: false, text: out.error || "eroare" });
  }

  return (
    <Card id="anpr">
      <CardHeader>
        <CardTitle className="text-base">Citire numere auto (ANPR)</CardTitle>
        <p className="text-sm text-muted-foreground">
          Numerele citite apar în <a href="/plates" className="underline">Numere auto</a>; cele de pe lista neagră dau alertă.
        </p>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap gap-3 items-end">
          <label className="space-y-1">
            <div>Cine citește</div>
            <select className={sel} value={mode} onChange={e => setMode(e.target.value)}>
              <option value="off">Oprit</option>
              <option value="ai">Serverul AI (orice cameră)</option>
              <option value="camera">Camera ANPR (Hikvision, trimite singură)</option>
            </select>
          </label>
          {mode !== "off" && (
            <label className="space-y-1">
              <div>Alertă când</div>
              <select className={sel} value={alert} onChange={e => setAlert(e.target.value)}>
                <option value="black">numărul e pe lista neagră</option>
                <option value="notwhite">numărul NU e pe lista albă (acces controlat)</option>
              </select>
            </label>
          )}
          <Button onClick={save} disabled={busy}>Salvează</Button>
        </div>
        {mode === "ai" && (
          <p className="text-xs text-muted-foreground">
            Serverul citește fluxul principal (HD) al camerei, doar când e mișcare. Numărul trebuie să aibă cel puțin
            ~25 px înălțime în imagine; pentru mașini în mers setează pe cameră un cadru cheie la 1 s (GOP = FPS).
          </p>
        )}
        {mode === "camera" && (
          <p className="text-xs text-muted-foreground">
            Pe cameră: Configurare → Eveniment → Road Traffic / Vehicle Detection → Linkage: „Notify Surveillance Center”, și
            Rețea → Advanced → HTTP Listening: IP-ul serverului AI, port <b>4004</b>, URL <code>/anpr/&lt;YOLO_INGEST_TOKEN&gt;</code>.
            Camera e recunoscută după IP-ul din URL-ul RTSP.
          </p>
        )}
        {msg && <div className={msg.ok ? "text-green-600" : "text-red-600"}>{msg.text}</div>}
      </CardContent>
    </Card>
  );
}

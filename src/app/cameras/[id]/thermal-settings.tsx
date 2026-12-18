"use client";

import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

const sel = "h-9 rounded-md border border-input bg-background px-2 text-sm";

export default function ThermalSettings({ cameraId, initial }: {
  cameraId: string; initial: { thermal: string; tempLimit: number | null; thermalChannel: number | null };
}) {
  const [thermal, setThermal] = useState(initial.thermal);
  const [limit, setLimit] = useState(initial.tempLimit == null ? "" : String(initial.tempLimit));
  const [channel, setChannel] = useState(initial.thermalChannel == null ? "" : String(initial.thermalChannel));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true); setMsg(null);
    const r = await fetch(`/api/cameras/${cameraId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thermal, tempLimit: limit.trim() === "" ? null : Number(limit), thermalChannel: channel.trim() === "" ? null : Number(channel) }),
    });
    setBusy(false);
    const out = await r.json().catch(() => ({}));
    setMsg(r.ok ? { ok: true, text: "Salvat. Serverul AI preia setarea în maxim un minut." } : { ok: false, text: out.error || "eroare" });
  }

  return (
    <Card id="thermal">
      <CardHeader>
        <CardTitle className="text-base">Cameră termică</CardTitle>
        <p className="text-sm text-muted-foreground">
          Detecție de persoane / vehicule pe imaginea termică (noaptea, ceață) și alarmă de temperatură pentru început de incendiu.
        </p>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap gap-3 items-end">
          <label className="space-y-1">
            <div>Imagine</div>
            <select className={sel} value={thermal} onChange={e => setThermal(e.target.value)}>
              <option value="off">Cameră obișnuită</option>
              <option value="white">Termică, alb = cald</option>
              <option value="black">Termică, negru = cald</option>
            </select>
          </label>
          <label className="space-y-1">
            <div>Alarmă peste (°C)</div>
            <input className={`${sel} w-28`} type="number" step="0.5" placeholder="oprit" value={limit} onChange={e => setLimit(e.target.value)} />
          </label>
          <label className="space-y-1">
            <div>Canal termic</div>
            <input className={`${sel} w-20`} type="number" min={1} placeholder="2" value={channel} onChange={e => setChannel(e.target.value)} />
          </label>
          <Button onClick={save} disabled={busy}>Salvează</Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Temperatura se citește la 10 s din regulile de măsurare ale camerei (Hikvision termografic, ISAPI; canalul termic e de obicei 2).
          Camera poate trimite și singură alarma de temperatură sau de foc: în camera Hikvision, „HTTP Listening” către
          <span className="font-mono"> http://&lt;server AI&gt;:4004/event/&lt;token&gt;</span>.
        </p>
        {msg && <div className={msg.ok ? "text-green-600" : "text-red-600"}>{msg.text}</div>}
      </CardContent>
    </Card>
  );
}

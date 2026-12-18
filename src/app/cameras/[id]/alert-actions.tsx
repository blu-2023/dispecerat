"use client";

import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VENDORS, VENDOR_LABEL, type AlertActions, type Vendor } from "@/lib/alert-actions";

type CameraOption = { id: string; name: string };

const sel = "h-9 rounded-md border border-input bg-background px-2 text-sm";

// Per-camera: how to control the device (vendor/port), which PTZ follows its
// alerts and whether a talk-down warning is played.
export default function AlertActionsEditor({
  cameraId, cameras, initial, device, guessedVendor,
}: {
  cameraId: string;
  cameras: CameraOption[];
  initial: AlertActions | null;
  device: { vendor: Vendor | null; httpPort: number | null; ptzChannel: number | null };
  guessedVendor: Vendor | null;
}) {
  const [vendor, setVendor] = useState<string>(device.vendor ?? "");
  const [httpPort, setHttpPort] = useState(device.httpPort?.toString() ?? "");
  const [ptzChannel, setPtzChannel] = useState(device.ptzChannel?.toString() ?? "");

  const p = initial?.ptz;
  const [ptzOn, setPtzOn] = useState(!!p);
  const [ptzCam, setPtzCam] = useState(p?.cameraId ?? "");
  const [preset, setPreset] = useState(p?.preset?.toString() ?? "");
  const [track, setTrack] = useState(p?.track ?? true);
  const [trackSeconds, setTrackSeconds] = useState((p?.trackSeconds ?? 60).toString());
  const [returnPreset, setReturnPreset] = useState(p?.returnPreset?.toString() ?? "");
  const [zoom, setZoom] = useState(p?.zoom ?? true);

  const t = initial?.talkdown;
  const [mode, setMode] = useState<string>(t?.mode ?? "off");
  const [target, setTarget] = useState<string>(t?.target ?? "self");
  const [speakerCam, setSpeakerCam] = useState(t?.cameraId ?? "");
  const [hornUrl, setHornUrl] = useState(t?.url ?? "");
  const [hornVendor, setHornVendor] = useState<string>(t?.vendor ?? "axis");
  const [repeat, setRepeat] = useState((t?.repeat ?? 2).toString());

  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const others = cameras.filter(c => c.id !== cameraId);

  async function save() {
    setSaving(true);
    setMessage(null);
    const alertActions = {
      ptz: ptzOn ? { cameraId: ptzCam, preset, track, trackSeconds, returnPreset, zoom } : null,
      talkdown: mode === "off" ? null : {
        mode, target, repeat,
        ...(target === "camera" && { cameraId: speakerCam }),
        ...(target === "url" && { url: hornUrl, vendor: hornVendor }),
      },
    };
    try {
      const r = await fetch(`/api/cameras/${cameraId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ alertActions, vendor: vendor || null, httpPort: httpPort || null, ptzChannel: ptzChannel || null }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `eroare ${r.status}`);
      setMessage({ ok: true, text: "Salvat. Serverul AI preia setările în maxim un minut." });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "nu s-a salvat" });
    } finally {
      setSaving(false);
    }
  }

  async function test(action: "talkdown" | "ptz") {
    setMessage(null);
    const r = await fetch(`/api/cameras/${cameraId}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const out = await r.json().catch(() => ({}));
    setMessage({ ok: !!out.ok, text: out.message || out.error || `eroare ${r.status}` });
  }

  return (
    <Card id="reactie">
      <CardHeader>
        <CardTitle className="text-base">Reacție la alertă: PTZ și avertizare audio</CardTitle>
        <p className="text-sm text-muted-foreground">
          La o alertă de la această cameră, o cameră PTZ poate merge pe un preset și urmări persoana/mașina,
          iar pe un difuzor se poate reda mesajul de avertizare (din Setări). Comenzile le trimite serverul AI.
        </p>
      </CardHeader>
      <CardContent className="space-y-6 text-sm">
        <section className="space-y-2">
          <h3 className="font-medium">Comandă cameră (HTTP)</h3>
          <div className="flex flex-wrap gap-3 items-end">
            <label className="space-y-1">
              <div>Producător</div>
              <select className={sel} value={vendor} onChange={e => setVendor(e.target.value)}>
                <option value="">Automat{guessedVendor ? ` (${VENDOR_LABEL[guessedVendor]})` : " (necunoscut)"}</option>
                {VENDORS.map(v => <option key={v} value={v}>{VENDOR_LABEL[v]}</option>)}
              </select>
            </label>
            <label className="space-y-1">
              <div>Port web</div>
              <Input className="w-24" placeholder="80" value={httpPort} onChange={e => setHttpPort(e.target.value)} />
            </label>
            <label className="space-y-1">
              <div>Canal</div>
              <Input className="w-20" placeholder="1" value={ptzChannel} onChange={e => setPtzChannel(e.target.value)} />
            </label>
          </div>
          <p className="text-xs text-muted-foreground">
            Adresa, utilizatorul și parola se iau din URL-ul RTSP al camerei. Contul are nevoie de drept de PTZ / audio.
          </p>
        </section>

        <section className="space-y-2">
          <label className="flex items-center gap-2 font-medium">
            <input type="checkbox" checked={ptzOn} onChange={e => setPtzOn(e.target.checked)} />
            PTZ automat la alertă
          </label>
          {ptzOn && (
            <div className="flex flex-wrap gap-3 items-end pl-6">
              <label className="space-y-1">
                <div>Camera PTZ</div>
                <select className={sel} value={ptzCam} onChange={e => setPtzCam(e.target.value)}>
                  <option value="">— alege —</option>
                  {cameras.map(c => <option key={c.id} value={c.id}>{c.id === cameraId ? `${c.name} (aceasta)` : c.name}</option>)}
                </select>
              </label>
              <label className="space-y-1">
                <div>Preset</div>
                <Input className="w-20" placeholder="ex. 3" value={preset} onChange={e => setPreset(e.target.value)} />
              </label>
              <label className="flex items-center gap-2 h-9">
                <input type="checkbox" checked={track} onChange={e => setTrack(e.target.checked)} /> urmărește ținta
              </label>
              {track && (
                <>
                  <label className="space-y-1">
                    <div>Cât timp (s)</div>
                    <Input className="w-20" value={trackSeconds} onChange={e => setTrackSeconds(e.target.value)} />
                  </label>
                  <label className="flex items-center gap-2 h-9">
                    <input type="checkbox" checked={zoom} onChange={e => setZoom(e.target.checked)} /> zoom automat
                  </label>
                </>
              )}
              <label className="space-y-1">
                <div>Revine la preset</div>
                <Input className="w-20" placeholder="ex. 1" value={returnPreset} onChange={e => setReturnPreset(e.target.value)} />
              </label>
            </div>
          )}
        </section>

        <section className="space-y-2">
          <div className="font-medium">Avertizare audio</div>
          <div className="flex flex-wrap gap-3 items-end">
            <label className="space-y-1">
              <div>Când</div>
              <select className={sel} value={mode} onChange={e => setMode(e.target.value)}>
                <option value="off">Oprită</option>
                <option value="auto">Automat la alertă</option>
                <option value="manual">Doar la butonul dispecerului</option>
              </select>
            </label>
            {mode !== "off" && (
              <>
                <label className="space-y-1">
                  <div>Unde</div>
                  <select className={sel} value={target} onChange={e => setTarget(e.target.value)}>
                    <option value="self">Difuzorul acestei camere</option>
                    <option value="camera">Difuzorul altei camere</option>
                    <option value="url">Goarnă IP</option>
                  </select>
                </label>
                {target === "camera" && (
                  <label className="space-y-1">
                    <div>Camera cu difuzor</div>
                    <select className={sel} value={speakerCam} onChange={e => setSpeakerCam(e.target.value)}>
                      <option value="">— alege —</option>
                      {others.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </label>
                )}
                {target === "url" && (
                  <>
                    <label className="space-y-1">
                      <div>Adresă goarnă</div>
                      <Input className="w-72" placeholder="http://user:parola@192.168.1.50" value={hornUrl}
                        onChange={e => setHornUrl(e.target.value)} />
                    </label>
                    <label className="space-y-1">
                      <div>Producător</div>
                      <select className={sel} value={hornVendor} onChange={e => setHornVendor(e.target.value)}>
                        {VENDORS.map(v => <option key={v} value={v}>{VENDOR_LABEL[v]}</option>)}
                      </select>
                    </label>
                  </>
                )}
                <label className="space-y-1">
                  <div>Repetă</div>
                  <Input className="w-16" value={repeat} onChange={e => setRepeat(e.target.value)} />
                </label>
              </>
            )}
          </div>
        </section>

        <div className="flex flex-wrap gap-2 items-center">
          <Button onClick={save} disabled={saving}>{saving ? "Se salvează…" : "Salvează"}</Button>
          <Button variant="outline" onClick={() => test("ptz")} disabled={!ptzOn}>Test PTZ</Button>
          <Button variant="outline" onClick={() => test("talkdown")} disabled={mode === "off"}>Test avertizare</Button>
          {message && <span className={message.ok ? "text-green-600" : "text-red-600"}>{message.text}</span>}
        </div>
        <p className="text-xs text-muted-foreground">
          Testele folosesc setările deja salvate. Pentru urmărire, camera PTZ e citită și de serverul AI
          (fără să dea alerte cât timp se mișcă).
        </p>
      </CardContent>
    </Card>
  );
}

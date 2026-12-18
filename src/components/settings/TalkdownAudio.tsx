"use client";

import { useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

// The warning played on camera speakers / IP horns on an alert.
export default function TalkdownAudio({ initial }: { initial: string | null }) {
  const [name, setName] = useState<string | null>(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function upload(file: File) {
    setBusy(true); setMsg(null);
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch("/api/settings/talkdown-audio", { method: "POST", body: fd });
    const out = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg({ kind: "err", text: out.error || "Eroare la încărcare" }); return; }
    setName(out.talkdownAudio);
    setMsg({ kind: "ok", text: "Mesaj salvat. Serverul AI îl folosește de la următoarea alertă (max. 1 minut)." });
  }

  async function remove() {
    setBusy(true); setMsg(null);
    const r = await fetch("/api/settings/talkdown-audio", { method: "DELETE" });
    setBusy(false);
    if (r.ok) { setName(null); setMsg({ kind: "ok", text: "Se folosește sirena implicită." }); }
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Mesaj de avertizare audio</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Se redă pe difuzorul camerei sau pe goarna IP când o cameră are „Avertizare audio” setată
          (automat la alertă sau la butonul dispecerului). Ex.: „Atenție! Zonă supravegheată video.
          Ați fost înregistrat, dispeceratul a fost anunțat.” Fără mesaj încărcat se redă o sirenă.
        </p>
        {name ? (
          <audio controls src={`/api/audio/${encodeURIComponent(name)}`} className="w-full" />
        ) : (
          <div className="text-muted-foreground italic">Niciun mesaj încărcat (sirenă implicită).</div>
        )}
        <div className="flex gap-2">
          <input ref={input} type="file" accept=".mp3,.wav,.ogg,.m4a,audio/*" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
          <Button type="button" disabled={busy} onClick={() => input.current?.click()}>
            {name ? "Înlocuiește mesajul" : "Încarcă mesaj (MP3/WAV)"}
          </Button>
          {name && <Button type="button" variant="outline" disabled={busy} onClick={remove}>Șterge</Button>}
        </div>
        {msg && <div className={msg.kind === "ok" ? "text-green-600" : "text-red-600"}>{msg.text}</div>}
      </CardContent>
    </Card>
  );
}

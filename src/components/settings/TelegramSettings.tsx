"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// Phone notifications: alerts with photo + clip on Telegram, confirmed from the phone.
export default function TelegramSettings() {
  const [botToken, setBotToken] = useState("");
  const [chats, setChats] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings/telegram").then(r => r.json()).then(d => {
      if (cancelled) return;
      setBotToken(d.botToken || "");
      setChats(d.chats || "");
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  async function save() {
    setBusy(true); setMsg(null);
    const r = await fetch("/api/settings/telegram", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ botToken, chats }),
    });
    const out = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: out.error || "eroare" }); return; }
    setChats(out.chats);
    setMsg({ ok: true, text: "Salvat. Serverul AI preia setarea în maxim un minut." });
  }

  async function test() {
    setBusy(true); setMsg(null);
    const r = await fetch("/api/settings/telegram", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ botToken, chats }),
    });
    const out = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: out.error || "eroare" }); return; }
    const bad = (out.results as { chat: string; ok: boolean; error?: string }[]).filter(x => !x.ok);
    setMsg(bad.length
      ? { ok: false, text: bad.map(b => `${b.chat}: ${b.error}`).join("; ") }
      : { ok: true, text: "Mesaj de test trimis pe toate chat-urile." });
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Notificări pe telefon (Telegram)</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <ol className="list-decimal pl-5 text-muted-foreground space-y-1">
          <li>În Telegram, scrie la <b>@BotFather</b> → <code>/newbot</code> și copiază tokenul primit.</li>
          <li>Șeful de tură / patrula scrie <code>/start</code> botului (sau adaugi botul într-un grup și scrii <code>/start</code> acolo);
            botul răspunde cu ID-ul chat-ului.</li>
          <li>Pune ID-urile mai jos. La fiecare alertă primesc poza, apoi clipul de 30 s, cu butoanele
            Confirmă / Alarmă falsă / Escaladează. Prima decizie (din consolă sau de pe telefon) rămâne.</li>
        </ol>
        <div className="space-y-1">
          <Label>Token bot</Label>
          <Input value={botToken} onChange={e => setBotToken(e.target.value)} placeholder="123456789:AA…" type="password" autoComplete="off" />
        </div>
        <div className="space-y-1">
          <Label>ID-uri chat (separate prin virgulă)</Label>
          <Input value={chats} onChange={e => setChats(e.target.value)} placeholder="123456789, -1001234567890" />
        </div>
        <p className="text-xs text-muted-foreground">
          Serverul AI are nevoie doar de acces la internet spre api.telegram.org (nu trebuie IP public).
        </p>
        <div className="flex gap-2 items-center">
          <Button onClick={save} disabled={busy}>Salvează</Button>
          <Button variant="outline" onClick={test} disabled={busy || !botToken || !chats}>Trimite test</Button>
          {msg && <span className={msg.ok ? "text-green-600" : "text-red-600"}>{msg.text}</span>}
        </div>
      </CardContent>
    </Card>
  );
}

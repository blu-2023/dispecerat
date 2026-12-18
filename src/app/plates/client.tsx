"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export function AddPlates() {
  const router = useRouter();
  const [text, setText] = useState("");
  const [list, setList] = useState("BLACK");
  const [validUntil, setValidUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setBusy(true); setMsg(null);
    const r = await fetch("/api/plates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ list, text, validUntil: validUntil || null }),
    });
    const out = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: out.error || "eroare" }); return; }
    setText("");
    setMsg({ ok: true, text: `${out.saved} ${out.saved === 1 ? "număr salvat" : "numere salvate"}` });
    router.refresh();
  }

  return (
    <div className="space-y-2">
      <textarea value={text} onChange={e => setText(e.target.value)} rows={3}
        placeholder={"Un număr pe rând, opțional cu descriere:\nB 123 ABC Ion Popescu\nCJ-01-XYZ; furnizor"}
        className="w-full rounded-md border border-input bg-background p-2 font-mono text-xs" />
      <div className="flex flex-wrap gap-2 items-center">
        <select value={list} onChange={e => setList(e.target.value)} className="h-9 rounded-md border border-input bg-background px-2">
          <option value="BLACK">Listă neagră (alertă)</option>
          <option value="WHITE">Listă albă (acces permis)</option>
        </select>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          valabil până la
          <input type="date" value={validUntil} onChange={e => setValidUntil(e.target.value)}
            className="h-9 rounded-md border border-input bg-background px-2" />
        </label>
        <Button onClick={save} disabled={busy || !text.trim()}>Adaugă</Button>
      </div>
      {msg && <div className={msg.ok ? "text-green-600" : "text-red-600"}>{msg.text}</div>}
    </div>
  );
}

export function DeletePlate({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button disabled={busy} className="text-xs text-red-500 hover:underline"
      onClick={async () => { setBusy(true); await fetch(`/api/plates/${id}`, { method: "DELETE" }); router.refresh(); }}>
      șterge
    </button>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

type Link = { id: string; source: string; zone: string; name: string; cameraId: string | null };
const input = "h-9 rounded-md border border-input bg-background px-2 text-sm";

/** Zones of the alarm panel / doors of access control → camera (admin). */
export default function AlarmLinks({ siteId, links, cameras, canEdit }: {
  siteId: string; links: Link[]; cameras: { id: string; name: string }[]; canEdit: boolean;
}) {
  const router = useRouter();
  const [v, setV] = useState({ source: "seka", zone: "", name: "", cameraId: "" });
  const [error, setError] = useState<string | null>(null);
  const camName = (id: string | null) => cameras.find(c => c.id === id)?.name ?? "prima cameră a obiectivului";

  async function call(method: string, url: string, body?: unknown) {
    setError(null);
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) { setError(out.error || "eroare"); return false; }
    router.refresh();
    return true;
  }

  return (
    <div className="space-y-2 text-sm">
      <table className="w-full">
        <thead className="text-xs text-muted-foreground text-left"><tr><th className="py-1">Sursă</th><th>Zonă / ușă</th><th>Nume</th><th>Cameră</th><th /></tr></thead>
        <tbody>
          {links.map(l => (
            <tr key={l.id} className="border-t">
              <td className="py-1.5">{l.source === "seka" ? "Centrală" : "Acces"}</td>
              <td className="font-mono">{l.zone}</td>
              <td>{l.name}</td>
              <td>{camName(l.cameraId)}</td>
              <td className="text-right">{canEdit && <button className="text-xs text-red-500 hover:underline" onClick={() => call("DELETE", `/api/sites/${siteId}/alarm-links?linkId=${l.id}`)}>șterge</button>}</td>
            </tr>
          ))}
          {!links.length && <tr><td colSpan={5} className="py-2 text-muted-foreground italic">Nicio zonă legată. O alarmă fără legătură deschide prima cameră a obiectivului.</td></tr>}
        </tbody>
      </table>
      {canEdit && (
        <div className="flex flex-wrap gap-1.5">
          <select className={input} value={v.source} onChange={e => setV({ ...v, source: e.target.value })}>
            <option value="seka">Centrală (zonă)</option>
            <option value="access">Control acces (ușă)</option>
          </select>
          <input className={`${input} w-24`} placeholder={v.source === "seka" ? "zona, ex. 3" : "ușa, ex. 1"} value={v.zone} onChange={e => setV({ ...v, zone: e.target.value })} />
          <input className={`${input} flex-1 min-w-32`} placeholder="Nume (ex. Gard est)" value={v.name} onChange={e => setV({ ...v, name: e.target.value })} />
          <select className={input} value={v.cameraId} onChange={e => setV({ ...v, cameraId: e.target.value })}>
            <option value="">prima cameră</option>
            {cameras.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <Button size="sm" disabled={!v.zone.trim() || !v.name.trim()} onClick={async () => {
            if (await call("POST", `/api/sites/${siteId}/alarm-links`, v)) setV({ ...v, zone: "", name: "" });
          }}>Leagă</Button>
        </div>
      )}
      {error && <div className="text-xs text-red-600">{error}</div>}
    </div>
  );
}

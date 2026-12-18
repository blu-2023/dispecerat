import Link from "next/link";
import { STATUS_LABEL, isDetectionStatus } from "@/lib/detection-rules";
import type { ShiftItem, ShiftSummary } from "@/lib/shift";

const fmt = (iso: string) => new Date(iso).toLocaleString("ro-RO", { timeZone: process.env.TZ || "Europe/Bucharest" });
const HEALTH: Record<string, string> = { offline: "fără video", tamper: "acoperită / mutată?" };

function Items({ items, empty, print }: { items: ShiftItem[]; empty: string; print?: boolean }) {
  if (!items.length) return <p className="text-sm opacity-70 italic">{empty}</p>;
  return (
    <table className="w-full text-sm">
      <tbody>
        {items.map(i => (
          <tr key={i.id} className="border-t align-top">
            <td className="py-1 pr-2 whitespace-nowrap">{fmt(i.at)}</td>
            <td className="pr-2">{i.camera}</td>
            <td className="pr-2">{i.text}{i.note ? <span className="opacity-70"> — {i.note}</span> : null}</td>
            <td className="whitespace-nowrap">
              {print ? (isDetectionStatus(i.status) ? STATUS_LABEL[i.status] : i.status)
                : <Link href={`/detections/${i.id}/report`} className="underline">raport</Link>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// What happened in the shift. Used live on /shift and frozen on /shift/[id].
export default function SummaryView({ s, print }: { s: ShiftSummary; print?: boolean }) {
  const box = print ? "border border-neutral-300 rounded p-3" : "rounded-lg border p-3";
  const d = s.detections;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className={box}><div className="text-xs opacity-70">Alerte AI</div><div className="text-2xl font-bold">{d.total}</div>
          <div className="text-xs opacity-70">{Object.entries(d.byType).map(([k, v]) => `${k}: ${v}`).join(" · ") || "—"}</div></div>
        <div className={box}><div className="text-xs opacity-70">Decizii</div>
          <div className="text-sm">{(["CONFIRMED", "FALSE_ALARM", "ESCALATED", "NEW"] as const).map(k => `${STATUS_LABEL[k]}: ${d.byStatus[k]}`).join(" · ")}</div></div>
        <div className={box}><div className="text-xs opacity-70">Numere auto</div><div className="text-2xl font-bold">{s.plates.reads}</div>
          <div className="text-xs opacity-70">{s.plates.black} pe lista neagră</div></div>
        <div className={box}><div className="text-xs opacity-70">Incidente</div><div className="text-2xl font-bold">{s.incidents.opened}</div>
          <div className="text-xs opacity-70">{s.incidents.open} încă deschise în total</div></div>
      </div>

      <section className={box}>
        <h3 className="font-semibold mb-1">De preluat: alerte nepreluate ({s.pending.length})</h3>
        <Items items={s.pending} empty="Nicio alertă nepreluată." print={print} />
      </section>
      <section className={box}>
        <h3 className="font-semibold mb-1">Escaladate în tură ({s.escalated.length})</h3>
        <Items items={s.escalated} empty="Nimic escaladat." print={print} />
      </section>
      <section className={box}>
        <h3 className="font-semibold mb-1">Stare sistem</h3>
        <p className="text-sm">{s.health.events} schimbări de stare ale camerelor în tură.</p>
        {s.health.problems.length > 0 ? (
          <ul className="text-sm list-disc pl-5">
            {s.health.problems.map((p, i) => <li key={i}>{p.camera}: {HEALTH[p.status] ?? p.status}{p.message ? ` (${p.message})` : ""}, din {fmt(p.since)}</li>)}
          </ul>
        ) : <p className="text-sm opacity-70">Toate camerele OK acum.</p>}
        {s.pcsOffline.length > 0 && <p className="text-sm mt-1">PC-uri oprite / fără semnal: {s.pcsOffline.join(", ")}</p>}
      </section>
    </div>
  );
}

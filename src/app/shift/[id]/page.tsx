import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import type { ShiftSummary } from "@/lib/shift";
import SummaryView from "../summary-view";
import { ShiftActions } from "../client";

export const dynamic = "force-dynamic";

const fmt = (d: Date) => d.toLocaleString("ro-RO", { timeZone: process.env.TZ || "Europe/Bucharest" });

// Printable shift handover report.
export default async function ShiftReportPage({ params }: { params: Promise<{ id: string }> }) {
  const orgId = await getOrgId();
  const { id } = await params;
  const h = await prisma.shiftHandover.findUnique({ where: { id }, include: { organization: { select: { name: true } } } });
  if (!h || h.organizationId !== orgId) notFound();
  const s = JSON.parse(h.summary) as ShiftSummary;
  return (
    <div className="min-h-screen bg-white text-black">
      <style>{`@media print { @page { size: A4; margin: 14mm } .no-print { display: none !important } }`}</style>
      <div className="mx-auto max-w-3xl p-8 space-y-5">
        <div className="no-print flex items-center justify-between gap-3">
          <Link href="/shift" className="text-sm text-blue-700 hover:underline">← Predare de tură</Link>
          <ShiftActions id={h.id} />
        </div>
        <div>
          <div className="text-sm text-neutral-600">{h.organization.name}</div>
          <h1 className="text-2xl font-bold">Raport de predare a turei</h1>
          <p className="text-sm">
            Tura: {fmt(h.from)} – {fmt(h.to)} · Predă: <b>{h.outgoingName}</b>
            {h.incomingName ? <> · Preia: <b>{h.incomingName}</b></> : null}
          </p>
        </div>
        <section className="border border-neutral-300 rounded p-3">
          <h3 className="font-semibold mb-1">Observații</h3>
          <p className="text-sm whitespace-pre-wrap">{h.notes || "—"}</p>
        </section>
        <SummaryView s={s} print />
        <div className="grid grid-cols-2 gap-8 pt-10 text-sm">
          <div className="border-t border-neutral-400 pt-1">Predat: {h.outgoingName}</div>
          <div className="border-t border-neutral-400 pt-1">Primit: {h.incomingName || ""}</div>
        </div>
      </div>
    </div>
  );
}

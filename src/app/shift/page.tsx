import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import { buildShiftSummary, parseShiftChanges, shiftStart, DEFAULT_SHIFT_CHANGES } from "@/lib/shift";
import SummaryView from "./summary-view";
import { HandoverForm, ShiftChangesForm } from "./client";

export const dynamic = "force-dynamic";

const fmt = (d: Date) => d.toLocaleString("ro-RO", { timeZone: process.env.TZ || "Europe/Bucharest" });

export default async function ShiftPage() {
  const orgId = await getOrgId();
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { shiftChanges: true } });
  const now = new Date();
  const from = shiftStart(now, parseShiftChanges(org?.shiftChanges));
  const [summary, history] = await Promise.all([
    buildShiftSummary(orgId, from, now),
    prisma.shiftHandover.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Predare de tură</h1>
          <p className="text-sm text-muted-foreground">Tura curentă: de la {fmt(from)} până acum. Se predă cu raportul de mai jos.</p>
        </div>
        <ShiftChangesForm initial={org?.shiftChanges || DEFAULT_SHIFT_CHANGES} />
      </div>
      <SummaryView s={summary} />
      <HandoverForm />
      <div className="rounded-lg border p-3">
        <h3 className="font-semibold mb-2">Predări anterioare</h3>
        {history.length ? (
          <ul className="text-sm space-y-1">
            {history.map(h => (
              <li key={h.id}>
                <Link href={`/shift/${h.id}`} className="underline">{fmt(h.from)} – {fmt(h.to)}</Link>
                <span className="text-muted-foreground"> · {h.outgoingName}{h.incomingName ? ` → ${h.incomingName}` : ""}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground italic">Nicio predare încă.</p>}
      </div>
    </div>
  );
}

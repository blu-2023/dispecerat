import Link from "next/link";
import { notFound } from "next/navigation";
import { getOrgId } from "@/lib/session";
import { loadDetectionForReport } from "@/lib/reports";
import { clipUrl, snapshotUrl } from "@/lib/media";
import { STATUS_LABEL, detectionText, isDetectionStatus } from "@/lib/detection-rules";
import ReportActions, { ClipPlayer } from "./actions";

export const dynamic = "force-dynamic";

const fmt = (d: Date) => d.toLocaleString("ro-RO", { timeZone: process.env.TZ || "Europe/Bucharest" });

// Printable event report. "Salvează PDF" uses the browser's print dialog.
export default async function EventReportPage({ params }: { params: Promise<{ id: string }> }) {
  const orgId = await getOrgId();
  const { id } = await params;
  const d = await loadDetectionForReport(id, orgId);
  if (!d) notFound();
  const status = isDetectionStatus(d.status) ? d.status : "NEW";
  const snap = snapshotUrl(d.snapshotPath);
  const clip = clipUrl(d.clipPath);
  const rows: [string, string][] = [
    ["Data și ora", fmt(d.createdAt)],
    ["Client", d.camera.site.client.name],
    ["Obiectiv", `${d.camera.site.code} · ${d.camera.site.name}${d.camera.site.address ? ` — ${d.camera.site.address}` : ""}`],
    ["Cameră", d.camera.name],
    ["Detecție", `${detectionText(d.label, d.detail)} · încredere ${d.confidence.toFixed(2)} · ${d.verified ? "verificată AI (vot pe 8 s)" : "neverificată"}`],
    ["Decizie dispecer", STATUS_LABEL[status]],
    ["Notă", d.note || "—"],
    ["Preluat de", d.handledBy ? `${d.handledBy.name}${d.handledAt ? `, ${fmt(d.handledAt)}` : ""}` : "—"],
    ["ID eveniment", d.id],
  ];

  return (
    <div className="min-h-screen bg-white text-black print:bg-white">
      <style>{`@media print { @page { size: A4; margin: 14mm } .no-print { display: none !important } }`}</style>
      <div className="mx-auto max-w-3xl p-8 space-y-6">
        <div className="no-print flex items-center justify-between gap-3">
          <Link href="/detections" className="text-sm text-blue-700 hover:underline">← Evenimente AI</Link>
          <ReportActions detectionId={d.id} clipUrl={clip} />
        </div>

        <header className="flex items-start justify-between border-b pb-4">
          <div>
            <h1 className="text-2xl font-bold">Raport eveniment</h1>
            <p className="text-sm text-gray-600">{d.camera.organization?.name ?? ""}</p>
          </div>
          <div className={`rounded border px-3 py-1 text-sm font-semibold ${
            status === "CONFIRMED" ? "border-red-600 text-red-700" :
            status === "ESCALATED" ? "border-amber-600 text-amber-700" :
            status === "FALSE_ALARM" ? "border-gray-500 text-gray-600" : "border-blue-600 text-blue-700"}`}>
            {STATUS_LABEL[status]}
          </div>
        </header>

        <table className="w-full text-sm">
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k} className="border-b">
                <td className="w-44 py-2 pr-4 text-gray-600 align-top">{k}</td>
                <td className="py-2 font-medium">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {snap ? (
          <figure>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={snap} alt="Imagine eveniment" className="w-full rounded border" />
            <figcaption className="mt-1 text-xs text-gray-600">Imaginea detecției, cu chenarul AI și zonele de detecție.</figcaption>
          </figure>
        ) : (
          <p className="text-sm text-gray-600">Fără imagine salvată.</p>
        )}

        <section className="no-print">
          <h2 className="mb-2 font-semibold">Clip 30 s</h2>
          <ClipPlayer clipUrl={clip} />
        </section>
        <p className="hidden print:block text-xs text-gray-600">
          Clipul de 30 s (cu secundele dinaintea detecției) se găsește în aplicație, la evenimentul {d.id}.
        </p>

        <footer className="border-t pt-3 text-xs text-gray-500">Generat {fmt(new Date())} · Dispecerat</footer>
      </div>
    </div>
  );
}

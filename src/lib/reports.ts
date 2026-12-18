import { prisma } from "@/lib/prisma";
import { DETECTION_STATUSES, STATUS_LABEL, isDetectionStatus, type DetectionStatus, detectionText } from "@/lib/detection-rules";
import { SNAPSHOTS_DIR, CLIPS_DIR, baseName, safeFile } from "@/lib/media";
import { stat } from "fs/promises";

// Event report e-mails: one event, or the daily summary of AI events.

export function publicBaseUrl() {
  return (process.env.PUBLIC_BASE_URL || process.env.NEXTAUTH_URL || process.env.WEB_BASE_URL || "").replace(/\/$/, "");
}

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const fmt = (d: Date) => d.toLocaleString("ro-RO", { timeZone: process.env.TZ || "Europe/Bucharest" });

export async function loadDetectionForReport(id: string, orgId: string) {
  const d = await prisma.cameraDetection.findUnique({
    where: { id },
    include: {
      camera: { include: { site: { include: { client: true } }, organization: { select: { name: true } } } },
      handledBy: { select: { name: true } },
    },
  });
  if (!d || d.camera.organizationId !== orgId) return null;
  return d;
}
export type ReportDetection = NonNullable<Awaited<ReturnType<typeof loadDetectionForReport>>>;

async function existing(dir: string, p: string | null, ext: RegExp, maxBytes = Infinity) {
  const name = baseName(p);
  const full = name ? safeFile(dir, name, ext) : null;
  if (!full) return null;
  try {
    const s = await stat(full);
    return s.isFile() && s.size <= maxBytes ? { name: name!, full } : null;
  } catch {
    return null;
  }
}

export async function eventEmail(d: ReportDetection) {
  const status: DetectionStatus = isDetectionStatus(d.status) ? d.status : "NEW";
  const link = publicBaseUrl() ? `${publicBaseUrl()}/detections/${d.id}/report` : null;
  const snap = await existing(SNAPSHOTS_DIR, d.snapshotPath, /\.(jpe?g|png)$/i);
  const clip = await existing(CLIPS_DIR, d.clipPath, /\.mp4$/i, 15 * 1024 * 1024);
  const rows: [string, string][] = [
    ["Data și ora", fmt(d.createdAt)],
    ["Client", d.camera.site.client.name],
    ["Obiectiv", `${d.camera.site.code} · ${d.camera.site.name}`],
    ["Cameră", d.camera.name],
    ["Detecție", `${detectionText(d.label, d.detail)} (încredere ${d.confidence.toFixed(2)})${d.verified ? ", verificată AI" : ""}`],
    ["Decizie dispecer", STATUS_LABEL[status]],
    ...(d.note ? [["Notă", d.note] as [string, string]] : []),
    ...(d.handledBy ? [["Preluat de", `${d.handledBy.name}${d.handledAt ? `, ${fmt(d.handledAt)}` : ""}`] as [string, string]] : []),
  ];
  const subject = `Eveniment ${d.camera.site.code} · ${d.camera.name} · ${detectionText(d.label, d.detail)} · ${STATUS_LABEL[status]}`;
  const text = rows.map(([k, v]) => `${k}: ${v}`).join("\n") + (link ? `\n\nRaport: ${link}` : "");
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
<h2 style="margin:0 0 12px">Raport eveniment</h2>
<table cellpadding="6" style="border-collapse:collapse">${rows
    .map(([k, v]) => `<tr><td style="color:#555;border-bottom:1px solid #eee">${esc(k)}</td><td style="border-bottom:1px solid #eee"><b>${esc(v)}</b></td></tr>`)
    .join("")}</table>
${snap ? `<p><img src="cid:snapshot" style="max-width:640px;border:1px solid #ccc"/></p>` : ""}
${clip ? `<p>Clipul de 30 s este atașat.</p>` : ""}
${link ? `<p><a href="${esc(link)}">Deschide raportul</a></p>` : ""}
</div>`;
  const attachments = [
    ...(snap ? [{ filename: snap.name, path: snap.full, cid: "snapshot" }] : []),
    ...(clip ? [{ filename: clip.name, path: clip.full, contentType: "video/mp4" }] : []),
  ];
  return { subject, text, html, attachments };
}

/** Summary of one day's AI events (local midnight to midnight) for an organization. */
export async function dailySummary(orgId: string, day: Date) {
  const from = new Date(day); from.setHours(0, 0, 0, 0);
  const to = new Date(from); to.setDate(to.getDate() + 1);
  const where = { camera: { organizationId: orgId }, createdAt: { gte: from, lt: to } };
  const [org, byStatus, rows] = await Promise.all([
    prisma.organization.findUnique({ where: { id: orgId }, select: { name: true } }),
    prisma.cameraDetection.groupBy({ by: ["status"], where, _count: true }),
    prisma.cameraDetection.findMany({
      where: { ...where, status: { in: ["CONFIRMED", "ESCALATED", "NEW"] } },
      include: { camera: { select: { name: true, site: { select: { code: true, name: true } } } }, handledBy: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
      take: 200,
    }),
  ]);
  const counts = Object.fromEntries(DETECTION_STATUSES.map((s) => [s, 0])) as Record<DetectionStatus, number>;
  for (const g of byStatus) if (isDetectionStatus(g.status)) counts[g.status] = g._count;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const dayLabel = from.toLocaleDateString("ro-RO");
  const base = publicBaseUrl();
  const subject = `Raport zilnic evenimente AI · ${dayLabel} · ${total} evenimente`;
  const summary = DETECTION_STATUSES.map((s) => `${STATUS_LABEL[s]}: ${counts[s]}`).join(" · ");
  const text = `${org?.name ?? ""} — ${dayLabel}\nTotal: ${total} · ${summary}\n\n` +
    rows.map((r) => `${fmt(r.createdAt)}  ${r.camera.site.code} ${r.camera.name}  ${detectionText(r.label, r.detail)}  ${STATUS_LABEL[isDetectionStatus(r.status) ? r.status : "NEW"]}${r.note ? ` — ${r.note}` : ""}`).join("\n") +
    (base ? `\n\nToate evenimentele: ${base}/detections?days=1` : "");
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
<h2 style="margin:0">Raport zilnic evenimente AI</h2>
<p style="margin:4px 0 12px;color:#555">${esc(org?.name)} · ${esc(dayLabel)}</p>
<p><b>Total: ${total}</b> · ${DETECTION_STATUSES.map((s) => `${esc(STATUS_LABEL[s])}: <b>${counts[s]}</b>`).join(" · ")}</p>
${rows.length ? `<h3 style="margin:16px 0 6px">Confirmate, escaladate și nepreluate</h3>
<table cellpadding="6" style="border-collapse:collapse;font-size:13px">
<tr style="background:#f3f4f6"><th align="left">Ora</th><th align="left">Obiectiv</th><th align="left">Cameră</th><th align="left">Detecție</th><th align="left">Decizie</th><th align="left">Notă</th></tr>
${rows.map((r) => `<tr style="border-bottom:1px solid #eee">
<td>${esc(fmt(r.createdAt))}</td><td>${esc(r.camera.site.code)} · ${esc(r.camera.site.name)}</td><td>${esc(r.camera.name)}</td>
<td>${esc(detectionText(r.label, r.detail))}</td><td>${base ? `<a href="${esc(`${base}/detections/${r.id}/report`)}">` : ""}${esc(STATUS_LABEL[isDetectionStatus(r.status) ? r.status : "NEW"])}${base ? "</a>" : ""}</td>
<td>${esc(r.note)}${r.handledBy ? ` <span style="color:#777">(${esc(r.handledBy.name)})</span>` : ""}</td></tr>`).join("")}
</table>` : "<p>Niciun eveniment confirmat sau nepreluat.</p>"}
${base ? `<p><a href="${esc(base)}/detections?days=1">Toate evenimentele</a></p>` : ""}
</div>`;
  return { subject, text, html, total };
}

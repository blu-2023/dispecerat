import { esc, publicBaseUrl } from "@/lib/reports";
import { monthLabel, pct, fmtSeconds, siteColumns, kpiCsv, type Kpis } from "@/lib/kpi";

/** Monthly indicators e-mail (HTML + text + CSV attachment). */
export function monthlyEmail(k: Kpis, orgName: string, month: string) {
  const label = monthLabel(month);
  const t = k.totals;
  const base = publicBaseUrl();
  const link = base ? `${base}/kpi?month=${month}` : null;
  const headline: [string, string][] = [
    ["Alerte", String(t.alerts)],
    ["Alarme false", pct(t.alerts ? t.falseAlarm / t.alerts : null)],
    ["Preluare (mediană)", fmtSeconds(t.ack.median)],
    ["Preluate în țintă", pct(t.ackOnTime)],
    ["Disponibilitate camere", pct(t.availability, 1)],
  ];
  const cols = siteColumns();
  const subject = `Indicatori dispecerat · ${label} · ${t.alerts} alerte`;
  const text = `${orgName} — ${label}\n` + headline.map(([a, b]) => `${a}: ${b}`).join("\n") +
    "\n\n" + k.sites.map(s => `${s.code} ${s.name}: ` + cols.map(c => `${c.head} ${c.cell(s)}`).join(", ")).join("\n") +
    (link ? `\n\nRaport complet: ${link}` : "");
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
<h2 style="margin:0">Indicatori dispecerat · ${esc(label)}</h2>
<p style="margin:4px 0 12px;color:#555">${esc(orgName)}</p>
<table cellpadding="8" style="border-collapse:collapse;margin-bottom:16px"><tr>${headline
    .map(([a, b]) => `<td style="border:1px solid #e5e7eb"><div style="color:#555;font-size:12px">${esc(a)}</div><div style="font-size:20px;font-weight:bold">${esc(b)}</div></td>`)
    .join("")}</tr></table>
<table cellpadding="5" style="border-collapse:collapse;font-size:12px">
<tr style="background:#f3f4f6"><th align="left">Obiectiv</th>${cols.map(c => `<th align="right">${esc(c.head)}</th>`).join("")}</tr>
${k.sites.map(s => `<tr style="border-bottom:1px solid #eee"><td>${esc(s.code)} · ${esc(s.name)}</td>${cols.map(c => `<td align="right">${esc(c.cell(s))}</td>`).join("")}</tr>`).join("")}
<tr style="font-weight:bold;background:#f9fafb"><td>Total</td>${cols.map(c => `<td align="right">${esc(c.cell(t))}</td>`).join("")}</tr>
</table>
${link ? `<p><a href="${esc(link)}">Deschide raportul complet</a></p>` : ""}
<p style="color:#777;font-size:12px">Tabelul e atașat și ca CSV (se deschide în Excel).</p>
</div>`;
  return {
    subject, text, html,
    attachments: [{ filename: `indicatori-${month}.csv`, content: Buffer.from(kpiCsv(k), "utf8"), contentType: "text/csv; charset=utf-8" }],
  };
}

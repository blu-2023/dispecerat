import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { getSessionUser } from "@/lib/session";
import { USER_ADMIN_ROLES } from "@/lib/constants";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { computeKpis, monthLabel, monthRange, pct, fmtSeconds, siteColumns } from "@/lib/kpi";
import { KpiActions } from "./client";
import { SECTORS, normalizeSector, sectorLabel } from "@/lib/sectors";

export const dynamic = "force-dynamic";

type SP = { month?: string; site?: string; sector?: string };

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border p-3 min-w-36">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-2xl font-bold tabular-nums">{value}</div>
      {sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

// Monthly indicators per site, for the dispatch center and for ENGIE.
export default async function KpiPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await getSessionUser();
  const orgId = user.organizationId;
  const sp = await searchParams;
  const { from, to, month } = monthRange(sp.month);
  const sector = normalizeSector(sp.sector);
  const allSites = await prisma.site.findMany({ where: { organizationId: orgId, active: true }, select: { id: true, code: true, name: true, sector: true }, orderBy: { code: "asc" } });
  const sites = allSites.filter(s => !sector || s.sector === sector);
  const siteId = sites.some(s => s.id === sp.site) ? sp.site! : null;
  const k = await computeKpis(orgId, from, to, siteId, sector);
  // All sites, all sectors: one row per sector that has sites, to compare gas with PV.
  const sectorRows = !siteId && !sector
    ? await Promise.all(SECTORS.filter(x => allSites.some(s => s.sector === x.value))
        .map(async x => ({ sector: x.value as string, k: (await computeKpis(orgId, from, to, null, x.value)).totals })))
    : [];
  const t = k.totals;
  const cols = siteColumns();
  const maxDay = Math.max(1, ...k.byDay.map(d => d.count));
  const qs = new URLSearchParams({ month, ...(siteId && { site: siteId }), ...(sector && { sector }) }).toString();

  return (
    <div className="space-y-6 max-w-7xl print:max-w-none print:text-black">
      <style>{`@media print { @page { size: A4 landscape; margin: 10mm } .no-print, aside, header { display: none !important } }`}</style>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Indicatori · {monthLabel(month)}</h1>
          <p className="text-sm text-muted-foreground">
            {siteId ? sites.find(s => s.id === siteId)?.name : sector ? sectorLabel(sector) : "Toate obiectivele"} · alerte, alarme false, timp de reacție, disponibilitatea camerelor.
          </p>
        </div>
        <div className="no-print flex flex-wrap gap-2 items-center text-sm">
          <form className="flex gap-2 items-center">
            <input type="month" name="month" defaultValue={month} className="h-9 rounded-md border border-input bg-background px-2" />
            <select name="sector" defaultValue={sector ?? ""} aria-label="Sector" className="h-9 rounded-md border border-input bg-background px-2">
              <option value="">Toate sectoarele</option>
              {SECTORS.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}
            </select>
            <select name="site" defaultValue={siteId ?? ""} className="h-9 rounded-md border border-input bg-background px-2">
              <option value="">Toate obiectivele</option>
              {sites.map(s => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
            </select>
            <button className="h-9 rounded-md border px-3">Arată</button>
          </form>
          <a href={`/api/kpi?${qs}&format=csv`} className="h-9 rounded-md border px-3 flex items-center">CSV</a>
          <KpiActions month={month} canSend={USER_ADMIN_ROLES.includes(user.role)} />
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <Tile label="Alerte" value={String(t.alerts)} sub={`${t.confirmed} confirmate · ${t.escalated} escaladate`} />
        <Tile label="Alarme false" value={pct(t.alerts ? t.falseAlarm / t.alerts : null)} sub={`${t.falseAlarm} din ${t.alerts}`} />
        <Tile label="Preluare (mediană)" value={fmtSeconds(t.ack.median)} sub={`90% sub ${fmtSeconds(t.ack.p90)}`} />
        <Tile label="Preluate în țintă" value={pct(t.ackOnTime)} sub="ținta din procedură" />
        <Tile label="Decizie (mediană)" value={fmtSeconds(t.decide.median)} />
        <Tile label="Nepreluate" value={String(t.undecided)} />
        <Tile label="Sosire echipaj (mediană)" value={fmtSeconds(t.arrive.median)} sub={`${t.arrive.n} intervenții · 90% sub ${fmtSeconds(t.arrive.p90)}`} />
        <Tile label="Disponibilitate camere" value={pct(t.availability, 1)} sub={`${t.cameras} camere · ${Math.round(t.downtimeMin / 60)} h căzute`} />
        <Tile label="Alarme centrală / sesizări" value={`${t.alarmEvents} / ${t.incidents}`} />
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Alerte pe zi</CardTitle></CardHeader>
        <CardContent>
          <div className="flex items-end gap-[2px] h-40 border-b border-border" role="img" aria-label="Alerte pe zi">
            {k.byDay.map(d => (
              <div key={d.day} className="group relative flex-1 h-full flex items-end" title={`${d.day.split("-").reverse().join(".")}: ${d.count} alerte`}>
                <div className="w-full rounded-t-[4px] bg-[#257de0] dark:bg-[#338ced] group-hover:opacity-80" style={{ height: `${(d.count / maxDay) * 100}%`, minHeight: d.count ? 2 : 0 }} />
              </div>
            ))}
          </div>
          <div className="flex justify-between text-[11px] text-muted-foreground mt-1">
            <span>{from.toLocaleDateString("ro-RO")}</span>
            <span>maxim {maxDay} pe zi</span>
            <span>{new Date(to.getTime() - 1).toLocaleDateString("ro-RO")}</span>
          </div>
        </CardContent>
      </Card>

      {sectorRows.length > 1 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Pe sector</CardTitle></CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr><th className="text-left py-1 pr-3">Sector</th>{cols.map(c => <th key={c.head} className="text-right px-2 font-medium">{c.head}</th>)}</tr>
              </thead>
              <tbody className="tabular-nums">
                {sectorRows.map(r => (
                  <tr key={r.sector} className="border-t">
                    <td className="py-1.5 pr-3 whitespace-nowrap"><Link href={`/kpi?month=${month}&sector=${r.sector}`} className="hover:underline">{sectorLabel(r.sector)}</Link></td>
                    {cols.map(c => <td key={c.head} className="text-right px-2 whitespace-nowrap">{c.cell(r.k)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Pe obiectiv</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr><th className="text-left py-1 pr-3">Obiectiv</th>{cols.map(c => <th key={c.head} className="text-right px-2 font-medium">{c.head}</th>)}</tr>
            </thead>
            <tbody className="tabular-nums">
              {k.sites.map(s => (
                <tr key={s.siteId} className="border-t">
                  <td className="py-1.5 pr-3 whitespace-nowrap"><Link href={`/kpi?month=${month}&site=${s.siteId}`} className="hover:underline">{s.code} · {s.name}</Link>
                    {!sector && <span className="ml-2 text-[11px] text-muted-foreground">{sectorLabel(s.sector, true)}</span>}</td>
                  {cols.map(c => <td key={c.head} className="text-right px-2 whitespace-nowrap">{c.cell(s)}</td>)}
                </tr>
              ))}
              {k.sites.length > 1 && (
                <tr className="border-t font-semibold">
                  <td className="py-1.5 pr-3">Total</td>
                  {cols.map(c => <td key={c.head} className="text-right px-2 whitespace-nowrap">{c.cell(t)}</td>)}
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <div className="grid md:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle className="text-base">Pe tip de alertă</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm tabular-nums">
              <thead className="text-xs text-muted-foreground"><tr><th className="text-left py-1">Tip</th><th className="text-right">Alerte</th><th className="text-right">Alarme false</th></tr></thead>
              <tbody>
                {k.byType.map(r => (
                  <tr key={r.type} className="border-t"><td className="py-1.5">{r.label}</td><td className="text-right">{r.count}</td><td className="text-right">{r.falseAlarm} ({pct(r.count ? r.falseAlarm / r.count : null)})</td></tr>
                ))}
                {!k.byType.length && <tr><td className="py-2 text-muted-foreground italic">Nicio alertă în lună.</td></tr>}
              </tbody>
            </table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Pe dispecer</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm tabular-nums">
              <thead className="text-xs text-muted-foreground"><tr><th className="text-left py-1">Dispecer</th><th className="text-right">Alerte decise</th><th className="text-right">Preluare (mediană)</th><th className="text-right">90%</th></tr></thead>
              <tbody>
                {k.byDispatcher.map(r => (
                  <tr key={r.name} className="border-t"><td className="py-1.5">{r.name}</td><td className="text-right">{r.decided}</td><td className="text-right">{fmtSeconds(r.ack.median)}</td><td className="text-right">{fmtSeconds(r.ack.p90)}</td></tr>
                ))}
                {!k.byDispatcher.length && <tr><td className="py-2 text-muted-foreground italic">Nicio alertă decisă.</td></tr>}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </div>
      <p className="text-xs text-muted-foreground">
        Preluare = de la alertă până la „Preiau” (sau decizie). Disponibilitate = timpul în care camerele active au avut video și nu au fost acoperite.
        Alarme centrală = evenimentele noi primite de la centralele de alarmă ale obiectivului.
      </p>
    </div>
  );
}

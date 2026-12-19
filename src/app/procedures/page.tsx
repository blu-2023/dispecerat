import { prisma } from "@/lib/prisma";
import { getSessionUser } from "@/lib/session";
import { USER_ADMIN_ROLES } from "@/lib/constants";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EVENT_TYPES, parseSteps, parseTriggers, roleLabel } from "@/lib/procedures";
import { ProcedureEditor, ContactEditor, AddDefaults } from "./client";
import { SECTOR_BADGE, sectorLabel } from "@/lib/sectors";

export const dynamic = "force-dynamic";

const typeLabel = (t: string) => (t === "*" ? "orice alertă" : EVENT_TYPES.find(e => e.key === t)?.label ?? t);

export default async function ProceduresPage() {
  const user = await getSessionUser();
  const orgId = user.organizationId;
  const canEdit = USER_ADMIN_ROLES.includes(user.role);
  const [procedures, contacts, sites] = await Promise.all([
    prisma.procedure.findMany({ where: { organizationId: orgId }, include: { site: { select: { code: true, name: true } } }, orderBy: [{ sector: "asc" }, { siteId: "asc" }, { name: "asc" }] }),
    prisma.emergencyContact.findMany({ where: { organizationId: orgId }, include: { site: { select: { code: true, name: true } } }, orderBy: [{ siteId: "asc" }, { position: "asc" }, { createdAt: "asc" }] }),
    prisma.site.findMany({ where: { organizationId: orgId, active: true }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } }),
  ]);
  const siteOptions = sites.map(s => ({ id: s.id, label: `${s.code} · ${s.name}` }));

  return (
    <div className="space-y-6 max-w-6xl">
      <div>
        <h1 className="text-2xl font-bold">Proceduri și telefoane de urgență</h1>
        <p className="text-sm text-muted-foreground">
          Ce face dispecerul la fiecare tip de alertă. Procedura apare în alertă, cu pașii de bifat, telefoanele de sunat
          și cronometrul de reacție. Ordinea de prioritate: procedura obiectivului, apoi cea a sectorului (gaze sau
          fotovoltaic), apoi cea generală.
          {!canEdit && " Doar administratorii le pot modifica."}
        </p>
      </div>

      <div className="grid lg:grid-cols-[1.3fr_1fr] gap-6 items-start">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <CardTitle className="text-base">Proceduri ({procedures.length})</CardTitle>
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                {!procedures.some(p => p.sector === "GAZ") && <AddDefaults sector="GAZ" label="+ Standard gaze" />}
                {!procedures.some(p => p.sector === "FOTOVOLTAIC") && <AddDefaults sector="FOTOVOLTAIC" label="+ Standard fotovoltaic" />}
              </div>
            )}
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {procedures.map(p => (
              <div key={p.id} className={`rounded border p-3 ${p.active ? "" : "opacity-50"}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold flex items-center gap-2">
                      {p.name}
                      {p.sector && <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${SECTOR_BADGE[p.sector] ?? ""}`}>{sectorLabel(p.sector, true)}</span>}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {parseTriggers(p.triggers).map(typeLabel).join(", ")} · {p.site ? `${p.site.code} · ${p.site.name}` : "toate obiectivele"}
                      {" · "}preluare ≤ {p.ackTargetS} s · rezolvare ≤ {Math.round(p.closeTargetS / 60)} min
                    </div>
                  </div>
                  {canEdit && <ProcedureEditor sites={siteOptions} initial={{
                    id: p.id, name: p.name, siteId: p.siteId, sector: p.sector, triggers: parseTriggers(p.triggers), steps: parseSteps(p.steps),
                    ackTargetS: p.ackTargetS, closeTargetS: p.closeTargetS, active: p.active,
                  }} />}
                </div>
                <ol className="mt-2 list-decimal pl-5 space-y-0.5">
                  {parseSteps(p.steps).map((s, i) => (
                    <li key={i}>{s.text}{s.contactRole && <span className="ml-1 text-xs text-blue-600">☎ {roleLabel(s.contactRole)}</span>}</li>
                  ))}
                </ol>
              </div>
            ))}
            {!procedures.length && <div className="text-muted-foreground italic">Nicio procedură. Pornește de la cele standard pentru gaze sau parcuri fotovoltaice și modifică-le.</div>}
            {canEdit && <ProcedureEditor sites={siteOptions} />}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Telefoane de urgență ({contacts.length})</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <table className="w-full">
              <tbody>
                {contacts.map(c => (
                  <tr key={c.id} className="border-t align-top">
                    <td className="py-1.5 pr-2 text-muted-foreground whitespace-nowrap">{roleLabel(c.role)}</td>
                    <td className="py-1.5">
                      <div className="font-medium">{c.name}</div>
                      <div className="text-xs text-muted-foreground">{c.site ? `${c.site.code} · ${c.site.name}` : "toate obiectivele"}{c.notes ? ` · ${c.notes}` : ""}</div>
                    </td>
                    <td className="py-1.5 font-mono whitespace-nowrap">{c.phone}</td>
                    <td className="py-1.5 text-right">{canEdit && <ContactEditor sites={siteOptions} initial={{
                      id: c.id, role: c.role, name: c.name, phone: c.phone, siteId: c.siteId, notes: c.notes ?? "", position: c.position,
                    }} />}</td>
                  </tr>
                ))}
                {!contacts.length && <tr><td className="py-2 text-muted-foreground italic">Niciun telefon. Adaugă 112, dispeceratul ENGIE, echipajul.</td></tr>}
              </tbody>
            </table>
            {canEdit && <ContactEditor sites={siteOptions} />}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

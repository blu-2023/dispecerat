import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { snapshotUrl } from "@/lib/media";
import { LIST_LABEL, normalizePlate, type PlateList } from "@/lib/plates";
import { AddPlates, DeletePlate } from "./client";

export const dynamic = "force-dynamic";

type SP = { q?: string; list?: string; days?: string };

function since(days: number) {
  return new Date(Date.now() - days * 24 * 3600 * 1000);
}

const BADGE: Record<string, string> = {
  BLACK: "bg-red-600 text-white",
  WHITE: "bg-green-700 text-white",
};

export default async function PlatesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const orgId = await getOrgId();
  const sp = await searchParams;
  const q = normalizePlate(sp.q);
  const days = [1, 7, 30, 90].includes(Number(sp.days)) ? Number(sp.days) : 7;
  const listFilter = sp.list === "WHITE" || sp.list === "BLACK" ? sp.list : undefined;

  const [entries, reads] = await Promise.all([
    prisma.plateEntry.findMany({
      where: { organizationId: orgId, ...(listFilter && { list: listFilter }), ...(q && { plate: { contains: q } }) },
      orderBy: [{ list: "asc" }, { plate: "asc" }],
      take: 1000,
    }),
    prisma.plateRead.findMany({
      where: { camera: { organizationId: orgId }, createdAt: { gte: since(days) }, ...(q && { plate: { contains: q } }) },
      include: { camera: { select: { name: true, site: { select: { code: true } } } } },
      orderBy: { createdAt: "desc" },
      take: 300,
    }),
  ]);
  const now = new Date();

  return (
    <div className="space-y-6 max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Numere auto (ANPR)</h1>
          <p className="text-sm text-muted-foreground">
            Liste albe / negre și numerele citite. Citirea se pornește pe pagina camerei (secțiunea ANPR).
          </p>
        </div>
        <form className="flex gap-2 items-center text-sm">
          <input name="q" defaultValue={sp.q ?? ""} placeholder="caută număr, ex. B123" className="h-9 rounded-md border border-input bg-background px-2 w-48" />
          <select name="days" defaultValue={String(days)} className="h-9 rounded-md border border-input bg-background px-2">
            <option value="1">24 h</option><option value="7">7 zile</option><option value="30">30 zile</option><option value="90">90 zile</option>
          </select>
          <button className="h-9 rounded-md border px-3">Caută</button>
        </form>
      </div>

      <div className="grid lg:grid-cols-[1fr_1.4fr] gap-6 items-start">
        <Card>
          <CardHeader><CardTitle className="text-base">Liste ({entries.length})</CardTitle></CardHeader>
          <CardContent className="space-y-4 text-sm">
            <AddPlates />
            <div className="flex gap-2 text-xs">
              {[undefined, "BLACK", "WHITE"].map(l => (
                <Link key={l ?? "all"} href={`/plates?${new URLSearchParams({ ...(sp.q && { q: sp.q }), ...(l && { list: l }) })}`}
                  className={`rounded px-2 py-1 border ${listFilter === l ? "bg-muted font-medium" : ""}`}>
                  {l ? LIST_LABEL[l as PlateList] : "Toate"}
                </Link>
              ))}
            </div>
            <table className="w-full">
              <tbody>
                {entries.map(e => {
                  const expired = e.validUntil && e.validUntil < now;
                  return (
                    <tr key={e.id} className={`border-t ${expired ? "opacity-50" : ""}`}>
                      <td className="py-1.5 font-mono font-semibold">{e.plate}</td>
                      <td><span className={`rounded px-1.5 py-0.5 text-[11px] ${BADGE[e.list]}`}>{e.list === "BLACK" ? "neagră" : "albă"}</span></td>
                      <td className="text-muted-foreground">{e.label}</td>
                      <td className="text-xs text-muted-foreground whitespace-nowrap">
                        {e.validUntil ? `${expired ? "expirat" : "până la"} ${e.validUntil.toLocaleDateString("ro-RO")}` : ""}
                      </td>
                      <td className="text-right"><DeletePlate id={e.id} /></td>
                    </tr>
                  );
                })}
                {!entries.length && <tr><td className="py-3 text-muted-foreground italic">Niciun număr în liste.</td></tr>}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Numere citite ({reads.length})</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground text-left">
                <tr><th className="py-1">Ora</th><th>Număr</th><th>Cameră</th><th>Listă</th><th>Încredere</th><th></th></tr>
              </thead>
              <tbody>
                {reads.map(r => {
                  const snap = snapshotUrl(r.snapshotPath);
                  return (
                    <tr key={r.id} className="border-t">
                      <td className="py-1.5 whitespace-nowrap">{r.createdAt.toLocaleString("ro-RO")}</td>
                      <td className="font-mono font-semibold">{r.plate}</td>
                      <td>{r.camera.site.code} · {r.camera.name} <span className="text-xs text-muted-foreground">({r.source === "camera" ? "cameră" : "AI"})</span></td>
                      <td>
                        {r.list && <span className={`rounded px-1.5 py-0.5 text-[11px] ${BADGE[r.list]}`}>
                          {r.list === "BLACK" ? "neagră" : "albă"}{r.fuzzy ? ` ≈ ${r.matched}` : ""}
                        </span>}
                      </td>
                      <td>{Math.round(r.confidence * 100)}%</td>
                      <td className="text-right whitespace-nowrap">
                        {snap && <a href={snap} target="_blank" className="underline mr-2">poză</a>}
                        {r.detectionId && <Link href={`/detections/${r.detectionId}/report`} className="underline">alertă</Link>}
                      </td>
                    </tr>
                  );
                })}
                {!reads.length && <tr><td colSpan={6} className="py-3 text-muted-foreground italic">Niciun număr citit în perioada aleasă.</td></tr>}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

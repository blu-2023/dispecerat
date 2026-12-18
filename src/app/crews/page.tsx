import { getSessionUser } from "@/lib/session";
import { USER_ADMIN_ROLES } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import CrewsLive from "./client";

export const dynamic = "force-dynamic";

export default async function CrewsPage() {
  const user = await getSessionUser();
  const isAdmin = USER_ADMIN_ROLES.includes(user.role);
  const [sites, crews] = await Promise.all([
    prisma.site.findMany({ where: { organizationId: user.organizationId, active: true }, select: { id: true, code: true, name: true, lat: true }, orderBy: { code: "asc" } }),
    isAdmin ? prisma.crew.findMany({ where: { organizationId: user.organizationId }, select: { id: true, name: true, phone: true, telegramChat: true, token: true, active: true }, orderBy: { name: "asc" } }) : [],
  ]);
  return (
    <div className="space-y-4 max-w-7xl">
      <div>
        <h1 className="text-2xl font-bold">Echipaje de intervenție</h1>
        <p className="text-sm text-muted-foreground">
          Poziția echipajelor, trimiterea la obiectiv și ora de sosire. Obiectivele apar pe hartă după ce au coordonate GPS
          {sites.some(s => s.lat == null) ? ` (${sites.filter(s => s.lat == null).length} fără coordonate: Obiective → editare)` : ""}.
        </p>
      </div>
      <CrewsLive sites={sites.map(s => ({ id: s.id, label: `${s.code} · ${s.name}` }))} admin={isAdmin ? crews : null} />
    </div>
  );
}

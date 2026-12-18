import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import SiteMap from "./site-map";

export const dynamic = "force-dynamic";

export default async function SiteMapPage({ params }: { params: Promise<{ id: string }> }) {
  const orgId = await getOrgId();
  const { id } = await params;
  const site = await prisma.site.findUnique({
    where: { id },
    include: {
      cameras: {
        where: { enabled: true },
        select: { id: true, name: true, alarmType: true, mapX: true, mapY: true },
        orderBy: { position: "asc" },
      },
    },
  });
  if (!site || site.organizationId !== orgId) notFound();

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <Link href={`/sites/${site.id}`} className="text-sm text-blue-400 hover:underline">← {site.name}</Link>
          <h1 className="text-2xl font-bold">Hartă live · {site.code} {site.name}</h1>
        </div>
      </div>
      <SiteMap
        siteId={site.id}
        mapUrl={site.mapImage ? `/api/maps/${encodeURIComponent(site.mapImage)}` : null}
        cameras={site.cameras}
      />
    </div>
  );
}

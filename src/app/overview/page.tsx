import { getOrgId } from "@/lib/session";
import { loadOverview } from "@/lib/overview";
import OverviewLive from "./client";
import { normalizeSector } from "@/lib/sectors";

export const dynamic = "force-dynamic";

// All sites at a glance: alarm (red) / fault (amber) / ok, armed state,
// cameras online, open alerts, crews. Refreshes every 10 s.
export default async function OverviewPage({ searchParams }: { searchParams: Promise<{ sector?: string }> }) {
  const orgId = await getOrgId();
  const sites = await loadOverview(orgId);
  const sector = normalizeSector((await searchParams).sector);
  return <OverviewLive initial={JSON.parse(JSON.stringify(sites))} initialSector={sector} />;
}

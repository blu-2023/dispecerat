import { getOrgId } from "@/lib/session";
import { loadOverview } from "@/lib/overview";
import OverviewLive from "./client";

export const dynamic = "force-dynamic";

// All sites at a glance: alarm (red) / fault (amber) / ok, armed state,
// cameras online, open alerts, crews. Refreshes every 10 s.
export default async function OverviewPage() {
  const orgId = await getOrgId();
  const sites = await loadOverview(orgId);
  return <OverviewLive initial={JSON.parse(JSON.stringify(sites))} />;
}

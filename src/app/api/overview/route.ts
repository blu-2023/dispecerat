import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { loadOverview } from "@/lib/overview";

// GET — live state of all sites (polled by /overview).
export async function GET() {
  const session = await getServerSession(authOptions);
  const orgId = session?.user?.organizationId;
  if (!orgId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  return NextResponse.json({ now: new Date(), sites: await loadOverview(orgId) });
}

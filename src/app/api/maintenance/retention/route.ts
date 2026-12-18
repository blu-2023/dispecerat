import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { adminOrResponse } from "@/lib/admin-guard";
import { runRetention, sweepOldFiles } from "@/lib/retention";

// Deletes data older than each organization's retention.
//  - Worker token (x-yolo-token): all organizations, plus old orphan files.
//    The YOLO worker calls it once a day.
//  - Admin session: the admin's own organization, now.
export async function POST(request: NextRequest) {
  const token = request.headers.get("x-yolo-token");
  if (token) {
    if (token !== (process.env.YOLO_INGEST_TOKEN || "dev-token")) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    const orgs = await prisma.organization.findMany({ select: { id: true } });
    const results = [];
    for (const o of orgs) results.push({ organizationId: o.id, ...(await runRetention(o.id)) });
    const orphanFiles = await sweepOldFiles();
    return NextResponse.json({ results, orphanFiles });
  }
  const { user, error } = await adminOrResponse();
  if (error) return error;
  const counts = await runRetention(user.organizationId);
  return NextResponse.json(counts);
}

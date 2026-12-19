import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { normalizeSector } from "@/lib/sectors";
import { computeKpis, kpiCsv, monthRange } from "@/lib/kpi";

// GET ?month=YYYY-MM&site=…&sector=GAZ|FOTOVOLTAIC|ALTUL&format=csv|json — the monthly indicators.
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  const orgId = session?.user?.organizationId;
  if (!orgId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const sp = request.nextUrl.searchParams;
  const { from, to, month } = monthRange(sp.get("month"));
  const k = await computeKpis(orgId, from, to, sp.get("site") || null, normalizeSector(sp.get("sector")));
  if (sp.get("format") === "csv") {
    return new NextResponse(kpiCsv(k), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="indicatori-${month}.csv"`,
      },
    });
  }
  return NextResponse.json({ month, ...k });
}

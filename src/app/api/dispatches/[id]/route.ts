import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { advanceDispatch, DISPATCH_ACTIONS, type DispatchAction } from "@/lib/crews";

// POST { action: accept | arrive | close | cancel, outcome? } — from the console.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  const user = session?.user;
  if (!user?.organizationId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const { id } = await params;
  const body = await request.json().catch(() => null);
  if (!(DISPATCH_ACTIONS as readonly string[]).includes(body?.action)) return NextResponse.json({ error: "acțiune invalidă" }, { status: 400 });
  try {
    const d = await advanceDispatch({
      dispatchId: id, organizationId: user.organizationId, action: body.action as DispatchAction,
      outcome: typeof body.outcome === "string" ? body.outcome : null, by: user.name ?? null,
    });
    return NextResponse.json(d);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "eroare" }, { status: 400 });
  }
}

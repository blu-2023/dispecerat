import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { LEASE_MS } from "@/lib/worker-lease";

// YOLO workers ask every 10 s: "may I run detection?".
//  - free or expired lease → granted;
//  - the holder renews it;
//  - a primary takes it back from a standby (the standby stops on its next ask).
export async function POST(request: NextRequest) {
  if (request.headers.get("x-yolo-token") !== (process.env.YOLO_INGEST_TOKEN || "dev-token")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 80) : "";
  if (!name) return NextResponse.json({ error: "name lipsă" }, { status: 400 });
  const role = body.role === "standby" ? "standby" : "primary";
  const str = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 200) : null);
  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    const cur = await tx.workerLease.findUnique({ where: { role: "detector" } });
    const free = !cur || cur.expiresAt <= now;
    const mine = cur?.holder === name;
    const preempt = !free && !mine && role === "primary" && cur!.holderRole === "standby";
    if (free || mine || preempt) {
      const data = { holder: name, holderRole: role, actionsUrl: str(body.actionsUrl), wsUrl: str(body.wsUrl), expiresAt: new Date(now.getTime() + LEASE_MS) };
      await tx.workerLease.upsert({ where: { role: "detector" }, create: { role: "detector", ...data }, update: data });
      return { leader: true, holder: name, takeover: !mine && !!cur };
    }
    return { leader: false, holder: cur!.holder, until: cur!.expiresAt };
  });

  await prisma.systemNode.upsert({
    where: { kind_name: { kind: "worker", name } },
    create: { kind: "worker", name, lastSeen: now, info: JSON.stringify({ role, active: result.leader }) },
    update: { lastSeen: now, info: JSON.stringify({ ...(body.info ?? {}), role, active: result.leader }).slice(0, 4000) },
  });
  return NextResponse.json(result);
}

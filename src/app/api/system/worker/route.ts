import { NextResponse } from "next/server";
import { activeWorker } from "@/lib/worker-lease";

// Consoles: where to connect for live alerts (null = same host as the web app).
export async function GET() {
  const w = await activeWorker();
  return NextResponse.json({ wsUrl: w?.wsUrl ?? null, holder: w?.holder ?? null });
}

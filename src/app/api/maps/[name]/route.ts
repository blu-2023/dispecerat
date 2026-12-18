import { NextRequest, NextResponse } from "next/server";
import { readFile } from "fs/promises";
import { getSessionOrThrow } from "@/lib/session";
import { MAPS_DIR, safeFile } from "@/lib/media";

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml" };

export async function GET(_req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  try {
    await getSessionOrThrow();
  } catch {
    return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  }
  const { name } = await params;
  const full = safeFile(MAPS_DIR, name, /\.(png|jpe?g|webp|svg)$/i);
  if (!full) return NextResponse.json({ error: "Nume invalid" }, { status: 400 });
  try {
    const buf = await readFile(full);
    const ext = name.split(".").pop()!.toLowerCase();
    return new NextResponse(buf, {
      headers: {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Cache-Control": "private, max-age=86400",
        // SVG plans are shown as <img>; never let one run scripts if opened directly.
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
      },
    });
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}

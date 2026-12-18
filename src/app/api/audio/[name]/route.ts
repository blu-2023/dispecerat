import { NextRequest, NextResponse } from "next/server";
import { readFile } from "fs/promises";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AUDIO_DIR, safeFile } from "@/lib/media";

const MIME: Record<string, string> = { mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4" };

// Talk-down message: for the YOLO worker (token) and for preview in Setări (session).
export async function GET(request: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  const token = request.headers.get("x-yolo-token");
  const worker = token !== null && token === (process.env.YOLO_INGEST_TOKEN || "dev-token");
  const { name } = await params;
  if (!worker) {
    const session = await getServerSession(authOptions);
    const org = session?.user?.organizationId;
    // Only the organization's own message (file names carry the org id).
    if (!org || !name.startsWith(`talkdown-${org}-`)) {
      return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
    }
  }
  const full = safeFile(AUDIO_DIR, name, /\.(mp3|wav|ogg|m4a)$/i);
  if (!full) return NextResponse.json({ error: "Nume invalid" }, { status: 400 });
  try {
    const buf = await readFile(full);
    const ext = name.split(".").pop()!.toLowerCase();
    return new NextResponse(buf, { headers: { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "private, max-age=86400" } });
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}

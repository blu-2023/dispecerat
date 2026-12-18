import { NextRequest, NextResponse } from "next/server";
import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { Readable } from "stream";
import { getSessionOrThrow } from "@/lib/session";
import { CLIPS_DIR, safeFile } from "@/lib/media";

// Serves the 30 s event clips recorded by the YOLO worker, with HTTP Range
// support so the browser can seek. While a clip is still being recorded
// (<name>.part on disk) this answers 202, so the page can say so and retry.
export async function GET(req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  try {
    await getSessionOrThrow();
  } catch {
    return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  }
  const { name } = await params;
  const full = safeFile(CLIPS_DIR, name, /\.mp4$/i);
  if (!full) return NextResponse.json({ error: "Nume invalid" }, { status: 400 });

  let size: number;
  try {
    const s = await stat(full);
    if (!s.isFile()) throw new Error("not a file");
    size = s.size;
  } catch {
    try {
      await stat(full + ".part");
      return NextResponse.json({ recording: true }, { status: 202 });
    } catch {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
  }

  const headers: Record<string, string> = {
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
  };
  if (req.nextUrl.searchParams.get("download") === "1") {
    headers["Content-Disposition"] = `attachment; filename="${name}"`;
  }
  const range = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(size - 1, end);
    if (start > end) {
      return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    const body = Readable.toWeb(createReadStream(full, { start, end })) as ReadableStream;
    return new NextResponse(body, {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }
  const body = Readable.toWeb(createReadStream(full)) as ReadableStream;
  return new NextResponse(body, { headers: { ...headers, "Content-Length": String(size) } });
}

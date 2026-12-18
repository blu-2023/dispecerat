import { NextRequest, NextResponse } from "next/server";
import { mkdir, unlink, writeFile } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/prisma";
import { requireUserAdmin } from "@/lib/session";
import { AUDIO_DIR, safeFile } from "@/lib/media";

const MAX_BYTES = 5 * 1024 * 1024;
const EXT = /\.(mp3|wav|ogg|m4a)$/i;

async function adminOrg() {
  try {
    const user = await requireUserAdmin();
    return user.organizationId as string;
  } catch {
    return null;
  }
}

async function removeOld(name: string | null | undefined) {
  const old = name ? safeFile(AUDIO_DIR, name, EXT) : null;
  if (old) await unlink(old).catch(() => {});
}

// POST multipart (field "file"): the talk-down message (mp3/wav/ogg/m4a).
export async function POST(request: NextRequest) {
  const orgId = await adminOrg();
  if (!orgId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "lipsește fișierul" }, { status: 400 });
  const ext = file.name.match(EXT)?.[1]?.toLowerCase();
  if (!ext) return NextResponse.json({ error: "doar MP3, WAV, OGG sau M4A" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "maxim 5 MB" }, { status: 400 });

  await mkdir(AUDIO_DIR, { recursive: true });
  // New name on every upload, so the worker never plays a stale cached copy.
  const name = `talkdown-${orgId}-${Date.now()}.${ext}`;
  await writeFile(path.join(AUDIO_DIR, name), Buffer.from(await file.arrayBuffer()));
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { talkdownAudio: true } });
  await removeOld(org?.talkdownAudio);
  await prisma.organization.update({ where: { id: orgId }, data: { talkdownAudio: name } });
  return NextResponse.json({ talkdownAudio: name });
}

// DELETE: back to the built-in warning siren.
export async function DELETE() {
  const orgId = await adminOrg();
  if (!orgId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { talkdownAudio: true } });
  await removeOld(org?.talkdownAudio);
  await prisma.organization.update({ where: { id: orgId }, data: { talkdownAudio: null } });
  return NextResponse.json({ talkdownAudio: null });
}

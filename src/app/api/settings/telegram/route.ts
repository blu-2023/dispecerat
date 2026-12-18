import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUserAdmin } from "@/lib/session";
import { parseChats, telegram } from "@/lib/telegram";

async function adminOrg() {
  try { return (await requireUserAdmin()).organizationId as string; } catch { return null; }
}

export async function GET() {
  const orgId = await adminOrg();
  if (!orgId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { telegramBotToken: true, telegramChats: true } });
  return NextResponse.json({ botToken: org?.telegramBotToken ?? "", chats: org?.telegramChats ?? "" });
}

// PUT { botToken, chats } — save.  POST { botToken, chats } — send a test message (not saved).
export async function PUT(request: NextRequest) {
  const orgId = await adminOrg();
  if (!orgId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const token = String(body.botToken ?? "").trim();
  if (token && !/^\d+:[\w-]{20,}$/.test(token)) return NextResponse.json({ error: "token invalid (format 123456:ABC…)" }, { status: 400 });
  const chats = parseChats(body.chats);
  await prisma.organization.update({
    where: { id: orgId },
    data: { telegramBotToken: token || null, telegramChats: chats.join(",") || null },
  });
  return NextResponse.json({ botToken: token, chats: chats.join(",") });
}

export async function POST(request: NextRequest) {
  const orgId = await adminOrg();
  if (!orgId) return NextResponse.json({ error: "Neautorizat" }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const token = String(body.botToken ?? "").trim();
  const chats = parseChats(body.chats);
  if (!token || !chats.length) return NextResponse.json({ error: "completează tokenul și cel puțin un chat" }, { status: 400 });
  const results: { chat: string; ok: boolean; error?: string }[] = [];
  for (const chat of chats) {
    try {
      await telegram(token, "sendMessage", { chat_id: chat, text: "✅ Test dispecerat: notificările de alertă vor veni aici." });
      results.push({ chat, ok: true });
    } catch (e) {
      results.push({ chat, ok: false, error: e instanceof Error ? e.message : "eroare" });
    }
  }
  return NextResponse.json({ results });
}

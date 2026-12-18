import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { publicBaseUrl } from "@/lib/reports";
import { parseChats } from "@/lib/telegram";

// YOLO worker → where to send phone notifications, per organization.
export async function GET(request: NextRequest) {
  if (request.headers.get("x-yolo-token") !== (process.env.YOLO_INGEST_TOKEN || "dev-token")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const orgs = await prisma.organization.findMany({
    where: { telegramBotToken: { not: null }, telegramChats: { not: null } },
    select: { id: true, telegramBotToken: true, telegramChats: true },
  });
  return NextResponse.json({
    baseUrl: publicBaseUrl() || null,
    telegram: orgs.map(o => ({ organizationId: o.id, botToken: o.telegramBotToken, chats: parseChats(o.telegramChats) })),
  });
}

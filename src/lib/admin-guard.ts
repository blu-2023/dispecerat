import { NextResponse } from "next/server";
import { requireUserAdmin } from "@/lib/session";

/** The admin user, or a 401/403 response for API routes. */
export async function adminOrResponse() {
  try {
    return { user: await requireUserAdmin(), error: null };
  } catch (e) {
    const forbidden = e instanceof Error && e.message === "FORBIDDEN";
    return {
      user: null,
      error: NextResponse.json({ error: forbidden ? "Doar administratorii pot modifica" : "Neautorizat" }, { status: forbidden ? 403 : 401 }),
    };
  }
}

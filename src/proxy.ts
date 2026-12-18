// API guard (Next 16 "proxy" convention, formerly middleware).
//  - OBSERVATOR accounts are read-only: any write to /api is refused.
//  - When the organization requires 2FA, a user who has not set it up yet can
//    only read and configure 2FA until they do.
// Requests without a session pass through: the routes check the session or
// their own tokens (worker, crews, access control) themselves.
import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { AUTH_SECRET } from "@/lib/auth-secret";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const ALWAYS_ALLOWED = ["/api/auth", "/api/account/2fa"];

export async function proxy(request: NextRequest) {
  if (READ_METHODS.has(request.method)) return NextResponse.next();
  const { pathname } = request.nextUrl;
  if (ALWAYS_ALLOWED.some((p) => pathname.startsWith(p))) return NextResponse.next();

  const token = await getToken({ req: request, secret: AUTH_SECRET });
  if (!token?.id) return NextResponse.next();

  if (token.role === "OBSERVATOR") {
    return NextResponse.json({ error: "Cont de observator: doar citire" }, { status: 403 });
  }
  if (token.must2fa) {
    return NextResponse.json(
      { error: "Activează autentificarea în doi pași (meniul Securitate) înainte de a continua", code: "MUST_2FA" },
      { status: 403 }
    );
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*"],
};

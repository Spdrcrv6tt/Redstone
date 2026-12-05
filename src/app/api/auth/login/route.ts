import { NextResponse, type NextRequest } from "next/server";
import { clearFailures, clientKey, isLocked, recordFailure, verifyCredentials } from "@/server/auth/credentials";
import { SESSION_COOKIE, createSessionToken, getAuthSecret, sessionCookieOptions } from "@/server/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const key = clientKey(req);
  if (isLocked(key)) {
    return NextResponse.json({ error: "Too many failed attempts. Try again in 15 minutes." }, { status: 429 });
  }

  const body = (await req.json().catch(() => null)) as { username?: unknown; password?: unknown } | null;
  const username = typeof body?.username === "string" ? body.username.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!verifyCredentials(username, password)) {
    recordFailure(key);
    return NextResponse.json({ error: "That username and password don't match." }, { status: 401 });
  }
  clearFailures(key);

  const secret = getAuthSecret();
  if (!secret) return NextResponse.json({ error: "Authentication is not configured on this server." }, { status: 503 });

  const token = await createSessionToken(username, secret);
  // Native clients ask for the token itself and keep it in the Keychain; browsers get only the cookie.
  const native = req.headers.get("x-redstone-client") === "ios";
  const res = NextResponse.json(native ? { ok: true, token } : { ok: true });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
  return res;
}

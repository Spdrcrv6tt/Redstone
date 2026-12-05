import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, getAuthSecret, verifySessionToken } from "./session";

/**
 * Route-handler check. Browsers send the session cookie; the iOS app sends the same signed token
 * as `Authorization: Bearer`. The proxy already redirects pages; API routes answer 401.
 */
export async function requireAuth(req: NextRequest): Promise<NextResponse | null> {
  const secret = getAuthSecret();
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const token = bearer ?? req.cookies.get(SESSION_COOKIE)?.value;
  if (!secret || !token || !(await verifySessionToken(token, secret))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}

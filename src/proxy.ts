import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, getAuthSecret, verifySessionToken } from "@/server/auth/session";

const PUBLIC = new Set(["/login", "/api/auth/login"]);

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const secret = getAuthSecret();
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = secret && token ? await verifySessionToken(token, secret) : null;

  if (pathname === "/login") {
    return session ? NextResponse.redirect(new URL("/", req.url)) : NextResponse.next();
  }
  if (PUBLIC.has(pathname)) return NextResponse.next();

  if (!secret) {
    return new NextResponse("Authentication is not configured on this server.", { status: 503 });
  }
  if (session) return NextResponse.next();

  // API calls get a 401 from their own guard; pages go to the login screen.
  if (pathname.startsWith("/api/")) return NextResponse.next();

  const login = new URL("/login", req.url);
  if (pathname !== "/") login.searchParams.set("from", pathname + search);
  const res = NextResponse.redirect(login);
  if (token) res.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|brand/).*)"],
};

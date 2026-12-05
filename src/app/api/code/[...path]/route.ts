import { NextResponse, type NextRequest } from "next/server";
import { checkAccess } from "@/server/auth/access";
import { requireAuth } from "@/server/auth/guard";
import { agentFetch } from "@/server/code";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ path: string[] }> };

/** Redstone Code: everything under /api/code goes to the agent host, after the login and Access checks. */
async function handle(req: NextRequest, { params }: Ctx): Promise<Response> {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const access = await checkAccess(req.headers);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const { path } = await params;
  if (!path.every((p) => /^[\w.-]{1,80}$/.test(p))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const target = path[0] === "status" ? "/health" : `/${path.join("/")}${req.nextUrl.search}`;
  if (path[0] !== "status" && path[0] !== "sessions") return NextResponse.json({ error: "Not found" }, { status: 404 });

  const upstream = await agentFetch(target, {
    method: req.method,
    body: req.method === "POST" || req.method === "PATCH" ? await req.text() : undefined,
    signal: req.signal,
  });
  const type = upstream.headers.get("content-type") ?? "application/json";
  if (type.includes("ndjson")) {
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "Content-Type": type, "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
    });
  }
  return new Response(await upstream.text(), { status: upstream.status, headers: { "Content-Type": type } });
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;

import { type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { turnStream } from "@/server/ndjson";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 900;

/** Re-attach to a running (or just finished) reply, replaying events from ?from=N. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const { id } = await params;
  const from = Number(req.nextUrl.searchParams.get("from") ?? 0) || 0;
  return turnStream(id, from);
}

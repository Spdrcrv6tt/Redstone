import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { cleanTranscript, truncateReply, turnDone } from "@/server/live";
import { parseSettings } from "@/server/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ID = /^[\w-]{8,64}$/;

/**
 * Live voice checks, called by the voice worker with the user's token:
 * - turn: probability the user has finished speaking
 * - clean: the transcript cleaned up with the conversation as context
 * - truncate: cut an interrupted reply down to what was actually heard
 */
export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  const conversationId = typeof b.conversationId === "string" && ID.test(b.conversationId) ? b.conversationId : null;
  const heard = typeof b.heard === "string" ? b.heard.slice(0, 20_000) : "";

  try {
    if (b.action === "truncate") {
      if (!conversationId || typeof b.messageId !== "string") return NextResponse.json({ error: "conversationId and messageId are required." }, { status: 400 });
      return NextResponse.json({ truncated: truncateReply(conversationId, b.messageId, heard) });
    }
    const settings = parseSettings(b.settings as Record<string, unknown> | undefined);
    if (typeof settings === "string") return NextResponse.json({ error: settings }, { status: 400 });
    if (!heard.trim()) return NextResponse.json({ error: "Nothing was heard." }, { status: 400 });
    if (b.action === "turn") return NextResponse.json(await turnDone(conversationId, settings, heard, req.signal));
    if (b.action === "clean") return NextResponse.json(await cleanTranscript(conversationId, settings, heard, req.signal));
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

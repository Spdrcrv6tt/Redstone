import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { cleanDictation, cleanTranscript, judgePause, retractMessage, truncateReply, turnDone } from "@/server/live";
import { parseSettings } from "@/server/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ID = /^[\w-]{8,64}$/;

/**
 * Live voice checks, called by the voice worker with the user's token:
 * - judge: NDJSON, first {p} (chance the user has finished), then {text} (clean transcript)
 * - turn: probability the user has finished speaking
 * - clean: the transcript cleaned up with the conversation as context
 * - dictate: text dictated into the message box (the mic button), cleaned up the same way with the typed prompt
 * - truncate: cut an interrupted reply down to what was actually heard (or, with retract, take back
 *   the user message the reply answered, when the user wasn't done)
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
      if (b.retract === true) return NextResponse.json({ retracted: retractMessage(conversationId, b.messageId) });
      return NextResponse.json({ truncated: truncateReply(conversationId, b.messageId, heard) });
    }
    const settings = parseSettings(b.settings as Record<string, unknown> | undefined);
    if (typeof settings === "string") return NextResponse.json({ error: settings }, { status: 400 });
    if (!heard.trim()) return NextResponse.json({ error: "Nothing was heard." }, { status: 400 });
    if (b.action === "judge") {
      const encoder = new TextEncoder();
      const signal = req.signal;
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const line = (o: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(o)}\n`));
          try {
            for await (const part of judgePause(conversationId, settings, heard, b.interrupted === true, signal)) line(part);
          } catch (e) {
            if (!signal.aborted) line({ error: e instanceof Error ? e.message : String(e) });
          }
          try {
            controller.close();
          } catch {
            /* closed by the client */
          }
        },
      });
      return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform" } });
    }
    if (b.action === "turn") return NextResponse.json(await turnDone(conversationId, settings, heard, req.signal));
    if (b.action === "clean") return NextResponse.json(await cleanTranscript(conversationId, settings, heard, req.signal));
    if (b.action === "dictate") return NextResponse.json(await cleanDictation(conversationId, settings, heard, req.signal));
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

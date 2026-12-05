import "server-only";
import { getTurn, subscribe } from "./turns";
import type { ImageEvent, TurnEvent } from "@/lib/types";

const HEADERS = {
  "Content-Type": "application/x-ndjson; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
};

/**
 * Streams a turn's events from index `from`. Closing the connection only unsubscribes: the turn keeps
 * running on the server and can be re-attached with GET /api/turns/:id?from=N.
 */
export function turnStream(turnId: string, from = 0): Response {
  const turn = getTurn(turnId);
  if (!turn) return Response.json({ error: "That reply has finished and is no longer streaming." }, { status: 404 });
  const encoder = new TextEncoder();
  let unsubscribe = () => {};
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      unsubscribe = subscribe(turn, Math.max(0, from), (e: TurnEvent) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
        } catch {
          unsubscribe();
          return;
        }
        if (e.t === "turn_end") queueMicrotask(close);
      });
      if (turn.done && turn.events.at(-1)?.t === "turn_end") queueMicrotask(close);
      // Keeps proxies (Cloudflare) from closing a quiet connection while an image renders.
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode("\n"));
        } catch {
          clearInterval(heartbeat);
        }
      }, 15_000);
    },
    cancel() {
      clearInterval(heartbeat);
      unsubscribe();
    },
  });
  return new Response(stream, { headers: HEADERS });
}

export type { ImageEvent };

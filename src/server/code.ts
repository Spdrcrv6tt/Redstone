import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./store";

/** The Redstone Code agent host runs as John's user and leaves its port and key in agent.json. */
function handshake(): { port: number; key: string } | null {
  try {
    const h = JSON.parse(readFileSync(path.join(DATA_DIR, "agent.json"), "utf8")) as { port?: number; key?: string };
    return h.port && h.key ? { port: h.port, key: h.key } : null;
  } catch {
    return null;
  }
}

export async function agentFetch(pathAndQuery: string, init: { method?: string; body?: string; signal?: AbortSignal } = {}): Promise<Response> {
  const h = handshake();
  if (!h) return Response.json({ error: "Redstone Code isn't running on the PC." }, { status: 503 });
  try {
    return await fetch(`http://127.0.0.1:${h.port}${pathAndQuery}`, {
      method: init.method ?? "GET",
      headers: { "Content-Type": "application/json", "x-redstone-agent-key": h.key },
      body: init.body,
      signal: init.signal,
    });
  } catch {
    return Response.json({ error: "Redstone Code isn't running on the PC." }, { status: 503 });
  }
}

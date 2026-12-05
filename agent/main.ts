// Redstone Code agent host. Runs as John's Windows user and listens on 127.0.0.1 only. The Redstone server
// (which authenticates people) finds us through agent.json in the shared data folder and sends our key.
//
//   GET  /sessions                      list
//   POST /sessions {cwd,title,think}    create
//   GET  /sessions/:id                  meta + saved events
//   POST /sessions/:id/messages {text}  send (starts work, or queues it)
//   GET  /sessions/:id/events?from=N    NDJSON: saved events from N, then live ones
//   POST /sessions/:id/stop             stop the current work
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { HOME, MODEL, PORT, SHARED } from "./config.ts";
import { createSession, deleteSession, getSession, listSessions, type Think } from "./session.ts";

const key = randomBytes(24).toString("hex");
const THINK: Think[] = [false, "low", "medium", "high"];

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function json(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 2_000_000) break;
  }
  try {
    const v = JSON.parse(raw || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

async function route(req: IncomingMessage, res: ServerResponse) {
  if (req.headers["x-redstone-agent-key"] !== key) return send(res, 403, { error: "Forbidden" });
  const url = new URL(req.url ?? "/", "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] === "health") return send(res, 200, { online: true, model: MODEL, user: process.env.USERNAME, home: HOME });
  if (parts[0] !== "sessions") return send(res, 404, { error: "Not found" });

  if (parts.length === 1) {
    if (req.method === "GET") return send(res, 200, { sessions: listSessions() });
    if (req.method === "POST") {
      const b = await json(req);
      const s = createSession({
        cwd: typeof b.cwd === "string" ? b.cwd : undefined,
        title: typeof b.title === "string" ? b.title : undefined,
        think: THINK.includes(b.think as Think) ? (b.think as Think) : undefined,
      });
      if (typeof b.text === "string" && b.text.trim()) s.send(b.text);
      return send(res, 200, { session: s.meta });
    }
  }

  const s = getSession(parts[1] ?? "");
  if (!s) return send(res, 404, { error: "No such session." });
  const action = parts[2];
  if (!action && req.method === "GET") return send(res, 200, { session: s.meta, events: s.events });
  if (!action && req.method === "PATCH") {
    const b = await json(req);
    if (typeof b.title !== "string" || !b.title.trim()) return send(res, 400, { error: "title is required." });
    s.rename(b.title);
    return send(res, 200, { session: s.meta });
  }
  if (!action && req.method === "DELETE") return send(res, 200, { deleted: deleteSession(s.meta.id) });
  if (action === "messages" && req.method === "POST") {
    const b = await json(req);
    if (typeof b.text !== "string" || !b.text.trim()) return send(res, 400, { error: "text is required." });
    s.send(b.text);
    return send(res, 200, { session: s.meta });
  }
  if (action === "stop" && req.method === "POST") return send(res, 200, { stopped: s.stop() });
  if (action === "events" && req.method === "GET") {
    const from = Number(url.searchParams.get("from") ?? 0) || 0;
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform" });
    const write = (e: unknown) => res.write(JSON.stringify(e) + "\n");
    const unsubscribe = s.subscribe(from, write);
    const ping = setInterval(() => write({ t: "ping", at: Date.now() }), 15_000);
    req.on("close", () => {
      clearInterval(ping);
      unsubscribe();
    });
    return;
  }
  return send(res, 404, { error: "Not found" });
}

const server = createServer((req, res) => {
  route(req, res).catch((e) => {
    if (!res.headersSent) send(res, 500, { error: (e as Error).message });
    else res.end();
  });
});

server.listen(PORT, "127.0.0.1", () => {
  mkdirSync(SHARED, { recursive: true });
  writeFileSync(path.join(SHARED, "agent.json"), JSON.stringify({ port: PORT, key, pid: process.pid, user: process.env.USERNAME, startedAt: Date.now() }));
  console.log(`Redstone Code agent on 127.0.0.1:${PORT} as ${process.env.USERNAME}`);
});

"use client";

/** Redstone Code in the browser: types, the /api/code client, and the event log folded into a view. See agent/API.md. */

export type Think = false | "low" | "medium" | "high";

export interface Todo {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface SessionMeta {
  id: string;
  title: string;
  cwd: string;
  startCwd: string;
  model: string;
  think: Think;
  mode: "auto";
  createdAt: number;
  updatedAt: number;
  status: "idle" | "running";
  todos: Todo[];
  promptTokens?: number;
  /** The window promptTokens counts against (the agent reports it). */
  contextLimit?: number;
}

export interface CodeStatus {
  online: boolean;
  model?: string;
  user?: string;
  home?: string;
}

export type AgentEvent = { seq?: number; at: number } & (
  | { t: "user"; text: string }
  | { t: "assistant"; text: string; thinking?: string; ms: number; tokens?: number; tps?: number }
  | { t: "tool"; id: string; name: string; args: Record<string, unknown> }
  | { t: "tool_result"; id: string; name: string; ok: boolean; output: string; meta?: Record<string, unknown> }
  | { t: "todo"; items: Todo[] }
  | { t: "status"; status: "idle" | "running" }
  | { t: "error"; message: string }
  | { t: "compacted"; summary: string }
  | { t: "delta"; kind: "text" | "thinking"; d: string }
  | { t: "ping" }
);

/** The model's context window when the agent doesn't say (the shared Qwen4 tag is 128K since Dec 5, 2026). */
export const CONTEXT_TOKENS = 131072;

export const THINK_LEVELS: { value: Think; label: string }[] = [
  { value: false, label: "Off" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

export const thinkLabel = (t: Think) => THINK_LEVELS.find((l) => l.value === t)?.label ?? "Medium";

// ---------- API ----------

/** Why a /api/code call failed, so the page can say the right thing. */
export class CodeError extends Error {
  constructor(
    public kind: "access" | "login" | "offline" | "notfound" | "network" | "other",
    message: string,
    public status = 0
  ) {
    super(message);
  }
}

/**
 * Every /api/code request. Redirects are not followed: Cloudflare Access answers an expired sign-in with a redirect
 * to its login page (or an HTML page), which fetch can't use, so both mean "sign in with Access again".
 */
export async function codeFetch(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
      cache: "no-store",
      redirect: "manual",
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new CodeError("network", "Couldn't reach the Redstone server.");
  }
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
    throw new CodeError("access", "Your Cloudflare Access sign-in has expired.", res.status);
  }
  if (res.ok) return res;
  const isJson = (res.headers.get("content-type") ?? "").includes("json");
  const body = isJson ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
  if (res.status === 401 && body?.error === "Unauthorized") throw new CodeError("login", "Your session expired. Sign in again.", 401);
  if (res.status === 401 || (res.status === 403 && !isJson)) {
    throw new CodeError("access", body?.error ?? "Sign in with Cloudflare Access to use Redstone Code.", res.status);
  }
  if (res.status === 503) throw new CodeError("offline", body?.error ?? "Redstone Code isn't running on the PC.", 503);
  if (res.status === 404) throw new CodeError("notfound", body?.error ?? "Not found.", 404);
  throw new CodeError("other", body?.error ?? `The server answered ${res.status}.`, res.status);
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  return (await codeFetch(path, init)).json() as Promise<T>;
}

export const codeApi = {
  status: () => json<CodeStatus>("/api/code/status"),
  sessions: () => json<{ sessions: SessionMeta[] }>("/api/code/sessions"),
  session: (id: string) => json<{ session: SessionMeta; events: AgentEvent[] }>(`/api/code/sessions/${encodeURIComponent(id)}`),
  create: (body: { cwd?: string; title?: string; think?: Think; text?: string }) =>
    json<{ session: SessionMeta }>("/api/code/sessions", { method: "POST", body: JSON.stringify(body) }),
  send: (id: string, text: string) =>
    json<{ session: SessionMeta }>(`/api/code/sessions/${encodeURIComponent(id)}/messages`, { method: "POST", body: JSON.stringify({ text }) }),
  stop: (id: string) => json<{ stopped: boolean }>(`/api/code/sessions/${encodeURIComponent(id)}/stop`, { method: "POST" }),
  events: (id: string, from: number, signal: AbortSignal) =>
    codeFetch(`/api/code/sessions/${encodeURIComponent(id)}/events?from=${from}`, { signal }),
};

// ---------- The event log as a view ----------

export interface ToolResult {
  ok: boolean;
  output: string;
  meta?: Record<string, unknown>;
}

export type Item =
  | { k: "user"; key: string; text: string }
  | { k: "assistant"; key: string; text: string; thinking?: string; thinkMs?: number }
  | { k: "tool"; key: string; id: string; name: string; args: Record<string, unknown>; result?: ToolResult }
  | { k: "notice"; key: string; kind: "error" | "compacted"; text: string };

export interface Pending {
  id: string;
  text: string;
  /** Sent while the agent was busy, so it waits its turn. */
  queued: boolean;
}

export interface SessionView {
  items: Item[];
  /** Index in `items` of each tool call, by its id. */
  toolAt: Record<string, number>;
  todos: Todo[];
  status: "idle" | "running";
  /** The model step being written (deltas), replaced by the next saved event. */
  live: { text: string; thinking: string; thinkStart?: number; thinkEnd?: number };
  /** Messages sent from here that haven't come back as `user` events yet. */
  pending: Pending[];
  lastSeq: number;
}

const NO_LIVE: SessionView["live"] = { text: "", thinking: "" };

export const emptyView = (meta?: SessionMeta): SessionView => ({
  items: [],
  toolAt: {},
  todos: meta?.todos ?? [],
  status: meta?.status ?? "idle",
  live: NO_LIVE,
  pending: [],
  lastSeq: -1,
});

/** On reconnect the host sends the reply-so-far again as one delta, so start it over. */
export const resetLive = (v: SessionView): SessionView => (v.live === NO_LIVE ? v : { ...v, live: NO_LIVE });

/** Fold a batch of events into the view. Returns the same object when nothing changed. */
export function applyEvents(view: SessionView, events: AgentEvent[]): SessionView {
  let v = view;
  let items: Item[] | null = null;
  let toolAt: Record<string, number> | null = null;
  const edit = () => {
    if (!items) {
      items = [...v.items];
      toolAt = { ...v.toolAt };
    }
    return { items: items!, toolAt: toolAt! };
  };

  for (const e of events) {
    if (e.t === "ping") continue;
    if (e.t === "delta") {
      const live = { ...v.live };
      if (e.kind === "thinking") {
        live.thinking += e.d;
        live.thinkStart ??= e.at;
      } else {
        live.text += e.d;
        if (live.thinkStart !== undefined) live.thinkEnd ??= e.at;
      }
      v = { ...v, live };
      continue;
    }
    if (e.seq !== undefined) {
      if (e.seq <= v.lastSeq) continue; // already have it (a reconnect overlapped)
      v = { ...v, lastSeq: e.seq };
    }
    const live = v.live;
    if (live !== NO_LIVE) v = { ...v, live: NO_LIVE };
    const key = `e${e.seq ?? `${e.at}-${Math.random()}`}`;

    switch (e.t) {
      case "user": {
        edit().items.push({ k: "user", key, text: e.text });
        const i = v.pending.findIndex((p) => p.text.trim() === e.text.trim());
        if (i >= 0) v = { ...v, pending: v.pending.filter((_, k) => k !== i) };
        break;
      }
      case "assistant": {
        if (!e.text && !e.thinking) break;
        let thinkMs: number | undefined;
        if (e.thinking) {
          if (live.thinkStart !== undefined) thinkMs = (live.thinkEnd ?? e.at) - live.thinkStart;
          // Loaded from the log: the step's time, split by how much of it was reasoning.
          else thinkMs = Math.round((e.ms * e.thinking.length) / (e.thinking.length + e.text.length));
        }
        edit().items.push({ k: "assistant", key, text: e.text, thinking: e.thinking, thinkMs });
        break;
      }
      case "tool": {
        const ed = edit();
        ed.toolAt[e.id] = ed.items.length;
        ed.items.push({ k: "tool", key, id: e.id, name: e.name, args: e.args ?? {} });
        break;
      }
      case "tool_result": {
        const ed = edit();
        const at = ed.toolAt[e.id];
        const result = { ok: e.ok, output: e.output, meta: e.meta };
        const prev = at === undefined ? undefined : ed.items[at];
        if (prev?.k === "tool") ed.items[at] = { ...prev, result };
        else {
          ed.toolAt[e.id] = ed.items.length;
          ed.items.push({ k: "tool", key, id: e.id, name: e.name, args: {}, result });
        }
        break;
      }
      case "todo":
        v = { ...v, todos: e.items ?? [] };
        break;
      case "status":
        v = { ...v, status: e.status };
        break;
      case "error":
        edit().items.push({ k: "notice", key, kind: "error", text: e.message });
        if (e.message === "Stopped.") v = { ...v, pending: [] };
        break;
      case "compacted":
        edit().items.push({ k: "notice", key, kind: "compacted", text: e.summary });
        break;
    }
  }
  return items ? { ...v, items, toolAt: toolAt! } : v;
}

// ---------- Display helpers ----------

export function baseName(p: string): string {
  return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
}

/** A folder for a narrow column: home becomes ~, and long paths keep their last two folders. */
export function shortPath(p: string, home?: string): string {
  let out = p;
  if (home && p.toLowerCase().startsWith(home.toLowerCase())) out = "~" + p.slice(home.length);
  if (out.length > 34) {
    const parts = out.split(/[\\/]/).filter(Boolean);
    if (parts.length > 2) out = `...\\${parts.slice(-2).join("\\")}`;
  }
  return out || p;
}

export function samePath(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

export function when(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export const hasOpenTodos = (todos: Todo[]) => todos.some((t) => t.status !== "completed");

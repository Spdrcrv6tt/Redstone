// A Redstone Code session: the conversation with the model, the tool loop, and an event log the apps can
// replay and follow. Sessions live on this PC and keep working when no app is connected.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { CONTEXT, DATA, KEEP_ALIVE, MAX_STEPS, MODEL, OLLAMA, STALL_MS, THINK_LIMIT } from "./config.ts";
import { COMPACT_PROMPT, systemPrompt } from "./prompt.ts";
import { IMPLS, TOOL_DEFS, type Todo } from "./tools.ts";

export type Think = false | "low" | "medium" | "high";
export type Mode = "auto";

export interface Meta {
  id: string;
  title: string;
  cwd: string;
  startCwd: string;
  model: string;
  think: Think;
  mode: Mode;
  createdAt: number;
  updatedAt: number;
  status: "idle" | "running";
  todos: Todo[];
  promptTokens?: number;
}

interface ToolCall {
  function: { name: string; arguments: Record<string, unknown> | string };
}

interface Msg {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  thinking?: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
  images?: string[];
}

/** Saved events have a sequence number; `delta` and `ping` are live only. */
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

const sessions = new Map<string, Session>();
const dir = (id: string) => path.join(DATA, "sessions", id);

export function listSessions(): Meta[] {
  const root = path.join(DATA, "sessions");
  if (!existsSync(root)) return [];
  const out: Meta[] = [];
  for (const id of readdirSync(root)) {
    const live = sessions.get(id);
    if (live) {
      out.push(live.meta);
      continue;
    }
    try {
      out.push(JSON.parse(readFileSync(path.join(root, id, "meta.json"), "utf8")) as Meta);
    } catch {
      /* half-written: skip */
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getSession(id: string): Session | null {
  if (!/^[\w-]{8,64}$/.test(id)) return null;
  const live = sessions.get(id);
  if (live) return live;
  if (!existsSync(path.join(dir(id), "meta.json"))) return null;
  const s = Session.load(id);
  sessions.set(id, s);
  return s;
}

export function createSession(opts: { cwd?: string; title?: string; think?: Think; model?: string }): Session {
  const cwd = opts.cwd && existsSync(opts.cwd) ? path.resolve(opts.cwd) : path.join(process.env.USERPROFILE || "C:\\", "");
  const now = Date.now();
  const meta: Meta = {
    id: randomUUID(),
    title: opts.title?.trim() || "New session",
    cwd,
    startCwd: cwd,
    model: opts.model || MODEL,
    think: opts.think ?? "medium",
    mode: "auto",
    createdAt: now,
    updatedAt: now,
    status: "idle",
    todos: [],
  };
  const s = new Session(meta, [{ role: "system", content: systemPrompt({ cwd, model: meta.model }) }], []);
  s.save();
  sessions.set(meta.id, s);
  return s;
}

export class Session {
  meta: Meta;
  history: Msg[];
  events: AgentEvent[];
  private listeners = new Set<(e: AgentEvent) => void>();
  private queue: string[] = [];
  private abort: AbortController | null = null;
  private seen = new Map<string, number>();
  /** The last screenshot's geometry (for computer clicks). */
  screen: import("./desktop.ts").ScreenMap | null = null;
  /** The reply being written right now, for apps that attach mid-step. */
  partial = { text: "", thinking: "" };

  constructor(meta: Meta, history: Msg[], events: AgentEvent[]) {
    this.meta = meta;
    this.history = history;
    this.events = events;
  }

  static load(id: string): Session {
    const d = dir(id);
    const meta = JSON.parse(readFileSync(path.join(d, "meta.json"), "utf8")) as Meta;
    const history = JSON.parse(readFileSync(path.join(d, "history.json"), "utf8")) as Msg[];
    const events: AgentEvent[] = existsSync(path.join(d, "events.jsonl"))
      ? readFileSync(path.join(d, "events.jsonl"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as AgentEvent)
      : [];
    meta.status = "idle"; // a restart ends whatever was running
    return new Session(meta, history, events);
  }

  save() {
    const d = dir(this.meta.id);
    mkdirSync(d, { recursive: true });
    writeFileSync(path.join(d, "meta.json"), JSON.stringify(this.meta, null, 1));
    writeFileSync(path.join(d, "history.json"), JSON.stringify(this.history));
  }

  subscribe(from: number, fn: (e: AgentEvent) => void): () => void {
    for (const e of this.events) if ((e.seq ?? 0) >= from) fn(e);
    if (this.meta.status === "running" && (this.partial.text || this.partial.thinking)) {
      if (this.partial.thinking) fn({ t: "delta", kind: "thinking", d: this.partial.thinking, at: Date.now() });
      if (this.partial.text) fn({ t: "delta", kind: "text", d: this.partial.text, at: Date.now() });
    }
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: AgentEvent) {
    if (e.t !== "delta" && e.t !== "ping") {
      e.seq = this.events.length;
      this.events.push(e);
      try {
        mkdirSync(dir(this.meta.id), { recursive: true });
        appendFileSync(path.join(dir(this.meta.id), "events.jsonl"), JSON.stringify(e) + "\n");
      } catch {
        /* the log is best effort; the session goes on */
      }
    }
    for (const fn of this.listeners) fn(e);
  }

  private setStatus(status: "idle" | "running") {
    this.meta.status = status;
    this.meta.updatedAt = Date.now();
    this.save();
    this.emit({ t: "status", status, at: Date.now() });
  }

  send(text: string) {
    const clean = text.trim();
    if (!clean) return;
    if (this.meta.title === "New session") this.meta.title = clean.replace(/\s+/g, " ").slice(0, 60);
    this.queue.push(clean);
    if (this.meta.status !== "running") void this.run();
  }

  stop(): boolean {
    this.queue = [];
    if (!this.abort) return false;
    this.abort.abort();
    return true;
  }

  private async run() {
    this.setStatus("running");
    try {
      while (this.queue.length) {
        const text = this.queue.shift()!;
        this.emit({ t: "user", text, at: Date.now() });
        // The folder goes with every message (the system prompt only knows where the session started).
        this.history.push({ role: "user", content: `[Working folder: ${this.meta.cwd}]\n${text}` });
        this.save();
        this.abort = new AbortController();
        try {
          await this.loop(this.abort.signal);
        } catch (e) {
          if (!this.abort.signal.aborted) this.emit({ t: "error", message: (e as Error).message, at: Date.now() });
        }
        if (this.abort.signal.aborted) this.emit({ t: "error", message: "Stopped.", at: Date.now() });
        this.abort = null;
      }
    } finally {
      this.partial = { text: "", thinking: "" };
      this.setStatus("idle");
    }
  }

  private async loop(signal: AbortSignal) {
    const session = this;
    const ctx = {
      cwd: this.meta.cwd,
      setCwd: (d: string) => {
        ctx.cwd = d;
        this.meta.cwd = d;
      },
      seen: this.seen,
      signal,
      todo: (items: Todo[]) => {
        this.meta.todos = items;
        this.emit({ t: "todo", items, at: Date.now() });
      },
      // Kept on the session, so a click in the next message still maps to the last screenshot.
      get screen() {
        return session.screen;
      },
      set screen(v) {
        session.screen = v;
      },
    };
    let nudges = 0;
    for (let step = 0; step < MAX_STEPS; step++) {
      if (signal.aborted) return;
      if ((this.meta.promptTokens ?? 0) > CONTEXT * 0.75) await this.compact(signal);

      const started = Date.now();
      const reply = await this.chat(this.history, signal, true);
      if (reply.promptTokens !== undefined) this.meta.promptTokens = reply.promptTokens + (reply.tokens ?? 0);
      const assistant: Msg = { role: "assistant", content: reply.text };
      // Only the end of long reasoning is kept: it's the conclusion that matters, and it all costs context.
      if (reply.thinking) assistant.thinking = reply.thinking.length > 4000 ? `...${reply.thinking.slice(-4000)}` : reply.thinking;
      if (reply.calls.length) assistant.tool_calls = reply.calls;
      this.history.push(assistant);
      this.partial = { text: "", thinking: "" };
      if (reply.text || reply.thinking)
        this.emit({ t: "assistant", text: reply.text, thinking: reply.thinking || undefined, ms: Date.now() - started, tokens: reply.tokens, tps: reply.tps, at: Date.now() });
      this.save();
      if (!reply.calls.length && !reply.text) {
        // Thought without acting (cut off, or ran out of room). Push it to act, twice at most.
        if (nudges++ < 2) {
          this.history.push({
            role: "user",
            content: "[Redstone Code, not from John] You've been thinking a long time without acting. Stop deliberating: make the next tool call now, or give John your answer with what you know so far.",
          });
          continue;
        }
        this.emit({ t: "error", message: "The model kept thinking without acting, so this stopped. Send a message to steer it.", at: Date.now() });
        return;
      }
      if (!reply.calls.length) return;

      for (const call of reply.calls) {
        if (signal.aborted) return;
        const name = call.function.name;
        let args: Record<string, unknown> = {};
        try {
          args = typeof call.function.arguments === "string" ? JSON.parse(call.function.arguments) : call.function.arguments ?? {};
        } catch {
          args = {};
        }
        const id = randomUUID().slice(0, 8);
        this.emit({ t: "tool", id, name, args, at: Date.now() });
        const impl = IMPLS[name];
        let result;
        try {
          result = impl ? await impl(args, ctx) : { ok: false, output: `There's no tool called ${name}.` };
        } catch (e) {
          result = { ok: false, output: `${name} failed: ${(e as Error).message}` };
        }
        this.emit({ t: "tool_result", id, name, ok: result.ok, output: result.output.slice(0, 6000), meta: result.meta, at: Date.now() });
        this.history.push({ role: "tool", tool_name: name, content: result.output });
        if (result.images?.length) {
          // Images ride on a message right after the result (tool messages can't carry them).
          this.history.push({ role: "user", content: `[Image from ${name}]`, images: result.images });
          this.pruneImages();
        }
        this.save();
      }
    }
    this.emit({ t: "error", message: `Stopped after ${MAX_STEPS} steps. Send a message to keep going.`, at: Date.now() });
  }

  /** Keep only the newest few images in the history: each one costs a lot of context. */
  private pruneImages(keep = 3) {
    let seen = 0;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const m = this.history[i];
      if (!m.images?.length) continue;
      if (++seen > keep) {
        delete m.images;
        m.content = `${m.content} (no longer attached)`;
      }
    }
  }

  /** One model call, streamed. Thinking and text deltas go to the apps as they arrive. */
  private async chat(messages: Msg[], signal: AbortSignal, withTools: boolean) {
    const body: Record<string, unknown> = {
      model: this.meta.model,
      messages,
      stream: true,
      keep_alive: KEEP_ALIVE,
      options: { num_predict: 16_384 },
    };
    if (withTools) body.tools = TOOL_DEFS;
    if (this.meta.think !== undefined) body.think = this.meta.think;
    // A small model can spiral: minutes of reasoning and no action. Past the limit, cut it off (the loop then
    // tells it to act).
    const cut = new AbortController();
    let overthought = false;
    // Minutes with no bytes from Ollama: cut the step off and say why, instead of Node's bare "terminated".
    let stalled = false;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    const kick = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        cut.abort();
      }, STALL_MS);
    };
    kick();
    try {
      return await this.stream(body, signal, cut, kick, () => stalled, () => overthought, () => {
        overthought = true;
        cut.abort();
      });
    } catch (e) {
      if (stalled && !signal.aborted) throw new Error(await stallMessage());
      if ((e as Error).message === "terminated" && !signal.aborted)
        throw new Error("The connection to Ollama dropped in the middle of a reply (it may have restarted or run out of GPU memory). Send a message to try again.");
      throw e;
    } finally {
      clearTimeout(stallTimer);
    }
  }

  private async stream(
    body: Record<string, unknown>,
    signal: AbortSignal,
    cut: AbortController,
    kick: () => void,
    stalled: () => boolean,
    overthought: () => boolean,
    cutThinking: () => void
  ) {
    const res = await fetch(`${OLLAMA}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, cut.signal]),
    });
    if (!res.ok || !res.body) throw new Error((await res.text().catch(() => "")).slice(0, 300) || `Ollama answered ${res.status}`);
    let text = "";
    let thinking = "";
    const calls: ToolCall[] = [];
    let promptTokens: number | undefined;
    let tokens: number | undefined;
    let tps: number | undefined;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (e) {
        if (overthought() && !stalled() && !signal.aborted) break;
        throw e;
      }
      const { done, value } = chunk;
      if (done) break;
      kick();
      if (!overthought() && !text && !calls.length && thinking.length > THINK_LIMIT) {
        cutThinking();
        continue;
      }
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const c = JSON.parse(line) as {
          message?: { content?: string; thinking?: string; tool_calls?: ToolCall[] };
          done?: boolean;
          prompt_eval_count?: number;
          eval_count?: number;
          eval_duration?: number;
          error?: string;
        };
        if (c.error) throw new Error(c.error);
        const m = c.message;
        if (m?.thinking) {
          thinking += m.thinking;
          this.partial.thinking += m.thinking;
          this.emit({ t: "delta", kind: "thinking", d: m.thinking, at: Date.now() });
        }
        if (m?.content) {
          text += m.content;
          this.partial.text += m.content;
          this.emit({ t: "delta", kind: "text", d: m.content, at: Date.now() });
        }
        if (m?.tool_calls?.length) calls.push(...m.tool_calls);
        if (c.done) {
          promptTokens = c.prompt_eval_count;
          tokens = c.eval_count;
          tps = c.eval_count && c.eval_duration ? Math.round((c.eval_count / (c.eval_duration / 1e9)) * 10) / 10 : undefined;
        }
      }
    }
    return { text: text.trim(), thinking: thinking.trim(), calls, promptTokens, tokens, tps, overthought: overthought() };
  }

  /** Near the context limit: replace the history with a summary written by the model. */
  private async compact(signal: AbortSignal) {
    const reply = await this.chat([...this.history, { role: "user", content: COMPACT_PROMPT }], signal, false);
    const summary = reply.text || "(no summary)";
    // John's last real message (not an image attached for a tool), which carries the working folder.
    const lastUser = [...this.history].reverse().find((m) => m.role === "user" && !m.images && !m.content.startsWith("[Image from"));
    this.history = [
      this.history[0],
      { role: "user", content: `[Earlier in this session, summarized]\n${summary}\n\n[John's latest request]\n${lastUser?.content ?? ""}` },
      { role: "assistant", content: "Picking up from the summary." },
      { role: "user", content: "Continue." },
    ];
    this.meta.promptTokens = 0;
    this.emit({ t: "compacted", summary, at: Date.now() });
    this.save();
  }
}

/** Why a step stalled, for John: Ollama went quiet, and what the GPU looked like at that moment. */
async function stallMessage(): Promise<string> {
  const gpu = await new Promise<string>((resolve) => {
    execFile(
      "nvidia-smi",
      ["--query-gpu=memory.used,memory.total,utilization.gpu", "--format=csv,noheader,nounits"],
      { timeout: 5000, windowsHide: true },
      (err, out) => {
        const m = !err && /(\d+),\s*(\d+),\s*(\d+)/.exec(String(out));
        resolve(m ? ` The GPU had ${(Number(m[1]) / 1024).toFixed(1)} of ${(Number(m[2]) / 1024).toFixed(1)} GB in use and was ${m[3]}% busy.` : "");
      }
    );
  });
  const minutes = Math.round(STALL_MS / 6000) / 10;
  return `The model stopped answering for ${minutes} minute${minutes === 1 ? "" : "s"}, so this step was cut off.${gpu} Something else is probably using the GPU (image generation, a render or another model). Send a message to try again once it's free.`;
}

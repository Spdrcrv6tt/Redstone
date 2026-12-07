// A Redstone Code session: the conversation with the model, the tool loop, and an event log the apps can
// replay and follow. Sessions live on this PC and keep working when no app is connected.
//
// Context: the window is managed every step (context.ts). Old reasoning is never sent back, long output goes to
// files, old tool results are cleared in one pass at CLEAR_AT, and the session is summarized at COMPACT_AT with
// the full transcript kept on disk. The task tool runs a helper in a fresh context and keeps only its report.
// An idle session's cache leaves the GPU on its own: llama.cpp moves it to system RAM when another session or
// chat takes the model (LLAMA_ARG_CACHE_RAM), and the transcript on disk can always rebuild it.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  BUDGET,
  CLEAR_AT,
  CLEAR_GAP,
  COMPACT_AT,
  CONTEXT,
  DATA,
  KEEP_ALIVE,
  KEEP_RESULTS,
  MAX_STEPS,
  MAX_TASK_STEPS,
  MODEL,
  OLLAMA,
  STALL_MS,
  THINK_LIMIT,
} from "./config.ts";
import { clearOld, estimate, fit, recentSteps, Spill, transcript, wire, type Msg, type ToolCall } from "./context.ts";
import { CHECKED_LINE, checkWord, COMPACT_PROMPT, FINISH_CHECK, systemPrompt, taskPrompt } from "./prompt.ts";
import { IMPLS, TASK_TOOL_DEFS, TOOL_DEFS, type ShellRun, type Todo, type ToolContext, type ToolResult } from "./tools.ts";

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
  /** Context in use after the last step (tokens), and the window it's counted against. */
  promptTokens?: number;
  contextLimit?: number;
  /** Files written or edited in this session, newest last. */
  files?: string[];
}

/** Saved events have a sequence number; `delta` and `ping` are live only. Tool events with `parent` belong to
 *  a helper working on that task call. */
export type AgentEvent = { seq?: number; at: number } & (
  | { t: "user"; text: string }
  | { t: "assistant"; text: string; thinking?: string; ms: number; tokens?: number; tps?: number }
  | { t: "tool"; id: string; name: string; args: Record<string, unknown>; parent?: string }
  | { t: "tool_result"; id: string; name: string; ok: boolean; output: string; meta?: Record<string, unknown>; parent?: string }
  | { t: "todo"; items: Todo[] }
  | { t: "status"; status: "idle" | "running" }
  | { t: "error"; message: string }
  | { t: "compacted"; summary: string }
  | { t: "context"; action: "cleared" | "compacted"; before: number; after: number; limit: number }
  | { t: "delta"; kind: "text" | "thinking"; d: string }
  | { t: "ping" }
);

/** One tool loop: the session's own conversation, or a helper's for a task call. */
interface Run {
  history: Msg[];
  tools: typeof TOOL_DEFS;
  maxSteps: number;
  ctx: ToolContext;
  /** A helper's task call id. Its tool rows carry it, and its text isn't streamed as the reply. */
  parent?: string;
  /** A helper out of room: its next answer is its report. */
  wrapUp?: boolean;
  /** Context size right after the last clearing pass (a helper's own; the session keeps its own). */
  lastClear?: number;
}

const sessions = new Map<string, Session>();
const dir = (id: string) => path.join(DATA, "sessions", id);
/** Ollama's errors for a tool call the model wrote malformed (its XML/JSON tool-call parsers). Seen Dec 7, 2026:
 *  "expected element type <function> but have <parameter>". */
export const BAD_TOOL_CALL = /expected element type|XML syntax error|error parsing tool call|failed to parse (?:tool|function)/i;
const toolChars = new Map<unknown, number>();
const fixedChars = (tools: unknown) => {
  let n = toolChars.get(tools);
  if (n === undefined) toolChars.set(tools, (n = JSON.stringify(tools).length));
  return n;
};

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

/** Stops a session if it's working and removes it, its history and its saved outputs from the PC. */
export function deleteSession(id: string): boolean {
  if (!/^[\w-]{8,64}$/.test(id)) return false;
  const live = sessions.get(id);
  if (live) {
    live.stop();
    live.closeAll();
    sessions.delete(id);
  }
  if (!existsSync(dir(id))) return false;
  rmSync(dir(id), { recursive: true, force: true });
  return true;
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
    contextLimit: CONTEXT,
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
  /** Recent shell commands (session and helpers), so a file they changed is known to be the agent's own doing. */
  private shellRuns: ShellRun[] = [];
  /** Reads still in the model's context (cleared with old results), so an unchanged file isn't sent twice. */
  private reads = new Map<string, number>();
  private spill: Spill;
  /** Real tokens per estimated token, learned from every model call. */
  private ratio = 1;
  /** Context size right after the last clearing pass: the next pass waits until the context has grown well past
   *  it, so the model re-reads its context once per pass instead of on every step. */
  private lastClear = 0;
  /** The last screenshot's geometry (for computer clicks). */
  screen: import("./desktop.ts").ScreenMap | null = null;
  /** The reply being written right now, for apps that attach mid-step. */
  partial = { text: "", thinking: "" };

  constructor(meta: Meta, history: Msg[], events: AgentEvent[]) {
    this.meta = meta;
    this.history = history;
    this.events = events;
    this.spill = new Spill(path.join(dir(meta.id), "out"));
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
    meta.contextLimit = CONTEXT;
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

  rename(title: string) {
    this.meta.title = title.replace(/\s+/g, " ").trim().slice(0, 80);
    this.save();
  }

  /** Ends every attached stream (the session is being deleted). */
  closeAll() {
    this.listeners.clear();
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
        const signal = this.abort.signal;
        try {
          await this.loop({ history: this.history, tools: TOOL_DEFS, maxSteps: MAX_STEPS, ctx: this.mainContext(signal) }, signal);
        } catch (e) {
          if (!signal.aborted) this.emit({ t: "error", message: (e as Error).message, at: Date.now() });
        }
        if (signal.aborted) this.emit({ t: "error", message: "Stopped.", at: Date.now() });
        this.abort = null;
      }
    } finally {
      this.partial = { text: "", thinking: "" };
      this.setStatus("idle");
    }
  }

  private mainContext(signal: AbortSignal): ToolContext {
    const session = this;
    return {
      get cwd() {
        return session.meta.cwd;
      },
      setCwd(d: string) {
        session.meta.cwd = d;
      },
      seen: this.seen,
      shellRuns: this.shellRuns,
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
      spill: (label, text) => this.spill.save(label, text),
      reads: this.reads,
    };
  }

  /** A helper's tools: its own folder and read tracking, the session's screen and files. */
  private helperContext(signal: AbortSignal): ToolContext {
    const session = this;
    let cwd = this.meta.cwd;
    return {
      get cwd() {
        return cwd;
      },
      setCwd(d: string) {
        cwd = d;
      },
      seen: new Map(),
      shellRuns: this.shellRuns,
      signal,
      todo: () => undefined,
      get screen() {
        return session.screen;
      },
      set screen(v) {
        session.screen = v;
      },
      spill: (label, text) => this.spill.save(label, text),
      reads: new Map(),
    };
  }

  /** Steps until the model answers without calling a tool. Returns its last text (a helper's report). */
  private async loop(run: Run, signal: AbortSignal): Promise<string> {
    const main = !run.parent;
    let nudges = 0;
    let last = "";
    // Tool calls in this request, and whether the work was checked before answering.
    let worked = 0;
    let checked = false;
    // The answer John had before the check sent the model back to work (it may end on the check's bare "VERIFIED").
    let beforeCheck: string | null = null;
    for (let step = 0; step < run.maxSteps; step++) {
      if (signal.aborted) return last;
      await this.fitContext(run, signal);

      const started = Date.now();
      const reply = await this.chat(run.history, signal, run.wrapUp ? null : run.tools, !main);
      this.learn(run, reply.promptTokens);
      if (main && reply.promptTokens !== undefined) this.meta.promptTokens = reply.promptTokens + (reply.tokens ?? 0);
      let bare = false;
      if (beforeCheck !== null && reply.text) {
        // After checking with its tools, the model sometimes answers the check ("VERIFIED") instead of John.
        const said = checkWord(reply.text);
        if (said !== reply.text) {
          bare = !said && !reply.calls.length;
          reply.text = said || CHECKED_LINE;
        }
      }
      // Reasoning stays out of the history: the template would send every old block back on every step.
      const assistant: Msg = { role: "assistant", content: reply.text };
      if (reply.calls.length && !run.wrapUp) assistant.tool_calls = reply.calls;
      run.history.push(assistant);
      if (reply.text) last = bare && beforeCheck ? beforeCheck : reply.text;
      if (main) {
        this.partial = { text: "", thinking: "" };
        if (reply.text || reply.thinking)
          this.emit({ t: "assistant", text: reply.text, thinking: reply.thinking || undefined, ms: Date.now() - started, tokens: reply.tokens, tps: reply.tps, at: Date.now() });
        this.save();
      }
      if (run.wrapUp) return last;
      if (!reply.calls.length && !reply.text) {
        // Thought without acting (cut off, or ran out of room). Push it to act, twice at most.
        if (nudges++ < 2) {
          run.history.push({
            role: "user",
            content: "[Redstone Code, not from John] You've been thinking a long time without acting. Stop deliberating: make the next tool call now, or give your answer with what you know so far.",
          });
          continue;
        }
        if (main) this.emit({ t: "error", message: "The model kept thinking without acting, so this stopped. Send a message to steer it.", at: Date.now() });
        return last;
      }
      if (!reply.calls.length) {
        // About to answer after real work: one check of the work against the request first (FINISH_CHECK). When it
        // holds, the check leaves no trace and the answer stands; when it doesn't, it carries on like any step.
        if (main && !checked && worked >= 3 && !signal.aborted) {
          checked = true;
          const mark = run.history.length;
          run.history.push({ role: "user", content: FINISH_CHECK });
          const t0 = Date.now();
          const v = await this.chat(run.history, signal, run.tools, true);
          this.learn(run, v.promptTokens);
          if (signal.aborted) return last;
          if (!v.calls.length && (!v.text || /^\W*VERIFIED\b/i.test(v.text))) {
            run.history.splice(mark);
            this.save();
            return last;
          }
          beforeCheck = last;
          v.text = checkWord(v.text);
          const step: Msg = { role: "assistant", content: v.text };
          if (v.calls.length) step.tool_calls = v.calls;
          run.history.push(step);
          if (v.text) last = v.text;
          this.emit({ t: "assistant", text: v.text, thinking: v.thinking || undefined, ms: Date.now() - t0, tokens: v.tokens, tps: v.tps, at: Date.now() });
          this.save();
          if (!v.calls.length) return last;
          worked += v.calls.length;
          if (!(await this.runCalls(run, v.calls, signal))) return last;
          continue;
        }
        return last;
      }
      worked += reply.calls.length;
      if (!(await this.runCalls(run, reply.calls, signal))) return last;
    }
    if (main) this.emit({ t: "error", message: `Stopped after ${run.maxSteps} steps. Send a message to keep going.`, at: Date.now() });
    return last;
  }

  /** Run one step's tool calls in order. Returns false if the turn was stopped. */
  private async runCalls(run: Run, calls: ToolCall[], signal: AbortSignal): Promise<boolean> {
    const main = !run.parent;
    {
      for (const call of calls) {
        if (signal.aborted) return false;
        const name = call.function.name;
        let args: Record<string, unknown> = {};
        try {
          args = typeof call.function.arguments === "string" ? JSON.parse(call.function.arguments) : call.function.arguments ?? {};
        } catch {
          args = {};
        }
        const id = randomUUID().slice(0, 8);
        this.emit({ t: "tool", id, name, args, parent: run.parent, at: Date.now() });
        let result: ToolResult;
        try {
          if (name === "task" && main) result = await this.task(args, id, signal);
          else {
            const impl = IMPLS[name];
            result = impl ? await impl(args, run.ctx) : { ok: false, output: `There's no tool called ${name}.` };
          }
        } catch (e) {
          if (signal.aborted) throw e;
          result = { ok: false, output: `${name} failed: ${(e as Error).message}` };
        }
        this.emit({ t: "tool_result", id, name, ok: result.ok, output: result.output.slice(0, 6000), meta: result.meta, parent: run.parent, at: Date.now() });
        run.history.push({ role: "tool", tool_name: name, content: result.output });
        if (result.images?.length) {
          // Images ride on a message right after the result (tool messages can't carry them).
          run.history.push({ role: "user", content: `[Image from ${name}]`, images: result.images });
          pruneImages(run.history, 2);
        }
        if (main && result.ok && (name === "write" || name === "edit") && typeof result.meta?.path === "string") {
          const files = (this.meta.files ?? []).filter((f) => f !== result.meta!.path);
          files.push(result.meta.path as string);
          this.meta.files = files.slice(-40);
        }
        if (main) this.save();
      }
    }
    return true;
  }

  /** The context this run's next call would take, in real tokens as far as we can tell. */
  private size(run: Run): number {
    return Math.round(estimate(run.history, fixedChars(run.tools)) * this.ratio);
  }

  /** After each call: how far off the estimate was, so the next decision uses real numbers. */
  private learn(run: Run, promptTokens: number | undefined) {
    if (!promptTokens || promptTokens < 2000) return;
    const guess = estimate(run.history, fixedChars(run.tools));
    if (guess > 0) this.ratio = Math.min(1.6, Math.max(0.6, promptTokens / guess));
  }

  /** Before each call: clear old results past CLEAR_AT; summarize past COMPACT_AT (a helper writes its report). */
  private async fitContext(run: Run, signal: AbortSignal) {
    let before = this.size(run);
    const lastClear = run.parent ? run.lastClear ?? 0 : this.lastClear;
    if (before > CONTEXT * CLEAR_AT && before - lastClear > CONTEXT * CLEAR_GAP) {
      const r = clearOld(run.history, (label, text) => this.spill.save(label, text), KEEP_RESULTS);
      const after = this.size(run);
      if (run.parent) run.lastClear = after;
      else this.lastClear = after;
      if (r.freedChars > 0) {
        run.ctx.reads.clear();
        if (!run.parent) {
          this.emit({ t: "context", action: "cleared", before, after, limit: CONTEXT, at: Date.now() });
          this.save();
        }
        before = after;
      }
    }
    if (before <= CONTEXT * COMPACT_AT) return;
    if (run.parent) {
      run.history.push({
        role: "user",
        content: "[Redstone Code, not from your caller] Your context is full. Stop working and write your report now with what you found so far, and what's left undone.",
      });
      run.wrapUp = true;
      return;
    }
    await this.compact(run, signal, before);
  }

  /** Near the context limit: replace the history with a summary written by the model. The full transcript goes
   *  to disk first, and the newest steps of the current request are kept word for word. */
  private async compact(run: Run, signal: AbortSignal, before: number) {
    const d = dir(this.meta.id);
    const n = existsSync(d) ? readdirSync(d).filter((f) => f.startsWith("transcript-")).length + 1 : 1;
    const file = path.join(d, `transcript-${n}.md`);
    writeFileSync(file, transcript(this.history), "utf8");
    // Same tools as every step, so the model reads this request from its cache instead of from scratch.
    let reply = await this.chat([...this.history, { role: "user", content: COMPACT_PROMPT }], signal, TOOL_DEFS, true);
    if (!reply.text.trim()) reply = await this.chat([...this.history, { role: "user", content: `${COMPACT_PROMPT} Answer with text only.` }], signal, null, true);
    const summary = reply.text.trim() || "(No summary came back; the transcript has everything.)";
    // John's last message (not an image or a note from the agent host), which carries the working folder.
    let at = -1;
    for (let i = this.history.length - 1; i >= 0; i--) {
      if (this.history[i].role === "user" && this.history[i].content.startsWith("[Working folder:")) {
        at = i;
        break;
      }
    }
    const latest = at >= 0 ? this.history[at].content : "";
    const tail = at >= 0 ? recentSteps(this.history.slice(at + 1), Math.floor(CONTEXT * 0.2)) : [];
    const files = this.meta.files?.length ? `\nFiles changed in this session so far: ${this.meta.files.join(", ")}` : "";
    const todos = this.meta.todos.length ? `\nTo-do list: ${this.meta.todos.map((t) => `[${t.status}] ${t.content}`).join("; ")}` : "";
    this.history = [
      this.history[0],
      {
        role: "user",
        content: `[Redstone Code, not from John] The earlier part of this session was summarized to free context. Every word of it is in ${file}; grep it when you need a detail. Outputs left out of your context are in ${this.spill.dir}.\n\n[Summary]\n${summary}${files}${todos}\n\n[John's latest request]\n${latest}`,
      },
      ...tail,
    ];
    run.history = this.history;
    this.reads.clear();
    this.lastClear = 0;
    this.meta.promptTokens = this.size(run);
    this.emit({ t: "compacted", summary, at: Date.now() });
    this.emit({ t: "context", action: "compacted", before, after: this.meta.promptTokens, limit: CONTEXT, at: Date.now() });
    this.save();
  }

  /** The task tool: a helper with an empty context does the job and reports back; only the report stays. */
  private async task(args: Record<string, unknown>, id: string, signal: AbortSignal): Promise<ToolResult> {
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt) return { ok: false, output: "prompt is required: the helper can't see this conversation." };
    const run: Run = {
      history: [
        { role: "system", content: taskPrompt({ cwd: this.meta.cwd, model: this.meta.model }) },
        { role: "user", content: `[Working folder: ${this.meta.cwd}]\n${prompt}` },
      ],
      tools: TASK_TOOL_DEFS,
      maxSteps: MAX_TASK_STEPS,
      ctx: this.helperContext(signal),
      parent: id,
    };
    const started = Date.now();
    let report = "";
    let failed = "";
    try {
      report = await this.loop(run, signal);
    } catch (e) {
      if (signal.aborted) throw e;
      failed = (e as Error).message;
    }
    try {
      mkdirSync(path.join(dir(this.meta.id), "tasks"), { recursive: true });
      writeFileSync(path.join(dir(this.meta.id), "tasks", `${id}.json`), JSON.stringify(run.history));
    } catch {
      /* best effort */
    }
    const steps = run.history.filter((m) => m.role === "assistant").length;
    const seconds = Math.round((Date.now() - started) / 1000);
    if (failed) return { ok: false, output: `The helper stopped after ${steps} steps: ${failed}${report ? `\nWhat it had so far:\n${report}` : ""}`, meta: { steps, seconds } };
    const body = fit(report || "(The helper finished without a report.)", BUDGET.taskReport, (l, t) => this.spill.save(l, t), "task-report", 0.8);
    return { ok: !!report, output: `Helper's report (${steps} steps, ${seconds} s):\n${body}`, meta: { steps, seconds } };
  }

  /** One model call, streamed. For the session's own steps, thinking and text go to the apps as they arrive. */
  /** One model step. A reply whose tool call Ollama can't parse (the model wrote it malformed, e.g. "expected
   *  element type <function> but have <parameter>") is a sampling slip, not a dead end: ask again, twice at most. */
  private async chat(messages: Msg[], signal: AbortSignal, tools: unknown[] | null, quiet: boolean) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.chatOnce(messages, signal, tools, quiet);
      } catch (e) {
        if (attempt >= 2 || signal.aborted || !BAD_TOOL_CALL.test((e as Error).message)) throw e;
        this.partial = { text: "", thinking: "" };
      }
    }
  }

  private async chatOnce(messages: Msg[], signal: AbortSignal, tools: unknown[] | null, quiet: boolean) {
    const body: Record<string, unknown> = {
      model: this.meta.model,
      messages: wire(messages),
      stream: true,
      keep_alive: KEEP_ALIVE,
      options: { num_predict: 16_384 },
    };
    if (tools) body.tools = tools;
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
      return await this.stream(body, signal, cut, kick, quiet, () => stalled, () => overthought, () => {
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
    quiet: boolean,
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
          if (!quiet) {
            this.partial.thinking += m.thinking;
            this.emit({ t: "delta", kind: "thinking", d: m.thinking, at: Date.now() });
          }
        }
        if (m?.content) {
          text += m.content;
          if (!quiet) {
            this.partial.text += m.content;
            this.emit({ t: "delta", kind: "text", d: m.content, at: Date.now() });
          }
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
}

/** Keep only the newest few images in a history: each one costs a lot of context. */
function pruneImages(history: Msg[], keep: number) {
  let seen = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (!m.images?.length) continue;
    if (++seen > keep) {
      delete m.images;
      m.content = `${m.content} (no longer attached)`;
    }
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

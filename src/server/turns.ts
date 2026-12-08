import "server-only";
import { randomUUID } from "crypto";
import { memoryResult, runChat } from "./agent";
import { generateImage } from "./comfy";
import { readyStoredImage } from "./images";
import { chatFiles, formatRun } from "./runner";
import * as store from "./store";
import { withSummary } from "./summary";
import { textAttachmentBlock } from "@/lib/attachments-format";
import { applyEvent } from "@/lib/reduce";
import type { ChatRequestMessage, ConversationMeta, ImageJobSpec, Message, ToolEvent, TurnEvent, TurnRequest } from "@/lib/types";

/**
 * A turn is one assistant reply (plus any images it asked for). It runs on the server, independent of
 * the connection that started it: a phone that locks or a tab that reloads can re-attach and replay it,
 * and the finished reply is saved either way. Only an explicit stop ends it early.
 */
interface Turn {
  id: string;
  conversationId: string;
  events: TurnEvent[];
  listeners: Set<(e: TurnEvent) => void>;
  message: Message;
  done: boolean;
  abort: AbortController;
}

const g = globalThis as unknown as { __redstoneTurns?: Map<string, Turn> };
const turns = (g.__redstoneTurns ??= new Map());

export function getTurn(id: string): Turn | undefined {
  return turns.get(id);
}

export function activeTurnFor(conversationId: string): string | null {
  for (const t of turns.values()) if (t.conversationId === conversationId && !t.done) return t.id;
  return null;
}

export function stopTurn(id: string): boolean {
  const t = turns.get(id);
  if (!t || t.done) return false;
  t.abort.abort();
  return true;
}

/** Subscribe from event `from` onward. Returns an unsubscribe function. */
export function subscribe(t: Turn, from: number, fn: (e: TurnEvent) => void): () => void {
  for (const e of t.events.slice(from)) fn(e);
  if (t.done) return () => undefined;
  t.listeners.add(fn);
  return () => t.listeners.delete(fn);
}

function emitTo(t: Turn, e: TurnEvent) {
  t.events.push(e);
  t.message = applyEvent(t.message, e);
  for (const l of t.listeners) l(e);
}

/**
 * An earlier reply's memory tool calls, replayed as real tool calls in front of its text. Only these are
 * replayed (searches and runs aren't): the conversation's memory list is a snapshot from its start, so
 * this is how the model knows what it saved, changed or forgot since, and under which ids.
 */
function memoryReplay(m: Message): ChatRequestMessage[] {
  const done = (m.tools ?? []).filter((t) => t.memory && t.status === "done");
  if (!done.length) return [];
  const args = (t: ToolEvent): Record<string, unknown> => {
    const c = t.memory!;
    if (t.name === "remember") return { text: t.label || c.text };
    if (t.name === "update_memory") return { id: `m${c.id}`, text: c.text };
    return { id: `m${c.id}` };
  };
  return [
    { role: "assistant", content: "", tool_calls: done.map((t) => ({ function: { name: t.name, arguments: args(t) } })) },
    ...done.map((t): ChatRequestMessage => ({ role: "tool", tool_name: t.name, content: memoryResult(t.memory!) })),
  ];
}

/**
 * An earlier reply's last run_python script that saved files (a drawing, a chart), replayed as the real call and
 * its result. Other runs aren't replayed (they only checked something, and the reply says what). With this, "make
 * the holes an inch" edits the script that made the drawing instead of starting over from the reply's text.
 */
function drawingReplay(m: Message): ChatRequestMessage[] {
  const run = [...(m.tools ?? [])].reverse().find((t) => t.name === "run_python" && t.code && t.run?.files?.length);
  if (!run?.run || !run.code) return [];
  return [
    { role: "assistant", content: "", tool_calls: [{ function: { name: "run_python", arguments: { code: run.code } } }] },
    { role: "tool", tool_name: "run_python", content: formatRun(run.run) },
  ];
}

/**
 * `sandbox`: the names run_python's working folder has the chat's attached files under (attachment id to name).
 * Each message with files then says so, so the model can open them in a script by name.
 */
export async function toRequestMessages(messages: Message[], vision: boolean, memory = true, sandbox?: Map<string, string>): Promise<ChatRequestMessage[]> {
  const out = await Promise.all(
    messages.map(async (m): Promise<ChatRequestMessage[]> => {
      if (m.role === "assistant")
        return [...(memory ? memoryReplay(m) : []), ...(sandbox ? drawingReplay(m) : []), { role: "assistant" as const, content: m.content }];
      const parts: string[] = [];
      const images: string[] = [];
      for (const a of m.attachments ?? []) {
        const data = await store.readAttachment(a.id);
        if (!data) continue;
        if (a.kind === "image") {
          if (vision) images.push((await readyStoredImage(a.id, data, a.name, a.mimeType)).toString("base64"));
        } else parts.push(textAttachmentBlock(a, data.toString("utf8")));
      }
      const inFolder = (m.attachments ?? []).map((a) => sandbox?.get(a.id)).filter(Boolean);
      if (inFolder.length) parts.push(`(Also in run_python's working folder as: ${inFolder.join(", ")})`);
      if (m.content) parts.push(m.content);
      return [{ role: "user" as const, content: parts.join("\n\n"), ...(images.length ? { images } : {}) }];
    })
  );
  return out.flat();
}

function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}...` : line || "New chat";
}

export class TurnError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}

/** Validate the request, update stored history, and start the reply. Returns the running turn. */
export async function startTurn(conversationId: string, req: TurnRequest): Promise<Turn> {
  if (activeTurnFor(conversationId)) throw new TurnError("A reply is already being written in this chat.", 409);

  let conv: ConversationMeta | null = store.getConversation(conversationId);
  const firstText = req.action === "send" ? req.content : req.action === "image" ? req.prompt : "";
  if (!conv) {
    if (req.action !== "send" && req.action !== "image") throw new TurnError("Conversation not found.", 404);
    const attachmentName =
      req.action === "send" && !firstText.trim() && req.attachmentIds?.[0] ? store.getAttachment(req.attachmentIds[0])?.name : undefined;
    conv = store.createConversation({ id: conversationId, title: titleFrom(attachmentName ?? firstText), model: req.settings.model });
  } else if (conv.model !== req.settings.model && req.action !== "image" && req.action !== "retry_image") {
    conv = store.updateConversation(conversationId, { model: req.settings.model })!;
  }

  let history = store.getMessages(conversationId);
  let userMessage: Message | undefined;
  let assistant: Message = { id: randomUUID(), role: "assistant", content: "", createdAt: Date.now(), model: req.settings.model };
  let imageOnly: { spec: ImageJobSpec; imageId: string } | null = null;

  switch (req.action) {
    case "send": {
      // Only what was uploaded (pictures and text): a file a script saved stays a download.
      const ids = (req.attachmentIds ?? []).filter((id) => ["image", "text"].includes(store.getAttachment(id)?.kind as string));
      if (!req.content.trim() && !ids.length) throw new TurnError("The message is empty.", 400);
      store.claimAttachments(ids, conversationId);
      userMessage = {
        id: randomUUID(),
        role: "user",
        content: req.content.trim(),
        createdAt: Date.now(),
        ...(ids.length ? { attachments: ids.map((id) => { const a = store.getAttachment(id)!; return { id: a.id, name: a.name, mimeType: a.mimeType, size: a.size, kind: a.kind, ...(a.path ? { path: a.path } : {}) }; }) } : {}),
      };
      store.saveMessage(conversationId, userMessage);
      history = [...history, userMessage];
      break;
    }
    case "edit": {
      const target = history.find((m) => m.id === req.messageId && m.role === "user");
      if (!target) throw new TurnError("That message isn't in this chat.", 404);
      store.truncateAfter(conversationId, target.id, false);
      userMessage = { ...target, content: req.content.trim(), createdAt: Date.now() };
      store.saveMessage(conversationId, userMessage);
      history = store.getMessages(conversationId);
      break;
    }
    case "regenerate": {
      const lastUser = history.map((m) => m.role).lastIndexOf("user");
      if (lastUser < 0) throw new TurnError("Nothing to regenerate.", 400);
      if (lastUser < history.length - 1) store.truncateAfter(conversationId, history[lastUser].id, false);
      history = history.slice(0, lastUser + 1);
      break;
    }
    case "image": {
      if (!req.prompt.trim()) throw new TurnError("Describe the image first.", 400);
      userMessage = { id: randomUUID(), role: "user", content: req.prompt.trim(), createdAt: Date.now() };
      store.saveMessage(conversationId, userMessage);
      const imageId = randomUUID();
      const spec: ImageJobSpec = { prompt: req.prompt.trim(), aspect: req.aspect, quality: req.quality };
      assistant = { ...assistant, model: "Z-Image", images: [{ id: imageId, spec, status: "queued" }] };
      imageOnly = { spec, imageId };
      break;
    }
    case "retry_image": {
      const msg = history.find((m) => m.id === req.messageId);
      const img = msg?.images?.find((i) => i.id === req.imageId);
      if (!msg || !img) throw new TurnError("That image isn't in this chat.", 404);
      assistant = { ...msg, images: msg.images!.map((i) => (i.id === img.id ? { ...i, status: "queued" as const, error: undefined } : i)) };
      imageOnly = { spec: img.spec, imageId: img.id };
      break;
    }
  }

  store.saveMessage(conversationId, assistant);
  const turn: Turn = {
    id: randomUUID(),
    conversationId,
    events: [],
    listeners: new Set(),
    message: assistant,
    done: false,
    abort: new AbortController(),
  };
  turns.set(turn.id, turn);
  emitTo(turn, { t: "turn", turnId: turn.id, conversation: store.getConversation(conversationId)!, userMessage, assistant });

  void run(turn, req, history, imageOnly);
  return turn;
}

async function run(t: Turn, req: TurnRequest, history: Message[], imageOnly: { spec: ImageJobSpec; imageId: string } | null) {
  const emit = (e: TurnEvent) => emitTo(t, e);
  const signal = t.abort.signal;
  try {
    if (!imageOnly) {
      const { getModel } = await import("./ollama");
      const model = await getModel(req.settings.model);
      const memoryOn = req.settings.memory !== false;
      // Files the user attached in this chat and files earlier scripts saved, for run_python scripts to open
      // (runner.ts). Files saved during this turn are added to the same list as they come.
      const python = req.settings.pythonTool !== false;
      const files = python ? chatFiles(history) : [];
      const sandbox = new Map(files.map((f) => [f.id, f.name]));
      const toRequest = (ms: Message[]) => toRequestMessages(ms, !!model?.capabilities.includes("vision"), memoryOn, sandbox);
      try {
        const memories = memoryOn ? store.memorySnapshot(t.conversationId) : undefined;
        const base = { ...req.settings, messages: [], memories, conversationId: t.conversationId, ...(python ? { files } : {}) };
        // A long chat sends a summary of its older messages instead of all of them (summary.ts).
        const before = Date.now();
        const fitted = model ? await withSummary(base, model, history, toRequest, emit, signal) : { messages: await toRequest(history) };
        // The reply's timings count from the send, so a wait for the summary shows in them.
        const waited = Date.now() - before;
        const timed = (e: TurnEvent) =>
          emit(e.t === "done" && waited > 500 ? { ...e, stats: { ...e.stats, ...(e.stats.firstTokenMs !== undefined ? { firstTokenMs: e.stats.firstTokenMs + waited } : {}), totalMs: (e.stats.totalMs ?? 0) + waited } } : e);
        await runChat({ ...base, ...fitted }, timed, signal);
      } catch (e) {
        if (!signal.aborted) emit({ t: "error", message: e instanceof Error ? e.message : String(e) });
      }
      if (!signal.aborted) store.saveMessage(t.conversationId, t.message);
    }

    // Images render after the text so the chat model and the image model never share the GPU.
    const jobs = (t.message.images ?? []).filter((i) => i.status === "queued");
    for (const job of jobs) {
      if (signal.aborted) break;
      try {
        await generateImage(
          job.spec,
          (ev) => {
            if (ev.t === "status") emit({ t: "image_status", id: job.id, phase: ev.phase });
            else if (ev.t === "progress") emit({ t: "image_progress", id: job.id, step: ev.step, total: ev.total });
            else if (ev.t === "done") emit({ t: "image_done", id: job.id, url: ev.url, width: ev.width, height: ev.height, seed: ev.seed, seconds: ev.seconds });
            else if (ev.t === "error") emit({ t: "image_error", id: job.id, message: ev.message });
          },
          signal
        );
      } catch (e) {
        if (!signal.aborted) emit({ t: "image_error", id: job.id, message: e instanceof Error ? e.message : String(e) });
      }
      store.saveMessage(t.conversationId, t.message);
    }
  } finally {
    if (signal.aborted) emit({ t: "stopped" });
    store.saveMessage(t.conversationId, t.message);
    emit({ t: "turn_end", message: t.message });
    t.done = true;
    t.listeners.clear();
    // Keep it briefly so a client that reconnects right now can still replay the end.
    setTimeout(() => turns.delete(t.id), 5 * 60_000).unref?.();
  }
}

import "server-only";
import { createHash } from "crypto";
import type { ChatRequest, ChatRequestMessage, Message, ModelInfo, TurnEvent } from "@/lib/types";
import { estimateTokens, historyBudget } from "./agent";
import { config } from "./config";
import { chatStream } from "./ollama";
import * as store from "./store";
import type { ChatSummary } from "./store";

/**
 * Long chats: when the history no longer fits the context window, its older messages are condensed into a summary
 * the model keeps (in the system prompt), and the newer ones stay word for word. Before this the oldest messages were
 * dropped, one or two a turn, so the model forgot how the chat began, and every turn past the limit changed the start
 * of the prompt, so Ollama re-read all of it (about 45 s at 128K). A summary is made once and reused until the chat
 * outgrows the window again; then the old summary and the next stretch of messages become a new one.
 *
 * The summary is stored on the conversation with how many messages it covers and a digest of them, so an edit to one
 * of those messages (which rewrites the chat from there) makes it stale and it's dropped.
 */

/** Share of the history budget kept word for word after summarizing; the rest of the room fills before the next one. */
const KEEP_SHARE = 0.4;
/** Characters of one message the summarizer sees: the start and the end of a very long one. */
const MESSAGE_CHARS = 24_000;
const ATTACHMENT_CHARS = 6_000;

type ToRequest = (messages: Message[]) => Promise<ChatRequestMessage[]>;

export function digest(messages: Message[]): string {
  const h = createHash("sha256");
  for (const m of messages) h.update(`${m.id}\u0000${m.role}\u0000${m.content}\u0001`);
  return h.digest("hex").slice(0, 32);
}

/** The conversation's stored summary, if it still matches the messages it covers (and leaves at least one out). */
export function storedSummary(conversationId: string | null | undefined, history: Message[]): ChatSummary | null {
  if (!conversationId) return null;
  const s = store.getSummary(conversationId);
  if (!s || s.count < 1 || s.count >= history.length) return null;
  return digest(history.slice(0, s.count)) === s.digest ? s : null;
}

const tokens = (messages: ChatRequestMessage[]) => messages.reduce((n, m) => n + estimateTokens(m), 0);

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.66);
  return `${text.slice(0, head)}\n[... ${(text.length - max).toLocaleString()} characters left out ...]\n${text.slice(text.length - (max - head))}`;
}

/** The messages as a plain transcript for the summarizer, with what the assistant did along the way. */
async function transcript(messages: Message[]): Promise<string> {
  const out: string[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      const parts: string[] = [];
      for (const a of m.attachments ?? []) {
        if (a.kind === "image") {
          parts.push(`[attached a photo: ${a.name}]`);
          continue;
        }
        const data = await store.readAttachment(a.id);
        parts.push(data ? `[attached ${a.path || a.name}]\n${clip(data.toString("utf8"), ATTACHMENT_CHARS)}` : `[attached ${a.path || a.name}]`);
      }
      if (m.content) parts.push(clip(m.content, MESSAGE_CHARS));
      out.push(`USER:\n${parts.join("\n\n")}`);
      continue;
    }
    const did: string[] = [];
    for (const t of m.tools ?? []) {
      if (t.status !== "done") continue;
      if (t.name === "web_search") did.push(`[searched the web for: ${t.label}]`);
      else if (t.name === "read_page") did.push(`[read ${t.label}]`);
      else if (t.name === "image_search") did.push(`[showed photos of: ${t.label}]`);
      else if (t.name === "run_python") {
        const run = t.run ? `\n[it printed]\n${clip(t.run.stdout || t.run.stderr, 1_500)}` : "";
        const saved = t.run?.files?.length ? `\n[it saved: ${t.run.files.map((f) => f.name).join(", ")}]` : "";
        did.push(`[ran Python]\n${clip(t.code ?? "", 3_000)}${run}${saved}`);
      } else if (t.memory) did.push(`[memory ${t.memory.action}, m${t.memory.id}: ${t.memory.text}]`);
    }
    for (const img of m.images ?? []) if (img.status === "done") did.push(`[made an image: ${img.spec.prompt}]`);
    const text = [...did, m.content ? clip(m.content, MESSAGE_CHARS) : m.stopped ? "[stopped before replying]" : ""].filter(Boolean).join("\n");
    if (text) out.push(`ASSISTANT:\n${text}`);
  }
  return out.join("\n\n");
}

const SUMMARIZER = `You condense the earlier part of a long chat between a user and an AI assistant (Redstone). The assistant will continue the chat with your summary in place of those messages, so it must carry everything the assistant needs to keep going as if it still had them. Write it to the assistant ("you"), about the user ("the user").

Keep:
- What the user is working on and wants, and how that changed over the chat.
- Facts, numbers, names, dates, file and function names, versions, links and decisions, exactly as given.
- What you (the assistant) already answered, made or concluded, briefly; code that is still in use, word for word if it is short, otherwise its purpose, names and signatures.
- Any instruction the user gave about how to reply that still applies ("keep it short", "call me Captain"), word for word.
- What is still open: unanswered questions, next steps, things you promised to do.

Leave out pleasantries and anything later superseded. Use short headed sections and bullets. Plain text, no preamble.`;

/**
 * The messages to send for this turn, summarizing older ones when the chat no longer fits. Falls back to sending the
 * whole history (which the agent then trims, as before) if summarizing fails. A stop during it stops the turn.
 */
export async function withSummary(
  base: ChatRequest,
  model: ModelInfo,
  history: Message[],
  toRequest: ToRequest,
  emit: (e: TurnEvent) => void,
  signal: AbortSignal
): Promise<Pick<ChatRequest, "messages" | "summary" | "summarized">> {
  let summary = storedSummary(base.conversationId, history);
  let messages = await toRequest(history.slice(summary?.count ?? 0));
  const fitted = () => ({ messages, ...(summary ? { summary: summary.text, summarized: summary.count } : {}) });
  const { ctx, budget } = historyBudget({ ...base, summary: summary?.text }, model);
  if (!base.conversationId || tokens(messages) <= budget) return fitted();

  // Keep the newest messages, up to KEEP_SHARE of the budget, starting at a user message; summarize the rest.
  const from = summary?.count ?? 0;
  const sizes = await Promise.all(history.slice(from).map(async (m) => tokens(await toRequest([m]))));
  let split = history.length - 1;
  let kept = sizes[split - from];
  while (split - 1 > from && kept + sizes[split - 1 - from] <= budget * KEEP_SHARE) kept += sizes[--split - from];
  while (split < history.length - 1 && history[split].role !== "user") split++;
  if (split <= from) return fitted();

  // What the summarizer reads: the summary so far and the messages to fold in, as much of the newest as fits.
  const room = Math.floor((ctx - 4_096 - SUMMARIZER.length / 3.3 - (summary ? summary.text.length / 3.3 : 0)) * 3.3);
  if (room < 4_000) return fitted();
  let told = await transcript(history.slice(from, split));
  if (told.length > room) told = `[The start of this stretch is left out: it was too long to read at once.]\n\n${told.slice(told.length - room)}`;
  const outTokens = Math.max(400, Math.min(3_000, Math.floor(budget * 0.12)));

  emit({ t: "status", text: "Summarizing earlier messages" });
  const started = Date.now();
  let text = "";
  try {
    const body = {
      model: base.model,
      messages: [
        { role: "system", content: SUMMARIZER },
        {
          role: "user",
          content:
            (summary ? `Your summary of the chat so far:\n<summary>\n${summary.text}\n</summary>\n\nThe messages that came after it:\n\n` : "The messages to summarize:\n\n") +
            `${told}\n\nWrite the ${summary ? "updated summary, covering all of it" : "summary"} now, in at most ${Math.round(outTokens * 0.6)} words.`,
        },
      ],
      keep_alive: config.keepAlive,
      // num_ctx as the chat sends it, so Ollama keeps the loaded model instead of reloading it.
      options: { num_predict: outTokens, temperature: 0.3, ...(base.numCtx ? { num_ctx: base.numCtx } : {}) },
      ...(model.capabilities.includes("thinking") ? { think: false } : {}),
    };
    for await (const chunk of chatStream(body, signal)) text += chunk.message?.content ?? "";
  } catch (e) {
    if (signal.aborted) throw e;
    console.warn(`[summary] ${base.conversationId}: ${(e as Error).message}`);
    return fitted();
  }
  text = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  if (text.length < 80) return fitted();

  summary = { text, count: split, digest: digest(history.slice(0, split)), createdAt: Date.now() };
  store.setSummary(base.conversationId, summary);
  console.log(`[summary] ${base.conversationId}: ${split - from} messages folded in, ${split} in all, ${text.length} chars, ${((Date.now() - started) / 1000).toFixed(1)} s`);
  emit({ t: "status", text: "Thinking" });
  messages = await toRequest(history.slice(split));
  return fitted();
}

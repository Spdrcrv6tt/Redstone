import "server-only";
import { config, ollamaHeaders } from "./config";
import { getModel } from "./ollama";
import { preparePrompt, toolDefs, toolsFor } from "./agent";
import { liveText } from "./voice";
import * as store from "./store";
import { toRequestMessages } from "./turns";
import type { TurnSettings } from "@/lib/types";

/**
 * Live voice helpers. Both run on the chat model with the conversation's own prompt in front, so Ollama
 * reuses the cached prefix: a check costs only the new words, and the reply that follows starts warm.
 */

const TURN_FALLBACK =
  "[Live voice check, not from the user] The user's last message is live speech-to-text, and they have paused. Judge only whether they have finished their turn and expect your reply now. Answer DONE or WAIT.";
const CLEAN_FALLBACK =
  "[Live voice check, not from the user] The user's last message is raw speech-to-text. Rewrite it as a clean transcript and reply with only that.";

interface LogProb {
  token: string;
  logprob: number;
  top_logprobs?: { token: string; logprob: number }[];
}

async function withPrefix(conversationId: string | null, settings: TurnSettings, heard: string, instruction: string) {
  const model = await getModel(settings.model);
  if (!model) throw new Error(`The model "${settings.model}" isn't installed in Ollama.`);
  const history = conversationId ? store.getMessages(conversationId) : [];
  const messages = await toRequestMessages(history, model.capabilities.includes("vision"));
  messages.push({ role: "user", content: heard });
  const req = { ...settings, spoken: true, messages };
  const tools = toolsFor(req, model);
  const p = preparePrompt(req, model, tools, null);
  return {
    model: settings.model,
    messages: [...p.messages, { role: "user", content: instruction }],
    keep_alive: config.keepAlive,
    ...(tools.length ? { tools: toolDefs(tools) } : {}),
    ...(model.capabilities.includes("thinking") ? { think: false } : {}),
    options: { ...p.options, temperature: 0 } as Record<string, unknown>,
  };
}

async function ollamaChat(body: Record<string, unknown>, signal?: AbortSignal) {
  const res = await fetch(`${config.ollamaUrl}/api/chat`, {
    method: "POST",
    headers: ollamaHeaders(),
    body: JSON.stringify({ ...body, stream: false }),
    signal,
  });
  const data = (await res.json().catch(() => ({}))) as {
    message?: { content?: string };
    logprobs?: LogProb[];
    prompt_eval_count?: number;
    error?: string;
  };
  if (!res.ok || data.error) throw new Error(data.error ?? `Ollama answered ${res.status}`);
  return data;
}

/** Probability (0 to 1) that the user has finished speaking and wants a reply now. */
export async function turnDone(conversationId: string | null, settings: TurnSettings, heard: string, signal?: AbortSignal) {
  const started = Date.now();
  const body = await withPrefix(conversationId, settings, heard, liveText("live-turn.md", TURN_FALLBACK));
  body.options = { ...body.options, num_predict: 1 };
  const data = await ollamaChat({ ...body, logprobs: true, top_logprobs: 20 }, signal);
  const top = data.logprobs?.[0]?.top_logprobs ?? [];
  let done = 0;
  let wait = 0;
  for (const t of top) {
    const word = t.token.trim().toUpperCase();
    if (!word) continue;
    if ("DONE".startsWith(word) && word.length >= 2) done += Math.exp(t.logprob);
    else if ("WAIT".startsWith(word)) wait += Math.exp(t.logprob);
  }
  const answer = (data.message?.content ?? "").trim().toUpperCase();
  const p = done + wait > 0 ? done / (done + wait) : answer.startsWith("D") ? 0.9 : 0.1;
  return { p: Math.round(p * 1000) / 1000, ms: Date.now() - started, promptTokens: data.prompt_eval_count };
}

/** Speech-to-text cleaned up with the conversation as context: recognizer errors, punctuation, filler. */
export async function cleanTranscript(conversationId: string | null, settings: TurnSettings, heard: string, signal?: AbortSignal) {
  const started = Date.now();
  const body = await withPrefix(conversationId, settings, heard, liveText("live-clean.md", CLEAN_FALLBACK));
  body.options = { ...body.options, num_predict: Math.min(1200, Math.ceil(heard.length / 2) + 60) };
  const data = await ollamaChat(body, signal);
  let text = (data.message?.content ?? "").trim().replace(/^["“]|["”]$/g, "").trim();
  // A rewrite that grew or shrank a lot is an answer or a summary, not a transcript.
  const sane = text && text.length <= heard.length * 1.5 + 40 && text.length >= heard.length * 0.4;
  if (!sane) text = heard.trim();
  return { text, changed: text !== heard.trim(), ms: Date.now() - started, promptTokens: data.prompt_eval_count };
}

/** After an interruption, keep only what the user actually heard of the reply. */
export function truncateReply(conversationId: string, messageId: string, heard: string): boolean {
  const m = store.getMessages(conversationId).find((x) => x.id === messageId && x.role === "assistant");
  if (!m) return false;
  const kept = heard.trim();
  if (!kept || kept.length >= m.content.trim().length) return false;
  store.saveMessage(conversationId, { ...m, content: kept }, false);
  return true;
}

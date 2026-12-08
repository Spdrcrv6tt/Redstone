import "server-only";
import { config, ollamaHeaders } from "./config";
import { chatStream, getModel, missingModel } from "./ollama";
import { findRemote, localHelper } from "./providers";
import { preparePrompt, toolDefs, toolsFor } from "./agent";
import { liveText } from "./voice";
import * as store from "./store";
import { storedSummary } from "./summary";
import { toRequestMessages } from "./turns";
import type { TurnSettings } from "@/lib/types";

/**
 * Live voice helpers. Both run on the chat model with the conversation's own prompt in front, so Ollama
 * reuses the cached prefix: a check costs only the new words, and the reply that follows starts warm. While the chat
 * runs on an online model (providers.ts), the checks run on the local helper model instead: they come at every pause
 * and need the first token's probabilities, so they stay on this PC.
 */

const TURN_FALLBACK =
  "[Live voice check, not from the user] The user's last message is live speech-to-text, and they have paused. Judge only whether they have finished their turn and expect your reply now. Answer DONE or WAIT.";
const JUDGE_FALLBACK =
  "[Live voice check, not from the user] The user's last message is live speech-to-text and they have paused. On the first line write DONE if they have finished their turn, or WAIT if they are mid-thought. Then write a clean transcript of what they said.";
const INTERRUPTED_FALLBACK =
  "They started talking over your last reply and cut it off, so they may only be getting started: choose DONE once they've said what they want, not just that you should stop.";
const DICTATE_FALLBACK = `[Dictation check, not from the user] The user's last message is raw speech-to-text they dictated into the message box. They'll read it over and send it as their own typed message. Rewrite it as clean, accurate written text:
- Fix words the recognizer got wrong, using the conversation so far for names, product names and technical terms.
- Fix punctuation, capitalization, hyphens and apostrophes, and write numbers, dates, times, money and units the way a careful writer would. Start a new paragraph only where a long message clearly moves to a new subject.
- Drop fillers (uh, um, "like" used as filler) and false starts they corrected.
- Keep everything else in their own words and order. Don't answer it, summarize it, shorten it or add anything.
Reply with only the text.`;
const CLEAN_FALLBACK =
  "[Live voice check, not from the user] The user's last message is raw speech-to-text. Rewrite it as a clean transcript and reply with only that.";

interface LogProb {
  token: string;
  logprob: number;
  top_logprobs?: { token: string; logprob: number }[];
}

/**
 * The conversation's own prompt with `heard` as the next user message, then `instruction`. `spoken` picks the
 * spoken-style prompt (Live); dictation uses the typed one, so it shares the cached prefix with the typed reply
 * that follows it.
 */
async function withPrefix(conversationId: string | null, settings: TurnSettings, heard: string, instruction: string, spoken = true) {
  const helper = findRemote(settings.model) ? localHelper() : undefined;
  if (helper) settings = { ...settings, model: helper };
  const model = await getModel(settings.model);
  if (!model) throw new Error(missingModel(settings.model));
  const history = conversationId ? store.getMessages(conversationId) : [];
  const memoryOn = settings.memory !== false;
  // A long chat's summary too, as the reply sends it, so the check and the reply share Ollama's cached prefix.
  const summary = storedSummary(conversationId, history);
  const messages = await toRequestMessages(history.slice(summary?.count ?? 0), model.capabilities.includes("vision"), memoryOn);
  messages.push({ role: "user", content: heard });
  // The same memory snapshot as the reply, so the check and the reply share Ollama's cached prefix.
  const memories = memoryOn ? store.memorySnapshot(conversationId) : undefined;
  const req = { ...settings, spoken, messages, memories, ...(summary ? { summary: summary.text } : {}) };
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

function doneProbability(top: { token: string; logprob: number }[], answer: string): number {
  let done = 0;
  let wait = 0;
  for (const t of top) {
    const word = t.token.trim().toUpperCase();
    if (!word) continue;
    if ("DONE".startsWith(word) && word.length >= 2) done += Math.exp(t.logprob);
    else if ("WAIT".startsWith(word)) wait += Math.exp(t.logprob);
  }
  if (done + wait > 0) return Math.round((done / (done + wait)) * 1000) / 1000;
  return answer.trim().toUpperCase().startsWith("D") ? 0.9 : 0.1;
}

/**
 * One pass for a pause: the first token is DONE or WAIT (its probability is the turn check), and the
 * clean transcript follows. Yields `{ p }` as soon as the first token arrives, then `{ text }`.
 */
export async function* judgePause(conversationId: string | null, settings: TurnSettings, heard: string, interrupted: boolean, signal?: AbortSignal) {
  const started = Date.now();
  let instruction = liveText("live-judge.md", JUDGE_FALLBACK);
  if (interrupted) instruction = `${instruction}\n\n${liveText("live-judge-interrupted.md", INTERRUPTED_FALLBACK)}`;
  const body = await withPrefix(conversationId, settings, heard, instruction);
  body.options = { ...body.options, num_predict: Math.min(1200, Math.ceil(heard.length / 2) + 60), stop: [String.fromCharCode(10)] };
  let content = "";
  let sentP = false;
  for await (const chunk of chatStream({ ...body, logprobs: true, top_logprobs: 20 }, signal ?? new AbortController().signal)) {
    const c = chunk as typeof chunk & { logprobs?: LogProb[] };
    if (!sentP && c.logprobs?.length) {
      sentP = true;
      yield { p: doneProbability(c.logprobs[0].top_logprobs ?? [], c.logprobs[0].token), ms: Date.now() - started };
    }
    content += c.message?.content ?? "";
  }
  const colon = content.indexOf(":");
  const verdict = colon >= 0 ? content.slice(0, colon) : content;
  if (!sentP) yield { p: verdict.trim().toUpperCase().startsWith("D") ? 0.9 : 0.1, ms: Date.now() - started };
  let text = (colon >= 0 ? content.slice(colon + 1) : "").trim().replace(/^["“]|["”]$/g, "").trim();
  const sane = text && text.length <= heard.length * 1.5 + 40 && text.length >= heard.length * 0.4;
  if (!sane) text = heard.trim();
  yield { text, ms: Date.now() - started };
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

/**
 * Dictated text for the message box (the mic button), cleaned up with the conversation as context: recognizer
 * errors in names and terms, punctuation, numbers, fillers. Falls back to what was heard if the rewrite grew or
 * shrank a lot, which means the model answered or summarized it instead.
 */
export async function cleanDictation(conversationId: string | null, settings: TurnSettings, heard: string, signal?: AbortSignal) {
  const started = Date.now();
  const body = await withPrefix(conversationId, settings, heard, liveText("dictate-clean.md", DICTATE_FALLBACK), false);
  body.options = { ...body.options, num_predict: Math.min(2400, Math.ceil(heard.length / 2) + 80) };
  const data = await ollamaChat(body, signal);
  let text = (data.message?.content ?? "").trim().replace(/^["“]|["”]$/g, "").trim();
  const sane = text && text.length <= heard.length * 1.5 + 40 && text.length >= heard.length * 0.4;
  if (!sane) text = heard.trim();
  return { text, changed: text !== heard.trim(), ms: Date.now() - started, promptTokens: data.prompt_eval_count };
}

/** Take back a user message (and the reply to it) that the user hadn't finished. */
export function retractMessage(conversationId: string, messageId: string): boolean {
  const m = store.getMessages(conversationId).find((x) => x.id === messageId && x.role === "user");
  if (!m) return false;
  store.truncateAfter(conversationId, messageId, true);
  return true;
}

/** After an interruption, keep only what the user actually heard of the reply. */
export function truncateReply(conversationId: string, messageId: string, heard: string): boolean {
  const m = store.getMessages(conversationId).find((x) => x.id === messageId && x.role === "assistant");
  if (!m) return false;
  const kept = heard.trim();
  if (!kept) {
    // Cut off before a word of it was heard: as far as the conversation goes, it was never said.
    store.truncateAfter(conversationId, messageId, true);
    return true;
  }
  if (kept.length >= m.content.trim().length) return false;
  store.saveMessage(conversationId, { ...m, content: kept }, false);
  return true;
}

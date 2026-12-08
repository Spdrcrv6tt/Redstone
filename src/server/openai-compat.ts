// Translation between Redstone's chat requests (Ollama's /api/chat shape, which agent.ts, summary.ts and live.ts
// build) and the OpenAI Chat Completions API that online providers speak (Amazon Bedrock, OpenRouter). Pure
// functions with no server imports, so they can be tested with plain node (scripts/openai-compat-test.ts).
import type { ThinkLevel } from "../lib/types";

/** A model from an online provider, as config/models.json lists it. */
export interface RemoteModel {
  /** The name Redstone shows and stores, e.g. "glm-5.4:bedrock". */
  name: string;
  /** The provider's model ID, e.g. "us.zai.glm-5.4". */
  id: string;
  family?: string;
  /** What Redstone fits the chat into (older messages are summarized past it), not always the model's own limit. */
  contextLength?: number;
  maxOutput?: number;
  capabilities?: string[];
  thinkLevels?: ThinkLevel[];
  thinkDefault?: ThinkLevel | null;
  /** Redstone's think level ("low", "max", "on" for true, "off" for false) to the provider's reasoning_effort. */
  effort?: Record<string, string>;
  /** Merged into every request, for provider-specific settings (OpenRouter's provider routing, for one). */
  extraBody?: Record<string, unknown>;
  /**
   * "google": the think level goes in Gemini's thinking_config (with its reasoning shown) instead of reasoning_effort;
   * Vertex AI refuses a request that has both.
   */
  thinkingStyle?: "google";
  /** Tool rounds in one reply (20 for online models unless set; local models keep config.maxToolSteps). */
  maxToolSteps?: number;
}

interface InCall {
  function: { name: string; arguments: Record<string, unknown> | string };
  /** Provider data that has to go back with the call, such as Gemini's thought signature. */
  extra_content?: unknown;
}

interface InMessage {
  role: string;
  content: string;
  thinking?: string;
  images?: string[];
  tool_calls?: InCall[];
  tool_name?: string;
}

/** The chunks agent.ts reads, as Ollama streams them. */
export interface CompatChunk {
  message?: { role: string; content?: string; thinking?: string; tool_calls?: InCall[] };
  done: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  eval_duration?: number;
  total_duration?: number;
}

/** Ollama takes bare base64; Chat Completions wants a data URL with the type. */
export function imageMime(b64: string): string {
  if (b64.startsWith("iVBOR")) return "image/png";
  if (b64.startsWith("/9j/")) return "image/jpeg";
  if (b64.startsWith("R0lGOD")) return "image/gif";
  if (b64.startsWith("UklGR")) return "image/webp";
  return "image/png";
}

/** reasoning_effort for a think level; the model's default when the request doesn't set one. */
export function effortFor(model: RemoteModel, think: unknown): string | undefined {
  if (!model.capabilities?.includes("thinking")) return undefined;
  const level = think === undefined ? model.thinkDefault : think;
  if (level === undefined || level === null) return undefined;
  const key = level === true ? "on" : level === false ? "off" : String(level);
  return model.effort?.[key] ?? (typeof level === "string" ? level : undefined);
}

/**
 * Ollama messages to Chat Completions messages. Ollama ties a tool result to its call by order and name; Chat
 * Completions by an ID, so each call gets one and the results that follow take them in turn. A call left without a
 * result gets an empty one (the API refuses a call with no answer), and a result with no call becomes a user note.
 */
export function toOpenAIMessages(messages: InMessage[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const pending: { id: string; name: string }[] = [];
  let seq = 0;
  const flush = () => {
    for (const p of pending.splice(0)) out.push({ role: "tool", tool_call_id: p.id, content: "(no result)" });
  };
  for (const m of messages) {
    if (m.role === "tool") {
      const at = pending.findIndex((p) => p.name === m.tool_name);
      const call = at >= 0 ? pending.splice(at, 1)[0] : pending.shift();
      if (call) out.push({ role: "tool", tool_call_id: call.id, content: m.content ?? "" });
      else out.push({ role: "user", content: `[Result of ${m.tool_name ?? "a tool"}]\n${m.content ?? ""}` });
      continue;
    }
    flush();
    if (m.role === "assistant") {
      const msg: Record<string, unknown> = { role: "assistant", content: m.content || (m.tool_calls?.length ? null : "") };
      if (m.tool_calls?.length) {
        msg.tool_calls = m.tool_calls.map((c) => {
          const id = `call_${++seq}`;
          pending.push({ id, name: c.function.name });
          const args = typeof c.function.arguments === "string" ? c.function.arguments : JSON.stringify(c.function.arguments ?? {});
          return { id, type: "function", function: { name: c.function.name, arguments: args }, ...(c.extra_content ? { extra_content: c.extra_content } : {}) };
        });
      }
      out.push(msg);
      continue;
    }
    if (m.role === "user" && m.images?.length) {
      out.push({
        role: "user",
        content: [
          ...(m.content ? [{ type: "text", text: m.content }] : []),
          ...m.images.map((b) => ({ type: "image_url", image_url: { url: `data:${imageMime(b)};base64,${b}` } })),
        ],
      });
      continue;
    }
    out.push({ role: m.role, content: m.content ?? "" });
  }
  flush();
  return out;
}

/** An Ollama /api/chat body to a streaming Chat Completions request for `model`. keep_alive and num_ctx don't apply. */
export function toChatRequest(body: Record<string, unknown>, model: RemoteModel): Record<string, unknown> {
  const options = (body.options ?? {}) as Record<string, unknown>;
  const req: Record<string, unknown> = {
    model: model.id,
    messages: toOpenAIMessages((body.messages ?? []) as InMessage[]),
    stream: true,
    stream_options: { include_usage: true },
  };
  const asked = typeof options.num_predict === "number" && options.num_predict > 0 ? options.num_predict : undefined;
  const max = asked && model.maxOutput ? Math.min(asked, model.maxOutput) : (asked ?? model.maxOutput);
  if (max) req.max_tokens = max;
  if (typeof options.temperature === "number") req.temperature = options.temperature;
  if (typeof options.top_p === "number") req.top_p = options.top_p;
  if (typeof options.seed === "number") req.seed = options.seed;
  if (Array.isArray(options.stop) && options.stop.length) req.stop = options.stop;
  if (Array.isArray(body.tools) && body.tools.length) req.tools = body.tools;
  if (req.tools && body.tool_choice) req.tool_choice = body.tool_choice;
  const effort = effortFor(model, body.think);
  if (effort && model.thinkingStyle === "google") req.extra_body = { google: { thinking_config: { include_thoughts: true, thinking_level: effort } } };
  else if (effort) req.reasoning_effort = effort;
  return { ...req, ...(model.extraBody ?? {}) };
}

/** The text after "data:" in each server-sent event line; comments, other fields and "[DONE]" are skipped. */
export function sseData(lines: string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (data && data !== "[DONE]") out.push(data);
  }
  return out;
}

function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  // Google's Vertex AI sends its error inside a list.
  if (Array.isArray(e) && e.length) return errorText(e[0]);
  if (e && typeof e === "object") {
    const o = e as { message?: unknown; error?: unknown; Message?: unknown };
    if (typeof o.message === "string") return o.message;
    if (typeof o.Message === "string") return o.Message;
    if (o.error) return errorText(o.error);
  }
  return "The model service sent an error.";
}

/** The error message in a provider's error body, whatever shape it takes. */
export function providerError(text: string, status: number): string {
  try {
    return errorText(JSON.parse(text));
  } catch {
    return text.trim().slice(0, 400) || `The model service answered ${status}.`;
  }
}

/**
 * Streamed Chat Completions events to Ollama-shaped chunks: text and reasoning as they come, then one last chunk with
 * the tool calls (their arguments arrive in pieces), the stop reason and the token counts.
 */
export class StreamTranslator {
  private calls = new Map<number, { name: string; args: string; extra?: unknown }>();
  private usage: { prompt_tokens?: number; completion_tokens?: number } = {};
  private finish: string | undefined;
  private firstAt: number | undefined;
  private readonly started: number;

  constructor(started = Date.now()) {
    this.started = started;
  }

  push(event: unknown, now = Date.now()): CompatChunk[] {
    const e = event as {
      error?: unknown;
      usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
      choices?: {
        delta?: {
          content?: string | null;
          /** Gemini marks its reasoning as content with extra_content.google.thought. */
          extra_content?: { google?: { thought?: boolean } } | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string }; extra_content?: unknown }[];
        };
        finish_reason?: string | null;
      }[];
    };
    if (e.error) throw new Error(errorText(e.error));
    if (e.usage) this.usage = e.usage;
    const out: CompatChunk[] = [];
    for (const choice of e.choices ?? []) {
      const d = choice.delta ?? {};
      const geminiThought = d.extra_content?.google?.thought === true;
      const thinking = (geminiThought ? d.content : (d.reasoning_content ?? d.reasoning)) ?? "";
      const content = geminiThought ? "" : (d.content ?? "");
      if (thinking || content) {
        this.firstAt ??= now;
        out.push({ message: { role: "assistant", ...(content ? { content } : {}), ...(thinking ? { thinking } : {}) }, done: false });
      }
      for (const t of d.tool_calls ?? []) {
        this.firstAt ??= now;
        const i = t.index ?? this.calls.size;
        const call = this.calls.get(i) ?? { name: "", args: "" };
        if (t.function?.name) call.name += t.function.name;
        if (t.function?.arguments) call.args += t.function.arguments;
        // Gemini 3 sends a thought signature with a call and refuses the next request without it.
        if (t.extra_content) call.extra = t.extra_content;
        this.calls.set(i, call);
      }
      if (choice.finish_reason) this.finish = choice.finish_reason;
    }
    return out;
  }

  end(now = Date.now()): CompatChunk {
    const tool_calls: InCall[] = [...this.calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, c]) => c.name)
      .map(([, c]) => {
        let args: Record<string, unknown> | string = c.args;
        try {
          args = c.args.trim() ? (JSON.parse(c.args) as Record<string, unknown>) : {};
        } catch {
          /* agent.ts parses or reports arguments that aren't JSON */
        }
        return { function: { name: c.name, arguments: args }, ...(c.extra ? { extra_content: c.extra } : {}) };
      });
    return {
      message: { role: "assistant", content: "", ...(tool_calls.length ? { tool_calls } : {}) },
      done: true,
      done_reason: this.finish === "length" ? "length" : "stop",
      prompt_eval_count: this.usage.prompt_tokens,
      eval_count: this.usage.completion_tokens,
      eval_duration: this.firstAt !== undefined ? Math.max(1, now - this.firstAt) * 1e6 : undefined,
      total_duration: (now - this.started) * 1e6,
    };
  }
}

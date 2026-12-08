import "server-only";
import { config, ollamaHeaders } from "./config";
import type { ModelInfo, ThinkLevel } from "@/lib/types";
import { findRemote, remoteChatStream, remoteInfo, remoteInfos, remoteProblem } from "./providers";

interface TagModel {
  name: string;
  size: number;
  modified_at: string;
  digest: string;
  details?: { family?: string; parameter_size?: string; quantization_level?: string };
}

interface ShowResponse {
  capabilities?: string[];
  serving_context_length?: number;
  thinking?: { values?: ThinkLevel[]; default?: ThinkLevel };
}

/** /api/show results keyed by digest, so a re-pulled model is re-read. */
const showCache = new Map<string, ShowResponse>();

async function show(name: string, digest: string): Promise<ShowResponse> {
  const key = `${name}@${digest}`;
  const hit = showCache.get(key);
  if (hit) return hit;
  try {
    const res = await fetch(`${config.ollamaUrl}/api/show`, {
      method: "POST",
      headers: ollamaHeaders(),
      body: JSON.stringify({ model: name }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return {};
    const data = (await res.json()) as ShowResponse;
    const slim: ShowResponse = {
      capabilities: data.capabilities,
      serving_context_length: data.serving_context_length,
      thinking: data.thinking,
    };
    showCache.set(key, slim);
    return slim;
  } catch {
    return {};
  }
}

/** Ollama's models and the online ones that have a key (providers.ts). With Ollama down, the online ones still list. */
export async function listModels(): Promise<ModelInfo[]> {
  const remote = remoteInfos();
  let local: ModelInfo[] = [];
  try {
    local = await listLocalModels();
  } catch (e) {
    if (!remote.length) throw e;
  }
  return [...local, ...remote].sort((a, b) => a.name.localeCompare(b.name));
}

async function listLocalModels(): Promise<ModelInfo[]> {
  const res = await fetch(`${config.ollamaUrl}/api/tags`, {
    headers: ollamaHeaders(),
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Ollama answered ${res.status} for the model list`);
  const { models = [] } = (await res.json()) as { models?: TagModel[] };

  const infos = await Promise.all(
    models.map(async (m): Promise<ModelInfo> => {
      const s = await show(m.name, m.digest);
      const caps = s.capabilities ?? [];
      return {
        name: m.name,
        sizeBytes: m.size,
        parameterSize: m.details?.parameter_size ?? "",
        quantization: m.details?.quantization_level ?? "",
        family: m.details?.family ?? "",
        capabilities: caps,
        contextLength: s.serving_context_length ?? 0,
        thinkLevels: caps.includes("thinking") ? (s.thinking?.values ?? [false, true]) : [],
        thinkDefault: caps.includes("thinking") ? (s.thinking?.default ?? true) : null,
      };
    })
  );
  // Embedding-only models can't chat.
  return infos
    .filter((m) => !m.capabilities.length || m.capabilities.includes("completion"))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getModel(name: string): Promise<ModelInfo | undefined> {
  return remoteInfo(name) ?? (await listModels()).find((m) => m.name === name);
}

/** The error for a chat whose model can't be found: an online model without its key, or a model Ollama doesn't have. */
export function missingModel(name: string): string {
  return remoteProblem(name) ?? `The model "${name}" isn't installed in Ollama.`;
}

export interface OllamaToolCall {
  function: { name: string; arguments: Record<string, unknown> | string };
}

export interface OllamaMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  thinking?: string;
  images?: string[];
  tool_calls?: OllamaToolCall[];
  tool_name?: string;
}

export interface OllamaChunk {
  message?: { role: string; content?: string; thinking?: string; tool_calls?: OllamaToolCall[] };
  done: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
  eval_count?: number;
  eval_duration?: number;
  load_duration?: number;
  total_duration?: number;
  error?: string;
}

/**
 * Stream /api/chat. Aborting `signal` closes the socket, which makes Ollama stop generating. A chat for an online model
 * goes to its provider instead and comes back in the same shape.
 */
export async function* chatStream(body: Record<string, unknown>, signal: AbortSignal): AsyncGenerator<OllamaChunk> {
  if (findRemote(String(body.model))) {
    yield* remoteChatStream(body, signal);
    return;
  }
  const res = await fetch(`${config.ollamaUrl}/api/chat`, {
    method: "POST",
    headers: ollamaHeaders(),
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    let message = text.slice(0, 400) || `Ollama answered ${res.status}`;
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? message;
    } catch {
      /* plain text error */
    }
    throw new Error(message);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const chunk = JSON.parse(line) as OllamaChunk;
        if (chunk.error) throw new Error(chunk.error);
        yield chunk;
      }
    }
    if (buffer.trim()) yield JSON.parse(buffer) as OllamaChunk;
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

/** Unload every model Ollama holds, then wait until VRAM is released. */
export async function unloadAllModels(timeoutMs = 45_000): Promise<string[]> {
  const loaded = await loadedModels();
  await Promise.all(
    loaded.map((model) =>
      fetch(`${config.ollamaUrl}/api/generate`, {
        method: "POST",
        headers: ollamaHeaders(),
        body: JSON.stringify({ model, keep_alive: 0 }),
      }).catch(() => undefined)
    )
  );
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && (await loadedModels()).length) {
    await new Promise((r) => setTimeout(r, 500));
  }
  return loaded;
}

export async function loadedModels(): Promise<string[]> {
  try {
    const res = await fetch(`${config.ollamaUrl}/api/ps`, { headers: ollamaHeaders(), cache: "no-store" });
    const data = (await res.json()) as { models?: { name: string }[] };
    return (data.models ?? []).map((m) => m.name);
  } catch {
    return [];
  }
}

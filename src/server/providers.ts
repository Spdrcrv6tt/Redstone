import "server-only";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { ModelInfo } from "@/lib/types";
import { providerError, sseData, StreamTranslator, toChatRequest, type CompatChunk, type RemoteModel } from "./openai-compat";

/**
 * Models from online services (Amazon Bedrock first), offered beside the Ollama models. config/models.json lists
 * them; ollama.ts merges them into the model list and sends their chats here. Each provider speaks the OpenAI Chat
 * Completions API, so one client serves them all. A provider's key comes from its environment variable or from its
 * key file in the data folder (deploy/set-provider-key.ps1); without one its models aren't offered.
 */

interface Provider {
  id: string;
  label: string;
  baseUrl: string;
  keyEnv?: string;
  keyFile?: string;
  models: RemoteModel[];
}

interface ModelsConfig {
  /** The local model Live voice's quick checks use while the chat runs on an online model. */
  localHelper?: string;
  providers: Provider[];
}

const DATA_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.REDSTONE_DATA_DIR?.trim() || "D:\\OLLAMA_HOST\\redstone-data");
const configFile = () =>
  process.env.REDSTONE_MODELS_FILE?.trim() ||
  path.join(/*turbopackIgnore: true*/ process.env.REDSTONE_CONFIG_DIR?.trim() || path.join(/*turbopackIgnore: true*/ process.cwd(), "config"), "models.json");

let cached: { file: string; mtime: number; config: ModelsConfig } | null = null;

/** config/models.json, re-read when it changes. A broken edit keeps the last good copy. */
function loadConfig(): ModelsConfig {
  const file = configFile();
  try {
    const mtime = statSync(/*turbopackIgnore: true*/ file).mtimeMs;
    if (cached && cached.file === file && cached.mtime === mtime) return cached.config;
    const raw = JSON.parse(readFileSync(/*turbopackIgnore: true*/ file, "utf8").replace(/^\uFEFF/, "")) as Partial<ModelsConfig>;
    const config: ModelsConfig = {
      localHelper: typeof raw.localHelper === "string" ? raw.localHelper : undefined,
      providers: (raw.providers ?? []).filter((p) => p && p.id && p.baseUrl && Array.isArray(p.models)),
    };
    cached = { file, mtime, config };
    return config;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error(`[models] ${file}: ${(e as Error).message}`);
    return cached?.config ?? { providers: [] };
  }
}

const keyCache = new Map<string, { mtime: number; key: string }>();

function keyFor(p: Provider): string {
  const fromEnv = p.keyEnv ? process.env[p.keyEnv]?.trim() : "";
  if (fromEnv) return fromEnv;
  if (!p.keyFile) return "";
  const file = path.resolve(DATA_DIR, p.keyFile);
  if (!file.startsWith(DATA_DIR + path.sep)) return "";
  try {
    const mtime = statSync(/*turbopackIgnore: true*/ file).mtimeMs;
    const hit = keyCache.get(file);
    if (hit && hit.mtime === mtime) return hit.key;
    const key = readFileSync(/*turbopackIgnore: true*/ file, "utf8").replace(/^\uFEFF/, "").trim();
    keyCache.set(file, { mtime, key });
    return key;
  } catch {
    return "";
  }
}

/** The online models that can be used now (their provider has a key). */
function available(): { model: RemoteModel; provider: Provider }[] {
  return loadConfig().providers.flatMap((provider) => (keyFor(provider) ? provider.models.map((model) => ({ model, provider })) : []));
}

export function findRemote(name: string): { model: RemoteModel; provider: Provider } | undefined {
  return available().find((r) => r.model.name === name);
}

/** Why an online model named in the config can't be used, or undefined if no such model is configured. */
export function remoteProblem(name: string): string | undefined {
  for (const p of loadConfig().providers) {
    if (p.models.some((m) => m.name === name) && !keyFor(p)) return `${name} needs a ${p.label} API key, and this server doesn't have one yet.`;
  }
  return undefined;
}

export function localHelper(): string | undefined {
  return loadConfig().localHelper;
}

function info({ model, provider }: { model: RemoteModel; provider: Provider }): ModelInfo {
  const caps = model.capabilities ?? ["completion"];
  return {
    name: model.name,
    sizeBytes: 0,
    parameterSize: "",
    quantization: "",
    family: model.family ?? "",
    capabilities: caps,
    contextLength: model.contextLength ?? 0,
    thinkLevels: caps.includes("thinking") ? (model.thinkLevels ?? [true]) : [],
    thinkDefault: caps.includes("thinking") ? (model.thinkDefault ?? null) : null,
    provider: provider.label,
  };
}

export function remoteInfos(): ModelInfo[] {
  return available().map(info);
}

export function remoteInfo(name: string): ModelInfo | undefined {
  const r = findRemote(name);
  return r ? info(r) : undefined;
}

/** A chat request for an online model, streamed back in Ollama's chunk shape. Aborting `signal` ends the request. */
export async function* remoteChatStream(body: Record<string, unknown>, signal: AbortSignal): AsyncGenerator<CompatChunk> {
  const r = findRemote(String(body.model));
  if (!r) throw new Error(remoteProblem(String(body.model)) ?? `The model "${String(body.model)}" isn't available.`);
  const started = Date.now();
  const res = await fetch(`${r.provider.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyFor(r.provider)}` },
    body: JSON.stringify(toChatRequest(body, r.model)),
    signal,
  });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    throw new Error(`${r.provider.label}: ${providerError(text, res.status)}`);
  }
  const t = new StreamTranslator(started);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let last: CompatChunk | undefined;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const nl = buffer.lastIndexOf("\n");
      if (nl < 0) continue;
      const lines = buffer.slice(0, nl).split("\n");
      buffer = buffer.slice(nl + 1);
      for (const data of sseData(lines)) yield* t.push(JSON.parse(data));
    }
    for (const data of sseData([buffer])) yield* t.push(JSON.parse(data));
    last = t.end();
    yield last;
  } finally {
    reader.cancel().catch(() => undefined);
    // Token counts in the service log, for keeping an eye on what the online models cost.
    console.log(
      `[models] ${r.model.name}: ${last?.prompt_eval_count ?? "?"} in, ${last?.eval_count ?? "?"} out, ${((Date.now() - started) / 1000).toFixed(1)} s${last ? "" : " (ended early)"}`
    );
  }
}

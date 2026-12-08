import "server-only";
import { createSign } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { ModelInfo } from "@/lib/types";
import { providerError, sseData, StreamTranslator, toChatRequest, type CompatChunk, type RemoteModel } from "./openai-compat";

/**
 * Models from online services (Amazon Bedrock first), offered beside the Ollama models. config/models.json lists
 * them; ollama.ts merges them into the model list and sends their chats here. Each provider speaks the OpenAI Chat
 * Completions API, so one client serves them all. A provider's key comes from its environment variable or from its
 * key file in the data folder (deploy/set-provider-key.ps1); without one its models aren't offered. A baseUrl may
 * hold {project} (Google Cloud's Vertex AI), filled from projectEnv or projectFile the same way, or from the
 * service-account key, so the project ID stays out of the public config. With auth "google-service-account" the key
 * is a Google service-account key (JSON) that signs in for short-lived access tokens.
 */

interface Provider {
  id: string;
  label: string;
  baseUrl: string;
  keyEnv?: string;
  keyFile?: string;
  /** The header that carries the key, as is (e.g. "x-goog-api-key"); without it, "Authorization: Bearer <key>". */
  authHeader?: string;
  auth?: "google-service-account";
  projectEnv?: string;
  projectFile?: string;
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

/** A value from an environment variable, else from a file inside the data folder (a key, a project ID). */
function secretValue(env: string | undefined, keyFile: string | undefined): string {
  const fromEnv = env ? process.env[env]?.trim() : "";
  if (fromEnv) return fromEnv;
  if (!keyFile) return "";
  const file = path.resolve(DATA_DIR, keyFile);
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

function keyFor(p: Provider): string {
  return secretValue(p.keyEnv, p.keyFile);
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
  project_id?: string;
}

/** The provider's service-account key, when it signs in with one and the key reads as one. */
function serviceAccount(p: Provider): ServiceAccount | undefined {
  if (p.auth !== "google-service-account") return undefined;
  try {
    const sa = JSON.parse(keyFor(p)) as Partial<ServiceAccount>;
    return sa.client_email && sa.private_key ? (sa as ServiceAccount) : undefined;
  } catch {
    return undefined;
  }
}

const tokens = new Map<string, { token: string; until: number }>();

/** A Google access token for the service account (good for an hour; renewed five minutes before it runs out). */
async function googleToken(p: Provider, sa: ServiceAccount): Promise<string> {
  const hit = tokens.get(sa.client_email);
  if (hit && hit.until > Date.now() + 5 * 60_000) return hit.token;
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: sa.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 };
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64(claims)}`;
  const assertion = `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(sa.private_key, "base64url")}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!res.ok || !body.access_token) throw new Error(`${p.label}: sign-in failed (${body.error_description ?? body.error ?? res.status}).`);
  tokens.set(sa.client_email, { token: body.access_token, until: Date.now() + (body.expires_in ?? 3600) * 1000 });
  return body.access_token;
}

/** The provider's base URL with {project} filled in, or "" while the project isn't set. */
function baseUrlFor(p: Provider): string {
  if (!p.baseUrl.includes("{project}")) return p.baseUrl;
  const project = secretValue(p.projectEnv, p.projectFile) || serviceAccount(p)?.project_id || "";
  return /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(project) ? p.baseUrl.replaceAll("{project}", project) : "";
}

function ready(p: Provider): boolean {
  return Boolean(keyFor(p) && baseUrlFor(p) && (p.auth !== "google-service-account" || serviceAccount(p)));
}

/** The online models that can be used now (their provider has a key, and a project if it needs one). */
function available(): { model: RemoteModel; provider: Provider }[] {
  return loadConfig().providers.flatMap((provider) => (ready(provider) ? provider.models.map((model) => ({ model, provider })) : []));
}

export function findRemote(name: string): { model: RemoteModel; provider: Provider } | undefined {
  return available().find((r) => r.model.name === name);
}

/** Why an online model named in the config can't be used, or undefined if no such model is configured. */
export function remoteProblem(name: string): string | undefined {
  for (const p of loadConfig().providers) {
    if (!p.models.some((m) => m.name === name)) continue;
    if (!keyFor(p)) return `${name} needs a ${p.label} API key, and this server doesn't have one yet.`;
    if (p.auth === "google-service-account" && !serviceAccount(p)) return `${name} needs a ${p.label} service-account key, and the saved one doesn't read as one.`;
    if (!baseUrlFor(p)) return `${name} needs the ${p.label} project ID, and this server doesn't have it yet.`;
  }
  return undefined;
}

/** Tool rounds per reply for an online model: they answer fast, so more than a local model gets. */
export function remoteToolSteps(name: string): number | undefined {
  const r = findRemote(name);
  return r ? (r.model.maxToolSteps ?? 12) : undefined;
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
  const sa = serviceAccount(r.provider);
  const key = sa ? await googleToken(r.provider, sa) : keyFor(r.provider);
  const request = JSON.stringify(toChatRequest(body, r.model));
  let res: Response;
  // A busy service (429, 5xx) or Google's passing "eligible paid billing account" refusal (it comes and goes for a
  // while after a Cloud account is upgraded) gets three more tries a few seconds apart. A refused request costs nothing.
  for (let attempt = 1; ; attempt++) {
    res = await fetch(`${baseUrlFor(r.provider).replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(r.provider.authHeader && !sa ? { [r.provider.authHeader]: key } : { Authorization: `Bearer ${key}` }) },
      body: request,
      signal,
    });
    if (res.ok && res.body) break;
    const text = await res.text().catch(() => "");
    const passing = res.status === 429 || res.status >= 500 || (res.status === 403 && /eligible paid billing account/i.test(text));
    if (!passing || attempt >= 4 || signal.aborted) throw new Error(`${r.provider.label}: ${providerError(text, res.status)}`);
    console.log(`[models] ${r.model.name}: ${res.status} on try ${attempt}, trying again`);
    await new Promise((done) => setTimeout(done, 1000 * 2 ** (attempt - 1)));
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

"use client";

import type { Attachment, ConversationMeta, MemoryEntry, Message, ModelInfo } from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    cache: "no-store",
  });
  if (res.status === 401) {
    location.href = `/login?from=${encodeURIComponent(location.pathname)}`;
    throw new ApiError("Your session expired. Sign in again.", 401);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(body?.error ?? `The server answered ${res.status}.`, res.status);
  }
  return res.json() as Promise<T>;
}

export type ConversationSummary = ConversationMeta & { activeTurn?: string | null };

export const api = {
  models: () => call<{ models: ModelInfo[]; loaded: string[] }>("/api/models"),
  conversations: () => call<{ conversations: ConversationSummary[] }>("/api/conversations"),
  conversation: (id: string) =>
    call<{ conversation: ConversationMeta; messages: Message[]; activeTurn: string | null }>(`/api/conversations/${id}`),
  patchConversation: (id: string, patch: { title?: string; model?: string; pinned?: boolean }) =>
    call<{ conversation: ConversationMeta }>(`/api/conversations/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteConversation: (id: string) => call<{ ok: true }>(`/api/conversations/${id}`, { method: "DELETE" }),
  stopTurn: (id: string) => call<{ stopped: boolean }>(`/api/turns/${id}/stop`, { method: "POST" }),
  upload: (a: { name: string; mimeType: string; kind: "image" | "text"; path?: string; data: string }) =>
    call<{ attachment: Attachment }>("/api/attachments", { method: "POST", body: JSON.stringify(a) }),
  settings: () => call<{ settings: Record<string, unknown> }>("/api/settings"),
  saveSettings: (s: Record<string, unknown>) => call<{ settings: Record<string, unknown> }>("/api/settings", { method: "PUT", body: JSON.stringify(s) }),
  memories: () => call<{ memories: MemoryEntry[]; limit: number }>("/api/memory"),
  addMemory: (text: string) => call<{ memories: MemoryEntry[] }>("/api/memory", { method: "POST", body: JSON.stringify({ text }) }),
  editMemory: (id: number, text: string) => call<{ memories: MemoryEntry[] }>(`/api/memory/${id}`, { method: "PATCH", body: JSON.stringify({ text }) }),
  deleteMemory: (id: number) => call<{ memories: MemoryEntry[] }>(`/api/memory/${id}`, { method: "DELETE" }),
  clearMemories: () => call<{ memories: MemoryEntry[] }>("/api/memory", { method: "DELETE" }),
  import: (conversations: unknown[]) => call<{ imported: number }>("/api/import", { method: "POST", body: JSON.stringify({ conversations }) }),
};

/** Open a turn stream: POST to start one, or GET to re-attach. Throws ApiError on a non-2xx answer. */
export async function openTurnStream(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json" }, cache: "no-store" });
  if (res.status === 401) {
    location.href = "/login";
    throw new ApiError("Your session expired.", 401);
  }
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(body?.error ?? `The server answered ${res.status}.`, res.status);
  }
  return res;
}

/**
 * Reads newline-delimited JSON. With `idleMs`, a stream that goes quiet that long ends as if closed: a connection
 * that died without an error (Wi-Fi to cellular) otherwise waits forever. Turn streams send a blank line every
 * 15 s, so a healthy one is never quiet that long. Aborting `signal` ends the stream the same way.
 */
export async function* readNdjson<T>(res: Response, opts: { idleMs?: number; signal?: AbortSignal } = {}): AsyncGenerator<T> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const end = () => void reader.cancel().catch(() => undefined);
  const arm = () => {
    if (!opts.idleMs) return;
    clearTimeout(timer);
    timer = setTimeout(end, opts.idleMs);
  };
  opts.signal?.addEventListener("abort", end);
  if (opts.signal?.aborted) end();
  try {
    arm();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      arm();
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) yield JSON.parse(line) as T;
      }
    }
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", end);
    reader.cancel().catch(() => undefined);
  }
}

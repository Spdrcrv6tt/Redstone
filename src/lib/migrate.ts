"use client";

import { api } from "./api";
import { useSettings } from "./settings";
import type { Attachment, GeneratedImage, Message, Source, ToolEvent } from "./types";

const OLD_KEY = "redstone-app";

interface OldMessage {
  id: string;
  role: string;
  content: string;
  timestamp?: number;
  model?: string;
  error?: string;
  attachments?: { id: string; name: string; mimeType: string; size: number; base64?: string; textContent?: string }[];
  search?: { query?: string; sources?: Source[] };
}

interface OldConversation {
  id: string;
  title: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  messages: OldMessage[];
}

/** Pull generated images out of Redstone 1's <redstone-image> blocks and drop its widget markup. */
function convertContent(content: string): { content: string; images: GeneratedImage[] } {
  const images: GeneratedImage[] = [];
  let text = content.replace(/<redstone-image\s*>([\s\S]*?)<\/redstone-image\s*>/gi, (_, json: string) => {
    try {
      const spec = JSON.parse(json.replace(/^```(?:json)?|```$/g, "").trim()) as { positive_prompt?: string; negative_prompt?: string; url?: string };
      if (spec.positive_prompt) {
        images.push({
          id: crypto.randomUUID(),
          spec: { prompt: spec.positive_prompt, negativePrompt: spec.negative_prompt, aspect: "landscape", quality: "photo" },
          status: spec.url ? "done" : "error",
          url: spec.url,
          error: spec.url ? undefined : "This image was never generated.",
        });
      }
    } catch {
      /* unreadable block */
    }
    return "";
  });
  text = text
    .replace(/<redstone-(widget|flashcards|quiz|diagram)\b[\s\S]*?(<\/redstone-\1\s*>|$)/gi, "\n_(Interactive widget from the old Redstone, no longer supported.)_\n")
    .trim();
  return { content: text, images };
}

/**
 * One-time move of Redstone 1 history from this browser's localStorage to the server, where the iOS
 * app can see it too. The old key is removed only after the server confirms.
 */
export async function migrateFromV1(): Promise<number> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(OLD_KEY);
  } catch {
    return 0;
  }
  if (!raw) return 0;

  let parsed: { state?: { conversations?: OldConversation[]; settings?: Record<string, unknown>; theme?: string } };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 0;
  }

  const conversations = (parsed.state?.conversations ?? [])
    .filter((c) => Array.isArray(c.messages) && c.messages.length)
    .map((c) => {
      const attachmentData: Record<string, string> = {};
      const messages: Message[] = c.messages
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => {
          const attachments: Attachment[] | undefined = m.attachments?.map((a) => {
            const isImage = !!a.base64 && a.mimeType.startsWith("image/");
            const data = isImage ? a.base64 : a.textContent;
            if (data) attachmentData[a.id] = data;
            return { id: a.id, name: a.name, mimeType: a.mimeType, size: a.size, kind: isImage ? "image" : "text" };
          });
          const { content, images } = m.role === "assistant" ? convertContent(m.content ?? "") : { content: m.content ?? "", images: [] };
          const tools: ToolEvent[] | undefined = m.search?.sources?.length
            ? [{ id: crypto.randomUUID(), name: "web_search", label: m.search.query || "Web search", status: "done", sources: m.search.sources, offset: 0 }]
            : undefined;
          return {
            id: m.id,
            role: m.role as "user" | "assistant",
            content,
            createdAt: m.timestamp ?? c.createdAt,
            model: m.model,
            ...(attachments?.length ? { attachments } : {}),
            ...(tools ? { tools } : {}),
            ...(images.length ? { images } : {}),
            ...(m.error ? { error: m.error } : {}),
          };
        });
      return { id: c.id, title: c.title || "Untitled chat", model: c.model, createdAt: c.createdAt, updatedAt: c.updatedAt, messages, attachmentData };
    });

  let imported = 0;
  // Batches keep each request a reasonable size when old chats carry images.
  for (let i = 0; i < conversations.length; i += 10) {
    imported += (await api.import(conversations.slice(i, i + 10))).imported;
  }

  const s = parsed.state?.settings ?? {};
  const patch: Record<string, unknown> = {};
  if (typeof s.systemPrompt === "string" && s.systemPrompt) patch.systemPrompt = s.systemPrompt;
  if (typeof s.displayName === "string" && s.displayName) patch.displayName = s.displayName;
  if (s.searchMode === "always") patch.searchMode = "always";
  if (s.searchMode === "never") patch.searchMode = "off";
  if (parsed.state?.theme === "dark" || parsed.state?.theme === "light") patch.theme = parsed.state.theme;
  useSettings.getState().update(patch);

  localStorage.removeItem(OLD_KEY);
  return imported;
}

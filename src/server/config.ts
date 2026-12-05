import "server-only";

function trimUrl(value: string | undefined, fallback: string): string {
  return (value?.trim() || fallback).replace(/\/+$/, "");
}

/**
 * OLLAMA_HOST is also Ollama's own *listen* setting (0.0.0.0 on this PC, set machine-wide), so only
 * trust it when it is a full URL. REDSTONE_OLLAMA_URL wins when set.
 */
function ollamaUrl(): string {
  for (const v of [process.env.REDSTONE_OLLAMA_URL, process.env.OLLAMA_HOST]) {
    if (v && /^https?:\/\//i.test(v.trim())) return trimUrl(v, "");
  }
  return "http://127.0.0.1:11434";
}

/** Server-side configuration. Every upstream lives on this machine; nothing comes from the browser. */
export const config = {
  ollamaUrl: ollamaUrl(),
  ollamaApiKey: process.env.OLLAMA_API_KEY?.trim() || "",
  braveApiKey: process.env.BRAVE_SEARCH_API_KEY?.trim() || "",
  comfyUrl: trimUrl(process.env.COMFYUI_URL, "http://127.0.0.1:8188"),
  /** Scheduled task that starts ComfyUI when it is not running. */
  comfyTask: process.env.COMFYUI_TASK?.trim() || "Redstone ComfyUI",
  /** How long Ollama keeps a chat model loaded after the last request. */
  keepAlive: process.env.REDSTONE_KEEP_ALIVE?.trim() || "30m",
  /** Hard cap on tool-call rounds in one assistant turn. */
  maxToolSteps: 6,
} as const;

export function ollamaHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.ollamaApiKey) headers.Authorization = `Bearer ${config.ollamaApiKey}`;
  return headers;
}

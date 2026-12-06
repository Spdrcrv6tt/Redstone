import type { Message, ToolEvent, TurnEvent } from "./types";

/**
 * Applies one turn event to the assistant message it builds. The server uses this to persist the
 * reply; the web app uses the same function to draw it live. (The iOS app mirrors it in Swift.)
 */
export function applyEvent(m: Message, ev: TurnEvent, now = Date.now()): Message {
  switch (ev.t) {
    case "status":
      return { ...m, status: ev.text };
    case "thinking":
      return { ...m, thinking: (m.thinking ?? "") + ev.d, thinkingStartedAt: m.thinkingStartedAt ?? now };
    case "content": {
      const thinkingMs = m.thinking && m.thinkingMs === undefined && m.thinkingStartedAt ? now - m.thinkingStartedAt : m.thinkingMs;
      return { ...m, content: m.content + ev.d, thinkingMs };
    }
    case "tool_start":
      return { ...m, tools: [...(m.tools ?? []), { id: ev.id, name: ev.name, label: ev.label, status: "running", ...(ev.code !== undefined ? { code: ev.code } : {}) }] };
    case "tool_end": {
      const done: Partial<ToolEvent> = { status: ev.ok ? "done" : "error", error: ev.error, sources: ev.sources, offset: ev.offset, images: ev.images, ...(ev.run ? { run: ev.run } : {}), ...(ev.memory ? { memory: ev.memory } : {}) };
      const tools = m.tools ?? [];
      return {
        ...m,
        tools: tools.some((t) => t.id === ev.id)
          ? tools.map((t) => (t.id === ev.id ? { ...t, ...done } : t))
          : [...tools, { id: ev.id, name: "tool", label: "", ...done } as ToolEvent],
      };
    }
    case "image_job":
      return { ...m, images: [...(m.images ?? []), { id: ev.id, spec: ev.spec, status: "queued" }] };
    case "image_status":
      return patchImage(m, ev.id, { status: "running", progress: { step: 0, total: 0, phase: ev.phase } });
    case "image_progress":
      return patchImage(m, ev.id, { status: "running", progress: { step: ev.step, total: ev.total, phase: "Rendering" } });
    case "image_done":
      return patchImage(m, ev.id, { status: "done", url: ev.url, width: ev.width, height: ev.height, seed: ev.seed, seconds: ev.seconds, progress: undefined, error: undefined });
    case "image_error":
      return patchImage(m, ev.id, { status: "error", error: ev.message, progress: undefined });
    case "done":
      return { ...m, status: undefined, stats: ev.stats, thinkingMs: m.thinkingMs ?? (m.thinkingStartedAt && m.thinking ? now - m.thinkingStartedAt : undefined) };
    case "error":
      return { ...m, error: ev.message };
    case "stopped":
      return {
        ...m,
        stopped: true,
        tools: m.tools?.map((t) => (t.status === "running" ? { ...t, status: "error", error: "Stopped" } : t)),
        images: m.images?.map((i) => (i.status === "queued" || i.status === "running" ? { ...i, status: "error", error: "Stopped", progress: undefined } : i)),
      };
    case "turn_end":
      return ev.message;
    default:
      return m;
  }
}

function patchImage(m: Message, id: string, patch: Partial<NonNullable<Message["images"]>[number]>): Message {
  return { ...m, images: m.images?.map((i) => (i.id === id ? { ...i, ...patch } : i)) };
}

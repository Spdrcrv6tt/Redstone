import "server-only";
import type { SearchMode, ThinkLevel, TurnSettings } from "@/lib/types";

const THINK: ThinkLevel[] = [false, true, "low", "medium", "high", "xhigh", "max"];
const SEARCH: SearchMode[] = ["auto", "always", "off"];
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** Validates the reply settings a client sends with a turn (or a Live voice check). */
export function parseSettings(s: Record<string, unknown> | undefined): TurnSettings | string {
  if (!s || typeof s.model !== "string" || !s.model) return "A model is required.";
  return {
    model: s.model,
    think: THINK.includes(s.think as ThinkLevel) ? (s.think as ThinkLevel) : undefined,
    searchMode: SEARCH.includes(s.searchMode as SearchMode) ? (s.searchMode as SearchMode) : "auto",
    imageTool: s.imageTool !== false,
    pythonTool: s.pythonTool !== false,
    temperature: typeof s.temperature === "number" && s.temperature >= 0 && s.temperature <= 2 ? s.temperature : undefined,
    numCtx: typeof s.numCtx === "number" && s.numCtx >= 2048 && s.numCtx <= 1_048_576 ? Math.round(s.numCtx) : undefined,
    systemPrompt: str(s.systemPrompt, 20_000) || undefined,
    displayName: str(s.displayName, 80) || undefined,
    debug: s.debug === true,
    spoken: s.spoken === true,
    memory: s.memory !== false,
  };
}

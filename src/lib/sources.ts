import type { Source, ToolEvent } from "./types";

/** Sources in citation order: each tool's results sit at the offset the server numbered them from. */
export function citationSources(tools: ToolEvent[] | undefined): Source[] {
  const out: Source[] = [];
  for (const t of tools ?? []) {
    if (!t.sources?.length) continue;
    const start = t.offset ?? out.length;
    t.sources.forEach((s, i) => {
      out[start + i] = s;
    });
  }
  return out;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

// The context budget. The model's window is small next to a frontier model's, so what goes into it is chosen:
// long output goes to a file with only its start and end in the window, old tool results are swapped for
// pointers to those files, old reasoning is never sent back, and when the window still fills up the
// conversation is summarized with the full transcript kept on disk. Everything dropped stays findable.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface ToolCall {
  function: { name: string; arguments: Record<string, unknown> | string };
}

export interface Msg {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Only in histories saved before Dec 5, 2026; never sent now (Ollama's Qwen4 template sends every old
   *  reasoning block back to the model, which cost a quarter of the window). */
  thinking?: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
  images?: string[];
  /** Ours, never sent: this tool result was swapped for a pointer to its file. */
  cleared?: boolean;
  /** Ours, never sent: where this tool result's full text is on disk. */
  file?: string;
}

/** What Ollama gets: only the fields it knows. */
export function wire(messages: Msg[]): Record<string, unknown>[] {
  return messages.map((m) => {
    const out: Record<string, unknown> = { role: m.role, content: m.content };
    if (m.tool_calls?.length) out.tool_calls = m.tool_calls;
    if (m.tool_name) out.tool_name = m.tool_name;
    if (m.images?.length) out.images = m.images;
    return out;
  });
}

/** Tokens per image as the vision encoder sees a ~1.6 MP screenshot (measured, rounded up). */
export const IMAGE_TOKENS = 1600;

/** A rough token count: ~3.3 characters a token for this mix of code, paths and prose. The session corrects
 *  it with the real count after every model call. */
export function estimate(messages: Msg[], fixedChars = 0): number {
  let chars = fixedChars;
  let images = 0;
  for (const m of messages) {
    chars += m.content.length + 16;
    if (m.tool_calls?.length) chars += JSON.stringify(m.tool_calls).length;
    if (m.images?.length) images += m.images.length;
  }
  return Math.ceil(chars / 3.3) + images * IMAGE_TOKENS;
}

/** Files that hold what was left out of the window, one folder per session. */
export class Spill {
  readonly dir: string;
  private n: number;
  constructor(dir: string) {
    this.dir = dir;
    this.n = existsSync(dir) ? readdirSync(dir).length : 0;
  }
  save(label: string, text: string): string {
    mkdirSync(this.dir, { recursive: true });
    const name = `${String(++this.n).padStart(4, "0")}-${label.replace(/[^\w.-]+/g, "_").slice(0, 40)}.txt`;
    const file = path.join(this.dir, name);
    writeFileSync(file, text, "utf8");
    return file;
  }
}

export type SpillFn = (label: string, text: string) => string;

function lineCount(s: string): number {
  let n = 1;
  for (let i = s.indexOf("\n"); i >= 0; i = s.indexOf("\n", i + 1)) n++;
  return n;
}

/** Output longer than the budget: its start and end go to the model (cut at line breaks), all of it to a file
 *  the model can read in parts or grep. `head` is the share of the budget given to the start. */
export function fit(text: string, budget: number, spill: SpillFn, label: string, head = 0.3): string {
  if (text.length <= budget) return text;
  const file = spill(label, text);
  let start = text.slice(0, Math.floor(budget * head));
  let end = text.slice(text.length - Math.floor(budget * (1 - head)));
  const nl = start.lastIndexOf("\n");
  if (nl > start.length * 0.5) start = start.slice(0, nl);
  const nl2 = end.indexOf("\n");
  if (nl2 >= 0 && nl2 < end.length * 0.5) end = end.slice(nl2 + 1);
  const left = text.length - start.length - end.length;
  const lines = lineCount(text.slice(start.length, text.length - end.length));
  return `${start}\n[... ${left.toLocaleString("en-US")} characters (${lines.toLocaleString("en-US")} lines) not shown here. All ${lineCount(text).toLocaleString("en-US")} lines are in ${file}; read parts of it with offset and limit, or grep it.]\n${end}`;
}

const DECL =
  /^\s{0,8}(?:(?:export|public|private|protected|internal|static|async|pub(?:\([\w:]+\))?|abstract|final|override|default|unsafe|extern|inline|virtual)\s+)*(?:function\*?|class|interface|type|enum|struct|union|impl|trait|def|fn|func|module|namespace|record|object|protocol|extension|macro_rules!|const\s+\w+\s*=\s*(?:async\s*)?(?:\(|function|\w+\s*=>)|let\s+\w+\s*=\s*(?:async\s*)?\(|[\w<>,\[\]\s*&:]+\s+\w+\s*\([^;]*\)\s*\{?\s*$)/;
const HEADING = /^#{1,4}\s+\S/;

/** Where things are in a long file: declarations (most languages) or Markdown headings, with line numbers. */
export function outline(lines: string[], from: number, max = 80): string[] {
  const md = lines.slice(0, 200).filter((l) => HEADING.test(l)).length >= 2;
  const out: string[] = [];
  for (let i = from; i < lines.length && out.length < max; i++) {
    const l = lines[i];
    if (l.length > 300) continue;
    if (md ? HEADING.test(l) : DECL.test(l) && !/^\s*(?:if|for|while|switch|catch|return|else)\b/.test(l)) {
      out.push(`${i + 1}: ${l.trim().slice(0, 140)}`);
    }
  }
  return out;
}

/** Readable text from a web page: the main content if the page marks it, without menus, scripts and forms. */
export function htmlToText(html: string): string {
  let h = html.replace(/<!--[\s\S]*?-->/g, "");
  const main = h.match(/<main\b[\s\S]*?<\/main>/i)?.[0] ?? h.match(/<article\b[\s\S]*?<\/article>/i)?.[0];
  if (main && main.length > 1500) h = main;
  h = h.replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe|template|select|button)\b[\s\S]*?<\/\1>/gi, " ");
  h = h
    .replace(/<(br|hr)\s*\/?>/gi, "\n")
    .replace(/<h([1-6])\b[^>]*>/gi, (_m, n: string) => `\n${"#".repeat(Number(n))} `)
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article|ul|ol|table|blockquote|pre|dd|dt)>/gi, "\n")
    .replace(/<(td|th)\b[^>]*>/gi, " | ")
    .replace(/<a\b[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
      const t = label.replace(/<[^>]+>/g, "").trim();
      return t && t.length < 80 && !href.includes(t) ? `${t} (${href})` : t;
    })
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&mdash;|&ndash;/g, "-")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCharCode(Number(d)))
    .replace(/[ \t ]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  return h.trim();
}

/** Tool-call arguments that can be huge (a whole file in write.content) and are only worth their size while
 *  they're recent. */
const BIG_ARGS = ["content", "new_string", "old_string", "command", "prompt", "text"];

function argsOf(call: ToolCall): Record<string, unknown> {
  const a = call.function.arguments;
  if (typeof a !== "string") return a ?? {};
  try {
    return JSON.parse(a) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export interface ClearResult {
  freedChars: number;
  results: number;
}

/** Swap old tool results (all but the newest `keep`) for a line saying where the full text is, shrink big
 *  arguments of older tool calls, and keep only the newest image. Done in one pass, because any change to
 *  older messages makes the model re-read everything after it once (a few seconds). */
export function clearOld(history: Msg[], spill: SpillFn, keep = 5): ClearResult {
  let freed = 0;
  let results = 0;
  const tools = history.map((m, i) => (m.role === "tool" ? i : -1)).filter((i) => i >= 0);
  const keepTools = new Set(keep > 0 ? tools.slice(-keep) : []);
  for (const i of tools) {
    const m = history[i];
    if (keepTools.has(i) || m.cleared || m.content.length <= 600) continue;
    const file = m.file ?? spill(`${m.tool_name ?? "tool"}-result`, m.content);
    const stub = `[Old ${m.tool_name ?? "tool"} result (${m.content.length.toLocaleString("en-US")} characters) cleared from your context. Full text: ${file}]`;
    freed += m.content.length - stub.length;
    m.content = stub;
    m.file = file;
    m.cleared = true;
    results++;
  }
  const asks = history.map((m, i) => (m.role === "assistant" && m.tool_calls?.length ? i : -1)).filter((i) => i >= 0);
  const keepAsks = new Set(asks.slice(-3));
  for (const i of asks) {
    if (keepAsks.has(i)) continue;
    for (const call of history[i].tool_calls ?? []) {
      const a = argsOf(call);
      let changed = false;
      for (const k of BIG_ARGS) {
        const v = a[k];
        if (typeof v !== "string" || v.length <= 800) continue;
        const where = k === "content" && typeof a.path === "string" ? `; it's in ${a.path}` : "";
        a[k] = `[${v.length.toLocaleString("en-US")} characters, cleared from your context${where}]`;
        freed += v.length - (a[k] as string).length;
        changed = true;
      }
      if (changed) call.function.arguments = a;
    }
  }
  let images = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (!m.images?.length) continue;
    if (++images > 1) {
      delete m.images;
      m.content = `${m.content} (image removed to save context; take a new one if you need to look again)`;
      freed += IMAGE_TOKENS * 3;
    }
  }
  for (const m of history) {
    if (m.thinking) {
      freed += m.thinking.length;
      delete m.thinking;
    }
  }
  return { freedChars: freed, results };
}

/** The whole conversation as readable text, kept on disk when the window is summarized. */
export function transcript(history: Msg[]): string {
  const out: string[] = [];
  for (const m of history) {
    if (m.role === "system") continue;
    if (m.role === "user") out.push(`## John (or the agent host)\n${m.content}`);
    else if (m.role === "assistant") {
      if (m.content) out.push(`## Redstone Code\n${m.content}`);
      for (const c of m.tool_calls ?? []) out.push(`### Tool call: ${c.function.name}\n${JSON.stringify(argsOf(c), null, 1).slice(0, 4000)}`);
    } else if (m.role === "tool") {
      out.push(`### Result of ${m.tool_name ?? "tool"}${m.file ? ` (full text: ${m.file})` : ""}\n${m.content.slice(0, 6000)}`);
    }
  }
  return out.join("\n\n") + "\n";
}

/** The newest steps that fit in `budget` tokens, whole steps only (an assistant call and its results). */
export function recentSteps(steps: Msg[], budget: number): Msg[] {
  const groups: Msg[][] = [];
  for (const m of steps) {
    if (m.role === "assistant" || !groups.length) groups.push([m]);
    else groups[groups.length - 1].push(m);
  }
  const kept: Msg[][] = [];
  let used = 0;
  for (let g = groups.length - 1; g >= 0; g--) {
    const cost = estimate(groups[g]);
    if (used + cost > budget) break;
    kept.unshift(groups[g]);
    used += cost;
  }
  // A step must start with the assistant's call; results without it would confuse the model.
  while (kept.length && kept[0][0].role !== "assistant") kept.shift();
  return kept.flat();
}

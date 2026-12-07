// Hard blocks. Full auto never lifts these: they are John's standing rules, not permissions.
import path from "node:path";

interface Rule {
  test: RegExp;
  why: string;
}

const RULES: Rule[] = [
  { test: /[\\/]\.secrets([\\/]|$)/i, why: "~/.secrets holds credentials" },
  { test: /(^|[\\/])\.env(\.[\w.-]+)?$/i, why: ".env files hold secrets" },
  { test: /(^|[\\/\s"'])[^\\/\s"']*\.env(\.[\w-]+)?(?=$|[\s"'])/i, why: ".env files hold secrets" },
  { test: /haloxr/i, why: "HaloXR law-enforcement work falls under CJIS" },
  { test: /quicksilver/i, why: "Quicksilver records are ITAR-controlled" },
  { test: /[\\/]\.openclaw[\\/]openclaw\.json/i, why: "it holds a gateway token" },
  { test: /[\\/]\.cloudflared[\\/](cert\.pem|[0-9a-f-]{36}\.json)/i, why: "it holds Cloudflare credentials" },
  { test: /credentials\.json|service[-_]account.*\.json/i, why: "it holds credentials" },
];

const NO_COMFY =
  "John doesn't allow Redstone Code to use ComfyUI: it loads image models onto the same GPU you run on and stalls everything. Use placeholder images, or ask John to make images in Redstone chat";

/** The 4090 runs the model itself. ComfyUI next to it stalled a session for good on Dec 5, 2026, so these are
 *  blocked whatever the request says: the install, its port, its scheduled task ("Redstone ComfyUI"), and
 *  Ollama's model loading. Source files that merely mention it (Redstone's own comfy.ts) stay readable. */
const GPU_RULES: Rule[] = [
  { test: /comfy[\s_-]?ui/i, why: NO_COMFY },
  { test: /:8188\b|--port[\s=]+8188\b/i, why: NO_COMFY },
  {
    test: /\bollama(?:\.exe)?["']?\s+(?:run|pull|push|create|cp|rm|stop|serve|launch)\b/i,
    why: "loading, unloading or changing Ollama models takes the GPU from the model you run on",
  },
  {
    test: /:11434\/api\/(?:generate|chat|pull|push|create|copy|delete|embed|embeddings)\b/i,
    why: "Ollama's API serves the model you run on; calling it can unload or replace that model",
  },
];

/** Mouse and keyboard input goes through the computer tool, which works from a fresh screenshot. Input sent from a
 *  script would land on whatever happens to be on John's screen (or wake it while he's away). */
const INPUT_RULE: Rule = {
  test: /\b(?:keybd_event|mouse_event|SendInput|SetCursorPos|BlockInput|LockWorkStation|SendKeys|SendWait)\b|Cursor\]::Position\s*=/i,
  why: "mouse and keyboard input from scripts is blocked; use the computer tool, which works from a screenshot, or tell John if the screen is unavailable",
};

/** Stopping programs by name: it ends every copy, including John's own windows and other sessions' work (a test run
 *  did `taskkill //F //IM WINWORD.EXE` on Dec 6, 2026). The rule on this PC is by verified PID only. */
const KILL_BY_NAME_RULE: Rule = {
  test: /\btaskkill\b[^\n]*\s\/{1,2}IM\b|\bStop-Process\b[^\n]*\s-(?:Name|ProcessName)\b|\bspps\b[^\n]*\s-Name\b|\b(?:pkill|killall)\s|\bwmic\b[^\n]*\bprocess\b[^\n]*\bwhere\b[^\n]*\bname\b/i,
  why: "stopping programs by name is blocked: it also closes John's own windows and other sessions' work. Find the PID of the process you started (Get-CimInstance Win32_Process, netstat -ano) and stop that PID",
};

/** What a file may not contain: a script that drives ComfyUI (its address). Prose that names it is fine. */
const CONTENT_RULES: Rule[] = [{ test: /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)["']?\s*[:,]\s*["']?8188\b/i, why: NO_COMFY }];

/** Evals only: one more pattern (a regex in REDSTONE_EVAL_BLOCK) refused in commands, paths, URLs and web searches,
 *  so a benchmark's public answers and tests can't be looked up. Unset on John's agent host. */
const EVAL_BLOCK = process.env.REDSTONE_EVAL_BLOCK ? new RegExp(process.env.REDSTONE_EVAL_BLOCK, "i") : null;
export const EVAL_WHY = "not available in this test: work from the instructions you were given, without looking up the exercise, its tests or other solutions";

/** Why a web search is off limits (evals only), or null. */
export function blockedSearch(query: string): string | null {
  return EVAL_BLOCK?.test(query) ? EVAL_WHY : null;
}

/** Why a path is off limits, or null. */
export function blockedPath(p: string): string | null {
  if (EVAL_BLOCK?.test(p)) return EVAL_WHY;
  const full = path.resolve(p);
  for (const r of RULES) if (r.test.test(full) || r.test.test(p)) return r.why;
  if (GPU_RULES[0].test.test(full) || GPU_RULES[0].test.test(p)) return GPU_RULES[0].why;
  return null;
}

/** Why a shell command is off limits, or null. Best effort: it looks for blocked paths in the text. */
export function blockedCommand(cmd: string): string | null {
  if (EVAL_BLOCK?.test(cmd)) return EVAL_WHY;
  for (const r of RULES) if (r.test.test(cmd)) return r.why;
  for (const r of GPU_RULES) if (r.test.test(cmd)) return r.why;
  if (INPUT_RULE.test.test(cmd)) return INPUT_RULE.why;
  if (KILL_BY_NAME_RULE.test.test(cmd)) return KILL_BY_NAME_RULE.why;
  if (/\bgit\s+add\s+(-A|--all)\b/.test(cmd) && /truelocal/i.test(cmd)) return "never `git add -A` in truelocal";
  return null;
}

/** Why a URL is off limits (ComfyUI, Ollama's model endpoints), or null. */
export function blockedUrl(url: string): string | null {
  if (EVAL_BLOCK?.test(url)) return EVAL_WHY;
  for (const r of GPU_RULES) if (r.test.test(url)) return r.why;
  return null;
}

/** Why text written to a file is off limits (a script that would drive ComfyUI), or null. */
export function blockedContent(text: string): string | null {
  for (const r of CONTENT_RULES) if (r.test.test(text)) return r.why;
  return null;
}

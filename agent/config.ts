// Redstone Code agent host: settings. Everything runs on this PC as the signed-in Windows user.
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const HOME = os.homedir();
/** Sessions, history and logs. */
export const DATA = process.env.REDSTONE_AGENT_DATA || path.join(HOME, ".redstone", "code");
/** Where the handshake file goes, so the Redstone server (another account) can find and authenticate to us. */
export const SHARED = process.env.REDSTONE_DATA_DIR || "D:\\OLLAMA_HOST\\redstone-data";
export const OLLAMA = (process.env.REDSTONE_OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
/** Qwen3.8 27B since Dec 7, 2026: on Aider's polyglot exercises (agent/eval/README.md) it solved 12 of 16 against
 *  Qwen4's 8, and it fits on the 4090 whole (17 GB). Redstone chat and Live still use Qwen4. */
export const MODEL = process.env.REDSTONE_CODE_MODEL || "qwen3.8:27b-64k";
/** The model tag's window (its Modelfile sets num_ctx 65536). Keep it equal to the Modelfile's, or Ollama reloads
 *  the model. */
export const CONTEXT = Number(process.env.REDSTONE_CODE_CONTEXT || 65536);
export const PORT = Number(process.env.REDSTONE_AGENT_PORT || 3020);
export const KEEP_ALIVE = "30m";
/** The toolbox Python (a uv venv): first on PATH in the agent's shells, with the libraries the skills use and the
 *  kits in agent/kit on its import path. Set up by agent/kit/setup_toolbox.py. */
export const TOOLBOX = process.env.REDSTONE_TOOLBOX || path.join(HOME, ".redstone", "code", "py");
/** Playbooks the skill tool loads (agent/skills/<name>.md). */
export const SKILLS_DIR = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "skills");

function firstExisting(paths: string[]): string | null {
  for (const p of paths) if (p && existsSync(p)) return p;
  return null;
}

export const BASH =
  firstExisting([process.env.REDSTONE_BASH || "", "C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files (x86)\\Git\\bin\\bash.exe"]) || "bash";

export const RG =
  firstExisting([
    process.env.REDSTONE_RG || "",
    path.join(HOME, "AppData\\Local\\Programs\\Microsoft VS Code\\resources\\app\\node_modules\\@vscode\\ripgrep\\bin\\rg.exe"),
    path.join(HOME, "AppData\\Local\\Programs\\cursor\\resources\\app\\node_modules\\@vscode\\ripgrep\\bin\\rg.exe"),
    path.join(HOME, "AppData\\Roaming\\npm\\node_modules\\@qwen-code\\qwen-code\\vendor\\ripgrep\\x64-win32\\rg.exe"),
  ]) || "rg";

/** Most output any one tool result puts in front of the model (characters), as a last resort. */
export const MAX_TOOL_OUTPUT = 24_000;
/** Steps (model calls) one user message may take before the agent stops and reports. */
export const MAX_STEPS = 120;
/** Steps a helper (the task tool) may take. */
export const MAX_TASK_STEPS = 50;

// Context budget (characters in the window per tool result; the rest goes to a file the model can read).
export const BUDGET = {
  shell: 6_000,
  read: 20_000,
  /** A large file read without a range: this much of its start, plus an outline of the rest. */
  readPreview: 8_000,
  fetch: 6_000,
  grepLines: 80,
  globFiles: 100,
  editSnippet: 1_500,
  taskReport: 8_000,
};
/** Share of the window at which old tool results are cleared (one re-read of the context, a few seconds). */
export const CLEAR_AT = Number(process.env.REDSTONE_CODE_CLEAR_AT || 0.35);
/** Growth (share of the window) needed after one clearing pass before the next: each pass makes the model re-read
 *  the context after the first cleared result once, so passes are kept apart. */
export const CLEAR_GAP = Number(process.env.REDSTONE_CODE_CLEAR_GAP || 0.12);
/** Share of the window at which the conversation is summarized. */
export const COMPACT_AT = Number(process.env.REDSTONE_CODE_COMPACT_AT || 0.8);
/** Tool results kept whole when old ones are cleared. */
export const KEEP_RESULTS = 5;

/** Reasoning (characters, about 6K tokens or a minute) allowed in one step before it must act. */
export const THINK_LIMIT = Number(process.env.REDSTONE_CODE_THINK_LIMIT || 24_000);

/** Silence from Ollama (no bytes) before a step is called stalled. A cold load plus a full 64K prompt read takes
 * well under a minute; minutes of silence means the GPU is busy with something else. Under Node's own 5-minute
 * cutoff, which only says "terminated". */
export const STALL_MS = Number(process.env.REDSTONE_CODE_STALL_MS || 180_000);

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
export const MODEL = process.env.REDSTONE_CODE_MODEL || "qwen4:35b-a3b-64k";
export const CONTEXT = Number(process.env.REDSTONE_CODE_CONTEXT || 65536);
export const PORT = Number(process.env.REDSTONE_AGENT_PORT || 3020);
export const KEEP_ALIVE = "30m";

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

/** Most output any one tool result puts in front of the model (characters). */
export const MAX_TOOL_OUTPUT = 24_000;
/** Steps (model calls) one user message may take before the agent stops and reports. */
export const MAX_STEPS = 120;

/** Reasoning (characters, about 6K tokens or a minute) allowed in one step before it must act. */
export const THINK_LIMIT = Number(process.env.REDSTONE_CODE_THINK_LIMIT || 24_000);

/** Silence from Ollama (no bytes) before a step is called stalled. A cold load plus a full 64K prompt read takes
 * well under a minute; minutes of silence means the GPU is busy with something else. Under Node's own 5-minute
 * cutoff, which only says "terminated". */
export const STALL_MS = Number(process.env.REDSTONE_CODE_STALL_MS || 180_000);

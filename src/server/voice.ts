import "server-only";
import { readFileSync, statSync } from "fs";
import path from "path";

/**
 * Prompt text that lives in config/*.md so it can be tuned without a rebuild or restart: each file is
 * re-read when its modified time changes.
 */
const cache = new Map<string, { mtime: number; text: string }>();
// A test server can read a draft of these files from elsewhere (REDSTONE_CONFIG_DIR); the live site reads config/.
const configDir = () => process.env.REDSTONE_CONFIG_DIR?.trim() || path.join(/*turbopackIgnore: true*/ process.cwd(), "config");

function configText(name: string, fallback: string): string {
  const file = path.join(/*turbopackIgnore: true*/ configDir(), name);
  try {
    const mtime = statSync(/*turbopackIgnore: true*/ file).mtimeMs;
    const hit = cache.get(name);
    if (hit && hit.mtime === mtime) return hit.text;
    const text = readFileSync(/*turbopackIgnore: true*/ file, "utf8").replace(/^\uFEFF/, "").trim();
    cache.set(name, { mtime, text });
    return text;
  } catch {
    return cache.get(name)?.text ?? fallback;
  }
}

/** How Redstone talks in text chats. */
export function voice(): string {
  return configText("voice.md", "Write in Markdown.");
}

/**
 * The text-chat voice for Live: the same rules without the ones about writing (the Formatting and Code sections,
 * bullets, headings, bold, tables, "a thorough answer", written lengths like "100 to 300 words"). A voice can't say
 * those, and left in they pull the model back to formatted text however firmly the spoken rules say otherwise.
 */
export function spokenBaseVoice(): string {
  const out: string[] = [];
  let skip = false;
  for (const line of voice().split(/\r?\n/)) {
    if (/^\S[^:]*:\s*$/.test(line)) skip = /^(formatting|code)\s*:/i.test(line.trim());
    if (skip || /markdown|bullet|heading|\bbold\b|table|fenced|code block|thorough|solid paragraphs|\d+ to \d+ words/i.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Added in Live mode, where every reply is read aloud. */
export function spokenVoice(): string {
  return configText("voice-spoken.md", "This is a live voice conversation. Your reply is read aloud, so answer briefly in plain spoken sentences with no Markdown.");
}

/** Live mode's turn check and transcript clean-up instructions, and the mic button's dictation clean-up. */
export function liveText(name: "live-turn.md" | "live-clean.md" | "live-judge.md" | "live-judge-interrupted.md" | "dictate-clean.md", fallback: string): string {
  return configText(name, fallback);
}

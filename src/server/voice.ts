import "server-only";
import { readFileSync, statSync } from "fs";
import path from "path";

/**
 * The fixed part of the system prompt (how Redstone talks, formats and writes code) lives in
 * config/voice.md, read at request time, so it can be tuned without a rebuild or a service restart.
 * The file is re-read only when its modified time changes.
 */
const FILE = path.join(/*turbopackIgnore: true*/ process.cwd(), "config", "voice.md");
let cache: { mtime: number; text: string } | null = null;

export function voice(): string {
  try {
    const mtime = statSync(/*turbopackIgnore: true*/ FILE).mtimeMs;
    if (!cache || cache.mtime !== mtime) {
      cache = { mtime, text: readFileSync(/*turbopackIgnore: true*/ FILE, "utf8").replace(/^﻿/, "").trim() };
    }
    return cache.text;
  } catch {
    // Missing or unreadable: keep the last good copy rather than dropping the voice mid-session.
    return cache?.text ?? "Write in Markdown.";
  }
}

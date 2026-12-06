"use client";

// Syntax highlighting for code blocks in replies. It pulls in CodeMirror's language support, so CodeBlock loads this
// module when a finished code block first needs it rather than with the page.
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import type { Parser } from "@lezer/common";

const parserCache = new Map<string, Promise<Parser | null>>();

/** Load the Lezer parser for a language (or a file name) once, lazily. */
export function loadParser(lang: string, path?: string): Promise<Parser | null> {
  const key = `${lang}|${path ?? ""}`;
  let hit = parserCache.get(key);
  if (!hit) {
    const desc =
      (lang && LanguageDescription.matchLanguageName(languages, lang, true)) ||
      (path ? LanguageDescription.matchFilename(languages, path) : null);
    hit = desc ? desc.load().then((s) => s.language.parser).catch(() => null) : Promise.resolve(null);
    parserCache.set(key, hit);
  }
  return hit;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Highlight to HTML lines using the same tok-* classes as the code panel editor. */
export function highlightLines(code: string, parser: Parser | null): string[] {
  if (!parser) return code.split("\n").map(escapeHtml);
  const lines: string[] = [];
  let line = "";
  highlightCode(
    code,
    parser.parse(code),
    classHighlighter,
    (text, classes) => {
      line += classes ? `<span class="${classes}">${escapeHtml(text)}</span>` : escapeHtml(text);
    },
    () => {
      lines.push(line);
      line = "";
    }
  );
  lines.push(line);
  return lines;
}

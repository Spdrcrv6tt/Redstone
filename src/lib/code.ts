"use client";

import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import type { Parser } from "@lezer/common";
import { marked } from "marked";
import type { Message } from "./types";

const ALIASES: Record<string, string> = {
  ts: "typescript", mts: "typescript", cts: "typescript", js: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", rb: "ruby", rs: "rust", kt: "kotlin", cs: "c#", csharp: "c#", "c++": "cpp", hpp: "cpp", h: "c",
  sh: "shell", bash: "shell", zsh: "shell", console: "shell", ps: "powershell", ps1: "powershell", pwsh: "powershell",
  yml: "yaml", md: "markdown", htm: "html", vue: "vue", svelte: "svelte", dockerfile: "dockerfile", tf: "hcl",
  golang: "go", jsonc: "json", json5: "json", text: "", txt: "", plaintext: "", diff: "diff", patch: "diff",
};

const NAMES: Record<string, string> = {
  typescript: "TypeScript", javascript: "JavaScript", tsx: "TSX", jsx: "JSX", python: "Python", rust: "Rust", go: "Go",
  shell: "Shell", powershell: "PowerShell", html: "HTML", css: "CSS", json: "JSON", yaml: "YAML", sql: "SQL",
  markdown: "Markdown", cpp: "C++", c: "C", "c#": "C#", java: "Java", kotlin: "Kotlin", swift: "Swift", ruby: "Ruby",
  php: "PHP", diff: "Diff", xml: "XML", toml: "TOML", lua: "Lua", dockerfile: "Dockerfile",
};

export interface FenceInfo {
  lang: string;
  path?: string;
}

/** "ts src/lib/a.ts", "python title=app.py", "tsx:src/App.tsx" -> language + optional file path. */
export function parseFence(info: string | undefined, code: string): FenceInfo {
  const raw = (info ?? "").trim();
  const parts = raw.split(/\s+/);
  let lang = parts[0] ?? "";
  const rest = parts.slice(1);
  let path: string | undefined;
  if (lang.includes(":") && !rest.length) [lang, path] = lang.split(/:(.+)/);
  const restText = rest.join(" ");
  path ??= restText.match(/(?:title|file|filename|path)=["']?([^"'\s]+)/)?.[1] ?? (restText && /[./\\]/.test(restText) ? restText.split(/\s+/)[0] : undefined);
  if (!path) {
    const first = code.split("\n", 1)[0] ?? "";
    path = first.match(/^\s*(?:\/\/|#|--|;|<!--|\/\*)\s*(?:file(?:name)?|path)\s*[:=]\s*([^\s*>]+)/i)?.[1];
  }
  const l = lang.toLowerCase();
  return { lang: ALIASES[l] ?? l, path: path?.replace(/^["']|["']$/g, "") };
}

export function languageLabel(lang: string, path?: string): string {
  if (NAMES[lang]) return NAMES[lang];
  if (lang) return lang.length <= 4 ? lang.toUpperCase() : lang[0].toUpperCase() + lang.slice(1);
  if (path) return path.split(".").pop()?.toUpperCase() ?? "Text";
  return "Text";
}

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

export interface CodeFile {
  key: string;
  path?: string;
  lang: string;
  versions: { messageId: string; code: string }[];
}

/** Every fenced block that names a file, grouped by path, oldest version first. */
export function collectFiles(messages: Message[]): CodeFile[] {
  const byPath = new Map<string, CodeFile>();
  for (const m of messages) {
    if (m.role !== "assistant" || !m.content.includes("```")) continue;
    for (const token of marked.lexer(m.content)) {
      if (token.type !== "code" || !("lang" in token)) continue;
      const { lang, path } = parseFence(token.lang as string, token.text);
      if (!path) continue;
      const file = byPath.get(path) ?? { key: `file:${path}`, path, lang, versions: [] };
      const prev = file.versions.at(-1);
      if (prev?.code !== token.text) file.versions.push({ messageId: m.id, code: token.text });
      byPath.set(path, file);
    }
  }
  return [...byPath.values()];
}

export function fileName(path?: string): string {
  return path?.split(/[\\/]/).pop() || "snippet";
}

const EXT: Record<string, string> = {
  typescript: "ts", javascript: "js", python: "py", rust: "rs", shell: "sh", powershell: "ps1", markdown: "md",
  yaml: "yml", "c#": "cs", cpp: "cpp", ruby: "rb", kotlin: "kt", go: "go", html: "html", css: "css", json: "json",
  sql: "sql", java: "java", tsx: "tsx", jsx: "jsx", c: "c", swift: "swift", php: "php", lua: "lua", toml: "toml",
};

export function downloadCode(code: string, lang: string, path?: string) {
  const name = path ? fileName(path) : `snippet.${EXT[lang] ?? "txt"}`;
  const url = URL.createObjectURL(new Blob([code], { type: "text/plain;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const isPreviewable = (lang: string) => lang === "html" || lang === "svg" || lang === "xml";

"use client";

import type { Attachment } from "./types";

export interface PendingAttachment {
  meta: Attachment;
  /** base64 (images) or text (files). */
  data: string;
  previewUrl?: string;
}

export const MAX_TEXT_FILE_BYTES = 1_000_000;
export const MAX_TOTAL_TEXT_CHARS = 2_500_000;
const MAX_IMAGE_SIDE = 2048;
const SKIP_DIRS = /(^|\/)(node_modules|\.git|\.next|dist|build|out|target|bin|obj|__pycache__|\.venv|venv|\.idea|\.vs|coverage)(\/|$)/i;

const TEXT_EXT = new Set(
  (
    "txt md markdown mdx rst json jsonc json5 csv tsv xml html htm css scss sass less js mjs cjs jsx ts tsx mts cts vue svelte astro " +
    "py pyi ipynb rb go rs java kt kts scala swift m mm c h cc cpp cxx hpp hh cs fs fsx vb php pl pm lua r jl dart ex exs erl hrl clj " +
    "hs elm ml mli zig nim v sv vhd vhdl sql graphql gql proto thrift sh bash zsh fish ps1 psm1 psd1 bat cmd ini cfg conf toml yaml yml " +
    "env properties gradle cmake mk make dockerfile tf hcl nix lock log diff patch tex bib srt vtt svg"
  ).split(" ")
);
const TEXT_NAMES = new Set(["dockerfile", "makefile", "readme", "license", "gemfile", "procfile", ".gitignore", ".env", ".editorconfig"]);

function ext(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

async function looksLikeText(file: File): Promise<boolean> {
  if (file.type.startsWith("text/") || /json|xml|javascript|typescript|x-sh|x-python/.test(file.type)) return true;
  if (TEXT_EXT.has(ext(file.name)) || TEXT_NAMES.has(file.name.toLowerCase())) return true;
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  return head.length > 0 && !head.includes(0);
}

function readText(file: File): Promise<string> {
  return file.text();
}

async function readImage(file: File): Promise<{ base64: string; mimeType: string }> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  const needsResize = bitmap && (bitmap.width > MAX_IMAGE_SIDE || bitmap.height > MAX_IMAGE_SIDE || file.size > 3_000_000);
  if (bitmap && needsResize) {
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    return { base64: await blobToBase64(blob), mimeType: "image/jpeg" };
  }
  bitmap?.close();
  return { base64: await blobToBase64(file), mimeType: file.type || "image/png" };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export interface ProcessResult {
  attachments: PendingAttachment[];
  skipped: string[];
}

/** Turn dropped, pasted or picked files (or a whole folder) into attachments. */
export async function processFiles(files: File[], existingChars = 0): Promise<ProcessResult> {
  const attachments: PendingAttachment[] = [];
  const skipped: string[] = [];
  let chars = existingChars;

  for (const file of files) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || "";
    if (rel && SKIP_DIRS.test(rel)) continue;
    const id = crypto.randomUUID();

    if (file.type.startsWith("image/") && !file.type.includes("svg")) {
      try {
        const { base64, mimeType } = await readImage(file);
        attachments.push({
          meta: { id, name: file.name, mimeType, size: file.size, kind: "image" },
          data: base64,
          previewUrl: URL.createObjectURL(file),
        });
      } catch {
        skipped.push(`${file.name} (couldn't read the image)`);
      }
      continue;
    }

    if (file.size > MAX_TEXT_FILE_BYTES) {
      skipped.push(`${rel || file.name} (over 1 MB)`);
      continue;
    }
    if (!(await looksLikeText(file))) {
      if (!rel) skipped.push(`${file.name} (not a text or image file)`);
      continue;
    }
    const text = await readText(file);
    if (chars + text.length > MAX_TOTAL_TEXT_CHARS) {
      skipped.push(`${rel || file.name} (attachments are over the 2.5 MB text limit)`);
      continue;
    }
    chars += text.length;
    attachments.push({
      meta: { id, name: file.name, mimeType: file.type || "text/plain", size: file.size, kind: "text", ...(rel ? { path: rel } : {}) },
      data: text,
    });
  }
  return { attachments, skipped };
}

export { textAttachmentBlock } from "./attachments-format";

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

import type { Attachment } from "./types";

/** How a text attachment is shown to the model: a fenced block labelled with its path. */
export function textAttachmentBlock(meta: Pick<Attachment, "name" | "path">, text: string): string {
  const name = meta.path || meta.name;
  const dot = meta.name.lastIndexOf(".");
  const ext = dot > 0 ? meta.name.slice(dot + 1).toLowerCase() : "";
  const longest = Math.max(2, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `Attached file: ${name}\n${fence}${ext || "text"} ${name}\n${text}\n${fence}`;
}

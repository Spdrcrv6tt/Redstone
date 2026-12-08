import "server-only";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Message, PythonRun, RunFile } from "@/lib/types";
import { readyStoredImage } from "./images";
import * as store from "./store";
import { DATA_DIR } from "./store";

/**
 * run_python goes to the Python runner (sandbox/runner.ts): a separate service that runs as John's Windows user
 * and runs each script in the redstone-sandbox WSL distro inside bubblewrap. This server never starts a process
 * for it; it only makes one HTTP request to 127.0.0.1 with the token the runner leaves in runner.json.
 *
 * Files go both ways. The chat's attached files that a script names are copied into its working folder, and the
 * files it saves there come back: kept as attachments of the chat, shown under the reply (pictures) or offered as
 * downloads (anything else).
 */
function handshake(): { port: number; key: string } | null {
  try {
    const file = process.env.REDSTONE_RUNNER_FILE?.trim() || path.join(/*turbopackIgnore: true*/ DATA_DIR, "runner.json");
    const h = JSON.parse(readFileSync(file, "utf8")) as { port?: number; key?: string };
    return h.port && h.key ? { port: h.port, key: h.key } : null;
  } catch {
    return null;
  }
}

/** A file from the chat a script may open: the attachment, and its name in the script's working folder. */
export interface SandboxFile {
  id: string;
  name: string;
  size: number;
}

/** Each file is capped at 10 MB inside the sandbox; past 24 MB in all, the oldest are left out. */
const MAX_IN_FILE = 10 * 1024 * 1024;
const MAX_IN_TOTAL = 24 * 1024 * 1024;

/** A file name as the sandbox's working folder has it (launch.py's safe_name does the same). */
function folderName(name: string, taken: Set<string>): string {
  let base = (name.replace(/\\/g, "/").split("/").pop() ?? "").replace(/\0/g, "").trim().replace(/^\.+/, "") || "file";
  base = base.slice(0, 120);
  const dot = base.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ""];
  let out = base;
  for (let n = 2; taken.has(out); n++) out = `${stem} (${n})${ext}`;
  taken.add(out);
  return out;
}

/**
 * The chat's files, oldest first, under the names a script opens them by: what the user attached, and what earlier
 * scripts saved. As in a real folder, a file a script saves replaces an earlier one of the same name.
 */
export function chatFiles(history: Message[]): SandboxFile[] {
  const taken = new Set<string>();
  const out: SandboxFile[] = [];
  for (const m of history) {
    if (m.role === "user") {
      for (const a of m.attachments ?? []) if (a.size <= MAX_IN_FILE) out.push({ id: a.id, name: folderName(a.name, taken), size: a.size });
    } else {
      for (const t of m.tools ?? []) if (t.run?.files?.length) addSaved(out, t.run.files, taken);
    }
  }
  return out;
}

/** Files a script just saved, added to the chat's files (in place) so the next script can open them. */
export function addSaved(files: SandboxFile[], saved: RunFile[], taken?: Set<string>): void {
  for (const f of saved) {
    const at = files.findIndex((x) => x.name === f.name);
    if (at >= 0) files.splice(at, 1);
    taken?.add(f.name);
    if (f.size <= MAX_IN_FILE) files.push({ id: f.id, name: f.name, size: f.size });
  }
}

/**
 * The files a script gets: those it names (a script opens a file by its name), or all of them when it lists the
 * folder instead. Newest first within the size budget. Sending every file with every run would copy megabytes of
 * photos into the sandbox for a script that only adds numbers.
 */
async function filesFor(code: string, files: SandboxFile[]): Promise<{ name: string; data: string }[]> {
  const lists = /\b(listdir|scandir|glob|iterdir|walk)\s*\(/.test(code);
  const wanted = files.filter((f) => lists || code.includes(f.name) || code.includes(f.name.replace(/\.[^.]+$/, "")));
  const out: { name: string; data: string }[] = [];
  let total = 0;
  for (const f of [...wanted].reverse()) {
    if (total + f.size > MAX_IN_TOTAL) continue;
    const stored = await store.readAttachment(f.id);
    if (!stored) continue;
    // A picture stored before uploads were converted (an iPhone HEIC) goes in as a JPEG under its own name; Pillow
    // reads the bytes, not the extension. Other files pass through.
    const data = await readyStoredImage(f.id, stored, f.name, "");
    total += data.length;
    out.push({ name: f.name, data: data.toString("base64") });
  }
  return out;
}

interface RawFile {
  name: string;
  size: number;
  data: string;
  mime?: string;
  width?: number;
  height?: number;
  preview_of?: string;
}

/** Saves what a run made as attachments of the chat. Pictures are only the raster kinds the browser shows safely. */
async function keepFiles(raw: RawFile[], conversationId?: string): Promise<RunFile[]> {
  const out: RunFile[] = [];
  for (const f of raw.slice(0, 12)) {
    const bytes = Buffer.from(f.data, "base64");
    const image = !!f.mime && /^image\/(png|jpeg|gif|webp)$/.test(f.mime);
    const name = (f.name.split("/").pop() || "file").slice(0, 200);
    const file: RunFile = {
      id: randomUUID(),
      name,
      mimeType: image ? f.mime! : "application/octet-stream",
      size: bytes.length,
      kind: image ? "image" : "file",
      ...(image && f.width && f.height ? { width: f.width, height: f.height } : {}),
      ...(f.preview_of ? { previewOf: f.preview_of.split("/").pop() } : {}),
    };
    await store.saveAttachment({ id: file.id, name: file.name, mimeType: file.mimeType, size: file.size, kind: file.kind }, bytes, conversationId);
    out.push(file);
  }
  return out;
}

/** Runs a script in the sandbox. Throws when the runner can't run it (the tool turns that into an error result). */
export async function runPython(code: string, signal: AbortSignal, files: SandboxFile[] = [], conversationId?: string): Promise<PythonRun> {
  const h = handshake();
  if (!h) throw new Error("The Python sandbox isn't running on the PC.");
  const sent = await filesFor(code, files);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${h.port}/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-redstone-runner-key": h.key },
      body: JSON.stringify({ code, files: sent }),
      // The runner may first wait for the distro to start; the script itself is stopped at 10 s.
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new Error("The Python sandbox isn't reachable.");
  }
  const body = (await res.json().catch(() => null)) as (Omit<PythonRun, "files"> & { error?: string; files?: RawFile[] }) | null;
  if (!res.ok || !body || typeof body.exit_code !== "number") throw new Error(body?.error || `The Python sandbox answered ${res.status}.`);
  const saved = Array.isArray(body.files) && body.files.length ? await keepFiles(body.files, conversationId) : [];
  return {
    stdout: String(body.stdout ?? ""),
    stderr: String(body.stderr ?? ""),
    exit_code: body.exit_code,
    timed_out: body.timed_out === true,
    truncated: body.truncated === true,
    ms: Number(body.ms) || 0,
    ...(saved.length ? { files: saved } : {}),
  };
}

const kb = (n: number) => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** What the model reads back: exit code, then each non-empty stream, then any limit that was hit, then the files. */
export function formatRun(r: PythonRun): string {
  const parts = [`exit_code: ${r.exit_code}`];
  if (r.stdout) parts.push(`stdout:\n${r.stdout.replace(/\n$/, "")}`);
  if (r.stderr) parts.push(`stderr:\n${r.stderr.replace(/\n$/, "")}`);
  if (r.timed_out) parts.push("[timed out after 10 s]");
  if (r.truncated) parts.push("[output truncated to 8 KB]");
  // Seen with Gemini: half its runs spent on these two, as if the sandbox were a notebook.
  if (/\bNameError: name '/.test(r.stderr ?? ""))
    parts.push("[Each run starts fresh: nothing from an earlier run (variables, imports, loaded images) carries over. Do the whole job in one script.]");
  if (/\bModuleNotFoundError: No module named '/.test(r.stderr ?? ""))
    parts.push("[Not installed here, and nothing can be installed. Available: the standard library, numpy, scipy, sympy, matplotlib, shapely, ezdxf, graphviz, Pillow and rsdraw.]");
  const shown = (r.files ?? []).filter((f) => f.kind === "image");
  const offered = (r.files ?? []).filter((f) => f.kind !== "image");
  if (shown.length)
    parts.push(
      `Pictures the user now sees under your reply: ${shown.map((f) => `${f.name} (${f.width && f.height ? `${f.width}x${f.height} px` : kb(f.size)}${f.previewOf ? `, a preview of ${f.previewOf}` : ""})`).join(", ")}`
    );
  if (offered.length) parts.push(`Files offered to the user as downloads: ${offered.map((f) => `${f.name} (${kb(f.size)})`).join(", ")}`);
  return parts.join("\n");
}

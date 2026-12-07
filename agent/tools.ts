// Redstone Code tools. Same shape as Claude Code's: a shell, line-numbered reads, exact-text edits,
// ripgrep search, a visible to-do list. Paths are resolved against the session's working directory.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, promises as fs, realpathSync } from "node:fs";
import path from "node:path";
import { BASH, BUDGET, MAX_TOOL_OUTPUT, RG, SKILLS_DIR, TOOLBOX } from "./config.ts";
import { fit, htmlToText, outline, type SpillFn } from "./context.ts";
import { computerAction, IMAGE_EXT, imageFile, screenshot, type ScreenMap } from "./desktop.ts";
import { blockedCommand, blockedContent, blockedPath, blockedSearch, blockedUrl } from "./guard.ts";
import { loadSkill } from "./skills.ts";

export interface ToolContext {
  cwd: string;
  setCwd(dir: string): void;
  /** Files read (or written) this session, with the modified time we saw. */
  seen: Map<string, number>;
  signal: AbortSignal;
  todo(items: Todo[]): void;
  /** The last screenshot's geometry, so computer clicks can use its pixel coordinates. */
  screen?: ScreenMap | null;
  /** Saves text the model doesn't get in full; returns the file's path. */
  spill: SpillFn;
  /** Reads whose result is still in the model's context: file|offset|limit -> the file's modified time. */
  reads: Map<string, number>;
  /** This session's recent shell commands, so a file they changed isn't blamed on someone else. */
  shellRuns?: ShellRun[];
}

export interface ShellRun {
  name: "bash" | "powershell";
  command: string;
  start: number;
  end: number;
}

function noteRun(ctx: ToolContext, name: ShellRun["name"], command: string, start: number) {
  if (!ctx.shellRuns) return;
  ctx.shellRuns.push({ name, command, start, end: Date.now() });
  if (ctx.shellRuns.length > 60) ctx.shellRuns.splice(0, ctx.shellRuns.length - 60);
}

/** The shells' environment: the toolbox Python first on PATH (python and pip are the toolbox's, with the kits),
 *  and UTF-8 for Python's console output, so a printed check mark doesn't crash a script on cp1252. */
function shellEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", ...extra };
  const scripts = path.join(TOOLBOX, "Scripts");
  if (existsSync(scripts)) {
    const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "Path";
    env[key] = `${scripts};${env[key] ?? ""}`;
    env.VIRTUAL_ENV = TOOLBOX;
  }
  return env;
}

export interface Todo {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface ToolResult {
  ok: boolean;
  /** What the model sees. */
  output: string;
  /** Extra detail for the apps (diffs, exit codes); never sent to the model. */
  meta?: Record<string, unknown>;
  /** Images for the model to look at (base64 JPEG/PNG), sent right after the result. */
  images?: string[];
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);

/** Keep the start and the end of long output; the middle is usually the least useful part. */
export function clip(text: string, max = MAX_TOOL_OUTPUT): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  return `${text.slice(0, head)}\n\n[... ${text.length - max} characters cut ...]\n\n${text.slice(-tail)}`;
}

/** One spelling per file for the read-before-edit check: Windows has short (JOHNMC~1) and long names, any case. */
function fileKey(p: string): string {
  let full = path.resolve(p);
  try {
    full = realpathSync.native(full);
  } catch {
    /* not there yet: a new file */
  }
  return process.platform === "win32" ? full.toLowerCase() : full;
}

function resolve(ctx: ToolContext, p: string): string {
  const expanded = p.replace(/^~(?=$|[\\/])/, process.env.USERPROFILE || "");
  return path.resolve(ctx.cwd, expanded);
}

function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
  else process.kill(pid, "SIGKILL");
}

// ---------- shell ----------

const CWD_MARK = "__REDSTONE_CWD__";
const PID_MARK = "__REDSTONE_PID__";
/** Git Bash's own kill: programs bash starts don't show up as its children in Windows' process tree (fork
 *  emulation), so taskkill /T misses them. Killing bash's process group catches all of them. */
const MSYS_KILL = path.join(path.dirname(BASH), "..", "usr", "bin", "kill.exe");

async function bash(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const command = str(args.command).trim();
  if (!command) return { ok: false, output: "command is required." };
  const blocked = blockedCommand(command);
  if (blocked) return { ok: false, output: `Blocked: ${blocked}. This is a standing rule; don't work around it.` };
  const timeout = Math.min(600, Math.max(1, num(args.timeout_seconds, 120))) * 1000;
  // First line: bash's own PID (its process group), for stopping. Last line: the directory it ended in, so
  // `cd` carries over to the next command.
  const script = `echo "${PID_MARK}$$"\n${command}\n__rs=$?\necho\necho "${CWD_MARK}$(pwd -W 2>/dev/null || pwd)"\nexit $__rs`;
  const started = Date.now();
  return new Promise<ToolResult>((done) => {
    const child = spawn(BASH, ["--noprofile", "--norc", "-c", script], {
      cwd: ctx.cwd,
      env: shellEnv({ CI: "1", TERM: "dumb", GIT_PAGER: "cat", PAGER: "cat", GIT_TERMINAL_PROMPT: "0" }),
      windowsHide: true,
      // No keyboard: anything that waits for input (a y/n prompt, a bare `cmd`) gets end-of-input instead of hanging.
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let msysPid = "";
    const add = (b: Buffer) => {
      if (out.length < 4_000_000) out += b.toString("utf8");
      if (!msysPid) msysPid = out.match(new RegExp(`${PID_MARK}(\\d+)`))?.[1] ?? "";
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    let timedOut = false;
    let finished = false;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    let killing = false;
    const killNow = () => {
      if (msysPid && existsSync(MSYS_KILL)) spawnSync(MSYS_KILL, ["-9", "--", `-${msysPid}`], { windowsHide: true });
      killTree(child.pid);
      // If something still holds the output pipes open, don't hang the agent waiting for it.
      fallback = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(null);
      }, 3000);
    };
    const kill = () => {
      if (killing) return;
      killing = true;
      if (msysPid) return killNow();
      // Stopped in the first instant: bash hasn't reported its process group yet, and without it the programs
      // it starts can't be reached. Wait (briefly) for that line before killing.
      const t0 = Date.now();
      const wait = setInterval(() => {
        if (msysPid || Date.now() - t0 > 1500) {
          clearInterval(wait);
          killNow();
        }
      }, 20);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeout);
    const onAbort = () => kill();
    ctx.signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (e) => {
      clearTimeout(timer);
      finished = true;
      done({ ok: false, output: `Couldn't start bash: ${e.message}` });
    });
    // Done when bash itself exits, not when every program it started lets go of the output pipe: something
    // put in the background (`server &`) can hold the pipe open for hours. Give trailing output a moment.
    child.on("exit", (code) => {
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code);
      }, 250);
    });
    child.on("close", (code) => finish(code));
    function finish(code: number | null) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(fallback);
      ctx.signal.removeEventListener("abort", onAbort);
      noteRun(ctx, "bash", command, started);
      out = out.replace(new RegExp(`^${PID_MARK}\\d+\\r?\\n?`), "");
      const i = out.lastIndexOf(CWD_MARK);
      if (i >= 0) {
        const dir = out.slice(i + CWD_MARK.length).trim().split(/\r?\n/)[0];
        if (dir) ctx.setCwd(dir.replace(/\//g, "\\"));
        out = out.slice(0, i).replace(/\r?\n$/, "");
      }
      out = out.replace(/\r\n/g, "\n").trimEnd();
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      let tail = "";
      if (timedOut) tail = `\n[timed out after ${timeout / 1000}s and was stopped]`;
      else if (ctx.signal.aborted) tail = "\n[stopped]";
      else if (code) tail = `\n[exit code ${code}]`;
      done({ ok: !timedOut && !ctx.signal.aborted && !code, output: fit(out || "(no output)", BUDGET.shell, ctx.spill, "bash") + tail, meta: { exitCode: code, seconds: Number(secs), cwd: ctx.cwd } });
    }
  });
}

const PS_MARK = "__REDSTONE_PSCWD__";

async function powershell(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const command = str(args.command).trim();
  if (!command) return { ok: false, output: "command is required." };
  const blocked = blockedCommand(command);
  if (blocked) return { ok: false, output: `Blocked: ${blocked}. This is a standing rule; don't work around it.` };
  const timeout = Math.min(600, Math.max(1, num(args.timeout_seconds, 120))) * 1000;
  // -EncodedCommand sidesteps every quoting problem; the last line reports the folder it ended in.
  // Errors are folded into the output stream inside the script, so they come back as plain text (redirected
  // stderr would arrive as CLIXML). Set-Location in the block still moves the process, so cd carries over.
  const script = `$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$global:__failed = $false
$global:LASTEXITCODE = 0
& {
${command}
} 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $global:__failed = $true }; $_ } | Out-String -Width 250 -Stream | ForEach-Object { [Console]::Out.WriteLine($_) }
if ($LASTEXITCODE) { $global:__failed = $true }
[Console]::Out.WriteLine("${PS_MARK}" + (Get-Location).Path)
if ($global:__failed) { exit 1 }`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const started = Date.now();
  return new Promise<ToolResult>((done) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
      cwd: ctx.cwd,
      env: shellEnv(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const add = (b: Buffer) => {
      if (out.length < 4_000_000) out += b.toString("utf8");
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeout);
    const onAbort = () => killTree(child.pid);
    ctx.signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ ok: false, output: `Couldn't start PowerShell: ${e.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", onAbort);
      noteRun(ctx, "powershell", command, started);
      const i = out.lastIndexOf(PS_MARK);
      if (i >= 0) {
        const dir = out.slice(i + PS_MARK.length).trim().split(/\r?\n/)[0];
        if (dir && !dir.includes("::")) ctx.setCwd(dir);
        out = out.slice(0, i);
      }
      // PowerShell writes progress and error records as CLIXML when its output is redirected: keep the text only.
      out = out
        .replace(/#< CLIXML\r?\n?/g, "")
        .replace(/<Objs [\s\S]*?<\/Objs>/g, (xml) =>
          [...xml.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map((m) => m[1].replace(/_x000D__x000A_/g, "\n")).join("")
        )
        .replace(/\r\n/g, "\n")
        .trimEnd();
      let tail = "";
      if (timedOut) tail = `\n[timed out after ${timeout / 1000}s and was stopped]`;
      else if (ctx.signal.aborted) tail = "\n[stopped]";
      else if (code) tail = `\n[exit code ${code}]`;
      done({ ok: !timedOut && !ctx.signal.aborted && !code, output: fit(out || "(no output)", BUDGET.shell, ctx.spill, "powershell") + tail, meta: { exitCode: code, seconds: Math.round((Date.now() - started) / 100) / 10, cwd: ctx.cwd } });
    });
  });
}

// ---------- files ----------

async function read(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const p = resolve(ctx, str(args.path));
  const blocked = blockedPath(p);
  if (blocked) return { ok: false, output: `Blocked: ${blocked}.` };
  let stat;
  try {
    stat = await fs.stat(p);
  } catch {
    return { ok: false, output: `No such file: ${p}` };
  }
  if (stat.isDirectory()) return { ok: false, output: `${p} is a directory. Use glob or bash (ls) to list it.` };
  if (IMAGE_EXT.test(p)) {
    const img = await imageFile(p, ctx.signal);
    if (typeof img === "string") return { ok: false, output: img };
    const scaled = img.scale < 1 ? `, shown at ${img.width}x${img.height}, scaled to ${Math.round(img.scale * 100)}%` : `, ${img.width}x${img.height}`;
    return { ok: true, output: `Image ${p}${scaled}. It's attached below; look at it.`, images: [img.base64], meta: { path: p, image: true } };
  }
  if (stat.size > 200_000_000) return { ok: false, output: `${p} is ${(stat.size / 1e6).toFixed(0)} MB; look at parts of it with bash (head, tail, grep).` };
  const ranged = args.offset !== undefined || args.limit !== undefined;
  const offset = Math.max(1, Math.floor(num(args.offset, 1)));
  const limit = Math.max(1, Math.floor(num(args.limit, 2000)));
  // The same lines, unchanged, already in front of the model: say so instead of spending the context twice.
  const key = `${fileKey(p)}|${ranged ? `${offset}|${limit}` : "all"}`;
  if (ctx.reads.get(key) === stat.mtimeMs) {
    ctx.seen.set(fileKey(p), stat.mtimeMs);
    return { ok: true, output: `${p} hasn't changed since you read it earlier in this conversation (same lines); use that read.`, meta: { path: p, unchanged: true } };
  }
  const buf = await fs.readFile(p);
  if (buf.subarray(0, 8000).includes(0)) return { ok: false, output: `${p} is a binary file.` };
  const lines = buf.toString("utf8").replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  ctx.seen.set(fileKey(p), stat.mtimeMs);
  ctx.reads.set(key, stat.mtimeMs);
  const numbered = (from: number, to: number, budget: number) => {
    const out: string[] = [];
    let used = 0;
    let i = from;
    for (; i < to; i++) {
      const l = lines[i].length > 1000 ? `${lines[i].slice(0, 1000)} [line cut at 1000 characters]` : lines[i];
      used += l.length + 8;
      if (used > budget && out.length) break;
      out.push(`${i + 1}\t${l}`);
    }
    return { text: out.join("\n"), next: i };
  };
  const total = lines.length;
  if (!ranged && buf.length > BUDGET.read) {
    // A big file read whole: its start and a map of the rest, so the next read can go straight to the part
    // that matters.
    const head = numbered(0, total, BUDGET.readPreview);
    const map = outline(lines, head.next);
    const note = `[${p} has ${total.toLocaleString("en-US")} lines (${Math.round(buf.length / 1024)} KB); showing lines 1-${head.next}.${
      map.length ? ` Where things are in the rest:\n${map.join("\n")}\n` : " "
    }Read a section with offset and limit, or grep for a name.]`;
    return { ok: true, output: `${head.text}\n${note}`, meta: { path: p, lines: total, partial: true } };
  }
  const part = numbered(offset - 1, Math.min(total, offset - 1 + limit), BUDGET.read);
  const shownTo = part.next;
  const more =
    shownTo < total
      ? `\n[${(total - shownTo).toLocaleString("en-US")} more lines${shownTo < offset - 1 + limit ? " (stopped here to save context)" : ""}; read on with offset ${shownTo + 1}]`
      : "";
  if (offset > total && total > 0) return { ok: false, output: `${p} has only ${total} lines.` };
  return { ok: true, output: (part.text || "(empty file)") + more, meta: { path: p, lines: total } };
}

/** Overwriting needs a read first; an edit doesn't (its exact-match old_string already proves it knows the
 *  text). If the file changed since it was last read, the answer says who changed it: one of this session's own
 *  commands (then an edit still goes through, since old_string must match the current text) or something else. */
async function mustHaveRead(p: string, ctx: ToolContext, forEdit = false): Promise<{ problem?: string; note?: string }> {
  if (!existsSync(p)) return {};
  const seen = ctx.seen.get(fileKey(p));
  if (seen === undefined) return forEdit ? {} : { problem: `Read ${p} before overwriting it (or use edit for a change).` };
  const now = (await fs.stat(p)).mtimeMs;
  if (Math.abs(now - seen) <= 1) return {};
  const run = [...(ctx.shellRuns ?? [])].reverse().find((r) => now >= r.start - 1500 && now <= r.end + 1500);
  if (run) {
    const when = new Date(run.end).toLocaleTimeString("en-US", { hour12: false });
    const cmd = run.command.replace(/\s+/g, " ").slice(0, 90);
    const who = `your own ${run.name} command at ${when} (${cmd}${run.command.length > 90 ? "..." : ""})`;
    if (forEdit) return { note: `Note: ${p} had changed since you last read it, through ${who}; the edit matched its current text. Change source files with edit, not with scripts that rewrite them.` };
    return { problem: `${p} changed since you read it, through ${who}. Nobody else is editing it. Read it again, then write.` };
  }
  return { problem: `${p} changed since you read it, and not through one of your commands (a program you started in the background, an editor, or John). Read it again before changing it.` };
}

async function write(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const p = resolve(ctx, str(args.path));
  const blocked = blockedPath(p);
  if (blocked) return { ok: false, output: `Blocked: ${blocked}.` };
  if (typeof args.content !== "string") return { ok: false, output: "content is required." };
  const banned = blockedContent(args.content);
  if (banned) return { ok: false, output: `Blocked: ${banned}.` };
  const { problem } = await mustHaveRead(p, ctx);
  if (problem) return { ok: false, output: problem };
  const existed = existsSync(p);
  const before = existed ? await fs.readFile(p, "utf8") : "";
  await fs.mkdir(path.dirname(p), { recursive: true });
  // Keep Windows line endings if the file had them.
  const content = existed && before.includes("\r\n") ? args.content.replace(/\r?\n/g, "\r\n") : args.content;
  await fs.writeFile(p, content, "utf8");
  ctx.seen.set(fileKey(p), (await fs.stat(p)).mtimeMs);
  const lines = content.split("\n").length;
  return {
    ok: true,
    output: `${existed ? "Overwrote" : "Created"} ${p} (${lines} lines).`,
    meta: { path: p, created: !existed, before: before.slice(0, 40_000), after: content.slice(0, 40_000) },
  };
}

function countOf(hay: string, needle: string): number {
  let n = 0;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

async function edit(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const p = resolve(ctx, str(args.path));
  const blocked = blockedPath(p);
  if (blocked) return { ok: false, output: `Blocked: ${blocked}.` };
  if (!existsSync(p)) return { ok: false, output: `No such file: ${p}. Use write to create it.` };
  const { problem, note } = await mustHaveRead(p, ctx, true);
  if (problem) return { ok: false, output: problem };
  let oldText = str(args.old_string);
  let newText = str(args.new_string);
  if (!oldText) return { ok: false, output: "old_string is required (use write for new files)." };
  const banned = blockedContent(newText);
  if (banned) return { ok: false, output: `Blocked: ${banned}.` };
  if (oldText === newText) return { ok: false, output: "old_string and new_string are the same." };
  const original = await fs.readFile(p, "utf8");
  const crlf = original.includes("\r\n");
  if (crlf) {
    oldText = oldText.replace(/\r?\n/g, "\r\n");
    newText = newText.replace(/\r?\n/g, "\r\n");
  }
  const n = countOf(original, oldText);
  if (n === 0) return { ok: false, output: `old_string isn't in ${p}. Copy it exactly from a fresh read (indentation included), without the line-number prefix.` };
  if (n > 1 && args.replace_all !== true) return { ok: false, output: `old_string appears ${n} times in ${p}. Include more surrounding lines so it's unique, or set replace_all.` };
  const at = original.indexOf(oldText);
  const updated = args.replace_all === true ? original.split(oldText).join(newText) : original.slice(0, at) + newText + original.slice(at + oldText.length);
  await fs.writeFile(p, updated, "utf8");
  ctx.seen.set(fileKey(p), (await fs.stat(p)).mtimeMs);
  const startLine = original.slice(0, at).split("\n").length;
  const shown = updated.replace(/\r\n/g, "\n").split("\n");
  const newLines = newText.replace(/\r\n/g, "\n").split("\n").length;
  const from = Math.max(1, startLine - 2);
  const to = Math.min(shown.length, startLine + newLines + 1);
  const snippet = shown.slice(from - 1, to).map((l, i) => `${from + i}\t${l}`).join("\n");
  return {
    ok: true,
    output: `Edited ${p}${n > 1 ? ` (${n} places)` : ""}. Now around line ${startLine}:\n${clip(snippet, BUDGET.editSnippet)}${note ? `\n${note}` : ""}`,
    meta: { path: p, line: startLine, old: oldText.slice(0, 20_000), new: newText.slice(0, 20_000), count: args.replace_all === true ? n : 1 },
  };
}

// ---------- search ----------

function rg(args: string[], cwd: string, signal: AbortSignal): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(RG, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (b: Buffer) => {
      if (out.length < 4_000_000) out += b.toString("utf8");
    });
    // Kept apart: "Access is denied" for every locked folder under a home directory is noise, not results.
    child.stderr.on("data", (b: Buffer) => {
      if (err.length < 20_000) err += b.toString("utf8");
    });
    const onAbort = () => killTree(child.pid);
    signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (e) => done({ code: 2, out: "", err: `Couldn't run ripgrep: ${e.message}` }));
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      done({ code, out, err });
    });
  });
}

/** Where to search, and how its results are named: relative to the folder (shorter), or the file itself. */
async function searchRoot(ctx: ToolContext, raw: string): Promise<{ cwd: string; target: string; label: string } | string> {
  const full = raw ? resolve(ctx, raw) : ctx.cwd;
  const blocked = blockedPath(full);
  if (blocked) return `Blocked: ${blocked}.`;
  try {
    const st = await fs.stat(full);
    if (st.isDirectory()) return { cwd: full, target: ".", label: full };
    return { cwd: path.dirname(full), target: path.basename(full), label: full };
  } catch {
    return `No such file or folder: ${full}`;
  }
}

const relPath = (l: string) => l.replace(/^\.[\\/]/, "");

async function glob(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const pattern = str(args.pattern);
  if (!pattern) return { ok: false, output: "pattern is required." };
  const root = await searchRoot(ctx, str(args.path));
  if (typeof root === "string") return { ok: false, output: root };
  // Later globs win in ripgrep, so the exclusions go after the pattern.
  const r = await rg(["--files", "--hidden", "--glob", pattern, "--glob", "!**/.git/**", "--glob", "!**/node_modules/**", "--sortr", "modified", root.target], root.cwd, ctx.signal);
  const files = r.out
    .split(/\r?\n/)
    .filter(Boolean)
    .map(relPath)
    .filter((f) => !blockedPath(path.join(root.cwd, f)));
  if (!files.length) return { ok: true, output: `No files match ${pattern} in ${root.label}.` };
  const shown = files.slice(0, BUDGET.globFiles);
  let more = "";
  if (files.length > shown.length) {
    const file = ctx.spill("glob", files.join("\n"));
    more = `\n[${files.length - shown.length} more (all ${files.length} in ${file}); narrow the pattern]`;
  }
  return { ok: true, output: `${files.length} in ${root.label}, newest first:\n${shown.join("\n")}${more}` };
}

async function grep(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const pattern = str(args.pattern);
  if (!pattern) return { ok: false, output: "pattern is required." };
  const root = await searchRoot(ctx, str(args.path));
  if (typeof root === "string") return { ok: false, output: root };
  const a = ["--hidden", "--max-columns", "200", "--max-columns-preview"];
  if (args.case_insensitive === true) a.push("-i");
  if (str(args.glob)) a.push("--glob", str(args.glob));
  a.push("--glob", "!**/.git/**", "--glob", "!**/node_modules/**");
  if (args.files_only === true) a.push("-l");
  else {
    a.push("-n", "--with-filename");
    const c = Math.min(10, Math.max(0, Math.floor(num(args.context, 0))));
    if (c) a.push("-C", String(c));
  }
  a.push("-e", pattern, root.target);
  const r = await rg(a, root.cwd, ctx.signal);
  if (r.code === 1) return { ok: true, output: `No matches in ${root.label}.` };
  if (r.code !== 0 && !r.out) return { ok: false, output: r.err.trim().split(/\r?\n/).slice(0, 5).join("\n") || "ripgrep failed." };
  const lines = r.out
    .split(/\r?\n/)
    .filter(Boolean)
    .map(relPath)
    .filter((l) => !blockedPath(path.join(root.cwd, l.split(/[:-]\d+[:-]/)[0] || l)));
  const files = new Set(lines.map((l) => l.split(/[:-]\d+[:-]/)[0])).size;
  const head = args.files_only === true ? `${lines.length} files in ${root.label}:` : `${lines.length} lines in ${files} files, in ${root.label}:`;
  if (lines.length <= BUDGET.grepLines) return { ok: true, output: `${head}\n${lines.join("\n")}` };
  const file = ctx.spill("grep", lines.join("\n"));
  return {
    ok: true,
    output: `${head}\n${lines.slice(0, BUDGET.grepLines).join("\n")}\n[${lines.length - BUDGET.grepLines} more lines in ${file}; grep that file or narrow the search (path, glob, or a tighter pattern)]`,
  };
}

// ---------- the rest ----------

async function todo(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const raw = Array.isArray(args.todos) ? args.todos : [];
  const items: Todo[] = raw
    .map((t) => (t && typeof t === "object" ? (t as Record<string, unknown>) : {}))
    .map((t) => ({
      content: str(t.content).slice(0, 300),
      status: (["pending", "in_progress", "completed"].includes(str(t.status)) ? str(t.status) : "pending") as Todo["status"],
    }))
    .filter((t) => t.content);
  ctx.todo(items);
  const left = items.filter((t) => t.status !== "completed").length;
  return { ok: true, output: `To-do list updated (${left} open).`, meta: { items } };
}

async function webFetch(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const url = str(args.url);
  if (!/^https?:\/\//i.test(url)) return { ok: false, output: "url must start with http:// or https://." };
  const banned = blockedUrl(url);
  if (banned) return { ok: false, output: `Blocked: ${banned}.` };
  try {
    const res = await fetch(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]), headers: { "User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9" } });
    const type = res.headers.get("content-type") || "";
    let text = await res.text();
    if (/html/i.test(type) || /^\s*<(!doctype|html)/i.test(text)) text = htmlToText(text);
    // A page's start carries most of what matters; the whole text goes to a file the model can read on in.
    return { ok: res.ok, output: `${res.status} ${url}\n\n${fit(text.trim() || "(empty page)", BUDGET.fetch, ctx.spill, "web", 0.85)}` };
  } catch (e) {
    return { ok: false, output: `Couldn't fetch ${url}: ${(e as Error).message}` };
  }
}

type Impl = (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;

async function screenshotTool(_args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const r = await screenshot(ctx.signal);
  if (typeof r === "string") return { ok: false, output: r };
  ctx.screen = r.map;
  return {
    ok: true,
    output: `Screenshot of the whole desktop, ${r.image.width}x${r.image.height} pixels, attached below. Use pixel positions in this image for the computer tool.`,
    images: [r.image.base64],
    meta: { image: true, width: r.image.width, height: r.image.height },
  };
}

async function computer(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  return computerAction(args, ctx.screen ?? null, ctx.signal);
}

const decodeHtml = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .trim();

interface Hit {
  title: string;
  url: string;
  snippet: string;
}

const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

function ddgUrl(raw: string): string {
  let url = raw.replace(/&amp;/g, "&");
  const u = url.match(/[?&]uddg=([^&]+)/);
  if (u) url = decodeURIComponent(u[1]);
  return url.startsWith("//") ? `https:${url}` : url;
}

/** Bing links go through bing.com/ck/a?...&u=a1<base64url of the real address>. */
function bingUrl(raw: string): string {
  const u = raw.match(/[?&]u=a1([A-Za-z0-9_-]+)/);
  if (!/bing\.com\/ck\/a/.test(raw) || !u) return raw;
  try {
    return Buffer.from(u[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  } catch {
    return raw;
  }
}

/** Search engines tried in order; each returns [] when it's rate-limited or its page changed. */
export const ENGINES: { name: string; url: (q: string) => string; parse: (html: string) => Hit[] }[] = [
  {
    name: "DuckDuckGo",
    url: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
    parse: (html) =>
      [...html.matchAll(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|td|div)>/g)].map((m) => ({
        url: ddgUrl(m[1]),
        title: decodeHtml(m[2]),
        snippet: decodeHtml(m[3]),
      })),
  },
  {
    name: "DuckDuckGo Lite",
    url: (q) => `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(q)}`,
    parse: (html) =>
      [...html.matchAll(/<a[^>]+href="([^"]+)"[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>[\s\S]*?class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g)].map((m) => ({
        url: ddgUrl(m[1]),
        title: decodeHtml(m[2]),
        snippet: decodeHtml(m[3]),
      })),
  },
  {
    name: "Bing",
    url: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en`,
    parse: (html) =>
      [...html.matchAll(/<li class="b_algo"[\s\S]*?<h2[^>]*><a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/h2>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) => ({
        url: bingUrl(m[1].replace(/&amp;/g, "&")),
        title: decodeHtml(m[2]),
        snippet: decodeHtml(m[3]),
      })),
  },
];

async function webSearch(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const query = str(args.query).trim();
  if (!query) return { ok: false, output: "query is required." };
  const off = blockedSearch(query);
  if (off) return { ok: false, output: `Blocked: ${off}.` };
  const tried: string[] = [];
  for (const engine of ENGINES) {
    try {
      const res = await fetch(engine.url(query), {
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(15_000)]),
        headers: { "User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9" },
      });
      const hits = engine
        .parse(await res.text())
        .filter((h) => /^https?:\/\//.test(h.url) && !/duckduckgo\.com\/y\.js|ad_domain=|bing\.com\/aclick/.test(h.url))
        .slice(0, 8);
      if (hits.length) {
        const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
        const list = hits.map((h, i) => `${i + 1}. ${cut(h.title, 100)}\n   ${h.url}\n   ${cut(h.snippet, 220)}`).join("\n");
        return { ok: true, output: `Results for "${query}" (${engine.name}):\n\n${list}\n\nUse web_fetch to read a page.`, meta: { engine: engine.name } };
      }
      tried.push(`${engine.name} ${res.status}`);
    } catch (e) {
      if (ctx.signal.aborted) return { ok: false, output: "Search stopped." };
      tried.push(`${engine.name}: ${(e as Error).message}`);
    }
  }
  return { ok: false, output: `No results (${tried.join("; ")}). Try other words, or web_fetch a site directly.` };
}

async function skill(args: Record<string, unknown>): Promise<ToolResult> {
  const r = loadSkill(str(args.name).trim(), SKILLS_DIR);
  return { ok: r.ok, output: r.text, meta: { skill: str(args.name).trim() } };
}

export const IMPLS: Record<string, Impl> = {
  skill,
  bash,
  powershell,
  read,
  write,
  edit,
  glob,
  grep,
  todo_write: todo,
  web_search: webSearch,
  web_fetch: webFetch,
  screenshot: screenshotTool,
  computer,
};

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

/** Tool schemas sent with every request. Never change them per request: they're part of the cached prefix. */
export const TOOL_DEFS = [
  fn(
    "skill",
    "Load a playbook for a kind of job (the list is in your instructions): the tested way to do it on this PC, its helper code and the checks that prove it's done. Load it before you start that kind of job, and follow it.",
    { name: { type: "string", description: "The skill's name, for example pcb-art." } },
    ["name"]
  ),
  fn(
    "bash",
    "Run a command in Git Bash on this Windows PC (POSIX syntax; git, node, python, npm, the hub work too). Git Bash turns /X arguments into paths, so Windows commands with /switches (taskkill, tasklist, cmd /c, schtasks, robocopy) go in the powershell tool. The working directory carries over between calls; environment changes don't. Default timeout 120 s, max 600.",
    {
      command: { type: "string", description: "The command to run." },
      timeout_seconds: { type: "number", description: "Optional timeout in seconds (max 600)." },
    },
    ["command"]
  ),
  fn(
    "powershell",
    "Run Windows PowerShell 5.1 (for processes, services, registry, WMI/CIM, Windows paths). Write normal PowerShell; no extra quoting needed. The working directory carries over. Default timeout 120 s, max 600.",
    {
      command: { type: "string", description: "PowerShell script to run." },
      timeout_seconds: { type: "number", description: "Optional timeout in seconds (max 600)." },
    },
    ["command"]
  ),
  fn(
    "read",
    "Read a text file; output has line numbers (number, tab, line). A big file read whole shows its start and an outline of the rest: then read the part you need with offset and limit. Prefer grep to find things first.",
    {
      path: { type: "string", description: "File path, absolute or relative to the working directory." },
      offset: { type: "number", description: "First line to read (1-based)." },
      limit: { type: "number", description: "How many lines to read." },
    },
    ["path"]
  ),
  fn(
    "write",
    "Create a file or replace one completely. Read an existing file first. Prefer edit for changes to existing files.",
    {
      path: { type: "string", description: "File path." },
      content: { type: "string", description: "The whole new content of the file." },
    },
    ["path", "content"]
  ),
  fn(
    "edit",
    "Replace exact text in a file you have read. old_string must match the file exactly (indentation included, no line-number prefix) and be unique unless replace_all is true.",
    {
      path: { type: "string", description: "File path." },
      old_string: { type: "string", description: "The exact text to replace." },
      new_string: { type: "string", description: "The text to put in its place." },
      replace_all: { type: "boolean", description: "Replace every occurrence." },
    },
    ["path", "old_string", "new_string"]
  ),
  fn(
    "glob",
    "Find files by name pattern (for example **/*.ts or src/**/route.ts), newest first, as paths relative to the folder searched. Skips .git, node_modules and ignored files.",
    {
      pattern: { type: "string", description: "Glob pattern." },
      path: { type: "string", description: "Folder to search (default: the working directory)." },
    },
    ["pattern"]
  ),
  fn(
    "grep",
    "Search file contents with a regular expression (ripgrep). Returns path:line:text relative to the folder searched (up to 80 lines; the rest go to a file), or just paths with files_only.",
    {
      pattern: { type: "string", description: "Regular expression." },
      path: { type: "string", description: "File or folder to search (default: the working directory)." },
      glob: { type: "string", description: "Only files matching this glob, for example *.py." },
      case_insensitive: { type: "boolean", description: "Ignore case." },
      files_only: { type: "boolean", description: "List matching files instead of lines." },
      context: { type: "number", description: "Lines of context around each match (max 10)." },
    },
    ["pattern"]
  ),
  fn(
    "todo_write",
    "Keep a to-do list for multi-step work; the user sees it. Send the whole list each time, with exactly one item in_progress while working.",
    {
      todos: {
        type: "array",
        description: "The full list.",
        items: {
          type: "object",
          properties: {
            content: { type: "string" },
            status: { type: "string", enum: ["pending", "in_progress", "completed"] },
          },
          required: ["content", "status"],
        },
      },
    },
    ["todos"]
  ),
  fn(
    "task",
    "Hand a self-contained job to a helper that starts with an empty context and has the same tools: exploring a codebase, reading many files, web research, checking something across a project. It returns a short report, so your own context stays small. It can't see this conversation: put everything it needs in prompt (paths, what to find, what to report). One task at a time.",
    {
      description: { type: "string", description: "A few words on what the helper does, shown to John." },
      prompt: { type: "string", description: "The full instructions for the helper, including what its report must contain." },
    },
    ["description", "prompt"]
  ),
  fn("web_search", "Search the web. Returns titles, links and snippets; read a result with web_fetch.", { query: { type: "string", description: "What to search for." } }, ["query"]),
  fn("web_fetch", "Fetch a web page or URL and return its main text (the start; the whole text is saved to a file you can read on in).", { url: { type: "string", description: "http(s) URL." } }, ["url"]),
  fn("screenshot", "Take a screenshot of John's whole desktop and look at it. Needed before using the computer tool.", {}, []),
  fn(
    "computer",
    "Use the mouse and keyboard on John's desktop. Coordinates are pixels in the last screenshot. Take a new screenshot after acting to check the result.",
    {
      action: { type: "string", enum: ["click", "double_click", "right_click", "move", "scroll", "type", "key"], description: "What to do." },
      x: { type: "number", description: "Horizontal pixel in the last screenshot (click, double_click, right_click, move, scroll)." },
      y: { type: "number", description: "Vertical pixel in the last screenshot." },
      text: { type: "string", description: "Text to type (type)." },
      keys: { type: "string", description: "Key or combination (key), for example enter, ctrl+s, alt+tab, shift+tab, win." },
      amount: { type: "number", description: "Scroll steps (scroll); negative scrolls down." },
    },
    ["action"]
  ),
];

/** A helper's tools (the task tool): everything but handing off again and John's to-do list. */
export const TASK_TOOL_DEFS = TOOL_DEFS.filter((t) => t.function.name !== "task" && t.function.name !== "todo_write");

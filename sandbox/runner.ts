// Redstone Python runner: runs model-written Python for Redstone chat's run_python tool.
//
// The code runs in the redstone-sandbox WSL distro (no Windows drives, no interop) inside bubblewrap (no network,
// a fresh 64 MB /tmp, nothing kept between runs), with time, memory, process and file-size limits set by
// /usr/local/bin/redstone-run. This service only starts wsl.exe and passes the job over stdin: the code, plus any
// files from the chat the script may open. What comes back is what it printed and the files it saved (launch.py).
//
// It runs as John's Windows user, because WSL distros are registered per user (the Redstone web server runs as
// LocalSystem and never starts anything itself). It listens on 127.0.0.1 only, and every request needs the token
// it writes to runner.json in the Redstone data folder on each start. Run it with: node sandbox/runner.ts
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";

const PORT = Number(process.env.REDSTONE_RUNNER_PORT || 3031);
const SHARED = process.env.REDSTONE_DATA_DIR || "D:\\OLLAMA_HOST\\redstone-data";
const DISTRO = process.env.REDSTONE_SANDBOX_DISTRO || "redstone-sandbox";
const RUN_SCRIPT = process.env.REDSTONE_RUN_SCRIPT || "/usr/local/bin/redstone-run";
/** Bytes kept from each of stdout and stderr. */
const CAP = 8 * 1024;
/** wsl.exe is killed if it isn't done by then (the script inside stops Python at 10 s, the sandbox at 12 s). */
const HARD_KILL_MS = 17_000;
const SLOTS = 2;
const MAX_QUEUE = 16;
const MAX_CODE_BYTES = 256 * 1024;
/** Files sent in with a job: at most this many bytes in all (each file is also capped at 10 MB inside). */
const MAX_IN_BYTES = 24 * 1024 * 1024;
/** What a job may send back: what it printed (8 KB) plus its files (16 MB, base64), with room to spare. */
const MAX_OUT_BYTES = 26 * 1024 * 1024;

const key = randomBytes(32).toString("hex");
const keyBuf = Buffer.from(key);

/** A file a script saved in its working folder (base64), as launch.py reports it. */
export interface RunFile {
  name: string;
  size: number;
  data: string;
  /** Set for PNG, JPEG, GIF and WebP (from the file's first bytes, not its name). */
  mime?: string;
  width?: number;
  height?: number;
  /** A PNG made from an SVG the script saved: the SVG's name. */
  preview_of?: string;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  exit_code: number;
  timed_out: boolean;
  truncated: boolean;
  ms: number;
  files: RunFile[];
}

export interface InFile {
  name: string;
  /** base64 */
  data: string;
}

// ---------- at most SLOTS runs at once, the rest wait in order ----------

let active = 0;
const waiting: (() => void)[] = [];

async function acquire(): Promise<() => void> {
  if (active >= SLOTS) await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    active--;
    waiting.shift()?.();
  };
}

// ---------- one run ----------

/** wsl.exe's own messages (a missing distro, say) come as UTF-16; what the script prints is UTF-8. */
function decode(buf: Buffer): string {
  if (buf.length >= 4) {
    let zeros = 0;
    for (let i = 1; i < Math.min(buf.length, 200); i += 2) if (buf[i] === 0) zeros++;
    if (zeros > Math.min(buf.length, 200) / 4) return buf.toString("utf16le").replace(/\0/g, "");
  }
  return buf.toString("utf8");
}

function killTree(pid: number | undefined) {
  if (pid) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
}

export function runPython(code: string, files: InFile[] = []): Promise<RunResult> {
  return new Promise((done) => {
    const started = Date.now();
    const boundary = `--redstone-${randomBytes(12).toString("hex")}--`;
    const child = spawn("wsl.exe", ["-d", DISTRO, "-u", "sandbox", "--exec", RUN_SCRIPT], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const sinks = { out: [] as Buffer[], err: [] as Buffer[] };
    const kept = { out: 0, err: 0 };
    // stdout carries the files after the boundary, so it may be large; launch.py has already cut what the script
    // printed to 8 KB.
    const caps = { out: MAX_OUT_BYTES, err: CAP };
    let truncated = false;
    const take = (which: "out" | "err") => (b: Buffer) => {
      // Past the cap, keep reading (and dropping) so a chatty script finishes instead of blocking on a full pipe.
      const room = caps[which] - kept[which];
      if (room <= 0) {
        truncated = true;
        return;
      }
      const part = b.length > room ? b.subarray(0, room) : b;
      if (part.length < b.length) truncated = true;
      sinks[which].push(part);
      kept[which] += part.length;
    };
    child.stdout.on("data", take("out"));
    child.stderr.on("data", take("err"));
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      killTree(child.pid);
    }, HARD_KILL_MS);
    let finished = false;
    const finish = (exit: number, extraErr = "") => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      const ms = Date.now() - started;
      // At the 10 s limit (wall clock or CPU), timeout -s KILL kills itself too, and wsl.exe reports a Linux process
      // killed by a signal as that signal's number: 9. (A script that kills itself comes back as 137 through bwrap.)
      let timedOut = killed || ([9, 24, 124, 137, 152].includes(exit) && ms >= 9_000);
      let out = Buffer.concat(sinks.out);
      let exitCode = exit;
      let files: RunFile[] = [];
      // launch.py: what the script printed, the boundary, then {exit_code, timed_out, truncated, files}. Without
      // the boundary (the sandbox was killed, or an older run script) stdout is all the script's.
      const at = out.lastIndexOf(Buffer.from(`\n${boundary}\n`));
      if (at >= 0) {
        try {
          const meta = JSON.parse(out.subarray(at + boundary.length + 2).toString("utf8")) as {
            exit_code?: number;
            timed_out?: boolean;
            truncated?: boolean;
            files?: RunFile[];
          };
          out = out.subarray(0, at);
          if (typeof meta.exit_code === "number") exitCode = meta.exit_code;
          timedOut ||= meta.timed_out === true;
          truncated ||= meta.truncated === true;
          files = (meta.files ?? []).filter((f) => f && typeof f.name === "string" && typeof f.data === "string");
        } catch {
          out = out.subarray(0, at);
          extraErr += "\n(the files this run saved couldn't be read back)";
        }
      } else if (out.length > CAP) {
        out = out.subarray(0, CAP);
        truncated = true;
      }
      done({
        stdout: decode(out),
        stderr: decode(Buffer.concat(sinks.err)) + extraErr,
        exit_code: exitCode,
        timed_out: timedOut,
        truncated,
        ms,
        files,
      });
    };
    child.on("error", (e) => finish(-1, `Couldn't start the sandbox: ${e.message}`));
    child.on("close", (code, signal) => finish(code ?? (signal ? 137 : -1)));
    child.stdin.on("error", () => undefined); // it may exit before reading everything
    child.stdin.end(`#redstone-bundle ${boundary}\n${JSON.stringify({ code, files })}`);
  });
}

// ---------- HTTP ----------

function send(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

function authorized(req: IncomingMessage): boolean {
  const got = req.headers["x-redstone-runner-key"];
  if (typeof got !== "string" || got.length !== key.length) return false;
  return timingSafeEqual(Buffer.from(got), keyBuf);
}

/** Only this PC, by name: a web page that resolves some other name to 127.0.0.1 (DNS rebinding) is turned away. */
function localHost(req: IncomingMessage): boolean {
  const host = (req.headers.host ?? "").toLowerCase();
  return host === `127.0.0.1:${PORT}` || host === `localhost:${PORT}`;
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on("data", (b: Buffer) => {
      size += b.length;
      if (size > MAX_CODE_BYTES * 2 + MAX_IN_BYTES * 1.4) {
        resolve(null);
        req.destroy();
        return;
      }
      parts.push(b);
    });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", () => resolve(null));
  });
}

let runs = 0;

// ---------- keep the distro up ----------
// WSL stops a distro once nothing runs in it, and on this PC starting it again after a stop takes 60 s (WSL waits
// for the old instance to exit; its disk sits in the file-backed D: drive). So a sleeping process keeps it up and
// every run starts in about 0.1 s. The keepalive runs as the sandbox user outside bubblewrap, out of reach of
// sandboxed code (each run has its own process namespace). It outlives a runner restart on purpose, so the
// distro never stops; the next runner starts its own and then ends the old one, found by its exact command line.
const KEEPALIVE = ["-d", DISTRO, "-u", "sandbox", "--exec", "/usr/bin/sleep", "infinity"];
let keepAlive: ReturnType<typeof spawn> | null = null;
/** Resolves once the distro answers; reset when the keepalive dies (the distro may be stopping). */
let up: Promise<void> | null = null;

function ensureUp(): Promise<void> {
  up ??= new Promise<void>((resolve) => {
    const probe = spawn("wsl.exe", ["-d", DISTRO, "-u", "sandbox", "--exec", "/bin/true"], { windowsHide: true, stdio: "ignore" });
    const timer = setTimeout(() => killTree(probe.pid), 90_000);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    probe.on("exit", done);
    probe.on("error", done);
  });
  return up;
}

function startKeepAlive() {
  keepAlive = spawn("wsl.exe", KEEPALIVE, { windowsHide: true, stdio: "ignore" });
  keepAlive.on("exit", () => {
    keepAlive = null;
    up = null;
    setTimeout(startKeepAlive, 500);
  });
  keepAlive.on("error", () => undefined);
}

/** Keepalives an earlier runner left: matched on their full command line, ended by PID (never by name). */
function endOldKeepAlives() {
  const mine = keepAlive?.pid;
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='wsl.exe'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.CommandLine)\" }"],
    { encoding: "utf8", windowsHide: true, timeout: 30_000 }
  );
  const tail = KEEPALIVE.join(" ");
  for (const line of (r.stdout ?? "").split(/\r?\n/)) {
    const [pid, ppid, cmd] = line.split("\t");
    const n = Number(pid);
    if (!n || !cmd || n === mine || Number(ppid) === mine) continue;
    if (cmd.trim().endsWith(tail)) killTree(n);
  }
}
for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"] as const) process.on(sig, () => process.exit(0));

async function route(req: IncomingMessage, res: ServerResponse) {
  if (!localHost(req) || !authorized(req)) return send(res, 403, { error: "Forbidden" });
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { online: true, distro: DISTRO, active, waiting: waiting.length });
  if (req.method !== "POST" || url.pathname !== "/run") return send(res, 404, { error: "Not found" });
  const raw = await readBody(req);
  if (raw === null) return send(res, 413, { error: "The script is too long." });
  let code: unknown;
  let files: InFile[] = [];
  try {
    const body = JSON.parse(raw) as { code?: unknown; files?: unknown };
    code = body.code;
    if (Array.isArray(body.files))
      files = body.files.filter((f): f is InFile => !!f && typeof f.name === "string" && typeof f.data === "string").slice(0, 32);
  } catch {
    return send(res, 400, { error: "Send JSON: {\"code\": \"...\", \"files\": [{\"name\", \"data\"}]}" });
  }
  if (typeof code !== "string" || !code.trim()) return send(res, 400, { error: "code is required." });
  if (Buffer.byteLength(code) > MAX_CODE_BYTES) return send(res, 413, { error: "The script is too long." });
  if (files.reduce((n, f) => n + f.data.length * 0.75, 0) > MAX_IN_BYTES) return send(res, 413, { error: "The files are too large for the sandbox." });
  if (waiting.length >= MAX_QUEUE) return send(res, 503, { error: "The sandbox is busy; try again shortly." });
  const release = await acquire();
  try {
    // Wait for the distro if it's starting, so a slow start doesn't eat the run's 15 s.
    await ensureUp();
    const result = await runPython(code, files);
    runs++;
    // What ran is logged by size only: it's from John's chats.
    console.log(`[${new Date().toISOString()}] run ${runs}: ${Buffer.byteLength(code)} B, ${files.length} in, ${result.files.length} out, exit ${result.exit_code}, ${result.ms} ms${result.timed_out ? ", timed out" : ""}${result.truncated ? ", truncated" : ""}`);
    return send(res, 200, result);
  } finally {
    release();
  }
}

const server = createServer((req, res) => {
  route(req, res).catch((e) => {
    if (!res.headersSent) send(res, 500, { error: (e as Error).message });
    else res.end();
  });
});
server.requestTimeout = 60_000;

server.listen(PORT, "127.0.0.1", () => {
  startKeepAlive();
  void ensureUp().then(endOldKeepAlives);
  mkdirSync(SHARED, { recursive: true });
  writeFileSync(path.join(SHARED, "runner.json"), JSON.stringify({ port: PORT, key, pid: process.pid, startedAt: Date.now() }));
  console.log(`Redstone Python runner on 127.0.0.1:${PORT} (distro ${DISTRO}) as ${process.env.USERNAME}`);
});

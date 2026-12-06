// Redstone production server: Next.js plus the Live voice socket.
//
// Next route handlers can't take WebSocket upgrades, so this wraps Next in a plain Node server. Upgrades to
// /api/voice/live (Live mode) and /api/voice/dictate (the mic button) are authenticated like the API (bearer token, or the
// web app's cookie from a page on this site) and piped to the voice worker
// (voice/worker.py), which this process starts, watches and restarts. Everything else goes to Next.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, existsSync, readdirSync, renameSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import next from "next";

const dir = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);
// Loopback only: cloudflared, the deploy checks and the evals all come in on 127.0.0.1. REDSTONE_HOST overrides it,
// but it must still take 127.0.0.1 (0.0.0.0 does): the voice worker and the socket sign-in check call back there.
const host = process.env.REDSTONE_HOST?.trim() || "127.0.0.1";
const dataDir = process.env.REDSTONE_DATA_DIR?.trim() || "D:\\OLLAMA_HOST\\redstone-data";
const LIVE_PATH = "/api/voice/live";
// The mic button's dictation: audio in, text out, no reply (see voice/PROTOCOL.md).
const DICTATE_PATH = "/api/voice/dictate";

const app = next({ dev: false, dir, port });
const handle = app.getRequestHandler();
await app.prepare();

// ---------- Voice worker ----------

const voiceKey = randomBytes(24).toString("hex");
const python = path.join(dir, "voice", ".venv", "Scripts", "python.exe");
let voicePort = 0;
let worker = null;
let restarts = 0;
let stopping = false;

function workerLog() {
  const file = path.join(dataDir, "voice-worker.log");
  try {
    if (existsSync(file) && statSync(file).size > 5 * 1024 * 1024) renameSync(file, `${file}.1`);
  } catch {
    /* keep logging to the big file */
  }
  return createWriteStream(file, { flags: "a" });
}

function startWorker() {
  if (stopping) return;
  if (!existsSync(python)) {
    console.log("[voice] voice/.venv is missing, so Live voice is off.");
    return;
  }
  const log = workerLog();
  const started = Date.now();
  voicePort = 0;
  worker = spawn(python, ["worker.py"], {
    cwd: path.join(dir, "voice"),
    env: {
      ...process.env,
      REDSTONE_API: `http://127.0.0.1:${port}`,
      REDSTONE_VOICE_PORT: "0",
      REDSTONE_VOICE_KEY: voiceKey,
      HF_HOME: process.env.REDSTONE_VOICE_HF_HOME || "D:\\OLLAMA_HOST\\voice-models\\hf",
      HF_HUB_OFFLINE: "1",
      PYTHONUNBUFFERED: "1",
    },
    windowsHide: true,
  });
  let buffered = "";
  worker.stdout.on("data", (chunk) => {
    log.write(chunk);
    buffered = (buffered + chunk.toString()).slice(-4096);
    const m = buffered.match(/voice worker on 127\.0\.0\.1:(\d+)/);
    if (m && !voicePort) {
      voicePort = Number(m[1]);
      restarts = 0;
      console.log(`[voice] worker ready on 127.0.0.1:${voicePort}`);
    }
  });
  worker.stderr.on("data", (chunk) => log.write(chunk));
  worker.on("exit", (code) => {
    log.end(`\n[voice] worker exited (${code})\n`);
    worker = null;
    voicePort = 0;
    if (stopping) return;
    // Back off if it keeps dying right after start.
    restarts = Date.now() - started < 60_000 ? restarts + 1 : 0;
    const delay = Math.min(60_000, 2000 * 2 ** restarts);
    console.log(`[voice] worker exited (${code}); restarting in ${delay / 1000}s`);
    setTimeout(startWorker, delay).unref();
  });
}

/** The venv's python.exe is a launcher with the real interpreter as its child, so kill the whole tree. */
function killWorker() {
  if (!worker?.pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(worker.pid), "/T", "/F"], { windowsHide: true });
  else worker.kill();
}

function stopWorker() {
  stopping = true;
  killWorker();
}

// Editing the worker's code restarts it (no service restart, so no admin step). Only a real edit counts: Windows also
// reports a plain read of a file as a change when it updates the file's last-access time (at most once an hour), and
// on Dec 6 a grep and a copy over voice/ restarted the worker three times, cutting off any Live call in progress.
const voiceDir = path.join(dir, "voice");
const stampOf = (file) => {
  try {
    const s = statSync(path.join(voiceDir, file));
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "gone";
  }
};
const stamps = new Map();
const touched = new Set();
let reloadTimer;
try {
  for (const f of readdirSync(voiceDir)) if (f.endsWith(".py")) stamps.set(f, stampOf(f));
  watch(voiceDir, (_event, file) => {
    if (!file || !String(file).endsWith(".py")) return;
    touched.add(String(file));
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      const changed = [...touched].filter((f) => stamps.get(f) !== stampOf(f));
      touched.clear();
      if (!changed.length) return;
      for (const f of changed) stamps.set(f, stampOf(f));
      console.log(`[voice] ${changed.join(", ")} changed; restarting the worker`);
      restarts = -1;
      killWorker();
    }, 1500);
  });
} catch {
  /* no live reload */
}
for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) {
  process.on(sig, () => {
    stopWorker();
    process.exit(0);
  });
}
process.on("exit", stopWorker);

// ---------- Live socket ----------

async function authorized(authorization) {
  if (!authorization) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/settings`, { headers: { authorization }, signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The credentials for an upgrade: the app's Authorization header, or else the web app's session cookie, taken only
 * when the page that opened the socket is on this same site (browsers always send Origin on a WebSocket request,
 * and a page elsewhere can't make it match).
 */
function upgradeAuth(req) {
  if (req.headers.authorization) return req.headers.authorization;
  let sameSite = false;
  try {
    sameSite = !!req.headers.host && new URL(req.headers.origin ?? "").host === req.headers.host;
  } catch {
    /* no or bad Origin */
  }
  if (!sameSite) return null;
  const m = (req.headers.cookie ?? "").match(/(?:^|;\s*)redstone_session=([^;]+)/);
  const token = m ? decodeURIComponent(m[1]) : "";
  return /^[\w.~+/=-]+$/.test(token) ? `Bearer ${token}` : null;
}

function refuse(socket, status, text) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

async function upgrade(req, socket, head) {
  socket.on("error", () => socket.destroy());
  const url = new URL(req.url ?? "/", "http://localhost");
  const target = url.pathname === LIVE_PATH ? "/live" : url.pathname === DICTATE_PATH ? "/dictate" : null;
  if (!target) return socket.destroy();
  const auth = upgradeAuth(req);
  if (!(await authorized(auth))) return refuse(socket, 401, "Unauthorized");
  if (!voicePort) return refuse(socket, 503, "Service Unavailable");

  const upstream = net.connect(voicePort, "127.0.0.1");
  upstream.on("error", () => {
    upstream.destroy();
    socket.destroy();
  });
  upstream.on("connect", () => {
    // The worker calls the API back as the user with this header, so a cookie becomes a bearer token here.
    const lines = [`GET ${target} HTTP/1.1`, `Host: 127.0.0.1:${voicePort}`, `X-Redstone-Voice-Key: ${voiceKey}`, `Authorization: ${auth}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      if (/^(host|x-redstone-voice-key|authorization|cookie)$/i.test(name)) continue;
      lines.push(`${name}: ${req.rawHeaders[i + 1]}`);
    }
    upstream.write(lines.join("\r\n") + "\r\n\r\n");
    if (head?.length) upstream.write(head);
    socket.setNoDelay(true);
    upstream.setNoDelay(true);
    socket.pipe(upstream).pipe(socket);
  });
  socket.on("close", () => upstream.destroy());
  upstream.on("close", () => socket.destroy());
}

// Marks requests made on this PC itself (not through the Cloudflare tunnel, which always adds Cf-Connecting-Ip), so
// Redstone Code can be used locally without Cloudflare Access. Nobody else can set the header.
function markLocal(req) {
  delete req.headers["x-redstone-local"];
  const ip = req.socket.remoteAddress ?? "";
  if (/^(127\.|::1$|::ffff:127\.)/.test(ip) && !req.headers["cf-connecting-ip"] && !req.headers["cf-ray"]) req.headers["x-redstone-local"] = "1";
}

const server = createServer((req, res) => {
  markLocal(req);
  handle(req, res);
});
server.on("upgrade", (req, socket, head) => {
  upgrade(req, socket, head).catch(() => socket.destroy());
});
server.listen(port, host, () => {
  console.log(`Redstone on ${host}:${port}`);
  startWorker();
});

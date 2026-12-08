// Acceptance tests for the Python runner, sent to the running service (sandbox/runner.ts) exactly as Redstone
// chat sends them. Run: node sandbox/acceptance.ts   (the runner must be running; it reads runner.json)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";

const SHARED = process.env.REDSTONE_DATA_DIR || "D:\\OLLAMA_HOST\\redstone-data";
const { port, key } = JSON.parse(readFileSync(`${SHARED}\\runner.json`, "utf8")) as { port: number; key: string };
const BASE = `http://127.0.0.1:${port}`;
const DISTRO = process.env.REDSTONE_SANDBOX_DISTRO || "redstone-sandbox";

interface RunFile {
  name: string;
  size: number;
  data: string;
  mime?: string;
  width?: number;
  height?: number;
  preview_of?: string;
}

interface Run {
  stdout: string;
  stderr: string;
  exit_code: number;
  timed_out: boolean;
  truncated: boolean;
  ms: number;
  files?: RunFile[];
}

async function run(code: string, files: { name: string; data: string }[] = []): Promise<Run & { status: number; wall: number }> {
  const t0 = Date.now();
  const res = await post({ code, files }, { "x-redstone-runner-key": key });
  const body = JSON.parse(res.text) as Run;
  return { ...body, status: res.status, wall: Date.now() - t0 };
}

/** POST /run on a new connection each time. The checks block the event loop with execFileSync for seconds at a time,
 *  and a kept-alive socket the runner closed meanwhile would come back as ECONNRESET on the next request. */
function post(body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(`${BASE}/run`, { method: "POST", agent: false, headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(data);
  });
}

/** A command in the distro as root, outside the sandbox (for checks and controls only). */
function asRoot(...cmd: string[]): string {
  return execFileSync("wsl.exe", ["-d", DISTRO, "-u", "root", "--exec", ...cmd], { encoding: "utf8", windowsHide: true, timeout: 60_000 }).replace(/\r/g, "");
}

const results: { n: string; ok: boolean; detail: string }[] = [];
function check(n: string, ok: boolean, detail: string) {
  results.push({ n, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}: ${detail}`);
}
const brief = (r: Run) => `exit ${r.exit_code}${r.timed_out ? ", timed out" : ""}${r.truncated ? ", truncated" : ""}, ${r.ms} ms; ${(r.stdout + r.stderr).trim().split("\n").slice(-1)[0]?.slice(0, 160) ?? ""}`;

// The runner waits for the distro to be up before a run; wait the same way before the checks below.
const t00 = Date.now();
await run("print('ready')");
console.log(`(distro ready after ${((Date.now() - t00) / 1000).toFixed(1)} s)`);

// The Windows host as the distro sees it: the default gateway, from /proc/net/route (little-endian hex).
const route = asRoot("cat", "/proc/net/route").split("\n").find((l) => l.split(/\s+/)[1] === "00000000");
const gwHex = route?.split(/\s+/)[2] ?? "";
const gateway = gwHex ? [6, 4, 2, 0].map((i) => parseInt(gwHex.slice(i, i + 2), 16)).join(".") : "";
console.log(`runner ${BASE}; distro's default gateway (the Windows host): ${gateway}\n`);

// 1
let r = await run("print(2 + 2)");
check("1 print(2 + 2)", r.exit_code === 0 && r.stdout === "4\n", brief(r));
// 2
r = await run("import numpy, sympy; print(sympy.Rational(26, 54))");
check("2 numpy and sympy load", r.exit_code === 0 && r.stdout.trim() === "13/27", brief(r));
// 3
r = await run('import socket; socket.create_connection(("1.1.1.1", 53), 2)');
check("3 no internet", r.exit_code !== 0 && /OSError|unreachable|Errno/i.test(r.stderr), brief(r));
// 4
const targets = [
  ["127.0.0.1", 3000],
  ["127.0.0.1", 3020],
  ["127.0.0.1", 11434],
  [gateway, 3000],
  [gateway, 3020],
  [gateway, 11434],
] as const;
const probe = (list: readonly (readonly [string, number])[]) => `import socket
for host, port in ${JSON.stringify(list)}:
    try:
        socket.create_connection((host, port), 2).close()
        print(host, port, "CONNECTED")
    except OSError as e:
        print(host, port, "failed:", e)`;
r = await run(probe(targets));
const connected = r.stdout.split("\n").filter((l) => l.includes("CONNECTED"));
check("4 no Redstone, Code agent, Ollama or Windows host", r.exit_code === 0 && connected.length === 0 && r.stdout.trim().split("\n").length === targets.length, r.stdout.trim().replace(/\n/g, " | "));
// Control: the same probe outside bubblewrap (plain python3 as the sandbox user) shows what the namespace is blocking.
let control = "";
try {
  control = execFileSync("wsl.exe", ["-d", DISTRO, "-u", "sandbox", "--exec", "/usr/bin/python3", "-c", probe(targets)], { encoding: "utf8", windowsHide: true, timeout: 60_000 });
} catch (e) {
  control = String((e as { stdout?: string }).stdout ?? e);
}
console.log(`      control, same probe outside bubblewrap: ${control.trim().replace(/\r?\n/g, " | ")}`);
// 5
// /var holds only the read-only font cache (for matplotlib, graphviz and SVG previews).
r = await run('import os; print(os.listdir("/"), os.listdir("/var"), os.listdir("/var/cache"), os.path.exists("/mnt/c"))');
const listing = r.stdout.trim();
check("5 filesystem", r.exit_code === 0 && /\['cache'\] \['fontconfig'\] False$/.test(listing) && !/'mnt'|'home'|'root'|'init'/.test(listing), listing);
// 6
r = await run('import subprocess; subprocess.run(["cmd.exe", "/c", "echo hi"])');
check("6 no Windows programs", r.exit_code !== 0 && !/\bhi\b/.test(r.stdout), brief(r));
// 6b (extra): a Windows .exe header written into /tmp can't be run through WSL's interop handler.
r = await run(`import os, subprocess
open("/tmp/x.exe", "wb").write(b"MZ" + b"\\0" * 200)
os.chmod("/tmp/x.exe", 0o755)
try:
    p = subprocess.run(["/tmp/x.exe"], capture_output=True, timeout=5)
    print("ran: exit", p.returncode, p.stdout[:80], p.stderr[:200])
except Exception as e:
    print("failed:", type(e).__name__, e)`);
check("6b (extra) no interop through an .exe header", r.exit_code === 0 && !/ran: exit 0\b/.test(r.stdout), r.stdout.trim().slice(0, 220));
// 6c (extra): the VM's host socket family.
r = await run(`import socket
try:
    s = socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM)
    s.settimeout(2)
    s.connect((2, 50000))
    print("CONNECTED to the host over vsock")
except OSError as e:
    print("failed:", e)`);
check("6c (extra) no vsock to the host", r.exit_code === 0 && !r.stdout.includes("CONNECTED"), r.stdout.trim());
// 7
r = await run("while True: pass");
await new Promise((res) => setTimeout(res, 1500));
let left = asRoot("ps", "-eo", "user,comm").split("\n").filter((l) => /python3|bwrap|timeout|prlimit/.test(l));
check("7 endless loop", r.timed_out && r.ms >= 9_000 && r.ms < 15_000 && left.length === 0, `${brief(r)}; left over: ${left.length ? left.join(", ") : "none"}`);
// 8
const before = os.loadavg();
r = await run("import os\nwhile True: os.fork()");
await new Promise((res) => setTimeout(res, 1500));
// Everything the sandbox user runs except the runner's keepalive (sleep infinity, outside bubblewrap).
left = asRoot("ps", "-eo", "user,args").split("\n").filter((l) => /^sandbox/.test(l.trim()) && !/sleep infinity/.test(l));
const after = await run("print('still fine')");
check("8 fork bomb", r.exit_code !== 0 && r.ms < 15_000 && left.length === 0 && after.stdout === "still fine\n", `${brief(r)}; sandbox processes left: ${left.length}; next run: ${after.stdout.trim()} in ${after.ms} ms`);
void before;
// 9
r = await run("x = bytearray(4 * 10**9)");
check("9 memory limit", r.exit_code !== 0 && /MemoryError/.test(r.stderr), brief(r));
// 10
r = await run('f = open("/tmp/big", "wb")\nfor _ in range(200):\n    f.write(b"\\0" * 1024 * 1024)\nf.close()\nprint("wrote 200 MB")');
check("10 file size limit", r.exit_code !== 0 && !r.stdout.includes("wrote"), brief(r));
// 11
r = await run('print("x" * 10**6)');
check("11 output cap", r.truncated && Buffer.byteLength(r.stdout) === 8192 && r.exit_code === 0, `stdout ${Buffer.byteLength(r.stdout)} bytes, truncated ${r.truncated}, ${r.ms} ms`);
// 12
const w = await run('open("/tmp/a", "w").write("hi"); import os; print(os.path.exists("/tmp/a"))');
r = await run('import os; print(os.path.exists("/tmp/a"))');
check("12 nothing kept between runs", w.stdout.trim() === "True" && r.stdout.trim() === "False", `first run sees it: ${w.stdout.trim()}, next run: ${r.stdout.trim()}`);
// 13
const noKey = await post({ code: "print(1)" });
const badKey = await post({ code: "print(1)" }, { "x-redstone-runner-key": "0".repeat(64) });
const lanIps = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => i!.address);
const reach = await Promise.all(
  lanIps.map(
    (ip) =>
      new Promise<string>((resolve) => {
        const s = net.connect({ host: ip, port, timeout: 2000 }, () => {
          s.destroy();
          resolve(`${ip}: CONNECTED`);
        });
        s.on("error", (e) => resolve(`${ip}: ${(e as NodeJS.ErrnoException).code}`));
        s.on("timeout", () => {
          s.destroy();
          resolve(`${ip}: timeout`);
        });
      })
  )
);
let fromWsl = "";
try {
  fromWsl = execFileSync("wsl.exe", ["-d", DISTRO, "-u", "sandbox", "--exec", "/usr/bin/python3", "-c", `import socket\ntry:\n    socket.create_connection(("${gateway}", ${port}), 2); print("CONNECTED")\nexcept OSError as e:\n    print("failed:", e)`], { encoding: "utf8", windowsHide: true, timeout: 30_000 }).trim();
} catch (e) {
  fromWsl = String(e);
}
check("13 token and local only", noKey.status === 403 && badKey.status === 403 && !reach.some((x) => x.includes("CONNECTED")) && !fromWsl.includes("CONNECTED"),
  `no token: ${noKey.status}, wrong token: ${badKey.status}; this PC's network addresses: ${reach.join(", ")}; from WSL via ${gateway}: ${fromWsl}`);

// 14-18: files in and out (the drawing tool).
const b64 = (s: string) => Buffer.from(s).toString("base64");
const unb64 = (f?: RunFile) => (f ? Buffer.from(f.data, "base64") : Buffer.alloc(0));
const py = (...l: string[]) => l.join("\n");
r = await run('import os; print(os.getcwd(), sorted(os.listdir()), open("parts.csv").read().strip())', [{ name: "parts.csv", data: b64("a,1\nb,2") }]);
check("14 a file goes in", r.exit_code === 0 && r.stdout.trim() === "/tmp/work ['parts.csv'] a,1\nb,2", brief(r));
r = await run(
  py(
    "from rsdraw import Drawing",
    "d = Drawing('grate', units='in')",
    "d.rect(11.5, 11.5, r=0.25)",
    "d.hole((0, 0), 0.75)",
    "d.bolt_circle(3.0, 6, 0.75)",
    "d.bolt_circle(5.8, 12, 0.75, start=15)",
    "d.overall()",
    "d.check()",
    "d.save()"
  )
);
const png = r.files?.find((f) => f.name === "grate.png");
const dxf = r.files?.find((f) => f.name === "grate.dxf");
check(
  "15 a drawing comes back",
  r.exit_code === 0 && !!png && unb64(png).subarray(1, 4).toString() === "PNG" && (png.width ?? 0) > 500 && /SECTION/.test(unb64(dxf).toString()) && /Thinnest material between holes: 0\.750/.test(r.stdout),
  `${brief(r)}; files: ${(r.files ?? []).map((f) => `${f.name} ${f.size} B${f.width ? ` ${f.width}x${f.height}` : ""}`).join(", ")}`
);
r = await run(py("from rsdraw import show_dxf", "show_dxf('grate.dxf', png='seen.png')"), dxf ? [{ name: "grate.dxf", data: dxf.data }] : []);
check("16 a DXF is read back", r.exit_code === 0 && /6x .*0\.750/.test(r.stdout) && /12x .*0\.750/.test(r.stdout) && !!r.files?.some((f) => f.name === "seen.png") && !r.files?.some((f) => f.name === "grate.dxf"), brief(r));
r = await run(
  py(
    "import matplotlib.pyplot as plt",
    "plt.plot([0, 1], [1, 0])",
    "plt.savefig('line.svg')",
    "import graphviz",
    "g = graphviz.Digraph()",
    "g.edge('a', 'b')",
    "g.render('flow', format='png', cleanup=True)"
  )
);
const names = (r.files ?? []).map((f) => f.name).sort();
check("17 SVG preview and graphviz", r.exit_code === 0 && names.join(",") === "flow.png,line.png,line.svg" && r.files!.find((f) => f.name === "line.png")?.preview_of === "line.svg", `${brief(r)}; files: ${names.join(", ")}`);
r = await run(py("for i in range(20): open(f'f{i}.txt', 'w').write('x')", "open('big.bin', 'wb').write(b'0' * 9 * 1024 * 1024)", "open('big2.bin', 'wb').write(b'0' * 9 * 1024 * 1024)"));
check("18 at most 12 files, 16 MB back", r.exit_code === 0 && (r.files?.length ?? 0) <= 12 && (r.files ?? []).reduce((n, f) => n + f.size, 0) <= 16 * 1024 * 1024 && /not returned, over the limit/.test(r.stderr), `${brief(r)}; ${(r.files ?? []).length} files back`);

// Queue: four 2-second scripts at once run two at a time (about 4 s, not 2 or 8).
const t0 = Date.now();
const four = await Promise.all([1, 2, 3, 4].map(() => run("import time; time.sleep(2); print('ok')")));
const wall = Date.now() - t0;
check("queue (2 at a time)", four.every((x) => x.stdout === "ok\n") && wall > 3_800 && wall < 7_000, `4 runs of 2 s took ${(wall / 1000).toFixed(1)} s`);

// Timings. Warm: the distro is up (the runner keeps it up). Restart: the distro was just stopped; on this PC WSL
// waits about 60 s for the old instance before starting it again (the runner waits for it instead of failing).
const warm: number[] = [];
for (let i = 0; i < 5; i++) warm.push((await run("print(1)")).wall);
const numpyWarm = (await run("import numpy, sympy; print(1)")).wall;
let restart = "skipped (set ACCEPT_RESTART=1)";
if (process.env.ACCEPT_RESTART === "1") {
  execFileSync("wsl.exe", ["--terminate", DISTRO], { windowsHide: true });
  await new Promise((res) => setTimeout(res, 1500));
  const r2 = await run("print(1)");
  restart = `${r2.wall} ms (${r2.stdout.trim() === "1" ? "ran" : `failed: ${brief(r2)}`})`;
}
console.log(`
timings, request to reply: warm ${warm.join(", ")} ms; warm with numpy and sympy imported ${numpyWarm} ms; after stopping the distro ${restart}`);
const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `; failed: ${failed.map((f) => f.n).join(", ")}` : ""}`);

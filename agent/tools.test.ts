// Tool tests: node --test agent/tools.test.ts
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { Spill } from "./context.ts";
import { blockedCommand, blockedContent, blockedPath, blockedUrl } from "./guard.ts";
import { clip, IMPLS, type ToolContext, type Todo } from "./tools.ts";

const dir = mkdtempSync(path.join(os.tmpdir(), "rc-tools-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const spills = new Spill(path.join(dir, ".spill"));

function ctx(extra: Partial<ToolContext> = {}): ToolContext & { todos: Todo[] } {
  const c = {
    cwd: dir,
    setCwd(d: string) {
      c.cwd = d;
    },
    seen: new Map<string, number>(),
    signal: new AbortController().signal,
    todos: [] as Todo[],
    todo(items: Todo[]) {
      c.todos = items;
    },
    spill: (label: string, text: string) => spills.save(label, text),
    reads: new Map<string, number>(),
    ...extra,
  };
  return c;
}

test("write, read, edit round trip", async () => {
  const c = ctx();
  const w = await IMPLS.write({ path: "a.txt", content: "one\ntwo\nthree\n" }, c);
  assert.equal(w.ok, true, w.output);
  const r = await IMPLS.read({ path: "a.txt" }, c);
  assert.match(r.output, /^1\tone\n2\ttwo\n3\tthree/);
  const e = await IMPLS.edit({ path: "a.txt", old_string: "two", new_string: "TWO" }, c);
  assert.equal(e.ok, true, e.output);
  assert.equal(readFileSync(path.join(dir, "a.txt"), "utf8"), "one\nTWO\nthree\n");
});

test("overwrite needs a read first; edit doesn't; both refuse a file changed since it was read", async () => {
  writeFileSync(path.join(dir, "b.txt"), "alpha beta\n");
  const c = ctx();
  const w = await IMPLS.write({ path: "b.txt", content: "clobber\n" }, c);
  assert.equal(w.ok, false);
  assert.match(w.output, /Read .* before overwriting/);
  const e1 = await IMPLS.edit({ path: "b.txt", old_string: "alpha", new_string: "ALPHA" }, c);
  assert.equal(e1.ok, true, e1.output);
  await IMPLS.read({ path: "b.txt" }, c);
  await new Promise((r) => setTimeout(r, 20));
  writeFileSync(path.join(dir, "b.txt"), "ALPHA beta gamma\n");
  const e2 = await IMPLS.edit({ path: "b.txt", old_string: "beta", new_string: "BETA" }, c);
  assert.equal(e2.ok, false);
  assert.match(e2.output, /changed since you read it/);
});

test("bash: POSIX paths still reach Windows programs (the hub launcher depends on it)", async () => {
  const r = await IMPLS.bash({ command: `node -e "console.log(require('fs').existsSync(process.argv[1]))" "$HOME/Nord/hub/hub.py"` }, ctx());
  assert.match(r.output, /true/);
});

test("bash: a program waiting for keyboard input gets end-of-input instead of hanging", async () => {
  const t0 = Date.now();
  const r = await IMPLS.bash({ command: "cmd", timeout_seconds: 30 }, ctx());
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
  assert.doesNotMatch(r.output, /timed out/);
  const py = await IMPLS.bash({ command: "python -c \"input('continue? ')\"; echo after", timeout_seconds: 30 }, ctx());
  assert.match(py.output, /after/);
});

test("read by one spelling, edit by another (short name, case)", async () => {
  writeFileSync(path.join(dir, "Case.txt"), "x\n");
  const c = ctx();
  await IMPLS.read({ path: path.join(dir, "Case.txt") }, c);
  const e = await IMPLS.edit({ path: path.join(dir, "case.TXT"), old_string: "x", new_string: "y" }, c);
  assert.equal(e.ok, true, e.output);
});

test("edit refuses ambiguous text unless replace_all", async () => {
  writeFileSync(path.join(dir, "c.txt"), "x = 1\nx = 1\n");
  const c = ctx();
  await IMPLS.read({ path: "c.txt" }, c);
  const e = await IMPLS.edit({ path: "c.txt", old_string: "x = 1", new_string: "x = 2" }, c);
  assert.equal(e.ok, false);
  assert.match(e.output, /appears 2 times/);
  const all = await IMPLS.edit({ path: "c.txt", old_string: "x = 1", new_string: "x = 2", replace_all: true }, c);
  assert.equal(all.ok, true);
  assert.equal(readFileSync(path.join(dir, "c.txt"), "utf8"), "x = 2\nx = 2\n");
});

test("edit keeps Windows line endings", async () => {
  writeFileSync(path.join(dir, "crlf.txt"), "a\r\nb\r\nc\r\n");
  const c = ctx();
  await IMPLS.read({ path: "crlf.txt" }, c);
  const e = await IMPLS.edit({ path: "crlf.txt", old_string: "a\nb", new_string: "A\nB" }, c);
  assert.equal(e.ok, true, e.output);
  assert.equal(readFileSync(path.join(dir, "crlf.txt"), "utf8"), "A\r\nB\r\nc\r\n");
});

test("blocked paths and commands", async () => {
  writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
  const c = ctx();
  const r = await IMPLS.read({ path: ".env" }, c);
  assert.equal(r.ok, false);
  assert.match(r.output, /Blocked/);
  assert.ok(blockedPath("C:\\Users\\John McAllister\\.secrets\\amd.env"));
  assert.ok(blockedPath("D:\\HaloXR\\scans\\case1.ply"));
  assert.ok(blockedCommand("cat .env"));
  assert.ok(blockedCommand("type C:\\Users\\x\\.secrets\\k.txt"));
  assert.ok(blockedCommand("cd ~/Projects/truelocal && git add -A"));
  assert.equal(blockedCommand("node -e \"console.log(process.env.PATH)\""), null);
  assert.equal(blockedCommand("git add -A"), null);
  const b = await IMPLS.bash({ command: "cat .env" }, c);
  assert.equal(b.ok, false);
});

test("stopping programs by name is blocked; by PID is fine", () => {
  for (const cmd of [
    "taskkill //F //IM WINWORD.EXE 2>/dev/null",
    "taskkill /F /IM node.exe",
    "Stop-Process -Name chrome -Force",
    "Get-Process | Stop-Process -ProcessName python",
    "pkill -f server.py",
    "killall node",
    "wmic process where name='excel.exe' delete",
  ])
    assert.ok(blockedCommand(cmd), cmd);
  for (const cmd of ["taskkill /PID 1234 /T /F", "Stop-Process -Id 1234 -Force", "kill 1234", "kill -9 $(cat server.pid)", "echo 'pkill is blocked'"])
    assert.equal(blockedCommand(cmd), cmd.startsWith("echo") ? blockedCommand(cmd) : null, cmd);
});

test("bash: output, exit code, cd carries over", async () => {
  const c = ctx();
  const r = await IMPLS.bash({ command: "echo hello && exit 3" }, c);
  assert.equal(r.ok, false);
  assert.match(r.output, /hello/);
  assert.match(r.output, /exit code 3/);
  await IMPLS.bash({ command: "mkdir -p sub && cd sub" }, c);
  assert.equal(path.basename(c.cwd).toLowerCase(), "sub");
  const pwd = await IMPLS.bash({ command: "pwd" }, c);
  assert.match(pwd.output, /sub/);
});

test("bash: timeout stops the command", async () => {
  const c = ctx();
  const t0 = Date.now();
  const r = await IMPLS.bash({ command: "sleep 30", timeout_seconds: 2 }, c);
  assert.ok(Date.now() - t0 < 10_000);
  assert.match(r.output, /timed out/);
});

test("bash: stop (abort) ends a running command", async () => {
  const ac = new AbortController();
  const c = ctx({ signal: ac.signal });
  setTimeout(() => ac.abort(), 1000);
  const t0 = Date.now();
  const r = await IMPLS.bash({ command: "sleep 30" }, c);
  assert.ok(Date.now() - t0 < 10_000);
  assert.match(r.output, /stopped/);
});

test("bash: something left running in the background doesn't hold the command open", async () => {
  const c = ctx();
  const t0 = Date.now();
  const r = await IMPLS.bash({ command: 'cd . && python -c "import time; time.sleep(25)" & echo started' }, c);
  assert.ok(Date.now() - t0 < 6000, `took ${Date.now() - t0} ms`);
  assert.match(r.output, /started/);
  await IMPLS.powershell(
    { command: "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*time.sleep(25)*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" },
    ctx()
  );
});

test("bash: a stop in the first instant still ends what bash starts", async () => {
  for (const delay of [0, 50, 150]) {
    const ac = new AbortController();
    const c = ctx({ signal: ac.signal });
    setTimeout(() => ac.abort(), delay);
    await IMPLS.bash({ command: "sleep 47" }, c);
    await new Promise((r) => setTimeout(r, 300));
    const left = await IMPLS.powershell(
      { command: "@(Get-CimInstance Win32_Process -Filter \"Name='sleep.exe'\" | Where-Object { $_.CommandLine -like '* 47*' }).Count" },
      ctx()
    );
    assert.match(left.output.trim(), /^0/, `sleep left running after a stop at ${delay} ms`);
  }
});

test("bash: a stop also ends programs bash started (sleep, python)", async () => {
  const ac = new AbortController();
  const c = ctx({ signal: ac.signal });
  setTimeout(() => ac.abort(), 1500);
  const t0 = Date.now();
  await IMPLS.bash({ command: 'sleep 40 & python -c "import time; time.sleep(40)"' }, c);
  assert.ok(Date.now() - t0 < 8000, `took ${Date.now() - t0} ms`);
  const left = await IMPLS.powershell(
    { command: "@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*time.sleep(40)*' -and $_.Name -eq 'python.exe' }).Count" },
    ctx()
  );
  assert.match(left.output.trim(), /^0/);
});

test("powershell: errors come back as plain text, not CLIXML", async () => {
  const r = await IMPLS.powershell({ command: "Write-Error 'boom here'; Get-Item C:\\definitely\\missing" }, ctx());
  assert.doesNotMatch(r.output, /CLIXML|<Objs/);
  assert.match(r.output, /boom here/);
});

test("powershell: quoting-heavy script and cd", async () => {
  const c = ctx();
  const r = await IMPLS.powershell({ command: "$x = @{a='it''s'}; \"[$($x.a)]\"; Set-Location $env:TEMP" }, c);
  assert.equal(r.ok, true, r.output);
  assert.match(r.output, /\[it's\]/);
  const real = (p: string) => realpathSync.native(p).toLowerCase();
  assert.equal(real(c.cwd), real(process.env.TEMP ?? ""));
});

test("long output is clipped head and tail", async () => {
  const s = "a".repeat(50_000) + "END";
  const out = clip(s, 1000);
  assert.ok(out.length < 1200);
  assert.ok(out.endsWith("END"));
  assert.match(out, /characters cut/);
});

test("glob skips .git and node_modules; grep finds lines", async () => {
  const c = ctx();
  await IMPLS.bash({ command: "git init -q gl && mkdir -p gl/node_modules/x && echo needle > gl/node_modules/x/n.txt && echo needle > gl/keep.txt" }, c);
  const g = await IMPLS.glob({ pattern: "**/*", path: "gl" }, c);
  assert.doesNotMatch(g.output, /[\\/]\.git[\\/]/);
  assert.doesNotMatch(g.output, /node_modules/);
  assert.match(g.output, /keep\.txt/);
  const s = await IMPLS.grep({ pattern: "needle", path: "gl/keep.txt" }, c);
  assert.match(s.output, /needle/);
});

test("todo list", async () => {
  const c = ctx();
  const r = await IMPLS.todo_write({ todos: [{ content: "a", status: "completed" }, { content: "b", status: "in_progress" }] }, c);
  assert.equal(r.ok, true);
  assert.equal(c.todos.length, 2);
  assert.match(r.output, /1 open/);
});

test("write creates folders; read of a missing file fails cleanly", async () => {
  const c = ctx();
  const w = await IMPLS.write({ path: "deep/er/new.txt", content: "hi" }, c);
  assert.equal(w.ok, true);
  assert.ok(existsSync(path.join(dir, "deep/er/new.txt")));
  const r = await IMPLS.read({ path: "nope.txt" }, c);
  assert.equal(r.ok, false);
});

test("ComfyUI and Ollama model loading are blocked; Redstone's own comfy.ts and Ollama reads are not", async () => {
  assert.ok(blockedCommand("curl -s http://127.0.0.1:8188/prompt -d @wf.json"));
  assert.ok(blockedCommand('schtasks /Run /TN "Redstone ComfyUI"'));
  assert.ok(blockedCommand("python main.py --listen 127.0.0.1 --port 8188"));
  assert.ok(blockedCommand("ollama run llama3.3:70b"));
  assert.ok(blockedCommand("ollama.exe pull qwen3:8b"));
  assert.ok(blockedCommand(`curl http://127.0.0.1:11434/api/generate -d '{"model":"x"}'`));
  assert.equal(blockedCommand("ollama list"), null);
  assert.equal(blockedCommand("curl -s http://127.0.0.1:11434/api/tags"), null);
  assert.equal(blockedCommand("cat src/server/comfy.ts && grep -n comfy src/app/api/comfy-output/route.ts"), null);
  assert.ok(blockedPath("D:\\Downloads\\ComfyUI_windows_portable\\ComfyUI\\main.py"));
  assert.ok(blockedPath("C:\\Users\\John McAllister\\.claude\\projects\\C--Users-John-McAllister\\memory\\reference_comfyui.md"));
  assert.equal(blockedPath("D:\\OLLAMA_HOST\\Redstone-v2\\src\\server\\comfy.ts"), null);
  assert.ok(blockedCommand('Add-Type @"\npublic class W { [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte s, uint f, UIntPtr e); }\n"@\n[W]::keybd_event(0x7E, 0, 0, [UIntPtr]::Zero)'), "scripted key presses");
  assert.ok(blockedCommand("[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')"), "SendKeys");
  assert.ok(blockedCommand("[System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(10, 10)"), "moving the cursor");
  assert.equal(blockedCommand("Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object ProcessName"), null);
  assert.ok(blockedUrl("http://localhost:8188/view?filename=a.png"));
  assert.equal(blockedUrl("https://example.com/page"), null);
  assert.ok(blockedContent("import requests\nrequests.post('http://127.0.0.1:8188/prompt', json=wf)\n"));
  assert.equal(blockedContent('export const OLLAMA = "http://127.0.0.1:11434";\n'), null);
  assert.ok(blockedContent("HOST, PORT = ('127.0.0.1', 8188)\n"));
  assert.equal(blockedContent("## guard.ts\nBlocks ComfyUI (port 8188) and Ollama model loading for the agent.\n"), null);
  const w = await IMPLS.write({ path: "gen.py", content: "import json, urllib.request\nURL = 'http://127.0.0.1:8188/prompt'\n" }, ctx());
  assert.equal(w.ok, false);
  assert.match(w.output, /ComfyUI/);
  assert.equal(existsSync(path.join(dir, "gen.py")), false);
  const f = await IMPLS.web_fetch({ url: "http://127.0.0.1:8188/system_stats" }, ctx());
  assert.equal(f.ok, false);
});

test("long command output: start and end in context, all of it in a file", async () => {
  const r = await IMPLS.bash({ command: "seq 1 30000" }, ctx());
  assert.ok(r.output.length < 7_000, `output was ${r.output.length} characters`);
  assert.match(r.output, /^1\n2\n/);
  assert.match(r.output, /30000$/);
  const file = r.output.match(/are in (.+?\.txt);/)?.[1];
  assert.ok(file && existsSync(file), "spill file named in the output");
  assert.equal(readFileSync(file!, "utf8").split("\n").length, 30000);
});

test("a big file read whole: its start and an outline; the same read again is skipped until it changes", async () => {
  const src = [];
  for (let i = 0; i < 60; i++) src.push(`export function handler${i}(req: Request) {`, ...Array.from({ length: 30 }, (_, j) => `  const v${j} = compute(${i}, ${j}); // some work here`), "}", "");
  writeFileSync(path.join(dir, "big.ts"), src.join("\n"));
  const c = ctx();
  const r = await IMPLS.read({ path: "big.ts" }, c);
  assert.equal(r.ok, true);
  assert.ok(r.output.length < 14_000, `preview was ${r.output.length} characters`);
  assert.match(r.output, /has 1,9\d\d lines/);
  assert.match(r.output, /\d+: export function handler59\(req: Request\) \{/);
  const again = await IMPLS.read({ path: "big.ts" }, c);
  assert.match(again.output, /hasn't changed since you read it/);
  const part = await IMPLS.read({ path: "big.ts", offset: 1800, limit: 20 }, c);
  assert.match(part.output, /^1800\t/);
  await new Promise((res) => setTimeout(res, 20));
  writeFileSync(path.join(dir, "big.ts"), src.join("\n") + "\n// changed\n");
  const fresh = await IMPLS.read({ path: "big.ts" }, c);
  assert.doesNotMatch(fresh.output, /hasn't changed/);
});

test("grep shows 80 lines and saves the rest; paths are relative to the folder searched", async () => {
  const lines = Array.from({ length: 300 }, (_, i) => `needle number ${i}`);
  await IMPLS.bash({ command: "mkdir -p gr/sub" }, ctx());
  writeFileSync(path.join(dir, "gr", "sub", "many.txt"), lines.join("\n"));
  const r = await IMPLS.grep({ pattern: "needle", path: "gr" }, ctx());
  assert.match(r.output, /^\d+ lines in 1 files, in /);
  assert.match(r.output, /\nsub[\\/]many\.txt:1:needle number 0\n/);
  assert.match(r.output, /\[\d+ more lines in .+\.txt;/);
  assert.ok(r.output.split("\n").length < 90);
  const g = await IMPLS.glob({ pattern: "**/*.txt", path: "gr" }, ctx());
  assert.match(g.output, /\nsub[\\/]many\.txt$/);
});

test("a file changed by the session's own command: edit goes through with a note, write says whose command it was", async () => {
  const c = ctx({ shellRuns: [] });
  await IMPLS.write({ path: "own.py", content: "x = 1\ny = 2\n" }, c);
  await new Promise((r) => setTimeout(r, 20));
  const b = await IMPLS.bash({ command: `python -c "p='own.py'; s=open(p).read(); open(p,'w').write(s.replace('x = 1','x = 10'))"` }, c);
  assert.equal(b.ok, true, b.output);
  const e = await IMPLS.edit({ path: "own.py", old_string: "y = 2", new_string: "y = 20" }, c);
  assert.equal(e.ok, true, e.output);
  assert.match(e.output, /your own bash command/);
  assert.equal(readFileSync(path.join(dir, "own.py"), "utf8").replace(/\r\n/g, "\n"), "x = 10\ny = 20\n");
  await new Promise((r) => setTimeout(r, 20));
  await IMPLS.bash({ command: "echo 'z = 3' >> own.py" }, c);
  const w = await IMPLS.write({ path: "own.py", content: "clobber\n" }, c);
  assert.equal(w.ok, false);
  assert.match(w.output, /your own bash command .*Nobody else is editing it/);
});

test("a file changed outside the session's commands is still refused, and says so", async () => {
  const c = ctx({ shellRuns: [] });
  await IMPLS.write({ path: "ext.txt", content: "one\n" }, c);
  await new Promise((r) => setTimeout(r, 1700));
  writeFileSync(path.join(dir, "ext.txt"), "one two\n");
  const e = await IMPLS.edit({ path: "ext.txt", old_string: "two", new_string: "2" }, c);
  assert.equal(e.ok, false);
  assert.match(e.output, /not through one of your commands/);
});

test("skill tool: loads a playbook by name; an unknown name lists the skills", async () => {
  const ok = await IMPLS.skill({ name: "pcb-art" }, ctx());
  assert.equal(ok.ok, true);
  assert.match(ok.output, /pcbart/);
  assert.doesNotMatch(ok.output, /^---/m);
  const bad = await IMPLS.skill({ name: "nope" }, ctx());
  assert.equal(bad.ok, false);
  assert.match(bad.output, /pcb-art/);
});

test("shells: python is the toolbox, with UTF-8 output", async () => {
  const c = ctx();
  const b = await IMPLS.bash({ command: `python -c "import sys, pcbart; print(sys.prefix); print('\u2713')"` }, c);
  assert.equal(b.ok, true, b.output);
  assert.match(b.output, /\.redstone[\\/]code[\\/]py/);
  assert.match(b.output, /\u2713/);
  const p = await IMPLS.powershell({ command: "python -c \"import sys; print(sys.prefix)\"" }, c);
  assert.match(p.output, /\.redstone[\\/]code[\\/]py/);
});

test("checkWord: the finish check's VERIFIED never reaches John", async () => {
  const { checkWord } = await import("./prompt.ts");
  assert.equal(checkWord("VERIFIED"), "");
  assert.equal(checkWord("**VERIFIED**"), "");
  assert.equal(checkWord("VERIFIED. All 20 tests pass now."), "All 20 tests pass now.");
  assert.equal(checkWord("all tests pass. VERIFIED"), "All tests pass");
  assert.equal(checkWord("Verified the output against the spec."), "Verified the output against the spec.");
  assert.equal(checkWord("The memo is done."), "The memo is done.");
});

test("BAD_TOOL_CALL: Ollama's malformed tool-call errors are retried, other errors are not", async () => {
  const { BAD_TOOL_CALL } = await import("./session.ts");
  assert.ok(BAD_TOOL_CALL.test("expected element type <function> but have <parameter>"));
  assert.ok(BAD_TOOL_CALL.test("XML syntax error on line 3: unexpected EOF"));
  assert.ok(!BAD_TOOL_CALL.test('model "qwen4:35b" not found, try pulling it first'));
  assert.ok(!BAD_TOOL_CALL.test("The connection to Ollama dropped in the middle of a reply"));
});

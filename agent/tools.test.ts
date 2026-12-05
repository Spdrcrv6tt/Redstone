// Tool tests: node --test agent/tools.test.ts
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { blockedCommand, blockedPath } from "./guard.ts";
import { clip, IMPLS, type ToolContext, type Todo } from "./tools.ts";

const dir = mkdtempSync(path.join(os.tmpdir(), "rc-tools-"));
after(() => rmSync(dir, { recursive: true, force: true }));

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

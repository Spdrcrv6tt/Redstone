// Context manager tests: node --test agent/context.test.ts
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { clearOld, estimate, fit, htmlToText, outline, recentSteps, Spill, transcript, wire, type Msg } from "./context.ts";

const dir = mkdtempSync(path.join(os.tmpdir(), "rc-ctx-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const spill = new Spill(path.join(dir, "out"));
const save = (l: string, t: string) => spill.save(l, t);

function session(steps: number): Msg[] {
  const h: Msg[] = [{ role: "system", content: "system prompt" }, { role: "user", content: "[Working folder: C:\\x]\ndo the thing" }];
  for (let i = 0; i < steps; i++) {
    h.push({ role: "assistant", content: "", thinking: "t".repeat(3000), tool_calls: [{ function: { name: "write", arguments: { path: `C:\\x\\f${i}.ts`, content: "x".repeat(5000) } } }] });
    h.push({ role: "tool", tool_name: "bash", content: `result ${i} ` + "r".repeat(4000) });
  }
  return h;
}

test("clearing keeps the newest results, points old ones at their files, shrinks old big arguments, drops reasoning", () => {
  const h = session(12);
  const before = estimate(h);
  const r = clearOld(h, save, 5);
  const after = estimate(h);
  assert.equal(r.results, 7);
  assert.ok(after < before * 0.4, `${before} -> ${after}`);
  const tools = h.filter((m) => m.role === "tool");
  for (const m of tools.slice(0, 7)) {
    assert.match(m.content, /cleared from your context\. Full text: .+\.txt\]$/);
    assert.ok(existsSync(m.file!));
    assert.match(readFileSync(m.file!, "utf8"), /^result \d+ r{4000}$/);
  }
  for (const m of tools.slice(7)) assert.match(m.content, /^result \d+ r+$/);
  const asks = h.filter((m) => m.role === "assistant");
  const firstArgs = asks[0].tool_calls![0].function.arguments as Record<string, string>;
  assert.match(firstArgs.content, /5,000 characters, cleared from your context; it's in C:\\x\\f0\.ts/);
  const lastArgs = asks[asks.length - 1].tool_calls![0].function.arguments as Record<string, string>;
  assert.equal(lastArgs.content.length, 5000);
  assert.ok(h.every((m) => !m.thinking));
  // A second pass has nothing left to free (no needless re-read of the context).
  assert.equal(clearOld(h, save, 5).freedChars, 0);
});

test("only the newest image stays", () => {
  const h: Msg[] = [
    { role: "system", content: "s" },
    { role: "user", content: "[Image from screenshot]", images: ["a"] },
    { role: "user", content: "[Image from screenshot]", images: ["b"] },
  ];
  clearOld(h, save, 5);
  assert.equal(h[1].images, undefined);
  assert.match(h[1].content, /image removed/);
  assert.deepEqual(h[2].images, ["b"]);
});

test("what Ollama gets has no reasoning and none of our own fields", () => {
  const w = wire([{ role: "tool", tool_name: "read", content: "x", cleared: true, file: "f", thinking: "t" }]);
  assert.deepEqual(w, [{ role: "tool", content: "x", tool_name: "read" }]);
});

test("recentSteps keeps whole steps from the end and never starts with an orphan result", () => {
  const steps: Msg[] = [
    { role: "tool", tool_name: "bash", content: "orphan" },
    { role: "assistant", content: "", tool_calls: [{ function: { name: "bash", arguments: {} } }] },
    { role: "tool", tool_name: "bash", content: "a".repeat(400) },
    { role: "assistant", content: "", tool_calls: [{ function: { name: "bash", arguments: {} } }] },
    { role: "tool", tool_name: "bash", content: "b".repeat(400) },
  ];
  const kept = recentSteps(steps, 10_000);
  assert.equal(kept[0].role, "assistant");
  assert.equal(kept.length, 4);
  const one = recentSteps(steps, 150);
  assert.equal(one.length, 2);
  assert.match(one[1].content, /^b+$/);
});

test("fit keeps the start and the end at line breaks and names the file", () => {
  const text = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n");
  const out = fit(text, 2000, save, "t");
  assert.ok(out.length < 2400);
  assert.match(out, /^line 0\n/);
  assert.match(out, /line 4999$/);
  const file = out.match(/are in (.+?\.txt);/)![1];
  assert.equal(readFileSync(file, "utf8"), text);
  assert.equal(fit("short", 2000, save, "t"), "short");
});

test("outline finds declarations in code and headings in Markdown", () => {
  const code = ["import x from 'y';", "export async function load(a) {", "  if (a) {", "}", "class Store {", "def helper(x):", "const run = async () => {"];
  assert.deepEqual(outline(code, 0).map((l) => l.split(":")[0]), ["2", "5", "6", "7"]);
  const md = ["# Title", "text", "## Part one", "more", "## Part two"];
  assert.deepEqual(outline(md, 0), ["1: # Title", "3: ## Part one", "5: ## Part two"]);
});

test("web pages come back as their main text", () => {
  const html = `<html><head><script>var x=1</script><style>.a{}</style></head><body><nav>Home | About | Login</nav>
  <main><h1>Scrap prices</h1><p>Copper #1 is $3.10/lb.</p><ul><li>Aluminum cans $0.45</li><li>Brass $2.05</li></ul>${"<p>more text here</p>".repeat(100)}</main>
  <footer>Copyright 2026</footer></body></html>`;
  const t = htmlToText(html);
  assert.match(t, /^# Scrap prices\nCopper #1 is \$3\.10\/lb\./);
  assert.match(t, /- Aluminum cans \$0\.45/);
  assert.doesNotMatch(t, /Login|Copyright|var x/);
});

test("transcript is readable and keeps where full results are", () => {
  const h = session(1);
  clearOld(h, save, 0);
  const t = transcript(h);
  assert.match(t, /## John \(or the agent host\)\n\[Working folder/);
  assert.match(t, /### Tool call: write/);
  assert.match(t, /### Result of bash \(full text: .+\.txt\)/);
});

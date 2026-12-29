// Checks for src/server/openai-compat.ts (Redstone's requests to OpenAI-style providers and their streams back).
// Run: node --test scripts/openai-compat-test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { effortFor, providerError, sseData, StreamTranslator, toChatRequest, toOpenAIMessages, type RemoteModel } from "../src/server/openai-compat.ts";

const glm: RemoteModel = {
  name: "glm-5.4:bedrock",
  id: "us.zai.glm-5.4",
  maxOutput: 32768,
  capabilities: ["completion", "tools", "thinking", "vision"],
  thinkLevels: ["low", "high", "max"],
  thinkDefault: "high",
  effort: { low: "low", medium: "high", high: "high", xhigh: "highest", max: "highest", on: "high", off: "low" },
};

test("think levels map to the provider's reasoning effort", () => {
  assert.equal(effortFor(glm, "max"), "highest");
  assert.equal(effortFor(glm, false), "low");
  assert.equal(effortFor(glm, true), "high");
  assert.equal(effortFor(glm, undefined), "high");
  assert.equal(effortFor({ ...glm, capabilities: ["completion"] }, "max"), undefined);
});

test("tool calls get IDs and their results take them in order", () => {
  const out = toOpenAIMessages([
    { role: "system", content: "Be brief." },
    { role: "user", content: "Draw it" },
    {
      role: "assistant",
      content: "",
      tool_calls: [
        { function: { name: "run_python", arguments: { code: "print(1)" } } },
        { function: { name: "web_search", arguments: '{"query":"x"}' } },
      ],
    },
    { role: "tool", tool_name: "web_search", content: "results" },
    { role: "tool", tool_name: "run_python", content: "1" },
    { role: "assistant", content: "Done." },
  ]);
  assert.deepEqual(out[2], {
    role: "assistant",
    content: null,
    tool_calls: [
      { id: "call_1", type: "function", function: { name: "run_python", arguments: '{"code":"print(1)"}' } },
      { id: "call_2", type: "function", function: { name: "web_search", arguments: '{"query":"x"}' } },
    ],
  });
  assert.deepEqual(out[3], { role: "tool", tool_call_id: "call_2", content: "results" });
  assert.deepEqual(out[4], { role: "tool", tool_call_id: "call_1", content: "1" });
  assert.deepEqual(out[5], { role: "assistant", content: "Done." });
});

test("a call with no result gets an empty one; a result with no call becomes a note", () => {
  const out = toOpenAIMessages([
    { role: "assistant", content: "Let me look.", tool_calls: [{ function: { name: "web_search", arguments: {} } }] },
    { role: "user", content: "Never mind" },
    { role: "tool", tool_name: "remember", content: "saved" },
  ]);
  assert.deepEqual(out[1], { role: "tool", tool_call_id: "call_1", content: "(no result)" });
  assert.deepEqual(out[2], { role: "user", content: "Never mind" });
  assert.deepEqual(out[3], { role: "user", content: "[Result of remember]\nsaved" });
});

test("images become data URLs beside the text", () => {
  const [m] = toOpenAIMessages([{ role: "user", content: "What is this?", images: ["/9j/4AAQ", "iVBORw0KGgo"] }]);
  assert.deepEqual(m.content, [
    { type: "text", text: "What is this?" },
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/4AAQ" } },
    { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo" } },
  ]);
});

test("an Ollama body becomes a streaming Chat Completions request", () => {
  const req = toChatRequest(
    { model: "glm-5.4:bedrock", messages: [{ role: "user", content: "Hi" }], keep_alive: "30m", think: "max", options: { num_predict: 300, num_ctx: 65536, temperature: 0, stop: ["\n"] }, tools: [{ type: "function", function: { name: "t" } }] },
    glm
  );
  assert.deepEqual(req, {
    model: "us.zai.glm-5.4",
    messages: [{ role: "user", content: "Hi" }],
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: 300,
    temperature: 0,
    stop: ["\n"],
    tools: [{ type: "function", function: { name: "t" } }],
    reasoning_effort: "highest",
  });
  assert.equal(toChatRequest({ messages: [], options: { num_predict: 99999 } }, glm).max_tokens, 32768);
  const forced = { type: "function", function: { name: "run_python" } };
  assert.deepEqual(toChatRequest({ messages: [], tools: [{ type: "function", function: { name: "run_python" } }], tool_choice: forced }, glm).tool_choice, forced);
  assert.equal(toChatRequest({ messages: [], tool_choice: forced }, glm).tool_choice, undefined);
});

test("a stream of reasoning, text and pieces of tool calls comes back in Ollama's shape", () => {
  const lines = [
    ": OPENROUTER PROCESSING",
    'data: {"choices":[{"delta":{"role":"assistant","reasoning_content":"Plan: draw."}}]}',
    'data: {"choices":[{"delta":{"content":"Drawing it now."}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"x","type":"function","function":{"name":"run_python","arguments":"{\\"co"}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"de\\": \\"print(2)\\"}"}}]}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":45}}',
    "data: [DONE]",
  ];
  const t = new StreamTranslator(0);
  const chunks = sseData(lines).flatMap((d, i) => t.push(JSON.parse(d), 100 + i));
  assert.deepEqual(chunks, [
    { message: { role: "assistant", thinking: "Plan: draw." }, done: false },
    { message: { role: "assistant", content: "Drawing it now." }, done: false },
  ]);
  const end = t.end(1100);
  assert.deepEqual(end.message?.tool_calls, [{ function: { name: "run_python", arguments: { code: "print(2)" } } }]);
  assert.equal(end.done, true);
  assert.equal(end.done_reason, "stop");
  assert.equal(end.prompt_eval_count, 1200);
  assert.equal(end.eval_count, 45);
  assert.equal(end.eval_duration, 1000 * 1e6);
});

test("errors in the stream and in the response body read as plain messages", () => {
  assert.throws(() => new StreamTranslator().push({ error: { message: "Rate limit" } }), /Rate limit/);
  assert.equal(providerError('{"message":"You don\'t have access to the model with the specified model ID."}', 403), "You don't have access to the model with the specified model ID.");
  assert.equal(providerError('{"error":{"message":"bad key"}}', 401), "bad key");
  assert.equal(providerError("", 502), "The model service answered 502.");
  assert.equal(providerError('[{"error":{"code":403,"message":"Access requires an eligible paid billing account.","status":"PERMISSION_DENIED"}}]', 403), "Access requires an eligible paid billing account.");
});

test("Gemini's think level goes in thinking_config, and its marked reasoning reads as thinking", () => {
  const gemini: RemoteModel = { name: "gemini-3.8-flash:vertex", id: "google/gemini-3.8-flash", capabilities: ["thinking"], thinkDefault: "medium", thinkingStyle: "google" };
  const req = toChatRequest({ messages: [] }, gemini);
  assert.equal(req.reasoning_effort, undefined);
  assert.deepEqual(req.extra_body, { google: { thinking_config: { include_thoughts: true, thinking_level: "medium" } } });
  const t = new StreamTranslator(0);
  assert.deepEqual(t.push({ choices: [{ delta: { content: "**Adding** 2 h then 35 min.", extra_content: { google: { thought: true } } } }] }), [{ message: { role: "assistant", thinking: "**Adding** 2 h then 35 min." }, done: false }]);
  assert.deepEqual(t.push({ choices: [{ delta: { content: "6:15 pm.", extra_content: { google: { thought_signature: "c2ln" } } } }] }), [{ message: { role: "assistant", content: "6:15 pm." }, done: false }]);
});

test("a Gemini thought signature on a call goes back with it", () => {
  const sig = { google: { thought_signature: "c2lnbmF0dXJl" } };
  const t = new StreamTranslator(0);
  t.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: "g1", type: "function", function: { name: "web_search", arguments: '{"query":"x"}' }, extra_content: sig }] } }] });
  const end = t.end(10);
  assert.deepEqual(end.message?.tool_calls, [{ function: { name: "web_search", arguments: { query: "x" } }, extra_content: sig }]);
  const out = toOpenAIMessages([{ role: "assistant", content: "", tool_calls: end.message!.tool_calls }, { role: "tool", tool_name: "web_search", content: "r" }]);
  assert.deepEqual(out[0].tool_calls, [{ id: "call_1", type: "function", function: { name: "web_search", arguments: '{"query":"x"}' }, extra_content: sig }]);
});

test("every online model in config/models.json is complete, and Venice's requests leave out its own system prompt", () => {
  const file = new URL("../config/models.json", import.meta.url);
  const { providers } = JSON.parse(readFileSync(file, "utf8")) as { providers: { id: string; label: string; baseUrl: string; keyFile?: string; models: RemoteModel[] }[] };
  const names = providers.flatMap((p) => p.models.map((m) => m.name));
  assert.equal(new Set(names).size, names.length, "two models share a name");
  for (const p of providers) {
    assert.ok(p.label && p.baseUrl.startsWith("https://") && p.keyFile, p.id);
    for (const m of p.models) {
      assert.ok(m.name.endsWith(`:${p.id}`) && m.id && m.contextLength && m.maxOutput, m.name);
      // Every level the menu offers, and thinking on or off, has to come out as something the provider was given.
      for (const l of m.thinkLevels ?? []) if (typeof l === "string") assert.ok(m.effort?.[l], `${m.name} ${l}`);
    }
  }
  const venice = providers.find((p) => p.id === "venice")!;
  for (const m of venice.models) {
    const req = toChatRequest({ messages: [{ role: "user", content: "Hi" }], think: m.thinkDefault ?? undefined }, m);
    assert.deepEqual(req.venice_parameters, { include_venice_system_prompt: false });
    assert.equal("reasoning_effort" in req, Boolean(m.effort), m.name);
  }
});

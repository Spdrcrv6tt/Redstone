import "server-only";
import { spokenVoice, voice } from "./voice";
import { config } from "./config";
import { chatStream, getModel, type OllamaMessage, type OllamaToolCall } from "./ollama";
import { formatRun, runPython } from "./runner";
import { imageSearch, readPage, webSearch } from "./web";
import type {
  ChatEvent,
  ChatRequest,
  DebugInfo,
  ImageAspect,
  ImageQuality,
  ModelInfo,
  Source,
  ThinkLevel,
} from "@/lib/types";

type Emit = (event: ChatEvent) => void;

const ASPECTS: ImageAspect[] = ["square", "portrait", "landscape", "wide", "ultrawide"];

const TOOL_DEFS = {
  web_search: {
    type: "function",
    function: {
      name: "web_search",
      description:
        "Search the web. Use for current events, prices, release notes, library or API documentation for specific versions, and any fact you are not sure of.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query, written the way a person would type it into a search engine." },
          count: { type: "integer", description: "Number of results, 1 to 10. Default 6." },
        },
        required: ["query"],
      },
    },
  },
  read_page: {
    type: "function",
    function: {
      name: "read_page",
      description: "Read the text of a web page. Use when the user gives a URL, or when a search result needs more detail than its snippet.",
      parameters: {
        type: "object",
        properties: { url: { type: "string", description: "Full http(s) URL." } },
        required: ["url"],
      },
    },
  },
  image_search: {
    type: "function",
    function: {
      name: "image_search",
      description: "Find real photos on the web of a place, product, person or thing so the user can see it. Not for creating new images.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
    },
  },
  run_python: {
    type: "function",
    function: {
      name: "run_python",
      description:
        "Run a Python 3 script in an isolated sandbox and return what it prints. Use it to check anything where one slip would change the answer: arithmetic past a single step, counting, probability and combinatorics, dates, small logic puzzles, and what a piece of code prints. No internet, no access to the user's files, 10-second limit, and every call starts fresh, so put everything in one script. Standard library plus numpy and sympy. Only printed output comes back, so print every value you need.",
      parameters: {
        type: "object",
        properties: {
          code: { type: "string", description: "Complete Python 3 script to run." },
        },
        required: ["code"],
      },
    },
  },
  generate_image: {
    type: "function",
    function: {
      name: "generate_image",
      description:
        "Create a new image with the local image model. Use when the user asks you to make, draw, render, design or generate a picture.",
      parameters: {
        type: "object",
        properties: {
          prompt: {
            type: "string",
            description:
              "Detailed visual description: subject, setting, composition, lighting, lens or art style, colour palette. Plain prose, no lists.",
          },
          negative_prompt: { type: "string", description: "Things to keep out of the image. Optional." },
          aspect: { type: "string", enum: ASPECTS, description: "Frame shape. Default square." },
          quality: {
            type: "string",
            enum: ["photo", "fast"],
            description: "photo = most realistic, about 2 minutes. fast = polished, about 1 minute. Default photo.",
          },
        },
        required: ["prompt"],
      },
    },
  },
} as const;

export type ToolName = keyof typeof TOOL_DEFS;

function systemPrompt(req: ChatRequest, model: ModelInfo | undefined, tools: ToolName[], preSearch: Source[] | null): string {
  const today = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const lines = [
    `You are Redstone, a private assistant running on the user's own computer through Ollama (model: ${req.model}).`,
    `Today is ${today}.`,
    req.displayName?.trim() ? `The user's name is ${req.displayName.trim()}.` : "",
    "",
    voice(),
    ...(req.spoken ? ["", spokenVoice()] : []),
  ];
  if (tools.length) {
    lines.push("", "Tools:");
    if (tools.includes("web_search"))
      lines.push(
        "- web_search: search before answering anything that may have changed since your training data, and for exact versions, APIs, prices, schedules or news. Search again with a better query if results are weak.",
        req.spoken
          ? "- When a fact comes from a search, name the source in passing (\"according to Reuters\"), never as a bracketed number. Never invent a source."
          : "- Cite web facts inline with the bracketed number of the result you used, like [2]. Numbers continue across searches in the same reply. Never invent a source."
      );
    if (tools.includes("read_page")) lines.push("- read_page: open a URL the user gives you, or a result whose snippet is too thin.");
    if (tools.includes("image_search")) lines.push("- image_search: show real photos when the user wants to see what something looks like.");
    if (tools.includes("generate_image"))
      lines.push(
        "- generate_image: when asked to create an image, call it once with a rich, specific prompt. It renders after your reply, so describe in one or two sentences what you asked for and do not claim to see the result."
      );
    if (tools.includes("run_python"))
      lines.push(
        "",
        "You can run Python with the run_python tool. Use it instead of working things out in your head when:",
        "- the question asks what code prints or returns: run that exact code;",
        "- the answer needs arithmetic beyond one simple step, counting, probability, or solving a small logic puzzle: compute it, or brute-force it when the space is small;",
        "- you've worked something out by hand and a short script could check it.",
        "If the result disagrees with your reasoning, figure out why before answering; usually the tool is right. Don't use it for conversation, opinions, or facts you'd have to look up."
      );
  }
  if (preSearch?.length) {
    lines.push("", "Web results for the user's latest message (cite them as [n]):", formatSources(preSearch, 0));
  }
  if (model && !model.capabilities.includes("vision")) {
    lines.push("", "You cannot see images. If the user attaches one, say so.");
  }
  if (req.systemPrompt?.trim()) lines.push("", "Instructions from the user's settings:", req.systemPrompt.trim());
  return lines.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
}

function formatSources(sources: Source[], offset: number): string {
  return sources.map((s, i) => `[${offset + i + 1}] ${s.title}\n${s.url}\n${s.snippet}`).join("\n\n");
}

/** Rough token estimate: 1 token per ~3.3 characters, plus a flat cost per image. */
function estimateTokens(m: OllamaMessage): number {
  return Math.ceil((m.content.length + (m.thinking?.length ?? 0)) / 3.3) + (m.images?.length ?? 0) * 800 + 8;
}

function fitToContext(system: string, history: OllamaMessage[], ctx: number, toolSchemaTokens: number) {
  const reserve = Math.min(16_384, Math.max(2048, Math.floor(ctx * 0.25)));
  const budget = ctx - reserve - toolSchemaTokens - Math.ceil(system.length / 3.3);
  const kept = [...history];
  let total = kept.reduce((n, m) => n + estimateTokens(m), 0);
  let trimmed = 0;
  // Drop the oldest messages first, but always keep the latest user message.
  while (total > budget && kept.length > 1) {
    total -= estimateTokens(kept.shift()!);
    trimmed++;
  }
  // A conversation must start with a user turn.
  while (kept.length > 1 && kept[0].role !== "user") {
    total -= estimateTokens(kept.shift()!);
    trimmed++;
  }
  return { kept, trimmed, estimated: total + Math.ceil(system.length / 3.3) + toolSchemaTokens };
}

function parseArgs(call: OllamaToolCall): Record<string, unknown> {
  const a = call.function.arguments;
  if (typeof a === "string") {
    try {
      return JSON.parse(a) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return a ?? {};
}

const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");
let toolSeq = 0;

export function toolsFor(req: ChatRequest, model: ModelInfo): ToolName[] {
  const canTools = model.capabilities.includes("tools");
  const tools: ToolName[] = [];
  if (canTools && req.searchMode !== "off") tools.push("web_search", "read_page", "image_search");
  if (canTools && req.pythonTool !== false) tools.push("run_python");
  if (canTools && req.imageTool) tools.push("generate_image");
  return tools;
}

export function toolDefs(tools: ToolName[]) {
  return tools.map((t) => TOOL_DEFS[t]);
}

/**
 * The system prompt, trimmed history and Ollama options for a reply. Live voice builds its turn checks
 * from the same prompt, so Ollama can reuse the cached conversation prefix for them and for the reply.
 */
export function preparePrompt(req: ChatRequest, model: ModelInfo, tools: ToolName[], preSearch: Source[] | null) {
  const system = systemPrompt(req, model, tools, preSearch);
  const ctx = req.numCtx || model.contextLength || 8192;
  const history: OllamaMessage[] = req.messages.map((m) => ({
    role: m.role,
    content: m.content,
    ...(m.images?.length && model.capabilities.includes("vision") ? { images: m.images } : {}),
  }));
  const fit = fitToContext(system, history, ctx, tools.length * 120);
  const messages: OllamaMessage[] = [{ role: "system", content: system }, ...fit.kept];
  const think: ThinkLevel | undefined =
    model.capabilities.includes("thinking") && req.think !== undefined ? req.think : undefined;
  const options: Record<string, unknown> = { num_predict: 32_768 };
  if (typeof req.temperature === "number") options.temperature = req.temperature;
  if (req.numCtx) options.num_ctx = req.numCtx;
  return { system, ctx, fit, messages, think, options };
}

export async function runChat(req: ChatRequest, emit: Emit, signal: AbortSignal): Promise<void> {
  const started = Date.now();
  const model = await getModel(req.model);
  if (!model) throw new Error(`The model "${req.model}" isn't installed in Ollama.`);

  const tools = toolsFor(req, model);

  const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
  let preSearch: Source[] | null = null;
  if (req.searchMode === "always" && lastUser?.content.trim()) {
    const id = `t${++toolSeq}`;
    const query = lastUser.content.trim().slice(0, 300);
    emit({ t: "tool_start", id, name: "web_search", label: query });
    try {
      preSearch = await webSearch(query, 6, signal);
      emit({ t: "tool_end", id, ok: true, sources: preSearch, offset: 0 });
    } catch (e) {
      emit({ t: "tool_end", id, ok: false, error: (e as Error).message });
    }
  }

  const { system, ctx, fit, messages, think, options } = preparePrompt(req, model, tools, preSearch);

  const debug: DebugInfo = {
    model: req.model,
    options,
    think,
    tools,
    systemPrompt: system,
    messageCount: messages.length,
    trimmedMessages: fit.trimmed,
    estimatedPromptTokens: fit.estimated,
    steps: [],
  };

  const sources: Source[] = preSearch ? [...preSearch] : [];
  let firstTokenMs: number | undefined;
  let imageJobs = 0;
  let last: { prompt?: number; output?: number; evalNs?: number; reason?: string } = {};

  for (let step = 0; step <= config.maxToolSteps; step++) {
    const stepStart = Date.now();
    const finalStep = step === config.maxToolSteps;
    const body: Record<string, unknown> = {
      model: req.model,
      messages,
      keep_alive: config.keepAlive,
      options,
      ...(think !== undefined ? { think } : {}),
      ...(tools.length && !finalStep ? { tools: toolDefs(tools) } : {}),
    };

    let content = "";
    let thinking = "";
    const calls: OllamaToolCall[] = [];
    for await (const chunk of chatStream(body, signal)) {
      const m = chunk.message;
      if (m?.thinking) {
        firstTokenMs ??= Date.now() - started;
        thinking += m.thinking;
        emit({ t: "thinking", d: m.thinking });
      }
      if (m?.content) {
        firstTokenMs ??= Date.now() - started;
        content += m.content;
        emit({ t: "content", d: m.content });
      }
      if (m?.tool_calls?.length) calls.push(...m.tool_calls);
      if (chunk.done) {
        last = { prompt: chunk.prompt_eval_count, output: chunk.eval_count, evalNs: chunk.eval_duration, reason: chunk.done_reason };
      }
    }
    debug.steps.push({ step, toolCalls: calls.map((c) => c.function.name), ms: Date.now() - stepStart });
    if (!calls.length) break;

    messages.push({ role: "assistant", content, ...(thinking ? { thinking } : {}), tool_calls: calls });
    if (content && !content.endsWith("\n")) emit({ t: "content", d: "\n\n" });

    const results = await Promise.all(
      calls.map(async (call) => {
        const name = call.function.name as ToolName;
        const args = parseArgs(call);
        const id = `t${++toolSeq}`;
        try {
          return { name, content: await runTool(name, args, id, sources, emit, signal, () => ++imageJobs) };
        } catch (e) {
          const message = (e as Error).message;
          emit({ t: "tool_end", id, ok: false, error: message });
          return { name, content: `Error: ${message}` };
        }
      })
    );
    for (const r of results) messages.push({ role: "tool", tool_name: r.name, content: r.content });
  }

  if (req.debug) emit({ t: "debug", data: debug });
  emit({
    t: "done",
    stats: {
      promptTokens: last.prompt,
      outputTokens: last.output,
      tokensPerSecond: last.output && last.evalNs ? +(last.output / (last.evalNs / 1e9)).toFixed(1) : undefined,
      firstTokenMs,
      totalMs: Date.now() - started,
      doneReason: last.reason,
      contextLength: ctx,
      trimmedMessages: fit.trimmed || undefined,
    },
  });
}

async function runTool(
  name: ToolName,
  args: Record<string, unknown>,
  id: string,
  sources: Source[],
  emit: Emit,
  signal: AbortSignal,
  nextImageJob: () => number
): Promise<string> {
  switch (name) {
    case "web_search": {
      const query = str(args.query, 300);
      if (!query) throw new Error("web_search needs a query.");
      emit({ t: "tool_start", id, name, label: query });
      const count = Math.min(Math.max(Number(args.count) || 6, 1), 10);
      const found = await webSearch(query, count, signal);
      const offset = sources.length;
      sources.push(...found);
      emit({ t: "tool_end", id, ok: true, sources: found, offset });
      return found.length ? formatSources(found, offset) : "No results. Try a different query.";
    }
    case "read_page": {
      const url = str(args.url, 2000);
      if (!url) throw new Error("read_page needs a url.");
      emit({ t: "tool_start", id, name, label: url });
      const page = await readPage(url, signal);
      const source = { title: page.title, url: page.url, snippet: page.text.slice(0, 280) };
      const offset = sources.length;
      sources.push(source);
      emit({ t: "tool_end", id, ok: true, sources: [source], offset });
      return `[${offset + 1}] ${page.title}\n${page.url}\n\n${page.text}${page.truncated ? "\n\n[Page truncated]" : ""}`;
    }
    case "image_search": {
      const query = str(args.query, 300);
      if (!query) throw new Error("image_search needs a query.");
      emit({ t: "tool_start", id, name, label: query });
      const images = (await imageSearch(query, 8, signal)).slice(0, 6);
      emit({ t: "tool_end", id, ok: true, images });
      return images.length
        ? `Found ${images.length} images; they are shown to the user above your reply:\n${images.map((im, i) => `${i + 1}. ${im.title}`).join("\n")}`
        : "No images found.";
    }
    case "run_python": {
      const code = typeof args.code === "string" ? args.code : "";
      if (!code.trim()) throw new Error("run_python needs code.");
      const firstLine = code.split("\n").find((l) => l.trim())?.trim() ?? "";
      emit({ t: "tool_start", id, name, label: firstLine.slice(0, 120), code: code.slice(0, 60_000) });
      let run;
      try {
        run = await runPython(code, signal);
      } catch (e) {
        if (signal.aborted) throw e;
        // The turn goes on: the model reads the error and answers without the tool.
        const message = (e as Error).message;
        emit({ t: "tool_end", id, ok: false, error: message });
        return `Error: ${message}`;
      }
      // A script that fails still ran: the exit code and timeout show as a badge, not as a failed tool.
      emit({ t: "tool_end", id, ok: true, run });
      return formatRun(run);
    }
    case "generate_image": {
      const prompt = str(args.prompt, 3000);
      if (!prompt) throw new Error("generate_image needs a prompt.");
      if (nextImageJob() > 2) return "Already queued two images this turn. Don't queue more.";
      const aspect = ASPECTS.includes(args.aspect as ImageAspect) ? (args.aspect as ImageAspect) : "square";
      const quality: ImageQuality = args.quality === "fast" ? "fast" : "photo";
      const negativePrompt = str(args.negative_prompt, 1000) || undefined;
      emit({ t: "image_job", id, spec: { prompt, negativePrompt, aspect, quality } });
      return "Queued. The image will render below your reply in one to two minutes. Tell the user briefly what you asked for.";
    }
  }
}

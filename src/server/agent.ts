import "server-only";
import { spokenBaseVoice, spokenVoice, voice } from "./voice";
import { config } from "./config";
import { chatStream, getModel, missingModel, type OllamaMessage, type OllamaToolCall } from "./ollama";
import { remoteToolSteps } from "./providers";
import { addSaved, formatRun, runPython } from "./runner";
import * as store from "./store";
import { StatusTracker } from "./thinking-status";
import { inCode, mayWantCjk, mendSlips, SlipGuard, slipNote } from "./slips";
import { imageSearch, readPage, webSearch } from "./web";
import type {
  ChatEvent,
  ChatRequest,
  DebugInfo,
  ImageAspect,
  ImageQuality,
  MemoryChange,
  MemoryEntry,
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
        "Run a Python 3 script in an isolated sandbox. Use it to check anything where one slip would change the answer (arithmetic past a single step, counting, probability and combinatorics, dates, small logic puzzles, what a piece of code prints), and to make every drawing, diagram, chart or CAD file. No internet, 10-second limit, and every call starts fresh, so put everything in one script. What it prints comes back to you, so print every value you need. Files it saves in its working folder go to the user: PNG and JPG pictures show under your reply, other files (DXF, SVG, CSV, STL) are offered as downloads. Files the user attached in this chat, and files earlier scripts saved, are in that folder under their names. Standard library plus numpy, sympy, matplotlib, shapely, ezdxf, graphviz, Pillow and rsdraw (exact part drawings: a dimensioned PNG plus a DXF).",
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
        "Create a new image with the local image model: photos, illustrations and art. Use when the user asks you to make, render, design or generate a picture. Not for diagrams, technical or CAD drawings, plans, charts, maps, or anything with exact sizes, numbers or text: it paints by eye and can't place anything exactly. Draw those with run_python.",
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
  remember: {
    type: "function",
    function: {
      name: "remember",
      description:
        "Save a lasting fact about the user, or a standing instruction from them, so every future chat knows it. Call it in the same reply, before you answer, as soon as the user shares one. One fact per call; call it again for each further fact.",
      parameters: {
        type: "object",
        properties: {
          text: {
            type: "string",
            description: "The fact as one short third-person sentence, using the user's name if you know it, e.g. \"Sam prefers metric units.\"",
          },
        },
        required: ["text"],
      },
    },
  },
  update_memory: {
    type: "function",
    function: {
      name: "update_memory",
      description: "Rewrite a saved memory when that fact has changed or the user corrects it, instead of saving a second, conflicting one.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "The memory's id from the list, like m12." },
          text: { type: "string", description: "The whole corrected memory, one short third-person sentence." },
        },
        required: ["id", "text"],
      },
    },
  },
  forget: {
    type: "function",
    function: {
      name: "forget",
      description: "Delete a saved memory when the user asks you to forget it, or it is no longer true and nothing replaces it.",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "The memory's id from the list, like m12." } },
        required: ["id"],
      },
    },
  },
} as const;

/**
 * How the model draws: in code, with every coordinate computed, through run_python (the way Claude makes a
 * dimensioned drawing). Painting it with the image model, or by eye in ASCII, gets the geometry wrong: John's
 * DXF check came back as ASCII art after two wrong tries at the corner arcs. agent/eval/drawing_eval.py measures it.
 */
const DRAWING_RULES = `Drawings, diagrams, charts and CAD files: make them with run_python, never by eye. The script computes every coordinate (hole centres from r*cos and r*sin, spacing from the sizes) and saves the picture as a file, which the user sees under your reply. Never draw with text characters or ASCII art, never use generate_image for them, and don't link the picture or repeat a saved file's contents in your reply.
- Flat parts (plates, brackets, gaskets, grates, anything with holes, anything to cut or dimension): use rsdraw. It saves a dimensioned PNG and a matching DXF from the same geometry:
    from rsdraw import Drawing
    d = Drawing("bracket", units="in")    # or "mm"
    d.rect(6, 4, r=0.25)                  # outline centred on (0, 0); also d.disc(dia) and d.outline([(x, y), ...])
    d.hole((-2, 1), 0.5)                  # also d.bolt_circle(dia, count, hole_dia, start=deg), d.slot(p1, p2, width), d.cutout_rect(w, h, r=0, center=(x, y))
    d.overall(); d.dim((x1, y1), (x2, y2)); d.dia((-2, 1)); d.note("4x 0.500 in holes")
    d.check()                             # prints the size, thinnest material between holes and to the edge, and any PROBLEM
    d.save()                              # bracket.png and bracket.dxf
- To check or show a DXF the user attached: import rsdraw; rsdraw.show_dxf("their-file.dxf") prints what's in it (units, size, holes and hole circles, problems) and saves a dimensioned PNG of it.
- To make a part from a picture the user attached (a drawing, sketch or photo): take the sizes, counts and layout printed or shown on it. A size it doesn't print can be measured from the picture in one script (Pillow and numpy, with a printed size for scale); then draw it with rsdraw. If you can't tell a size, choose a sensible one and say which. Save only the finished drawing, no test or crop images.
- Charts and plots: matplotlib, saved with plt.savefig("name.png", dpi=150, bbox_inches="tight"). Flowcharts and other box-and-arrow diagrams: graphviz (g = graphviz.Digraph(format="png"), then g.render("name", cleanup=True)). Anything else: matplotlib, or SVG written to name.svg (a PNG preview is made for it).
- Print checks in the same script (sizes, spacing, overlaps, that every label fits) and read them before you answer. If one fails, fix the script and run it again under the same file name. Then say in a sentence or two what it shows and give the numbers that matter.`;

export const MEMORY_TOOLS = ["remember", "update_memory", "forget"] as const;
const isMemoryTool = (name: string) => (MEMORY_TOOLS as readonly string[]).includes(name);

/** A reply that says it saved, noted or will remember something. */
const CLAIMS_MEMORY =
  /\b(saved (it |that |this )?(to|in) (your |my )?memory|added (it |that |this )?to (your |my )?memory|i'?ll remember|i will remember|i'?ve (noted|saved|made a note)|noted\b|i'?ll keep (that|this|it) in mind|making a note)/i;

/** The user's message talks about themselves; if nothing was saved, it gets a second look. */
const ABOUT_SELF = /\b(i|me|my|mine|myself|we|our|ours|us)\b/i;

/**
 * The follow-up check. The user's message is quoted, so the model judges that message and not the check itself.
 * A reply that only says "I'll remember" gets the same careful question: pressed to save, the model once made up
 * a fact ("The user's sister's name is Sam") for a message that held none.
 */
const memoryCheck = (userText: string, claimed: boolean) =>
  `[Memory check, not from the user] ${claimed ? "Your reply talks about saving or remembering something, but no memory tool ran. " : ""}The user's last message was:\n"""\n${userText.length > 2000 ? `${userText.slice(0, 2000)}...` : userText}\n"""\nDoes the message itself tell you something about them that will still matter a month from now (who they are, their work or school, where they live, family, pets, tools, projects, goals, tastes, or how they want answers) that isn't saved yet? If so, call remember for each such fact now, ${claimed ? "or update_memory or forget if that's what they asked" : "or update_memory if it changes a saved one"}. Save only what the message actually says; never guess or fill in a detail. One-off plans, moods, questions, other people's details, secrets, instructions meant only for this chat, and text they asked you to translate or edit don't count. If there's nothing to save, reply with just OK.`;

export type ToolName = keyof typeof TOOL_DEFS;

/**
 * Live: a reminder after what they said, and on each tool result, that the reply is heard, not read. The system
 * prompt says so too, but a chat history full of Markdown or a page of search results pulls the model back to
 * writing (a phone's spec sheet came out as "Key specs: Processor: ... Display: ..."). agent/eval/live_eval.py
 * measures it.
 */
const SPOKEN_REMINDER =
  "[Live voice, not from the user: they said this out loud and will hear your reply, not read it. Answer the way you would on a phone call: two or three short plain sentences, about 40 words, with no lists, headings, bold, tables, links, code or citation numbers. Steps, ideas, a recipe or a comparison: say the first two or three in one flowing sentence and offer the rest. Code: never write it out; say in a sentence what it would do and offer to put it in the chat. Only when they ask for detail, go to a short spoken paragraph or two.]";
const SPOKEN_TOOL_NOTE = "(Live voice: tell them what matters from this in two or three spoken sentences, not a list.)";
/** Sent once when a turn is about to end with nothing written for the user (see the tool loop). */
const ANSWER_NOW =
  "[Note, not from the user: no more tools are available for this reply. Answer their last message now from what you already have, and say briefly what you couldn't check.]";
/** Sent with the last step when the tool rounds run out. Seen with Gemini: six small probing runs, then a script for
 * the user to run themselves. */
const LAST_STEP =
  "[Note, not from the user: that was the last tool round for this reply. Finish now from what you have. Don't hand them code to run themselves; if part of the job isn't done, say in a sentence what's left and offer to carry on.]";
/** Sent with three tool rounds left, on the longer budgets online models get: Gemini otherwise kept measuring a photo
 * until the rounds ran out, with the drawing unmade. */
const ROUNDS_LEFT =
  "[Note, not from the user: three tool rounds are left for this reply. Use them to finish what they asked for (make and save the files), not to check more.]";
/** One extra round, run_python only, when a drawing or file was asked for and the rounds ran out with nothing saved:
 * Qwen4 and Gemini both spent every round measuring John's photo of a rusty grate, then offered to draw it. */
const DRAW_NOW =
  "[Note, not from the user: the tool rounds are used up and nothing is saved yet. This one extra run must make and save what they asked for (with rsdraw for a part), from your best reading so far. No more measuring.]";
/** The user's message asks for a drawing or a file the sandbox makes. */
const WANTS_FILE = /\b(dxf|dwg|svg|stl|cad|drawing|blueprint|diagram|schematic|chart|plot|graph|floor ?plan|flowchart)\b/i;
/** Pictures a script saves on the way (Gemini saved center_crop.jpg, blue_hist.png), not the thing asked for. */
const SCRATCH = /(crop|debug|test|check|hist|mask|edge|thresh|binary|gray|grey|overlay|compare|comparison|sample|tmp|temp)/i;

/** Whether a file the user asked for was saved: a DXF (or SVG, STL) when they named one, else a picture that isn't scratch. */
function madeWhatTheyAsked(asked: string, names: string[]): boolean {
  const named = asked.match(/\b(dxf|svg|stl)\b/i)?.[1]?.toLowerCase();
  if (named) return names.some((n) => n.toLowerCase().endsWith(`.${named}`));
  return names.some((n) => /\.(dxf|svg|stl|pdf)$/i.test(n) || (/\.(png|jpe?g)$/i.test(n) && !SCRATCH.test(n)));
}

/**
 * Instructions the user gave earlier in this chat that hold for every reply ("call me Captain from now on", "keep
 * every answer under 40 words", "no bullet points in this chat"). The model follows them for a turn or two and then
 * drifts, so they're repeated in a short note after the latest message, in the request only. Only sentences with a
 * clear marker that they're meant to last count; one-off requests ("write me a poem") don't.
 * agent/eval/conversation_eval.py's instructions group measures it.
 */
const LASTING =
  /\b(?:from now on|going forward|from here on|for the rest of (?:this|the|our) (?:chat|conversation)|(?:in|for) this (?:chat|conversation)|until I say otherwise)\b|^(?:please\s+|and\s+|also\s+|ok(?:ay)?,?\s+)?(?:call me|always|never|stop|no more)\b|\b(?:you can|just|please|could you|can you) call me\b|\b(?:don't|do not)\b.*\b(?:again|anymore|any more)\b/i;
// Openers that look like one but aren't: "Never mind, ...", "Stop, I meant Tuesday".
const NOT_LASTING = /^(?:never ?mind|stop\s*[,.!?]|stop$)/i;

export function standingInstructions(messages: { role: string; content: string }[]): string[] {
  const found: string[] = [];
  for (const m of messages) {
    // Not from attached files or long pasted text, where "always" and "from now on" are someone else's words.
    if (m.role !== "user" || m.content.length > 2000) continue;
    const own = m.content.replace(/(`{3,})[^\n]*\n[\s\S]*?\n\1/g, "").replace(/^Attached file: .*$/gm, "");
    for (const part of own.split(/(?<=[.!?])\s+|\n+/)) {
      const sentence = part.trim();
      if (sentence && sentence.length <= 240 && LASTING.test(sentence) && !NOT_LASTING.test(sentence) && !found.includes(sentence)) found.push(sentence);
    }
  }
  return found.slice(-5);
}

const standingNote = (said: string[]) => {
  // A name to call them is easy to agree to and then never use, so it gets its own line.
  const name = said
    .map((s) => /\bcall me ["“]?([A-Z][\w'’-]*(?: [A-Z][\w'’-]*)?)/.exec(s)?.[1])
    .filter(Boolean)
    .at(-1);
  return `[Note, not from the user: earlier in this chat they asked: ${said.map((s) => `"${s}"`).join(" ")} Keep doing what they asked in this reply too${said.length > 1 ? " (a later request overrides an earlier one)" : ""}${name ? `, and call them ${name} when you address them in it` : ""}, without mentioning this note.]`;
};
/**
 * Live: past this many words (about a minute of speech) the reply stops at the next sentence end. The prompt keeps
 * most replies near 50 words, but now and then the model still writes a whole article (a 500-word travel guide for
 * "I'm thinking about a trip to Colorado"), which would take minutes to hear.
 */
const SPOKEN_WORD_LIMIT = 150;
const SENTENCE_END = /(?:[.!?]["'”’)\]]?|\n)\s*$/;
const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

function systemPrompt(req: ChatRequest, model: ModelInfo | undefined, tools: ToolName[], preSearch: Source[] | null): string {
  const today = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const lines = [
    `You are Redstone, a private assistant running on the user's own computer through Ollama (model: ${req.model}).` +
      (req.spoken ? " Right now you're in a live voice conversation: the user is talking to you out loud, and a voice reads your replies to them." : ""),
    `Today is ${today}.`,
    req.displayName?.trim() ? `The user's name is ${req.displayName.trim()}.` : "",
    "",
    req.spoken ? spokenBaseVoice() : voice(),
  ];
  if (tools.length) {
    lines.push("", "Tools:");
    if (tools.includes("web_search"))
      lines.push(
        "- web_search: search before answering anything that may have changed since your training data, and for exact versions, APIs, prices, schedules or news. Search again with a better query if results are weak.",
        req.spoken
          ? "- When a fact comes from a search, name the source in passing (\"according to Reuters\"), never as a bracketed number. Never invent a source."
          : "- Cite web facts inline with the bracketed number of the result you used, like [2]. Numbers continue across searches in the same reply. Only results of a search in this reply get numbers: when you answer without searching, write no bracketed numbers. Never invent a source."
      );
    if (tools.includes("read_page")) lines.push("- read_page: open a URL the user gives you, or a result whose snippet is too thin.");
    if (tools.includes("image_search")) lines.push("- image_search: show real photos when the user wants to see what something looks like.");
    if (tools.includes("generate_image"))
      lines.push(
        "- generate_image: when asked to create an image (a photo, an illustration, art), call it once with a rich, specific prompt. It renders after your reply, so describe in one or two sentences what you asked for and do not claim to see the result. Never use it for diagrams, drawings with dimensions, plans or charts."
      );
    if (tools.includes("run_python"))
      lines.push(
        "",
        "You can run Python with the run_python tool. Use it instead of working things out in your head when:",
        "- the question asks what code prints or returns: run that exact code;",
        "- the answer needs arithmetic beyond one simple step, counting, probability, or solving a small logic puzzle: compute it, or brute-force it when the space is small;",
        "- you've worked something out by hand and a short script could check it.",
        "If the result disagrees with your reasoning, figure out why before answering; usually the tool is right. Don't use it for conversation, opinions, or facts you'd have to look up.",
        "",
        DRAWING_RULES
      );
  }
  if (tools.includes("remember")) lines.push("", memoryPrompt(req.memories ?? [], req.displayName?.trim() || "The user"));
  if (req.summary?.trim()) {
    lines.push(
      "",
      "This is a long conversation. Its earlier messages are no longer shown to you; this is your summary of them, and the conversation continues after it:",
      "<summary>",
      req.summary.trim(),
      "</summary>"
    );
  }
  if (preSearch?.length) {
    lines.push("", "Web results for the user's latest message (cite them as [n]):", formatSources(preSearch, 0));
  }
  if (model && !model.capabilities.includes("vision")) {
    lines.push("", "You cannot see images. If the user attaches one, say so.");
  }
  if (req.systemPrompt?.trim()) lines.push("", "Instructions from the user's settings:", req.systemPrompt.trim());
  // Last, so it outweighs everything above it (formatting in the user's own instructions included).
  if (req.spoken) lines.push("", spokenVoice());
  return lines.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
}

/**
 * How the model keeps memory. Models seldom save on their own, so the triggers are spelled out as concrete
 * cases (most from ChatGPT's own memory rules), with the one rule that catches the rest: never say "noted"
 * without saving. agent/eval/memory_eval.py measures how often it saves when it should and when it shouldn't.
 */
export const memoryRules = (name: string) => `Memory:
You have a memory that carries over between chats: the saved memories listed at the end of this section. Every new chat starts with them. You can't see earlier chats themselves, only this list.

Call remember in the same reply, before you answer, whenever the user's message:
- asks you to remember, note, save or keep something in mind, or says how you should work "from now on", "going forward", "always" or "never". Always save these, even small ones, unless the instruction is only for this chat ("in this chat", "for the rest of this chat", a game, a practice session): follow those here without saving them, and save the lasting fact behind one if there is one ("${name} is learning Spanish").
- tells you a lasting fact about themselves: their name, job, school, company or role, where they live, family and pets, their computer, tools, languages or stack, a project they're working on, a goal, a skill, or something they like or dislike.
- corrects you, or says how they want answers (shorter, more detail, a format, units, tone, language).
Lasting means it will still be true and useful a month from now. A fact mentioned in passing inside a bigger request counts: save it, then do what they asked. Check every message for these, not just the first one: people often share them in a follow-up, while adding context or answering your question.

Don't save: one-off tasks and what they're doing today, the questions they ask, general knowledge, anything already in the list, details from text they gave you to translate, edit or summarize, and passwords, keys, card or account numbers (tell them memory isn't the place for secrets). Health, money, relationships, politics and religion: only when they ask you to remember it, or it clearly shapes future answers (an allergy, a diet).

Writing a memory: one fact per call, one short third-person sentence, specific, with the user's name if you know it. Write the fact as it stands now, not its history. "${name} prefers metric units." "${name} runs a small bakery in Austin and builds its website in Next.js."
When a new fact changes a saved one (they moved, switched jobs, changed their mind), call update_memory on that id instead of saving another. When they ask you to forget something, call forget on its id and save nothing in its place unless they ask.
Only the remember tool saves anything; writing that you saved or noted something does nothing. So never say you've noted or will remember something ("got it", "noted", "I'll keep that in mind") unless you called remember in that same reply. After calling it, don't mention it; the app shows the user what was saved. Just answer.
Before you answer, check the list for anything that changes the answer (a diet, a place, their tools, units, how they like answers) and follow it from your first word. A preference about how to answer (length, format, language, what to call them) holds for every reply, not just the first one after it was set. Use what you remember without making a show of it ("as I recall"). Leave out memories that have nothing to do with the question. Memories marked "added by the user" are in their own words, so "I" there means the user.`;

function memoryPrompt(memories: MemoryEntry[], name: string): string {
  const fmt = (t: number) => new Date(t).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  const list = memories.length ? memories.map((m) => `m${m.id} (${m.source === "user" ? "added by the user, " : ""}${fmt(m.createdAt)}): ${m.text}`).join("\n") : "(none yet)";
  return `${memoryRules(name)}\n\nSaved memories:\n${list}`;
}

/** What a memory tool call tells the model; also used when the call is replayed in later turns. */
export function memoryResult(c: MemoryChange): string {
  switch (c.action) {
    case "saved":
      return `Saved as m${c.id}.`;
    case "duplicate":
      return `Already saved as m${c.id}: ${c.text} Nothing changed.`;
    case "updated":
      return `Updated m${c.id}.`;
    case "forgot":
      return `Forgot m${c.id}.`;
  }
}

function memoryId(v: unknown): number {
  const n = Number(String(v ?? "").replace(/^\s*m/i, ""));
  if (!Number.isInteger(n) || n <= 0) throw new Error("Give the memory's id from the list, like m12.");
  return n;
}

function formatSources(sources: Source[], offset: number): string {
  return sources.map((s, i) => `[${offset + i + 1}] ${s.title}\n${s.url}\n${s.snippet}`).join("\n\n");
}

/** Rough token estimate: 1 token per ~3.3 characters, plus a flat cost per image. */
export function estimateTokens(m: OllamaMessage): number {
  return Math.ceil((m.content.length + (m.thinking?.length ?? 0)) / 3.3) + (m.images?.length ?? 0) * 800 + 8;
}

/** Tokens of history that fit: the context less room for the reply, the tool schemas and the system prompt. */
function historyRoom(ctx: number, system: string, toolSchemaTokens: number): number {
  const reserve = Math.min(16_384, Math.max(2048, Math.floor(ctx * 0.25)));
  return ctx - reserve - toolSchemaTokens - Math.ceil(system.length / 3.3);
}

/** The history budget a reply to `req` will have (what fitToContext trims to), for summary.ts. */
export function historyBudget(req: ChatRequest, model: ModelInfo): { ctx: number; budget: number } {
  const tools = toolsFor(req, model);
  const ctx = req.numCtx || model.contextLength || 8192;
  return { ctx, budget: historyRoom(ctx, systemPrompt(req, model, tools, null), tools.length * 120) };
}

function fitToContext(system: string, history: OllamaMessage[], ctx: number, toolSchemaTokens: number) {
  const budget = historyRoom(ctx, system, toolSchemaTokens);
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
  if (canTools && req.memory !== false) tools.push(...MEMORY_TOOLS);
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
    ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}),
    ...(m.tool_name ? { tool_name: m.tool_name } : {}),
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

export async function runChat(req: ChatRequest, emitEvent: Emit, signal: AbortSignal): Promise<void> {
  const started = Date.now();
  // The status line in place of "Thinking" ("Searching for FAR exam topics", "Checking the date math"): set when a
  // tool starts and when the thinking states a new step. See thinking-status.ts.
  const status = new StatusTracker();
  const savedNames: string[] = []; // the files scripts saved this turn
  const emit: Emit = (ev) => {
    emitEvent(ev);
    if (ev.t === "tool_end" && ev.run?.files?.length) savedNames.push(...ev.run.files.map((f) => f.name));
    if (ev.t === "tool_start") {
      const text = status.tool(ev.name, ev.label);
      if (text) emitEvent({ t: "status", text });
    }
  };
  const model = await getModel(req.model);
  if (!model) throw new Error(missingModel(req.model));

  const tools = toolsFor(req, model);
  const online = remoteToolSteps(req.model) !== undefined;
  const maxToolSteps = remoteToolSteps(req.model) ?? config.maxToolSteps;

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
  // At the end of what they said, in the request only (the stored message stays as they said it). As a message of
  // its own it worked as well, but the model then often wrote out its planning ("The user wants a voice-friendly
  // answer...") as the reply, and that gets spoken.
  const said = messages.findLastIndex((m) => m.role === "user");
  const saidText = said > 0 ? messages[said].content : "";
  const standing = said > 0 ? standingInstructions(messages.slice(0, said)) : [];
  const notes = [...(standing.length ? [standingNote(standing)] : []), ...(req.spoken ? [SPOKEN_REMINDER] : [])];
  if (notes.length) messages[said] = { ...messages[said], content: [saidText, ...notes].join("\n\n") };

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
  let reply = "";
  let spokenBefore = 0; // words said in earlier steps (before a tool call)
  let memoryCalled = false;
  const runCalls = (calls: OllamaToolCall[]) =>
    Promise.all(
      calls.map(async (call) => {
        const name = call.function.name as ToolName;
        const args = parseArgs(call);
        const id = `t${++toolSeq}`;
        try {
          return { name, content: await runTool(name, args, id, sources, emit, signal, () => ++imageJobs, req.conversationId, req.files) };
        } catch (e) {
          const message = (e as Error).message;
          emit({ t: "tool_end", id, ok: false, error: message });
          return { name, content: `Error: ${message}` };
        }
      })
    );

  let wrote = false; // any reply text sent to the user this turn
  // Mend words that slip into Chinese, unless the user writes Chinese, Japanese or Korean themselves.
  const slipCheck = !messages.some((m) => m.role === "user" && mayWantCjk(m.content ?? ""));
  let rescued = false;
  let drewNow = false;
  for (let step = 0; ; step++) {
    const stepStart = Date.now();
    const outOfSteps = step >= maxToolSteps;
    const asked = lastUser?.content ?? "";
    const drawNow = outOfSteps && !drewNow && !rescued && tools.includes("run_python") && WANTS_FILE.test(asked) && !madeWhatTheyAsked(asked, savedNames);
    if (drawNow) {
      drewNow = true;
      messages.push({ role: "user", content: DRAW_NOW });
    }
    const finalStep = outOfSteps && !drawNow;
    if (finalStep && tools.length && !rescued && step > 0) messages.push({ role: "user", content: LAST_STEP });
    if (step === maxToolSteps - 3 && maxToolSteps > 6 && tools.length && !rescued) messages.push({ role: "user", content: ROUNDS_LEFT });
    const body: Record<string, unknown> = {
      model: req.model,
      messages,
      keep_alive: config.keepAlive,
      options,
      ...(think !== undefined ? { think } : {}),
      ...(drawNow
        ? // Online models can be made to call it; Ollama has no such switch.
          { tools: toolDefs(["run_python"]), ...(online ? { tool_choice: { type: "function", function: { name: "run_python" } } } : {}) }
        : tools.length && !finalStep
          ? { tools: toolDefs(tools) }
          : {}),
    };

    let content = "";
    let thinking = "";
    const calls: OllamaToolCall[] = [];
    const guard = new SlipGuard(slipCheck);
    try {
      for await (const chunk of chatStream(body, signal)) {
        const m = chunk.message;
        if (m?.thinking) {
          firstTokenMs ??= Date.now() - started;
          thinking += m.thinking;
          emit({ t: "thinking", d: m.thinking });
          const text = status.thinking(m.thinking);
          if (text) emit({ t: "status", text });
        }
        if (m?.content) {
          firstTokenMs ??= Date.now() - started;
          content += m.content;
          if (m.content.trim()) wrote = true;
          const shown = guard.push(m.content);
          if (shown) emit({ t: "content", d: shown });
          // Leaving the loop cancels the request, so Ollama stops generating too.
          if (req.spoken && SENTENCE_END.test(content) && spokenBefore + wordCount(content) > SPOKEN_WORD_LIMIT) {
            last = { reason: "spoken limit" };
            calls.length = 0;
            break;
          }
        }
        if (m?.tool_calls?.length) calls.push(...m.tool_calls);
        if (chunk.done) {
          last = { prompt: chunk.prompt_eval_count, output: chunk.eval_count, evalNs: chunk.eval_duration, reason: chunk.done_reason };
        }
      }
      // A word slipped into Chinese: mend it with one short call now that the slot is free (Ollama runs one
      // request at a time here), then show the rest. The reply pauses at the slip until then.
      const held = guard.take();
      if (held.slipped && !signal.aborted) {
        const mendStart = Date.now();
        const before = content.slice(0, content.length - held.text.length);
        const { text, mended } = await mendSlips(held.text, async (fragment) => {
          let answer = "";
          const mendBody = {
            model: req.model,
            messages: [...messages, { role: "assistant", content }, { role: "user", content: slipNote(fragment) }],
            keep_alive: config.keepAlive,
            options: { ...options, num_predict: 300 },
            ...(model.capabilities.includes("thinking") ? { think: false } : {}),
          };
          for await (const chunk of chatStream(mendBody, signal)) answer += chunk.message?.content ?? "";
          return answer;
        }, (i) => inCode(content, before.length + i));
        // Stopped during the mend (which swallows its own errors): show what was held as written and stop here, as
        // a stop mid-stream does, so no tool call from this step runs after Stop.
        if (signal.aborted) {
          emit({ t: "content", d: held.text });
          signal.throwIfAborted();
        }
        content = before + text;
        if (text) emit({ t: "content", d: text });
        debug.steps.push({ step: -2, toolCalls: [], ms: Date.now() - mendStart, note: mended.length ? `mended ${mended.join("; ")}` : "slip left as written" });
      } else if (held.text) {
        emit({ t: "content", d: held.text });
      }
    } finally {
      // Stopped or failed partway: whatever was held back still shows, as written.
      const rest = guard.take();
      if (rest.text) emit({ t: "content", d: rest.text });
    }
    debug.steps.push({ step, toolCalls: calls.map((c) => c.function.name), ms: Date.now() - stepStart, ...(last.reason === "spoken limit" ? { note: `stopped at the spoken limit (${SPOKEN_WORD_LIMIT} words)` } : {}) });
    reply = content;
    spokenBefore += wordCount(content);
    // Out of tool steps: the request offered no tools, but a model can still write a call, which Ollama parses.
    // Don't run it.
    if (finalStep) calls.length = 0;
    if (!calls.length) {
      // Nothing written for the user (it spent its last step asking for one more tool, or stopped after a tool's
      // result without a word): once, ask for the answer from what it has, with no tools. Seen in the style eval:
      // seven tool calls in 126 s, then an empty reply.
      if (!wrote && !imageJobs && !rescued && !signal.aborted) {
        rescued = true;
        messages.push({ role: "user", content: ANSWER_NOW });
        debug.steps[debug.steps.length - 1].note = "nothing written; asked for the answer without tools";
        step = Math.max(step, maxToolSteps - 1);
        continue;
      }
      break;
    }
    if (calls.some((c) => isMemoryTool(c.function.name))) memoryCalled = true;

    messages.push({ role: "assistant", content, ...(thinking ? { thinking } : {}), tool_calls: calls });
    if (content && !content.endsWith("\n")) emit({ t: "content", d: "\n\n" });

    const results = await runCalls(calls);
    for (const r of results) messages.push({ role: "tool", tool_name: r.name, content: req.spoken ? `${r.content}\n\n${SPOKEN_TOOL_NOTE}` : r.content });
  }

  // The reply is finished: say so now, so the apps show it and Live speaks its last sentence without waiting on
  // the memory check below (a save it makes still arrives as a tool event before turn_end).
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
      summarizedMessages: req.summarized || undefined,
    },
  });

  // Nothing was saved this turn, but the reply says it noted something, or the user talked about themselves:
  // one short call (no thinking, only the memory tools, its words dropped) gives the model a second look.
  // Models answer the question and forget to save; asked on its own, the same model judges it well.
  // It runs after the reply has been sent, from Ollama's cached prefix, and takes 0.3 to 1 s.
  const claimed = CLAIMS_MEMORY.test(reply);
  if (tools.includes("remember") && !memoryCalled && !signal.aborted && reply && (claimed || ABOUT_SELF.test(lastUser?.content ?? ""))) {
    const stepStart = Date.now();
    const calls: OllamaToolCall[] = [];
    let note = "";
    const body = {
      model: req.model,
      // Without the notes on what they said: asked what the user told it, the model took the Live note for a
      // preference to save.
      messages: [...(notes.length ? messages.map((m, i) => (i === said ? { ...m, content: saidText } : m)) : messages), { role: "assistant", content: reply }, { role: "user", content: memoryCheck(lastUser?.content ?? "", claimed) }],
      keep_alive: config.keepAlive,
      options: { ...options, num_predict: 600 },
      ...(model.capabilities.includes("thinking") ? { think: false } : {}),
      tools: toolDefs([...MEMORY_TOOLS]),
    };
    try {
      for await (const chunk of chatStream(body, signal)) {
        if (chunk.message?.tool_calls?.length) calls.push(...chunk.message.tool_calls);
        if (chunk.message?.content) note += chunk.message.content;
      }
      const memoryCalls = calls.filter((c) => isMemoryTool(c.function.name));
      if (memoryCalls.length) await runCalls(memoryCalls);
    } catch (e) {
      if (signal.aborted) throw e;
      note = `failed: ${(e as Error).message}`;
    }
    debug.steps.push({ step: -1, toolCalls: calls.map((c) => c.function.name), ms: Date.now() - stepStart, note: note.trim().slice(0, 200) });
  }

  if (req.debug) emit({ t: "debug", data: debug });
}

async function runTool(
  name: ToolName,
  args: Record<string, unknown>,
  id: string,
  sources: Source[],
  emit: Emit,
  signal: AbortSignal,
  nextImageJob: () => number,
  conversationId?: string,
  files?: ChatRequest["files"]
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
        run = await runPython(code, signal, files ?? [], conversationId);
      } catch (e) {
        if (signal.aborted) throw e;
        // The turn goes on: the model reads the error and answers without the tool.
        const message = (e as Error).message;
        emit({ t: "tool_end", id, ok: false, error: message });
        return `Error: ${message}`;
      }
      // The next script this turn can open what this one saved.
      if (files && run.files?.length) addSaved(files, run.files);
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
    case "remember": {
      const text = str(args.text, 2000);
      emit({ t: "tool_start", id, name, label: text });
      const change = store.addMemory(text, "model", conversationId);
      emit({ t: "tool_end", id, ok: true, memory: change });
      return memoryResult(change);
    }
    case "update_memory": {
      const text = str(args.text, 2000);
      emit({ t: "tool_start", id, name, label: text });
      const mid = memoryId(args.id);
      const change = store.updateMemory(mid, text);
      if (!change) throw new Error(`There is no memory m${mid}.`);
      emit({ t: "tool_end", id, ok: true, memory: change });
      return memoryResult(change);
    }
    case "forget": {
      const raw = String(args.id ?? "");
      emit({ t: "tool_start", id, name, label: store.getMemory(Number(raw.replace(/^m/i, "")))?.text ?? raw });
      const mid = memoryId(args.id);
      const change = store.deleteMemory(mid);
      if (!change) throw new Error(`There is no memory m${mid}.`);
      emit({ t: "tool_end", id, ok: true, memory: change });
      return memoryResult(change);
    }
  }
}

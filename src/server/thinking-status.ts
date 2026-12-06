/**
 * Short status lines for a reply in progress ("Checking the date math", "Searching for FAR exam topics"), shown in
 * place of a bare "Thinking" while the model works, the way the Claude app shows what it is doing.
 *
 * Claude writes these with a separate small model. Here the GPU is full with the chat model and a small model on the
 * CPU slows the chat model's CPU layers, and the small models tried (qwen2.5 0.5B, llama3.2 1B) copied text instead
 * of labelling it. So the line comes from the thinking itself: the model narrates its steps ("Let me check...", "I
 * need to recall...", "Update memory: ..."), and the newest such step in finished sentences becomes the label.
 * Tool calls set it too. No dependencies, so `node --experimental-strip-types` can run the self-test below.
 */

const GERUND: Record<string, string> = {
  be: "being", see: "seeing", set: "setting", get: "getting", put: "putting", run: "running", plan: "planning", map: "mapping",
  write: "writing", use: "using", type: "typing", stop: "stopping", sum: "summing", begin: "beginning", dig: "digging",
  skim: "skimming", trim: "trimming", go: "going", do: "doing", redo: "redoing", jot: "jotting", "make sure": "making sure",
};

/** Verbs that name a step worth showing ("Let me be honest" or "I should mention" are not steps). */
const VERBS = new Set(
  `check verify confirm double-check recheck calculate compute count add multiply divide subtract solve estimate convert
compare consider weigh evaluate assess review analyze analyse examine inspect test trace walk step look think figure work recall
remember search find read scan skim browse open fetch gather collect list outline draft write structure plan organize organise
summarize summarise update save note rewrite polish refine tighten simplify fix correct reconsider rethink revisit decide choose
pick narrow rank sort map match identify determine clarify break interpret understand parse translate explain answer address
handle prepare build sketch compose craft finalize finalise wrap cover frame phrase reword shorten tally total`.split(/\s+/)
);

/** The step a sentence states: "Let me check the dates", "Now I'll draft the reply", "I need to recall X". */
const STATED = new RegExp(
  String.raw`(?:^|[.!?\n]\s*|,\s*)(?:(?:okay|ok|so|now|first|next|then|also|finally|alright|right|well|actually|hmm|wait)[,:]?\s+)*` +
    String.raw`(?:let me|let's|i need to|i should|i'll|i will|i'm going to|i am going to|i have to|i must|i want to|we need to|need to|time to)\s+` +
    String.raw`(?:quickly\s+|also\s+|just\s+|first\s+|now\s+|carefully\s+)?([a-z-]+)((?:\s+(?:up|out|through|over|back|down|into|about|at|for|on|in))?)\b((?:[^.!?\n:;,()"“”—]|\.(?=\w))*)`,
  "gi"
);

/** Notes written as orders to itself, at the start of a line: "Update memory: Sam moved", "Draft:", "Check the math". */
const ORDER = /(?:^|\n)\s*(?:[-*]\s*)?([A-Z][a-z]+(?:-[a-z]+)?)\b((?:\s+(?:up|out|through|over|back|down))?)([^.!?\n:;,()"“”—]*)/g;
const NOUN_ORDERS: Record<string, string> = {
  draft: "Drafting the reply", structure: "Structuring the reply", plan: "Planning the reply", outline: "Outlining the reply",
  answer: "Shaping the answer", check: "Checking the details", verify: "Verifying the details", math: "Working through the math",
};

/** What the question is about, for when no step is stated yet: "The user is asking about the FAR topics..." */
const ASKING = /\bthe user (?:is asking|asks|asked|wants to know|is wondering|wonders|wants|needs|is looking for)\s+(?:about\s+|for\s+|me to\s+)?([^.!?\n;:()"“”—]+)/i;

/** What a step with no real object is about: "Let me write it" reads "Writing the reply". */
const DEFAULT_OBJECT: Record<string, string> = {
  write: "the reply", draft: "the reply", compose: "the reply", craft: "the reply", polish: "the reply", finalize: "the reply",
  finalise: "the reply", tighten: "the reply", shorten: "the reply", structure: "the reply", outline: "the reply", plan: "the reply",
  answer: "the question", wrap: "up", check: "the details", verify: "the details", confirm: "the details", "double-check": "the details",
  recheck: "the details", calculate: "the numbers", compute: "the numbers", search: "the web", recall: "the details",
  remember: "the details", review: "the details", compare: "the options", weigh: "the options", consider: "the options",
};
const PRONOUN_OBJECT = /^(it|this|that|them|these|those|one|so|that out|it out|it up|it all|now|again|first|here|quickly|briefly|a bit|a little|quickly now|just in case)$/i;

const STOP_WORDS = new Set(["and", "but", "so", "because", "since", "which", "then", "if", "or", "while", "though", "although", "before", "after"]);
const WH = new Set(["what", "how", "which", "whether", "who", "when", "where", "why", "if"]);
const TRAILING = new Set(["the", "a", "an", "of", "to", "for", "with", "and", "in", "on", "that", "this", "my", "your", "their", "is", "are", "be", "as", "at", "by", "from"]);

export function gerund(verb: string): string {
  const v = verb.toLowerCase();
  if (GERUND[v]) return GERUND[v];
  if (v.endsWith("ie")) return `${v.slice(0, -2)}ying`;
  if (v.endsWith("e") && !/(ee|ye|oe)$/.test(v)) return `${v.slice(0, -1)}ing`;
  if (/^[^aeiou]*[aeiou][bdgmnprt]$/.test(v)) return `${v}${v.at(-1)}ing`;
  return `${v}ing`;
}

/** The object of a step, short and about the user ("the user's budget" reads "your budget"). */
function tidy(object: string, maxWords = 7): string {
  let o = ` ${object.trim()} `;
  for (const [a, b] of [
    [" the user's ", " your "], [" the user ", " you "], [" user's ", " your "], [" they're ", " you're "],
    [" you is ", " you are "], [" you wants ", " you want "], [" you has ", " you have "], [" you needs ", " you need "],
    [" you asks ", " you ask "], [" you mentions ", " you mention "], [" you says ", " you say "], [" you was ", " you were "],
    [" whether i should ", " whether to "], [" whether I should ", " whether to "], [" if I should ", " whether to "], [" whether I need to ", " whether to "],
  ] as const) o = o.split(a).join(b);
  let words = o.split(/\s+/).filter(Boolean);
  const cut = words.findIndex((w, i) => i >= 2 && STOP_WORDS.has(w.toLowerCase()));
  if (cut > 0) words = words.slice(0, cut);
  words = words.slice(0, maxWords).filter((w) => !/^m\d+$/i.test(w));
  // "what the latest version is" keeps its verb; "the notes that is" doesn't.
  const clause = words.length > 0 && WH.has(words[0].toLowerCase());
  const dangling = (w: string) => WH.has(w) || (TRAILING.has(w) && !(clause && /^(is|are|was|were)$/.test(w)));
  while (words.length && dangling(words.at(-1)!.toLowerCase())) words.pop();
  return words.join(" ");
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A step's label from its verb, particle ("figure out") and object. */
function step(verb: string, particle: string, object: string): string | null {
  // Memory steps, however they're put: "save to memory that Sam lives in Denver", "update m521".
  if (/^(save|note|remember|update|store)$/.test(verb) && /\bmemor(y|ies)\b|^\s*m\d+/i.test(object)) return verb === "update" ? "Updating memory" : "Saving to memory";
  let rest = tidy(object);
  if (!rest || PRONOUN_OBJECT.test(rest)) rest = particle ? "" : (DEFAULT_OBJECT[verb] ?? "");
  const label = [gerund(verb), particle, rest].filter(Boolean).join(" ");
  return label.split(" ").length >= 2 ? label : null;
}

/** The newest step stated in `text` (finished sentences only), or null. */
export function statusFromThinking(text: string): string | null {
  let best: { at: number; label: string } | null = null;
  for (const m of text.matchAll(STATED)) {
    const verb = m[1].toLowerCase();
    if (!VERBS.has(verb)) continue;
    const label = step(verb, m[2].trim().toLowerCase(), m[3]);
    if (label) best = { at: m.index ?? 0, label };
  }
  for (const m of text.matchAll(ORDER)) {
    const word = m[1].toLowerCase();
    const after = m[3].trim();
    // "Structure is weak" is a noun, not an order.
    if (/^(is|are|was|were|has|have|had|will|would|can|could|should|of|seems|looks)\b/i.test(after)) continue;
    let label: string | null = null;
    if (NOUN_ORDERS[word] && (!after || after.split(/\s+/).length > 8)) label = NOUN_ORDERS[word];
    else if (VERBS.has(word) && after) label = step(word, m[2].trim().toLowerCase(), after);
    if (label && (!best || (m.index ?? 0) > best.at)) best = { at: m.index ?? 0, label };
  }
  if (best) return cap(best.label);
  const asked = ASKING.exec(text);
  if (asked) {
    const topic = tidy(asked[1], 7);
    if (topic.split(" ").length >= 2) return cap(`thinking about ${topic}`);
  }
  return null;
}

/** The status for a tool call, from its name and label (a query, a URL, the first line of a script). */
export function statusForTool(name: string, label: string): string {
  const short = label.length > 60 ? `${label.slice(0, 57).replace(/\s+\S*$/, "")}...` : label;
  switch (name) {
    case "web_search":
      return short ? `Searching for ${short}` : "Searching the web";
    case "read_page": {
      let host = "";
      try {
        host = new URL(label).hostname.replace(/^www\./, "");
      } catch {
        /* not a URL */
      }
      return host ? `Reading ${host}` : "Reading the page";
    }
    case "image_search":
      return short ? `Finding photos of ${short}` : "Finding photos";
    case "generate_image":
      return "Setting up the image";
    case "run_python":
      return "Running Python";
    case "remember":
    case "update_memory":
      return "Saving to memory";
    case "forget":
      return "Updating memory";
    default:
      return "Working";
  }
}

/**
 * Follows a reply's thinking as it streams and says when the status line should change: at the end of a sentence
 * that states a new step, at most every `minGapMs` so each line can be read.
 */
export class StatusTracker {
  private text = "";
  private checked = 0;
  private current = "";
  private changedAt = 0;
  private readonly minGapMs: number;

  constructor(minGapMs = 1200) {
    this.minGapMs = minGapMs;
  }

  /** Feed thinking text; returns a new status when there is one. */
  thinking(delta: string, now = Date.now()): string | null {
    this.text += delta;
    const end = Math.max(this.text.lastIndexOf(". "), this.text.lastIndexOf(".\n"), this.text.lastIndexOf("\n"), this.text.lastIndexOf("? "), this.text.lastIndexOf("! "), this.text.lastIndexOf(": "));
    if (end <= this.checked) return null;
    this.checked = end;
    if (now - this.changedAt < this.minGapMs) return null;
    const label = statusFromThinking(this.text.slice(Math.max(0, end - 700), end + 1));
    return this.set(label, now);
  }

  tool(name: string, label: string, now = Date.now()): string | null {
    return this.set(statusForTool(name, label), now, true);
  }

  private set(label: string | null, now: number, force = false): string | null {
    if (!label || label === this.current || (!force && now - this.changedAt < this.minGapMs)) return null;
    this.current = label;
    this.changedAt = now;
    return label;
  }
}

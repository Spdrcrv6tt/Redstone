/**
 * Qwen models now and then write one word in Chinese in the middle of an English reply ("because it's搬运ing
 * existing heat", "the Rorschach试验 area"): 7 of 1,318 eval replies, mostly long ones. The slipped word is always
 * glued to an English letter, which real Chinese in an English reply ("in Mandarin, 谢谢 (xièxie)") never is.
 *
 * SlipGuard sits between the model's stream and the client. It holds back the word being written (a slip can glue
 * onto it), and from a slip on it holds back everything, so the reply can be mended before anyone sees it. The
 * mending is one short model call after the reply ends (agent.ts); this module has no I/O.
 */

const CJK = "\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff";
const HAS_CJK = new RegExp(`[${CJK}]`);
const RUNS = new RegExp(`[${CJK}]+`, "g");
/** A Chinese, Japanese or Korean character touching a Latin letter. */
const SLIP = new RegExp(`[A-Za-z][${CJK}]|[${CJK}][A-Za-z]`);

export const hasCjk = (s: string) => HAS_CJK.test(s);

const ASIAN_LANGUAGE = /\b(?:chinese|mandarin|cantonese|japanese|korean|kanji|hanzi|hiragana|katakana|hangul|pinyin|romaji|translat\w*)\b/i;

/** True when a user's message may want Chinese, Japanese or Korean in the reply: it has some, or names the language. */
export const mayWantCjk = (s: string) => HAS_CJK.test(s) || ASIAN_LANGUAGE.test(s);

/** True when index `i` of `text` is inside code: a ``` fenced block, or `inline code` on its line. */
export function inCode(text: string, i: number): boolean {
  const before = text.slice(0, i);
  if ((before.match(/^[ \t]*```/gm)?.length ?? 0) % 2 === 1) return true;
  const line = before.slice(before.lastIndexOf("\n") + 1).replace(/```/g, "");
  return (line.match(/`/g)?.length ?? 0) % 2 === 1;
}

/**
 * Where the first slip in `s` starts: the start of the space-delimited word it's in, or -1. Matches where `skip`
 * says true don't count (CJK in code is meant: `// 获取data`, `"你好world"`).
 */
export function findSlip(s: string, skip?: (i: number) => boolean): number {
  const re = new RegExp(SLIP.source, "g");
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (skip?.(m.index)) {
      re.lastIndex = m.index + 1;
      continue;
    }
    const ws = Math.max(s.lastIndexOf(" ", m.index), s.lastIndexOf("\n", m.index), s.lastIndexOf("\t", m.index));
    return ws + 1;
  }
  return -1;
}

/** The text from a slip (at 0) to the end of its sentence or line. */
export function slipFragment(s: string): string {
  // Not at an ellipsis: given "the壳..." alone, the model went on to rewrite the next sentence too.
  const m = /(?<!\.)[.!?](?!\.)(?=["'”’)\]*_]*(?:\s|$))|\n/.exec(s.slice(1));
  if (!m) return s;
  let end = 1 + m.index + 1;
  while (end < s.length && /["'”’)\]*_]/.test(s[end]) && s[end] !== "\n") end++;
  return s.slice(0, end);
}

export class SlipGuard {
  private pending = "";
  private all = "";
  private holding = false;
  private readonly on: boolean;

  /** Off when the user may want Chinese, Japanese or Korean (mayWantCjk). */
  constructor(on: boolean) {
    this.on = on;
  }

  /** Takes the next piece of the reply; returns what can be shown now. */
  push(d: string): string {
    if (!this.on) return d;
    this.pending += d;
    this.all += d;
    if (this.holding) return "";
    const offset = this.all.length - this.pending.length;
    const at = findSlip(this.pending, (i) => inCode(this.all, offset + i));
    let cut: number;
    if (at >= 0) {
      this.holding = true;
      cut = at;
    } else {
      // Everything up to the last space: a slip can still glue onto the word after it.
      cut = Math.max(this.pending.lastIndexOf(" "), this.pending.lastIndexOf("\n"), this.pending.lastIndexOf("\t")) + 1;
    }
    const out = this.pending.slice(0, cut);
    this.pending = this.pending.slice(cut);
    return out;
  }

  /** What's held back (from a slip on, or the last word), emptied. */
  take(): { text: string; slipped: boolean } {
    const r = { text: this.pending, slipped: this.holding };
    this.pending = "";
    this.holding = false;
    return r;
  }
}

/** The request to mend one fragment, sent as a note after the reply. */
export const slipNote = (fragment: string) =>
  `[Note, not from the user: a word in your last reply came out in Chinese by mistake. Here is the passage, from that word to the end of its sentence:\n\n${fragment}\n\nWrite this passage again in English, with the English word you meant in place of the Chinese and nothing else changed. Reply with the passage only.]`;

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const t = s.toLowerCase().replace(/\s+/g, " ");
  for (let i = 0; i < t.length - 1; i++) m.set(t.slice(i, i + 2), (m.get(t.slice(i, i + 2)) ?? 0) + 1);
  return m;
}

/** The model's mended fragment, cleaned up, or null when it isn't a faithful copy with the slip replaced. */
export function checkMend(fragment: string, answer: string): string | null {
  let out = answer.trim();
  // Quotes or a code fence around the whole answer that the fragment didn't have.
  for (const [a, b] of [["```", "```"], ['"', '"'], ["“", "”"], ["'", "'"]]) {
    if (out.length > a.length + b.length && out.startsWith(a) && out.endsWith(b) && !fragment.trimStart().startsWith(a)) {
      out = out.slice(a.length, -b.length).trim();
    }
  }
  if (!out || HAS_CJK.test(out)) return null;
  const base = fragment.replace(RUNS, " ");
  if (out.length > base.length + 80 || out.length < base.trim().length * 0.6) return null;
  const a = bigrams(base);
  const b = bigrams(out);
  let shared = 0;
  let total = 0;
  for (const [k, n] of a) {
    shared += Math.min(n, b.get(k) ?? 0);
    total += n;
  }
  for (const n of b.values()) total += n;
  if (total && (2 * shared) / total < 0.75) return null;
  // Keep the fragment's own line ending and trailing spaces.
  return out + (fragment.match(/\s*$/)?.[0] ?? "");
}

/**
 * Mends every slip in `held` (text from a slip to the reply's end): each fragment goes to `ask`, and its answer
 * replaces the fragment if checkMend accepts it. At most three asks; anything unmended stays as written.
 */
export async function mendSlips(
  held: string,
  ask: (fragment: string) => Promise<string>,
  skip?: (i: number) => boolean,
): Promise<{ text: string; mended: string[] }> {
  let out = "";
  let rest = held;
  const mended: string[] = [];
  for (let n = 0; rest; n++) {
    const offset = held.length - rest.length;
    const at = findSlip(rest, skip && ((i) => skip(offset + i)));
    if (at < 0 || n >= 3) {
      out += rest;
      break;
    }
    out += rest.slice(0, at);
    rest = rest.slice(at);
    const fragment = slipFragment(rest);
    rest = rest.slice(fragment.length);
    const fixed = checkMend(fragment, await ask(fragment.trim()).catch(() => ""));
    if (fixed !== null) mended.push(`${fragment.trim().slice(0, 40)} -> ${fixed.trim().slice(0, 40)}`);
    out += fixed ?? fragment;
  }
  return { text: out, mended };
}

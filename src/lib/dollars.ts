/**
 * Prices in replies ("gas runs $1.00 to $1.20 a therm") were read as inline math: everything between two dollar
 * signs became italic KaTeX. This escapes the dollar signs that can't open math, by Pandoc's rule: a closing $ has
 * a non-space character just before it and no digit just after it. So "$x^2$" and "$2x + 3 = 7$" stay math, while
 * "$1,500", "$5-$10" and "$5 and $10" stay money. Code spans, code fences, $$ display math and "\$" are left alone.
 * A $$ in the middle of a line is display math only when what it wraps looks like math: otherwise it's a price
 * level, as in "Joe's ($$) and Mike's ($$$)".
 */
export function escapeCurrency(md: string): string {
  if (!md.includes("$")) return md;
  let out = "";
  let i = 0;
  while (i < md.length) {
    const c = md[i];
    if (c === "\\") {
      out += md.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c === "`" || (c === "~" && md.startsWith("~~~", i) && atLineStart(md, i))) {
      // A code span or fence: copy through the matching run (a fence still streaming runs to the end).
      const run = (c === "`" ? /^`+/ : /^~+/).exec(md.slice(i))![0];
      const end = md.indexOf(run, i + run.length);
      const fence = run.length >= 3 && atLineStart(md, i);
      const stop = end >= 0 ? end + run.length : fence ? md.length : i + run.length;
      out += md.slice(i, stop);
      i = stop;
      continue;
    }
    if (c !== "$") {
      out += c;
      i++;
      continue;
    }
    if (md[i + 1] === "$") {
      const run = /^\$+/.exec(md.slice(i))![0];
      if (run.length === 2) {
        // Display math: copy through the closing $$ (or to the end while it streams, on a line of its own).
        const end = md.indexOf("$$", i + 2);
        const own = atLineStart(md, i);
        // Unclosed, it's math still arriving if the line ends there or the math starts at once ("$$\frac"); "$$ means
        // moderate" is a price level.
        if (end < 0 && own && !/^[ \t]/.test(md.slice(i + 2))) {
          out += md.slice(i);
          break;
        }
        const inner = end < 0 ? "" : md.slice(i + 2, end);
        if (end >= 0 && md[end + 2] !== "$" && (own || (looksLikeMath(inner) && !inner.includes("\n\n")))) {
          out += md.slice(i, end + 2);
          i = end + 2;
          continue;
        }
      }
      out += "\\$".repeat(run.length);
      i += run.length;
      continue;
    }
    const close = closingDollar(md, i);
    if (close < 0) {
      out += "\\$";
      i++;
    } else {
      out += md.slice(i, close + 1);
      i = close + 1;
    }
  }
  return out;
}

/** Index of the $ that closes inline math opened at `open`, or -1 when this $ is a literal (money). */
function closingDollar(md: string, open: number): number {
  const first = md[open + 1];
  if (first === undefined || /\s/.test(first)) return -1;
  for (let j = open + 1; j < md.length; j++) {
    const c = md[j];
    if (c === "\\") {
      j++;
      continue;
    }
    // Math stays in its paragraph.
    if (c === "\n" && md[j + 1] === "\n") return -1;
    if (c !== "$") continue;
    // The first $ after the opener decides: a proper closer, or this was money.
    const valid = !/\s/.test(md[j - 1]) && !/\d/.test(md[j + 1] ?? "") && md[j + 1] !== "$";
    return valid ? j : -1;
  }
  return -1;
}

/** At the start of its line, after any indent or blockquote marks. */
function atLineStart(md: string, i: number): boolean {
  let j = i - 1;
  while (j >= 0 && (md[j] === " " || md[j] === "\t" || md[j] === ">")) j--;
  return j < 0 || md[j] === "\n";
}

/** "a+b", "x^2", "\frac{1}{2}": a letter or digit and a math sign, with no space at either end. */
const looksLikeMath = (s: string) => /^\S(?:[\s\S]*\S)?$/.test(s) && /[\p{L}\p{N}]/u.test(s) && /[\\^_{}=+\-*/<>]/.test(s);

/** Whether `md` still has math in it after escapeCurrency: a $ that isn't escaped. */
export const hasMath = (md: string) => /\$/.test(md.replace(/\\[\\$]/g, ""));

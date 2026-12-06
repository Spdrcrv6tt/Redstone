/**
 * Prices in replies ("gas runs $1.00 to $1.20 a therm") were read as inline math: everything between two dollar
 * signs became italic KaTeX. This escapes the dollar signs that can't open math, by Pandoc's rule: a closing $ has
 * a non-space character just before it and no digit just after it. So "$x^2$" and "$2x + 3 = 7$" stay math, while
 * "$1,500", "$5-$10" and "$5 and $10" stay money. Code spans, $$ display math and "\$" are left alone.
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
    if (c === "`") {
      // A code span: copy through the matching run of backticks (or the rest of the line if it never closes).
      const run = /^`+/.exec(md.slice(i))![0];
      const end = md.indexOf(run, i + run.length);
      const stop = end < 0 ? i + run.length : end + run.length;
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
      // Display math: copy through the closing $$.
      const end = md.indexOf("$$", i + 2);
      const stop = end < 0 ? md.length : end + 2;
      out += md.slice(i, stop);
      i = stop;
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

/** Whether `md` still has math in it after escapeCurrency: an unescaped $. */
export const hasMath = (md: string) => /(^|[^\\])\$/.test(md);

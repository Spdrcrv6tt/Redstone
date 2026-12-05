/** Line diffs for Redstone Code's write and edit rows, computed in the browser. */

export interface DiffLine {
  type: "ctx" | "add" | "del";
  text: string;
  oldNo?: number;
  newNo?: number;
}

export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface Diff {
  hunks: Hunk[];
  added: number;
  removed: number;
}

/** Above this many cells, the middle of the diff is shown as removed-then-added instead of aligned. */
const MAX_CELLS = 2_000_000;

export function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Every line of a and b, in order, as unchanged, removed or added. */
function diffAll(a: string[], b: string[]): DiffLine["type"][] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine["type"][] = new Array(start).fill("ctx");
  const n = endA - start;
  const m = endB - start;

  if (n && m && n * m <= MAX_CELLS) {
    // Longest common subsequence of the middle, from the end, so a forward walk can read it off.
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = a[start + i] === b[start + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        out.push("ctx");
        i++;
        j++;
      } else if (j >= m || (i < n && lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
        out.push("del");
        i++;
      } else {
        out.push("add");
        j++;
      }
    }
  } else {
    for (let i = 0; i < n; i++) out.push("del");
    for (let j = 0; j < m; j++) out.push("add");
  }
  for (let k = endA; k < a.length; k++) out.push("ctx");
  return out;
}

/**
 * A unified diff of two texts, in hunks with `context` unchanged lines around each change.
 * `startLine` numbers the first line (an edit's snippet starts partway into its file).
 */
export function unifiedDiff(before: string, after: string, { startLine = 1, context = 3 } = {}): Diff {
  const a = splitLines(before);
  const b = splitLines(after);
  const ops = diffAll(a, b);
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op === "ctx") {
      lines.push({ type: "ctx", text: b[j], oldNo: startLine + i, newNo: startLine + j });
      i++;
      j++;
    } else if (op === "del") {
      lines.push({ type: "del", text: a[i], oldNo: startLine + i });
      removed++;
      i++;
    } else {
      lines.push({ type: "add", text: b[j], newNo: startLine + j });
      added++;
      j++;
    }
  }

  // Keep changed lines plus `context` lines either side; join ranges that touch.
  const keep: [number, number][] = [];
  lines.forEach((l, k) => {
    if (l.type === "ctx") return;
    const from = Math.max(0, k - context);
    const to = Math.min(lines.length - 1, k + context);
    const last = keep.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else keep.push([from, to]);
  });

  const hunks = keep.map(([from, to]) => {
    const slice = lines.slice(from, to + 1);
    const firstOld = slice.find((l) => l.oldNo !== undefined)?.oldNo;
    const firstNew = slice.find((l) => l.newNo !== undefined)?.newNo;
    const oldLines = slice.filter((l) => l.type !== "add").length;
    const newLines = slice.filter((l) => l.type !== "del").length;
    // An empty side starts at the line before, as in `diff -u`.
    const oldStart = firstOld ?? (lines.slice(0, from).findLast((l) => l.oldNo !== undefined)?.oldNo ?? startLine - 1);
    const newStart = firstNew ?? (lines.slice(0, from).findLast((l) => l.newNo !== undefined)?.newNo ?? startLine - 1);
    return { oldStart, oldLines, newStart, newLines, lines: slice };
  });
  return { hunks, added, removed };
}

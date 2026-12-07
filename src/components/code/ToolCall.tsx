"use client";

import { memo, useMemo, useState } from "react";
import { Spinner } from "@fluentui/react-components";
import {
  BookOpenRegular,
  ChevronRightRegular,
  DocumentAddRegular,
  DocumentEditRegular,
  DocumentRegular,
  DocumentSearchRegular,
  ErrorCircleRegular,
  FolderSearchRegular,
  GlobeRegular,
  TaskListLtrRegular,
  WindowConsoleRegular,
} from "@fluentui/react-icons";
import { unifiedDiff, type Diff } from "@/lib/diff";
import { baseName, type Item, type Todo } from "@/lib/code-agent";
import { TodoItems } from "./TodoList";

type ToolItem = Extract<Item, { k: "tool" }>;

const NAMES: Record<string, string> = {
  skill: "Skill",
  bash: "Bash",
  powershell: "PowerShell",
  read: "Read",
  write: "Write",
  edit: "Edit",
  glob: "Glob",
  grep: "Grep",
  todo_write: "To-do list",
  web_fetch: "Fetch",
};

function Icon({ name, created }: { name: string; created?: boolean }) {
  switch (name) {
    case "bash":
    case "powershell":
      return <WindowConsoleRegular />;
    case "read":
      return <DocumentRegular />;
    case "write":
      return created ? <DocumentAddRegular /> : <DocumentEditRegular />;
    case "edit":
      return <DocumentEditRegular />;
    case "glob":
      return <FolderSearchRegular />;
    case "grep":
      return <DocumentSearchRegular />;
    case "todo_write":
      return <TaskListLtrRegular />;
    case "web_fetch":
      return <GlobeRegular />;
    case "skill":
      return <BookOpenRegular />;
    default:
      return <WindowConsoleRegular />;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function todosOf(t: ToolItem): Todo[] {
  const raw = (t.result?.meta?.items ?? t.args.todos) as unknown;
  return Array.isArray(raw) ? (raw.filter((x) => x && typeof x === "object" && typeof x.content === "string") as Todo[]) : [];
}

/** The one-line summary: the command, the file, the pattern or the URL. */
function summary(t: ToolItem): { text: string; full: string } {
  const a = t.args;
  switch (t.name) {
    case "bash":
    case "powershell": {
      const cmd = str(a.command);
      const first = cmd.trim().split("\n")[0] ?? "";
      return { text: cmd.trim().includes("\n") ? `${first} ...` : first, full: cmd };
    }
    case "read":
    case "write":
    case "edit": {
      const p = str(t.result?.meta?.path) || str(a.path);
      return { text: baseName(p), full: p };
    }
    case "glob":
    case "grep": {
      const where = str(a.path);
      const extra = t.name === "grep" && str(a.glob) ? ` (${str(a.glob)})` : "";
      return { text: str(a.pattern) + extra, full: `${str(a.pattern)}${extra}${where ? ` in ${where}` : ""}` };
    }
    case "web_fetch":
      return { text: str(a.url), full: str(a.url) };
    case "skill":
      return { text: str(a.name), full: str(a.name) };
    case "todo_write": {
      const items = todosOf(t);
      const done = items.filter((i) => i.status === "completed").length;
      return { text: items.length ? `${done} of ${items.length} done` : "", full: "" };
    }
    default:
      return { text: JSON.stringify(a).slice(0, 200), full: JSON.stringify(a) };
  }
}

function fileDiff(t: ToolItem): Diff | null {
  const m = t.result?.meta;
  if (!t.result?.ok || !m) return null;
  if (t.name === "write" && typeof m.after === "string") return unifiedDiff(str(m.before), m.after);
  if (t.name === "edit" && typeof m.new === "string") return unifiedDiff(str(m.old), m.new, { startLine: num(m.line) ?? 1 });
  return null;
}

function Meta({ t, diff }: { t: ToolItem; diff: Diff | null }) {
  const m = t.result?.meta;
  if (!t.result) return null;
  const parts: React.ReactNode[] = [];
  if (diff) {
    if (t.name === "write" && m?.created) parts.push("new file");
    parts.push(
      <span key="d">
        <span className="rc-add">+{diff.added}</span> <span className="rc-del">-{diff.removed}</span>
      </span>
    );
    const count = num(m?.count);
    if (count && count > 1) parts.push(`${count} places`);
  } else if (t.name === "bash" || t.name === "powershell") {
    const code = num(m?.exitCode);
    if (code !== undefined && code !== 0) parts.push(`exit ${code}`);
    else if (code === undefined && !t.result.ok) parts.push("failed");
    const secs = num(m?.seconds);
    if (secs !== undefined && secs >= 1) parts.push(`${secs < 10 ? secs.toFixed(1) : Math.round(secs)} s`);
  } else if (t.name === "read") {
    const lines = num(m?.lines);
    if (lines !== undefined) parts.push(`${lines.toLocaleString()} line${lines === 1 ? "" : "s"}`);
  } else if (!t.result.ok) {
    parts.push("failed");
  }
  if (!parts.length) return null;
  return (
    <span className="rc-tool-meta">
      {parts.map((p, i) => (
        <span key={i}>{p}</span>
      ))}
    </span>
  );
}

function DiffView({ diff }: { diff: Diff }) {
  if (!diff.hunks.length) return <pre className="rc-out">No changes.</pre>;
  return (
    <div className="rc-diff" tabIndex={0}>
      <table>
        <tbody>
          {diff.hunks.map((h, hi) => (
            <HunkRows key={hi} hunk={h} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HunkRows({ hunk }: { hunk: Diff["hunks"][number] }) {
  return (
    <>
      <tr className="rc-hunk">
        <td colSpan={4}>
          @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
        </td>
      </tr>
      {hunk.lines.map((l, i) => (
        <tr key={i} className={l.type === "add" ? "rc-line-add" : l.type === "del" ? "rc-line-del" : undefined}>
          <td className="rc-ln">{l.oldNo ?? ""}</td>
          <td className="rc-ln">{l.newNo ?? ""}</td>
          <td className="rc-sign">{l.type === "add" ? "+" : l.type === "del" ? "-" : " "}</td>
          <td className="rc-code">{l.text || " "}</td>
        </tr>
      ))}
    </>
  );
}

function Detail({ t, diff }: { t: ToolItem; diff: Diff | null }) {
  const r = t.result!;
  if (diff) return <DiffView diff={diff} />;
  if (t.name === "todo_write" && r.ok) {
    return (
      <div className="rc-tool-todos">
        <TodoItems items={todosOf(t)} />
      </div>
    );
  }
  const command = t.name === "bash" || t.name === "powershell" ? str(t.args.command) : "";
  return (
    <>
      {command && <pre className="rc-out rc-cmd">{`${t.name === "bash" ? "$" : "PS>"} ${command}`}</pre>}
      {(!command || r.output) && <pre className="rc-out" tabIndex={0}>{r.output || "(no output)"}</pre>}
    </>
  );
}

/** One tool call: an icon, what it did, and its output or diff behind a click. */
export const ToolCall = memo(function ToolCall({ tool }: { tool: ToolItem }) {
  const [open, setOpen] = useState(false);
  const running = !tool.result;
  const failed = tool.result?.ok === false;
  const diff = useMemo(() => fileDiff(tool), [tool]);
  const sum = summary(tool);
  const created = tool.name === "write" && !!tool.result?.meta?.created;

  return (
    <div className={`rc-tool${failed ? " err" : ""}`}>
      <button className="rc-tool-head" onClick={() => setOpen(!open)} disabled={running} aria-expanded={open} title={sum.full || undefined}>
        <span className="rc-tool-icon">{running ? <Spinner size="extra-tiny" /> : failed ? <ErrorCircleRegular /> : <Icon name={tool.name} created={created} />}</span>
        <span className="rc-tool-name">{NAMES[tool.name] ?? tool.name}</span>
        <span className={`rc-tool-sum${tool.name === "todo_write" ? " plain" : ""}`}>{sum.text}</span>
        <Meta t={tool} diff={diff} />
        {!running && <ChevronRightRegular className={open ? "chev open" : "chev"} />}
      </button>
      {open && tool.result && (
        <div className="rc-tool-body">
          <Detail t={tool} diff={diff} />
        </div>
      )}
    </div>
  );
});

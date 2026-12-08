"use client";

import { memo, useState } from "react";
import { Spinner } from "@fluentui/react-components";
import {
  ChevronRightRegular,
  CodeRegular,
  DocumentGlobeRegular,
  ErrorCircleRegular,
  GlobeSearchRegular,
  ImageSearchRegular,
  PersonNoteRegular,
} from "@fluentui/react-icons";
import type { ToolEvent } from "@/lib/types";
import { hostOf } from "@/lib/sources";
import { useUi } from "@/lib/ui";

const VERB: Record<string, [string, string]> = {
  web_search: ["Searching the web for", "Searched the web for"],
  read_page: ["Reading", "Read"],
  image_search: ["Looking for photos of", "Found photos of"],
};

function Icon({ name }: { name: string }) {
  if (name === "read_page") return <DocumentGlobeRegular />;
  if (name === "image_search") return <ImageSearchRegular />;
  return <GlobeSearchRegular />;
}

const ToolRow = memo(function ToolRow({ tool }: { tool: ToolEvent }) {
  const [open, setOpen] = useState(false);
  const [running, done] = VERB[tool.name] ?? ["Running", "Ran"];
  const count = tool.sources?.length ?? 0;
  const label = tool.name === "read_page" ? hostOf(tool.label) + (safePath(tool.label) || "") : `“${tool.label}”`;
  return (
    <div className="tool">
      <button className="tool-head" onClick={() => setOpen(!open)} disabled={!count || tool.status !== "done"} aria-expanded={open}>
        {tool.status === "running" ? <Spinner size="extra-tiny" /> : tool.status === "error" ? <ErrorCircleRegular className="tool-err" /> : <Icon name={tool.name} />}
        <span className="tool-text">
          {tool.status === "running" ? running : done} <span className="tool-label">{label}</span>
        </span>
        {tool.status === "done" && tool.name === "web_search" && (
          <span className="tool-count">
            {count} result{count === 1 ? "" : "s"}
            <ChevronRightRegular className={open ? "chev open" : "chev"} />
          </span>
        )}
        {tool.status === "error" && <span className="tool-count tool-err">{tool.error}</span>}
      </button>
      {open && count > 0 && (
        <ol className="sources" start={(tool.offset ?? 0) + 1}>
          {tool.sources!.map((s) => (
            <li key={s.url}>
              <a href={s.url} target="_blank" rel="noreferrer">
                <span className="src-title">{s.title}</span>
                <span className="src-host">{hostOf(s.url)}</span>
              </a>
            </li>
          ))}
        </ol>
      )}
      {!!tool.images?.length && (
        <div className="photo-grid">
          {tool.images.map((img) => (
            <a key={img.imageUrl} href={img.imageUrl} target="_blank" rel="noreferrer" title={`${img.title}\n${hostOf(img.sourceUrl)}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={img.thumbnailUrl} alt={img.title} loading="lazy" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
});

function safePath(url: string): string {
  try {
    const p = new URL(url).pathname;
    return p.length > 1 ? (p.length > 40 ? `${p.slice(0, 40)}...` : p) : "";
  } catch {
    return "";
  }
}

/** run_python: the script (from the moment it starts) and what it printed, open while it runs and folded after. */
const PythonRow = memo(function PythonRow({ tool }: { tool: ToolEvent }) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const running = tool.status === "running";
  const open = choice ?? running;
  const run = tool.run;
  const badge = run?.timed_out ? "timed out" : run && run.exit_code !== 0 ? `exit ${run.exit_code}` : null;
  return (
    <div className="tool">
      <button className="tool-head" onClick={() => setChoice(!open)} aria-expanded={open}>
        {running ? <Spinner size="extra-tiny" /> : tool.status === "error" ? <ErrorCircleRegular className="tool-err" /> : <CodeRegular />}
        <span className="tool-text">{running ? "Running Python" : tool.status === "error" ? "Couldn't run Python" : "Ran Python"}</span>
        {badge && <span className="py-badge">{badge}</span>}
        {tool.status === "error" && <span className="tool-count tool-err">{tool.error}</span>}
        <ChevronRightRegular className={open ? "chev open" : "chev"} />
      </button>
      {open && (
        <div className="py-run">
          {tool.code && <pre className="py-code">{tool.code}</pre>}
          {run && (
            <div className="py-out">
              {run.stdout && <pre>{run.stdout}</pre>}
              {run.stderr && <pre className="py-stderr">{run.stderr}</pre>}
              {!run.stdout && !run.stderr && <span className="py-note">No output</span>}
              <span className="py-note">
                {[
                  run.timed_out ? "Stopped at the 10 s limit" : `Exit code ${run.exit_code}`,
                  run.truncated ? "output cut to 8 KB" : "",
                  `${(run.ms / 1000).toFixed(1)} s`,
                  run.files?.length ? `saved ${run.files.map((f) => f.name).join(", ")}` : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

const MEMORY_TOOLS = new Set(["remember", "update_memory", "forget"]);

const MEMORY_RUNNING: Record<string, string> = { remember: "Saving to memory", update_memory: "Updating memory", forget: "Forgetting" };
const MEMORY_DONE = { saved: "Saved to memory", duplicate: "Already in memory", updated: "Updated memory", forgot: "Forgot" } as const;

/** remember, update_memory, forget: one line with what changed; it opens Settings, where memory is managed. */
const MemoryRow = memo(function MemoryRow({ tool }: { tool: ToolEvent }) {
  const openSettings = useUi((u) => u.setSettings);
  const text = tool.memory?.text ?? tool.label;
  const verb =
    tool.status === "running"
      ? MEMORY_RUNNING[tool.name] ?? "Updating memory"
      : tool.status === "error"
        ? "Couldn't update memory"
        : MEMORY_DONE[tool.memory?.action ?? "saved"];
  return (
    <div className="tool">
      <button className="tool-head" onClick={() => openSettings(true)} title="Manage memory in Settings">
        {tool.status === "running" ? <Spinner size="extra-tiny" /> : tool.status === "error" ? <ErrorCircleRegular className="tool-err" /> : <PersonNoteRegular />}
        <span className="tool-text mem-text">
          {verb} {text && tool.status !== "error" && <span className="tool-label">“{text}”</span>}
        </span>
        {tool.status === "error" && <span className="tool-count tool-err">{tool.error}</span>}
      </button>
    </div>
  );
});

export function ToolActivity({ tools }: { tools: ToolEvent[] }) {
  return (
    <div className="tools">
      {tools.map((t) =>
        t.name === "run_python" ? <PythonRow key={t.id} tool={t} /> : MEMORY_TOOLS.has(t.name) ? <MemoryRow key={t.id} tool={t} /> : <ToolRow key={t.id} tool={t} />
      )}
    </div>
  );
}

"use client";

import { memo, useState } from "react";
import { Spinner } from "@fluentui/react-components";
import {
  ChevronRightRegular,
  DocumentGlobeRegular,
  ErrorCircleRegular,
  GlobeSearchRegular,
  ImageSearchRegular,
} from "@fluentui/react-icons";
import type { ToolEvent } from "@/lib/types";
import { hostOf } from "@/lib/sources";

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

export function ToolActivity({ tools }: { tools: ToolEvent[] }) {
  return (
    <div className="tools">
      {tools.map((t) => (
        <ToolRow key={t.id} tool={t} />
      ))}
    </div>
  );
}

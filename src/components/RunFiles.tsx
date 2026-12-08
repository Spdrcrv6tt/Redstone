"use client";

import { memo, useMemo } from "react";
import { Button, Tooltip } from "@fluentui/react-components";
import { ArrowDownloadRegular, DocumentRegular, OpenRegular } from "@fluentui/react-icons";
import type { RunFile, ToolEvent } from "@/lib/types";

const fileUrl = (f: RunFile) => `/api/attachments/${f.id}`;
const downloadUrl = (f: RunFile) => `/api/attachments/${f.id}?download=1`;

function size(n: number): string {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * The files run_python scripts saved in a reply, the latest of each name (a script that's fixed and run again
 * saves over its first try).
 */
export function runFiles(tools?: ToolEvent[]): RunFile[] {
  const byName = new Map<string, RunFile>();
  for (const t of tools ?? []) {
    for (const f of t.run?.files ?? []) {
      byName.delete(f.name);
      byName.set(f.name, f);
    }
  }
  return [...byName.values()];
}

/** Drawings, charts and other files from run_python, under the reply: pictures large, everything else as downloads. */
export const RunFiles = memo(function RunFiles({ tools }: { tools?: ToolEvent[] }) {
  const files = useMemo(() => runFiles(tools), [tools]);
  if (!files.length) return null;
  const pictures = files.filter((f) => f.kind === "image");
  const downloads = files.filter((f) => f.kind !== "image");
  return (
    <div className="run-files">
      {pictures.map((f) => (
        <figure key={f.id} className="gen-image run-figure">
          <div className="gen-frame run-frame" style={f.width && f.height ? { aspectRatio: `${f.width} / ${f.height}` } : undefined}>
            <a href={fileUrl(f)} target="_blank" rel="noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={fileUrl(f)} alt={f.name} />
            </a>
          </div>
          <figcaption className="gen-caption">
            <span>
              {f.name}
              {f.previewOf ? `, preview of ${f.previewOf}` : ""}
            </span>
            <span className="code-spacer" />
            <Tooltip content="Open full size" relationship="label">
              <Button as="a" href={fileUrl(f)} target="_blank" size="small" appearance="subtle" icon={<OpenRegular />} />
            </Tooltip>
            <Tooltip content="Download" relationship="label">
              <Button as="a" href={downloadUrl(f)} download={f.name} size="small" appearance="subtle" icon={<ArrowDownloadRegular />} />
            </Tooltip>
          </figcaption>
        </figure>
      ))}
      {!!downloads.length && (
        <div className="run-downloads">
          {downloads.map((f) => (
            <a key={f.id} className="run-file" href={downloadUrl(f)} download={f.name} title={`Download ${f.name}`}>
              <DocumentRegular className="run-file-icon" />
              <span className="run-file-name">{f.name}</span>
              <span className="run-file-size">{size(f.size)}</span>
              <ArrowDownloadRegular className="run-file-icon" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
});

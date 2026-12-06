"use client";

import { memo, useEffect, useMemo, useState } from "react";
import { Button, Tooltip } from "@fluentui/react-components";
import {
  ArrowDownloadRegular,
  CheckmarkRegular,
  CopyRegular,
  EyeRegular,
  OpenRegular,
  TextWrapRegular,
} from "@fluentui/react-icons";
import { downloadCode, isPreviewable, languageLabel, parseFence } from "@/lib/code";
import { useUi } from "@/lib/ui";

const COLLAPSE_AT = 30;
const MAX_HIGHLIGHT_CHARS = 200_000;

interface Props {
  code: string;
  info?: string;
  streaming: boolean;
  messageId: string;
}

export const CodeBlock = memo(function CodeBlock({ code, info, streaming, messageId }: Props) {
  const { lang, path } = useMemo(() => parseFence(info, code), [info, code]);
  const [lines, setLines] = useState<string[] | null>(null);
  const [wrap, setWrap] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const openPanel = useUi((u) => u.openPanel);
  const lineCount = useMemo(() => code.split("\n").length, [code]);

  // Highlight once the block is complete; while it streams, plain text is cheaper and just as readable.
  useEffect(() => {
    if (streaming || code.length > MAX_HIGHLIGHT_CHARS) {
      setLines(null);
      return;
    }
    let live = true;
    void import("@/lib/highlight")
      .then(async ({ loadParser, highlightLines }) => {
        const parser = await loadParser(lang, path);
        if (live) setLines(highlightLines(code, parser));
      })
      .catch(() => {
        /* not loaded (offline, or a deploy since this page opened): the code stays plain */
      });
    return () => {
      live = false;
    };
  }, [code, lang, path, streaming]);

  const plain = useMemo(
    () => (lines ? null : code.split("\n").map((l) => l.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"))),
    [code, lines]
  );
  const rendered = lines ?? plain!;
  const collapsible = !streaming && lineCount > COLLAPSE_AT;
  const collapsed = collapsible && !expanded;

  const copy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <figure className={`code-block${wrap ? " wrap" : ""}`}>
      <figcaption className="code-head">
        <span className="code-lang">{languageLabel(lang, path)}</span>
        {path && (
          <span className="code-path" title={path}>
            {path}
          </span>
        )}
        <span className="code-spacer" />
        {!streaming && isPreviewable(lang) && (
          <Tooltip content="Preview" relationship="label">
            <Button
              size="small"
              appearance="subtle"
              icon={<EyeRegular />}
              onClick={() => openPanel({ kind: "snippet", code, lang, path, messageId, preview: true })}
            />
          </Tooltip>
        )}
        <Tooltip content="Open in code panel" relationship="label">
          <Button
            size="small"
            appearance="subtle"
            icon={<OpenRegular />}
            disabled={streaming}
            onClick={() => openPanel(path ? { kind: "file", path, messageId } : { kind: "snippet", code, lang, messageId })}
          />
        </Tooltip>
        <Tooltip content={wrap ? "Don't wrap lines" : "Wrap lines"} relationship="label">
          <Button size="small" appearance={wrap ? "secondary" : "subtle"} icon={<TextWrapRegular />} onClick={() => setWrap(!wrap)} />
        </Tooltip>
        <Tooltip content="Download" relationship="label">
          <Button size="small" appearance="subtle" icon={<ArrowDownloadRegular />} onClick={() => downloadCode(code, lang, path)} />
        </Tooltip>
        <Tooltip content={copied ? "Copied" : "Copy code"} relationship="label">
          <Button size="small" appearance="subtle" icon={copied ? <CheckmarkRegular /> : <CopyRegular />} onClick={() => void copy()} />
        </Tooltip>
      </figcaption>
      <pre className={`code-body${collapsed ? " collapsed" : ""}`} tabIndex={0}>
        <code>
          {rendered.map((html, i) => (
            <span key={i} className="ln" dangerouslySetInnerHTML={{ __html: html || "​" }} />
          ))}
        </code>
      </pre>
      {collapsible && (
        <button className="code-more" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show less" : `Show all ${lineCount} lines`}
        </button>
      )}
    </figure>
  );
});

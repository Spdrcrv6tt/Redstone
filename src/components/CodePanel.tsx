"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Dropdown, Option, Tooltip, tokens } from "@fluentui/react-components";
import {
  ArrowDownloadRegular,
  ChatRegular,
  CheckmarkRegular,
  CodeRegular,
  CopyRegular,
  DismissRegular,
  EyeRegular,
  SplitVerticalRegular,
  TextWrapRegular,
} from "@fluentui/react-icons";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { LanguageDescription, bracketMatching, foldGutter, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { unifiedMergeView } from "@codemirror/merge";
import { classHighlighter } from "@lezer/highlight";
import { useChat } from "@/lib/chat";
import { useUi, type PanelTarget } from "@/lib/ui";
import { collectFiles, downloadCode, fileName, isPreviewable, languageLabel } from "@/lib/code";
import { useMediaQuery } from "@/lib/hooks";

const editorTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "13px", backgroundColor: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1 },
  ".cm-scroller": { fontFamily: tokens.fontFamilyMonospace, lineHeight: "1.55", fontVariantLigatures: "none" },
  ".cm-gutters": { backgroundColor: tokens.colorNeutralBackground2, color: tokens.colorNeutralForeground4, border: "none" },
  ".cm-activeLine": { backgroundColor: tokens.colorSubtleBackgroundHover },
  ".cm-activeLineGutter": { backgroundColor: tokens.colorSubtleBackgroundHover, color: tokens.colorNeutralForeground2 },
  "&.cm-focused": { outline: "none" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": { backgroundColor: "var(--rs-selection) !important" },
  ".cm-cursor": { borderLeftColor: tokens.colorNeutralForeground1 },
  ".cm-searchMatch": { backgroundColor: "var(--rs-search-match)" },
  ".cm-panels": { backgroundColor: tokens.colorNeutralBackground2, color: tokens.colorNeutralForeground1 },
});

async function languageExtension(lang: string, path?: string): Promise<Extension> {
  const desc =
    (lang && LanguageDescription.matchLanguageName(languages, lang, true)) ||
    (path ? LanguageDescription.matchFilename(languages, path) : null);
  return desc ? desc.load().catch(() => []) : [];
}

let lastWidth: number | null = null;

interface Doc {
  key: string;
  label: string;
  lang: string;
  path?: string;
  code: string;
  previous?: string;
  versions: number;
}

export function CodePanel() {
  const target = useUi((u) => u.panel)!;
  const openPanel = useUi((u) => u.openPanel);
  const close = useUi((u) => u.closePanel);
  const insert = useUi((u) => u.insertIntoComposer);
  const messages = useChat((s) => s.messages);
  const narrow = useMediaQuery("(max-width: 899px)");
  const files = useMemo(() => collectFiles(messages), [messages]);
  // The panel remounts on every open (keyed by panelTick), so these start fresh per target.
  const [version, setVersion] = useState<number | null>(null);
  const [compare, setCompare] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [previewCode, setPreviewCode] = useState<string | null>(
    target.kind === "snippet" && target.preview ? target.code : null
  );
  const preview = previewCode !== null;
  const [copied, setCopied] = useState(false);
  const [width, setWidth] = useState(() => lastWidth ?? Math.round(Math.min(Math.max(window.innerWidth * 0.44, 380), 900)));
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const compartments = useRef({ lang: new Compartment(), wrap: new Compartment(), merge: new Compartment() });

  useEffect(() => {
    lastWidth = width;
  }, [width]);

  const doc: Doc | null = useMemo(() => {
    if (target.kind === "file") {
      const f = files.find((x) => x.path === target.path);
      if (!f) return null;
      const byMessage = target.messageId ? f.versions.findLastIndex((v) => v.messageId === target.messageId) : -1;
      const idx = version ?? (byMessage >= 0 ? byMessage : f.versions.length - 1);
      return {
        key: `${f.key}@${idx}`,
        label: f.path!,
        lang: f.lang,
        path: f.path,
        code: f.versions[idx].code,
        previous: idx > 0 ? f.versions[idx - 1].code : undefined,
        versions: f.versions.length,
      };
    }
    if (!target.code) return null;
    return { key: `snippet:${target.messageId}:${target.code.length}`, label: target.path ?? languageLabel(target.lang), lang: target.lang, path: target.path, code: target.code, versions: 1 };
  }, [target, files, version]);

  const versionIndex =
    target.kind === "file" && doc ? Number(doc.key.split("@").pop()) : 0;

  // Build the editor once per document; reconfigure in place for wrap and diff toggles.
  useEffect(() => {
    if (!host.current || !doc) return;
    let cancelled = false;
    const c = compartments.current;
    const state = EditorState.create({
      doc: doc.code,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        syntaxHighlighting(classHighlighter),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
        editorTheme,
        c.lang.of([]),
        c.wrap.of(wrap ? EditorView.lineWrapping : []),
        c.merge.of(compare && doc.previous !== undefined ? unifiedMergeView({ original: doc.previous, mergeControls: false }) : []),
      ],
    });
    view.current?.destroy();
    view.current = new EditorView({ state, parent: host.current });
    void languageExtension(doc.lang, doc.path).then((ext) => {
      if (!cancelled) view.current?.dispatch({ effects: c.lang.reconfigure(ext) });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.key, preview]);

  useEffect(() => () => view.current?.destroy(), []);

  useEffect(() => {
    view.current?.dispatch({ effects: compartments.current.wrap.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap]);

  useEffect(() => {
    if (!doc) return;
    view.current?.dispatch({
      effects: compartments.current.merge.reconfigure(
        compare && doc.previous !== undefined ? unifiedMergeView({ original: doc.previous, mergeControls: false }) : []
      ),
    });
  }, [compare, doc]);

  const current = () => view.current?.state.doc.toString() ?? doc?.code ?? "";

  const askAboutSelection = () => {
    const v = view.current;
    if (!v || !doc) return;
    const sel = v.state.selection.main;
    const text = sel.empty ? v.state.doc.toString() : v.state.sliceDoc(sel.from, sel.to);
    const startLine = v.state.doc.lineAt(sel.empty ? 0 : sel.from).number;
    const where = doc.path ? `${doc.path}${sel.empty ? "" : `, from line ${startLine}`}` : "this code";
    insert(`About ${where}:\n\`\`\`${doc.lang} ${doc.path ?? ""}`.trimEnd() + `\n${text}\n\`\`\`\n`);
    if (narrow) close();
  };

  const startResize = (e: React.PointerEvent) => {
    const startX = e.clientX;
    const startW = width;
    const move = (ev: PointerEvent) => setWidth(Math.min(Math.max(startW + (startX - ev.clientX), 320), window.innerWidth - 360));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const pick = (key: string) => {
    const f = files.find((x) => x.key === key);
    if (f?.path) openPanel({ kind: "file", path: f.path } as PanelTarget);
  };

  return (
    <aside className={`code-panel${narrow ? " overlay" : ""}`} style={narrow ? undefined : { width }} aria-label="Code panel">
      {!narrow && <div className="panel-resize" onPointerDown={startResize} role="separator" aria-orientation="vertical" aria-label="Resize code panel" />}
      <div className="panel-head">
        <CodeRegular />
        {files.length > 0 ? (
          <Dropdown
            className="panel-files"
            size="small"
            appearance="underline"
            value={doc?.label ?? "Choose a file"}
            selectedOptions={target.kind === "file" ? [`file:${target.path}`] : []}
            onOptionSelect={(_, d) => d.optionValue && pick(d.optionValue)}
          >
            {files.map((f) => (
              <Option key={f.key} value={f.key} text={f.path!}>
                {f.path}
                {f.versions.length > 1 ? ` (${f.versions.length} versions)` : ""}
              </Option>
            ))}
          </Dropdown>
        ) : (
          <span className="panel-title">{doc?.label ?? "Code"}</span>
        )}
        <span className="code-spacer" />
        <Tooltip content="Close (Ctrl+\\)" relationship="label">
          <Button appearance="subtle" icon={<DismissRegular />} onClick={close} />
        </Tooltip>
      </div>

      {doc ? (
        <>
          <div className="panel-tools">
            {doc.versions > 1 && (
              <Dropdown
                size="small"
                className="panel-version"
                value={`Version ${versionIndex + 1} of ${doc.versions}`}
                selectedOptions={[String(versionIndex)]}
                onOptionSelect={(_, d) => setVersion(Number(d.optionValue))}
              >
                {Array.from({ length: doc.versions }, (_, i) => (
                  <Option key={i} value={String(i)} text={`Version ${i + 1} of ${doc.versions}`}>
                    Version {i + 1}
                  </Option>
                ))}
              </Dropdown>
            )}
            {doc.previous !== undefined && (
              <Tooltip content="Show changes from the previous version" relationship="label">
                <Button size="small" appearance={compare ? "secondary" : "subtle"} icon={<SplitVerticalRegular />} onClick={() => setCompare(!compare)}>
                  Changes
                </Button>
              </Tooltip>
            )}
            {isPreviewable(doc.lang) && (
              <Button size="small" appearance={preview ? "secondary" : "subtle"} icon={<EyeRegular />} onClick={() => setPreviewCode(preview ? null : current())}>
                Preview
              </Button>
            )}
            <span className="code-spacer" />
            <Tooltip content="Ask about the selection (or the whole file)" relationship="label">
              <Button size="small" appearance="subtle" icon={<ChatRegular />} onClick={askAboutSelection} disabled={preview} />
            </Tooltip>
            <Tooltip content={wrap ? "Don't wrap lines" : "Wrap lines"} relationship="label">
              <Button size="small" appearance={wrap ? "secondary" : "subtle"} icon={<TextWrapRegular />} onClick={() => setWrap(!wrap)} />
            </Tooltip>
            <Tooltip content="Download" relationship="label">
              <Button size="small" appearance="subtle" icon={<ArrowDownloadRegular />} onClick={() => downloadCode(current(), doc.lang, doc.path)} />
            </Tooltip>
            <Tooltip content={copied ? "Copied" : "Copy"} relationship="label">
              <Button
                size="small"
                appearance="subtle"
                icon={copied ? <CheckmarkRegular /> : <CopyRegular />}
                onClick={async () => {
                  await navigator.clipboard.writeText(current());
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
              />
            </Tooltip>
          </div>
          {preview ? (
            <iframe
              className="panel-preview"
              title={`Preview of ${fileName(doc.path)}`}
              sandbox="allow-scripts allow-modals allow-forms allow-popups"
              srcDoc={doc.lang === "svg" ? `<!doctype html><body style="margin:0;display:grid;place-items:center;min-height:100vh">${previewCode}</body>` : (previewCode ?? "")}
            />
          ) : (
            <div ref={host} className="panel-editor" />
          )}
        </>
      ) : (
        <div className="panel-empty">
          <p>Files the model writes show up here when it names them on the code fence, like ```ts src/app.ts.</p>
          <p>Use the open button on any code block to read it here with search (Ctrl+F), folding and line numbers. When the model sends a new version of a file, Changes shows what moved.</p>
        </div>
      )}
    </aside>
  );
}

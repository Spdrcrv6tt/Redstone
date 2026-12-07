"use client";

import { memo, useMemo, useState } from "react";
import {
  Button,
  MessageBar,
  MessageBarBody,
  Textarea,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowClockwiseRegular,
  ArrowForwardRegular,
  CheckmarkRegular,
  CopyRegular,
  DocumentRegular,
  EditRegular,
} from "@fluentui/react-icons";
import { useChat } from "@/lib/chat";
import { formatBytes } from "@/lib/attachments";
import { citationSources } from "@/lib/sources";
import type { Attachment, GeneratedImage, Message, Source, ToolEvent, TurnStats } from "@/lib/types";
import { Markdown } from "./Markdown";
import { Thinking } from "./Thinking";
import { ToolActivity } from "./ToolActivity";
import { ImageCard } from "./ImageCard";
import { DebugDetails } from "./DebugDetails";

const useStyles = makeStyles({
  user: { display: "flex", flexDirection: "column", alignItems: "flex-end", gap: tokens.spacingVerticalXS },
  bubble: {
    maxWidth: "min(85%, 640px)",
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke3}`,
    borderRadius: "14px 14px 4px 14px",
    padding: "10px 14px",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    lineHeight: tokens.lineHeightBase400,
    fontSize: tokens.fontSizeBase400,
  },
  attachments: { display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: tokens.spacingHorizontalS, maxWidth: "85%" },
  thumb: { maxWidth: "220px", maxHeight: "180px", borderRadius: tokens.borderRadiusLarge, border: `1px solid ${tokens.colorNeutralStroke2}`, objectFit: "cover", display: "block" },
  fileChip: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    padding: "6px 10px",
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    fontSize: tokens.fontSizeBase200,
    maxWidth: "280px",
  },
  fileName: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: tokens.fontFamilyMonospace },
  fileSize: { color: tokens.colorNeutralForeground3, flex: "0 0 auto" },
  editor: { width: "min(100%, 680px)", display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  editorActions: { display: "flex", justifyContent: "flex-end", gap: tokens.spacingHorizontalS },
  assistant: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS, minWidth: 0 },
  actions: { display: "flex", alignItems: "center", gap: "2px", color: tokens.colorNeutralForeground3, minHeight: "28px" },
  stats: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, marginLeft: tokens.spacingHorizontalS, fontVariantNumeric: "tabular-nums" },
  images: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
  cursor: {
    display: "inline-block",
    width: "8px",
    height: "1.1em",
    verticalAlign: "text-bottom",
    backgroundColor: tokens.colorNeutralForeground3,
    animationName: { "0%, 100%": { opacity: 1 }, "50%": { opacity: 0.2 } },
    animationDuration: "1s",
    animationIterationCount: "infinite",
    "@media (prefers-reduced-motion: reduce)": { animationName: "none" },
  },
  waiting: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase300 },
});

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Tooltip content={done ? "Copied" : label} relationship="label">
      <Button
        appearance="subtle"
        size="small"
        icon={done ? <CheckmarkRegular /> : <CopyRegular />}
        onClick={async () => {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }}
      />
    </Tooltip>
  );
}

function AttachmentView({ a, pending }: { a: Attachment; pending: boolean }) {
  const s = useStyles();
  if (a.kind === "image" && !pending) {
    return (
      <a href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/api/attachments/${a.id}`} alt={a.name} className={s.thumb} loading="lazy" />
      </a>
    );
  }
  return (
    <div className={s.fileChip} title={a.path || a.name}>
      <DocumentRegular />
      <span className={s.fileName}>{a.path || a.name}</span>
      <span className={s.fileSize}>{formatBytes(a.size)}</span>
    </div>
  );
}

function formatStats(st: TurnStats | undefined, model?: string): string {
  const parts: string[] = [];
  if (model) parts.push(model);
  if (st?.tokensPerSecond) parts.push(`${st.tokensPerSecond} tok/s`);
  if (st?.firstTokenMs !== undefined) parts.push(`first token ${(st.firstTokenMs / 1000).toFixed(1)} s`);
  if (st?.promptTokens) parts.push(`${st.promptTokens.toLocaleString()}${st.contextLength ? ` of ${(st.contextLength / 1024).toFixed(0)}K` : ""} context`);
  if (st?.summarizedMessages) parts.push(`${st.summarizedMessages} earlier messages summarized`);
  if (st?.trimmedMessages) parts.push(`${st.trimmedMessages} older messages left out`);
  return parts.join(", ");
}

const UserMessage = memo(function UserMessage({ message }: { message: Message }) {
  const s = useStyles();
  const editAndResend = useChat((st) => st.editAndResend);
  const busy = useChat((st) => !!st.live);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);

  return (
    <div className={`${s.user} rs-row`}>
      {!!message.attachments?.length && (
        <div className={s.attachments}>
          {message.attachments.map((a) => (
            <AttachmentView key={a.id} a={a} pending={message.id.startsWith("pending-")} />
          ))}
        </div>
      )}
      {editing ? (
        <div className={s.editor}>
          <Textarea value={draft} onChange={(_, d) => setDraft(d.value)} resize="vertical" rows={Math.min(12, draft.split("\n").length + 1)} autoFocus />
          <div className={s.editorActions}>
            <Button onClick={() => setEditing(false)}>Cancel</Button>
            <Button
              appearance="primary"
              disabled={!draft.trim() || busy}
              onClick={() => {
                setEditing(false);
                void editAndResend(message.id, draft);
              }}
            >
              Send
            </Button>
          </div>
        </div>
      ) : (
        message.content && <div className={s.bubble}>{message.content}</div>
      )}
      {!editing && (
        <div className={`${s.actions} rs-reveal`}>
          {message.content && <CopyButton text={message.content} />}
          <Tooltip content="Edit and send again" relationship="label">
            <Button
              appearance="subtle"
              size="small"
              icon={<EditRegular />}
              disabled={busy}
              onClick={() => {
                setDraft(message.content);
                setEditing(true);
              }}
            />
          </Tooltip>
        </div>
      )}
    </div>
  );
});

interface BodyProps {
  messageId: string;
  content: string;
  thinking?: string;
  thinkingMs?: number;
  thinkingLive?: boolean;
  /** What the model is doing right now, shown in place of "Thinking". */
  status?: string;
  tools?: ToolEvent[];
  images?: GeneratedImage[];
  streaming: boolean;
}

function AssistantBody({ messageId, content, thinking, thinkingMs, thinkingLive, status, tools, images, streaming }: BodyProps) {
  const s = useStyles();
  const sources = useMemo<Source[]>(() => citationSources(tools), [tools]);
  const waiting = streaming && !content && !thinking && !tools?.length;
  return (
    <>
      {thinking && <Thinking text={thinking} ms={thinkingMs} live={!!thinkingLive} status={status} />}
      {!!tools?.length && <ToolActivity tools={tools} />}
      {waiting && <div className={s.waiting}>{status ?? "Waiting for the model"}<span className={s.cursor} style={{ marginLeft: 6 }} /></div>}
      {content && <Markdown text={content} streaming={streaming} sources={sources} messageId={messageId} />}
      {!!images?.length && (
        <div className={s.images}>
          {images.map((img) => (
            <ImageCard key={img.id} image={img} messageId={messageId} />
          ))}
        </div>
      )}
    </>
  );
}

const AssistantMessage = memo(function AssistantMessage({ message, isLast }: { message: Message; isLast: boolean }) {
  const s = useStyles();
  const regenerate = useChat((st) => st.regenerate);
  const continueReply = useChat((st) => st.continueReply);
  const debug = useChat((st) => st.debug[message.id]);
  const busy = useChat((st) => !!st.live);
  const cutOff = message.stats?.doneReason === "length";

  return (
    <div className={`${s.assistant} rs-row`}>
      <AssistantBody
        messageId={message.id}
        content={message.content}
        thinking={message.thinking}
        thinkingMs={message.thinkingMs}
        tools={message.tools}
        images={message.images}
        streaming={false}
      />
      {message.error && (
        <MessageBar intent="error">
          <MessageBarBody>{message.error}</MessageBarBody>
        </MessageBar>
      )}
      {message.stopped && !message.content && !message.error && (
        <div className={s.waiting}>Stopped before the model answered.</div>
      )}
      {(message.content || message.error || message.stopped) && (
        <div className={s.actions}>
          {message.content && <CopyButton text={message.content} label="Copy reply as Markdown" />}
          {isLast && (
            <Tooltip content="Regenerate" relationship="label">
              <Button appearance="subtle" size="small" icon={<ArrowClockwiseRegular />} disabled={busy} onClick={() => void regenerate()} />
            </Tooltip>
          )}
          {isLast && (cutOff || message.stopped) && message.content && (
            <Button appearance="subtle" size="small" icon={<ArrowForwardRegular />} disabled={busy} onClick={() => void continueReply()}>
              Continue
            </Button>
          )}
          <span className={s.stats}>{formatStats(message.stats, message.model)}</span>
        </div>
      )}
      {debug && <DebugDetails info={debug} />}
    </div>
  );
});

export const MessageView = memo(function MessageView({ message, isLastAssistant }: { message: Message; isLastAssistant: boolean }) {
  return message.role === "user" ? <UserMessage message={message} /> : <AssistantMessage message={message} isLast={isLastAssistant} />;
});

/** The reply being streamed. Only this component re-renders per token. */
export function LiveMessage() {
  const s = useStyles();
  const m = useChat((st) => st.live?.message);
  if (!m) return null;
  const writing = !m.stats && !m.error && !m.stopped;
  return (
    <div className={s.assistant}>
      <AssistantBody
        messageId={m.id}
        content={m.content}
        thinking={m.thinking}
        thinkingMs={m.thinkingMs}
        thinkingLive={!!m.thinking && m.thinkingMs === undefined && !m.content}
        status={writing ? m.status : undefined}
        tools={m.tools}
        images={m.images}
        streaming={writing}
      />
      {m.error && (
        <MessageBar intent="error">
          <MessageBarBody>{m.error}</MessageBarBody>
        </MessageBar>
      )}
      <div className={s.actions}>
        <span className={s.stats}>{writing ? m.model : formatStats(m.stats, m.model)}</span>
      </div>
    </div>
  );
}

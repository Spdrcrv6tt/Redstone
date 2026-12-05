"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Button, MessageBar, MessageBarActions, MessageBarBody, Spinner, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { ArrowDownRegular, ChevronRightRegular, DismissRegular, ErrorCircleRegular, RecordStopRegular } from "@fluentui/react-icons";
import { readNdjson } from "@/lib/api";
import {
  CONTEXT_TOKENS,
  CodeError,
  applyEvents,
  codeApi,
  emptyView,
  hasOpenTodos,
  resetLive,
  thinkLabel,
  type AgentEvent,
  type Item,
  type SessionView as View,
} from "@/lib/code-agent";
import { useCode } from "@/lib/code-store";
import type { Source } from "@/lib/types";
import { Markdown } from "../Markdown";
import { Thinking } from "../Thinking";
import { CodeHeader } from "./CodeShell";
import { CodeComposer } from "./CodeComposer";
import { ToolCall } from "./ToolCall";
import { TodoList } from "./TodoList";

const NO_SOURCES: Source[] = [];

const useStyles = makeStyles({
  area: { flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column", position: "relative" },
  scroller: { flex: "1 1 auto", minHeight: 0, overflowY: "auto", overscrollBehavior: "contain" },
  column: {
    maxWidth: "820px",
    margin: "0 auto",
    padding: `${tokens.spacingVerticalXL} ${tokens.spacingHorizontalL} ${tokens.spacingVerticalXXL}`,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  user: { display: "flex", flexDirection: "column", alignItems: "flex-end", gap: tokens.spacingVerticalXXS, marginTop: tokens.spacingVerticalS },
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
  pending: { opacity: 0.6 },
  queued: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
  assistant: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS, minWidth: 0 },
  steps: { display: "flex", flexDirection: "column", gap: "1px", minWidth: 0 },
  hint: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase300, textAlign: "center", marginTop: tokens.spacingVerticalXXL },
  jump: {
    position: "absolute",
    left: "50%",
    transform: "translateX(-50%)",
    bottom: tokens.spacingVerticalM,
    zIndex: 2,
    boxShadow: tokens.shadow8,
  },
  loading: { margin: "auto" },
  error: { maxWidth: "820px", width: "calc(100% - 32px)", margin: "0 auto 8px" },
  gone: { margin: "auto", padding: tokens.spacingHorizontalL, color: tokens.colorNeutralForeground2, fontSize: tokens.fontSizeBase300, textAlign: "center", lineHeight: 1.6 },
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Load a session's saved events, then follow its live stream. Events are folded in once per frame.
 * When the stream drops (or goes quiet past the 15 s keep-alive), reconnect from the last seq + 1.
 */
function useSessionStream(id: string) {
  const upsert = useCode((c) => c.upsert);
  const fail = useCode((c) => c.fail);
  const refreshSoon = useCode((c) => c.refreshSoon);
  const [view, setView] = useState<View>(emptyView);
  const [phase, setPhase] = useState<{ kind: "loading" | "ready" | "notfound" | "error"; message?: string }>({ kind: "loading" });

  useEffect(() => {
    let dead = false;
    let conn: AbortController | null = null;
    let lastSeq = -1;
    let lastData = Date.now();
    let queue: AgentEvent[] = [];
    let frame = 0;

    const flush = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (!queue.length) return;
      const batch = queue;
      queue = [];
      setView((v) => applyEvents(v, batch));
      const status = batch.findLast((e) => e.t === "status");
      if (status?.t === "status") {
        const meta = useCode.getState().sessions.find((m) => m.id === id);
        if (meta) upsert({ ...meta, status: status.status, updatedAt: Math.max(meta.updatedAt, status.at) });
      }
    };

    const watchdog = setInterval(() => {
      if (Date.now() - lastData > 40_000) conn?.abort();
    }, 5000);
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastData > 20_000) conn?.abort();
    };
    document.addEventListener("visibilitychange", onVisible);

    const handle = (e: unknown): boolean => {
      if (e instanceof CodeError && e.kind === "notfound") {
        setPhase({ kind: "notfound" });
        return true;
      }
      return fail(e);
    };

    (async () => {
      try {
        const data = await codeApi.session(id);
        if (dead) return;
        upsert(data.session);
        for (const e of data.events) if (e.seq !== undefined) lastSeq = Math.max(lastSeq, e.seq);
        setView(applyEvents(emptyView(data.session), data.events));
        setPhase({ kind: "ready" });
      } catch (e) {
        if (!dead && !handle(e)) setPhase({ kind: "error", message: (e as Error).message });
        return;
      }

      for (let attempt = 0; !dead; attempt++) {
        conn = new AbortController();
        try {
          const res = await codeApi.events(id, lastSeq + 1, conn.signal);
          flush();
          setView(resetLive);
          lastData = Date.now();
          for await (const ev of readNdjson<AgentEvent>(res)) {
            if (dead) return;
            lastData = Date.now();
            attempt = 0;
            if (ev.t === "ping") continue;
            if (ev.seq !== undefined) lastSeq = Math.max(lastSeq, ev.seq);
            queue.push(ev);
            if (!frame) frame = requestAnimationFrame(flush);
            if (ev.t === "status" || ev.t === "assistant" || ev.t === "tool_result" || ev.t === "compacted") refreshSoon();
          }
        } catch (e) {
          if (dead) return;
          if (e instanceof CodeError && e.kind !== "network" && e.kind !== "other" && handle(e)) return;
        }
        if (dead) return;
        flush();
        await sleep(Math.min(500 * 2 ** attempt, 8000));
      }
    })();

    return () => {
      dead = true;
      conn?.abort();
      if (frame) cancelAnimationFrame(frame);
      clearInterval(watchdog);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [id, upsert, fail, refreshSoon]);

  return { view, setView, phase };
}

function ContextMeter({ used, limit = CONTEXT_TOKENS }: { used: number; limit?: number }) {
  const pct = Math.min(100, Math.round((used / limit) * 100));
  return (
    <Tooltip
      content={`${used.toLocaleString()} of ${limit.toLocaleString()} tokens of context in use. Old tool results are cleared from 35% (their full text stays on the PC), and the session is summarized at 80%.`}
      relationship="description"
    >
      <div
        className={`rc-ctx${pct >= 75 ? " high" : ""}`}
        tabIndex={0}
        role="meter"
        aria-label="Context used"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span className="rc-ctx-bar">
          <span style={{ width: `${pct}%` }} />
        </span>
        <span className="rc-ctx-label">
          {pct}%<span className="rc-ctx-word"> context</span>
        </span>
      </div>
    </Tooltip>
  );
}

function Compacted({ summary }: { summary: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="thinking">
      <button className="thinking-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRightRegular className={open ? "chev open" : "chev"} />
        <span>Older history was summarized to free up context</span>
      </button>
      {open && <div className="thinking-body">{summary}</div>}
    </div>
  );
}

const ItemView = memo(function ItemView({ item }: { item: Exclude<Item, { k: "tool" }> }) {
  const s = useStyles();
  if (item.k === "user") {
    return (
      <div className={s.user}>
        <div className={s.bubble}>{item.text}</div>
      </div>
    );
  }
  if (item.k === "assistant") {
    return (
      <div className={s.assistant}>
        {item.thinking && <Thinking text={item.thinking} ms={item.thinkMs} live={false} />}
        {item.text && <Markdown text={item.text} streaming={false} sources={NO_SOURCES} messageId={item.key} />}
      </div>
    );
  }
  if (item.kind === "compacted") return <Compacted summary={item.text} />;
  const stopped = item.text === "Stopped.";
  return (
    <div className={`rc-notice${stopped ? "" : " err"}`} role={stopped ? undefined : "alert"}>
      {stopped ? <RecordStopRegular /> : <ErrorCircleRegular />}
      <span>{item.text}</span>
    </div>
  );
});

type Step = Extract<Item, { k: "tool" }> | Extract<Item, { k: "assistant" }>;
type Block = { key: string; steps: Step[] } | { key: string; item: Exclude<Item, { k: "tool" }> };

/** Tool calls and the reasoning between them (steps with no reply text) read as one tight list. */
const isStep = (it: Item): it is Step => it.k === "tool" || (it.k === "assistant" && !it.text);

export function SessionView({ id }: { id: string }) {
  const s = useStyles();
  const { view, setView, phase } = useSessionStream(id);
  const meta = useCode((c) => c.sessions.find((m) => m.id === id));
  const upsert = useCode((c) => c.upsert);
  const fail = useCode((c) => c.fail);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const running = view.status === "running";
  // The host cuts titles at 60 characters; say so rather than stop mid-word.
  const title = meta ? (meta.title.length >= 60 ? `${meta.title.trimEnd()}...` : meta.title) : "Session";

  useEffect(() => {
    document.title = `${title} - Redstone Code`;
  }, [title]);

  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  // Follow the work as it streams, unless the user scrolled up to read.
  const ready = phase.kind === "ready";
  useEffect(() => {
    const el = scroller.current;
    const content = inner.current;
    if (!el || !content) return;
    const onScroll = () => {
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
      pinned.current = gap < 80;
      setShowJump(gap > 400);
    };
    const ro = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    ro.observe(content);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, [ready]);

  useLayoutEffect(() => {
    if (!ready) return;
    pinned.current = true;
    toBottom();
  }, [ready, toBottom]);

  const send = async (text: string) => {
    const pid = crypto.randomUUID();
    setView((v) => ({ ...v, pending: [...v.pending, { id: pid, text, queued: v.status === "running" }] }));
    pinned.current = true;
    requestAnimationFrame(() => toBottom(true));
    try {
      const { session } = await codeApi.send(id, text);
      upsert(session);
    } catch (e) {
      setView((v) => ({ ...v, pending: v.pending.filter((p) => p.id !== pid) }));
      if (!fail(e)) setError(`Couldn't send that: ${(e as Error).message}`);
    }
  };

  const stop = async () => {
    try {
      await codeApi.stop(id);
      // Stopping also drops anything queued behind the current work.
      setView((v) => ({ ...v, pending: [] }));
    } catch (e) {
      if (!fail(e)) setError(`Couldn't stop: ${(e as Error).message}`);
    }
  };

  const blocks = useMemo(() => {
    const out: Block[] = [];
    for (const it of view.items) {
      if (isStep(it)) {
        const last = out.at(-1);
        if (last && "steps" in last) last.steps.push(it);
        else out.push({ key: it.key, steps: [it] });
      } else out.push({ key: it.key, item: it });
    }
    return out;
  }, [view.items]);

  const live = view.live;
  const lastItem = view.items.at(-1);
  const toolRunning = lastItem?.k === "tool" && !lastItem.result;
  const working = running && !live.text && !live.thinking && !toolRunning;
  const liveThinkMs = live.thinkStart !== undefined && live.thinkEnd !== undefined ? live.thinkEnd - live.thinkStart : undefined;
  const note = meta ? `${meta.model}, reasoning ${thinkLabel(meta.think).toLowerCase()}` : "";

  return (
    <>
      <CodeHeader title={title} subtitle={meta?.cwd}>
        <ContextMeter used={meta?.promptTokens ?? 0} limit={meta?.contextLimit} />
      </CodeHeader>
      {phase.kind === "notfound" ? (
        <div className={s.gone}>
          This session isn’t on the PC.
          <br />
          <Link href="/code">Start a new session</Link>
        </div>
      ) : phase.kind === "error" ? (
        <div className={s.gone}>Couldn’t open this session: {phase.message}</div>
      ) : phase.kind === "loading" ? (
        <Spinner className={s.loading} size="small" label="Loading the session" />
      ) : (
        <>
          {hasOpenTodos(view.todos) && <TodoList items={view.todos} running={running} />}
          <div className={s.area}>
            <div ref={scroller} className={s.scroller}>
              <div ref={inner} className={`${s.column} rc-log`} role="log" aria-live="off">
                {!view.items.length && !view.pending.length && !running && <div className={s.hint}>Nothing here yet. Describe the task below.</div>}
                {blocks.map((b) =>
                  "steps" in b ? (
                    <div key={b.key} className={s.steps}>
                      {b.steps.map((t) => (t.k === "tool" ? <ToolCall key={t.key} tool={t} /> : <ItemView key={t.key} item={t} />))}
                    </div>
                  ) : (
                    <ItemView key={b.key} item={b.item} />
                  )
                )}
                {(live.thinking || live.text) && (
                  <div className={s.assistant}>
                    {live.thinking && <Thinking text={live.thinking} ms={liveThinkMs} live={!live.text} />}
                    {live.text && <Markdown text={live.text} streaming sources={NO_SOURCES} messageId={`live-${id}`} />}
                  </div>
                )}
                {working && (
                  <div className="rc-working">
                    <Spinner size="extra-tiny" />
                    <span>Working</span>
                  </div>
                )}
                {view.pending.map((p) => (
                  <div key={p.id} className={s.user}>
                    <div className={`${s.bubble} ${s.pending}`}>{p.text}</div>
                    {p.queued && <span className={s.queued}>Queued</span>}
                  </div>
                ))}
              </div>
            </div>
            {showJump && (
              <Button
                className={s.jump}
                shape="circular"
                icon={<ArrowDownRegular />}
                aria-label="Jump to latest"
                onClick={() => {
                  pinned.current = true;
                  toBottom(true);
                }}
              />
            )}
          </div>
          {error && (
            <MessageBar intent="error" className={s.error}>
              <MessageBarBody>{error}</MessageBarBody>
              <MessageBarActions containerAction={<Button appearance="transparent" icon={<DismissRegular />} aria-label="Dismiss" onClick={() => setError(null)} />} />
            </MessageBar>
          )}
          <CodeComposer
            sessionId={id}
            running={running}
            fresh={!view.items.length}
            note={note}
            onSend={(t) => void send(t)}
            onStop={() => void stop()}
          />
        </>
      )}
    </>
  );
}

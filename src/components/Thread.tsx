"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, makeStyles, tokens } from "@fluentui/react-components";
import { ArrowDownRegular } from "@fluentui/react-icons";
import { useChat } from "@/lib/chat";
import type { Message } from "@/lib/types";
import { MessageView, LiveMessage } from "./MessageView";

// A long chat opens with its last few screens of messages, the ones in view, and the earlier ones follow a batch at a
// time when the page is idle. Rendering every reply's Markdown at once froze the page: 0.74 s for an 80-message
// chat on a phone-speed CPU. Chats shorter than the first batch render whole, as before.
// The first batch fills a tall screen; later ones stay small so the page can answer between them.
const FIRST = { chars: 4000, count: 4 };
const BATCH = { chars: 2500, count: 2 };
const weight = (m: Message) => (m.content?.length ?? 0) + 200;

/** Where to start so that at least `size.chars` worth of messages, and `size.count` of them, come before `end`. */
function startBefore(messages: Message[], end: number, size: { chars: number; count: number }): number {
  let total = 0;
  for (let i = end - 1; i >= 0; i--) {
    total += weight(messages[i]);
    if (total >= size.chars && end - i >= size.count) return i;
  }
  return 0;
}

const whenIdle = (fn: () => void): (() => void) => {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(fn, { timeout: 250 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(fn, 16);
  return () => window.clearTimeout(id);
};

const useStyles = makeStyles({
  // Text fades out under the header instead of being cut mid-line, as on the iPhone. The fade is shorter than the
  // column's top padding, so the first message is never dimmed.
  scroller: {
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    position: "relative",
    maskImage: "linear-gradient(to bottom, transparent, var(--rs-mask) 32px)",
  },
  column: {
    maxWidth: "820px",
    margin: "0 auto",
    padding: `34px ${tokens.spacingHorizontalL} ${tokens.spacingVerticalXXL}`,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXL,
  },
  jump: {
    position: "absolute",
    left: "50%",
    transform: "translateX(-50%)",
    bottom: "148px",
    zIndex: 2,
    boxShadow: tokens.shadow8,
  },
});

export function Thread() {
  const s = useStyles();
  const messages = useChat((st) => st.messages);
  const hasLive = useChat((st) => !!st.live);
  const sendTick = useChat((st) => st.sendTick);
  const activeId = useChat((st) => st.activeId);
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [showJump, setShowJump] = useState(false);

  // Which message the thread starts at, reset whenever a chat opens or its messages arrive.
  const loaded = messages.length > 0;
  const openKey = `${activeId}:${loaded}`;
  const [shown, setShown] = useState({ key: "", from: 0 });
  if (shown.key !== openKey) setShown({ key: openKey, from: startBefore(messages, messages.length, FIRST) });
  // Never hide the end, even if messages were removed (an edit or a retry) since.
  const from = Math.min(shown.from, startBefore(messages, messages.length, FIRST));
  // Through a ref, so a reply streaming meanwhile (new messages each token) doesn't keep putting the next batch off.
  const latest = useRef(messages);
  useEffect(() => {
    latest.current = messages;
  });
  useEffect(() => {
    if (from === 0) return;
    return whenIdle(() =>
      setShown((v) => {
        // Step back from what's on screen now (the same clamp as `from`), so a regenerate or an edit that dropped
        // messages meanwhile can't leave the next step stuck behind the clamp or reading past the end.
        const msgs = latest.current;
        const at = Math.min(v.from, startBefore(msgs, msgs.length, FIRST));
        return { ...v, from: startBefore(msgs, at, BATCH) };
      }),
    );
  }, [from]);

  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  // Follow the reply while it streams, unless the user scrolled up to read.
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
  }, []);

  // Opening a chat: jump to the end once its messages have arrived (they load after the id changes).
  useLayoutEffect(() => {
    pinned.current = true;
    toBottom();
  }, [activeId, loaded, toBottom]);

  useEffect(() => {
    if (!sendTick) return;
    pinned.current = true;
    toBottom(true);
  }, [sendTick, toBottom]);

  const lastAssistant = messages.findLastIndex((m) => m.role === "assistant");

  return (
    <div ref={scroller} className={s.scroller}>
      <div ref={inner} className={s.column} role="log" aria-live="off">
        {messages.slice(from).map((m, j) => {
          const i = from + j;
          return <MessageView key={m.id} message={m} isLastAssistant={!hasLive && i === lastAssistant && i === messages.length - 1} />;
        })}
        {hasLive && <LiveMessage />}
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
  );
}

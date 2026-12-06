"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, makeStyles, tokens } from "@fluentui/react-components";
import { ArrowDownRegular } from "@fluentui/react-icons";
import { useChat } from "@/lib/chat";
import { MessageView, LiveMessage } from "./MessageView";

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
  const loaded = messages.length > 0;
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
        {messages.map((m, i) => (
          <MessageView key={m.id} message={m} isLastAssistant={!hasLive && i === lastAssistant && i === messages.length - 1} />
        ))}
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

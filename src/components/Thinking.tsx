"use client";

import { memo, useEffect, useRef, useState } from "react";
import { Spinner } from "@fluentui/react-components";
import { ChevronRightRegular } from "@fluentui/react-icons";

function seconds(ms?: number) {
  if (ms === undefined) return "";
  const s = Math.max(1, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

/** The model's reasoning: live and scrolling while it thinks, collapsed to one line after. */
export const Thinking = memo(function Thinking({ text, ms, live }: { text: string; ms?: number; live: boolean }) {
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const showBody = live || open;

  useEffect(() => {
    if (live && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [text, live]);

  return (
    <div className="thinking">
      <button className="thinking-head" onClick={() => setOpen(!open)} aria-expanded={showBody} disabled={live}>
        {live ? <Spinner size="extra-tiny" /> : <ChevronRightRegular className={open ? "chev open" : "chev"} />}
        <span>{live ? "Thinking" : `Thought for ${seconds(ms)}`}</span>
      </button>
      {showBody && (
        <div ref={body} className={`thinking-body${live ? " live" : ""}`}>
          {text}
        </div>
      )}
    </div>
  );
});

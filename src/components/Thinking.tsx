"use client";

import { memo, useEffect, useRef, useState } from "react";
import { ChevronRightRegular } from "@fluentui/react-icons";

/** Redstone's working mark, as on the iPhone: three ember dots stepping round a small orbit. Real state only:
 *  it shows while the model is working and goes when it stops. */
export function EmberDots({ size = 16 }: { size?: number }) {
  return (
    <span className="ember-dots" style={{ width: size, height: size }} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

function seconds(ms?: number) {
  if (ms === undefined) return "";
  const s = Math.max(1, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

/**
 * The model's reasoning: live and scrolling while it thinks, collapsed to one line after. While live, the head says
 * what the model is doing ("Checking the date math") instead of a bare "Thinking"; each new step fades in.
 */
export const Thinking = memo(function Thinking({ text, ms, live, status }: { text: string; ms?: number; live: boolean; status?: string }) {
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const showBody = live || open;

  useEffect(() => {
    if (live && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [text, live]);

  return (
    <div className="thinking">
      <button className="thinking-head" onClick={() => setOpen(!open)} aria-expanded={showBody} disabled={live}>
        {live ? <EmberDots /> : <ChevronRightRegular className={open ? "chev open" : "chev"} />}
        {live ? (
          <span key={status ?? "Thinking"} className="thinking-status">
            {status ?? "Thinking"}
          </span>
        ) : (
          <span>{`Thought for ${seconds(ms)}`}</span>
        )}
      </button>
      {showBody && (
        <div ref={body} className={`thinking-body${live ? " live" : ""}`}>
          {text}
        </div>
      )}
    </div>
  );
});

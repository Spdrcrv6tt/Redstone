"use client";

import { useState } from "react";
import { ChevronRightRegular } from "@fluentui/react-icons";
import type { DebugInfo } from "@/lib/types";

/** Request details for one reply. Kept in memory only, never written to storage. */
export function DebugDetails({ info }: { info: DebugInfo }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="debug">
      <button className="thinking-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRightRegular className={open ? "chev open" : "chev"} />
        <span>Request details</span>
      </button>
      {open && (
        <div className="debug-body">
          <dl>
            <dt>Model</dt>
            <dd>{info.model}</dd>
            <dt>Reasoning</dt>
            <dd>{String(info.think ?? "model default")}</dd>
            <dt>Options</dt>
            <dd>{JSON.stringify(info.options)}</dd>
            <dt>Tools</dt>
            <dd>{info.tools.join(", ") || "none"}</dd>
            <dt>Messages sent</dt>
            <dd>
              {info.messageCount}
              {info.trimmedMessages ? ` (${info.trimmedMessages} older left out)` : ""}, about {info.estimatedPromptTokens.toLocaleString()} tokens
            </dd>
            <dt>Steps</dt>
            <dd>
              {info.steps.map((st) => `${st.step < 0 ? "memory check" : st.step + 1}: ${(st.ms / 1000).toFixed(1)} s${st.toolCalls.length ? ` -> ${st.toolCalls.join(", ")}` : st.note ? ` (${st.note})` : ""}`).join("; ")}
            </dd>
          </dl>
          <pre className="debug-prompt">{info.systemPrompt}</pre>
        </div>
      )}
    </div>
  );
}

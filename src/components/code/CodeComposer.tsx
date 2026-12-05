"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Tooltip } from "@fluentui/react-components";
import { ArrowUpFilled, StopFilled } from "@fluentui/react-icons";
import { useUi } from "@/lib/ui";

const drafts = new Map<string, string>();

interface Props {
  sessionId: string;
  running: boolean;
  /** Nothing has been asked yet. */
  fresh: boolean;
  /** Model and reasoning, shown quietly under the text. */
  note: string;
  onSend: (text: string) => void;
  onStop: () => void;
}

/** Enter sends, Shift+Enter is a new line. While the agent works, messages wait their turn and Stop is beside Send. */
export function CodeComposer({ sessionId, running, fresh, note, onSend, onStop }: Props) {
  const [text, setText] = useState(() => drafts.get(sessionId) ?? "");
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    drafts.set(sessionId, text);
    const el = area.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
    }
  }, [text, sessionId]);

  useEffect(() => {
    if (matchMedia("(pointer: fine)").matches) area.current?.focus();
  }, []);

  // Text sent over from the code panel ("ask about this selection").
  useEffect(
    () =>
      useUi.subscribe((state, prev) => {
        const ins = state.composerInsert;
        if (!ins || ins === prev.composerInsert) return;
        setText((t) => (t ? `${t.trimEnd()}\n\n${ins.text}` : ins.text));
        area.current?.focus();
      }),
    []
  );

  const submit = () => {
    if (!text.trim()) return;
    onSend(text.trim());
    drafts.delete(sessionId);
    setText("");
  };

  const canSend = !!text.trim();

  return (
    <div className="composer-wrap">
      <div className="composer">
        <textarea
          ref={area}
          className="composer-input"
          rows={1}
          value={text}
          placeholder={running ? "Queue a message for when it's done" : fresh ? "Describe the task" : "Ask for a change or a follow-up"}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            } else if (e.key === "Escape" && running) {
              e.preventDefault();
              onStop();
            }
          }}
          aria-label="Message"
        />
        <div className="composer-bar">
          <span className="rc-composer-note">{note}</span>
          <span className="code-spacer" />
          {running && (
            <Tooltip content="Stop (Esc)" relationship="label">
              <Button appearance={canSend ? "secondary" : "primary"} shape="circular" icon={<StopFilled />} onClick={onStop} />
            </Tooltip>
          )}
          {(!running || canSend) && (
            <Tooltip content={running ? "Queue message (Enter)" : "Send (Enter)"} relationship="label">
              <Button appearance="primary" shape="circular" icon={<ArrowUpFilled />} disabled={!canSend} onClick={submit} />
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Spinner, Tooltip } from "@fluentui/react-components";
import { CheckmarkFilled, DismissRegular } from "@fluentui/react-icons";
import { dictationLevels, useDictation } from "@/lib/dictation";

/**
 * What the composer shows while you dictate: the words as they're heard (the part still being worked out is
 * lighter), a live wave, the time, and cancel / done. Enter finishes, Escape cancels.
 */
export function DictationView({ base }: { base: string }) {
  const heard = useDictation((s) => s.heard);
  const stable = useDictation((s) => s.stable);
  const finishing = useDictation((s) => s.finishing);
  const stop = useDictation((s) => s.stop);
  const cancel = useDictation((s) => s.cancel);
  const box = useRef<HTMLDivElement>(null);

  const points = [...heard];
  const settled = points.slice(0, stable).join("");
  const tail = points.slice(stable).join("");
  const lead = base.trim() ? `${base.trimEnd()} ` : "";

  useEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [heard]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancel();
      } else if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        stop();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stop, cancel]);

  return (
    <div className="dictation">
      <div ref={box} className="dictation-text" aria-live="polite">
        {lead && <span>{lead}</span>}
        {heard ? (
          <>
            <span>{settled}</span>
            <span className="dictation-tail">{tail}</span>
          </>
        ) : (
          <span className="thinking-status dictation-listening">{finishing ? "Finishing" : "Listening"}</span>
        )}
      </div>
      <div className="dictation-bar">
        <Tooltip content="Cancel (Esc)" relationship="label">
          <Button appearance="subtle" shape="circular" icon={<DismissRegular />} onClick={cancel} aria-label="Cancel dictation" />
        </Tooltip>
        <Wave />
        <Clock />
        <Tooltip content={finishing ? "Finishing" : "Done (Enter)"} relationship="label">
          <Button
            className="composer-send"
            appearance="primary"
            shape="circular"
            icon={finishing ? <Spinner size="extra-tiny" appearance="inverted" /> : <CheckmarkFilled />}
            onClick={stop}
            disabled={finishing}
            aria-label={finishing ? "Finishing dictation" : "Done dictating"}
          />
        </Tooltip>
      </div>
    </div>
  );
}

function Clock() {
  const startedAt = useDictation((s) => s.startedAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);
  const secs = Math.max(0, Math.floor((now - startedAt) / 1000));
  return <span className="dictation-clock">{`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`}</span>;
}

/** Bars for the last couple of seconds of loudness, newest on the right; drawn each frame, outside React. */
function Wave() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      const c = canvas.current;
      const g = c?.getContext("2d");
      if (c && g) {
        const dpr = window.devicePixelRatio || 1;
        const w = c.clientWidth;
        const h = c.clientHeight;
        if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
          c.width = Math.round(w * dpr);
          c.height = Math.round(h * dpr);
        }
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, h);
        g.fillStyle = getComputedStyle(c).color;
        const n = dictationLevels.length;
        const step = w / n;
        const bar = Math.max(2, step * 0.45);
        for (let i = 0; i < n; i++) {
          const v = dictationLevels[i];
          const bh = Math.max(2, v * h);
          const x = i * step + (step - bar) / 2;
          g.globalAlpha = v > 0.02 ? 1 : 0.35;
          g.beginPath();
          g.roundRect(x, (h - bh) / 2, bar, bh, bar / 2);
          g.fill();
        }
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <canvas ref={canvas} className="dictation-wave" aria-hidden />;
}

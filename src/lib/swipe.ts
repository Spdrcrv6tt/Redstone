"use client";

import { useEffect } from "react";

/** True when `el` or a parent between it and `root` scrolls sideways (code blocks, tables, chip rows). */
function inSideScroller(el: Element | null, root: Element): boolean {
  for (let n = el; n && n !== root; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 1) {
      const o = getComputedStyle(n).overflowX;
      if (o === "auto" || o === "scroll") return true;
    }
  }
  return false;
}

/**
 * On a phone, a swipe right anywhere on the page opens the chat list and a swipe left closes it, as in the iPhone
 * app. Swipes that start in a text box or on something that scrolls sideways are left alone, and so are swipes
 * from the very edge, where the browser's own back gesture lives.
 */
export function useSwipeDrawer(enabled: boolean, open: boolean, setOpen: (open: boolean) => void) {
  useEffect(() => {
    if (!enabled) return;
    const root = document.body;
    let x0 = 0;
    let y0 = 0;
    let t0 = 0;
    let state: "idle" | "deciding" | "horizontal" | "off" = "idle";

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        state = "off";
        return;
      }
      const t = e.touches[0];
      const target = e.target as Element | null;
      const editable = target?.closest("textarea, input, [contenteditable='true']");
      if (editable || (!open && t.clientX < 24) || inSideScroller(target, root)) {
        state = "off";
        return;
      }
      x0 = t.clientX;
      y0 = t.clientY;
      t0 = e.timeStamp;
      state = "deciding";
    };
    const onMove = (e: TouchEvent) => {
      if (state !== "deciding") return;
      const t = e.touches[0];
      const dx = t.clientX - x0;
      const dy = t.clientY - y0;
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      // Mostly sideways, in the direction that does something; anything else is a scroll.
      state = Math.abs(dx) > 1.5 * Math.abs(dy) && (open ? dx < 0 : dx > 0) ? "horizontal" : "off";
    };
    // Once the swipe is ours, the browser shouldn't also scroll or go back with it.
    const onMoveClaim = (e: TouchEvent) => {
      if (state === "horizontal" && e.cancelable) e.preventDefault();
    };
    const onEnd = (e: TouchEvent) => {
      if (state === "horizontal") {
        const t = e.changedTouches[0];
        const dx = t.clientX - x0;
        const fast = Math.abs(dx) / Math.max(1, e.timeStamp - t0) > 0.4;
        if (Math.abs(dx) > 70 || (fast && Math.abs(dx) > 30)) setOpen(!open);
      }
      state = "idle";
    };

    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: true });
    document.addEventListener("touchmove", onMoveClaim, { passive: false });
    document.addEventListener("touchend", onEnd, { passive: true });
    document.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchmove", onMoveClaim);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onEnd);
    };
  }, [enabled, open, setOpen]);
}

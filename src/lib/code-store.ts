"use client";

import { create } from "zustand";
import { CodeError, codeApi, type SessionMeta } from "./code-agent";

/** What the Code page can show: the agent host's state and the session list. Each open session keeps its own events. */
interface CodeState {
  phase: "loading" | "ready" | "offline" | "access" | "error";
  /** Shown when phase is offline or error. */
  message: string;
  home: string;
  model: string;
  sessions: SessionMeta[];
  listLoaded: boolean;
  check: () => Promise<void>;
  refresh: () => Promise<void>;
  /** Refresh the list soon (at most every 2 s): titles, folders and context use change as sessions work. */
  refreshSoon: () => void;
  upsert: (meta: SessionMeta) => void;
  /** Route an API failure to the right screen. Returns true if it was handled here. */
  fail: (e: unknown) => boolean;
}

let lastRefresh = 0;
let inFlight: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

export const useCode = create<CodeState>()((set, get) => ({
  phase: "loading",
  message: "",
  home: "",
  model: "",
  sessions: [],
  listLoaded: false,

  async check() {
    try {
      const st = await codeApi.status();
      if (!st.online) {
        set({ phase: "offline", message: "Redstone Code isn't running on the PC." });
        return;
      }
      set({ phase: "ready", home: st.home ?? "", model: st.model ?? "" });
      await get().refresh();
    } catch (e) {
      if (!get().fail(e)) set({ phase: "error", message: (e as Error).message });
    }
  },

  async refresh() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const { sessions } = await codeApi.sessions();
        lastRefresh = Date.now();
        set({ sessions, listLoaded: true });
      } catch (e) {
        get().fail(e);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  },

  refreshSoon() {
    if (timer) return;
    const wait = Math.max(0, lastRefresh + 2000 - Date.now());
    timer = setTimeout(() => {
      timer = null;
      void get().refresh();
    }, wait);
  },

  upsert(meta) {
    const sessions = [meta, ...get().sessions.filter((s) => s.id !== meta.id)].sort((a, b) => b.updatedAt - a.updatedAt);
    set({ sessions });
  },

  fail(e) {
    if (!(e instanceof CodeError)) return false;
    if (e.kind === "login") {
      location.href = `/login?from=${encodeURIComponent(location.pathname)}`;
      return true;
    }
    if (e.kind === "access") {
      set({ phase: "access", message: e.message });
      return true;
    }
    if (e.kind === "offline") {
      set({ phase: "offline", message: e.message });
      return true;
    }
    return false;
  },
}));

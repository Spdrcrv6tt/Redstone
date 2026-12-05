"use client";

import { create } from "zustand";

export type PanelTarget =
  | { kind: "file"; path: string; messageId?: string }
  | { kind: "snippet"; code: string; lang: string; path?: string; messageId?: string; preview?: boolean };

interface UiState {
  sidebarOpen: boolean;
  settingsOpen: boolean;
  panel: PanelTarget | null;
  /** Bumped on every open so the panel remounts with fresh state. */
  panelTick: number;
  /** Text queued for the composer (e.g. "ask about this selection"). */
  composerInsert: { text: string; tick: number } | null;
  imageMode: boolean;
  setSidebar: (open: boolean) => void;
  toggleSidebar: () => void;
  setSettings: (open: boolean) => void;
  openPanel: (target: PanelTarget) => void;
  closePanel: () => void;
  insertIntoComposer: (text: string) => void;
  setImageMode: (on: boolean) => void;
}

export const useUi = create<UiState>()((set, get) => ({
  sidebarOpen: typeof window !== "undefined" ? window.innerWidth >= 900 : true,
  settingsOpen: false,
  panel: null,
  panelTick: 0,
  composerInsert: null,
  imageMode: false,
  setSidebar: (sidebarOpen) => set({ sidebarOpen }),
  toggleSidebar: () => set({ sidebarOpen: !get().sidebarOpen }),
  setSettings: (settingsOpen) => set({ settingsOpen }),
  openPanel: (panel) => set({ panel, panelTick: get().panelTick + 1 }),
  closePanel: () => set({ panel: null }),
  insertIntoComposer: (text) => set({ composerInsert: { text, tick: (get().composerInsert?.tick ?? 0) + 1 } }),
  setImageMode: (imageMode) => set({ imageMode }),
}));

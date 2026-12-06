"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ImageAspect, ImageQuality, SearchMode, ThinkLevel } from "./types";

export type ThemeChoice = "system" | "light" | "dark";

export interface Settings {
  theme: ThemeChoice;
  displayName: string;
  defaultModel: string;
  systemPrompt: string;
  /** null = the model's own default. */
  temperature: number | null;
  /** null = the model's own context window (the Qwen4 tag sets 128K; it kept its "-64k" name). */
  numCtx: number | null;
  /** Reasoning level per model name; missing = the model's default. */
  think: Record<string, ThinkLevel>;
  searchMode: SearchMode;
  imageTool: boolean;
  /** run_python: the model can run Python in the sandbox to check its work. */
  pythonTool: boolean;
  /** Saved memory: the model remembers facts across chats and reads them back. */
  memory: boolean;
  imageQuality: ImageQuality;
  imageAspect: ImageAspect;
  sendOnEnter: boolean;
  debug: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  displayName: "",
  defaultModel: "qwen4:35b-a3b-64k",
  systemPrompt: "",
  temperature: null,
  numCtx: null,
  think: {},
  searchMode: "auto",
  imageTool: true,
  pythonTool: true,
  memory: true,
  imageQuality: "photo",
  imageAspect: "square",
  sendOnEnter: true,
  debug: false,
};

interface SettingsStore extends Settings {
  update: (patch: Partial<Settings>) => void;
  setThink: (model: string, level: ThinkLevel) => void;
}

export const SETTINGS_KEY = "redstone-settings-v2";

export const useSettings = create<SettingsStore>()(
  persist(
    (set) => ({
      ...DEFAULT_SETTINGS,
      update: (patch) => set(patch),
      setThink: (model, level) => set((s) => ({ think: { ...s.think, [model]: level } })),
    }),
    {
      name: SETTINGS_KEY,
      version: 1,
      partialize: (s): Settings => Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((k) => [k, s[k as keyof Settings]])) as unknown as Settings,
      merge: (persisted, current) => ({ ...current, ...(persisted as Partial<Settings>) }),
    }
  )
);

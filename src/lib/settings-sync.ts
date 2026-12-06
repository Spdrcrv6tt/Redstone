"use client";

import { api } from "./api";
import { useSettings, type Settings } from "./settings";

/** Preferences that follow the account (the iOS app reads the same ones). Theme and Enter behaviour stay per device. */
const SHARED: (keyof Settings)[] = [
  "displayName",
  "defaultModel",
  "systemPrompt",
  "temperature",
  "numCtx",
  "think",
  "searchMode",
  "imageTool",
  "pythonTool",
  "memory",
  "imageQuality",
  "imageAspect",
];

let started = false;

function pick(s: Settings): Record<string, unknown> {
  return Object.fromEntries(SHARED.map((k) => [k, s[k]]));
}

export async function startSettingsSync(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const { settings } = await api.settings();
    if (Object.keys(settings).length) {
      const patch: Partial<Settings> = {};
      for (const k of SHARED) if (k in settings) (patch as Record<string, unknown>)[k] = settings[k];
      useSettings.getState().update(patch);
    } else {
      await api.saveSettings(pick(useSettings.getState()));
    }
  } catch {
    /* offline or older server: keep local settings */
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = JSON.stringify(pick(useSettings.getState()));
  useSettings.subscribe((s) => {
    const next = JSON.stringify(pick(s));
    if (next === last) return;
    last = next;
    clearTimeout(timer);
    timer = setTimeout(() => void api.saveSettings(JSON.parse(next)).catch(() => undefined), 600);
  });
}

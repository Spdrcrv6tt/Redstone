"use client";

import { useEffect, useSyncExternalStore } from "react";
import { FluentProvider, Toaster } from "@fluentui/react-components";
import { darkTheme, lightTheme } from "@/lib/theme";
import { useSettings } from "@/lib/settings";

export const TOASTER_ID = "redstone-toaster";

const noopSubscribe = () => () => {};

function subscribeDark(cb: () => void) {
  const mq = matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

export function Providers({ children }: { children: React.ReactNode }) {
  const choice = useSettings((s) => s.theme);
  const systemDark = useSyncExternalStore(
    subscribeDark,
    () => matchMedia("(prefers-color-scheme: dark)").matches,
    () => false
  );
  // False during the server render, true in the browser.
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);

  const mode = choice === "system" ? (systemDark ? "dark" : "light") : choice;
  useEffect(() => {
    document.documentElement.dataset.theme = mode;
    document.documentElement.style.colorScheme = mode;
  }, [mode]);

  // Everything below reads IndexedDB and localStorage, so it renders on the client only.
  if (!mounted) return null;
  return (
    <FluentProvider theme={mode === "dark" ? darkTheme : lightTheme}>
      {/* The class lives on a wrapper: Fluent copies the provider's own classes onto every portal node. */}
      <div className="app-root">{children}</div>
      <Toaster toasterId={TOASTER_ID} position="bottom-end" pauseOnHover />
    </FluentProvider>
  );
}

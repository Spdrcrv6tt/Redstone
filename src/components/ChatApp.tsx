"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Spinner,
  Tooltip,
  makeStyles,
  tokens,
  mergeClasses,
} from "@fluentui/react-components";
import { CodeRegular, ComposeRegular, DismissRegular, NavigationRegular } from "@fluentui/react-icons";
import { useChat } from "@/lib/chat";
import { useUi } from "@/lib/ui";
import { Sidebar } from "./Sidebar";
import { Thread } from "./Thread";
import { Composer } from "./Composer";
import { EmptyState } from "./EmptyState";
import { ModelPicker } from "./ModelPicker";

// The code panel carries the whole CodeMirror editor; it loads when the panel first opens, not with the page.
// If it can't load (offline, or a deploy removed the file since this page opened), it says so instead of taking the
// page down: the app has no error boundary.
const CodePanel = dynamic(
  () =>
    import("./CodePanel").then(
      (m) => m.CodePanel,
      () => PanelUnavailable,
    ),
  { ssr: false },
);

// Settings, the same way: it loads the first time it opens (most visits never open it), then stays mounted so it can
// animate closed.
const SettingsDialog = dynamic(
  () =>
    import("./SettingsDialog").then(
      (m) => m.SettingsDialog,
      () => SettingsUnavailable,
    ),
  { ssr: false },
);

function SettingsUnavailable() {
  const open = useUi((u) => u.settingsOpen);
  const setSettings = useUi((u) => u.setSettings);
  return (
    <Dialog open={open} onOpenChange={(_, d) => setSettings(d.open)}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Settings didn&apos;t load</DialogTitle>
          <DialogContent>Reload the page to open them.</DialogContent>
          <DialogActions>
            <Button onClick={() => setSettings(false)}>Close</Button>
            <Button appearance="primary" onClick={() => location.reload()}>
              Reload
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function PanelUnavailable() {
  const closePanel = useUi((s) => s.closePanel);
  return (
    <MessageBar intent="warning" style={{ margin: 12, alignSelf: "flex-start" }}>
      <MessageBarBody>The code panel didn&apos;t load. Reload the page to open it.</MessageBarBody>
      <MessageBarActions containerAction={<Button appearance="transparent" icon={<DismissRegular />} aria-label="Close" onClick={closePanel} />}>
        <Button onClick={() => location.reload()}>Reload</Button>
      </MessageBarActions>
    </MessageBar>
  );
}

const useStyles = makeStyles({
  shell: {
    display: "flex",
    height: "100dvh",
    overflow: "hidden",
    backgroundColor: "var(--rs-page)",
    color: tokens.colorNeutralForeground1,
  },
  main: { flex: "1 1 auto", minWidth: 0, display: "flex", flexDirection: "column", position: "relative" },
  // The iPhone app's top bar: a round chats button, the model as a pill, new chat and the code panel in a
  // capsule. No title and no rule under it; the chat's title is the tab's.
  header: {
    height: "64px",
    flex: "0 0 auto",
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "0 16px",
  },
  body: { flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column" },
  loading: { margin: "auto" },
  error: { maxWidth: "820px", width: "calc(100% - 32px)", margin: "0 auto 8px" },
});

export function ChatApp() {
  const s = useStyles();
  const ready = useChat((st) => st.ready);
  const init = useChat((st) => st.init);
  const activeId = useChat((st) => st.activeId);
  const hasMessages = useChat((st) => st.messages.length > 0 || !!st.live || st.loadingConversation);
  const error = useChat((st) => st.error);
  const clearError = useChat((st) => st.clearError);
  const title = useChat((st) => st.metas.find((m) => m.id === st.activeId)?.title ?? "New chat");
  const newChat = useChat((st) => st.newChat);
  const stop = useChat((st) => st.stop);
  const sidebarOpen = useUi((u) => u.sidebarOpen);
  const toggleSidebar = useUi((u) => u.toggleSidebar);
  const panel = useUi((u) => u.panel);
  const openPanel = useUi((u) => u.openPanel);
  const closePanel = useUi((u) => u.closePanel);
  const panelKey = useUi((u) => u.panelTick);
  const settingsOpen = useUi((u) => u.settingsOpen);
  const [settingsUsed, setSettingsUsed] = useState(false);
  if (settingsOpen && !settingsUsed) setSettingsUsed(true);

  useEffect(() => {
    void init();
  }, [init]);

  // Catch up when the page comes back after a while (a phone switching apps) or the network returns.
  useEffect(() => {
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > 5000) void useChat.getState().resume();
    };
    const onOnline = () => void useChat.getState().resume();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  useEffect(() => {
    document.title = activeId ? `${title} - Redstone` : "Redstone";
  }, [activeId, title]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        newChat();
      } else if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
      } else if (mod && e.key === "\\") {
        e.preventDefault();
        if (panel) closePanel();
        else openPanel({ kind: "snippet", code: "", lang: "" });
      } else if (e.key === "Escape" && useChat.getState().live) {
        stop();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newChat, toggleSidebar, stop, panel, openPanel, closePanel]);

  return (
    <div className={s.shell}>
      <Sidebar />
      <main className={s.main}>
        <header className={s.header}>
          {!sidebarOpen && (
            <Tooltip content="Chats (Ctrl+B)" relationship="label">
              <Button className="header-circle" appearance="subtle" shape="circular" icon={<NavigationRegular />} onClick={toggleSidebar} />
            </Tooltip>
          )}
          <ModelPicker inHeader />
          <span className="code-spacer" />
          <div className="header-capsule">
            <Tooltip content="New chat (Ctrl+Shift+O)" relationship="label">
              <Button appearance="subtle" shape="circular" icon={<ComposeRegular />} onClick={newChat} />
            </Tooltip>
            <Tooltip content={panel ? "Close code panel (Ctrl+\\)" : "Open code panel (Ctrl+\\)"} relationship="label">
              <Button
                appearance={panel ? "secondary" : "subtle"}
                shape="circular"
                icon={<CodeRegular />}
                onClick={() => (panel ? closePanel() : openPanel({ kind: "snippet", code: "", lang: "" }))}
              />
            </Tooltip>
          </div>
        </header>
        <div className={mergeClasses(s.body)}>
          {!ready ? (
            <Spinner className={s.loading} size="small" label="Loading your chats" />
          ) : hasMessages ? (
            <>
              <Thread />
              {error && (
                <MessageBar intent="error" className={s.error}>
                  <MessageBarBody>{error}</MessageBarBody>
                  <MessageBarActions containerAction={<Button appearance="transparent" icon={<DismissRegular />} aria-label="Dismiss" onClick={clearError} />} />
                </MessageBar>
              )}
              <Composer key={activeId ?? "new"} />
            </>
          ) : (
            <>
              {error && (
                <MessageBar intent="error" className={s.error}>
                  <MessageBarBody>{error}</MessageBarBody>
                  <MessageBarActions containerAction={<Button appearance="transparent" icon={<DismissRegular />} aria-label="Dismiss" onClick={clearError} />} />
                </MessageBar>
              )}
              <EmptyState />
            </>
          )}
        </div>
      </main>
      {panel && <CodePanel key={panelKey} />}
      {settingsUsed && <SettingsDialog />}
    </div>
  );
}

"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button, Spinner, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { ComposeRegular, LockClosedRegular, PanelLeftExpandRegular, PlugDisconnectedRegular } from "@fluentui/react-icons";
import { useCode } from "@/lib/code-store";
import { useUi } from "@/lib/ui";
import { CodePanel } from "../CodePanel";
import { CodeSidebar } from "./CodeSidebar";

const useStyles = makeStyles({
  shell: {
    display: "flex",
    height: "100dvh",
    overflow: "hidden",
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
  },
  main: { flex: "1 1 auto", minWidth: 0, display: "flex", flexDirection: "column", position: "relative" },
  header: {
    height: "48px",
    flex: "0 0 auto",
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    padding: `0 ${tokens.spacingHorizontalS}`,
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  title: {
    flex: "1 1 auto",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    paddingLeft: tokens.spacingHorizontalXS,
  },
  titleText: {
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightSemibold,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  subtitle: {
    fontSize: tokens.fontSizeBase100,
    fontFamily: tokens.fontFamilyMonospace,
    color: tokens.colorNeutralForeground3,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    direction: "rtl",
    textAlign: "left",
  },
  body: { flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column" },
  loading: { margin: "auto" },
  gate: {
    margin: "auto",
    maxWidth: "440px",
    padding: `${tokens.spacingVerticalXXL} ${tokens.spacingHorizontalL}`,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: tokens.spacingVerticalM,
  },
  gateIcon: { fontSize: "28px", color: tokens.colorNeutralForeground3 },
  gateTitle: { margin: 0, fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, lineHeight: tokens.lineHeightBase500, textWrap: "balance" },
  gateText: { margin: 0, color: tokens.colorNeutralForeground2, fontSize: tokens.fontSizeBase300, lineHeight: tokens.lineHeightBase300 },
});

/** The 48 px bar over the Code page: sidebar buttons when it's hidden, a title, and whatever the page adds on the right. */
export function CodeHeader({ title, subtitle, subtitleTitle, children }: { title: string; subtitle?: string; subtitleTitle?: string; children?: React.ReactNode }) {
  const s = useStyles();
  const router = useRouter();
  const sidebarOpen = useUi((u) => u.sidebarOpen);
  const toggleSidebar = useUi((u) => u.toggleSidebar);
  return (
    <header className={s.header}>
      {!sidebarOpen && (
        <>
          <Tooltip content="Show sidebar (Ctrl+B)" relationship="label">
            <Button appearance="subtle" icon={<PanelLeftExpandRegular />} onClick={toggleSidebar} />
          </Tooltip>
          <Tooltip content="New session (Ctrl+Shift+O)" relationship="label">
            <Button appearance="subtle" icon={<ComposeRegular />} onClick={() => router.push("/code")} />
          </Tooltip>
        </>
      )}
      <div className={s.title}>
        <div className={s.titleText}>{title}</div>
        {subtitle && (
          <div className={s.subtitle} title={subtitleTitle ?? subtitle}>
            {/* The bidi mark keeps a leading backslash or drive letter where it belongs under rtl truncation. */}
            {`‎${subtitle}‎`}
          </div>
        )}
      </div>
      {children}
    </header>
  );
}

function Gate() {
  const s = useStyles();
  const phase = useCode((c) => c.phase);
  const message = useCode((c) => c.message);
  const check = useCode((c) => c.check);
  const pathname = usePathname();

  if (phase === "access") {
    return (
      <div className={s.gate}>
        <LockClosedRegular className={s.gateIcon} />
        <h1 className={s.gateTitle}>Sign in with Cloudflare Access</h1>
        <p className={s.gateText}>Redstone Code has its own sign-in through Cloudflare Access. Sign in there and this page opens as usual.</p>
        {/* A full page load, so Cloudflare can show its sign-in. */}
        <Button as="a" appearance="primary" href={pathname?.startsWith("/code") ? pathname : "/code"}>
          Sign in with Cloudflare Access
        </Button>
      </div>
    );
  }
  const offline = phase === "offline";
  return (
    <div className={s.gate}>
      <PlugDisconnectedRegular className={s.gateIcon} />
      <h1 className={s.gateTitle}>{offline ? "Redstone Code isn't running on the PC" : "Couldn't load Redstone Code"}</h1>
      <p className={s.gateText}>
        {offline
          ? message && message !== "Redstone Code isn't running on the PC."
            ? message
            : "Your sessions are safe on the PC and come back when it starts. This page checks again every 10 seconds."
          : message}
      </p>
      <Button onClick={() => void check()}>Check again</Button>
    </div>
  );
}

export function CodeShell({ children }: { children: React.ReactNode }) {
  const s = useStyles();
  const router = useRouter();
  const phase = useCode((c) => c.phase);
  const check = useCode((c) => c.check);
  const refresh = useCode((c) => c.refresh);
  const anyRunning = useCode((c) => c.sessions.some((m) => m.status === "running"));
  const toggleSidebar = useUi((u) => u.toggleSidebar);
  const panel = useUi((u) => u.panel);
  const panelKey = useUi((u) => u.panelTick);

  useEffect(() => {
    void check();
  }, [check]);

  // Keep the list current: often while something is working, now and then otherwise, and when the tab comes back.
  useEffect(() => {
    if (phase === "offline" || phase === "error") {
      const t = setInterval(() => void check(), 10_000);
      return () => clearInterval(t);
    }
    if (phase !== "ready") return;
    const t = setInterval(() => void refresh(), anyRunning ? 4000 : 20_000);
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [phase, anyRunning, check, refresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        router.push("/code");
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, toggleSidebar]);

  return (
    <div className={s.shell}>
      <CodeSidebar />
      <main className={s.main}>
        {phase === "ready" ? (
          children
        ) : (
          <>
            <CodeHeader title="Redstone Code" />
            <div className={s.body}>{phase === "loading" ? <Spinner className={s.loading} size="small" label="Connecting to the PC" /> : <Gate />}</div>
          </>
        )}
      </main>
      {panel && <CodePanel key={panelKey} />}
    </div>
  );
}

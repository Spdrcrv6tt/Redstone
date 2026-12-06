"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  Button,
  Drawer,
  DrawerBody,
  DrawerFooter,
  DrawerHeader,
  SearchBox,
  Spinner,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import { ChatRegular, ComposeRegular, PanelLeftContractRegular, SignOutRegular } from "@fluentui/react-icons";
import { useCode } from "@/lib/code-store";
import { shortPath, when, type SessionMeta } from "@/lib/code-agent";
import { useUi } from "@/lib/ui";
import { useMediaQuery } from "@/lib/hooks";

const useStyles = makeStyles({
  drawer: { width: "272px", backgroundColor: "var(--rs-side)", borderRight: "none" },
  header: { paddingBottom: tokens.spacingVerticalS },
  brandRow: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
  brand: { display: "flex", alignItems: "center", gap: "10px", flex: "1 1 auto", fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase400 },
  mark: { width: "22px", height: "22px" },
  newSession: { width: "100%", justifyContent: "flex-start", marginTop: tokens.spacingVerticalS },
  nav: { width: "100%", justifyContent: "flex-start", marginTop: "2px" },
  // overflow: the focus underline would run straight past the pill's round ends.
  search: { width: "100%", maxWidth: "unset", marginTop: tokens.spacingVerticalS, borderRadius: "999px", overflow: "clip", backgroundColor: "var(--rs-card)" },
  body: { paddingLeft: tokens.spacingHorizontalS, paddingRight: tokens.spacingHorizontalS },
  group: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
    padding: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalS} ${tokens.spacingVerticalXS}`,
  },
  item: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    padding: "6px 8px",
    borderRadius: "10px",
    color: tokens.colorNeutralForeground2,
    textDecoration: "none",
    ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover },
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  itemActive: { backgroundColor: "var(--rs-row-active)", color: tokens.colorNeutralForeground1 },
  line: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS, minWidth: 0 },
  title: { flex: "1 1 auto", minWidth: 0, fontSize: tokens.fontSizeBase300, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  sub: { display: "flex", gap: tokens.spacingHorizontalS, fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, minWidth: 0 },
  folder: { flex: "1 1 auto", minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", fontFamily: tokens.fontFamilyMonospace, fontSize: "11.5px" },
  time: { flex: "0 0 auto", fontVariantNumeric: "tabular-nums" },
  empty: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, padding: tokens.spacingHorizontalS },
  footer: { display: "flex", flexDirection: "column", alignItems: "stretch", gap: "2px", borderTop: "1px solid var(--rs-hairline)" },
  footerButton: { justifyContent: "flex-start" },
});

function groupLabel(ts: number): string {
  const day = 86_400_000;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  if (ts >= today) return "Today";
  if (ts >= today - day) return "Yesterday";
  if (ts >= today - 7 * day) return "Previous 7 days";
  if (ts >= today - 30 * day) return "Previous 30 days";
  return new Date(ts).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

export function CodeSidebar() {
  const s = useStyles();
  const router = useRouter();
  const params = useParams<{ id?: string }>();
  const activeId = params?.id;
  const sessions = useCode((c) => c.sessions);
  const listLoaded = useCode((c) => c.listLoaded);
  const home = useCode((c) => c.home);
  const sidebarOpen = useUi((u) => u.sidebarOpen);
  const setSidebar = useUi((u) => u.setSidebar);
  const narrow = useMediaQuery("(max-width: 899px)");
  const [query, setQuery] = useState("");

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? sessions.filter((m) => m.title.toLowerCase().includes(q) || m.cwd.toLowerCase().includes(q)) : sessions;
    const out: { label: string; items: SessionMeta[] }[] = [];
    for (const m of list) {
      const label = groupLabel(m.updatedAt);
      const g = out.at(-1);
      if (g?.label === label) g.items.push(m);
      else out.push({ label, items: [m] });
    }
    return out;
  }, [sessions, query]);

  const closeIfNarrow = () => {
    if (narrow) setSidebar(false);
  };

  const signOut = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    location.href = "/login";
  };

  return (
    <Drawer
      type={narrow ? "overlay" : "inline"}
      open={sidebarOpen}
      onOpenChange={(_, d) => setSidebar(d.open)}
      className={s.drawer}
      position="start"
    >
      <DrawerHeader className={s.header}>
        <div className={s.brandRow}>
          <div className={s.brand}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/mark.svg" alt="" className={s.mark} />
            Redstone Code
          </div>
          <Tooltip content="Hide sidebar (Ctrl+B)" relationship="label">
            <Button appearance="subtle" icon={<PanelLeftContractRegular />} onClick={() => setSidebar(false)} />
          </Tooltip>
        </div>
        <Tooltip content="Ctrl+Shift+O" relationship="description">
          <Button
            className={s.newSession}
            appearance="subtle"
            icon={<ComposeRegular />}
            onClick={() => {
              router.push("/code");
              closeIfNarrow();
            }}
          >
            New session
          </Button>
        </Tooltip>
        {/* A full page load: the chat app is its own page. */}
        <Button as="a" href="/" className={s.nav} appearance="subtle" icon={<ChatRegular />}>
          Chat
        </Button>
        <SearchBox className={s.search} appearance="filled-lighter" placeholder="Search sessions" value={query} onChange={(_, d) => setQuery(d.value)} />
      </DrawerHeader>
      <DrawerBody className={s.body}>
        {listLoaded && !sessions.length && <div className={s.empty}>Your sessions will show up here.</div>}
        {sessions.length > 0 && !groups.length && <div className={s.empty}>No sessions match “{query}”.</div>}
        {groups.map((g) => (
          <section key={g.label} aria-label={g.label}>
            <div className={s.group}>{g.label}</div>
            {g.items.map((m) => (
              <Link
                key={m.id}
                href={`/code/${m.id}`}
                className={mergeClasses(s.item, m.id === activeId && s.itemActive)}
                aria-current={m.id === activeId ? "page" : undefined}
                onClick={closeIfNarrow}
              >
                <span className={s.line}>
                  <span className={s.title} title={m.title}>
                    {m.title}
                  </span>
                  {m.status === "running" && <Spinner size="extra-tiny" aria-label="Working" />}
                </span>
                <span className={s.sub}>
                  <span className={s.folder} title={m.cwd}>
                    {shortPath(m.cwd, home)}
                  </span>
                  <span className={s.time}>{when(m.updatedAt)}</span>
                </span>
              </Link>
            ))}
          </section>
        ))}
      </DrawerBody>
      <DrawerFooter className={s.footer}>
        <Button className={s.footerButton} appearance="subtle" icon={<SignOutRegular />} onClick={() => void signOut()}>
          Sign out
        </Button>
      </DrawerFooter>
    </Drawer>
  );
}

"use client";

import { useMemo, useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Drawer,
  DrawerBody,
  DrawerFooter,
  DrawerHeader,
  Input,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  SearchBox,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowDownloadRegular,
  CodeBlockRegular,
  ComposeRegular,
  DeleteRegular,
  MoreHorizontalRegular,
  PanelLeftContractRegular,
  RenameRegular,
  SettingsRegular,
  SignOutRegular,
} from "@fluentui/react-icons";
import { useChat } from "@/lib/chat";
import { useUi } from "@/lib/ui";
import { api } from "@/lib/api";
import { useMediaQuery } from "@/lib/hooks";
import type { ConversationMeta, Message } from "@/lib/types";

const useStyles = makeStyles({
  drawer: { width: "272px", backgroundColor: tokens.colorNeutralBackground2, borderRight: `1px solid ${tokens.colorNeutralStroke3}` },
  header: { paddingBottom: tokens.spacingVerticalS },
  brandRow: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
  brand: { display: "flex", alignItems: "center", gap: "10px", flex: "1 1 auto", fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase400 },
  mark: { width: "22px", height: "22px" },
  newChat: { width: "100%", justifyContent: "flex-start", marginTop: tokens.spacingVerticalS },
  nav: { width: "100%", justifyContent: "flex-start", marginTop: "2px" },
  search: { width: "100%", maxWidth: "unset", marginTop: tokens.spacingVerticalS },
  body: { paddingLeft: tokens.spacingHorizontalS, paddingRight: tokens.spacingHorizontalS },
  group: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
    padding: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalS} ${tokens.spacingVerticalXS}`,
  },
  item: {
    display: "flex",
    alignItems: "center",
    borderRadius: tokens.borderRadiusMedium,
    color: tokens.colorNeutralForeground2,
    ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  itemActive: { backgroundColor: tokens.colorSubtleBackgroundSelected, color: tokens.colorNeutralForeground1 },
  itemButton: {
    flex: "1 1 auto",
    minWidth: 0,
    textAlign: "left",
    background: "none",
    border: "none",
    color: "inherit",
    font: "inherit",
    fontSize: tokens.fontSizeBase300,
    padding: "7px 8px",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    cursor: "pointer",
    borderRadius: tokens.borderRadiusMedium,
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  more: { flex: "0 0 auto" },
  empty: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, padding: tokens.spacingHorizontalS },
  footer: { display: "flex", flexDirection: "column", alignItems: "stretch", gap: "2px", borderTop: `1px solid ${tokens.colorNeutralStroke3}` },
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

export function toMarkdown(meta: ConversationMeta, messages: Message[]): string {
  const out = [`# ${meta.title}`, ""];
  for (const m of messages) {
    out.push(m.role === "user" ? "## You" : `## ${m.model ?? "Assistant"}`, "");
    if (m.attachments?.length) out.push(`_Attached: ${m.attachments.map((a) => a.path || a.name).join(", ")}_`, "");
    if (m.content) out.push(m.content, "");
    for (const img of m.images ?? []) if (img.url) out.push(`![${img.spec.prompt.slice(0, 80)}](${location.origin}${img.url})`, "");
    const sources = m.tools?.flatMap((t) => t.sources ?? []) ?? [];
    if (sources.length) out.push("Sources:", ...sources.map((src, i) => `${i + 1}. [${src.title}](${src.url})`), "");
  }
  return out.join("\n");
}

function download(name: string, text: string, type = "text/markdown") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Sidebar() {
  const s = useStyles();
  const metas = useChat((st) => st.metas);
  const activeId = useChat((st) => st.activeId);
  const open = useChat((st) => st.open);
  const newChat = useChat((st) => st.newChat);
  const rename = useChat((st) => st.rename);
  const remove = useChat((st) => st.remove);
  const sidebarOpen = useUi((u) => u.sidebarOpen);
  const setSidebar = useUi((u) => u.setSidebar);
  const setSettings = useUi((u) => u.setSettings);
  const narrow = useMediaQuery("(max-width: 899px)");
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<ConversationMeta | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleting, setDeleting] = useState<ConversationMeta | null>(null);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? metas.filter((m) => m.title.toLowerCase().includes(q)) : metas;
    const out: { label: string; items: ConversationMeta[] }[] = [];
    for (const m of list) {
      const label = groupLabel(m.updatedAt);
      const g = out.at(-1);
      if (g?.label === label) g.items.push(m);
      else out.push({ label, items: [m] });
    }
    return out;
  }, [metas, query]);

  const pick = (fn: () => void) => {
    fn();
    if (narrow) setSidebar(false);
  };

  const exportChat = async (meta: ConversationMeta) => {
    const md = toMarkdown(meta, (await api.conversation(meta.id)).messages);
    download(`${meta.title.replace(/[^\w\- ]+/g, "").trim().slice(0, 60) || "chat"}.md`, md);
  };

  const signOut = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    location.href = "/login";
  };

  return (
    <>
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
              Redstone
            </div>
            <Tooltip content="Hide sidebar (Ctrl+B)" relationship="label">
              <Button appearance="subtle" icon={<PanelLeftContractRegular />} onClick={() => setSidebar(false)} />
            </Tooltip>
          </div>
          <Tooltip content="Ctrl+Shift+O" relationship="description">
            <Button className={s.newChat} appearance="secondary" icon={<ComposeRegular />} onClick={() => pick(newChat)}>
              New chat
            </Button>
          </Tooltip>
          {/* A full page load, so Cloudflare Access can ask for its sign-in on the way in. */}
          <Button as="a" href="/code" className={s.nav} appearance="subtle" icon={<CodeBlockRegular />}>
            Code
          </Button>
          <SearchBox
            className={s.search}
            placeholder="Search chats"
            size="small"
            value={query}
            onChange={(_, d) => setQuery(d.value)}
          />
        </DrawerHeader>
        <DrawerBody className={s.body}>
          {!metas.length && <div className={s.empty}>Your chats will show up here.</div>}
          {metas.length > 0 && !groups.length && <div className={s.empty}>No chats match â€œ{query}â€.</div>}
          {groups.map((g) => (
            <section key={g.label} aria-label={g.label}>
              <div className={s.group}>{g.label}</div>
              {g.items.map((m) => (
                <div key={m.id} className={mergeClasses(s.item, "rs-row", m.id === activeId && s.itemActive)}>
                  <button className={s.itemButton} title={m.title} onClick={() => pick(() => void open(m.id))}>
                    {m.title}
                  </button>
                  <Menu positioning="below-end">
                    <MenuTrigger disableButtonEnhancement>
                      <Button
                        className={mergeClasses("rs-reveal", s.more)}
                        appearance="transparent"
                        size="small"
                        icon={<MoreHorizontalRegular />}
                        aria-label={`Options for ${m.title}`}
                      />
                    </MenuTrigger>
                    <MenuPopover>
                      <MenuList>
                        <MenuItem
                          icon={<RenameRegular />}
                          onClick={() => {
                            setRenameValue(m.title);
                            setRenaming(m);
                          }}
                        >
                          Rename
                        </MenuItem>
                        <MenuItem icon={<ArrowDownloadRegular />} onClick={() => void exportChat(m)}>
                          Export as Markdown
                        </MenuItem>
                        <MenuItem icon={<DeleteRegular />} onClick={() => setDeleting(m)}>
                          Delete
                        </MenuItem>
                      </MenuList>
                    </MenuPopover>
                  </Menu>
                </div>
              ))}
            </section>
          ))}
        </DrawerBody>
        <DrawerFooter className={s.footer}>
          <Button className={s.footerButton} appearance="subtle" icon={<SettingsRegular />} onClick={() => setSettings(true)}>
            Settings
          </Button>
          <Button className={s.footerButton} appearance="subtle" icon={<SignOutRegular />} onClick={() => void signOut()}>
            Sign out
          </Button>
        </DrawerFooter>
      </Drawer>

      <Dialog open={!!renaming} onOpenChange={(_, d) => !d.open && setRenaming(null)}>
        <DialogSurface>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (renaming) void rename(renaming.id, renameValue);
              setRenaming(null);
            }}
          >
            <DialogBody>
              <DialogTitle>Rename chat</DialogTitle>
              <DialogContent>
                <Input autoFocus value={renameValue} onChange={(_, d) => setRenameValue(d.value)} style={{ width: "100%" }} />
              </DialogContent>
              <DialogActions>
                <Button appearance="secondary" onClick={() => setRenaming(null)}>
                  Cancel
                </Button>
                <Button appearance="primary" type="submit">
                  Save
                </Button>
              </DialogActions>
            </DialogBody>
          </form>
        </DialogSurface>
      </Dialog>

      <Dialog open={!!deleting} onOpenChange={(_, d) => !d.open && setDeleting(null)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Delete this chat?</DialogTitle>
            <DialogContent>
              â€œ{deleting?.title}â€ and its attachments will be deleted from Redstone on every device. This can’t be undone.
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setDeleting(null)}>
                Cancel
              </Button>
              <Button
                appearance="primary"
                onClick={() => {
                  if (deleting) void remove(deleting.id);
                  setDeleting(null);
                }}
              >
                Delete
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
}

export { download };

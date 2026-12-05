"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Button,
  Field,
  Input,
  Menu,
  MenuGroup,
  MenuGroupHeader,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarBody,
  Spinner,
  Toast,
  ToastBody,
  ToastTitle,
  Tooltip,
  makeStyles,
  tokens,
  useToastController,
} from "@fluentui/react-components";
import { ArrowUpFilled, BrainCircuitRegular, FolderRegular } from "@fluentui/react-icons";
import { useCode } from "@/lib/code-store";
import { THINK_LEVELS, codeApi, samePath, shortPath, thinkLabel, when, type Think } from "@/lib/code-agent";
import { TOASTER_ID } from "../Providers";
import { CodeHeader } from "./CodeShell";

const useStyles = makeStyles({
  folder: { margin: `0 16px ${tokens.spacingVerticalM}` },
  error: { margin: `0 16px ${tokens.spacingVerticalM}` },
});

/** Remembered for this tab only, so a second session in the same folder is quick to start. */
let lastFolder = "";
let lastThink: Think = "medium";

export function NewSession() {
  const s = useStyles();
  const router = useRouter();
  const home = useCode((c) => c.home);
  const model = useCode((c) => c.model);
  const sessions = useCode((c) => c.sessions);
  const upsert = useCode((c) => c.upsert);
  const fail = useCode((c) => c.fail);
  const { dispatchToast } = useToastController(TOASTER_ID);
  const [folder, setFolder] = useState(() => lastFolder || home);
  const [think, setThink] = useState<Think>(lastThink);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  const recentFolders = useMemo(() => [...new Set(sessions.map((m) => m.startCwd))].slice(0, 12), [sessions]);
  const recent = sessions.slice(0, 5);

  useEffect(() => {
    document.title = "Redstone Code";
    if (matchMedia("(pointer: fine)").matches) area.current?.focus();
  }, []);

  useEffect(() => {
    const el = area.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
    }
  }, [text]);

  const start = async () => {
    if (busy) return;
    const cwd = folder.trim() || home;
    setBusy(true);
    setError(null);
    try {
      const { session } = await codeApi.create({ cwd, think, ...(text.trim() ? { text: text.trim() } : {}) });
      lastFolder = cwd;
      lastThink = think;
      upsert(session);
      if (!samePath(session.startCwd, cwd)) {
        dispatchToast(
          <Toast>
            <ToastTitle>That folder wasn’t found</ToastTitle>
            <ToastBody>The session started in {session.startCwd} instead.</ToastBody>
          </Toast>,
          { intent: "warning" }
        );
      }
      router.push(`/code/${session.id}`);
    } catch (e) {
      if (!fail(e)) setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <>
      <CodeHeader title="New session" />
      <div className="empty">
        <div className="empty-inner">
          <h1 className="empty-title">What should we work on?</h1>
          <p className="empty-model">It runs on your PC as you, with full access to files and programs{model ? `. Model: ${model}` : ""}.</p>
          <Field className={s.folder} label="Working folder">
            <Input
              value={folder}
              onChange={(_, d) => setFolder(d.value)}
              placeholder={home}
              contentBefore={<FolderRegular />}
              list="rc-recent-folders"
              spellCheck={false}
              autoComplete="off"
              aria-label="Working folder"
            />
          </Field>
          <datalist id="rc-recent-folders">
            {recentFolders.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
          {error && (
            <MessageBar intent="error" className={s.error}>
              <MessageBarBody>{error}</MessageBarBody>
            </MessageBar>
          )}
          <div className="composer-wrap rc-new-composer">
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                void start();
              }}
            >
              <textarea
                ref={area}
                className="composer-input"
                rows={2}
                value={text}
                placeholder="Describe the task"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void start();
                  }
                }}
                aria-label="Task"
              />
              <div className="composer-bar">
                <Menu checkedValues={{ think: [String(think)] }} onCheckedValueChange={(_, d) => setThink((d.checkedItems[0] === "false" ? false : d.checkedItems[0]) as Think)} positioning="above-start">
                  <MenuTrigger disableButtonEnhancement>
                    <Tooltip content="How long the model reasons before each step" relationship="description">
                      <Button appearance="subtle" size="small" icon={<BrainCircuitRegular />}>
                        {thinkLabel(think)}
                      </Button>
                    </Tooltip>
                  </MenuTrigger>
                  <MenuPopover>
                    <MenuList>
                      <MenuGroup>
                        <MenuGroupHeader>Reasoning</MenuGroupHeader>
                        {THINK_LEVELS.map((l) => (
                          <MenuItemRadio key={String(l.value)} name="think" value={String(l.value)}>
                            {l.label}
                            {l.value === "medium" ? " (default)" : ""}
                          </MenuItemRadio>
                        ))}
                      </MenuGroup>
                    </MenuList>
                  </MenuPopover>
                </Menu>
                <span className="code-spacer" />
                <Tooltip content={text.trim() ? "Start (Enter)" : "Start an empty session"} relationship="label">
                  <Button type="submit" appearance="primary" shape="circular" icon={busy ? <Spinner size="extra-tiny" /> : <ArrowUpFilled />} disabled={busy} />
                </Tooltip>
              </div>
            </form>
          </div>
          {recent.length > 0 && (
            <section className="recent" aria-label="Recent sessions">
              <h2>Recent</h2>
              <ul>
                {recent.map((m) => (
                  <li key={m.id}>
                    <Link href={`/code/${m.id}`} className="rc-recent-link">
                      <span className="recent-title">{m.title}</span>
                      <span className="recent-when rc-recent-folder" title={m.cwd}>
                        {shortPath(m.cwd, home)}
                      </span>
                      <span className="recent-when">{when(m.updatedAt)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

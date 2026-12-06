"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Field, Input, Switch, Text, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { CheckmarkRegular, DeleteRegular, DismissRegular, EditRegular } from "@fluentui/react-icons";
import { api } from "@/lib/api";
import { useSettings } from "@/lib/settings";
import type { MemoryEntry } from "@/lib/types";

const useStyles = makeStyles({
  list: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS, margin: 0, padding: 0, listStyle: "none" },
  item: {
    display: "flex",
    alignItems: "flex-start",
    gap: tokens.spacingHorizontalS,
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalS}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  body: { flex: "1 1 auto", minWidth: 0, display: "flex", flexDirection: "column", gap: "2px", paddingTop: "5px" },
  text: { overflowWrap: "anywhere" },
  meta: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  actions: { display: "flex", flex: "0 0 auto" },
  edit: { flex: "1 1 auto" },
  row: { display: "flex", gap: tokens.spacingHorizontalS, alignItems: "center" },
  grow: { flex: "1 1 auto" },
  empty: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorPaletteRedForeground1 },
});

const fmt = (t: number) => new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/** Settings > Memory: the switch, every saved memory (edit or delete each), adding one by hand, and clearing all. */
export function MemorySettings() {
  const s = useStyles();
  const enabled = useSettings((st) => st.memory !== false);
  const update = useSettings((st) => st.update);
  const [items, setItems] = useState<MemoryEntry[] | null>(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const run = useCallback(async (p: Promise<{ memories: MemoryEntry[] }>) => {
    try {
      setItems((await p).memories);
      setError("");
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  }, []);

  useEffect(() => {
    let live = true;
    api
      .memories()
      .then((r) => live && setItems(r.memories))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, []);

  const add = async () => {
    if (draft.trim() && (await run(api.addMemory(draft)))) setDraft("");
  };
  const save = async () => {
    if (editing && (await run(api.editMemory(editing.id, editing.text)))) setEditing(null);
  };

  return (
    <>
      <Switch checked={enabled} onChange={(_, d) => update({ memory: d.checked })} label="Remember things across chats" />
      <Text size={200} className={s.meta}>
        The model saves lasting facts and preferences you share, and every new chat starts with them. Changes you make here reach open
        chats on their next message.
      </Text>

      {items === null ? null : items.length === 0 ? (
        <Text className={s.empty}>Nothing saved yet.</Text>
      ) : (
        <ul className={s.list} aria-label="Saved memories">
          {items.map((m) => (
            <li key={m.id} className={s.item}>
              {editing?.id === m.id ? (
                <>
                  <Input
                    className={s.edit}
                    value={editing.text}
                    onChange={(_, d) => setEditing({ id: m.id, text: d.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void save();
                      if (e.key === "Escape") setEditing(null);
                    }}
                    autoFocus
                    aria-label="Memory text"
                  />
                  <Tooltip content="Save" relationship="label">
                    <Button appearance="subtle" icon={<CheckmarkRegular />} onClick={() => void save()} />
                  </Tooltip>
                  <Tooltip content="Cancel" relationship="label">
                    <Button appearance="subtle" icon={<DismissRegular />} onClick={() => setEditing(null)} />
                  </Tooltip>
                </>
              ) : (
                <>
                  <div className={s.body}>
                    <span className={s.text}>{m.text}</span>
                    <span className={s.meta}>
                      {m.source === "user" ? "Added by you" : "Saved by the model"}, {fmt(m.createdAt)}
                    </span>
                  </div>
                  <div className={s.actions}>
                    <Tooltip content="Edit" relationship="label">
                      <Button appearance="subtle" icon={<EditRegular />} onClick={() => setEditing({ id: m.id, text: m.text })} />
                    </Tooltip>
                    <Tooltip content="Delete" relationship="label">
                      <Button appearance="subtle" icon={<DeleteRegular />} onClick={() => void run(api.deleteMemory(m.id))} />
                    </Tooltip>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <Field label="Add a memory" hint="One fact at a time works best, for example: I'm vegetarian.">
        <div className={s.row}>
          <Input className={s.grow} value={draft} onChange={(_, d) => setDraft(d.value)} onKeyDown={(e) => e.key === "Enter" && void add()} />
          <Button onClick={() => void add()} disabled={!draft.trim()}>
            Add
          </Button>
        </div>
      </Field>
      {error && <Text className={s.error}>{error}</Text>}

      {!!items?.length && (
        <div className={s.row}>
          {confirmClear ? (
            <>
              <Text>Delete all {items.length} memories?</Text>
              <Button
                appearance="primary"
                onClick={() => {
                  void run(api.clearMemories());
                  setConfirmClear(false);
                }}
              >
                Delete all
              </Button>
              <Button onClick={() => setConfirmClear(false)}>Cancel</Button>
            </>
          ) : (
            <Button onClick={() => setConfirmClear(true)}>Delete all memories</Button>
          )}
        </div>
      )}
    </>
  );
}

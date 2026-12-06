"use client";

import { useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Divider,
  Dropdown,
  Field,
  Input,
  Option,
  Radio,
  RadioGroup,
  Slider,
  Switch,
  Textarea,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { useChat } from "@/lib/chat";
import { useSettings, type ThemeChoice } from "@/lib/settings";
import { useUi } from "@/lib/ui";
import { api } from "@/lib/api";
import { download } from "./Sidebar";
import { MemorySettings } from "./MemorySettings";

const useStyles = makeStyles({
  surface: { maxWidth: "640px", width: "calc(100vw - 32px)" },
  content: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL, maxHeight: "70vh", overflowY: "auto", paddingRight: tokens.spacingHorizontalS },
  section: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
  heading: { fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold, margin: 0 },
  row: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalM, flexWrap: "wrap" },
  slider: { flex: "1 1 200px" },
  value: { width: "3ch", fontVariantNumeric: "tabular-nums" },
  danger: { display: "flex", gap: tokens.spacingHorizontalS, flexWrap: "wrap" },
});

const CONTEXTS: [number | null, string][] = [
  [null, "Model default"],
  [8192, "8K"],
  [16384, "16K"],
  [32768, "32K"],
  [65536, "64K"],
  [131072, "128K"],
];

export function SettingsDialog() {
  const s = useStyles();
  const open = useUi((u) => u.settingsOpen);
  const setOpen = useUi((u) => u.setSettings);
  const settings = useSettings();
  const models = useChat((st) => st.models);
  const removeAll = useChat((st) => st.removeAll);
  const [confirmWipe, setConfirmWipe] = useState(false);

  const exportJson = async () => {
    const { conversations } = await api.conversations();
    const data = {
      conversations: await Promise.all(conversations.map(async (c) => ({ ...c, messages: (await api.conversation(c.id)).messages }))),
    };
    download(`redstone-chats-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2), "application/json");
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(_, d) => setOpen(d.open)}>
        <DialogSurface className={s.surface}>
          <DialogBody>
            <DialogTitle>Settings</DialogTitle>
            <DialogContent className={s.content}>
              <section className={s.section}>
                <h3 className={s.heading}>General</h3>
                <Field label="Your name" hint="The model uses it to address you.">
                  <Input value={settings.displayName} onChange={(_, d) => settings.update({ displayName: d.value })} />
                </Field>
                <Field label="Theme">
                  <RadioGroup layout="horizontal" value={settings.theme} onChange={(_, d) => settings.update({ theme: d.value as ThemeChoice })}>
                    <Radio value="system" label="Match system" />
                    <Radio value="light" label="Light" />
                    <Radio value="dark" label="Dark" />
                  </RadioGroup>
                </Field>
                <Switch
                  checked={settings.sendOnEnter}
                  onChange={(_, d) => settings.update({ sendOnEnter: d.checked })}
                  label="Enter sends the message (Shift+Enter adds a line)"
                />
              </section>

              <Divider />

              <section className={s.section}>
                <h3 className={s.heading}>Model</h3>
                <Field label="Model for new chats">
                  <Dropdown
                    value={settings.defaultModel}
                    selectedOptions={[settings.defaultModel]}
                    onOptionSelect={(_, d) => d.optionValue && settings.update({ defaultModel: d.optionValue })}
                  >
                    {models.map((m) => (
                      <Option key={m.name} value={m.name}>
                        {m.name}
                      </Option>
                    ))}
                  </Dropdown>
                </Field>
                <Field label="Context window" hint="How much of the conversation the model sees. A different size makes Ollama reload the model, which costs time on the next message.">
                  <Dropdown
                    value={CONTEXTS.find(([v]) => v === settings.numCtx)?.[1] ?? "Model default"}
                    selectedOptions={[String(settings.numCtx)]}
                    onOptionSelect={(_, d) => settings.update({ numCtx: d.optionValue === "null" ? null : Number(d.optionValue) })}
                  >
                    {CONTEXTS.map(([v, label]) => (
                      <Option key={String(v)} value={String(v)}>
                        {label}
                      </Option>
                    ))}
                  </Dropdown>
                </Field>
                <Field label="Temperature" hint="Lower is more predictable. Leave on the model default for coding.">
                  <div className={s.row}>
                    <Switch
                      checked={settings.temperature === null}
                      onChange={(_, d) => settings.update({ temperature: d.checked ? null : 0.7 })}
                      label="Model default"
                    />
                    {settings.temperature !== null && (
                      <>
                        <Slider
                          className={s.slider}
                          min={0}
                          max={2}
                          step={0.1}
                          value={settings.temperature}
                          onChange={(_, d) => settings.update({ temperature: d.value })}
                        />
                        <span className={s.value}>{settings.temperature.toFixed(1)}</span>
                      </>
                    )}
                  </div>
                </Field>
                <Field label="Standing instructions" hint="Added to every chat, for example your stack, style rules or how terse to be.">
                  <Textarea
                    rows={5}
                    resize="vertical"
                    value={settings.systemPrompt}
                    onChange={(_, d) => settings.update({ systemPrompt: d.value })}
                  />
                </Field>
              </section>

              <Divider />

              <section className={s.section}>
                <h3 className={s.heading}>Memory</h3>
                {open && <MemorySettings />}
              </section>

              <Divider />

              <section className={s.section}>
                <h3 className={s.heading}>Advanced</h3>
                <Switch
                  checked={settings.debug}
                  onChange={(_, d) => settings.update({ debug: d.checked })}
                  label="Show request details under each reply (not saved)"
                />
                <div className={s.danger}>
                  <Button onClick={() => void exportJson()}>Export all chats</Button>
                  <Button onClick={() => setConfirmWipe(true)}>Delete all chats</Button>
                </div>
              </section>
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" onClick={() => setOpen(false)}>
                Done
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog open={confirmWipe} onOpenChange={(_, d) => setConfirmWipe(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Delete every chat?</DialogTitle>
            <DialogContent>Every chat and attachment is deleted from Redstone, on the web and in the iOS app. Export them first if you want a copy.</DialogContent>
            <DialogActions>
              <Button onClick={() => setConfirmWipe(false)}>Cancel</Button>
              <Button
                appearance="primary"
                onClick={() => {
                  void removeAll();
                  setConfirmWipe(false);
                }}
              >
                Delete all
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
}

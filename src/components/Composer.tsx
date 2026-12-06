"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Button,
  Menu,
  MenuItem,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MenuGroup,
  MenuGroupHeader,
  MenuDivider,
  Tooltip,
  useToastController,
  Toast,
  ToastTitle,
  ToastBody,
} from "@fluentui/react-components";
import {
  ArrowUpFilled,
  AddRegular,
  DismissRegular,
  DocumentRegular,
  FolderRegular,
  ImageRegular,
  ImageSparkleRegular,
  MicRegular,
  StopFilled,
} from "@fluentui/react-icons";
import { useChat, useCurrentModel } from "@/lib/chat";
import { useSettings } from "@/lib/settings";
import { useUi } from "@/lib/ui";
import { formatBytes, processFiles, type PendingAttachment } from "@/lib/attachments";
import { appendDictation, DictationError, useDictation } from "@/lib/dictation";
import { DictationView } from "./DictationView";
import { ReasoningPicker, ToolsPicker } from "./ModelPicker";
import { TOASTER_ID } from "./Providers";
import type { ImageAspect, ImageQuality } from "@/lib/types";

const drafts = new Map<string, string>();
const ASPECTS: [ImageAspect, string][] = [
  ["square", "Square"],
  ["portrait", "Portrait"],
  ["landscape", "Landscape"],
  ["wide", "Wide 16:9"],
  ["ultrawide", "Ultrawide"],
];

export function Composer({ autoFocus = true }: { autoFocus?: boolean }) {
  const activeId = useChat((s) => s.activeId);
  const live = useChat((s) => !!s.live);
  const send = useChat((s) => s.send);
  const stop = useChat((s) => s.stop);
  const createImage = useChat((s) => s.createImage);
  const model = useCurrentModel();
  const sendOnEnter = useSettings((s) => s.sendOnEnter);
  const imageQuality = useSettings((s) => s.imageQuality);
  const imageAspect = useSettings((s) => s.imageAspect);
  const update = useSettings((s) => s.update);
  const imageMode = useUi((u) => u.imageMode);
  const setImageMode = useUi((u) => u.setImageMode);
  const { dispatchToast } = useToastController(TOASTER_ID);
  const dictating = useDictation((s) => s.active);
  const startDictation = useDictation((s) => s.start);
  const [dictationBase, setDictationBase] = useState("");

  // The parent keys this component by conversation, so each chat keeps its own draft.
  const key = activeId ?? "new";
  const [text, setText] = useState(() => drafts.get(key) ?? "");
  const [files, setFiles] = useState<PendingAttachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const filesRef = useRef(files);

  useEffect(() => {
    drafts.set(key, text);
    const el = area.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
    }
  }, [text, key]);

  // Text sent over from the code panel ("ask about this selection").
  useEffect(
    () =>
      useUi.subscribe((state, prev) => {
        const ins = state.composerInsert;
        if (!ins || ins === prev.composerInsert) return;
        setText((t) => (t ? `${t.trimEnd()}\n\n${ins.text}` : ins.text));
        area.current?.focus();
      }),
    []
  );

  useEffect(() => {
    if (autoFocus && matchMedia("(pointer: fine)").matches) area.current?.focus();
  }, [autoFocus]);

  // Release image previews when they leave the composer.
  useEffect(() => {
    filesRef.current = files;
  }, [files]);
  useEffect(() => () => filesRef.current.forEach((f) => f.previewUrl && URL.revokeObjectURL(f.previewUrl)), []);
  // Leaving this chat drops a dictation in progress.
  useEffect(() => () => useDictation.getState().cancel(), []);

  const dictate = async () => {
    setDictationBase(text);
    try {
      await startDictation({
        conversationId: activeId,
        settings: useChat.getState().turnSettings(),
        onFinal: (heard) => {
          setText((current) => appendDictation(current, heard));
          requestAnimationFrame(() => area.current?.focus());
        },
      });
    } catch (e) {
      dispatchToast(
        <Toast>
          <ToastTitle>Couldn’t start dictation</ToastTitle>
          <ToastBody>{e instanceof DictationError ? e.message : "Something went wrong with the microphone."}</ToastBody>
        </Toast>,
        { intent: "error" }
      );
    }
  };

  const addFiles = useCallback(
    async (list: File[]) => {
      if (!list.length) return;
      const textChars = filesRef.current.reduce((n, f) => n + (f.meta.kind === "text" ? f.data.length : 0), 0);
      const { attachments, skipped } = await processFiles(list, textChars);
      setFiles((f) => [...f, ...attachments]);
      if (skipped.length) {
        dispatchToast(
          <Toast>
            <ToastTitle>Some files weren’t attached</ToastTitle>
            <ToastBody>{skipped.slice(0, 6).join("; ") + (skipped.length > 6 ? `; and ${skipped.length - 6} more` : "")}</ToastBody>
          </Toast>,
          { intent: "warning" }
        );
      }
      if (attachments.some((a) => a.meta.kind === "image") && model && !model.capabilities.includes("vision")) {
        dispatchToast(
          <Toast>
            <ToastTitle>{model.name} can’t see images</ToastTitle>
            <ToastBody>Pick a model that lists images in its details to ask about a picture.</ToastBody>
          </Toast>,
          { intent: "info" }
        );
      }
    },
    [dispatchToast, model]
  );

  const removeFile = (id: string) =>
    setFiles((list) => {
      const f = list.find((x) => x.meta.id === id);
      if (f?.previewUrl) URL.revokeObjectURL(f.previewUrl);
      return list.filter((x) => x.meta.id !== id);
    });

  const submit = () => {
    if (live) return;
    // Clear the saved draft now: sending a new chat's first message remounts this composer
    // under the new chat's id before the draft effect would run.
    drafts.delete(key);
    if (imageMode) {
      if (!text.trim()) return;
      void createImage(text);
      setText("");
      return;
    }
    if (!text.trim() && !files.length) return;
    void send(text, files);
    files.forEach((f) => f.previewUrl && URL.revokeObjectURL(f.previewUrl));
    setFiles([]);
    setText("");
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    if ((e.ctrlKey || e.metaKey) || (sendOnEnter && !e.shiftKey)) {
      e.preventDefault();
      submit();
    }
  };

  const canSend = imageMode ? !!text.trim() : !!text.trim() || files.length > 0;

  return (
    <div className="composer-wrap">
      <div
        className={`composer${dragging ? " dragging" : ""}`}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void addFiles(Array.from(e.dataTransfer.files));
        }}
      >
        {files.length > 0 && (
          <div className="composer-files">
            {files.map((f) => (
              <div key={f.meta.id} className="file-chip" title={f.meta.path || f.meta.name}>
                {f.previewUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={f.previewUrl} alt="" />
                ) : (
                  <DocumentRegular />
                )}
                <span className="file-chip-name">{f.meta.path || f.meta.name}</span>
                <span className="file-chip-size">{formatBytes(f.meta.size)}</span>
                <Button size="small" appearance="transparent" icon={<DismissRegular />} aria-label={`Remove ${f.meta.name}`} onClick={() => removeFile(f.meta.id)} />
              </div>
            ))}
          </div>
        )}
        {dictating ? (
          <DictationView base={dictationBase} />
        ) : (
          <>
            <textarea
              ref={area}
              className="composer-input"
              rows={1}
              value={text}
              placeholder={imageMode ? "Describe the image to create" : "Ask Redstone"}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
              onPaste={(e) => {
                const pasted = Array.from(e.clipboardData.files);
                if (pasted.length) {
                  e.preventDefault();
                  void addFiles(pasted);
                }
              }}
              aria-label="Message"
            />
            <div className="composer-bar">
              <div className="composer-tools">
                {!imageMode && (
                  <Menu positioning="above-start">
                    <MenuTrigger disableButtonEnhancement>
                      <Tooltip content="Attach files or a folder" relationship="label">
                        <Button className="composer-plus" appearance="subtle" shape="circular" icon={<AddRegular />} aria-label="Attach files or a folder" />
                      </Tooltip>
                    </MenuTrigger>
                    <MenuPopover>
                      <MenuList>
                        <MenuItem icon={<DocumentRegular />} onClick={() => filePicker.current?.click()}>
                          Files and images
                        </MenuItem>
                        <MenuItem icon={<FolderRegular />} onClick={() => folderPicker.current?.click()}>
                          A code folder
                        </MenuItem>
                      </MenuList>
                    </MenuPopover>
                  </Menu>
                )}
                {imageMode ? (
                  <Menu
                    checkedValues={{ quality: [imageQuality], aspect: [imageAspect] }}
                    onCheckedValueChange={(_, d) => {
                      if (d.name === "quality") update({ imageQuality: d.checkedItems[0] as ImageQuality });
                      if (d.name === "aspect") update({ imageAspect: d.checkedItems[0] as ImageAspect });
                    }}
                    positioning="above-start"
                  >
                    <MenuTrigger disableButtonEnhancement>
                      <Button appearance="subtle" size="small" icon={<ImageRegular />}>
                        {imageQuality === "photo" ? "Photo" : "Fast"}, {ASPECTS.find((a) => a[0] === imageAspect)?.[1]}
                      </Button>
                    </MenuTrigger>
                    <MenuPopover>
                      <MenuList>
                        <MenuGroup>
                          <MenuGroupHeader>Model</MenuGroupHeader>
                          <MenuItemRadio name="quality" value="photo" secondaryContent="about 2 min">
                            Photo (Z-Image base)
                          </MenuItemRadio>
                          <MenuItemRadio name="quality" value="fast" secondaryContent="about 1 min">
                            Fast (Z-Image turbo)
                          </MenuItemRadio>
                        </MenuGroup>
                        <MenuDivider />
                        <MenuGroup>
                          <MenuGroupHeader>Shape</MenuGroupHeader>
                          {ASPECTS.map(([v, label]) => (
                            <MenuItemRadio key={v} name="aspect" value={v}>
                              {label}
                            </MenuItemRadio>
                          ))}
                        </MenuGroup>
                      </MenuList>
                    </MenuPopover>
                  </Menu>
                ) : (
                  <>
                    <ReasoningPicker />
                    <ToolsPicker />
                  </>
                )}
              </div>
              <div className="composer-actions">
                <Tooltip content={imageMode ? "Back to chat" : "Create an image"} relationship="label">
                  <Button
                    appearance={imageMode ? "secondary" : "subtle"}
                    size="small"
                    icon={<ImageSparkleRegular />}
                    onClick={() => setImageMode(!imageMode)}
                    aria-pressed={imageMode}
                  />
                </Tooltip>
                <Tooltip content="Dictate" relationship="label">
                  <Button appearance="subtle" size="small" icon={<MicRegular />} onClick={() => void dictate()} aria-label="Dictate" />
                </Tooltip>
                {live ? (
                  <Tooltip content="Stop (Esc)" relationship="label">
                    <Button className="composer-send" appearance="primary" shape="circular" icon={<StopFilled />} onClick={stop} />
                  </Tooltip>
                ) : (
                  <Tooltip content={imageMode ? "Create image" : sendOnEnter ? "Send (Enter)" : "Send (Ctrl+Enter)"} relationship="label">
                    <Button className="composer-send" appearance="primary" shape="circular" icon={<ArrowUpFilled />} disabled={!canSend} onClick={submit} />
                  </Tooltip>
                )}
              </div>
            </div>
          </>
        )}
        <input
          ref={filePicker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void addFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <input
          ref={folderPicker}
          type="file"
          hidden
          webkitdirectory=""
          onChange={(e) => {
            void addFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );
}

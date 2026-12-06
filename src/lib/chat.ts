"use client";

import { create } from "zustand";
import { api, ApiError, openTurnStream, readNdjson, type ConversationSummary } from "./api";
import { migrateFromV1 } from "./migrate";
import { startSettingsSync } from "./settings-sync";
import { useSettings } from "./settings";
import { applyEvent } from "./reduce";
import type { PendingAttachment } from "./attachments";
import type { DebugInfo, Message, ModelInfo, TurnAction, TurnEvent, TurnSettings } from "./types";

/** The reply being written. Kept apart from `messages` so tokens only re-render this one view. */
export interface LiveTurn {
  turnId: string;
  conversationId: string;
  message: Message;
}

interface ChatState {
  ready: boolean;
  metas: ConversationSummary[];
  activeId: string | null;
  messages: Message[];
  loadingConversation: boolean;
  draftModel: string | null;
  live: LiveTurn | null;
  error: string | null;
  models: ModelInfo[];
  modelsError: string | null;
  loadedModels: string[];
  debug: Record<string, DebugInfo>;
  /** Bumped when the user sends, so the thread scrolls to the bottom. */
  sendTick: number;

  init: () => Promise<void>;
  refreshModels: () => Promise<void>;
  refreshList: () => Promise<void>;
  /** Catch up after the page was hidden or offline: the chat list, the open chat, and a reply still being written. */
  resume: () => Promise<boolean>;
  newChat: () => void;
  open: (id: string) => Promise<void>;
  setModel: (model: string) => void;
  send: (text: string, attachments: PendingAttachment[]) => Promise<void>;
  stop: () => void;
  regenerate: () => Promise<void>;
  editAndResend: (messageId: string, text: string) => Promise<void>;
  continueReply: () => Promise<void>;
  createImage: (prompt: string) => Promise<void>;
  retryImage: (messageId: string, imageId: string) => void;
  rename: (id: string, title: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  removeAll: () => Promise<void>;
  clearError: () => void;
  /** The settings a typed turn would use now (the mic button's clean-up shares the reply's cached prompt). */
  turnSettings: () => TurnSettings;
}

const uid = () => crypto.randomUUID();

/** Reader for the stream currently shown. Dropping it detaches the view; the server keeps the turn running. */
let viewing: AbortController | null = null;
/** Wakes the stream reader to reconnect now (the page came back, or the network did). */
let poke: (() => void) | null = null;
/** Above zero while a message uploads or a stream is being opened: resume() leaves the chat alone meanwhile. */
let opening = 0;

export const useChat = create<ChatState>()((set, get) => {
  function currentModel(): string {
    const { activeId, metas, draftModel, models } = get();
    const wanted = metas.find((m) => m.id === activeId)?.model || draftModel || useSettings.getState().defaultModel;
    if (!models.length || models.some((m) => m.name === wanted)) return wanted;
    return (models.find((m) => m.capabilities.includes("tools")) ?? models[0]).name;
  }

  function settingsFor(model: string): TurnSettings {
    const s = useSettings.getState();
    const info = get().models.find((m) => m.name === model);
    const think = info?.thinkLevels.length ? (s.think[model] ?? info.thinkDefault ?? undefined) : undefined;
    return {
      model,
      ...(think !== undefined && think !== null ? { think } : {}),
      searchMode: s.searchMode,
      imageTool: s.imageTool,
      pythonTool: s.pythonTool !== false,
      memory: s.memory !== false,
      ...(s.temperature !== null ? { temperature: s.temperature } : {}),
      ...(s.numCtx ? { numCtx: s.numCtx } : {}),
      systemPrompt: s.systemPrompt,
      displayName: s.displayName,
      debug: s.debug,
    };
  }

  /** Reloads the open chat's messages; false when that didn't happen (another chat is open, or the fetch failed). */
  async function reloadMessages(conversationId: string): Promise<boolean> {
    if (get().activeId !== conversationId) return false;
    const data = await api.conversation(conversationId).catch(() => null);
    if (!data || get().activeId !== conversationId) return false;
    const liveId = get().live?.message.id;
    set({ messages: data.messages.filter((m) => m.id !== liveId) });
    return true;
  }

  function upsertMeta(meta: ConversationSummary) {
    const metas = [meta, ...get().metas.filter((m) => m.id !== meta.id)].sort(
      (a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt
    );
    set({ metas });
  }

  /**
   * Read a turn stream into the live view. Events are batched to one store update per frame.
   * If the connection drops mid-turn, re-attach and continue from the last event seen.
   */
  async function consume(res: Response, conversationId: string, startIndex: number) {
    let index = startIndex;
    let turnId = get().live?.turnId ?? "";
    let queue: TurnEvent[] = [];
    let frame = 0;
    const flush = () => {
      frame = 0;
      const live = get().live;
      if (!live || !queue.length) return;
      let m = live.message;
      for (const e of queue) m = applyEvent(m, e);
      queue = [];
      set({ live: { ...live, message: m } });
    };
    const ac = viewing;
    let stream: Response | null = res;
    let ended = false;

    let gone = false;
    // Reconnects back off up to 4 s apart, about 25 s in all; any progress starts the count again.
    for (let attempt = 0; attempt < 8; attempt++) {
      const seen = index;
      const nudge = new AbortController();
      const wake = () => nudge.abort();
      poke = wake;
      try {
        for await (const ev of stream ? readNdjson<TurnEvent>(stream, { idleMs: 40_000, signal: nudge.signal }) : ([] as TurnEvent[])) {
          if (ac?.signal.aborted) return;
          index++;
          if (ev.t === "turn") {
            turnId = ev.turnId;
            upsertMeta({ ...ev.conversation, activeTurn: ev.turnId });
            if (get().activeId === null || get().activeId === conversationId) set({ activeId: conversationId });
            // The saved copy of this reply (open() or resume() loaded it mid-turn) gives way to the live one.
            set({ live: { turnId: ev.turnId, conversationId, message: ev.assistant }, messages: get().messages.filter((m) => m.id !== ev.assistant.id) });
            void reloadMessages(conversationId);
            continue;
          }
          if (ev.t === "debug") {
            set({ debug: { ...get().debug, [get().live?.message.id ?? ""]: ev.data } });
            continue;
          }
          if (ev.t === "turn_end") {
            if (frame) cancelAnimationFrame(frame);
            queue = [];
            ended = true;
            break;
          }
          queue.push(ev);
          if (!frame) frame = requestAnimationFrame(flush);
        }
      } catch {
        /* connection dropped: fall through to re-attach */
      }
      if (frame) {
        cancelAnimationFrame(frame);
        flush();
      }
      if (ended || ac?.signal.aborted) break;
      if (!turnId) break;
      if (index > seen) attempt = 0;
      // A poke (the page or the network came back) skips the wait.
      if (!nudge.signal.aborted) {
        await new Promise<void>((r) => {
          const t = setTimeout(r, Math.min(800 * (attempt + 1), 4000));
          poke = () => {
            clearTimeout(t);
            r();
          };
        });
      }
      if (ac?.signal.aborted) return;
      // Offline, the request itself fails: keep trying instead of giving up on the first miss. A 404 means the turn
      // finished and the server let it go: the saved copy has it.
      stream = await openTurnStream(`/api/turns/${turnId}?from=${index}`, { signal: ac?.signal }).catch((e) => {
        if (e instanceof ApiError && e.status === 404) gone = true;
        return null;
      });
      if (gone) break;
    }
    if (poke && ac === viewing) poke = null;
    if (gone) ended = true;

    if (ac?.signal.aborted) return;
    // The reply stays on screen as it arrived until the saved copy replaces it: it used to vanish until the reload
    // came back, and for good when that reload failed on a bad connection.
    const last = get().live?.message;
    const { messages, activeId } = get();
    const keep = last && activeId === conversationId && !messages.some((m) => m.id === last.id);
    set({ live: null, ...(keep ? { messages: [...messages, last] } : {}) });
    if (ended) upsertMeta({ ...(get().metas.find((m) => m.id === conversationId) ?? ({} as ConversationSummary)), activeTurn: null, updatedAt: Date.now() });
    const fresh = await reloadMessages(conversationId);
    // Gave up before the turn ended (the server out of reach), or the saved copy didn't load: keep trying.
    if (!ended || !fresh) void catchUp(conversationId);
    void api.models().then((d) => set({ loadedModels: d.loaded })).catch(() => undefined);
  }

  /** After the stream gave up: try to catch up (resume) with growing gaps, for about four minutes. */
  async function catchUp(conversationId: string) {
    for (const delay of [2000, 4000, 8000, 15000, 30000, 30000, 60000, 60000]) {
      await new Promise((r) => setTimeout(r, delay));
      if (get().activeId !== conversationId || get().live) return;
      if (await get().resume()) return;
    }
  }

  async function startTurn(conversationId: string, action: TurnAction, model = currentModel()) {
    viewing?.abort();
    const ac = (viewing = new AbortController());
    set({ error: null, sendTick: get().sendTick + 1 });
    try {
      opening++;
      let res: Response;
      try {
        res = await openTurnStream(`/api/conversations/${conversationId}/turns`, {
          method: "POST",
          body: JSON.stringify({ ...action, settings: settingsFor(model) }),
          signal: ac.signal,
        });
      } finally {
        opening--;
      }
      await consume(res, conversationId, 0);
    } catch (e) {
      if (!ac.signal.aborted) set({ error: e instanceof Error ? e.message : String(e), live: null });
    }
  }

  return {
    ready: false,
    metas: [],
    activeId: null,
    messages: [],
    loadingConversation: false,
    draftModel: null,
    live: null,
    error: null,
    models: [],
    modelsError: null,
    loadedModels: [],
    debug: {},
    sendTick: 0,

    async init() {
      if (get().ready) return;
      await startSettingsSync();
      await migrateFromV1().catch(() => 0);
      await Promise.all([get().refreshList(), get().refreshModels()]);
      set({ ready: true });
    },

    async refreshModels() {
      try {
        const data = await api.models();
        set({ models: data.models, loadedModels: data.loaded, modelsError: null });
      } catch (e) {
        set({ modelsError: e instanceof Error ? e.message : String(e) });
      }
    },

    async refreshList() {
      const { conversations } = await api.conversations().catch(() => ({ conversations: [] as ConversationSummary[] }));
      set({ metas: conversations });
    },

    async resume() {
      // Back from the background or a dropped connection: a reply may have finished while this page couldn't hear
      // it (the stream gives up after about 25 s), or started on another device. Nothing changes on a failed fetch.
      // A reply still streaming here reconnects at once: its connection may have died without saying so.
      if (get().live) {
        poke?.();
        return true;
      }
      const tick = get().sendTick;
      const list = await api.conversations().catch(() => null);
      if (list && get().sendTick === tick) set({ metas: list.conversations });
      const id = get().activeId;
      if (!id || get().live || get().loadingConversation || opening) return !!list;
      const data = await api.conversation(id).catch(() => null);
      if (!data) return false;
      if (get().activeId !== id || get().live || get().sendTick !== tick || opening) return true;
      set({ messages: data.messages });
      if (data.activeTurn) {
        viewing?.abort();
        const ac = (viewing = new AbortController());
        opening++;
        const res = await openTurnStream(`/api/turns/${data.activeTurn}`, { signal: ac.signal })
          .catch(() => null)
          .finally(() => opening--);
        if (!res || ac.signal.aborted) return !!res;
        if (get().activeId === id) void consume(res, id, 0);
      }
      return true;
    },

    newChat() {
      viewing?.abort();
      viewing = null;
      set({ activeId: null, messages: [], draftModel: null, live: null, error: null });
    },

    async open(id) {
      if (get().activeId === id && !get().loadingConversation) return;
      viewing?.abort();
      viewing = null;
      set({ activeId: id, messages: [], live: null, loadingConversation: true, draftModel: null, error: null });
      let attach: AbortController | null = null;
      try {
        const data = await api.conversation(id);
        if (get().activeId !== id) return;
        set({ messages: data.messages, loadingConversation: false });
        if (data.activeTurn) {
          // A reply is still being written (maybe started on the phone): attach and replay it.
          const ac = (attach = viewing = new AbortController());
          opening++;
          let res: Response;
          try {
            res = await openTurnStream(`/api/turns/${data.activeTurn}`, { signal: ac.signal });
          } finally {
            opening--;
          }
          if (!ac.signal.aborted) void consume(res, id, 0);
        }
      } catch (e) {
        if (get().activeId === id && !attach?.signal.aborted) set({ loadingConversation: false, error: e instanceof Error ? e.message : String(e) });
      }
    },

    setModel(model) {
      const { activeId, metas } = get();
      if (!activeId) {
        set({ draftModel: model });
        return;
      }
      set({ metas: metas.map((m) => (m.id === activeId ? { ...m, model } : m)) });
      void api.patchConversation(activeId, { model }).catch(() => undefined);
    },

    async send(text, attachments) {
      if (get().live) return;
      const trimmed = text.trim();
      if (!trimmed && !attachments.length) return;
      const conversationId = get().activeId ?? uid();
      // Show the message right away; the server's copy replaces it when the turn starts.
      const optimistic: Message = {
        id: `pending-${uid()}`,
        role: "user",
        content: trimmed,
        createdAt: Date.now(),
        attachments: attachments.map((a) => a.meta),
      };
      set({ messages: [...get().messages, optimistic] });
      try {
        opening++;
        let ids: string[];
        try {
          ids = await Promise.all(
            attachments.map(async (a) => (await api.upload({ ...a.meta, path: a.meta.path, data: a.data })).attachment.id)
          );
        } finally {
          opening--;
        }
        await startTurn(conversationId, { action: "send", content: trimmed, attachmentIds: ids });
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e), messages: get().messages.filter((m) => m.id !== optimistic.id) });
      }
    },

    turnSettings() {
      return settingsFor(currentModel());
    },
    stop() {
      const live = get().live;
      if (live) void api.stopTurn(live.turnId).catch(() => set({ error: "Couldn't reach Redstone to stop the reply. Try again in a moment." }));
    },

    async regenerate() {
      const { activeId, live } = get();
      if (!activeId || live) return;
      await startTurn(activeId, { action: "regenerate" });
    },

    async editAndResend(messageId, text) {
      const { activeId, live, messages } = get();
      if (!activeId || live) return;
      const idx = messages.findIndex((m) => m.id === messageId);
      if (idx >= 0) set({ messages: [...messages.slice(0, idx), { ...messages[idx], content: text.trim() }] });
      await startTurn(activeId, { action: "edit", messageId, content: text });
    },

    async continueReply() {
      await get().send("Continue exactly where you stopped. Don't repeat what you already wrote.", []);
    },

    async createImage(prompt) {
      const trimmed = prompt.trim();
      if (!trimmed || get().live) return;
      const s = useSettings.getState();
      const conversationId = get().activeId ?? uid();
      await startTurn(conversationId, { action: "image", prompt: trimmed, quality: s.imageQuality, aspect: s.imageAspect });
    },

    retryImage(messageId, imageId) {
      const { activeId, live } = get();
      if (activeId && !live) void startTurn(activeId, { action: "retry_image", messageId, imageId });
    },

    async rename(id, title) {
      set({ metas: get().metas.map((m) => (m.id === id ? { ...m, title: title.trim() || m.title } : m)) });
      await api.patchConversation(id, { title }).catch(() => undefined);
    },

    async remove(id) {
      if (get().activeId === id) get().newChat();
      set({ metas: get().metas.filter((m) => m.id !== id) });
      await api.deleteConversation(id).catch(() => undefined);
    },

    async removeAll() {
      get().newChat();
      const ids = get().metas.map((m) => m.id);
      set({ metas: [] });
      for (const id of ids) await api.deleteConversation(id).catch(() => undefined);
    },

    clearError: () => set({ error: null }),
  };
});

export function useCurrentModel(): ModelInfo | undefined {
  const defaultModel = useSettings((s) => s.defaultModel);
  const wanted = useChat((s) => s.metas.find((m) => m.id === s.activeId)?.model || s.draftModel || defaultModel);
  const models = useChat((s) => s.models);
  return models.find((m) => m.name === wanted) ?? models.find((m) => m.capabilities.includes("tools")) ?? models[0];
}

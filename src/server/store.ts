import "server-only";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "fs";
import { readFile, rm, writeFile } from "fs/promises";
import path from "path";
import type { Attachment, ConversationMeta, MemoryChange, MemoryEntry, Message } from "@/lib/types";

/**
 * Server-side history (SQLite, built into Node 22). The web app and the iOS app read and write the
 * same chats, so a conversation started on the phone continues in the browser and the reverse.
 */
export const DATA_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.REDSTONE_DATA_DIR?.trim() || "D:\\OLLAMA_HOST\\redstone-data");
const ATTACH_DIR = path.join(/*turbopackIgnore: true*/ DATA_DIR, "attachments");

export interface SharedSettings {
  displayName: string;
  defaultModel: string;
  systemPrompt: string;
  temperature: number | null;
  numCtx: number | null;
  think: Record<string, unknown>;
  searchMode: string;
  imageTool: boolean;
  pythonTool: boolean;
  memory: boolean;
  imageQuality: string;
  imageAspect: string;
}

function open(): DatabaseSync {
  mkdirSync(ATTACH_DIR, { recursive: true });
  const db = new DatabaseSync(path.join(/*turbopackIgnore: true*/ DATA_DIR, "redstone.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages(conversation_id, seq);
    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      kind TEXT NOT NULL,
      path TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'model',
      conversation_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // Each conversation keeps the memory list it started with (see memorySnapshot).
  const cols = db.prepare(`PRAGMA table_info(conversations)`).all() as { name: string }[];
  if (!cols.some((c) => c.name === "memory")) db.exec(`ALTER TABLE conversations ADD COLUMN memory TEXT`);
  // A long chat's summary of its older messages (see summary.ts).
  if (!cols.some((c) => c.name === "summary")) db.exec(`ALTER TABLE conversations ADD COLUMN summary TEXT`);
  return db;
}

/** A long chat's older messages, condensed: `count` stored messages from the start, checked by `digest`. */
export interface ChatSummary {
  text: string;
  count: number;
  digest: string;
  createdAt: number;
}

export function getSummary(conversationId: string): ChatSummary | null {
  const row = db().prepare(`SELECT summary FROM conversations WHERE id = ?`).get(conversationId) as { summary: string | null } | undefined;
  if (!row?.summary) return null;
  try {
    return JSON.parse(row.summary) as ChatSummary;
  } catch {
    return null;
  }
}

export function setSummary(conversationId: string, summary: ChatSummary | null): void {
  db().prepare(`UPDATE conversations SET summary = ? WHERE id = ?`).run(summary ? JSON.stringify(summary) : null, conversationId);
}

// One connection per process, shared by every route bundle.
const g = globalThis as unknown as { __redstoneDb?: DatabaseSync };
export function db(): DatabaseSync {
  return (g.__redstoneDb ??= open());
}

interface ConvRow {
  id: string;
  title: string;
  model: string;
  created_at: number;
  updated_at: number;
  pinned: number;
  message_count: number;
}

const toMeta = (r: ConvRow): ConversationMeta => ({
  id: r.id,
  title: r.title,
  model: r.model,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  messageCount: r.message_count,
  pinned: !!r.pinned,
});

export function listConversations(): ConversationMeta[] {
  const rows = db()
    .prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
       FROM conversations c ORDER BY c.pinned DESC, c.updated_at DESC`
    )
    .all() as unknown as ConvRow[];
  return rows.map(toMeta);
}

export function getConversation(id: string): ConversationMeta | null {
  const row = db()
    .prepare(`SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count FROM conversations c WHERE c.id = ?`)
    .get(id) as unknown as ConvRow | undefined;
  return row ? toMeta(row) : null;
}

export function createConversation(meta: { id: string; title: string; model: string; createdAt?: number; updatedAt?: number }): ConversationMeta {
  const now = Date.now();
  db()
    .prepare(`INSERT INTO conversations (id, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
    .run(meta.id, meta.title.slice(0, 200), meta.model, meta.createdAt ?? now, meta.updatedAt ?? now);
  return getConversation(meta.id)!;
}

export function updateConversation(id: string, patch: { title?: string; model?: string; pinned?: boolean; touch?: boolean }): ConversationMeta | null {
  const cur = getConversation(id);
  if (!cur) return null;
  db()
    .prepare(`UPDATE conversations SET title = ?, model = ?, pinned = ?, updated_at = ? WHERE id = ?`)
    .run(
      (patch.title?.trim() || cur.title).slice(0, 200),
      patch.model ?? cur.model,
      patch.pinned === undefined ? (cur.pinned ? 1 : 0) : patch.pinned ? 1 : 0,
      patch.touch ? Date.now() : cur.updatedAt,
      id
    );
  return getConversation(id);
}

export async function deleteConversation(id: string): Promise<void> {
  const files = db().prepare(`SELECT id FROM attachments WHERE conversation_id = ?`).all(id) as { id: string }[];
  db().prepare(`DELETE FROM attachments WHERE conversation_id = ?`).run(id);
  db().prepare(`DELETE FROM conversations WHERE id = ?`).run(id);
  await Promise.all(files.map((f) => rm(attachmentPath(f.id), { force: true })));
}

export function getMessages(conversationId: string): Message[] {
  const rows = db().prepare(`SELECT body FROM messages WHERE conversation_id = ? ORDER BY seq`).all(conversationId) as { body: string }[];
  return rows.map((r) => JSON.parse(r.body) as Message);
}

/** Insert or replace one message, keeping its position (new messages go to the end). */
export function saveMessage(conversationId: string, message: Message, touch = true): void {
  const d = db();
  const existing = d.prepare(`SELECT seq FROM messages WHERE id = ?`).get(message.id) as { seq: number } | undefined;
  const seq =
    existing?.seq ??
    ((d.prepare(`SELECT COALESCE(MAX(seq), 0) AS s FROM messages WHERE conversation_id = ?`).get(conversationId) as { s: number }).s + 1);
  d.prepare(`INSERT OR REPLACE INTO messages (id, conversation_id, seq, body) VALUES (?, ?, ?, ?)`).run(
    message.id,
    conversationId,
    seq,
    JSON.stringify(message)
  );
  if (touch) d.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run(Date.now(), conversationId);
}

/** Remove every message after (and optionally including) the given one. */
export function truncateAfter(conversationId: string, messageId: string, inclusive: boolean): void {
  const row = db().prepare(`SELECT seq FROM messages WHERE id = ? AND conversation_id = ?`).get(messageId, conversationId) as { seq: number } | undefined;
  if (!row) return;
  db()
    .prepare(`DELETE FROM messages WHERE conversation_id = ? AND seq ${inclusive ? ">=" : ">"} ?`)
    .run(conversationId, row.seq);
}

/* ---------- Attachments: metadata in SQLite, bytes on disk ---------- */

export function attachmentPath(id: string): string {
  if (!/^[\w-]{8,64}$/.test(id)) throw new Error("Bad attachment id");
  return path.join(/*turbopackIgnore: true*/ ATTACH_DIR, id);
}

/** kind "file": a file a run_python script saved (RunFile), served only as a download. Never on a user message. */
export async function saveAttachment(a: Omit<Attachment, "kind"> & { kind: Attachment["kind"] | "file" }, data: Buffer, conversationId?: string): Promise<void> {
  // db() first: opening it makes the attachments folder (an upload can be a fresh server's first request).
  const conn = db();
  await writeFile(attachmentPath(a.id), data);
  conn
    .prepare(`INSERT OR REPLACE INTO attachments (id, conversation_id, name, mime, size, kind, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(a.id, conversationId ?? null, a.name, a.mimeType, a.size, a.kind, a.path ?? null, Date.now());
}

export function getAttachment(id: string): (Attachment & { conversationId: string | null }) | null {
  const r = db().prepare(`SELECT * FROM attachments WHERE id = ?`).get(id) as
    | { id: string; conversation_id: string | null; name: string; mime: string; size: number; kind: string; path: string | null }
    | undefined;
  return r
    ? { id: r.id, conversationId: r.conversation_id, name: r.name, mimeType: r.mime, size: r.size, kind: r.kind as Attachment["kind"], ...(r.path ? { path: r.path } : {}) }
    : null;
}

export function claimAttachments(ids: string[], conversationId: string): void {
  const stmt = db().prepare(`UPDATE attachments SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL`);
  for (const id of ids) stmt.run(conversationId, id);
}

export async function readAttachment(id: string): Promise<Buffer | null> {
  return readFile(attachmentPath(id)).catch(() => null);
}

/* ---------- Settings shared by the web and iOS apps ---------- */

export function getSettings(): Partial<SharedSettings> {
  const r = db().prepare(`SELECT body FROM settings WHERE id = 1`).get() as { body: string } | undefined;
  return r ? (JSON.parse(r.body) as Partial<SharedSettings>) : {};
}

export function saveSettings(patch: Partial<SharedSettings>): Partial<SharedSettings> {
  const next = { ...getSettings(), ...patch };
  db().prepare(`INSERT OR REPLACE INTO settings (id, body) VALUES (1, ?)`).run(JSON.stringify(next));
  return next;
}

/* ---------- Saved memory ---------- */

export const MEMORY_LIMIT = 200;
export const MEMORY_TEXT_MAX = 500;

interface MemoryRow {
  id: number;
  text: string;
  source: string;
  created_at: number;
  updated_at: number;
}

const toMemory = (r: MemoryRow): MemoryEntry => ({
  id: r.id,
  text: r.text,
  source: r.source === "user" ? "user" : "model",
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function listMemories(): MemoryEntry[] {
  return (db().prepare(`SELECT * FROM memories ORDER BY id`).all() as unknown as MemoryRow[]).map(toMemory);
}

export function getMemory(id: number): MemoryEntry | null {
  const r = db().prepare(`SELECT * FROM memories WHERE id = ?`).get(id) as unknown as MemoryRow | undefined;
  return r ? toMemory(r) : null;
}

const words = (t: string) => new Set(t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean));

/** An entry that says the same thing: same words, or nearly all of them shared. */
function findDuplicate(text: string, skipId?: number): MemoryEntry | null {
  const a = words(text);
  for (const m of listMemories()) {
    if (m.id === skipId) continue;
    const b = words(m.text);
    let shared = 0;
    for (const w of a) if (b.has(w)) shared++;
    const union = a.size + b.size - shared;
    if (union && shared / union >= 0.85) return m;
  }
  return null;
}

export class MemoryError extends Error {}

function cleanText(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) throw new MemoryError("The memory is empty.");
  if (t.length > MEMORY_TEXT_MAX) throw new MemoryError(`Keep a memory under ${MEMORY_TEXT_MAX} characters; split it or shorten it.`);
  return t;
}

export function addMemory(text: string, source: "model" | "user", conversationId?: string | null): MemoryChange {
  const t = cleanText(text);
  const dup = findDuplicate(t);
  if (dup) return { action: "duplicate", id: dup.id, text: dup.text };
  const count = (db().prepare(`SELECT COUNT(*) AS n FROM memories`).get() as { n: number }).n;
  if (count >= MEMORY_LIMIT) throw new MemoryError(`Memory is full (${MEMORY_LIMIT} entries). The user can clear some in Settings.`);
  const now = Date.now();
  const r = db()
    .prepare(`INSERT INTO memories (text, source, conversation_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
    .run(t, source, conversationId ?? null, now, now);
  return { action: "saved", id: Number(r.lastInsertRowid), text: t };
}

export function updateMemory(id: number, text: string): MemoryChange | null {
  if (!getMemory(id)) return null;
  const t = cleanText(text);
  db().prepare(`UPDATE memories SET text = ?, updated_at = ? WHERE id = ?`).run(t, Date.now(), id);
  return { action: "updated", id, text: t };
}

export function deleteMemory(id: number): MemoryChange | null {
  const m = getMemory(id);
  if (!m) return null;
  db().prepare(`DELETE FROM memories WHERE id = ?`).run(id);
  return { action: "forgot", id, text: m.text };
}

export function clearMemories(): number {
  return Number(db().prepare(`DELETE FROM memories`).run().changes);
}

function memoryVersion(): number {
  const r = db().prepare(`SELECT value FROM kv WHERE key = 'memory_version'`).get() as { value: string } | undefined;
  return r ? Number(r.value) : 0;
}

/** Called after the user changes memory in Settings, so open chats pick the change up on their next message. */
export function bumpMemoryVersion(): void {
  db().prepare(`INSERT OR REPLACE INTO kv (key, value) VALUES ('memory_version', ?)`).run(String(memoryVersion() + 1));
}

/**
 * The memory list a conversation's system prompt shows. It is taken once, when the conversation first
 * needs it, and kept: a memory the model saves mid-chat would otherwise change the system prompt and make
 * Ollama re-read the whole conversation. The model still sees its own saves, because earlier memory tool
 * calls are replayed in the history. Edits made in Settings bump a version and refresh every snapshot.
 */
export function memorySnapshot(conversationId: string | null): MemoryEntry[] {
  if (!conversationId) return listMemories();
  const row = db().prepare(`SELECT memory FROM conversations WHERE id = ?`).get(conversationId) as { memory: string | null } | undefined;
  if (!row) return listMemories();
  const v = memoryVersion();
  if (row.memory) {
    try {
      const snap = JSON.parse(row.memory) as { v: number; entries: MemoryEntry[] };
      if (snap.v === v) return snap.entries;
    } catch {
      /* rebuild below */
    }
  }
  const entries = listMemories();
  db().prepare(`UPDATE conversations SET memory = ? WHERE id = ?`).run(JSON.stringify({ v, entries }), conversationId);
  return entries;
}

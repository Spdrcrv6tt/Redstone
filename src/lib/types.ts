/** Shared types for the Redstone client and server. */

export type Role = "user" | "assistant";

export type ThinkLevel = false | true | "low" | "medium" | "high" | "xhigh" | "max";

export type SearchMode = "auto" | "always" | "off";

export type ImageQuality = "photo" | "fast";

export type ImageAspect = "square" | "portrait" | "landscape" | "wide" | "ultrawide";

/** A model as the picker sees it (tags merged with /api/show). */
export interface ModelInfo {
  name: string;
  sizeBytes: number;
  parameterSize: string;
  quantization: string;
  family: string;
  capabilities: string[];
  contextLength: number;
  thinkLevels: ThinkLevel[];
  thinkDefault: ThinkLevel | null;
  /** The online service an online model runs on ("Amazon Bedrock"); absent for Ollama's models. */
  provider?: string;
}

/** File attached to a user message. Binary data lives in IndexedDB, keyed by id. */
export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image" | "text";
  /** Relative path when attached as part of a folder. */
  path?: string;
}

export interface Source {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchImageResult {
  title: string;
  thumbnailUrl: string;
  imageUrl: string;
  sourceUrl: string;
  width?: number;
  height?: number;
}

/** One tool use inside an assistant turn, kept for display. */
export interface ToolEvent {
  id: string;
  name: string;
  /** Short human summary, e.g. the search query or URL. */
  label: string;
  status: "running" | "done" | "error";
  error?: string;
  sources?: Source[];
  /** Citation number of the first source minus one. */
  offset?: number;
  images?: SearchImageResult[];
  /** run_python: the script, and what it printed once it ran. */
  code?: string;
  run?: PythonRun;
  /** remember, update_memory, forget: what changed in saved memory. */
  memory?: MemoryChange;
}

/** One saved memory: a short fact about the user that every new chat is given. */
export interface MemoryEntry {
  id: number;
  text: string;
  createdAt: number;
  updatedAt: number;
  /** "model" when the assistant saved it, "user" when it was added in Settings. */
  source: "model" | "user";
}

/** A memory tool call's effect, kept on the reply so it shows (and is replayed to the model in later turns). */
export interface MemoryChange {
  action: "saved" | "updated" | "forgot" | "duplicate";
  id: number;
  text: string;
}

/** One run_python result from the sandbox (stdout and stderr are each cut to 8 KB). */
export interface PythonRun {
  stdout: string;
  stderr: string;
  exit_code: number;
  timed_out: boolean;
  truncated: boolean;
  ms: number;
  /** Files the script saved in its working folder, kept as attachments of the chat. */
  files?: RunFile[];
}

/**
 * A file a run_python script saved: a drawing, a chart, a DXF. Served at /api/attachments/{id}. Pictures
 * ("image": PNG, JPEG, GIF or WebP) show under the reply; anything else ("file") is a download.
 */
export interface RunFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  width?: number;
  height?: number;
  /** A PNG made from an SVG the script saved: the SVG's name. */
  previewOf?: string;
}

export interface ImageJobSpec {
  prompt: string;
  negativePrompt?: string;
  aspect: ImageAspect;
  quality: ImageQuality;
}

export interface GeneratedImage {
  id: string;
  spec: ImageJobSpec;
  status: "queued" | "running" | "done" | "error";
  progress?: { step: number; total: number; phase: string };
  url?: string;
  width?: number;
  height?: number;
  seed?: number;
  seconds?: number;
  error?: string;
}

export interface TurnStats {
  promptTokens?: number;
  outputTokens?: number;
  tokensPerSecond?: number;
  firstTokenMs?: number;
  totalMs?: number;
  doneReason?: string;
  contextLength?: number;
  /** Older messages left out so the prompt fit the context window. */
  trimmedMessages?: number;
  /** Older messages the model saw as a summary instead (a long chat; see server/summary.ts). */
  summarizedMessages?: number;
}

export interface Message {
  id: string;
  role: Role;
  content: string;
  createdAt: number;
  model?: string;
  thinking?: string;
  thinkingMs?: number;
  thinkingStartedAt?: number;
  attachments?: Attachment[];
  tools?: ToolEvent[];
  images?: GeneratedImage[];
  stats?: TurnStats;
  error?: string;
  /** True when the user stopped the reply. */
  stopped?: boolean;
  /** While the reply builds: what the model is doing ("Checking the date math"). Cleared when it's done. */
  status?: string;
}

export interface ConversationMeta {
  id: string;
  title: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  pinned?: boolean;
}

/** Wire format sent to /api/chat. */
export interface ChatRequestMessage {
  role: Role | "tool";
  content: string;
  images?: string[];
  /** Replayed memory tool calls from earlier replies (assistant), and their results (tool). */
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
  tool_name?: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatRequestMessage[];
  think?: ThinkLevel;
  searchMode: SearchMode;
  imageTool: boolean;
  /** run_python, the sandboxed Python tool; on unless a client turns it off. */
  pythonTool?: boolean;
  temperature?: number;
  numCtx?: number;
  systemPrompt?: string;
  displayName?: string;
  debug?: boolean;
  /** Live voice: replies are spoken aloud. */
  spoken?: boolean;
  /** Saved memory: on unless a client turns it off. */
  memory?: boolean;
  /** The memories this conversation sees (its snapshot), filled in by the server. */
  memories?: MemoryEntry[];
  /** Where memories saved in this reply came from. */
  conversationId?: string;
  /** Files attached in this chat that a run_python script can open, by their names in its folder (server-filled). */
  files?: { id: string; name: string; size: number }[];
  /** A long chat's summary of its older messages, which `messages` then leaves out (server/summary.ts). */
  summary?: string;
  /** How many stored messages that summary stands in for. */
  summarized?: number;
}

/** NDJSON events streamed from /api/chat. */
export type ChatEvent =
  | { t: "status"; text: string }
  | { t: "thinking"; d: string }
  | { t: "content"; d: string }
  /** `code`: run_python's script, shown as soon as it starts. */
  | { t: "tool_start"; id: string; name: string; label: string; code?: string }
  | {
      t: "tool_end";
      id: string;
      ok: boolean;
      error?: string;
      sources?: Source[];
      offset?: number;
      images?: SearchImageResult[];
      /** run_python: what the sandbox gave back. */
      run?: PythonRun;
      /** Memory tools: what changed. */
      memory?: MemoryChange;
    }
  | { t: "image_job"; id: string; spec: ImageJobSpec }
  | { t: "done"; stats: TurnStats }
  | { t: "debug"; data: DebugInfo }
  | { t: "error"; message: string };

export interface DebugInfo {
  model: string;
  options: Record<string, unknown>;
  think: ThinkLevel | undefined;
  tools: string[];
  systemPrompt: string;
  messageCount: number;
  trimmedMessages: number;
  estimatedPromptTokens: number;
  /** Step -1 is the memory follow-up check after the reply; `note` is what it answered when it called nothing. */
  steps: { step: number; toolCalls: string[]; ms: number; note?: string }[];
}

/** NDJSON events streamed from /api/images. */
export type ImageEvent =
  | { t: "status"; phase: string }
  | { t: "progress"; step: number; total: number }
  | { t: "done"; url: string; width: number; height: number; seed: number; seconds: number }
  | { t: "error"; message: string };

/** Everything a client needs to run a turn; the server keeps no per-user chat settings beyond these. */
export interface TurnSettings {
  model: string;
  think?: ThinkLevel;
  searchMode: SearchMode;
  imageTool: boolean;
  pythonTool?: boolean;
  temperature?: number;
  numCtx?: number;
  systemPrompt?: string;
  displayName?: string;
  debug?: boolean;
  spoken?: boolean;
  /** Saved memory (read and write); on unless turned off. */
  memory?: boolean;
}

export type TurnAction =
  | { action: "send"; content: string; attachmentIds?: string[] }
  | { action: "regenerate" }
  | { action: "edit"; messageId: string; content: string }
  | { action: "image"; prompt: string; quality: ImageQuality; aspect: ImageAspect }
  | { action: "retry_image"; messageId: string; imageId: string };

export type TurnRequest = TurnAction & { settings: TurnSettings };

/** Events of one server-side turn. Replayable: a client that reconnects gets them all again. */
export type TurnEvent =
  | ChatEvent
  | { t: "turn"; turnId: string; conversation: ConversationMeta; userMessage?: Message; assistant: Message }
  | { t: "image_status"; id: string; phase: string }
  | { t: "image_progress"; id: string; step: number; total: number }
  | { t: "image_done"; id: string; url: string; width: number; height: number; seed: number; seconds: number }
  | { t: "image_error"; id: string; message: string }
  | { t: "stopped" }
  | { t: "turn_end"; message: Message };
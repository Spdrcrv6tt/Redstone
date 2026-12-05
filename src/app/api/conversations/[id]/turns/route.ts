import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { startTurn, TurnError } from "@/server/turns";
import { turnStream } from "@/server/ndjson";
import type { ImageAspect, SearchMode, ThinkLevel, TurnRequest, TurnSettings } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 900;

const THINK: ThinkLevel[] = [false, true, "low", "medium", "high", "xhigh", "max"];
const SEARCH: SearchMode[] = ["auto", "always", "off"];
const ASPECTS: ImageAspect[] = ["square", "portrait", "landscape", "wide", "ultrawide"];
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

function parseSettings(s: Record<string, unknown> | undefined): TurnSettings | string {
  if (!s || typeof s.model !== "string" || !s.model) return "A model is required.";
  return {
    model: s.model,
    think: THINK.includes(s.think as ThinkLevel) ? (s.think as ThinkLevel) : undefined,
    searchMode: SEARCH.includes(s.searchMode as SearchMode) ? (s.searchMode as SearchMode) : "auto",
    imageTool: s.imageTool !== false,
    temperature: typeof s.temperature === "number" && s.temperature >= 0 && s.temperature <= 2 ? s.temperature : undefined,
    numCtx: typeof s.numCtx === "number" && s.numCtx >= 2048 && s.numCtx <= 1_048_576 ? Math.round(s.numCtx) : undefined,
    systemPrompt: str(s.systemPrompt, 20_000) || undefined,
    displayName: str(s.displayName, 80) || undefined,
    debug: s.debug === true,
  };
}

function parse(body: unknown): TurnRequest | string {
  if (!body || typeof body !== "object") return "Invalid request body.";
  const b = body as Record<string, unknown>;
  const settings = parseSettings(b.settings as Record<string, unknown> | undefined);
  if (typeof settings === "string") return settings;
  switch (b.action) {
    case "send":
      return {
        action: "send",
        content: str(b.content, 400_000),
        attachmentIds: Array.isArray(b.attachmentIds) ? b.attachmentIds.filter((x): x is string => typeof x === "string").slice(0, 200) : [],
        settings,
      };
    case "regenerate":
      return { action: "regenerate", settings };
    case "edit":
      return typeof b.messageId === "string" ? { action: "edit", messageId: b.messageId, content: str(b.content, 400_000), settings } : "messageId is required.";
    case "image":
      return {
        action: "image",
        prompt: str(b.prompt, 4000),
        quality: b.quality === "fast" ? "fast" : "photo",
        aspect: ASPECTS.includes(b.aspect as ImageAspect) ? (b.aspect as ImageAspect) : "square",
        settings,
      };
    case "retry_image":
      return typeof b.messageId === "string" && typeof b.imageId === "string"
        ? { action: "retry_image", messageId: b.messageId, imageId: b.imageId, settings }
        : "messageId and imageId are required.";
    default:
      return "Unknown action.";
  }
}

/** Start a reply. The response streams the turn; the turn itself survives a dropped connection. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const { id } = await params;
  if (!/^[\w-]{8,64}$/.test(id)) return NextResponse.json({ error: "Bad conversation id." }, { status: 400 });

  const parsed = parse(await req.json().catch(() => null));
  if (typeof parsed === "string") return NextResponse.json({ error: parsed }, { status: 400 });
  try {
    const turn = await startTurn(id, parsed);
    return turnStream(turn.id, 0);
  } catch (e) {
    const status = e instanceof TurnError ? e.status : 500;
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status });
  }
}

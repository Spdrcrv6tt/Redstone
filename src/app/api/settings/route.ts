import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { getSettings, saveSettings, type SharedSettings } from "@/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KEYS: (keyof SharedSettings)[] = [
  "displayName",
  "defaultModel",
  "systemPrompt",
  "temperature",
  "numCtx",
  "think",
  "searchMode",
  "imageTool",
  "pythonTool",
  "memory",
  "imageQuality",
  "imageAspect",
];

/** Preferences shared by the web and iOS apps (theme and keyboard behaviour stay per device). */
export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  return NextResponse.json({ settings: getSettings() });
}

export async function PUT(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ error: "Invalid body." }, { status: 400 });
  const patch: Record<string, unknown> = {};
  for (const k of KEYS) if (k in b) patch[k] = b[k];
  if (JSON.stringify(patch).length > 50_000) return NextResponse.json({ error: "Too large." }, { status: 413 });
  return NextResponse.json({ settings: saveSettings(patch as Partial<SharedSettings>) });
}

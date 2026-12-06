import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { MEMORY_LIMIT, MemoryError, addMemory, bumpMemoryVersion, clearMemories, listMemories } from "@/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Saved memory, shared by the web and iOS apps. Changes made here reach open chats on their next message. */
export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  return NextResponse.json({ memories: listMemories(), limit: MEMORY_LIMIT });
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const b = (await req.json().catch(() => ({}))) as { text?: unknown };
  try {
    const change = addMemory(typeof b.text === "string" ? b.text : "", "user");
    if (change.action === "saved") bumpMemoryVersion();
    return NextResponse.json({ change, memories: listMemories() });
  } catch (e) {
    if (e instanceof MemoryError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const removed = clearMemories();
  bumpMemoryVersion();
  return NextResponse.json({ removed, memories: [] });
}

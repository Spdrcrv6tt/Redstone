import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { MemoryError, bumpMemoryVersion, deleteMemory, listMemories, updateMemory } from "@/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const id = Number((await params).id);
  const b = (await req.json().catch(() => ({}))) as { text?: unknown };
  try {
    const change = updateMemory(id, typeof b.text === "string" ? b.text : "");
    if (!change) return NextResponse.json({ error: "That memory isn't saved any more." }, { status: 404 });
    bumpMemoryVersion();
    return NextResponse.json({ change, memories: listMemories() });
  } catch (e) {
    if (e instanceof MemoryError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const change = deleteMemory(Number((await params).id));
  if (change) bumpMemoryVersion();
  return NextResponse.json({ change, memories: listMemories() });
}

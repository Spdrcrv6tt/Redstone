import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { deleteConversation, getConversation, getMessages, updateConversation } from "@/server/store";
import { activeTurnFor, stopTurn } from "@/server/turns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const { id } = await params;
  const conversation = getConversation(id);
  if (!conversation) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  return NextResponse.json({ conversation, messages: getMessages(id), activeTurn: activeTurnFor(id) });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const { id } = await params;
  const b = (await req.json().catch(() => ({}))) as { title?: unknown; model?: unknown; pinned?: unknown };
  const updated = updateConversation(id, {
    title: typeof b.title === "string" ? b.title : undefined,
    model: typeof b.model === "string" ? b.model : undefined,
    pinned: typeof b.pinned === "boolean" ? b.pinned : undefined,
  });
  if (!updated) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  return NextResponse.json({ conversation: updated });
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const { id } = await params;
  const active = activeTurnFor(id);
  if (active) stopTurn(active);
  await deleteConversation(id);
  return NextResponse.json({ ok: true });
}

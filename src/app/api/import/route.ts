import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { createConversation, getConversation, saveAttachment, saveMessage } from "@/server/store";
import type { Attachment, Message } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ImportConversation {
  id: string;
  title: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  messages: Message[];
  attachmentData?: Record<string, string>;
}

/** One-time upload of chats that only lived in a browser (Redstone 1's localStorage). Skips ids already stored. */
export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const b = (await req.json().catch(() => null)) as { conversations?: ImportConversation[] } | null;
  if (!Array.isArray(b?.conversations)) return NextResponse.json({ error: "Expected { conversations }." }, { status: 400 });

  let imported = 0;
  for (const c of b.conversations) {
    if (typeof c.id !== "string" || !/^[\w-]{4,64}$/.test(c.id) || getConversation(c.id) || !Array.isArray(c.messages)) continue;
    createConversation({ id: c.id, title: String(c.title || "Imported chat"), model: String(c.model || ""), createdAt: c.createdAt, updatedAt: c.updatedAt });
    for (const m of c.messages) {
      if (m.role !== "user" && m.role !== "assistant") continue;
      for (const a of m.attachments ?? ([] as Attachment[])) {
        const data = c.attachmentData?.[a.id];
        if (data) await saveAttachment(a, a.kind === "image" ? Buffer.from(data, "base64") : Buffer.from(data, "utf8"), c.id);
      }
      saveMessage(c.id, m, false);
    }
    imported++;
  }
  return NextResponse.json({ imported });
}

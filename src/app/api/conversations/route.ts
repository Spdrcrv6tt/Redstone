import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { listConversations } from "@/server/store";
import { activeTurnFor } from "@/server/turns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const conversations = listConversations().map((c) => ({ ...c, activeTurn: activeTurnFor(c.id) }));
  return NextResponse.json({ conversations });
}

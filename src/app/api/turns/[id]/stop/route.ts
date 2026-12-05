import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { stopTurn } from "@/server/turns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The only way a reply ends early: closing the app or the tab does not stop it. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const { id } = await params;
  return NextResponse.json({ stopped: stopTurn(id) });
}

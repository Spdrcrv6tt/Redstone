import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { listModels, loadedModels } from "@/server/ollama";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  try {
    const [models, loaded] = await Promise.all([listModels(), loadedModels()]);
    return NextResponse.json({ models, loaded });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't reach Ollama." },
      { status: 502 }
    );
  }
}

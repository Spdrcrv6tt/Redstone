import { type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { safeFetch } from "@/server/web";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Serves web image-search results through this origin so remote hosts never see the visitor. */
export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const url = req.nextUrl.searchParams.get("url");
  if (!url) return new Response("Missing url", { status: 400 });
  try {
    const img = await safeFetch(url, {
      accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8",
      timeoutMs: 12_000,
      maxBytes: 10_000_000,
    });
    if (!img.contentType.startsWith("image/") || img.contentType.includes("svg")) {
      return new Response("Not an image", { status: 415 });
    }
    return new Response(new Uint8Array(img.body), {
      headers: {
        "Content-Type": img.contentType,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new Response("Fetch failed", { status: 502 });
  }
}

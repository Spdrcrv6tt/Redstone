import { type NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/guard";
import { getAttachment, readAttachment } from "@/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const { id } = await params;
  const meta = (() => {
    try {
      return getAttachment(id);
    } catch {
      return null;
    }
  })();
  const data = meta ? await readAttachment(id) : null;
  if (!meta || !data) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": meta.kind === "image" ? meta.mimeType : "text/plain; charset=utf-8",
      "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Disposition": `inline; filename="${encodeURIComponent(meta.name)}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

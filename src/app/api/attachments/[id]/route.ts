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
  // Shown in the page only as a raster picture or plain text. Anything else (an SVG, a file a run_python script
  // saved) downloads, so nothing in it can run as this site.
  const picture = meta.kind === "image" && /^image\/(png|jpe?g|gif|webp|avif|heic|heif|bmp)$/i.test(meta.mimeType);
  const inline = (picture || meta.kind === "text") && req.nextUrl.searchParams.get("download") === null;
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": picture ? meta.mimeType : meta.kind === "text" ? "text/plain; charset=utf-8" : "application/octet-stream",
      "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

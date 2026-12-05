import { type NextRequest } from "next/server";
import { readFile } from "fs/promises";
import path from "path";
import { requireAuth } from "@/server/auth/guard";
import { config } from "@/server/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OUTPUT_DIR = path.resolve(
  /*turbopackIgnore: true*/ process.env.COMFYUI_OUTPUT_DIR?.trim() || "D:\\Downloads\\ComfyUI_windows_portable\\ComfyUI\\output"
);
const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

/** Serves a finished image from ComfyUI's output folder, so it stays viewable while ComfyUI is stopped. */
export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const p = req.nextUrl.searchParams;
  const filename = p.get("filename") ?? "";
  const subfolder = p.get("subfolder") ?? "";
  if (!/^[\w\-. ]+\.(png|jpe?g|webp)$/i.test(filename) || !/^[\w\-/]*$/.test(subfolder) || subfolder.includes("..")) {
    return new Response("Invalid image reference", { status: 400 });
  }
  const headers = (type: string) => ({
    "Content-Type": type,
    "Cache-Control": "private, max-age=31536000, immutable",
    "Content-Disposition": `inline; filename="${filename}"`,
  });

  const file = path.resolve(/*turbopackIgnore: true*/ OUTPUT_DIR, subfolder, filename);
  if (file.startsWith(OUTPUT_DIR + path.sep)) {
    const data = await readFile(/*turbopackIgnore: true*/ file).catch(() => null);
    if (data) return new Response(new Uint8Array(data), { headers: headers(TYPES[path.extname(file).toLowerCase()] ?? "image/png") });
  }

  // Fall back to ComfyUI itself (for a non-default output folder).
  const view = new URL("/view", config.comfyUrl);
  view.search = new URLSearchParams({ filename, subfolder, type: "output" }).toString();
  const upstream = await fetch(view, { cache: "no-store" }).catch(() => null);
  if (!upstream?.ok || !upstream.body) return new Response("Image not found", { status: 404 });
  return new Response(upstream.body, { headers: headers(upstream.headers.get("content-type") ?? "image/png") });
}

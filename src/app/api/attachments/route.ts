import { NextResponse, type NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { requireAuth } from "@/server/auth/guard";
import { readyImage } from "@/server/images";
import { saveAttachment } from "@/server/store";
import type { Attachment } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_IMAGE = 12_000_000;
const MAX_TEXT = 1_500_000;

/**
 * Upload one attachment before sending the message that uses it.
 * Body: { name, mimeType, kind: "image" | "text", path?, data } where data is base64 (images) or the text.
 */
export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b || typeof b.name !== "string" || typeof b.data !== "string" || (b.kind !== "image" && b.kind !== "text")) {
    return NextResponse.json({ error: "Expected { name, kind, data }." }, { status: 400 });
  }
  const kind = b.kind;
  const received = kind === "image" ? Buffer.from(b.data, "base64") : Buffer.from(b.data, "utf8");
  if (received.length > (kind === "image" ? MAX_IMAGE : MAX_TEXT)) {
    return NextResponse.json({ error: `${b.name} is too large.` }, { status: 413 });
  }
  const stated = typeof b.mimeType === "string" && b.mimeType ? b.mimeType.slice(0, 120) : kind === "image" ? "image/jpeg" : "text/plain";
  // Pictures become a PNG or JPEG here (an iPhone's HEIC, WebP, AVIF...), so every model and the sandbox can read them.
  const ready = kind === "image" ? await readyImage(received, b.name.slice(0, 255), stated) : null;
  const bytes = ready ? ready.data : received;
  const meta: Attachment = {
    id: randomUUID(),
    name: ready ? ready.name : b.name.slice(0, 255),
    mimeType: ready ? ready.mimeType : stated,
    size: bytes.length,
    kind,
    ...(typeof b.path === "string" && b.path ? { path: b.path.slice(0, 500) } : {}),
  };
  await saveAttachment(meta, bytes);
  return NextResponse.json({ attachment: meta });
}

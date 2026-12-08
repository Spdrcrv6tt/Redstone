import "server-only";
import sharp from "sharp";

/**
 * Pictures in formats the models and the Python sandbox can read. An iPhone photo arrives as HEIC, which Ollama
 * refuses ("Failed to load image or audio file") and the sandbox's Pillow can't open; WebP, AVIF, GIF and TIFF are
 * patchy across models. So every picture is turned into a JPEG (a PNG when it has transparency) when it's uploaded,
 * and again on the way to a model or the sandbox for anything stored before this. PNG and JPEG stay as they are,
 * except a JPEG a phone marked as rotated, which is turned upright. sharp handles all but HEIC, whose HEVC decoder
 * isn't in sharp's build; heic-decode (libheif in WebAssembly) handles that.
 */

/** The longest side a converted picture keeps: plenty for reading a drawing, and quick for the models. */
const MAX_SIDE = 3072;

export type ImageFormat = "png" | "jpeg" | "heic" | "avif" | "webp" | "gif" | "tiff" | "bmp" | "unknown";

/** The format from the file's first bytes, whatever its name or stated type says. */
export function sniffImage(b: Buffer): ImageFormat {
  if (b.length < 12) return "unknown";
  if (b[0] === 0x89 && b.toString("latin1", 1, 4) === "PNG") return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (b.toString("latin1", 0, 3) === "GIF") return "gif";
  if (b.toString("latin1", 0, 2) === "BM") return "bmp";
  if (b.toString("latin1", 0, 4) === "II*\0" || b.toString("latin1", 0, 4) === "MM\0*") return "tiff";
  if (b.toString("latin1", 4, 8) === "ftyp") {
    const brand = b.toString("latin1", 8, 12);
    if (brand === "avif" || brand === "avis") return "avif";
    if (["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].includes(brand)) return "heic";
  }
  return "unknown";
}

export interface ReadyImage {
  data: Buffer;
  mimeType: string;
  /** The name with its extension matching the new format (e.g. "IMG_0925.HEIC" becomes "IMG_0925.jpg"). */
  name: string;
  /** Whether it was changed. */
  converted: boolean;
}

const renamed = (name: string, ext: string) => (/\.[A-Za-z0-9]{2,5}$/.test(name) ? name.replace(/\.[A-Za-z0-9]{2,5}$/, ext) : `${name}${ext}`);

async function decodeHeic(data: Buffer): Promise<sharp.Sharp> {
  const { default: decode } = await import("heic-decode");
  // The primary image, with the rotation and mirroring the file asks for already applied by libheif.
  const img = await decode({ buffer: data });
  return sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } });
}

/** A picture as a PNG or JPEG the models and the sandbox can read; anything it can't read comes back unchanged. */
export async function readyImage(data: Buffer, name: string, mimeType: string): Promise<ReadyImage> {
  const format = sniffImage(data);
  const unchanged = { data, name, mimeType: format === "png" ? "image/png" : format === "jpeg" ? "image/jpeg" : mimeType, converted: false };
  try {
    if (format === "png") return unchanged;
    if (format === "jpeg") {
      const { orientation } = await sharp(data).metadata();
      if (!orientation || orientation === 1) return unchanged;
      const out = await sharp(data).rotate().jpeg({ quality: 90 }).toBuffer();
      return { data: out, name, mimeType: "image/jpeg", converted: true };
    }
    if (format === "unknown" || format === "bmp") return unchanged;
    const img = format === "heic" ? await decodeHeic(data) : sharp(data, { animated: false }).rotate();
    // A phone's HEIC photo has no transparency; the others say whether they do.
    const opaque = format === "heic" || !(await img.metadata()).hasAlpha;
    const sized = img.resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true });
    if (opaque) return { data: await sized.jpeg({ quality: 88 }).toBuffer(), name: renamed(name, ".jpg"), mimeType: "image/jpeg", converted: true };
    return { data: await sized.png().toBuffer(), name: renamed(name, ".png"), mimeType: "image/png", converted: true };
  } catch (e) {
    console.error(`[images] couldn't convert ${name} (${format}): ${(e as Error).message}`);
    return unchanged;
  }
}

const cache = new Map<string, Buffer>();

/**
 * readyImage for a stored attachment, remembered for the next request (the same photo goes with every turn of its
 * chat). Only pictures stored before uploads were converted ever miss.
 */
export async function readyStoredImage(id: string, data: Buffer, name: string, mimeType: string): Promise<Buffer> {
  const format = sniffImage(data);
  if (format === "png" || format === "unknown" || format === "bmp") return data;
  const hit = cache.get(id);
  if (hit) return hit;
  const ready = await readyImage(data, name, mimeType);
  if (cache.size >= 24) cache.delete(cache.keys().next().value as string);
  cache.set(id, ready.data);
  return ready.data;
}

/**
 * The longest side of the copy a model sees. A 3072 px photo cost Qwen4 about 9,000 tokens to read on every tool
 * round of a turn, and went to Gemini as 2 MB with every request; models see about this much detail anyway. The
 * sandbox keeps the full picture for measuring.
 */
const MODEL_SIDE = 1568;
const modelCache = new Map<string, Buffer>();

/** A stored picture as the model gets it: a PNG or JPEG at most MODEL_SIDE px on its long side. */
export async function modelImage(id: string, data: Buffer, name: string, mimeType: string): Promise<Buffer> {
  const hit = modelCache.get(id);
  if (hit) return hit;
  let out = await readyStoredImage(id, data, name, mimeType);
  try {
    const { width = 0, height = 0 } = await sharp(out).metadata();
    if (Math.max(width, height) > MODEL_SIDE) {
      const shrink = sharp(out).resize({ width: MODEL_SIDE, height: MODEL_SIDE, fit: "inside" });
      out = sniffImage(out) === "png" ? await shrink.png().toBuffer() : await shrink.jpeg({ quality: 85 }).toBuffer();
    }
  } catch (e) {
    console.error(`[images] couldn't shrink ${name} for the model: ${(e as Error).message}`);
  }
  if (modelCache.size >= 24) modelCache.delete(modelCache.keys().next().value as string);
  modelCache.set(id, out);
  return out;
}

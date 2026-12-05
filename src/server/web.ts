import "server-only";
import { lookup } from "dns/promises";
import { isIP } from "net";
import { config } from "./config";
import type { SearchImageResult, Source } from "@/lib/types";

const BRAVE_WEB = "https://api.search.brave.com/res/v1/web/search";
const BRAVE_IMAGES = "https://api.search.brave.com/res/v1/images/search";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Redstone/2";

function braveHeaders() {
  if (!config.braveApiKey) throw new Error("Web search is not configured (BRAVE_SEARCH_API_KEY is missing).");
  return { Accept: "application/json", "Accept-Encoding": "gzip", "X-Subscription-Token": config.braveApiKey };
}

export async function webSearch(query: string, count = 8, signal?: AbortSignal): Promise<Source[]> {
  const url = new URL(BRAVE_WEB);
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(Math.min(Math.max(count, 1), 20)));
  url.searchParams.set("extra_snippets", "true");
  const res = await fetch(url, { headers: braveHeaders(), cache: "no-store", signal });
  if (!res.ok) throw new Error(`Brave Search answered ${res.status}`);
  const data = (await res.json()) as {
    web?: { results?: { title?: string; url?: string; description?: string; extra_snippets?: string[] }[] };
  };
  return (data.web?.results ?? [])
    .filter((r) => r.url && r.title)
    .map((r) => ({
      title: stripTags(r.title!),
      url: r.url!,
      snippet: stripTags([r.description ?? "", ...(r.extra_snippets ?? []).slice(0, 2)].join(" ")).slice(0, 700),
    }));
}

export async function imageSearch(query: string, count = 8, signal?: AbortSignal): Promise<SearchImageResult[]> {
  const url = new URL(BRAVE_IMAGES);
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(Math.min(Math.max(count, 1), 20)));
  url.searchParams.set("safesearch", "strict");
  const res = await fetch(url, { headers: braveHeaders(), cache: "no-store", signal });
  if (!res.ok) throw new Error(`Brave Images answered ${res.status}`);
  const data = (await res.json()) as {
    results?: {
      title?: string;
      url?: string;
      properties?: { url?: string; width?: number; height?: number };
      thumbnail?: { src?: string };
    }[];
  };
  return (data.results ?? [])
    .filter((r) => r.properties?.url || r.thumbnail?.src)
    .map((r) => {
      const full = r.properties?.url ?? r.thumbnail!.src!;
      const thumb = r.thumbnail?.src ?? full;
      return {
        title: stripTags(r.title ?? "Image"),
        imageUrl: proxied(full),
        thumbnailUrl: proxied(thumb),
        sourceUrl: r.url ?? "",
        width: r.properties?.width,
        height: r.properties?.height,
      };
    });
}

export function proxied(remote: string): string {
  return `/api/image-proxy?url=${encodeURIComponent(remote)}`;
}

/* ---------- Safe fetching of arbitrary URLs (SSRF guard) ---------- */

function isPrivateV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  );
}

function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) return isPrivateV4(ip);
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateV4(v6.slice(7));
  return v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe8") || v6.startsWith("fe9") || v6.startsWith("fea") || v6.startsWith("feb");
}

async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("That isn't a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https URLs can be fetched.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addresses.length) throw new Error(`Couldn't resolve ${host}.`);
  if (addresses.some((a) => isPrivateIp(a.address))) throw new Error("Private and local addresses can't be fetched.");
  return url;
}

/** Fetch a public URL, re-checking every redirect hop. */
export async function safeFetch(
  raw: string,
  init: { accept: string; timeoutMs: number; maxBytes: number; signal?: AbortSignal }
): Promise<{ url: string; contentType: string; body: Buffer }> {
  let current = raw;
  for (let hop = 0; hop < 5; hop++) {
    const url = await assertPublicUrl(current);
    const signals = [AbortSignal.timeout(init.timeoutMs), ...(init.signal ? [init.signal] : [])];
    const res = await fetch(url, {
      redirect: "manual",
      headers: { "User-Agent": UA, Accept: init.accept, "Accept-Language": "en-US,en;q=0.8" },
      signal: AbortSignal.any(signals),
      cache: "no-store",
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location")!, url).toString();
      continue;
    }
    if (!res.ok || !res.body) throw new Error(`${url.hostname} answered ${res.status}.`);

    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > init.maxBytes) {
        reader.cancel().catch(() => undefined);
        break;
      }
      parts.push(value);
    }
    return { url: url.toString(), contentType: res.headers.get("content-type") ?? "", body: Buffer.concat(parts) };
  }
  throw new Error("Too many redirects.");
}

/* ---------- Page reading ---------- */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "-", ndash: "-", hellip: "...", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}

function htmlToText(html: string): { title: string; text: string } {
  const title = stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  let body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|form|button|select)\b[\s\S]*?<\/\1>/gi, " ");
  const main = body.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i)?.[2];
  if (main && main.length > 1500) body = main;
  body = body
    .replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(h[1-6])\b[^>]*>/gi, "\n\n## ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/(p|div|section|h[1-6]|li|tr|table|blockquote|pre|ul|ol)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const text = decodeEntities(body)
    .split("\n")
    .map((l) => l.replace(/[ \t\f\v]+/g, " ").trim())
    .filter((l, i, arr) => l || (i > 0 && arr[i - 1]))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, text };
}

async function wikipediaPlain(url: URL, signal?: AbortSignal): Promise<{ title: string; text: string } | null> {
  const m = url.hostname.match(/^([a-z-]+)\.(?:m\.)?wikipedia\.org$/);
  const slug = url.pathname.match(/^\/wiki\/(.+)$/)?.[1];
  if (!m || !slug) return null;
  const api = `https://${m[1]}.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&format=json&redirects=1&titles=${slug}`;
  const res = await fetch(api, { headers: { "User-Agent": UA }, signal: AbortSignal.any([AbortSignal.timeout(12_000), ...(signal ? [signal] : [])]) }).catch(() => null);
  if (!res?.ok) return null;
  const data = (await res.json()) as { query?: { pages?: Record<string, { title?: string; extract?: string }> } };
  const page = Object.values(data.query?.pages ?? {})[0];
  return page?.extract ? { title: page.title ?? decodeURIComponent(slug), text: page.extract } : null;
}

export const PAGE_TEXT_LIMIT = 24_000;

export async function readPage(raw: string, signal?: AbortSignal): Promise<{ url: string; title: string; text: string; truncated: boolean }> {
  const url = await assertPublicUrl(raw);
  const wiki = await wikipediaPlain(url, signal);
  if (wiki) {
    return { url: url.toString(), title: wiki.title, text: wiki.text.slice(0, PAGE_TEXT_LIMIT), truncated: wiki.text.length > PAGE_TEXT_LIMIT };
  }
  const page = await safeFetch(url.toString(), {
    accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5",
    timeoutMs: 15_000,
    maxBytes: 3_000_000,
    signal,
  });
  const type = page.contentType.toLowerCase();
  const raw8 = page.body.toString("utf8");
  let title = new URL(page.url).hostname;
  let text: string;
  if (type.includes("html") || /^\s*<(!doctype|html)/i.test(raw8)) {
    const parsed = htmlToText(raw8);
    title = parsed.title || title;
    text = parsed.text;
  } else if (type.startsWith("text/") || type.includes("json") || type.includes("xml") || type.includes("javascript")) {
    text = raw8;
  } else {
    throw new Error(`That URL returned ${type || "binary data"}, which can't be read as text.`);
  }
  return { url: page.url, title, text: text.slice(0, PAGE_TEXT_LIMIT), truncated: text.length > PAGE_TEXT_LIMIT };
}

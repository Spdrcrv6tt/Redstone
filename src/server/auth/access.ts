import "server-only";
import { createPublicKey, verify, type JsonWebKey } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Cloudflare Access check for Redstone Code. Cloudflare puts a signed JWT in `Cf-Access-Jwt-Assertion` on every
 * request it lets through; we verify it ourselves, so Code stays closed even if the Access rule were removed.
 * config/access.json holds the (non-secret) team domain and the application's audience tag.
 */
interface AccessConfig {
  teamDomain: string; // e.g. deoxylabs.cloudflareaccess.com
  aud: string;
}

function config(): AccessConfig | null {
  try {
    const c = JSON.parse(readFileSync(path.join(/*turbopackIgnore: true*/ process.cwd(), "config", "access.json"), "utf8")) as AccessConfig;
    return c.teamDomain && c.aud ? c : null;
  } catch {
    return null;
  }
}

let keys: { at: number; byKid: Map<string, JsonWebKey> } | null = null;

async function signingKey(team: string, kid: string): Promise<JsonWebKey | undefined> {
  if (!keys || Date.now() - keys.at > 3600_000 || !keys.byKid.has(kid)) {
    const res = await fetch(`https://${team}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(8000) });
    const body = (await res.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
    keys = { at: Date.now(), byKid: new Map((body.keys ?? []).filter((k) => k.kid).map((k) => [k.kid as string, k])) };
  }
  return keys.byKid.get(kid);
}

const b64 = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

export type AccessResult = { ok: true; email: string } | { ok: false; status: number; error: string };

export async function checkAccess(headers: Headers): Promise<AccessResult> {
  // Requests made on this PC itself (never through the tunnel); server.mjs sets this, and strips it from everyone else.
  if (headers.get("x-redstone-local") === "1") return { ok: true, email: "local" };
  // `next dev` on this PC (no server.mjs, never behind the tunnel), only when asked for explicitly.
  if (process.env.NODE_ENV !== "production" && process.env.REDSTONE_CODE_DEV_NOACCESS === "1") return { ok: true, email: "dev" };
  const c = config();
  if (!c) return { ok: false, status: 503, error: "Cloudflare Access isn't set up for Redstone Code yet." };
  const token = headers.get("cf-access-jwt-assertion");
  if (!token) return { ok: false, status: 401, error: "Sign in through Cloudflare Access first." };
  try {
    const [h, p, sig] = token.split(".");
    const header = JSON.parse(b64(h).toString("utf8")) as { alg?: string; kid?: string };
    const payload = JSON.parse(b64(p).toString("utf8")) as { aud?: string | string[]; exp?: number; iss?: string; email?: string };
    if (header.alg !== "RS256" || !header.kid) throw new Error("unexpected token");
    const jwk = await signingKey(c.teamDomain, header.kid);
    if (!jwk) throw new Error("unknown key");
    const good = verify("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: "jwk" }), b64(sig));
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!good || !auds.includes(c.aud) || payload.iss !== `https://${c.teamDomain}` || !payload.exp || payload.exp * 1000 < Date.now()) {
      throw new Error("invalid token");
    }
    return { ok: true, email: payload.email ?? "" };
  } catch {
    return { ok: false, status: 401, error: "Your Cloudflare Access sign-in isn't valid. Sign in again." };
  }
}

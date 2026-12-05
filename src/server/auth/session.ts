/**
 * Signed session cookies (HMAC-SHA256 over a base64url JSON body).
 * Uses Web Crypto only, so it runs in both the proxy and route handlers.
 * Same cookie name and token format as Redstone 1, so existing logins stay valid.
 */

export const SESSION_COOKIE = "redstone_session";
const SESSION_VERSION = "v1";
/** 30 days. */
export const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30;

const DEV_SECRET = "redstone-dev-secret-do-not-use-in-production-32";

export interface SessionPayload {
  u: string;
  exp: number;
  iat: number;
}

/** Null in production when REDSTONE_AUTH_SECRET is missing or short. */
export function getAuthSecret(): string | null {
  const secret = process.env.REDSTONE_AUTH_SECRET?.trim();
  if (secret && secret.length >= 32) return secret;
  return process.env.NODE_ENV === "production" ? null : DEV_SECRET;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage]
  );
}

export async function createSessionToken(username: string, secret: string): Promise<string> {
  const now = Date.now();
  const payload: SessionPayload = { u: username, iat: now, exp: now + SESSION_MAX_AGE_SEC * 1000 };
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), new TextEncoder().encode(body));
  return `${SESSION_VERSION}.${body}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifySessionToken(token: string, secret: string): Promise<SessionPayload | null> {
  const [version, body, sig] = token.split(".");
  if (version !== SESSION_VERSION || !body || !sig) return null;

  const sigBytes = fromBase64Url(sig);
  if (!sigBytes) return null;
  const valid = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret, "verify"),
    sigBytes as unknown as ArrayBuffer,
    new TextEncoder().encode(body)
  );
  if (!valid) return null;

  const raw = fromBase64Url(body);
  if (!raw) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(raw)) as SessionPayload;
    if (typeof p.u !== "string" || typeof p.exp !== "number" || typeof p.iat !== "number") return null;
    if (p.exp <= Date.now() || p.iat > Date.now() + 60_000) return null;
    return p;
  } catch {
    return null;
  }
}

export function sessionCookieOptions(maxAge = SESSION_MAX_AGE_SEC) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

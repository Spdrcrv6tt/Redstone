import "server-only";
import { scryptSync, timingSafeEqual } from "crypto";

/** Redstone 1 defaults, kept so the existing login keeps working. Override with REDSTONE_AUTH_* env vars. */
const DEFAULT_USER = "guestuser";
const DEFAULT_HASH_B64 = "O0r1uU1CcoNbRVAsuXwqEb48p9L67TTYP1LmbiwSeV8=";
const DEFAULT_SALT = "redstone-v1-fixed-salt-change-in-prod";

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function verifyCredentials(username: string, password: string): boolean {
  if (!username || !password) return false;
  const expectedUser = process.env.REDSTONE_AUTH_USER?.trim() || DEFAULT_USER;
  if (!safeEqual(username, expectedUser)) return false;

  const salt = process.env.REDSTONE_AUTH_PASSWORD_SALT?.trim() || DEFAULT_SALT;
  const expected = Buffer.from(process.env.REDSTONE_AUTH_PASSWORD_HASH?.trim() || DEFAULT_HASH_B64, "base64");
  const derived = scryptSync(password, salt, 32);
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 8;
const failures = new Map<string, { count: number; since: number; lockedUntil: number }>();

/** Cloudflare puts the real client address in cf-connecting-ip. */
export function clientKey(req: Request): string {
  return (
    req.headers.get("cf-connecting-ip")?.trim() ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    "local"
  );
}

export function isLocked(key: string): boolean {
  const entry = failures.get(key);
  return !!entry && entry.lockedUntil > Date.now();
}

export function recordFailure(key: string): void {
  const now = Date.now();
  if (failures.size > 1000) {
    for (const [k, v] of failures) if (now - v.since > WINDOW_MS && v.lockedUntil < now) failures.delete(k);
  }
  const entry = failures.get(key) ?? { count: 0, since: now, lockedUntil: 0 };
  if (now - entry.since > WINDOW_MS) Object.assign(entry, { count: 0, since: now, lockedUntil: 0 });
  entry.count += 1;
  if (entry.count >= MAX_FAILURES) entry.lockedUntil = now + WINDOW_MS;
  failures.set(key, entry);
}

export function clearFailures(key: string): void {
  failures.delete(key);
}

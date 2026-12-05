// Hard blocks. Full auto never lifts these: they are John's standing rules, not permissions.
import path from "node:path";

interface Rule {
  test: RegExp;
  why: string;
}

const RULES: Rule[] = [
  { test: /[\\/]\.secrets([\\/]|$)/i, why: "~/.secrets holds credentials" },
  { test: /(^|[\\/])\.env(\.[\w.-]+)?$/i, why: ".env files hold secrets" },
  { test: /(^|[\\/\s"'])[^\\/\s"']*\.env(\.[\w-]+)?(?=$|[\s"'])/i, why: ".env files hold secrets" },
  { test: /haloxr/i, why: "HaloXR law-enforcement work falls under CJIS" },
  { test: /quicksilver/i, why: "Quicksilver records are ITAR-controlled" },
  { test: /[\\/]\.openclaw[\\/]openclaw\.json/i, why: "it holds a gateway token" },
  { test: /[\\/]\.cloudflared[\\/](cert\.pem|[0-9a-f-]{36}\.json)/i, why: "it holds Cloudflare credentials" },
  { test: /credentials\.json|service[-_]account.*\.json/i, why: "it holds credentials" },
];

/** Why a path is off limits, or null. */
export function blockedPath(p: string): string | null {
  const full = path.resolve(p);
  for (const r of RULES) if (r.test.test(full) || r.test.test(p)) return r.why;
  return null;
}

/** Why a shell command is off limits, or null. Best effort: it looks for blocked paths in the text. */
export function blockedCommand(cmd: string): string | null {
  for (const r of RULES) if (r.test.test(cmd)) return r.why;
  if (/\bgit\s+add\s+(-A|--all)\b/.test(cmd) && /truelocal/i.test(cmd)) return "never `git add -A` in truelocal";
  return null;
}

import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PythonRun } from "@/lib/types";
import { DATA_DIR } from "./store";

/**
 * run_python goes to the Python runner (sandbox/runner.ts): a separate service that runs as John's Windows user
 * and runs each script in the redstone-sandbox WSL distro inside bubblewrap. This server never starts a process
 * for it; it only makes one HTTP request to 127.0.0.1 with the token the runner leaves in runner.json.
 */
function handshake(): { port: number; key: string } | null {
  try {
    const file = process.env.REDSTONE_RUNNER_FILE?.trim() || path.join(/*turbopackIgnore: true*/ DATA_DIR, "runner.json");
    const h = JSON.parse(readFileSync(file, "utf8")) as { port?: number; key?: string };
    return h.port && h.key ? { port: h.port, key: h.key } : null;
  } catch {
    return null;
  }
}

/** Runs a script in the sandbox. Throws when the runner can't run it (the tool turns that into an error result). */
export async function runPython(code: string, signal: AbortSignal): Promise<PythonRun> {
  const h = handshake();
  if (!h) throw new Error("The Python sandbox isn't running on the PC.");
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${h.port}/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-redstone-runner-key": h.key },
      body: JSON.stringify({ code }),
      // The runner may first wait for the distro to start; the script itself is stopped at 10 s.
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new Error("The Python sandbox isn't reachable.");
  }
  const body = (await res.json().catch(() => null)) as (PythonRun & { error?: string }) | null;
  if (!res.ok || !body || typeof body.exit_code !== "number") throw new Error(body?.error || `The Python sandbox answered ${res.status}.`);
  return {
    stdout: String(body.stdout ?? ""),
    stderr: String(body.stderr ?? ""),
    exit_code: body.exit_code,
    timed_out: body.timed_out === true,
    truncated: body.truncated === true,
    ms: Number(body.ms) || 0,
  };
}

/** What the model reads back: exit code, then each non-empty stream, then any limit that was hit. */
export function formatRun(r: PythonRun): string {
  const parts = [`exit_code: ${r.exit_code}`];
  if (r.stdout) parts.push(`stdout:\n${r.stdout.replace(/\n$/, "")}`);
  if (r.stderr) parts.push(`stderr:\n${r.stderr.replace(/\n$/, "")}`);
  if (r.timed_out) parts.push("[timed out after 10 s]");
  if (r.truncated) parts.push("[output truncated to 8 KB]");
  return parts.join("\n");
}

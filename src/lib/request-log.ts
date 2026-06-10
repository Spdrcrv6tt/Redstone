/** Server-side request tracing — appears in NSSM stdout.log or `npm run start` terminal. */
export function reqLog(
  event: string,
  detail?: Record<string, unknown>
): void {
  const ts = new Date().toISOString();
  const extra =
    detail && Object.keys(detail).length > 0
      ? ` ${JSON.stringify(detail)}`
      : "";
  console.log(`[Redstone ${ts}] ${event}${extra}`);
}

// Checks the status lines made from thinking text (src/server/thinking-status.ts).
// Run: node --experimental-strip-types agent/eval/thinking_status_check.mts
import { statusFromThinking as f, gerund } from "../../src/server/thinking-status.ts";
const cases: [string, string | null][] = [
  ["Let me open the NPS page about closures.", "Opening the NPS page about closures"],
  ["Let me read the nodejs.org release notes.", "Reading the nodejs.org release notes"],
  ["Let me check what the latest version is.", "Checking what the latest version is"],
  ["I'll search now.", "Searching the web"],
  ["Let me write it.", "Writing the reply"],
  ["Okay, let me double-check the math: 17 * 23 = 391.", "Double-checking the math"],
  ["Update m521: Sam moved to Seattle.", "Updating memory"],
  ["Structure is weak here.", null],
  ["The user is asking about the FAR topics of the CPA exam.", "Thinking about the FAR topics of the CPA exam"],
  ["I should figure out whether I should search.", "Figuring out whether to search"],
  ["Now I'll plan the reply.", "Planning the reply"],
];
let bad = 0;
for (const [text, want] of cases) {
  const got = f(text);
  const ok = got === want;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${JSON.stringify(got)}${ok ? "" : `  want ${JSON.stringify(want)}`}`);
}
console.log(["open", "plan", "stop", "edit", "visit", "run", "map", "write", "tie"].map(gerund).join(" "));
process.exit(bad ? 1 : 0);

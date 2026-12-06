// Which sentences count as lasting instructions (src/server/agent.ts LASTING and NOT_LASTING), read from the source
// so the check needs no server. Run: node agent/eval/standing_check.mts
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../src/server/agent.ts", import.meta.url), "utf8");
const lasting = new RegExp(src.match(/const LASTING =\s*\/(.+)\/i;/)![1], "i");
const notLasting = new RegExp(src.match(/const NOT_LASTING = \/(.+)\/i;/)![1], "i");
const counts = (s: string) => lasting.test(s) && !notLasting.test(s);

const cases: [string, boolean][] = [
  ["Call me Captain from now on.", true],
  ["For the rest of this chat, keep every answer under 40 words.", true],
  ["Please don't use bullet points or numbered lists in this chat.", true],
  ["Always answer in metric.", true],
  ["Don't do that again.", true],
  ["Stop adding summaries at the end.", true],
  ["You can call me Sam.", true],
  ["Never use emoji with me.", true],
  ["My friends call me Cap.", false],
  ["I never eat pork.", false],
  ["Write me a poem about rain.", false],
  ["What should I always pack for a hike?", false],
  ["I always forget my keys.", false],
  ["Use Python for this.", false],
  ["Never mind, what's the weather like?", false],
  ["Nevermind that.", false],
  ["Stop, I meant Tuesday.", false],
  ["Stop!", false],
];
let bad = 0;
for (const [s, want] of cases) {
  const got = counts(s);
  if (got !== want) bad++;
  console.log(got === want ? "ok  " : "FAIL", got, s);
}
console.log(bad ? `${bad} wrong` : `all ${cases.length} right`);
process.exit(bad ? 1 : 0);

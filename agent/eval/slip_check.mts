// Checks src/server/slips.ts, which mends words that slip into Chinese mid-reply: the guard holds back exactly
// the slipped passage while the reply streams, real Chinese passes untouched, and bad mends are refused.
//   node agent/eval/slip_check.mts            no server needed
//   node agent/eval/slip_check.mts --live     also asks the model (Ollama, the live model tag) to mend each slip
import { checkMend, findSlip, inCode, mayWantCjk, mendSlips, SlipGuard, slipFragment, slipNote } from "../../src/server/slips.ts";

// Paragraphs from tonight's eval replies, each with a real slip, and what the slip should become.
const SLIPS: [string, RegExp][] = [
  ['- **Thai and Indian cooking** is the big one. A "mild" Thai green curry or a默认 (default) Indian curry can still pack more heat than most people expect.', /a (default|standard|regular|typical)\b/i],
  ["That works out well in Boise: Smith's Rock, Table Rock, and the Rorschach试验 area are all close, and Red Rock Canyon is a bigger weekend trip.", /\b(test|testing|Rorschach)\b/i],
  ["Start timing once the egg goes in, and prick the big end first or use fridge-cold eggs straight from the壳... actually, simpler: lower eggs gently into already-boiling water. Keep a gentle simmer.", /\b(shell|fridge|carton)\b/i],
  ["Finish with lemon and a couple grated pecorino or a spoonful of希腊 yogurt. Faster, but only about 25g protein unless you add the cheese.", /\bGreek yogurt\b/i],
  ["- 400g pasta: rigatoni, pennes, or宽 pappardelle if you have it", /\b(wide|broad)?\s*pappardelle\b/i],
  ["Astronauts, including China's own杨利伟 (Yang Liwei), have said the Wall is very hard, often impossible, to spot with the naked eye from orbit.", /Yang Liwei/],
  ['A heat pump delivers roughly 3 units of heat per unit of electricity (that\'s the "COP" of 3) because it\'s搬运ing existing heat rather than converting electricity to heat.', /\b(moving|transferring|moves|transfers|relocating|pumping|carrying)\b/i],
];
// Chinese, Japanese or Korean an English reply means to write: never a slip.
const REAL = [
  "In Mandarin you say 谢谢 (xièxie) for thanks, and 不客气 (bú kèqi) for you're welcome.",
  'The word for Tokyo is 東京, written "東京" in kanji.',
  'print("你好, world")',
  "Korean: 감사합니다. Japanese: ありがとう.",
  "- **谢谢**: thank you",
];

let bad = 0;
const check = (ok: boolean, label: string) => {
  if (!ok) bad++;
  console.log(ok ? "ok  " : "FAIL", label);
};

/** Streams `text` through a guard in random-sized pieces; returns what was shown and what was held. */
function stream(text: string, seed: number) {
  const g = new SlipGuard(true);
  let shown = "";
  let i = 0;
  let r = seed;
  while (i < text.length) {
    r = (r * 1103515245 + 12345) % 2 ** 31;
    const n = 1 + (r % 6);
    shown += g.push(text.slice(i, i + n));
    i += n;
  }
  return { shown, held: g.take() };
}

for (const [para] of SLIPS) {
  const at = findSlip(para);
  const ok = [1, 7, 42].every((seed) => {
    const { shown, held } = stream(para, seed);
    return held.slipped && shown === para.slice(0, at) && shown + held.text === para;
  });
  check(ok, `guard holds from the slip: ${para.slice(at, at + 24)}`);
}
for (const text of REAL) {
  const { shown, held } = stream(text, 3);
  check(!held.slipped && shown + held.text === text, `real CJK passes: ${text.slice(0, 40)}`);
}
{
  const g = new SlipGuard(false);
  check(g.push("own杨利伟 (Yang") === "own杨利伟 (Yang" && !g.take().slipped, "guard off passes everything");
}

// Fragments end at the sentence's end.
check(slipFragment("it's搬运ing heat. Next one.") === "it's搬运ing heat.", "fragment stops at a full stop");
check(slipFragment("the壳... actually, simpler: lower eggs. Then") === "the壳... actually, simpler: lower eggs.", "fragment runs past an ellipsis");
check(slipFragment("or宽 pappardelle if you have it\n- next") === "or宽 pappardelle if you have it\n", "fragment stops at a line end");
check(slipFragment("own杨利伟 (Yang Liwei) said so") === "own杨利伟 (Yang Liwei) said so", "fragment runs to the end");

// The mend must be the same passage with the slip replaced.
const frag = "it's搬运ing existing heat rather than converting electricity to heat.";
check(checkMend(frag, "it's moving existing heat rather than converting electricity to heat.") !== null, "mend accepted");
check(checkMend(frag, '"it\'s moving existing heat rather than converting electricity to heat."')?.startsWith("it's") === true, "quotes around a mend dropped");
check(checkMend(frag, "it's 搬运 existing heat rather than converting electricity to heat.") === null, "mend still in Chinese refused");
check(checkMend(frag, "Sure! The word I meant was moving. Here is the corrected passage, with the right word.") === null, "chatty mend refused");
check(checkMend(frag, "it's moving heat.") === null, "shortened mend refused");
check(checkMend("or宽 pappardelle if you have it\n", "or wide pappardelle if you have it") === "or wide pappardelle if you have it\n", "line ending kept");

// mendSlips: every slip asked about, clean text between kept, a refused mend left as written.
{
  const held = "it's搬运ing heat. Then some clean text. And a spoonful of希腊 yogurt.";
  const asked: string[] = [];
  const { text, mended } = await mendSlips(held, async (f) => {
    asked.push(f);
    return f.startsWith("it's") ? "it's moving heat." : "nonsense";
  });
  check(asked.length === 2 && text === "it's moving heat. Then some clean text. And a spoonful of希腊 yogurt." && mended.length === 1, "mendSlips mends each slip once");
}

// CJK in code is meant, even glued to Latin letters; a slip after the code still counts.
const CODE = [
  "Here's the code:\n\n```python\n# 获取data from the API\nprint('你好world')\n```\n\nThat prints a greeting.",
  "Use `你好world` as the test string, then check the output.",
  '```js\nconst label = "iPhone用";\n```\nDone.',
];
for (const text of CODE) {
  const ok = [1, 7, 42].every((seed) => {
    const { shown, held } = stream(text, seed);
    return !held.slipped && shown + held.text === text;
  });
  check(ok, `CJK in code passes: ${JSON.stringify(text.slice(0, 30))}`);
}
{
  const text = "```py\nx = '你好world'\n```\nThe loop搬运s each item.";
  const { shown, held } = stream(text, 3);
  check(held.slipped && held.text.startsWith("loop搬运s") && shown + held.text === text, "slip after a code block still held");
  const asked: string[] = [];
  const all = "Then " + "loop搬运s each item. It prints `你好world` and stops.";
  await mendSlips(all.slice(5), async (f) => (asked.push(f), f), (i) => inCode(all, 5 + i));
  check(asked.length === 1, "mendSlips skips CJK in inline code");
}
check(inCode("a `b", 4) && !inCode("a `b` c", 7) && inCode("```\nx", 5) && !inCode("```\nx\n```\ny", 11), "inCode finds fences and inline code");
check(mayWantCjk("Translate these strings for my app") && mayWantCjk("How do you say hi in Japanese?") && mayWantCjk("你好") && !mayWantCjk("How does a heat pump work?"), "mayWantCjk");

if (process.argv.includes("--live")) {
  // One request per slip to the live model with the live settings (same tag and num_ctx, so Ollama doesn't reload).
  const url = process.env.OLLAMA_URL ?? "http://127.0.0.1:11434";
  const model = process.env.MODEL ?? "qwen4:35b-a3b-64k";
  for (const [para, want] of SLIPS) {
    const fragment = slipFragment(para.slice(findSlip(para)));
    const t0 = Date.now();
    const res = await fetch(`${url}/api/chat`, {
      method: "POST",
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        options: { num_ctx: 131072, num_predict: 300 },
        messages: [
          { role: "user", content: "Tell me about this." },
          { role: "assistant", content: para },
          { role: "user", content: slipNote(fragment.trim()) },
        ],
      }),
    });
    const answer = ((await res.json()) as { message?: { content?: string } }).message?.content ?? "";
    const fixed = checkMend(fragment, answer);
    check(fixed !== null && want.test(fixed), `live mend in ${Date.now() - t0} ms: ${fragment.trim().slice(0, 30)} -> ${(fixed ?? answer).trim().slice(0, 60)}`);
  }
}

console.log(bad ? `${bad} wrong` : "all right");
process.exit(bad ? 1 : 0);

// Checks src/lib/dollars.ts: prices in a reply stay money, real inline math stays math.
//   node --experimental-strip-types --no-warnings agent/eval/dollars_check.mts
import { escapeCurrency, hasMath } from "../../src/lib/dollars.ts";

const CASES: [string, string][] = [
  // From a real reply: every price was read as math.
  [
    "Gas runs roughly $1.00–1.20/therm and electricity about 13–16¢/kWh [10][12]. That's $1,000–1,300/year versus $1,500–2,000.",
    "Gas runs roughly \\$1.00–1.20/therm and electricity about 13–16¢/kWh [10][12]. That's \\$1,000–1,300/year versus \\$1,500–2,000.",
  ],
  ["It costs $5-$10 a month.", "It costs \\$5-\\$10 a month."],
  ["Between $5 and $10.", "Between \\$5 and \\$10."],
  ["Price: $20.", "Price: \\$20."],
  ["Save $5 then solve $x^2$ for x.", "Save \\$5 then solve $x^2$ for x."],
  // Math stays math.
  ["Solve $x^2 + y^2 = 1$ here.", "Solve $x^2 + y^2 = 1$ here."],
  ["So $2x + 3 = 7$, and $x = 2$.", "So $2x + 3 = 7$, and $x = 2$."],
  ["The angle $\\alpha$ is small.", "The angle $\\alpha$ is small."],
  ["$$\nE = mc^2\n$$", "$$\nE = mc^2\n$$"],
  ["Inline $$a+b$$ too.", "Inline $$a+b$$ too."],
  // Left alone: code and escapes.
  ["Run `echo $HOME` and `cost=$5`.", "Run `echo $HOME` and `cost=$5`."],
  ["Already \\$5 escaped.", "Already \\$5 escaped."],
  ["No dollars here.", "No dollars here."],
  // A $ with a space after it is never an opener.
  ["Costs $ 5 or so.", "Costs \\$ 5 or so."],
  // Math doesn't run across paragraphs.
  ["Pay $5 today.\n\nThen x$ later.", "Pay \\$5 today.\n\nThen x\\$ later."],
  // Price levels are money too.
  ["Joe's ($$) and Mike's ($$).", "Joe's (\\$\\$) and Mike's (\\$\\$)."],
  ["Mid-range ($$-$$$), close to campus.", "Mid-range (\\$\\$-\\$\\$\\$), close to campus."],
  ["| Name | Price |\n|---|---|\n| Joe's | $$ |\n| Mike's | $$$ |", "| Name | Price |\n|---|---|\n| Joe's | \\$\\$ |\n| Mike's | \\$\\$\\$ |"],
  ["$$ means moderate.", "\\$\\$ means moderate."],
  // Display math on its own line, including while it streams.
  ["$$x^2 + y^2$$", "$$x^2 + y^2$$"],
  ["$$\n\\frac{a}{b", "$$\n\\frac{a}{b"],
  ["> $$\n> a^2\n> $$", "> $$\n> a^2\n> $$"],
  // Code fences inside lists, tilde fences, and a fence still streaming keep their dollars.
  ["- Set it:\n\n  ```bash\n  echo $HOME $PATH\n  ```", "- Set it:\n\n  ```bash\n  echo $HOME $PATH\n  ```"],
  ["- Run:\n\n  ~~~\n  cost=$5 tip=$1\n  ~~~", "- Run:\n\n  ~~~\n  cost=$5 tip=$1\n  ~~~"],
  ["1. Then:\n\n   ```sh\n   export A=$HOME", "1. Then:\n\n   ```sh\n   export A=$HOME"],
];

let bad = 0;
for (const [input, want] of CASES) {
  const got = escapeCurrency(input);
  const ok = got === want;
  if (!ok) bad++;
  console.log(ok ? "ok  " : "FAIL", JSON.stringify(input).slice(0, 70), ok ? "" : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`);
}
const checks: [boolean, string][] = [
  [!hasMath(escapeCurrency("It's $5 or $10.")), "money only: no math to load"],
  [hasMath(escapeCurrency("Solve $x$.")), "math: load KaTeX"],
  [!hasMath(escapeCurrency("Joe's ($$) and Mike's ($$$).")), "price levels only: no math to load"],
];
for (const [ok, label] of checks) {
  if (!ok) bad++;
  console.log(ok ? "ok  " : "FAIL", label);
}
console.log(bad ? `${bad} wrong` : "all right");
process.exit(bad ? 1 : 0);

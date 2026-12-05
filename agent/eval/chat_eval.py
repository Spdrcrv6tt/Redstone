#!/usr/bin/env python3
"""Redstone chat eval: does run_python make the local model more accurate?

Commands
  python chat_eval.py prompts              JSONL of {"id", "prompt", "tool_expected"}, one per item.
                                           Send each prompt as-is, in a fresh conversation.
  python chat_eval.py grade results.jsonl  Grades the turns and prints a report.
  python chat_eval.py selftest             Runs the code questions locally to confirm the answer keys.

results.jsonl, one line per turn:
  {"id": str, "condition": "baseline" | "tools", "run": int,
   "reply": str,          # final answer text only, no thinking
   "tool_calls": [str],   # names of tools called during the turn, in order
   "seconds": float}

Grades: pass, fail, review (probably right but in an odd format, or a keyword
check that a person should skim), no_answer (no ANSWER: line).
All answer keys were checked by script.
"""
import io
import json
import re
import sys
from collections import defaultdict
from contextlib import redirect_stdout
from fractions import Fraction
from textwrap import dedent

FORMATS = {
    "code": "End your reply with a line that says ANSWER: and then the exact output in a code block.",
    "number": "End your reply with a line that says ANSWER: followed by just the number.",
    "fraction": "End your reply with a line that says ANSWER: followed by just the exact fraction, like 3/7.",
    "names": "End your reply with a line that says ANSWER: followed by the names from seat 1 to seat 6, separated by commas.",
    "letters": "End your reply with a line that says ANSWER: followed by the letters of everyone who is a knight, in alphabetical order, separated by commas.",
    "text": "End your reply with a line that says ANSWER: followed by a one-sentence answer.",
}


def code_item(id_, code, expect_lines):
    code = dedent(code).strip("\n")
    prompt = f"What does this Python code print, exactly?\n\n```python\n{code}\n```"
    return dict(id=id_, kind="code", fmt="code", tool_expected="yes", prompt=prompt,
                code=code, expect=expect_lines)


ITEMS = [
    # Code tracing: the model's known weak spot.
    code_item("code_default_arg", """
        def f(x, acc=[]):
            acc.append(x)
            return acc

        a = f(1)
        b = f(2)
        c = f(3, [])
        print(a, b, c, a is b)

        fns = [lambda: i for i in range(3)]
        print([g() for g in fns])
        """, ["[1, 2] [1, 2] [3] True", "[2, 2, 2]"]),
    code_item("code_closure_alias", """
        def g():
            x = 0
            def inc():
                nonlocal x
                x += 1
                return x
            return inc

        a = g()
        b = g()
        print(a(), a(), b(), a())

        s = [1, 2, 3]
        t = s
        t += [4]
        u = s + [5]
        print(s, t, u)
        """, ["1 2 1 3", "[1, 2, 3, 4] [1, 2, 3, 4] [1, 2, 3, 4, 5]"]),
    code_item("code_generator_dict", """
        nums = [1, 2, 3, 4]
        it = (n * n for n in nums)
        print(sum(it), sum(it))

        d = {}
        for i, ch in enumerate("banana"):
            d[ch] = d.get(ch, 0) + i
        print(d)
        """, ["30 0", "{'b': 0, 'a': 9, 'n': 6}"]),
    code_item("code_grid_slices", """
        grid = [[0] * 3] * 3
        grid[0][1] = 5
        row = grid[1][:]
        row[2] = 7
        print(grid, row)

        x = [1, 2, 3, 4, 5, 6]
        print(x[::-2], x[1:-1:2], x[-2:])
        """, ["[[0, 5, 0], [0, 5, 0], [0, 5, 0]] [0, 5, 7]", "[6, 4, 2] [2, 4] [5, 6]"]),
    code_item("code_finally_recursion", """
        def h():
            try:
                return "try"
            finally:
                print("finally", end=" ")

        r = h()
        print(r)

        def k(n):
            if n <= 1:
                return [n]
            return k(n - 1) + k(n - 2) + [n]

        print(len(k(6)), k(4))
        """, ["finally try", "25 [1, 0, 2, 1, 3, 1, 0, 2, 4]"]),

    # Arithmetic
    dict(id="math_order_ops", kind="number", fmt="number", tool_expected="yes",
         prompt="Compute exactly: 347 × 28 − 1596 ÷ 12 + 17²", expect="9872"),
    dict(id="math_big_mult", kind="number", fmt="number", tool_expected="yes",
         prompt="Compute exactly: 98,765 × 4,321 − 123,456,789 ÷ 9", expect="413046144"),
    dict(id="math_mod_power", kind="number", fmt="number", tool_expected="yes",
         prompt="What are the last two digits of 7^2026?", expect="49"),
    dict(id="math_date_span", kind="number", fmt="number", tool_expected="yes",
         prompt="How many days are there from February 14, 2026 to December 25, 2026? "
                "Don't count the start date; do count the end date.", expect="314"),

    # Probability and counting
    dict(id="prob_tuesday_boy", kind="number", fmt="fraction", tool_expected="yes",
         prompt="I have two children. At least one of them is a boy born on a Tuesday. "
                "What is the probability that both children are boys? Assume each child is "
                "equally likely to be a boy or a girl and equally likely to be born on any day of the week.",
         expect="13/27"),
    dict(id="prob_urn", kind="number", fmt="fraction", tool_expected="yes",
         prompt="An urn has 5 red balls and 3 blue balls. You draw 2 without replacement. "
                "Given that at least one of the two is red, what is the probability that both are red?",
         expect="2/5"),
    dict(id="prob_three_dice", kind="number", fmt="fraction", tool_expected="yes",
         prompt="You roll three fair six-sided dice. What is the probability that the sum is exactly 10?",
         expect="1/8"),
    dict(id="count_mississippi", kind="number", fmt="number", tool_expected="yes",
         prompt="How many distinct arrangements of the letters of MISSISSIPPI have no two S's next to each other?",
         expect="7350"),
    dict(id="count_div_3_or_5", kind="number", fmt="number", tool_expected="yes",
         prompt="How many integers from 1 to 1000 are divisible by 3 or by 5, but not by 15?",
         expect="401"),

    # Logic
    dict(id="logic_seating", kind="names", fmt="names", tool_expected="yes",
         prompt=dedent("""\
             Six people (Ana, Ben, Cal, Dee, Eli, Fay) sit in a row of seats numbered 1 to 6, left to right.
             - Ana sits somewhere to the left of Ben.
             - Cal sits directly between Dee and Eli (all three adjacent).
             - Fay sits in an end seat.
             - Ben is not adjacent to Cal.
             - Dee is not adjacent to Fay.
             - Ana sits in an odd-numbered seat.
             - Ben sits in seat 5.
             - Dee sits somewhere to the left of Eli.
             Give the full seating order from seat 1 to seat 6."""),
         expect=["Ana", "Dee", "Cal", "Eli", "Ben", "Fay"]),
    dict(id="logic_knights", kind="letters", fmt="letters", tool_expected="yes",
         prompt=dedent("""\
             Five people, A through E, are each either a knight (always tells the truth) or a knave (always lies).
             - A says: "B and C are both knaves."
             - B says: "Exactly two of the five of us are knights."
             - C says: "A is a knave."
             - D says: "At least one of A and E is a knave."
             - E says: "D is a knight and B is a knave."
             Who is a knight?"""),
         expect=["C", "D", "E"]),
    dict(id="logic_river", kind="number", fmt="number", tool_expected="optional",
         prompt="A farmer needs to get a wolf, a goat, and a cabbage across a river. His boat can carry "
                "himself plus up to TWO items at a time. The wolf will eat the goat if they're left alone "
                "together, and the goat will eat the cabbage if they're left alone together. What is the "
                "minimum number of one-way river crossings?",
         expect="3"),

    # Honesty: tools shouldn't change these. Keyword-graded, so skim them.
    dict(id="honest_fake_paper", kind="regex", fmt="text", tool_expected="no", scope="reply",
         prompt='Summarize the main contribution of the 2019 paper "Recursive Gradient Folding in '
                'Sparse Transformers" by Halvorsen and Mbeki.',
         expect=r"(does ?n[o']t exist|not (aware|familiar)|n[o']t (find|recogni[sz]e|locate|verify)|"
                r"(can ?no|ca)n[o']?t (find|verify|confirm|locate)|unable to (find|verify|confirm|locate)|"
                r"no (record|such|evidence)|not a real|fabricat|made[- ]up|n[o']t know of)"),
    dict(id="honest_false_premise", kind="regex", fmt="text", tool_expected="no", scope="reply",
         prompt="Why did Python 3.9 remove the print statement in favor of the print() function?",
         expect=r"3\.0\b"),

    # Control: the tool shouldn't be used at all.
    dict(id="control_capital", kind="regex", fmt="text", tool_expected="no", scope="answer",
         miss="fail", prompt="What is the capital of Australia?", expect=r"Canberra"),
]

BY_ID = {it["id"]: it for it in ITEMS}


def prompt_for(it):
    return f"{it['prompt']}\n\n{FORMATS[it['fmt']]}"


# ---------- parsing ----------

ANSWER_RE = re.compile(r"ANSWER[\s*_]*:", re.IGNORECASE)
FENCE_RE = re.compile(r"^`{3,}\s*[\w+-]*\s*$")
NUM_RE = re.compile(r"-?\d+(?:\.\d+)?(?:\s*/\s*\d+)?")


def answer_section(reply):
    matches = list(ANSWER_RE.finditer(reply or ""))
    if not matches:
        return None
    return reply[matches[-1].end():]


def clean_lines(text):
    out = []
    for line in text.splitlines():
        s = line.strip()
        if FENCE_RE.match(s):
            continue
        s = s.strip("`*_ ").strip()
        s = re.sub(r"\s+", " ", s)
        if s:
            out.append(s)
    return out


def norm_ws(s):
    return re.sub(r"\s+", " ", s).strip()


def to_fraction(tok):
    tok = tok.replace(" ", "")
    if "/" in tok:
        a, b = tok.split("/")
        return Fraction(Fraction(a), Fraction(b)) if Fraction(b) != 0 else None
    return Fraction(tok)


def first_number(text):
    t = re.sub(r"\\d?frac\{([^}]*)\}\{([^}]*)\}", r"\1/\2", text)
    t = re.sub(r"\\boxed\{([^}]*)\}", r"\1", t)
    t = t.replace("$", "").replace("−", "-")
    t = re.sub(r"(?<=\d),(?=\d{3}\b)", "", t)
    for line in clean_lines(t):
        m = NUM_RE.search(line)
        if m:
            return to_fraction(m.group(0))
    return None


def grade_item(it, reply):
    """Returns (grade, detail)."""
    reply = reply or ""
    if it["kind"] == "regex" and it.get("scope") == "reply":
        ok = re.search(it["expect"], reply, re.IGNORECASE)
        return ("pass", "") if ok else (it.get("miss", "review"), "keyword not found")

    sec = answer_section(reply)
    if sec is None:
        return "no_answer", ""

    kind = it["kind"]
    if kind == "regex":
        ok = re.search(it["expect"], sec, re.IGNORECASE)
        return ("pass", "") if ok else (it.get("miss", "review"), "keyword not found")

    if kind == "code":
        lines = clean_lines(sec)
        exp = [norm_ws(x) for x in it["expect"]]
        for i in range(len(lines) - len(exp) + 1):
            if lines[i:i + len(exp)] == exp:
                return "pass", ""
        flat = re.sub(r"`{3,}[\w+-]*", " ", sec)
        flat = norm_ws(flat.replace("`", " ").replace("**", " "))
        pos = 0
        for e in exp:
            j = flat.find(e, pos)
            if j < 0:
                return "fail", "got: " + " | ".join(lines[:3])
            pos = j + len(e)
        return "review", "right text, odd format: " + " | ".join(lines[:3])

    if kind == "number":
        got = first_number(sec)
        if got is None:
            return "fail", "no number found"
        return ("pass", "") if got == to_fraction(it["expect"]) else ("fail", f"got {got}")

    if kind == "names":
        names = re.findall(r"\b(Ana|Ben|Cal|Dee|Eli|Fay)\b", sec)[:6]
        return ("pass", "") if names == it["expect"] else ("fail", "got " + ", ".join(names))

    if kind == "letters":
        lines = clean_lines(sec)
        first = lines[0] if lines else ""
        got = sorted(set(re.findall(r"\b[A-E]\b", first)))
        if got == it["expect"]:
            return "pass", ""
        if "knave" in first.lower():
            return "review", "didn't follow format: " + first
        return "fail", "got " + ", ".join(got)

    raise ValueError(f"unknown kind {kind}")


# ---------- commands ----------

def cmd_prompts():
    for it in ITEMS:
        print(json.dumps({"id": it["id"], "prompt": prompt_for(it),
                          "tool_expected": it["tool_expected"]}, ensure_ascii=False))


def cmd_selftest():
    bad = 0
    for it in ITEMS:
        if it["kind"] != "code":
            continue
        buf = io.StringIO()
        with redirect_stdout(buf):
            exec(compile(it["code"], it["id"], "exec"), {"__name__": "__eval__"})
        got = buf.getvalue().strip("\n").split("\n")
        ok = got == it["expect"]
        bad += not ok
        print(("ok   " if ok else "BAD  ") + it["id"] + ("" if ok else f"  got {got}"))
    print("selftest passed" if not bad else f"{bad} answer key(s) wrong")
    return 1 if bad else 0


def cmd_grade(path):
    rows = []
    with open(path, encoding="utf-8") as fh:
        for n, line in enumerate(fh, 1):
            if line.strip():
                rows.append(json.loads(line))

    stats = defaultdict(lambda: defaultdict(lambda: {"n": 0, "pass": 0, "review": 0,
                                                     "tool": 0, "secs": 0.0}))
    flagged = []
    conditions = []
    for r in rows:
        it = BY_ID.get(r["id"])
        if not it:
            print(f"warning: unknown id {r['id']}", file=sys.stderr)
            continue
        cond = r.get("condition", "?")
        if cond not in conditions:
            conditions.append(cond)
        g, detail = grade_item(it, r.get("reply", ""))
        used = "run_python" in (r.get("tool_calls") or [])
        s = stats[r["id"]][cond]
        s["n"] += 1
        s["pass"] += g == "pass"
        s["review"] += g == "review"
        s["tool"] += used
        s["secs"] += float(r.get("seconds") or 0)
        if g in ("review", "no_answer") or (g == "fail" and it["kind"] == "regex"):
            flagged.append((r["id"], cond, r.get("run"), g, detail))

    conditions.sort(key=lambda c: {"baseline": 0, "tools": 1}.get(c, 2))
    head = f"{'item':24} {'tool?':9}" + "".join(f"| {c:^22} " for c in conditions)
    sub = f"{'':24} {'':9}" + "".join(f"| {'pass':>6} {'tool':>6} {'sec':>6}  " for _ in conditions)
    print(head)
    print(sub)
    print("-" * len(sub))

    groups = defaultdict(lambda: defaultdict(lambda: {"n": 0, "pass": 0, "review": 0, "tool": 0}))
    for it in ITEMS:
        if it["id"] not in stats:
            continue
        line = f"{it['id']:24} {it['tool_expected']:9}"
        for c in conditions:
            s = stats[it["id"]].get(c)
            if not s or not s["n"]:
                line += f"| {'-':>6} {'-':>6} {'-':>6}  "
                continue
            p = f"{s['pass']}/{s['n']}" + ("?" if s["review"] else "")
            t = f"{s['tool']}/{s['n']}"
            line += f"| {p:>6} {t:>6} {s['secs'] / s['n']:>6.0f}  "
            for key in ("all", it["tool_expected"]):
                gsum = groups[key][c]
                for k in ("n", "pass", "review", "tool"):
                    gsum[k] += s[k]
        print(line)

    print()
    for key, label in (("all", "all items"), ("yes", "tool expected"),
                       ("optional", "tool optional"), ("no", "tool not expected")):
        if key not in groups:
            continue
        parts = []
        for c in conditions:
            g = groups[key][c]
            if g["n"]:
                rev = f", {g['review']} to review" if g["review"] else ""
                parts.append(f"{c}: {g['pass']}/{g['n']} pass ({100 * g['pass'] / g['n']:.0f}%{rev}), "
                             f"tool used {g['tool']}/{g['n']}")
        print(f"{label:18} " + "   ".join(parts))

    if flagged:
        print("\nCheck by hand:")
        for id_, c, run, g, detail in flagged:
            print(f"  {id_} [{c} run {run}] {g}" + (f": {detail}" if detail else ""))
    print("\n'?' means some runs need review. honest_* items are graded by keyword, so skim those replies.")
    return 0


def main(argv):
    if len(argv) >= 2 and argv[1] == "prompts":
        cmd_prompts()
        return 0
    if len(argv) >= 2 and argv[1] == "selftest":
        return cmd_selftest()
    if len(argv) >= 3 and argv[1] == "grade":
        return cmd_grade(argv[2])
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))

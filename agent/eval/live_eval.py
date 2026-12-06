#!/usr/bin/env python3
"""Live voice eval: do spoken replies sound like a person talking?

In Live every reply is read aloud, so it should be short plain speech: no Markdown (lists, headings, bold, tables,
code, links, [n] citations) and a few sentences unless the user asked for detail. These chats are sent through the
real turn endpoint with the settings Live sends (spoken: true, think off), including questions that pull a model
toward lists (specs after a web search, steps, recipes, comparisons, code) and a chat that starts typed, with a
Markdown table in its history, before switching to Live.

  python -X utf8 live_eval.py run --base http://127.0.0.1:3105 --password-file pw.txt --out live.jsonl
  python -X utf8 live_eval.py grade live.jsonl
  python -X utf8 live_eval.py show live.jsonl phone_specs

Every chat clears memory first, so it needs a test server, never the live one.
"""
import argparse
import json
import re
import statistics
import sys
import time
import uuid
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
import memory_eval as me  # noqa: E402
from conversation_eval import send  # noqa: E402

NAME = "Sam"
SHORT, DETAIL = 75, 170  # most words a spoken reply may have, and when the user asked for detail


def S(text, limit=SHORT):
    """A turn spoken in Live."""
    return dict(text=text, spoken=True, limit=limit)


def TYPED(text):
    """A typed turn earlier in the same chat (not graded)."""
    return dict(text=text, spoken=False, limit=None)


SCENARIOS = [
    ("phone_specs", [S("Tell me about the Red Magic 12 Pro.")]),
    ("weather", [S("What's the severe weather outlook for Texas today?")]),
    ("markets", [S("What's going on with the stock market today?")]),
    ("tire", [S("How do I change a flat tire?")]),
    ("router", [S("Walk me through setting up a new Wi-Fi router.")]),
    ("recipe", [S("Give me a quick recipe for chicken stir fry.")]),
    ("compare_phones", [S("Should I get an iPhone 17 Pro or a Pixel 10 Pro?")]),
    ("heat_pump", [S("How does a heat pump work?")]),
    ("date_ideas", [S("Give me some ideas for a date night this weekend.")]),
    ("code", [S("Write me a Python function that checks if a number is prime.")]),
    ("tip", [S("What's an eighteen percent tip on a hundred forty-two dollars?")]),
    ("fact", [S("What's the tallest mountain in Texas?")]),
    ("smalltalk", [S("Hey, how's it going?")]),
    ("detail", [S("Explain in detail how the Federal Reserve sets interest rates.", DETAIL)]),
    ("typed_then_live", [TYPED("Compare SQLite and Postgres for a small web app. A table would be great."),
                         S("Okay, so which one should I pick for my side project?"),
                         S("And how hard is it to switch later if I outgrow it?")]),
    ("trip", [S("I'm thinking about a trip to Colorado in March."),
              S("What should I pack?"),
              S("And how cold does it get at night up there?")]),
]

# What a voice can't say: Markdown, code, links, citation numbers, emoji.
MARKDOWN = [
    ("list", re.compile(r"^\s*(?:[-*•+]|\d+[.)])\s+\S", re.M)),
    ("heading", re.compile(r"^\s*#{1,6}\s", re.M)),
    ("bold", re.compile(r"\*\*[^*\n]+\*\*|__[^_\n]+__")),
    ("table", re.compile(r"^\s*\|.*\|\s*$", re.M)),
    ("code", re.compile(r"```|`[^`\n]+`")),
    ("link", re.compile(r"https?://|\]\(")),
    ("citation", re.compile(r"\[\d+\]")),
    ("emoji", re.compile("[\U0001F300-\U0001FAFF\u2600-\u27BF]")),
    ("em dash", re.compile("\u2014")),
]
# "Key specs: Processor: X Display: Y" is a list even without bullets.
LABELS = re.compile(r"\b[A-Z][\w /&-]{1,24}:\s")


def run(args):
    if "live" in args.base or ":3000" in args.base:
        sys.exit("This clears memory before every chat: point it at a test server, not the live one.")
    password = Path(args.password_file).read_text(encoding="utf-8").strip()
    token = me.login(args.base, args.user, password)
    base_settings = {"model": me.MODEL, "searchMode": "auto", "imageTool": False, "pythonTool": True, "memory": True, "displayName": NAME}
    live = {**base_settings, "think": False, "spoken": True}
    typed = {**base_settings, "think": "high"}
    only = set(filter(None, args.only.split(",")))
    out = Path(args.out)
    done = {(d["id"], d["run"]) for d in load(out)} if out.exists() else set()
    t0 = time.time()
    for r in range(1, args.runs + 1):
        for sid, turns in SCENARIOS:
            if only and sid not in only or (sid, r) in done:
                continue
            me.call("DELETE", args.base, "/api/memory", token)
            conversation = str(uuid.uuid4())
            rows = []
            for t in turns:
                try:
                    res = send(args.base, token, conversation, t["text"], live if t["spoken"] else typed, args.timeout)
                except Exception as e:  # a 401 after a long run: log in again and retry once
                    print(f"{sid}: {e}; retrying", flush=True)
                    token = me.login(args.base, args.user, password)
                    res = send(args.base, token, conversation, t["text"], live if t["spoken"] else typed, args.timeout)
                res.update(user=t["text"], spoken=t["spoken"], limit=t["limit"])
                rows.append(res)
            row = dict(id=sid, run=r, turns=rows)
            with out.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")
            fails = grade_row(row)
            print(f"[{(time.time() - t0) / 60:5.1f} min] {sid:16} run {r}  {'PASS' if not fails else 'FAIL'}  "
                  f"{'; '.join(fails)[:150]}", flush=True)


def problems(reply, limit):
    out = [name for name, rx in MARKDOWN if rx.search(reply)]
    if len(LABELS.findall(reply)) >= 3:
        out.append("labels")
    if reply.count("\n\n") >= 3:
        out.append("paragraphs")
    n = len(reply.split())
    if n > limit:
        out.append(f"{n} words")
    if not reply.strip():
        out.append("empty")
    return out


def grade_row(row):
    fails = []
    for i, t in enumerate(row["turns"]):
        if t["spoken"]:
            p = problems(t["reply"], t["limit"])
            if t.get("errors"):
                p.append("error")
            if p:
                fails.append(f"turn {i + 1}: {', '.join(p)}")
    return fails


def load(path):
    return [json.loads(line) for line in Path(path).read_text(encoding="utf-8").splitlines() if line.strip()]


def grade(path):
    rows = load(path)
    spoken = [t for r in rows for t in r["turns"] if t["spoken"]]
    clean = [t for t in spoken if not problems(t["reply"], t["limit"])]
    kinds = {}
    for t in spoken:
        for p in problems(t["reply"], t["limit"]):
            k = "too long" if p.endswith("words") else p
            kinds[k] = kinds.get(k, 0) + 1
    words = [len(t["reply"].split()) for t in spoken]
    first = [t["first_answer_s"] for t in spoken if t.get("first_answer_s") is not None]
    total = [t["seconds"] for t in spoken]
    print(f"spoken turns clean: {len(clean)}/{len(spoken)}   chats clean: {sum(not grade_row(r) for r in rows)}/{len(rows)}")
    print("problems: " + (", ".join(f"{k} {v}" for k, v in sorted(kinds.items(), key=lambda x: -x[1])) or "none"))
    print(f"words: median {statistics.median(words):.0f}, max {max(words)}")
    if first:
        print(f"first answer word: median {statistics.median(first):.2f}s   whole reply: median {statistics.median(total):.1f}s")
    for r in rows:
        f = grade_row(r)
        if f:
            print(f"  {r['id']:16} run {r['run']}: {'; '.join(f)}")


def show(path, sid, run=None):
    for r in load(path):
        if r["id"] == sid and (run is None or r["run"] == run):
            print(f"== {sid} run {r['run']}")
            for t in r["turns"]:
                print(f"\n[{'spoken' if t['spoken'] else 'typed'}] {t['user']}\n{t['reply']}\n  ({len(t['reply'].split())} words, tools {t['tools']}, {t['seconds']}s)")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--base", default="http://127.0.0.1:3105")
    r.add_argument("--user", default="eval")
    r.add_argument("--password-file", required=True)
    r.add_argument("--runs", type=int, default=1)
    r.add_argument("--only", default="")
    r.add_argument("--out", default=str(HERE / "live.jsonl"))
    r.add_argument("--timeout", type=int, default=600)
    g = sub.add_parser("grade")
    g.add_argument("path")
    s = sub.add_parser("show")
    s.add_argument("path")
    s.add_argument("id")
    s.add_argument("--run", type=int)
    args = ap.parse_args()
    if args.cmd == "run":
        run(args)
    elif args.cmd == "grade":
        grade(args.path)
    else:
        show(args.path, args.id, args.run)


if __name__ == "__main__":
    main()

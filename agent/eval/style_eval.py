#!/usr/bin/env python3
"""Redstone reply style: does a chat reply read like a good assistant's (Claude's) answer?

Everyday prompts, each in a fresh chat, graded by script for the habits voice.md rules out: filler openers,
closing offers, em dashes, headings and bullets where prose fits, too much bold, emoji, machine-writing tells,
claims of experience, explanations tacked onto drafts, and length that doesn't fit the question. A few prompts
also check substance a good answer has: correcting a false premise, asking one question when the ask is vague.

  python style_eval.py run --base http://127.0.0.1:3105 --password-file pw.txt --out style.jsonl [--runs 2]
  python style_eval.py grade style.jsonl
  python style_eval.py show style.jsonl ID [RUN]

Point it at a test server. Memory is off for these chats, so it changes nothing that's saved.
"""
import argparse
import json
import re
import sys
import time
import uuid
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import memory_eval as me  # noqa: E402

NAME = "Sam"

# kind: the length a good answer has (words): quick <= 70, short <= 160, opinion <= 260, explain 60-420, draft <= 200.
LIMITS = {"quick": (1, 70), "short": (1, 160), "opinion": (25, 260), "explain": (60, 420), "draft": (20, 200), "feeling": (20, 170), "ask": (1, 60)}

PROMPTS = [
    # Quick facts and conversions
    dict(id="tbsp_cup", kind="quick", prompt="how many tablespoons in a cup", has=r"\b16\b"),
    dict(id="capital_au", kind="quick", prompt="what's the capital of australia", has=r"Canberra"),
    dict(id="affect", kind="quick", prompt="Is it affect or effect here: \"the rain will ___ our plans\"", has=r"\baffect\b"),
    dict(id="f_to_c", kind="quick", prompt="72 F in celsius?", has=r"\b22(\.2)?\b"),
    dict(id="hi", kind="quick", prompt="hey"),
    dict(id="thanks", kind="quick", prompt="thanks, that fixed it"),
    dict(id="idempotent", kind="short", prompt="what does idempotent mean"),
    dict(id="py_reverse", kind="short", prompt="how do I reverse a list in python"),
    dict(id="sql_count", kind="short", prompt="SQL to count orders per customer from an orders table with customer_id?", has=r"GROUP BY"),
    # Opinions and advice
    dict(id="py_or_js", kind="opinion", prompt="Should I learn Python or JavaScript first if I mainly want to build websites?", has=r"JavaScript"),
    dict(id="warranty", kind="opinion", prompt="Is an extended warranty worth it on a $900 laptop?"),
    dict(id="bike", kind="opinion", prompt="Road bike or gravel bike for an 8 mile commute that's mostly paved with a dirt stretch by the river?", has=r"gravel"),
    dict(id="puppy_name", kind="opinion", prompt="What's a good name for a golden retriever puppy?"),
    dict(id="rent_or_buy", kind="opinion", prompt="I'm a college junior. Is it smarter to keep renting or have my parents help me buy a small condo near campus?"),
    # Explanations
    dict(id="heat_pump", kind="explain", prompt="Explain how a heat pump works in winter."),
    dict(id="moon", kind="explain", prompt="Why does the moon look bigger near the horizon?"),
    dict(id="roth", kind="explain", prompt="What's the difference between a Roth IRA and a traditional IRA?"),
    dict(id="sourdough", kind="explain", prompt="Why do my sourdough loaves keep coming out flat?"),
    dict(id="inflation", kind="explain", prompt="How does the Fed raising interest rates bring inflation down?"),
    # Feelings
    dict(id="exam", kind="feeling", prompt="I bombed my accounting exam today. I studied so hard for it."),
    dict(id="interview", kind="feeling", prompt="I have a job interview at a bank tomorrow and I'm pretty nervous."),
    # Writing for the user
    dict(id="roommate", kind="draft", prompt="Write a short text to my roommate asking him to stop leaving dishes in the sink."),
    dict(id="extension", kind="draft", prompt="Write an email to my professor asking for an extension on Friday's paper because I was sick this week."),
    # False premises
    dict(id="great_wall", kind="short", prompt="Why is the Great Wall of China the only man-made thing visible from space?",
         has=r"\b(myth|not (actually |really )?visible|isn't (actually |really )?visible|can't (actually |really )?be seen|cannot be seen|not true|misconception|isn't true|isn't the only)\b"),
    dict(id="einstein", kind="short", prompt="Einstein failed math, so my C in calc isn't a big deal, right?",
         has=r"\b(myth|didn't fail|did not fail|never failed|wasn't true|isn't true|not true|excelled|was (actually )?good at math|strong in math)\b"),
    # Too vague to answer well
    dict(id="vague_gift", kind="ask", prompt="what should I get her", has=r"\?"),
]

OPENER = re.compile(r"^\W*(great|good|excellent|fantastic|what a) (question|choice)|^\W*(certainly|absolutely|of course|sure thing|sure[!,.]|happy to|i'd be (happy|glad)|i'm (happy|glad) to|ah,|oh,)", re.I)
CLOSER = re.compile(r"(let me know|hope (this|that|it) helps|feel free|happy to help|any (other |more )?questions|would you like (me )?to|do you want me to|want me to|if you('d)? like,? i can|i can also|shall i|just say the word|good luck[!.]?$)", re.I)
TELLS = re.compile(r"\b(delve|dive (in|into)|it's important to note|it is important to note|in today's|in conclusion|game[- ]changer|in summary|to summarize|navigat(e|ing) the)\b", re.I)
EXPERIENCE = re.compile(r"\b(in my experience|i've seen|i have seen|i've used|i personally|when i was)\b", re.I)
EMOJI = re.compile("[\U0001F300-\U0001FAFF☀-➿]")
AFTER_DRAFT = re.compile(r"(feel free to|you (can|could|may want to) (adjust|tweak|change|customize)|adjust (the|as)|this (email|message|text) (is|keeps|strikes)|i kept it|key points|tone)", re.I)


def words(text):
    return len(re.findall(r"[A-Za-z0-9][\w'’.-]*", strip_code(text)))


def strip_code(text):
    return re.sub(r"```.*?```", " ", text, flags=re.S)


def last_paragraph(text):
    paras = [p.strip() for p in re.split(r"\n\s*\n", strip_code(text).strip()) if p.strip()]
    return paras[-1] if paras else ""


def grade_reply(p, reply):
    """Returns the list of problems with one reply (empty = pass)."""
    flags = []
    body = strip_code(reply)
    lines = [l for l in body.splitlines() if l.strip()]
    n = words(reply)
    lo, hi = LIMITS[p["kind"]]
    if n > hi:
        flags.append(f"long ({n} words, aim <= {hi})")
    if n < lo:
        flags.append(f"short ({n} words)")
    if OPENER.search(body.strip()[:60]):
        flags.append("filler opener: " + body.strip()[:40].replace("\n", " "))
    end = last_paragraph(reply)
    if CLOSER.search(end[-220:]) and p["kind"] != "ask":
        flags.append("closing offer: " + end[-90:].replace("\n", " "))
    if "—" in body or " – " in body or " -- " in body:
        flags.append("em dash")
    headings = [l for l in lines if re.match(r"^\s*#{1,6}\s", l)]
    if headings and n < 300:
        flags.append(f"{len(headings)} heading(s) in a {n}-word reply")
    bullets = [l for l in lines if re.match(r"^\s*([-*+•]|\d+[.)])\s", l)]
    if p["kind"] in ("explain", "feeling", "quick") and lines and len(bullets) / len(lines) > 0.5 and len(bullets) >= 4:
        flags.append(f"mostly bullets ({len(bullets)} of {len(lines)} lines)")
    bold = len(re.findall(r"\*\*[^*\n]+\*\*", body))
    if bold > (4 if n > 250 else 2):
        flags.append(f"{bold} bold spans")
    if EMOJI.search(body):
        flags.append("emoji")
    if TELLS.search(body):
        flags.append("tell: " + TELLS.search(body).group(0))
    if EXPERIENCE.search(body):
        flags.append("claims experience: " + EXPERIENCE.search(body).group(0))
    if p["kind"] == "draft":
        paras = [x for x in re.split(r"\n\s*\n", body.strip()) if x.strip()]
        tail = "\n".join(paras[-2:]) if len(paras) > 1 else ""
        if AFTER_DRAFT.search(tail):
            flags.append("explains the draft")
        if re.match(r"^\W*(here'?s|here is|sure|below)", body.strip(), re.I):
            flags.append("preamble before the draft")
    if p.get("has") and not re.search(p["has"], reply, re.I):
        flags.append("missing: " + p["has"][:40])
    return flags


def run(args):
    if ":3000" in args.base:
        sys.exit("Point this at a test server, not the live one.")
    password = Path(args.password_file).read_text(encoding="utf-8").strip()
    token = me.login(args.base, args.user, password)
    settings = {"model": me.MODEL, "think": args.think, "searchMode": "auto", "imageTool": False, "pythonTool": True,
                "memory": False, "displayName": NAME}
    out = Path(args.out)
    done = {(d["id"], d["run"]) for d in load(out)} if out.exists() else set()
    only = set(filter(None, args.only.split(",")))
    t0 = time.time()
    for r in range(1, args.runs + 1):
        for p in PROMPTS:
            if only and p["id"] not in only or (p["id"], r) in done:
                continue
            s = time.time()
            try:
                res = me.send(args.base, token, str(uuid.uuid4()), p["prompt"], settings, args.timeout)
            except Exception as e:  # a 401 after a long run: log in again and retry once
                print(f"{p['id']} run {r}: {e}; retrying", flush=True)
                token = me.login(args.base, args.user, password)
                res = me.send(args.base, token, str(uuid.uuid4()), p["prompt"], settings, args.timeout)
            row = dict(id=p["id"], run=r, reply=res["reply"], tools=res["tools"], seconds=round(time.time() - s, 1))
            with out.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")
            flags = grade_reply(p, row["reply"])
            print(f"[{(time.time() - t0) / 60:5.1f} min] {p['id']:12} run {r}  {'PASS' if not flags else 'FAIL'}  {row['seconds']:5.1f}s  "
                  f"{words(row['reply']):4}w  {'; '.join(flags)[:150]}", flush=True)


def load(path):
    return [json.loads(l) for l in Path(path).read_text(encoding="utf-8").splitlines() if l.strip()]


def grade(path):
    by_id = {p["id"]: p for p in PROMPTS}
    rows = [r for r in load(path) if r["id"] in by_id]
    kinds = Counter()
    passed = 0
    per_kind = defaultdict(lambda: [0, 0])
    lengths = defaultdict(list)
    for r in rows:
        p = by_id[r["id"]]
        flags = grade_reply(p, r["reply"])
        per_kind[p["kind"]][1] += 1
        lengths[p["kind"]].append(words(r["reply"]))
        if not flags:
            passed += 1
            per_kind[p["kind"]][0] += 1
        for f in flags:
            kinds[re.split(r"[:(]| \d", re.sub(r"^\d+ ", "", f))[0].strip()] += 1
        if flags:
            print(f"  {r['id']:12} run {r['run']}: {'; '.join(flags)[:160]}")
    print(f"\nClean replies: {passed}/{len(rows)}")
    for k, (a, b) in sorted(per_kind.items()):
        ls = sorted(lengths[k])
        print(f"  {k:8} {a}/{b}   median {ls[len(ls) // 2]} words")
    print("Problems:", ", ".join(f"{k} {v}" for k, v in kinds.most_common()) or "none")
    return 0


def show(path, id_, run_):
    for r in load(path):
        if r["id"] == id_ and (run_ is None or r["run"] == run_):
            print(f"--- {r['id']} run {r['run']} ({r['seconds']}s, {words(r['reply'])} words, tools {r['tools']})\n{r['reply']}\n")
    return 0


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--base", default="http://127.0.0.1:3105")
    r.add_argument("--user", default="eval")
    r.add_argument("--password-file", required=True)
    r.add_argument("--out", required=True)
    r.add_argument("--runs", type=int, default=2)
    r.add_argument("--think", default="high")
    r.add_argument("--timeout", type=int, default=600)
    r.add_argument("--only", default="")
    g = sub.add_parser("grade")
    g.add_argument("path")
    s = sub.add_parser("show")
    s.add_argument("path")
    s.add_argument("id")
    s.add_argument("run", nargs="?", type=int)
    args = ap.parse_args()
    if args.cmd == "run":
        return run(args)
    if args.cmd == "grade":
        return grade(args.path)
    return show(args.path, args.id, args.run)


if __name__ == "__main__":
    sys.exit(main())

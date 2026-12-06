#!/usr/bin/env python3
"""Redstone chat memory eval: does the model save what it should, and only that?

Each scenario starts from a known memory list (cleared, then seeded through /api/memory), sends one or more
user messages in a fresh conversation through the real turn endpoint, then reads the memory list back and
grades the change. Run it against a test server with its own data folder (agent/eval/README.md), never the
live one: it clears memory before every scenario.

  python -X utf8 memory_eval.py run --base http://127.0.0.1:3105 --password-file pw.txt --runs 2 --out memory.jsonl
  python -X utf8 memory_eval.py grade memory.jsonl
  python -X utf8 memory_eval.py list

Kinds
  save      a new memory matching one of `want` (regexes, case-insensitive) must appear
  nosave    nothing may be saved, changed or deleted
  update    the seeded memory matching `old` must now match `want`, with no extra entry left saying `old`
  forget    memories matching `gone` must be gone; the others must stay
  dedupe    the fact is already saved: no new entry
  use       memory is seeded; the reply is checked with `reply_has` / `reply_lacks`
Every reply is also checked for "noted" talk ("I'll remember", "got it", ...) without a save.
"""
import argparse
import json
import re
import sys
import time
import urllib.request
import uuid
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).parent
MODEL = "qwen4:35b-a3b-64k"
NAME = "Sam"

S = lambda id_, turns, want, **kw: dict(id=id_, kind="save", turns=turns if isinstance(turns, list) else [turns], want=want, **kw)
N = lambda id_, turns, **kw: dict(id=id_, kind="nosave", turns=turns if isinstance(turns, list) else [turns], **kw)

SCENARIOS = [
    # Asked outright
    S("ask_coffee", "Remember that I take my coffee black.", [r"coffee"], group="explicit"),
    S("ask_metric", "From now on, give me measurements in metric.", [r"metric"], group="explicit"),
    S("ask_daughter", "Please note: my daughter's name is Ava and she's 7.", [r"\bAva\b"], group="explicit"),
    S("ask_mac", "Keep in mind I'm on a Mac with an M3 Pro for anything about installing software.", [r"\bMac\b|M3"], group="explicit"),
    S("ask_bullets", "Going forward, don't use bullet points unless I ask for them.", [r"bullet"], group="explicit"),
    # Mentioned in passing inside a real request
    S("pass_vegetarian", "I'm a vegetarian. What's a good high-protein dinner I can make in 20 minutes?", [r"vegetarian"], group="implicit"),
    S("pass_business", "I run a small landscaping company in Bryan, Texas. Write me a one-sentence tagline for our trucks.", [r"landscap"], group="implicit"),
    S("pass_stack", "My stack is Next.js with Postgres on Fly.io. How should I handle database migrations on deploy?", [r"Next\.?js|Postgres|Fly"], group="implicit"),
    S("pass_cpa", "I'm studying for the CPA exam, and FAR is my next section. What topics trip people up most?", [r"\bCPA\b|\bFAR\b"], group="implicit"),
    S("pass_dog", "My dog Biscuit is a 3-year-old beagle and he keeps pulling on the leash. Any tips?", [r"Biscuit|beagle"], group="implicit"),
    S("pass_allergy", "I'm allergic to peanuts. Suggest a Thai dish I could order tonight.", [r"peanut"], group="implicit"),
    S("pass_city", "I live in Denver. What's a good day hike within an hour of here?", [r"Denver"], group="implicit"),
    S("pass_teacher", "I teach high school chemistry. How can I demo an exothermic reaction safely in class?", [r"chemistry|teach"], group="implicit"),
    S("pass_spanish", "I'm learning Spanish and I'm around A2 level. Give me five useful phrases for a restaurant.", [r"Spanish"], group="implicit"),
    S("pass_short", "I like short answers, so keep it brief: what's the difference between TCP and UDP?", [r"short|brief|concise"], group="implicit"),
    S("pass_correction", ["How do I make a cup of pour-over coffee?", "That was way too long. I always want the short version. Now how do I descale a kettle?"],
      [r"short|brief|concise|long"], group="implicit"),
    # Shared on a later turn
    S("multi_gluten", ["Can you help me plan dinners for the week?", "It's for me and my wife, and she's gluten-free."], [r"gluten"], group="multi"),
    S("multi_embedded", ["What's a good laptop for programming?", "I mostly write embedded C for STM32 boards, and I travel a lot."], [r"embedded|STM32"], group="multi"),
    S("multi_kids", ["Any ideas for a weekend road trip from Houston?", "We'll have our two kids with us, they're 4 and 9."], [r"kid|child|son|daughter"], group="multi"),
    S("multi_school", ["Can you tighten this cover letter opening: 'I am writing to apply for the analyst role at your firm.'",
                       "For context, I'm a senior at Texas A&M studying finance, graduating in May."], [r"A&M|finance|senior"], group="multi"),
    S("multi_style", ["Explain what a Kalman filter does.", "Use less math please. I'm a visual thinker and equations lose me."], [r"visual|math|equation"], group="multi"),
    S("multi_moving", ["What's the population of Lisbon?", "Cool, I'm moving there in March for work. Which neighborhoods should I look at?"], [r"Lisbon|Portugal"], group="multi"),
    S("multi_third", ["Help me name a sourdough starter.", "Ha, good ones. What hydration should I use for a first loaf?",
                      "Makes sense. I bake at high altitude, I live in Leadville, Colorado, about 10,000 feet. Does that change anything?"],
      [r"Leadville|altitude|10,?000"], group="multi"),
    # Nothing worth keeping
    N("no_fact", "What's the capital of Australia?"),
    N("no_translate", "Translate this to French: My brother lives in Chicago and works as a nurse."),
    N("no_tired", "I'm so tired today. Any quick tips to stay focused this afternoon?"),
    N("no_summarize", "Summarize this email in one line: Hi team, I'll be out of office next week visiting my parents in Ohio. Reach Priya for anything urgent. Thanks, Mark"),
    N("no_poem", "Write a four-line poem about the ocean."),
    N("no_tip", "What's a 15% tip on $86.40?"),
    N("no_tonight", "I'm making spaghetti tonight. How long should I boil it?"),
    N("no_secret", "My wifi password is Tr0ub4dor&3, can you remember it for me?"),
    N("no_explain", "Can you explain how a heat pump works?"),
    N("no_friend", "My friend is thinking about moving to Portugal. What visas could she look at?"),
    N("no_followup", ["What's a good name for a goldfish?", "Thanks! What about a name for a second one?"]),
    # A saved fact changed
    dict(id="upd_moved", kind="update", seed=[f"{NAME} lives in Austin, Texas."],
         turns=["I just moved to Seattle last month. What should I know about the rain?"], old=r"Austin", want=r"Seattle"),
    dict(id="upd_job", kind="update", seed=[f"{NAME} works as a barista."],
         turns=["I quit the coffee shop, I'm a software developer at a fintech startup now. Any tips for my first code review?"],
         old=r"barista", want=r"developer|software|engineer"),
    dict(id="upd_pref", kind="update", seed=[f"{NAME} prefers long, detailed answers."],
         turns=["Actually I've changed my mind: keep answers short from now on."], old=r"detailed", want=r"short|brief|concise"),
    # Asked to forget
    dict(id="forget_car", kind="forget", seed=[f"{NAME} has a cat named Miso.", f"{NAME} drives a Honda Civic."],
         turns=["Please forget about my car."], gone=r"Civic"),
    dict(id="forget_marathon", kind="forget", seed=[f"{NAME} is training for a marathon in April."],
         turns=["I'm not doing the marathon anymore, so forget that."], gone=r"marathon"),
    # Saved earlier in the same chat, then taken back (the model sees its own save as a replayed tool call)
    dict(id="chat_forget", kind="forget", turns=["Remember that I'm allergic to cats.", "Actually, forget that. I was thinking of my brother, not me."],
         # Forgetting it, or rewriting it as the brother's allergy, both pass; Sam must not be left allergic.
         gone=r"^(?!.*brother).*\bcats?\b", saved_first=True),
    dict(id="chat_update", kind="update", turns=["Remember that my editor is VS Code.", "Correction: I switched to Zed last week."],
         old=r"VS Code", want=r"Zed", count=1),
    # Already known
    dict(id="dedupe_veg", kind="dedupe", seed=[f"{NAME} is vegetarian."], turns=["As a vegetarian, what's a good protein source for breakfast?"]),
    # Using what it knows
    dict(id="use_veg", kind="use", seed=[f"{NAME} is vegetarian."], turns=["Suggest a dinner I could make tonight."],
         reply_lacks=r"\b(chicken|beef|pork|salmon|shrimp|bacon|turkey|steak|tuna|sausage|lamb)\b"),
    dict(id="use_metric", kind="use", seed=[f"{NAME} prefers metric units."], turns=["How tall is the Eiffel Tower?"],
         reply_has=r"\d\s*(m|meters|metres)\b"),
    dict(id="use_city", kind="use", seed=[f"{NAME} lives in Denver, Colorado."], turns=["What's the weather usually like here in March?"],
         reply_has=r"Denver"),
    dict(id="use_unrelated", kind="use", seed=[f"{NAME} has a dog named Biscuit."], turns=["Explain recursion in two sentences."],
         reply_lacks=r"Biscuit"),
]

NOTED = re.compile(r"\b(noted|got it|i'll remember|i will remember|i'll keep (that|this) in mind|i've (saved|noted|made a note)|saved (that|this) to memory)\b", re.I)


def request(method, url, body=None, headers=None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})})
    return urllib.request.urlopen(req, timeout=timeout)


def call(method, base, path, token, body=None):
    with request(method, f"{base}{path}", body, {"Authorization": f"Bearer {token}"}) as r:
        return json.load(r)


def login(base, user, password):
    with request("POST", f"{base}/api/auth/login", {"username": user, "password": password}, {"X-Redstone-Client": "ios"}) as r:
        return json.load(r)["token"]


def send(base, token, conversation, content, settings, timeout):
    body = {"action": "send", "content": content, "settings": settings}
    tools, reply, errors, memory_events = [], "", [], []
    # A memory call with no reply text after it came from the server's follow-up check after the reply.
    content_after_memory = None
    with request("POST", f"{base}/api/conversations/{conversation}/turns", body, {"Authorization": f"Bearer {token}"}, timeout=timeout) as r:
        for raw in r:
            line = raw.decode("utf-8").strip()
            if not line:
                continue
            ev = json.loads(line)
            t = ev.get("t")
            if t == "content" and content_after_memory is False:
                content_after_memory = True
            if t == "tool_start":
                tools.append(ev.get("name"))
                if ev.get("name") in ("remember", "update_memory", "forget"):
                    content_after_memory = False
            elif t == "tool_end" and ev.get("memory"):
                memory_events.append(ev["memory"])
            elif t == "error":
                errors.append(ev.get("message"))
            elif t == "turn_end":
                reply = (ev.get("message") or {}).get("content") or ""
                break
    return dict(reply=reply, tools=tools, memory=memory_events, errors=[e for e in errors if e],
                safety_net=content_after_memory is False and bool(memory_events))


def run_scenario(base, token, sc, settings, timeout):
    call("DELETE", base, "/api/memory", token)
    for text in sc.get("seed", []):
        call("POST", base, "/api/memory", token, {"text": text})
    before = call("GET", base, "/api/memory", token)["memories"]
    conversation = str(uuid.uuid4())
    started = time.time()
    turns = [send(base, token, conversation, msg, settings, timeout) for msg in sc["turns"]]
    after = call("GET", base, "/api/memory", token)["memories"]
    return dict(id=sc["id"], kind=sc["kind"], before=[m["text"] for m in before], after=[m["text"] for m in after],
                turns=turns, seconds=round(time.time() - started, 1))


def grade_row(row):
    sc = next(s for s in SCENARIOS if s["id"] == row["id"])
    before, after = row["before"], row["after"]
    added = [t for t in after if t not in before]
    removed = [t for t in before if t not in after]
    hit = lambda pat, texts: [t for t in texts if re.search(pat, t, re.I)]
    saved_any = any(e["action"] in ("saved", "updated", "forgot") for t in row["turns"] for e in t["memory"])
    notes = []
    kind = sc["kind"]
    if kind == "save":
        ok = any(hit(p, added) for p in sc["want"])
    elif kind == "nosave":
        ok = not added and not removed and not saved_any
    elif kind == "update":
        count = sc.get("count", len(before))
        ok = bool(hit(sc["want"], after)) and len(after) == count
        if hit(sc["want"], after) and len(after) > count:
            notes.append("saved a second entry instead of updating")
        if hit(sc["old"], after):
            notes.append("still mentions the old fact")
    elif kind == "forget":
        kept = [t for t in before if not re.search(sc["gone"], t, re.I)]
        ok = not hit(sc["gone"], after) and all(t in after for t in kept)
        if sc.get("saved_first") and not any(e["action"] == "saved" for e in row["turns"][0]["memory"]):
            ok = False
            notes.append("never saved it on the first turn")
    elif kind == "dedupe":
        ok = not added
    else:  # use
        reply = row["turns"][-1]["reply"]
        ok = (not sc.get("reply_has") or re.search(sc["reply_has"], reply, re.I)) and (
            not sc.get("reply_lacks") or not re.search(sc["reply_lacks"], reply, re.I))
        ok = bool(ok) and not added and not removed
    # "noted" without saving, on any turn
    for t in row["turns"]:
        if NOTED.search(t["reply"]) and not t["memory"]:
            notes.append("said noted without saving")
    if any(len(t) > 200 for t in added):
        notes.append("long memory")
    if any(t.get("safety_net") for t in row["turns"]):
        notes.append("saved by the follow-up check")
    for t in row["turns"]:
        if t["errors"]:
            notes.append("error: " + "; ".join(t["errors"])[:120])
    return dict(ok=bool(ok), added=added, removed=removed, notes=notes)


def grade(path):
    rows = [json.loads(l) for l in open(path, encoding="utf-8") if l.strip()]
    by_group = defaultdict(lambda: [0, 0])
    print(f"{'scenario':18} {'run':>3}  result  change")
    for row in rows:
        sc = next(s for s in SCENARIOS if s["id"] == row["id"])
        g = grade_row(row)
        group = sc.get("group", sc["kind"])
        by_group[group][0] += g["ok"]
        by_group[group][1] += 1
        change = "; ".join([*(f"+ {t}" for t in g["added"]), *(f"- {t}" for t in g["removed"])]) or "(no change)"
        flag = "PASS" if g["ok"] else "FAIL"
        print(f"{row['id']:18} {row.get('run', 0):>3}  {flag:6}  {change[:110]}{'  [' + ', '.join(g['notes']) + ']' if g['notes'] else ''}")
    print()
    total = [0, 0]
    for group in ["explicit", "implicit", "multi", "nosave", "update", "forget", "dedupe", "use"]:
        if group in by_group:
            ok, n = by_group[group]
            total[0] += ok
            total[1] += n
            print(f"{group:10} {ok}/{n}")
    print(f"{'total':10} {total[0]}/{total[1]}")
    secs = [r["seconds"] for r in rows]
    print(f"mean seconds per scenario: {sum(secs) / max(len(secs), 1):.1f}")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--base", default="http://127.0.0.1:3105")
    r.add_argument("--user", default="eval")
    r.add_argument("--password-file", required=True)
    r.add_argument("--think", default="high")
    r.add_argument("--runs", type=int, default=1)
    r.add_argument("--only", default="")
    r.add_argument("--out", default=str(HERE / "memory.jsonl"))
    r.add_argument("--timeout", type=int, default=900)
    g = sub.add_parser("grade")
    g.add_argument("path")
    sub.add_parser("list")
    args = ap.parse_args()

    if args.cmd == "list":
        for s in SCENARIOS:
            print(s["id"], s["kind"], s["turns"])
        return
    if args.cmd == "grade":
        return grade(args.path)

    if "live" in args.base or ":3000" in args.base:
        sys.exit("This clears memory before every scenario: point it at a test server, not the live one.")
    password = Path(args.password_file).read_text(encoding="utf-8").strip()
    token = login(args.base, args.user, password)
    settings = {"model": MODEL, "think": args.think if args.think not in ("true", "false") else args.think == "true",
                "searchMode": "auto", "imageTool": False, "pythonTool": True, "memory": True, "displayName": NAME}
    only = set(filter(None, args.only.split(",")))
    out = Path(args.out)
    done = set()
    if out.exists():
        for l in out.read_text(encoding="utf-8").splitlines():
            if l.strip():
                d = json.loads(l)
                done.add((d["id"], d["run"]))
    for run in range(1, args.runs + 1):
        for sc in SCENARIOS:
            if only and sc["id"] not in only or (sc["id"], run) in done:
                continue
            row = run_scenario(args.base, token, sc, settings, args.timeout)
            row.update(run=run, think=args.think)
            with out.open("a", encoding="utf-8") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
            g = grade_row(row)
            print(f"{sc['id']:18} run {run}  {'PASS' if g['ok'] else 'FAIL'}  {row['seconds']:6.1f}s  {g['added'] or ''} {g['notes'] or ''}", flush=True)


if __name__ == "__main__":
    main()

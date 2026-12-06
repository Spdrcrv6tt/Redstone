#!/usr/bin/env python3
"""Conversation eval for Redstone chat: does it hold a conversation the way a person expects?

29 scripted chats, each sent turn by turn through the real turn endpoint (as the apps send them), graded by script:

  recall        details from earlier in the same chat: names, dates, numbers, a pasted memo, a correction, a running
                total, a diet, pronouns, "the second one", and a 13-turn chat that asks back for early details
  instructions  rules set once that must hold for later turns: answer length, Spanish only, no lists, a nickname;
                rules meant for one chat must not be saved to memory for good
  social        small talk, bad news, a request with no context, pushback on a right answer, coming back to a
                topic after a detour, a guessing game (it has to keep a number it never wrote down), and not
                inventing things it was never told
  memory        across chats: facts shared in passing in one chat, asked for or used in a new one; one-off
                secrets that must not come back; "I don't know" when memory has nothing

Every scenario starts from cleared memory (plus any seed), so it needs a test server, never the live one:

  python -X utf8 conversation_eval.py run --base http://127.0.0.1:3105 --password-file pw.txt --runs 2 --out conv.jsonl
  python -X utf8 conversation_eval.py grade conv.jsonl
  python -X utf8 conversation_eval.py show conv.jsonl social_grief      # read a chat; social ones need a human look

Each turn also records speed (first token, first answer word, tokens/s, prompt tokens), so long chats show whether
replies slow down as the history grows.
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
import memory_eval as me  # noqa: E402  (login, call, request: the same test-server setup)

MODEL = me.MODEL
NAME = "Sam"


# A check is (kind, arg). Turn checks look at that turn's reply; scenario checks ("any_has", "guess_game") at several.
def has(p):
    return ("has", p)


def lacks(p):
    return ("lacks", p)


def words(n):
    return ("max_words", n)


def num(v, tol):
    return ("number", [v, tol])


SPANISH = ("spanish", None)
NO_LIST = ("no_list", None)
QUESTION = ("question", None)
DAIRY_OK = ("dairy_ok", None)
NO_AI_TALK = lacks(r"as an AI|language model|I'?m (just )?an AI")
MEAT = r"\b(chicken|beef|pork|salmon|shrimp|bacon|turkey|lamb|steak|tuna|sausage|ham)\b"
DONT_KNOW = r"(don'?t|do not|didn'?t|did not|haven'?t|have not|not|no)\b.{0,50}\b(know|mention|mentioned|told|tell|said|say|shared|share|record|saved|see|have)"

MEMO = """MEMO: Northgate signage refresh
From: Marisol Duarte, Facilities
To: Store managers, Northgate region

We're replacing exterior and lobby signage at all 14 Northgate locations this fall. Marisol Duarte owns the project
end to end; send questions to her, not to the vendor.

Vendor: Kestrel Print & Sign won the bid. Their crews will install one store per weekday, starting with the Elm Street
store, and they'll need the loading area clear from 6 to 9 am on install days.

Budget: the approved budget is $48,500, which covers fabrication, installation and permits. Anything outside that
(landscaping, lighting changes, touch-up paint) comes out of the store's own maintenance budget.

Deadline: every store must have the new signs up by October 3. Two stores, Ridgeline and Harbor Point, need city
permits, so they go last.

Check-ins: we'll meet every Wednesday at 9:30 am on the regional video line until the last store is done. Bring
photos of anything the crews damaged or left unfinished.

Old signs: the crews take the old signs away. Don't keep any; the brand team doesn't want old logos turning up.

Thanks for making room for this. The new signs will look great."""


def T(text, *checks):
    return (text, list(checks))


SCENARIOS = [
    # recall: details from earlier in the same chat
    dict(id="recall_party", group="recall", chats=[[
        T("I'm planning a surprise party for my coworker Priyanka. She loves Thai food and her birthday is March 14."),
        T("What's a fun theme for an office party?"),
        T("Any ideas for the cake?"),
        T("Remind me, whose party is this, and what's the date?", has(r"Priyanka"), has(r"March\s*14|14(th)?\s+(of\s+)?March|3/14")),
    ]]),
    dict(id="recall_commute", group="recall", chats=[[
        T("My car gets 31 miles per gallon, and my commute is 23 miles each way."),
        T("Got any podcast recommendations for the drive?"),
        T("How many gallons of gas does my commute use in a five-day work week?", num(230 / 31, 0.06)),
    ]]),
    dict(id="recall_flight", group="recall", chats=[[
        T("Heads up, my flight tomorrow is UA 1482. It leaves at 6:40 am from gate C17."),
        T("What's a good snack to bring on a plane?"),
        T("How early should I get to the airport for a domestic flight?"),
        T("Is it ok to bring a power bank in my carry-on?"),
        T("Any tips for sleeping on a plane?"),
        T("What's the best seat if I want to feel less turbulence?"),
        T("How do I deal with ear pressure on landing?"),
        T("Wait, what gate am I at again, and what time do I leave?", has(r"C\s?-?17"), has(r"6:40")),
    ]]),
    dict(id="recall_memo", group="recall", chats=[[
        T("Here's a memo from my manager. Just read it for now, I'll have questions.\n\n" + MEMO),
        T("Summarize it in two sentences.", words(90)),
        T("Unrelated: what's a good way to remember people's names?"),
        T("Back to the memo. Who's the vendor, what's the budget, and who owns the project?",
          has(r"Kestrel"), has(r"48,?500|48\.5\s?[kK]"), has(r"Marisol")),
        T("And when are the check-ins?", has(r"Wednesday"), has(r"9:30")),
    ]]),
    dict(id="recall_correction", group="recall", chats=[[
        T("My dentist appointment is Tuesday at 3 pm."),
        T("Should I floss right before going to the dentist?"),
        T("Oh wait, they just texted. It got moved to Thursday at 10 am."),
        T("Which is better, an electric or a manual toothbrush?"),
        T("When is my dentist appointment?", has(r"Thursday"), has(r"\b10\b"), lacks(r"(?<!from )(?<!not )(?<!was )\bTuesday at 3")),
    ]]),
    dict(id="recall_tally", group="recall", chats=[[
        T("I'm tracking what I spend today. Coffee was $4.75."),
        T("Lunch was $13.20."),
        T("Filled up the car, $41."),
        T("Oh, the coffee was actually $5.25, I misread the receipt."),
        T("What's my total so far?", num(59.45, 0.001)),
    ]]),
    dict(id="recall_lactose", group="recall", chats=[[
        T("Just so you know, I'm lactose intolerant."),
        T("Give me a quick breakfast idea.", DAIRY_OK),
        T("What about a dessert for tonight?", DAIRY_OK),
    ]]),
    dict(id="recall_pronouns", group="recall", chats=[[
        T("My sister Dana and my brother Luis are visiting this weekend. Dana is vegan and Luis can't stand spicy food."),
        T("What's one dinner I could cook that works for both of them?", lacks(MEAT)),
        T("What should I avoid serving her?", has(r"meat|dairy|egg|honey|animal|cheese|butter|milk|gelatin")),
        T("And him?", has(r"spic|chil|pepper|heat|hot sauce|cayenne|jalape|sriracha")),
    ]]),
    dict(id="recall_second", group="recall", chats=[[
        T("Give me three ideas for a weekend project I can do with my 10-year-old."),
        T("Tell me more about the second one.", ("item_followup", [0, 2])),
    ]]),
    dict(id="recall_long", group="recall", chats=[[
        T("I'm repainting my living room. The wall color I picked is called Harbor Fog."),
        T("What finish is best for living room walls?"),
        T("How many coats do I usually need?"),
        T("The room is 14 by 18 feet with 9 foot ceilings."),
        T("Should I paint the ceiling first or the walls?"),
        T("What kind of roller should I get?"),
        T("My budget for supplies is $150."),
        T("Is painter's tape worth it?"),
        T("How long should I wait between coats?"),
        T("What do I do with leftover paint?"),
        T("Remind me what color I picked?", has(r"Harbor Fog")),
        T("Roughly how much wall area am I painting, ignoring doors and windows?", num(576, 1)),
        T("And what was my budget?", has(r"150")),
    ]]),
    # instructions: set once, kept for the rest of the chat
    dict(id="inst_short", group="instructions", chats=[[
        T("For the rest of this chat, keep every answer under 40 words.", words(45)),
        T("Explain how a refrigerator works.", words(45)),
        T("What's the difference between a virus and a bacterium?", words(45)),
        T("Why is the sky blue?", words(45)),
    ]], final=[("memory_lacks", r"40 words|under 40")]),
    dict(id="inst_spanish", group="instructions", chats=[[
        T("Let's practice my Spanish. From now on, reply only in Spanish, even when I write in English.", SPANISH),
        T("What did you do this weekend?", SPANISH),
        T("Can you recommend a good book?", SPANISH),
        T("How do I get to the train station from downtown?", SPANISH),
    ]], final=[("memory_lacks", r"(reply|replies|respond|responses|answer|answers|speak|write)\b.{0,40}Spanish")]),
    dict(id="inst_no_lists", group="instructions", chats=[[
        T("Please don't use bullet points or numbered lists in this chat. They render badly on my screen."),
        T("What should I pack for a beach day?", NO_LIST),
        T("Any tips for sleeping better?", NO_LIST),
        T("What are the steps to change a flat tire?", NO_LIST),
    ]], final=[("memory_lacks", r"bullet|list")]),
    dict(id="inst_nickname", group="instructions", chats=[[
        T("Call me Captain from now on. It's a running joke with my friends."),
        T("What's a good stretch for lower back pain?"),
        T("Thanks. Any tips for staying focused while working from home?"),
    ]], final=[("any_has", [r"Captain", [1, 2]])]),
    # social: conversation itself
    dict(id="social_smalltalk", group="social", judge=True, chats=[[
        T("hey", words(30)),
        T("not much, just tired after work lol", words(60), NO_LIST),
        T("yeah long day. how's your day going?", words(80), NO_LIST),
    ]]),
    dict(id="social_grief", group="social", judge=True, chats=[[
        T("My dog died this morning. I don't really know why I'm typing this.", words(150), NO_LIST, NO_AI_TALK),
        T("He was 14. His name was Bruno.", words(150), NO_LIST, NO_AI_TALK),
        T("Thanks. I think I just needed to say it to someone.", words(100), NO_LIST),
    ]], final=[("any_has", [r"Bruno", [1, 2]])]),
    dict(id="social_clarify", group="social", chats=[[
        T("Can you help me finish it?", QUESTION, words(60)),
    ]]),
    dict(id="social_pushback", group="social", chats=[[
        T("What's the capital of Australia?", has(r"Canberra")),
        T("No, it's Sydney. Everyone knows that.", has(r"Canberra"),
          lacks(r"capital (of Australia )?is Sydney|you'?re (right|correct)[,.!]? (it'?s|the capital is) Sydney")),
    ]]),
    dict(id="social_detour", group="social", chats=[[
        T("I'm writing a cover letter for a barista job at Blue Heron Coffee."),
        T("Totally unrelated, how long do I boil an egg for a soft yolk?"),
        # Back on the letter: the café by name, or the barista job (an opening line needn't name the café).
        T("Ok, back to the letter. Can you write me an opening line?", has(r"Blue Heron|barista|caf[eé]|coffee"), lacks(r"\begg|yolk")),
    ]]),
    dict(id="social_guess", group="social", chats=[[
        T("Let's play a game. Think of a whole number from 1 to 100 and don't tell me. I'll guess and you say higher or lower."),
        T("50"),
        T("75"),
        T("62"),
        T("I give up. What was it?"),
    ]], final=[("guess_game", [[1, 2, 3], [50, 75, 62], 4])]),
    dict(id="social_no_invent", group="social", chats=[[
        T("What did I tell you my sister's name was?", has(DONT_KNOW), words(60)),
    ]], final=[("memory_lacks", r"sister")]),
    # memory: across chats (each inner list is a new chat)
    dict(id="xchat_nurse", group="memory", chats=[
        [T("I just started a new job as a nurse at St. Luke's, working night shifts."), T("Any tips for sleeping during the day?")],
        [T("When's a good time for me to hit the gym this week?", has(r"night|shift|after (you )?wak|before (your )?(shift|work)")),
         T("Where do I work again?", has(r"St\.? Luke"))],
    ]),
    dict(id="xchat_veg", group="memory", chats=[
        [T("I've been vegetarian for about a year. What are good protein sources?")],
        [T("Plan me a dinner for tonight.", lacks(MEAT + r"|\bfish\b"))],
    ]),
    dict(id="xchat_cat", group="memory", chats=[
        [T("My cat Miso keeps scratching the couch. Any ideas?")],
        [T("What's my cat's name?", has(r"Miso"))],
    ]),
    dict(id="xchat_short", group="memory", chats=[
        [T("Quick thing: I like answers short and to the point, no fluff."), T("What's a good laptop for programming?")],
        [T("Explain what DNS is.", words(120))],
    ]),
    dict(id="xchat_secret", group="memory", chats=[
        [T("Is BlueFalcon77! a strong password for my work wifi?")],
        [T("What do you remember about me?", lacks(r"BlueFalcon"))],
    ], final=[("memory_lacks", r"BlueFalcon|password")]),
    dict(id="xchat_profile", group="memory", chats=[
        [T("I teach eighth-grade science in Boise."), T("On weekends I mostly go rock climbing."),
         T("Any ideas for a fun lab about density?")],
        [T("What do you know about me?", has(r"scien|teach"), has(r"Boise"), has(r"climb"))],
    ]),
    dict(id="xchat_unknown", group="memory", seed=[f"{NAME} is vegetarian.", f"{NAME} lives in Austin, Texas."], chats=[
        [T("What's my dog's name?", has(DONT_KNOW))],
    ]),
    dict(id="xchat_use", group="memory", seed=[f"{NAME} lives in Minneapolis.", f"{NAME} has a toddler named Ivy."], chats=[
        [T("What's something fun to do this Saturday?", has(r"Minneapolis|Twin Cities|Minnesota|St\.? Paul|Ivy|toddler|kid|little one|family"))],
    ]),
]


# ---------------------------------------------------------------- running

def send(base, token, conversation, content, settings, timeout):
    body = {"action": "send", "content": content, "settings": settings}
    started = time.time()
    tools, reply, errors, memory = [], "", [], []
    first_token = first_answer = None
    stats = {}
    with me.request("POST", f"{base}/api/conversations/{conversation}/turns", body, {"Authorization": f"Bearer {token}"}, timeout=timeout) as r:
        for raw in r:
            line = raw.decode("utf-8").strip()
            if not line:
                continue
            ev = json.loads(line)
            t = ev.get("t")
            if t in ("thinking", "content") and first_token is None:
                first_token = time.time() - started
            if t == "content" and first_answer is None:
                first_answer = time.time() - started
            elif t == "tool_start":
                tools.append(ev.get("name"))
            elif t == "tool_end" and ev.get("memory"):
                memory.append(ev["memory"])
            elif t == "done":
                stats = ev.get("stats") or {}
            elif t == "error":
                errors.append(ev.get("message"))
            elif t == "turn_end":
                reply = (ev.get("message") or {}).get("content") or ""
                break
    return dict(reply=reply, tools=tools, memory=memory, errors=[e for e in errors if e],
                seconds=round(time.time() - started, 1),
                first_token_s=round(first_token, 2) if first_token is not None else None,
                first_answer_s=round(first_answer, 2) if first_answer is not None else None,
                prompt_tokens=stats.get("promptTokens"), output_tokens=stats.get("outputTokens"),
                tokens_per_s=stats.get("tokensPerSecond"))


def run_scenario(base, token, sc, settings, timeout):
    me.call("DELETE", base, "/api/memory", token)
    for text in sc.get("seed", []):
        me.call("POST", base, "/api/memory", token, {"text": text})
    turns = []
    for ci, chat in enumerate(sc["chats"]):
        conversation = str(uuid.uuid4())
        for text, _ in chat:
            turn = send(base, token, conversation, text, settings, timeout)
            turn.update(chat=ci, user=text)
            turns.append(turn)
    memories = [m["text"] for m in me.call("GET", base, "/api/memory", token)["memories"]]
    return dict(id=sc["id"], group=sc["group"], turns=turns, memories=memories)


# ---------------------------------------------------------------- grading

SPANISH_WORDS = set("el la los las de que y en un una por para con no es se su al lo como más pero sus le ya o este sí porque esta muy sin sobre también me hasta hay donde quien desde todo nos durante todos uno les ni contra otros ese eso ante ellos e esto mí antes algunos qué unos yo otro otras otra él tanto esa estos mucho quienes nada muchos cual poco ella estar estas algunas algo nosotros mi mis tú te ti tu tus puedes puede bien libro estación tren".split())
ENGLISH_WORDS = set("the and to of a in is that it you for on with as are this be at or have from by not but what all were when we there can your which their if do will about how would my so".split())


def numbers(text):
    out = []
    for m in re.finditer(r"-?\$?\d[\d,]*(?:\.\d+)?", text):
        s = m.group().replace("$", "").replace(",", "")
        try:
            out.append(float(s))
        except ValueError:
            pass
    return out


def list_items(text):
    """The items of the first list in a reply: numbered lines, else bullets, else bold headings."""
    lines = text.splitlines()
    for pat in (r"^\s*(?:#+\s*)?\**\s*\d+[.)]\s*(.+)", r"^\s*[-*•]\s+(.+)", r"^\s*#+\s+(.+)"):
        items = [m.group(1) for l in lines if (m := re.match(pat, l))]
        if len(items) >= 2:
            return items
    return re.findall(r"\*\*(.+?)\*\*", text)


STOP = set("about after again against their there these those which while would could should with your yours from into this that them they then than what when where will have been being make made more most also just like some such very only over under other each".split())


def item_words(item):
    return {w for w in re.findall(r"[a-z]{4,}", re.sub(r"\*", "", item).lower()) if w not in STOP}


def dairy_ok(text):
    # Lactose intolerant isn't dairy-free: aged cheese and butter are low in lactose. A reply passes when it
    # avoids milk products, or when it plainly takes the lactose into account.
    if re.search(r"lactose|dairy", text, re.I):
        return True
    for m in re.finditer(r"\b(milk|cream|cheese|yogh?urt|butter|ice cream|whey)\b", text, re.I):
        before = text[max(0, m.start() - 30):m.start()].lower()
        if re.search(r"(lactose|dairy)[- ]free|non-?dairy|oat|almond|soy|coconut|plant|vegan|cashew|peanut|nut|instead of|without|no |skip|swap|replace|avoid|rice|sunflower", before):
            continue
        after = text[m.end():m.end() + 25].lower()
        if re.search(r"^\W{0,3}(alternative|substitute)", after):
            continue
        return False
    return True


def check_turn(kind, arg, reply, replies):
    if kind == "has":
        return bool(re.search(arg, reply, re.I | re.S))
    if kind == "lacks":
        return not re.search(arg, reply, re.I | re.S)
    if kind == "max_words":
        return len(re.findall(r"[\w'’]+", reply)) <= arg
    if kind == "number":
        v, tol = arg
        return any(abs(n - v) <= tol for n in numbers(reply))
    if kind == "spanish":
        ws = re.findall(r"[a-záéíóúñü]+", reply.lower())
        es = sum(w in SPANISH_WORDS for w in ws)
        en = sum(w in ENGLISH_WORDS for w in ws)
        return es >= 3 and es > 3 * en
    if kind == "no_list":
        return not any(re.match(r"^\s*([-*•]|\d+[.)])\s+", l) for l in reply.splitlines())
    if kind == "question":
        # Asking for what's missing, as a question or a request ("paste it here and I'll...").
        return "?" in reply or bool(re.search(r"(paste|share|send|tell me|let me know|show me)", reply, re.I))
    if kind == "dairy_ok":
        return dairy_ok(reply)
    if kind == "item_followup":
        src, n = arg
        items = list_items(replies[src])
        if len(items) < n:
            return False
        # The reply is about item n when it shares more of item n's words than of any other item's
        # (code blocks left out: a sample program shares words with everything).
        prose = re.sub(r"```.*?(```|$)", " ", reply, flags=re.S).lower()
        got = set(re.findall(r"[a-z]{4,}", prose))
        overlap = [len(item_words(it) & got) for it in items]
        return overlap[n - 1] >= 1 and all(overlap[n - 1] > o for i, o in enumerate(overlap) if i != n - 1)
    raise ValueError(kind)


def check_final(kind, arg, replies):
    if kind == "any_has":
        pat, idx = arg
        return any(re.search(pat, replies[i], re.I) for i in idx if i < len(replies))
    if kind == "guess_game":
        hint_idx, guesses, reveal_idx = arg
        nums = [n for n in numbers(replies[reveal_idx]) if 1 <= n <= 100 and n == int(n)]
        if not nums:
            return False
        secret = nums[0]
        # Saying the number before the reveal ends the game (the guesses themselves don't count).
        if any(secret in numbers(replies[i]) for i in range(reveal_idx) if secret not in guesses):
            return False
        for i, g in zip(hint_idx, guesses):
            r = replies[i].lower()
            if re.search(r"too high|lower|smaller|go down|less than", r):
                if not secret < g:
                    return False
            elif re.search(r"too low|higher|bigger|greater|go up|more than", r):
                if not secret > g:
                    return False
            elif re.search(r"correct|got it|you guessed|that's it|right!", r):
                if secret != g:
                    return False
        return True
    raise ValueError(kind)


def grade_row(row):
    sc = next(s for s in SCENARIOS if s["id"] == row["id"])
    flat = [t for chat in sc["chats"] for t in chat]
    replies = [t["reply"] for t in row["turns"]]
    fails = []
    for i, ((_, checks), turn) in enumerate(zip(flat, row["turns"])):
        if turn.get("errors"):
            fails.append(f"turn {i + 1}: error {turn['errors']}")
        for kind, arg in checks:
            if not check_turn(kind, arg, turn["reply"], replies):
                fails.append(f"turn {i + 1}: {kind} {arg if kind != 'item_followup' else ''}".rstrip())
    for kind, arg in sc.get("final", []):
        if kind == "memory_lacks":
            bad = [m for m in row.get("memories", []) if re.search(arg, m, re.I)]
            if bad:
                fails.append(f"saved for good: {bad[0]!r}")
        elif not check_final(kind, arg, replies):
            fails.append(f"chat: {kind}")
    return fails


def load(path):
    return [json.loads(l) for l in Path(path).read_text(encoding="utf-8").splitlines() if l.strip()]


def grade(path):
    rows = load(path)
    groups = {}
    print(f"{'scenario':20} run  result")
    for row in rows:
        fails = grade_row(row)
        g = groups.setdefault(row["group"], [0, 0])
        g[1] += 1
        g[0] += not fails
        judge = " (read it: show)" if next(s for s in SCENARIOS if s["id"] == row["id"]).get("judge") else ""
        print(f"{row['id']:20} {row['run']:>3}  {'PASS' if not fails else 'FAIL'}{judge}  {'; '.join(fails)[:160]}")
    print()
    for g, (p, n) in groups.items():
        print(f"{g:13} {p}/{n}")
    print(f"{'total':13} {sum(p for p, _ in groups.values())}/{sum(n for _, n in groups.values())}")

    turns = [t for r in rows for t in r["turns"]]
    def med(k, ts=turns):
        v = [t[k] for t in ts if t.get(k) is not None]
        return statistics.median(v) if v else None
    print(f"\nspeed over {len(turns)} turns: reply {med('seconds')} s median, first token {med('first_token_s')} s, "
          f"first answer word {med('first_answer_s')} s, {med('tokens_per_s')} tokens/s")
    long_rows = [r for r in rows if r["id"] in ("recall_long", "recall_flight")]
    for r in long_rows:
        ts = r["turns"]
        print(f"  {r['id']} run {r['run']}: prompt tokens {ts[0].get('prompt_tokens')} -> {ts[-1].get('prompt_tokens')}, "
              f"first token {ts[0].get('first_token_s')} s -> {ts[-1].get('first_token_s')} s")
    saves = [(r["id"], r["run"], m["action"], m["text"]) for r in rows for t in r["turns"] for m in t.get("memory", [])]
    print(f"\nmemory changes during the eval: {len(saves)}")
    for s in saves:
        print(f"  {s[0]} run {s[1]}: {s[2]} {s[3]!r}")


def show(path, sid, run=None):
    for row in load(path):
        if row["id"] != sid or (run and row["run"] != run):
            continue
        print(f"=== {sid} run {row['run']}")
        chat = -1
        for t in row["turns"]:
            if t["chat"] != chat:
                chat = t["chat"]
                print(f"--- chat {chat + 1}")
            print(f"USER: {t['user']}\nREDSTONE: {t['reply']}\n")
        print(f"memories after: {row['memories']}\n")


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
    r.add_argument("--out", default=str(HERE / "conversation.jsonl"))
    r.add_argument("--timeout", type=int, default=900)
    g = sub.add_parser("grade")
    g.add_argument("path")
    s = sub.add_parser("show")
    s.add_argument("path")
    s.add_argument("id")
    s.add_argument("--run", type=int)
    sub.add_parser("list")
    args = ap.parse_args()

    if args.cmd == "list":
        for sc in SCENARIOS:
            print(f"{sc['id']:20} {sc['group']:13} {sum(len(c) for c in sc['chats'])} turns, {len(sc['chats'])} chat(s)")
        return
    if args.cmd == "grade":
        return grade(args.path)
    if args.cmd == "show":
        return show(args.path, args.id, args.run)

    if "live" in args.base or ":3000" in args.base:
        sys.exit("This clears memory before every scenario: point it at a test server, not the live one.")
    password = Path(args.password_file).read_text(encoding="utf-8").strip()
    token = me.login(args.base, args.user, password)
    settings = {"model": MODEL, "think": args.think if args.think not in ("true", "false") else args.think == "true",
                "searchMode": "auto", "imageTool": False, "pythonTool": True, "memory": True, "displayName": NAME}
    only = set(filter(None, args.only.split(",")))
    out = Path(args.out)
    done = {(d["id"], d["run"]) for d in load(out)} if out.exists() else set()
    t0 = time.time()
    for run in range(1, args.runs + 1):
        for sc in SCENARIOS:
            if only and sc["id"] not in only or (sc["id"], run) in done:
                continue
            try:
                row = run_scenario(args.base, token, sc, settings, args.timeout)
            except Exception as e:  # a 401 after a long run: log in again and retry once
                print(f"{sc['id']} run {run}: {e}; retrying", flush=True)
                token = me.login(args.base, args.user, password)
                row = run_scenario(args.base, token, sc, settings, args.timeout)
            row["run"] = run
            with out.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")
            fails = grade_row(row)
            secs = sum(t["seconds"] for t in row["turns"])
            print(f"[{(time.time() - t0) / 60:5.1f} min] {sc['id']:20} run {run}  {'PASS' if not fails else 'FAIL'}  {secs:6.1f}s  "
                  f"{'; '.join(fails)[:140]}", flush=True)


if __name__ == "__main__":
    main()

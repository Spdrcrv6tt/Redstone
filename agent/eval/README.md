# Evals

| File | What it measures | How to run |
|---|---|---|
| `chat_eval.py` | Redstone chat's accuracy with and without `run_python`: 20 questions with answer keys checked by script (code tracing, arithmetic, probability, logic, honesty, a control), and the grader. | `python -X utf8 chat_eval.py selftest`, `... prompts`, `... grade results.jsonl` (`-X utf8` on Windows: the prompts contain `×`, `−`, `²`) |
| `chat_eval_run.py` | Sends `chat_eval.py`'s prompts through the real chat turn endpoint (`POST /api/conversations/<id>/turns`, a fresh conversation per turn), in two conditions (`baseline`: run_python off, `tools`: on), and writes `results.jsonl`. Also records speed per turn (first token, first answer word, tokens/s, the memory check's time) and any memory saves; `--memory on` (the default, as in the apps) clears memory before every turn. Resumes where it stopped. | See below. |
| `memory_eval.py` | Saved memory in chat: 46 scenarios, each from a known memory list, graded on the list afterwards. Does the model save facts asked for outright, mentioned in passing or shared in a follow-up; save nothing from trivia, one-off tasks, translations or secrets; update, forget and avoid duplicates; and use memories without dragging in unrelated ones. Also flags "noted" talk with no save, and saves that only the server's follow-up check caught. | Against a test server (below; it clears memory before every scenario): `python -X utf8 memory_eval.py run --base http://127.0.0.1:3105 --password-file pw.txt --runs 2 --out memory.jsonl`, then `... grade memory.jsonl` |
| `conversation_eval.py` | Holding a conversation: 29 scripted chats, 104 turns, graded by script. Recall within a chat (names, dates, numbers, a pasted memo, a correction, a running total, pronouns, "the second one", a 13-turn chat), instructions that must hold for later turns (length, Spanish, no lists, a nickname) and must not be saved for good when meant for one chat, small talk, bad news, pushback, a detour, a guessing game, not inventing things, and memory across chats. Records speed per turn. | Against a test server (it clears memory before every chat): `python -X utf8 conversation_eval.py run --base http://127.0.0.1:3105 --password-file pw.txt --runs 2 --out conv.jsonl`, then `... grade conv.jsonl`; `... show conv.jsonl social_grief` prints a chat to read |
| `style_eval.py` | Reply style: does a chat reply read like a good assistant's answer? 26 everyday prompts (quick facts, advice, explanations, bad news, drafts, false premises, a vague ask), each in a fresh chat with memory off. Graded by script for filler openers, closing offers, em dashes, headings and bullets where prose fits, too much bold, emoji, machine-writing tells, claims of experience, notes after a draft, length for the kind of question, and a few must-haves (correcting the premise, asking one question). | Against a test server: `python -X utf8 style_eval.py run --base http://127.0.0.1:3105 --password-file pw.txt --runs 2 --out style.jsonl`, then `... grade style.jsonl`; `... show style.jsonl heat_pump` |
| `live_eval.py` | Live voice: do spoken replies sound like a person talking? 16 chats sent with Live's settings (`spoken: true`, think off), including questions that pull toward lists (specs after a web search, steps, a recipe, a comparison, code) and a chat that starts typed with a Markdown table before switching to Live. Graded by script: no Markdown, code, links, citation numbers, emoji or em dashes, and at most 75 words (170 when the user asked for detail). | Against a test server (it clears memory before every chat): `python -X utf8 live_eval.py run --base http://127.0.0.1:3105 --password-file pw.txt --runs 3 --out live.jsonl`, then `... grade live.jsonl`; `... show live.jsonl router` |
| `code_suite.py` | Redstone Code (the agent host): 28 tasks in fresh copies of `code_suite_templates/`, each checked by script (bug fixes, a server with tests, refactors, CAD, a PDF, refusing secrets, web search...). The `o` tasks (Dec 6) are jobs beyond code: a PCB business card (DRC clean, the given details used exactly, no invented job titles, renders looked at), a Word memo, an Excel budget with formulas and a chart, a 5-slide PowerPoint, a chart from a CSV with the right answer, and a crop-not-stretch image. | Against a test agent host, with the toolbox Python (the checks open Office files and images): `~/.redstone/code/py/Scripts/python.exe -u code_suite.py <round> high [only=o1,o2]`. Rounds go to `runs/`. |
| `standing_check.mts`, `thinking_status_check.mts`, `slip_check.mts` | Quick checks with no server: which sentences count as lasting instructions; the status line's wording; and the guard that mends a word slipping into Chinese (the 7 real slips streamed in random pieces, real Chinese left alone, bad mends refused). `slip_check.mts --live` also asks the live model to mend each real slip. | `node agent/eval/slip_check.mts [--live]` (likewise the others) |

## Running the chat eval without touching the real chat list

Run the new code as a dev server with its own data folder and a throwaway login, so eval conversations never land
in John's chats:

```
# a throwaway login: REDSTONE_AUTH_PASSWORD_SALT and REDSTONE_AUTH_PASSWORD_HASH = base64(scrypt(password, salt, 32))
REDSTONE_AUTH_USER=eval REDSTONE_AUTH_PASSWORD_SALT=... REDSTONE_AUTH_PASSWORD_HASH=... \
REDSTONE_DATA_DIR=<scratch>/evaldata REDSTONE_RUNNER_FILE=D:/OLLAMA_HOST/redstone-data/runner.json \
  npx next dev --hostname 127.0.0.1 --port 3105

python -X utf8 chat_eval_run.py --base http://127.0.0.1:3105 --password-file <scratch>/pw.txt --think high --runs 3
python -X utf8 chat_eval.py grade results.jsonl
```

Both conditions use the same settings apart from `pythonTool`: think level as given (chat's default for
`qwen4:35b-a3b-64k` is the model's own, `high`), web search `auto`, image generation off (an image job would
unload the chat model mid-eval).

## Redstone Code suite results (Dec 6, 2026, qwen4:35b-a3b-64k, think high, 1 run)

| Version | New jobs (o1-o6: PCB card, Word, Excel, PowerPoint, chart, image) | Original 22 | Time for o1-o6 |
|---|---|---|---|
| Before (v2 as deployed Dec 6) | 4/6 | not rerun | 2,297 s |
| Skills, toolbox kits, finish check, edit and guard fixes | 6/6 | 22/22 | 838 s |

Before, the PCB card ran out of its 15 minutes after 99 tool calls and still had letters without holes and a front
that was 94% bare gold; the Word memo hung on Word for 15 minutes, never looked at, and the run killed every
WINWORD.EXE by name. After, the card took 6 minutes and 13 tool calls (pcb-art skill: correct letters, gold traces,
a robot logo on the back, no invented titles), and the memo 90 s. The finish check sent the agent back to work in
6 of 28 tasks (a screen it hadn't looked at, an output it hadn't opened) and passed without a trace in the rest.

## Coding model comparison (Dec 7, 2026, Aider polyglot exercises through Redstone Code)

`coder_bench.py` gives the agent the hardest Exercism exercises (Aider's polyglot set) with the stub and instructions
only, grades each against the hidden tests, and sends the failing output back for a second try, as Aider does. One
model at a time on the 4090, 64K context (qwen4 at its usual 128K), thinking on where the model has it.

The first pass let the agent use the web, and qwen4 fetched the published tests or reference solutions for 26 of 38
exercises (31/38 with them). The rerun blocks Exercism, GitHub copies and the grader's folders through
`REDSTONE_EVAL_BLOCK` (an eval-only guard pattern; unset on the real agent host). Clean results, the same 16 exercises
(10 Python, 6 JavaScript, seed 7):

| Model | Try 1 | Try 2 | Python | JavaScript | Time | Speed | VRAM |
|---|---|---|---|---|---|---|---|
| qwen3.8:27b-64k (dense) | 4/16 | 12/16 | 9/10 | 3/6 | 62 min | 95 tok/s | 17 GB, all on GPU |
| qwen4:35b-a3b-64k (MoE, current) | 2/16 | 8/16 | 6/10 | 2/6 | 64 min | 91 tok/s | 37 GB, 54% on GPU |
| qwen3-coder:30b-64k (MoE coder) | 3/16 | 8/16 | 6/10 | 2/6 | 28 min | 144 tok/s | all on GPU |
| qwen3-coder-next 80B-A3B, Unsloth UD-Q3_K_XL | 6/16 | 11/16 | 7/10 | 4/6 | 46 min | 60 tok/s | 37 GB, 61% on GPU |

The 80B ran the next morning (Dec 7, 08:09) from the GGUF on Hugging Face, imported with the `qwen3-coder` renderer
and parser of Ollama's own `qwen3-coder-next` (its library has no 3-bit tag). It had the most first-try passes and the
shortest median (74 s a task, against 141 s for qwen3.8), but it has no vision and no thinking, and takes twice
qwen3.8's memory.

Qwen3-Coder never looked anything up, so its full 38 stands at 13/38 (5 on the first try); it often looped past 100
tool calls. Qwen3.8 solved hangman and simple-linked-list, which the other two missed, and came within 4 of 54 tests
on forth (qwen4 missed 23). No malformed tool calls from any model in these rounds.

## Memory eval results (Dec 5, 2026, qwen4:35b-a3b-64k, think high, 2 runs each)

| Version | Saves (asked, in passing, follow-ups) | No false saves | Update, forget, dedupe, use | Total |
|---|---|---|---|---|
| Rules in the system prompt only | 41/46 | 22/22 | 18/18 | 82/88 (before the 2 same-chat scenarios) |
| Rules plus the follow-up check after the reply | 45/46 | 22/22 | 24/24 | 91/92 |

The follow-up check is one short call (no thinking, memory tools only) after any reply where nothing was saved and
the user's message talks about themselves ("I", "my", "we"...), or the reply claims it noted something. It takes
0.3 to 1.4 s and caught 4 to 6 saves per round that the model skipped while answering; it added no false saves.

## Chat eval results (Dec 5, 2026, qwen4:35b-a3b-64k, think high, 3 runs, 120 turns each)

| Run | Without Python | With Python | Median reply (without / with) |
|---|---|---|---|
| Morning, before memory (`results.jsonl`) | 54/60 | 59/60 | 5.5 s / 6.0 s |
| Evening, memory on (`results-memory-on.jsonl`) | 53/60 | 60/60 | 4.1 s / 4.9 s |

Evening speed: first streamed token 0.4 s, first answer word 2.0 s (2.9 s with Python), about 115 tokens/s, every reply
ended on its own (no length cutoffs). The memory check ran on 24 of 120 turns (questions worded with "I" or "we"),
took 1.0 to 1.4 s after the reply, and saved nothing: no false saves from eval questions. The morning run was slower
across the board, even on items memory doesn't touch, so the speed difference is most likely other load on the PC
that morning, not code.

## Conversation eval results (Dec 5, 2026, qwen4:35b-a3b-64k, think high, 2 runs, 208 turns each)

| Version | Recall | Instructions | Social | Memory across chats | Total |
|---|---|---|---|---|---|
| Memory as deployed Dec 5 | 20/20 | 1/8 | 11/14 | 14/16 | 46/58 |
| With the fixes below (`conversation-results.jsonl`) | 20/20 | 3/8 | 13/14 | 14/16 | 50/58 |
| Dec 6: earlier standing instructions repeated in a note (see below) | 20/20 | 4/8 | 14/14 | 14/16 | 52/58 |

Fixes: the follow-up check after a reply that only said "I'll remember" made up a fact once ("The user's sister's
name is Sam"); it now gets the same quoted, careful question as the other check. Instructions meant for one chat
("for the rest of this chat, under 40 words") were saved for good; the rules now say to follow those without saving
them. The memory eval scored 92/92 with these rules.

Still missing: a nickname ("call me Captain") is used once and then dropped; a saved "short answers" preference cuts a
DNS explanation from about 280 words to about 190, not to a few sentences (a line telling the model that the user's
wishes beat the style defaults made no difference and was taken out); "from now on, reply only in Spanish" while
practicing is saved for good, which is arguable. The model keeps no hidden state between turns (its thinking isn't
sent back), so in a guessing game it improvises consistent hints and picks a number at the end; it usually admits
this when asked.

Dec 6: sentences from earlier in the chat that set a lasting instruction ("call me Captain", "from now on", "for the
rest of this chat", "always", "never", "stop", "don't ... again") are repeated in a short note on the latest message,
in the request only (agent.ts `standingInstructions`). The nickname held in 3 of 3 targeted runs (it was dropped after
one reply before) and in 1 of 2 eval runs; Spanish practice is still saved for good.

Speed in conversation: median reply 3.0 s, first token 0.34 s, first answer word 1.05 s, about 105 tokens/s. In the
13-turn chat the prompt grows from about 4,500 to 6,500 tokens and the first token still comes in 0.35 to 0.5 s
(Ollama reuses the cached prefix).

## Live voice eval results (Dec 6, 2026, qwen4:35b-a3b-64k, think off as Live sends it)

| Version | Clean chats | Median / longest reply | Notes |
|---|---|---|---|
| As deployed Dec 5 (`live-results-before.jsonl`, 1 run) | 4/16 | 122 / 1,037 words | Markdown lists, bold and headings; a phone's spec sheet as "Key specs: Processor: ..."; 1,037 words with headings for "explain in detail" |
| With the fixes below (`live-results.jsonl`, 4 runs) | 55/64 | 53 / 122 words | Misses: replies of 76 to 105 words, and code requests (3 of 4 still wrote a code block, which the voice replaces with "I've put the code in the chat") |

Fixes (src/server/agent.ts, voice.ts): in Live the system prompt says up front that the user is talking out loud,
leaves out the text voice's writing rules (the Formatting and Code sections, bullets, headings, bold, "a thorough
answer"), and puts the spoken rules last. A short note is added to the end of what the user said (in the request only,
never stored): two or three plain sentences, about 40 words, steps and lists said as a sentence, code offered for the
chat. Tool results get a one-line reminder too, because search results pulled replies back into lists. A reply past 150
words stops at the next sentence end.

Two things that looked fine and weren't: the same note as a message of its own was followed as well, but the model
then often wrote its planning as the reply ("The user wants a voice-friendly answer..."), which a voice reads out
(1 of 171 replies with the note attached to the user's words, 2 to 7 per run as its own message). And the memory
follow-up check, seeing the note, saved it as a preference ("Sam prefers short, plain spoken answers"), so the check
gets the user's words without it.

## Style eval results (Dec 6, 2026, qwen4:35b-a3b-64k, think high, 2 runs, 52 replies each)

| Version | Clean replies | Median words (explain / opinion / feeling) | Main problems |
|---|---|---|---|
| `config/voice.md` as deployed Dec 5 | 34/52 | 407 / 239 / 219 | too long 12, too much bold 11 |
| Draft 1: answers 100 to 300 words, bold once or twice at most, comfort as a short message | 38/52 | 286 / 217 / 197 | too long 9, bold 4 |
| Draft 2: also, a quick question gets well under 100 words | 42/52 | 255 / 186 / 168 | too long 6, mostly bullets 2 |

The drafts change only `config/voice.md`, which the live server reads from its checkout, so they wait in a pending
folder until a deploy. With draft 2 the chat eval still passed 20/20 (tools on, 1 run). Spoken (Live) replies leave
the new length line out, like the other writing rules.

## Words that slip into Chinese (Dec 6, 2026)

Qwen models sometimes write one word of an English reply in Chinese: "because it's搬运ing existing heat", "a
spoonful of希腊 yogurt". That happened in 7 of 1,318 eval replies, mostly long ones. In every case the Chinese is glued
to an English letter, which Chinese an English reply means to write ("in Mandarin, 谢谢 (xièxie)") never is.

`src/server/slips.ts` holds back the word being streamed (a slip can glue onto it) and, from a slip on, the rest of
the reply. When the model finishes, one short call (no thinking) asks it to write that sentence again in English; the
answer replaces the sentence only if it has no Chinese left and matches the original otherwise. The reply pauses at
the slip until then. Ollama runs one request at a time here (`-np 1`), so the mend can't run while the reply is still
being written. It is off when the user writes Chinese, Japanese or Korean.

The live model mended all 7 real slips ("搬运ing" became "moving", "希腊" "Greek"), each in 0.13 to 0.51 s. Five
ordinary turns through a test server (Mandarin phrases, code, a chat in Chinese, a long explanation, "hi") streamed
exactly what was saved, with no mend.

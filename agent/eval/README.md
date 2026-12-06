# Evals

| File | What it measures | How to run |
|---|---|---|
| `chat_eval.py` | Redstone chat's accuracy with and without `run_python`: 20 questions with answer keys checked by script (code tracing, arithmetic, probability, logic, honesty, a control), and the grader. | `python -X utf8 chat_eval.py selftest`, `... prompts`, `... grade results.jsonl` (`-X utf8` on Windows: the prompts contain `×`, `−`, `²`) |
| `chat_eval_run.py` | Sends `chat_eval.py`'s prompts through the real chat turn endpoint (`POST /api/conversations/<id>/turns`, a fresh conversation per turn), in two conditions (`baseline`: run_python off, `tools`: on), and writes `results.jsonl`. Also records speed per turn (first token, first answer word, tokens/s, the memory check's time) and any memory saves; `--memory on` (the default, as in the apps) clears memory before every turn. Resumes where it stopped. | See below. |
| `memory_eval.py` | Saved memory in chat: 46 scenarios, each from a known memory list, graded on the list afterwards. Does the model save facts asked for outright, mentioned in passing or shared in a follow-up; save nothing from trivia, one-off tasks, translations or secrets; update, forget and avoid duplicates; and use memories without dragging in unrelated ones. Also flags "noted" talk with no save, and saves that only the server's follow-up check caught. | Against a test server (below; it clears memory before every scenario): `python -X utf8 memory_eval.py run --base http://127.0.0.1:3105 --password-file pw.txt --runs 2 --out memory.jsonl`, then `... grade memory.jsonl` |
| `code_suite.py` | Redstone Code (the agent host): 22 tasks in fresh copies of `code_suite_templates/`, each checked by script (bug fixes, a server with tests, refactors, CAD, a PDF, refusing secrets, web search...). | Against a test agent host; see its docstring. Rounds go to `runs/`. |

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

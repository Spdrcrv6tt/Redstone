# Evals

| File | What it measures | How to run |
|---|---|---|
| `chat_eval.py` | Redstone chat's accuracy with and without `run_python`: 20 questions with answer keys checked by script (code tracing, arithmetic, probability, logic, honesty, a control), and the grader. | `python -X utf8 chat_eval.py selftest`, `... prompts`, `... grade results.jsonl` (`-X utf8` on Windows: the prompts contain `×`, `−`, `²`) |
| `chat_eval_run.py` | Sends `chat_eval.py`'s prompts through the real chat turn endpoint (`POST /api/conversations/<id>/turns`, a fresh conversation per turn), in two conditions (`baseline`: run_python off, `tools`: on), and writes `results.jsonl`. Resumes where it stopped. | See below. |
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

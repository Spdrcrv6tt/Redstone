---
name: coding
description: Fix bugs, add features, refactor or start a project in any language (Python, Node/TypeScript, C/C++, Swift, Rust, Go...): how to read the code, change it safely, test it and commit
---
# Coding

## Fixing a bug
1. Reproduce it first: run the failing test or command and read the whole error, bottom frame first.
2. Find the code: grep for the function or the error text; read the function and its callers.
3. Say the cause in one sentence before changing anything. If you can't, add a print or a tiny script that shows
   the bad value, and run it.
4. Make the smallest change that fixes the cause (not the symptom). Edit with the edit tool.
5. Run the failing test, then the whole suite. If something else broke, fix it or explain it.

## Adding a feature
1. Read how similar features are done in this codebase and copy that pattern (naming, error handling, tests).
2. Write it in small steps; run it after each one.
3. Add tests next to the existing ones, in the same framework; run them all.
4. Update the README or docs when behaviour or usage changed.

## New project
- Python: `uv init <name>` or a plain folder; deps with `uv venv && uv pip install ...` inside the project (the
  toolbox is for one-off scripts). Tests: `python -m unittest` or pytest if it's there.
- Node: `npm init -y`; ESM (`"type": "module"`); tests with `node --test`. TypeScript: check with `npx tsc --noEmit`.
- Keep a README with how to run and test it.

## Running things
- A server or watcher: `nohup cmd > server.log 2>&1 &`, then `sleep 2; tail server.log` and hit it with curl.
  Stop it by its PID (find it with `netstat -ano | grep :PORT` in bash, or Get-NetTCPConnection in PowerShell).
- Long builds: give the command a timeout_seconds up to 600; for longer, run in the background with a log.
- Heavy jobs (over 4 GB RAM, any GPU): through the hub (see PC.md).

## Git
- Look first: `git status`, `git diff`, `git log --oneline -5`. Commit only what you changed, by path
  (`git add path/a path/b`), with a message that says what and why. Never `git add -A` in ~/Projects/truelocal.
- Push only if John asked or the project's notes say to. Never force-push or rewrite pushed history without asking.

## When stuck
After three honest attempts at the same error, stop and change approach: read the library's docs or source
(`web_search`, `web_fetch`, or grep in node_modules / site-packages), write a 10-line reproduction, or ask John
one specific question.

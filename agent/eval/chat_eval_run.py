#!/usr/bin/env python3
"""Sends chat_eval.py's prompts through Redstone chat's real turn endpoint and writes results.jsonl for its grader.

Every turn is a fresh conversation: POST /api/conversations/<new id>/turns, the request the web and iPhone apps
send, read to the end of its NDJSON stream. Two conditions: baseline (run_python off) and tools (on). Everything
else is the same in both, including the think level, which every row records.

  python -X utf8 chat_eval_run.py --base http://127.0.0.1:3105 --user eval --password-file pw.txt \
      --think high --runs 3 --out results.jsonl

It resumes: turns already in --out are skipped. Then: python -X utf8 chat_eval.py grade results.jsonl
"""
import argparse
import json
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

HERE = Path(__file__).parent
MODEL = "qwen4:35b-a3b-64k"


def request(method, url, body=None, headers=None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})})
    return urllib.request.urlopen(req, timeout=timeout)


def login(base, user, password):
    # The iPhone app's login: the signed session token comes back in the body, then goes in Authorization.
    with request("POST", f"{base}/api/auth/login", {"username": user, "password": password}, {"X-Redstone-Client": "ios"}) as r:
        return json.load(r)["token"]


def run_turn(base, token, prompt, settings, timeout):
    conversation = str(uuid.uuid4())
    body = {"action": "send", "content": prompt, "settings": settings}
    started = time.time()
    tools, reply, errors, memory = [], None, [], []
    first_token = first_answer = None
    thinking_chars = 0
    stats, steps = {}, []
    with request("POST", f"{base}/api/conversations/{conversation}/turns", body, {"Authorization": f"Bearer {token}"}, timeout=timeout) as r:
        for raw in r:
            line = raw.decode("utf-8").strip()
            if not line:
                continue
            ev = json.loads(line)
            t = ev.get("t")
            if t in ("thinking", "content") and first_token is None:
                first_token = time.time() - started
            if t == "thinking":
                thinking_chars += len(ev.get("d") or "")
            elif t == "content" and first_answer is None:
                first_answer = time.time() - started
            elif t == "tool_start":
                tools.append(ev.get("name"))
            elif t == "tool_end" and ev.get("memory"):
                memory.append(ev["memory"])
            elif t == "done":
                stats = ev.get("stats") or {}
            elif t == "debug":
                steps = (ev.get("data") or {}).get("steps") or []
            elif t == "error":
                errors.append(ev.get("message"))
            elif t == "turn_end":
                # The saved message: its content is the answer text only (thinking is a separate field).
                reply = (ev.get("message") or {}).get("content") or ""
                break
    row = {"conversation": conversation, "reply": reply or "", "tool_calls": tools, "seconds": round(time.time() - started, 1)}
    # Speed, as the apps see it: first streamed token (thinking or answer), first answer token, and Ollama's own
    # counts for the reply. The memory check after the reply (debug step -1) is timed on its own.
    row["timing"] = {
        "first_token_s": round(first_token, 2) if first_token is not None else None,
        "first_answer_s": round(first_answer, 2) if first_answer is not None else None,
        "thinking_chars": thinking_chars,
        "memory_check_ms": next((s.get("ms") for s in steps if s.get("step") == -1), None),
        **{k: stats.get(k) for k in ("promptTokens", "outputTokens", "tokensPerSecond", "firstTokenMs", "totalMs", "doneReason")},
    }
    if memory:
        row["memory"] = memory
    if errors:
        row["error"] = "; ".join(e for e in errors if e)
    return row


def clear_memory(base, token):
    with request("DELETE", f"{base}/api/memory", None, {"Authorization": f"Bearer {token}"}) as r:
        r.read()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:3105")
    ap.add_argument("--user", default="eval")
    ap.add_argument("--password-file", required=True)
    ap.add_argument("--think", default="high", help="the same level for both conditions")
    ap.add_argument("--model", default=MODEL, help="e.g. glm-5.4:bedrock for the online GLM")
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--conditions", default="baseline,tools")
    ap.add_argument("--only", default="", help="comma-separated item ids")
    ap.add_argument("--out", default=str(HERE / "results.jsonl"))
    ap.add_argument("--timeout", type=int, default=1800)
    ap.add_argument("--memory", choices=["on", "off"], default="on",
                    help="saved memory, on by default as in the apps; cleared before every turn so no question sees another's saves")
    args = ap.parse_args()

    prompts = [json.loads(l) for l in subprocess.run([sys.executable, "-X", "utf8", str(HERE / "chat_eval.py"), "prompts"],
                                                     capture_output=True, text=True, encoding="utf-8", check=True).stdout.splitlines() if l.strip()]
    if args.only:
        keep = set(args.only.split(","))
        prompts = [p for p in prompts if p["id"] in keep]
    conditions = args.conditions.split(",")
    think = {"false": False, "true": True}.get(args.think, args.think)

    out = Path(args.out)
    done = set()
    if out.exists():
        for line in out.read_text(encoding="utf-8").splitlines():
            if line.strip():
                r = json.loads(line)
                done.add((r["id"], r["condition"], r["run"]))

    password = Path(args.password_file).read_text(encoding="utf-8").strip()
    token = login(args.base, args.user, password)
    total = len(prompts) * len(conditions) * args.runs
    n = len(done)
    t0 = time.time()
    # Run by run, item by item, both conditions back to back, so neither condition gets a quieter hour.
    for run in range(1, args.runs + 1):
        for p in prompts:
            for cond in conditions:
                if (p["id"], cond, run) in done:
                    continue
                settings = {
                    "model": args.model,
                    "think": think,
                    "searchMode": "auto",
                    # Off in both: an image job would unload the chat model in the middle of the eval.
                    "imageTool": False,
                    "pythonTool": cond == "tools",
                    "memory": args.memory == "on",
                    # Adds the step timings (and the memory check's) to the stream; changes nothing else.
                    "debug": True,
                }
                try:
                    if args.memory == "on":
                        clear_memory(args.base, token)
                    row = run_turn(args.base, token, p["prompt"], settings, args.timeout)
                except urllib.error.HTTPError as e:
                    if e.code == 401:
                        token = login(args.base, args.user, password)
                        if args.memory == "on":
                            clear_memory(args.base, token)
                        row = run_turn(args.base, token, p["prompt"], settings, args.timeout)
                    else:
                        row = {"conversation": None, "reply": "", "tool_calls": [], "seconds": 0, "error": f"HTTP {e.code}"}
                except Exception as e:  # keep going; the row records what happened
                    row = {"conversation": None, "reply": "", "tool_calls": [], "seconds": 0, "error": str(e)}
                record = {"id": p["id"], "condition": cond, "run": run, "think": args.think, "memory_setting": args.memory, **row}
                with out.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(record, ensure_ascii=False) + "\n")
                n += 1
                answer = record["reply"].strip().splitlines()[-1][:70] if record["reply"].strip() else f"(no reply{': ' + record.get('error', '') if record.get('error') else ''})"
                elapsed = (time.time() - t0) / 60
                print(f"[{n}/{total} {elapsed:5.1f} min] {p['id']:24} {cond:8} run {run}  {record['seconds']:6.1f}s  tools={record['tool_calls']}  {answer}", flush=True)


if __name__ == "__main__":
    main()

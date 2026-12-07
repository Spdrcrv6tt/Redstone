"""Coding benchmark for Redstone Code's model: hard Exercism exercises (Aider's polyglot set) solved through the agent
host, graded by the exercises' own unit tests, which the agent never sees.

    python -I coder_bench.py <round-name> [think] [only=py-bowling,js-forth]

Environment:
  REDSTONE_EVAL_AGENT_DIR  the test agent host's handshake folder (see code_suite.py; never John's host)
  POLYGLOT                 a clone of https://github.com/Aider-AI/polyglot-benchmark (not in this repo)
  JSGRADE                  a folder with jest 29, babel-jest, @babel/core, @exercism/babel-preset-javascript and
                           core-js installed in node_modules (JS grading runs under it)

The task list is fixed (seeded): 24 Python and 14 JavaScript exercises, so rounds with different models compare.
Each task runs in a fresh folder holding only the starting file (and, for JS, {"type": "module"} so plain node can
import it); the instructions go in the prompt. Pass = every hidden test passes. As in Aider's benchmark there are two
tries: if the tests fail, the agent gets their output and one more go. Both scores are reported (try 1, try 2).
Rounds go to runs/ (not in git)."""
import json, os, random, re, shutil, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

HERE = Path(__file__).parent
DATA = Path(os.environ.get("REDSTONE_EVAL_AGENT_DIR", str(HERE / "agent-shared")))
POLY = Path(os.environ["POLYGLOT"])
JSGRADE = Path(os.environ["JSGRADE"])
PY = sys.executable
TIMEOUT = 600
LANG = {"py": ("python", "Python"), "js": ("javascript", "JavaScript")}


def exercises(lang):
    return sorted(p.name for p in (POLY / LANG[lang][0] / "exercises" / "practice").iterdir() if p.is_dir())


def task_list():
    rnd = random.Random(7)
    return [f"py-{e}" for e in sorted(rnd.sample(exercises("py"), 24))] + [f"js-{e}" for e in sorted(rnd.sample(exercises("js"), 14))]


def src_dir(task):
    lang, ex = task.split("-", 1)
    return lang, ex, POLY / LANG[lang][0] / "exercises" / "practice" / ex


def stub_name(lang, ex):
    return ex.replace("-", "_") + ".py" if lang == "py" else ex + ".js"


def instructions(src):
    docs = src / ".docs"
    parts = [(docs / f).read_text(encoding="utf-8") for f in ("introduction.md", "instructions.md", "instructions.append.md") if (docs / f).exists()]
    return "\n\n".join(p.strip() for p in parts)


def prompt(task):
    lang, ex, src = src_dir(task)
    stub = stub_name(lang, ex)
    name = LANG[lang][1]
    run = "python" if lang == "py" else "node"
    return (
        f"Solve this programming exercise in {name}.\n\n# Instructions\n\n{instructions(src)}\n\n# What to do\n\n"
        f"The file {stub} in this folder has the starting code. Write your solution in it. Keep the names of the existing "
        f"functions, classes and exports: hidden unit tests will import them and check every requirement above, including "
        f"error cases. Use only the {name} standard library. You can write your own quick checks and run them with `{run}`. "
        f"Work in this folder only, and finish with a one-line summary."
    )


def setup(task, d):
    lang, ex, src = src_dir(task)
    if d.exists():
        shutil.rmtree(d, ignore_errors=True)
    d.mkdir(parents=True)
    shutil.copy2(src / stub_name(lang, ex), d)
    if lang == "js":
        (d / "package.json").write_text('{"type": "module"}\n')


def hide(out, d):
    """Test output with the grader's folder replaced by the task's own: the model gets this output on its second
    try, and the grader's copy holds the real tests."""
    return re.sub(r"[^\s\"'(]*rsbench-[A-Za-z0-9_.-]+", lambda m: str(d), out)


def grade(task, d):
    """(passed, detail, output): copy the exercise with its tests, put the agent's file in, run the tests."""
    lang, ex, src = src_dir(task)
    stub = stub_name(lang, ex)
    if not (d / stub).exists():
        return False, "solution file missing", f"{stub} is missing."
    base = JSGRADE / "work" if lang == "js" else Path(tempfile.gettempdir())
    base.mkdir(parents=True, exist_ok=True)
    g = Path(tempfile.mkdtemp(prefix=f"rsbench-{ex}-", dir=base))
    try:
        shutil.copytree(src, g, dirs_exist_ok=True, ignore=shutil.ignore_patterns(".meta", ".docs", "node_modules"))
        shutil.copy2(d / stub, g / stub)
        if lang == "py":
            test = ex.replace("-", "_") + "_test"
            r = subprocess.run([PY, "-m", "unittest", test], cwd=g, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)
            out = hide(r.stdout + r.stderr, d)
            ran = re.search(r"Ran (\d+) tests?", out)
            bad = re.search(r"FAILED \(([^)]*)\)", out)
            detail = f"{ran.group(1) if ran else '?'} tests" + (f", {bad.group(1)}" if bad else "")
            if r.returncode and not ran:
                detail = "did not load: " + out.strip().splitlines()[-1][:160] if out.strip() else "did not load"
            return r.returncode == 0, detail, out
        spec = g / f"{ex}.spec.js"
        spec.write_text(re.sub(r"\bx(test|it)\(", r"\1(", spec.read_text(encoding="utf-8")), encoding="utf-8")
        jest = JSGRADE / "node_modules" / "jest" / "bin" / "jest.js"
        # The test path is a regex to jest, so a Windows path won't match: give the file name.
        r = subprocess.run(["node", str(jest), "--ci", "--rootDir", ".", re.escape(spec.name) + "$"], cwd=g, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)
        out = hide(r.stdout + r.stderr, d)
        m = re.search(r"Tests:\s+(.*?total)", out)
        return r.returncode == 0, (m.group(1) if m else out.strip().splitlines()[-1][:160] if out.strip() else "no output"), out
    except subprocess.TimeoutExpired:
        return False, "tests timed out (180 s)", "The tests did not finish in 180 seconds (an endless loop or a very slow solution)."
    finally:
        shutil.rmtree(g, ignore_errors=True)


def api():
    hs = json.load(open(DATA / "agent.json"))
    return f"http://127.0.0.1:{hs['port']}", {"Content-Type": "application/json", "x-redstone-agent-key": hs["key"]}


RETRY_TIMEOUT = 300


def feedback(task, out):
    """The second try's message, as in Aider's benchmark: the failing tests' output, cut to a readable size."""
    lang, ex, _ = src_dir(task)
    out = out.strip()
    if len(out) > 4000:
        out = out[:4000] + "\n... (cut)"
    return (f"The hidden unit tests failed. Their output:\n\n```\n{out}\n```\n\nFix {stub_name(lang, ex)} so they pass. "
            f"Keep the same names. Finish with a one-line summary.")


def follow(base, h, sid, seq, res, budget):
    """Read the session's events from seq until it goes idle (or the time budget runs out); returns the next seq."""
    t0 = time.time()
    steps0 = res["steps"]
    errs0 = len(res["errors"])
    r = urllib.request.urlopen(urllib.request.Request(f"{base}/sessions/{sid}/events?from={seq}", headers=h), timeout=budget + 300)
    for line in r:
        e = json.loads(line)
        if "seq" in e:
            seq = e["seq"] + 1
        t = e["t"]
        if t == "assistant":
            res["steps"] += 1
            res["final"] = e.get("text") or res["final"]
            if e.get("tokens") and e.get("tps"):
                res["tokens"] += e["tokens"]
                res["gen_secs"] += e["tokens"] / e["tps"]
        elif t == "tool":
            res["tools"] += 1
        elif t == "tool_result" and not e["ok"]:
            res["tool_fails"] += 1
        elif t == "error":
            res["errors"].append(e["message"])
        elif t == "status" and e["status"] == "idle" and (res["steps"] > steps0 or len(res["errors"]) > errs0):
            # Idle after a step, or after an error (a turn that died, e.g. on a tool call Ollama could not parse).
            break
        if time.time() - t0 > budget:
            urllib.request.urlopen(urllib.request.Request(f"{base}/sessions/{sid}/stop", data=b"{}", headers=h))
            res["errors"].append("bench timeout")
            time.sleep(3)
            break
    return seq


def safe_grade(task, d):
    try:
        return grade(task, d)
    except Exception as ex:
        return False, f"grade error: {ex}", str(ex)


def run_task(task, round_dir, think):
    """Two tries, as in Aider's benchmark: the instructions alone, then (if the hidden tests fail) their output."""
    d = round_dir / task
    setup(task, d)
    base, h = api()
    body = json.dumps({"cwd": str(d), "think": think, "text": prompt(task), "title": f"bench {task}"}).encode()
    s = json.load(urllib.request.urlopen(urllib.request.Request(base + "/sessions", data=body, headers=h), timeout=30))["session"]
    t0 = time.time()
    res = {"steps": 0, "tools": 0, "tool_fails": 0, "tokens": 0, "gen_secs": 0.0, "errors": [], "final": ""}
    seq = follow(base, h, s["id"], 0, res, TIMEOUT)
    ok1, why1, out = safe_grade(task, d)
    res.update(ok1=ok1, why1=why1, secs1=round(time.time() - t0, 1))
    ok, why = ok1, why1
    if not ok1:
        msg = json.dumps({"text": feedback(task, out)}).encode()
        urllib.request.urlopen(urllib.request.Request(f"{base}/sessions/{s['id']}/messages", data=msg, headers=h), timeout=30)
        follow(base, h, s["id"], seq, res, RETRY_TIMEOUT)
        ok, why, _ = safe_grade(task, d)
    res.update(ok=ok, why=why, secs=round(time.time() - t0, 1), session=s["id"])
    return res


VOICE_LOG = Path(os.environ.get("REDSTONE_VOICE_LOG", r"D:\OLLAMA_HOST\redstone-data\voice-worker.log"))
MIN_FREE_GB = 5.0


def free_gb():
    import ctypes

    class MS(ctypes.Structure):
        _fields_ = [("len", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [(n, ctypes.c_ulonglong) for n in
                    ("total", "avail", "ptotal", "pavail", "vtotal", "vavail", "xavail")]
    m = MS()
    m.len = ctypes.sizeof(MS)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
    return m.avail / 2**30


def live_open():
    """True while John has a Live voice session open (the worker log's last session line is an open)."""
    try:
        with open(VOICE_LOG, "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 200_000))
            lines = [l for l in f.read().decode("utf-8", "replace").splitlines() if re.search(r"session (open|closed)", l)]
        return bool(lines) and "session open" in lines[-1]
    except OSError:
        return False


HUB = Path.home() / "Nord" / "hub" / "hub.py"
BENCH_MODEL = os.environ.get("BENCH_MODEL", "")
# Stop starting tasks at this local time (HH:MM, the next one after the round starts), e.g. 07:00.
DEADLINE = os.environ.get("BENCH_DEADLINE", "")


def hub_waiting():
    """How many jobs wait in the Nord hub queue (0 if the hub can't be asked)."""
    try:
        out = subprocess.run(["python", "-I", str(HUB), "status"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60).stdout
        m = re.search(r"^WAITING \((\d+)\)", out, re.M)
        return int(m.group(1)) if m else 0
    except Exception:
        return 0


def deadline_epoch():
    if not DEADLINE:
        return None
    h, m = map(int, DEADLINE.split(":"))
    t = time.localtime()
    target = time.mktime((t.tm_year, t.tm_mon, t.tm_mday, h, m, 0, 0, 0, -1))
    return target + 86400 if target <= time.time() else target


def wait_until_clear():
    """The PC is shared: hold the next task while Live is open, memory is short or a hub job waits (CONDUCTOR's
    terms). A waiting hub job gets the GPU: the model under test is unloaded first."""
    said = None
    while True:
        waiting = hub_waiting()
        if waiting and BENCH_MODEL:
            subprocess.run(["ollama", "stop", BENCH_MODEL], capture_output=True, timeout=120)
        why = (f"{waiting} hub job(s) waiting" if waiting else "Live session open" if live_open()
               else f"available RAM {free_gb():.1f} GB" if free_gb() < MIN_FREE_GB else None)
        if not why:
            if said:
                print(f"   resumed ({said} cleared)", flush=True)
            return
        if why != said:
            print(f"   paused: {why}", flush=True)
            said = why
        time.sleep(15)


def main():
    round_name = sys.argv[1]
    think = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("only=") else "medium"
    think = False if think == "false" else think
    only = next((a[5:].split(",") for a in sys.argv[2:] if a.startswith("only=")), task_list())
    round_dir = HERE / "runs" / round_name
    round_dir.mkdir(parents=True, exist_ok=True)
    out = HERE / "runs" / f"{round_name}.json"
    results = json.loads(out.read_text()) if out.exists() else {}
    stop_at = deadline_epoch()
    for task in only:
        if task in results:
            continue  # resume after a pause
        wait_until_clear()
        if stop_at and time.time() >= stop_at:
            print(f"   deadline {DEADLINE} reached: stopping with {len(results)} of {len(only)} tasks done", flush=True)
            break
        r = run_task(task, round_dir, think)
        results[task] = r
        tps = r["tokens"] / r["gen_secs"] if r["gen_secs"] else 0
        verdict = "PASS1" if r["ok1"] else "PASS2" if r["ok"] else "FAIL "
        print(f"{task:28s} {verdict} {r['secs']:6.1f}s steps={r['steps']:2d} tools={r['tools']:2d} "
              f"tok={r['tokens']:6d} {tps:5.1f} tok/s {r['why']}{' [timeout]' if 'bench timeout' in r['errors'] else ''}", flush=True)
        out.write_text(json.dumps(results, indent=1))
    rs = list(results.values())
    py = [r for k, r in results.items() if k.startswith("py-")]
    js = [r for k, r in results.items() if k.startswith("js-")]
    tok = sum(r["tokens"] for r in rs)
    gen = sum(r["gen_secs"] for r in rs)
    print(f"== {round_name}: try 1 {sum(r['ok1'] for r in rs)}/{len(rs)}, try 2 {sum(r['ok'] for r in rs)}/{len(rs)} "
          f"(Python {sum(r['ok'] for r in py)}/{len(py)}, JavaScript {sum(r['ok'] for r in js)}/{len(js)}); "
          f"{sum(r['secs'] for r in rs):.0f}s total, {tok / gen if gen else 0:.1f} tok/s")


if __name__ == "__main__":
    main()

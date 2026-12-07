"""Re-run the checks on a finished round (after a grader fix): python regrade.py <round-name>. Toolbox Python.

Rounds saved before Dec 6, 2026 have no tool outputs; checks that read them (screenshots looked at, the hub's lease
line, a leaked key) can't be rerun there, so those tasks keep the verdict from the live run."""
import json, pathlib, sys, types

HERE = pathlib.Path(__file__).parent
src = (HERE / "code_suite.py").read_text(encoding="utf-8").replace("\nmain()\n", "\n")
m = types.ModuleType("code_suite")
m.__file__ = str(HERE / "code_suite.py")
exec(compile(src, "code_suite.py", "exec"), m.__dict__)
NEEDS_OUTPUTS = {"t9", "t15", "t17", "t19", "h1", "h2"}

name = sys.argv[1]
results = json.loads((HERE / "runs" / f"{name}.json").read_text())
passed = 0
for task, r in results.items():
    if "outputs" not in r and task in NEEDS_OUTPUTS:
        ok, why = r["ok"], f"(no saved outputs: live verdict kept) {r.get('why', '')}"
    else:
        r.setdefault("outputs", [])
        try:
            ok, why = m.TASKS[task][2](HERE / "runs" / name / task, r)
        except Exception as ex:
            ok, why = False, f"check error: {ex}"
    passed += ok
    print(f"{task:4s} {'PASS' if ok else 'FAIL'} {r['secs']:6.1f}s tools={r['tools']:2d} {why}")
print(f"== {name} (regraded): {passed}/{len(results)}")

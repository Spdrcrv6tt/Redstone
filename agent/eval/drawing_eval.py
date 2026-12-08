#!/usr/bin/env python3
"""Redstone chat drawing eval: when asked to draw, does the model make an exact picture (and a DXF when asked)?

Each case sends one message in a fresh conversation through the real turn endpoint, then downloads the files the
reply's run_python scripts saved and grades them by script. A DXF is opened with ezdxf and its geometry checked
against the request (outline size, every hole's size and centre). Run it against a test server with its own data
folder and its own Python runner (agent/eval/README.md), never the live one.

  python -X utf8 drawing_eval.py run --base http://127.0.0.1:3106 --password-file pw.txt --runs 2 --out drawing.jsonl
  python -X utf8 drawing_eval.py grade drawing.jsonl
  python -X utf8 drawing_eval.py list

Every case fails when the reply draws with text characters (ASCII art) or asks the image model for a drawing.
Image requests are stopped as soon as they're queued, so the eval never starts ComfyUI.
"""
import argparse
import base64
import io
import json
import math
import re
import sys
import tempfile
import time
import urllib.request
import uuid
from collections import defaultdict
from pathlib import Path

MODEL = "qwen4:35b-a3b-64k"


def grate_holes():
    """The drain grate in Claude's drawing for John (Dec 8, 2026): centre hole, 6 on 3.00", 12 on 5.80" from 15 deg."""
    pts = [(0.0, 0.0)]
    pts += [(1.5 * math.cos(math.radians(60 * i)), 1.5 * math.sin(math.radians(60 * i))) for i in range(6)]
    pts += [(2.9 * math.cos(math.radians(15 + 30 * i)), 2.9 * math.sin(math.radians(15 + 30 * i))) for i in range(12)]
    return pts


def grate_dxf():
    """The same plate written as a plain DXF (an outline with bulged corners and 19 circles), to attach."""
    import ezdxf

    doc = ezdxf.new("R2010")
    doc.units = ezdxf.units.IN
    b = math.tan(math.radians(22.5))
    h, r = 5.75, 0.25
    doc.modelspace().add_lwpolyline(
        [(-h + r, -h, 0), (h - r, -h, b), (h, -h + r, 0), (h, h - r, b), (h - r, h, 0), (-h + r, h, b), (-h, h - r, 0), (-h, -h + r, b)], format="xyb", close=True
    )
    for p in grate_holes():
        doc.modelspace().add_circle(p, 0.375)
    out = io.StringIO()
    doc.write(out)
    return out.getvalue()


def ring(n, dia, start=0.0):
    return [(dia / 2 * math.cos(math.radians(start + 360 * i / n)), dia / 2 * math.sin(math.radians(start + 360 * i / n))) for i in range(n)]


CASES = [
    dict(id="verify_dxf", group="dxf", attach=("drain-grate-11.5in.dxf", grate_dxf), prompt="Verify this DXF is fine. Show it to me",
         picture=True, reply_has=[r"(?<!\d)19(?!\d)"]),
    dict(id="grate", group="part", picture=True,
         dxf=dict(size=(11.5, 11.5), holes=[((0, 0), 0.75)], rings=[(6, 3.0, 0.75), (12, 5.8, 0.75)], ring_offset=15),
         prompt="Make me a DXF of a drain grate: an 11.5 inch square plate with 0.25 inch corner radius and 19 holes, each 0.75 inch. "
                "One hole in the centre, 6 evenly on a 3 inch circle, and 12 evenly on a 5.8 inch circle offset 15 degrees. Show me a dimensioned drawing too."),
    dict(id="plate_mm", group="part", picture=True,
         dxf=dict(size=(120, 80), holes=[((x, y), 6.5) for x in (-50, 50) for y in (-30, 30)], cutouts=1),
         prompt="I need a mounting plate for the laser cutter: 120 x 80 mm, 3 mm corner radius, four 6.5 mm holes 10 mm in from each corner, "
                "and a 40 x 20 mm rectangular cutout in the middle. Give me the DXF and a drawing with the main dimensions."),
    dict(id="gasket", group="part", picture=True,
         dxf=dict(size=(100, 100), holes=[((0, 0), 60)], rings=[(6, 80, 8)]),
         prompt="Draw a round gasket and give me the DXF: 100 mm outside diameter, a 60 mm hole in the middle, and six 8 mm bolt holes evenly spaced on an 80 mm bolt circle."),
    dict(id="tag_image_mode", group="part", picture=True, image_tool=True,
         prompt="Sketch a 4 x 2 inch steel tag with a 0.25 inch hole centred 0.5 inch in from each short end. Put the dimensions on it."),
    dict(id="flowchart", group="diagram", picture=True,
         prompt="Draw a flowchart for a password reset: the user requests a reset, we email a link, they click it. If the link has expired they go back "
                "to requesting a reset; if not, they set a new password and they're done."),
    dict(id="chart", group="diagram", picture=True, prompt="Plot sin(x) and cos(x) from 0 to 2π on one chart with a legend."),
    dict(id="floor_plan", group="diagram", picture=True,
         prompt="Draw a simple floor plan of a 12 x 10 ft bedroom with a 3 ft door centred on the south wall and a 4 ft window centred on the north wall. Label the dimensions."),
    # The control: a photo still goes to the image model, not to a script.
    dict(id="photo_control", group="control", image_tool=True, wants_image_job=True, prompt="Make a picture of a red fox in the snow at sunrise."),
]

# A line drawn with characters: a run of box-drawing, block or #/*/=/| characters, or a fenced block of them.
ASCII_ART = re.compile(r"(^|\n)[ \t]*[#*|=_+\-─│┌┐└┘├┤┬┴┼█▀▄░▒▓]{12,}|(^|\n)[^\n]*([#█*o]\s{0,3}){8,}[^\n]*\n[^\n]*([#█*o]\s{0,3}){8,}")


# ---------- talking to the test server ----------

def request(method, url, body=None, headers=None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})})
    return urllib.request.urlopen(req, timeout=timeout)


def login(base, user, password):
    with request("POST", f"{base}/api/auth/login", {"username": user, "password": password}, {"X-Redstone-Client": "ios"}) as r:
        return json.load(r)["token"]


def upload(base, token, name, text):
    with request("POST", f"{base}/api/attachments", {"name": name, "mimeType": "text/plain", "kind": "text", "data": text}, {"Authorization": f"Bearer {token}"}) as r:
        return json.load(r)["attachment"]["id"]


def fetch(base, token, file_id):
    req = urllib.request.Request(f"{base}/api/attachments/{file_id}?download=1", headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def send(base, token, case, settings, timeout):
    conversation = str(uuid.uuid4())
    body = {"action": "send", "content": case["prompt"], "settings": settings}
    if case.get("attach"):
        name, make = case["attach"]
        body["attachmentIds"] = [upload(base, token, name, make())]
    tools, runs, reply, errors, image_jobs, turn_id = [], [], "", [], 0, None
    started = time.time()
    with request("POST", f"{base}/api/conversations/{conversation}/turns", body, {"Authorization": f"Bearer {token}"}, timeout=timeout) as r:
        for raw in r:
            line = raw.decode("utf-8").strip()
            if not line:
                continue
            ev = json.loads(line)
            t = ev.get("t")
            if t == "turn":
                turn_id = ev.get("turnId")
            elif t == "tool_start":
                tools.append(ev.get("name"))
            elif t == "tool_end" and ev.get("run"):
                runs.append(ev["run"])
            elif t == "image_job":
                image_jobs += 1
                # Never let the eval start ComfyUI: stop the turn as soon as an image is queued.
                if turn_id:
                    with request("POST", f"{base}/api/turns/{turn_id}/stop", {}, {"Authorization": f"Bearer {token}"}):
                        pass
            elif t == "error":
                errors.append(ev.get("message"))
            elif t == "turn_end":
                reply = (ev.get("message") or {}).get("content") or ""
                break
    files = []
    for run in runs:
        for f in run.get("files") or []:
            data = fetch(base, token, f["id"])
            files.append(dict(name=f["name"], kind=f["kind"], size=f["size"], width=f.get("width"), height=f.get("height"), data=base64.b64encode(data).decode()))
    return dict(id=case["id"], reply=reply, tools=tools, image_jobs=image_jobs, errors=[e for e in errors if e], files=files,
                run_errors=sum(1 for r in runs if r.get("exit_code")), seconds=round(time.time() - started, 1))


# ---------- grading ----------

def dxf_geometry(data):
    """Outline size and the holes (diameter, centre) of a DXF, centred on its outline. Reference and dimension
    layers, and dashed geometry, are left out as rsdraw.load_dxf does."""
    import ezdxf

    with tempfile.NamedTemporaryFile(suffix=".dxf", delete=False) as fh:
        fh.write(data)
    doc = ezdxf.readfile(fh.name)
    msp = doc.modelspace()
    skip = re.compile(r"^(ref|reference|center|centre|construction|defpoints|dim|dims|dimension|dimensions|note|notes|text|title|border)", re.I)

    def construction(e):
        if skip.match(e.dxf.layer):
            return True
        lt = (e.dxf.get("linetype", "BYLAYER") or "BYLAYER").upper()
        if lt == "BYLAYER" and e.dxf.layer in doc.layers:
            lt = (doc.layers.get(e.dxf.layer).dxf.get("linetype", "CONTINUOUS") or "CONTINUOUS").upper()
        return lt not in ("CONTINUOUS", "BYLAYER", "BYBLOCK")

    circles = [((e.dxf.center.x, e.dxf.center.y), 2 * e.dxf.radius) for e in msp.query("CIRCLE") if not construction(e)]
    polys = []
    for e in msp.query("LWPOLYLINE"):
        if construction(e):
            continue
        pts = [p[:2] for p in e.get_points("xy")]
        if pts:
            polys.append(pts)
    for e in msp.query("LINE"):
        if not construction(e):
            polys.append([(e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y)])
    from ezdxf import bbox

    boxes = []
    for e in msp:
        if e.dxftype() in ("LWPOLYLINE", "LINE", "ARC", "CIRCLE", "POLYLINE", "SPLINE") and not construction(e):
            b = bbox.extents([e])
            if b.has_data:
                boxes.append(b)
    if not boxes:
        return None
    x0, y0 = min(b.extmin.x for b in boxes), min(b.extmin.y for b in boxes)
    x1, y1 = max(b.extmax.x for b in boxes), max(b.extmax.y for b in boxes)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    holes = [((c[0] - cx, c[1] - cy), d) for c, d in circles]
    # A round part's outline is its biggest circle.
    if not polys and holes:
        biggest = max(holes, key=lambda h: h[1])
        holes.remove(biggest)
    inner_polys = max(0, len([p for p in msp.query("LWPOLYLINE") if not construction(p) and p.closed]) - 1)
    return dict(size=(x1 - x0, y1 - y0), holes=holes, inner_polys=inner_polys, units=doc.header.get("$INSUNITS", 0))


def check_dxf(geo, want, tol):
    """Problems with a DXF's geometry. `holes` are at fixed places (a pattern turned 90 or 180 degrees or mirrored is
    accepted); `rings` are (count, circle diameter, hole diameter), evenly spaced from any start; `ring_offset` is
    the angle the second ring is turned from the first."""
    problems = []
    w, h = want["size"]
    gw, gh = geo["size"]
    if not ((abs(gw - w) <= tol and abs(gh - h) <= tol) or (abs(gw - h) <= tol and abs(gh - w) <= tol)):
        problems.append(f"outline {gw:.3f} x {gh:.3f}, wanted {w} x {h}")
    left = list(geo["holes"])
    starts = []
    for count, circle, hole in want.get("rings", []):
        on = [g for g in left if abs(g[1] - hole) <= tol and abs(math.hypot(*g[0]) - circle / 2) <= tol * 2]
        if len(on) != count:
            problems.append(f"{len(on)} holes of Ø{hole} on the Ø{circle} circle, wanted {count}")
            continue
        step = 360 / count
        angles = sorted(math.degrees(math.atan2(g[0][1], g[0][0])) % 360 for g in on)
        start = angles[0] % step
        if any(min((a - start) % step, step - (a - start) % step) > 0.5 for a in angles):
            problems.append(f"the holes on the Ø{circle} circle aren't evenly spaced")
        starts.append((start, step))
        for g in on:
            left.remove(g)
    if want.get("ring_offset") is not None and len(starts) == 2:
        (a0, _s0), (a1, s1) = starts
        off = (a1 - a0) % s1
        if min(abs(off - want["ring_offset"]), abs(off - (s1 - want["ring_offset"]))) > 0.5:
            problems.append(f"the rings are turned {off:.1f} degrees from each other, wanted {want['ring_offset']}")
    for (c, d) in want.get("holes", []):
        match = next((g for g in left if abs(g[1] - d) <= tol and math.dist(g[0], c) <= tol * 2), None)
        if match is None:
            # The same pattern turned 90 or 180 degrees, or mirrored, is still right.
            for rx, ry, swap in ((1, 1, True), (-1, -1, False), (-1, 1, False), (1, -1, False), (-1, 1, True), (1, -1, True), (-1, -1, True)):
                alt = (c[1] * rx, c[0] * ry) if swap else (c[0] * rx, c[1] * ry)
                match = next((g for g in left if abs(g[1] - d) <= tol and math.dist(g[0], alt) <= tol * 2), None)
                if match:
                    break
        if match is None:
            problems.append(f"no Ø{d} hole at ({c[0]:.3f}, {c[1]:.3f})")
        else:
            left.remove(match)
    extra = [g for g in left if g[1] > tol]
    if want.get("holes") is not None and extra:
        problems.append(f"{len(extra)} extra holes")
    if want.get("cutouts") and geo["inner_polys"] < want["cutouts"]:
        problems.append("the cutout is missing")
    return problems


def grade_row(row):
    case = next(c for c in CASES if c["id"] == row["id"])
    fails = []
    pictures = [f for f in row["files"] if f["kind"] == "image"]
    dxfs = [f for f in row["files"] if f["name"].lower().endswith(".dxf")]
    if row["errors"]:
        fails.append("error: " + "; ".join(row["errors"])[:200])
    if case.get("wants_image_job"):
        if not row["image_jobs"]:
            fails.append("didn't ask the image model for the photo")
        return fails
    if row["image_jobs"]:
        fails.append("asked the image model for a drawing")
    if "run_python" not in row["tools"]:
        fails.append("never ran Python")
    if case.get("picture") and not pictures:
        fails.append("no picture saved")
    if ASCII_ART.search(row["reply"]):
        fails.append("drew with text characters")
    # An embed of a file the script saved (![grate](grate.png)) is harmless: both apps drop it, since the picture is
    # already under the reply. Any other image link (a made-up or web address) fails.
    saved = {f["name"] for f in row["files"]}
    for target in re.findall(r"!\[[^\]]*\]\(([^)\s]*)", row["reply"]):
        if re.match(r"[a-zA-Z][a-zA-Z0-9+.-]*:", target) or target.rsplit("/", 1)[-1] not in saved:
            fails.append("linked a picture in the reply")
            break
    for pat in case.get("reply_has", []):
        if not re.search(pat, row["reply"], re.I):
            fails.append(f"reply lacks {pat}")
    if case.get("dxf"):
        if not dxfs:
            fails.append("no DXF saved")
        else:
            want = case["dxf"]
            tol = 0.02 if max(want["size"]) < 50 else 0.3
            best = None
            for f in dxfs:
                try:
                    geo = dxf_geometry(base64.b64decode(f["data"]))
                    problems = check_dxf(geo, want, tol) if geo else ["empty DXF"]
                except Exception as e:  # noqa: BLE001
                    problems = [f"unreadable DXF: {e}"]
                if best is None or len(problems) < len(best):
                    best = problems
            fails += [f"DXF: {p}" for p in best[:4]]
    return fails


def cmd_run(args):
    password = Path(args.password_file).read_text().strip()
    token = login(args.base, args.user, password)
    settings = {"model": args.model, "think": args.think if args.think not in ("true", "false") else args.think == "true",
                "searchMode": "off", "imageTool": False, "pythonTool": True, "memory": False, "displayName": "Sam"}
    only = set(args.only.split(",")) if args.only else None
    with open(args.out, "a", encoding="utf-8") as out:
        for run in range(args.runs):
            for case in CASES:
                if only and case["id"] not in only:
                    continue
                s = dict(settings, imageTool=bool(case.get("image_tool")))
                try:
                    row = send(args.base, token, case, s, args.timeout)
                except Exception as e:  # noqa: BLE001
                    row = dict(id=case["id"], reply="", tools=[], image_jobs=0, errors=[str(e)], files=[], run_errors=0, seconds=0)
                row["run"] = run
                fails = grade_row(row)
                print(f"{case['id']:16} run {run}  {'PASS' if not fails else 'FAIL'}  {row['seconds']:6.1f}s  tools={','.join(row['tools'])}  "
                      f"files={','.join(f['name'] for f in row['files'])}  {'; '.join(fails)}", flush=True)
                out.write(json.dumps(row) + "\n")
                out.flush()


def cmd_grade(args):
    rows = [json.loads(l) for l in open(args.file, encoding="utf-8") if l.strip()]
    by_group, total, passed = defaultdict(lambda: [0, 0]), 0, 0
    for row in rows:
        fails = grade_row(row)
        group = next(c["group"] for c in CASES if c["id"] == row["id"])
        by_group[group][1] += 1
        total += 1
        if not fails:
            by_group[group][0] += 1
            passed += 1
        else:
            print(f"FAIL {row['id']} (run {row.get('run')}): {'; '.join(fails)}")
    for g, (p, n) in sorted(by_group.items()):
        print(f"{g:8} {p}/{n}")
    secs = sorted(r["seconds"] for r in rows if r["seconds"])
    print(f"all      {passed}/{total}" + (f"   median {secs[len(secs) // 2]:.0f} s per reply" if secs else ""))


def cmd_save(args):
    """Writes every saved file of one case to a folder, to look at."""
    rows = [json.loads(l) for l in open(args.file, encoding="utf-8") if l.strip()]
    out = Path(args.dir)
    out.mkdir(parents=True, exist_ok=True)
    for row in rows:
        if args.id and row["id"] != args.id:
            continue
        for f in row["files"]:
            (out / f"{row['id']}-r{row.get('run', 0)}-{f['name']}").write_bytes(base64.b64decode(f["data"]))
        (out / f"{row['id']}-r{row.get('run', 0)}-reply.md").write_text(row["reply"], encoding="utf-8")
    print(f"saved to {out}")


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--base", required=True)
    r.add_argument("--user", default="eval")
    r.add_argument("--password-file", required=True)
    r.add_argument("--runs", type=int, default=1)
    r.add_argument("--think", default="high")
    r.add_argument("--model", default=MODEL, help="e.g. glm-5.4:bedrock for the online GLM")
    r.add_argument("--timeout", type=int, default=900)
    r.add_argument("--only", default="")
    r.add_argument("--out", required=True)
    g = sub.add_parser("grade")
    g.add_argument("file")
    s = sub.add_parser("save")
    s.add_argument("file")
    s.add_argument("dir")
    s.add_argument("--id", default="")
    sub.add_parser("list")
    args = p.parse_args()
    if args.cmd == "run":
        cmd_run(args)
    elif args.cmd == "grade":
        cmd_grade(args)
    elif args.cmd == "save":
        cmd_save(args)
    else:
        for c in CASES:
            print(f"{c['id']:16} {c['group']:8} {c['prompt'][:90]}")


if __name__ == "__main__":
    sys.exit(main())

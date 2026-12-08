"""Runs one run_python job inside the sandbox (started by redstone-run, inside bubblewrap; see README.md).

The runner sends a bundle on stdin: a first line "#redstone-bundle <boundary>", then JSON
{"code": "...", "files": [{"name": "plate.dxf", "data": "<base64>"}]}. The files go into the working folder
(/tmp/work), the script runs there as `python3 -I -`, and afterwards every file it made or changed in that folder
comes back: what it printed, then the boundary line, then JSON {"exit_code", "timed_out", "truncated", "files"}.
An .svg it saves also gets a .png preview, so the apps can show it as an ordinary image.

Anything else on stdin (the old protocol) is the script itself and runs as before, with no files.
"""
import base64
import hashlib
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time

WORK = "/tmp/work"
# The script's own time; the run script's outer limit is two seconds longer, for collecting files.
CHILD_SECONDS = 10
OUT_CAP = 8 * 1024          # bytes of the script's stdout and of its stderr that are kept
MAX_FILES = 12
MAX_TOTAL = 16 * 1024 * 1024
CACHE_SEED = "/usr/local/lib/redstone/cache"  # font caches built at setup, copied in so imports stay fast
IMAGE_MAGIC = ((b"\x89PNG\r\n\x1a\n", "image/png"), (b"\xff\xd8\xff", "image/jpeg"), (b"GIF87a", "image/gif"), (b"GIF89a", "image/gif"))


def image_type(head):
    for magic, mime in IMAGE_MAGIC:
        if head.startswith(magic):
            return mime
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return None


def safe_name(name, taken):
    base = os.path.basename(str(name).replace("\\", "/")).replace("\0", "").strip().lstrip(".") or "file"
    base = base[:120]
    stem, ext = os.path.splitext(base)
    out, n = base, 2
    while out in taken:
        out = f"{stem} ({n}){ext}"
        n += 1
    taken.add(out)
    return out


def digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 16), b""):
            h.update(block)
    return h.hexdigest()


def drain(stream, keep):
    """Reads a pipe to the end, keeping the first OUT_CAP bytes (so a chatty script never blocks on a full pipe)."""
    for block in iter(lambda: stream.read(4096), b""):
        room = OUT_CAP - len(keep["data"])
        if room > 0:
            keep["data"] += block[:room]
        if len(block) > room:
            keep["cut"] = True


def seed_caches(env):
    """matplotlib and ezdxf build font caches on first use (seconds); start from the ones made at setup."""
    for sub, var in (("matplotlib", "MPLCONFIGDIR"), ("xdg", "XDG_CACHE_HOME")):
        dest = f"/tmp/.cache-{sub}"
        src = os.path.join(CACHE_SEED, sub)
        try:
            if os.path.isdir(src):
                shutil.copytree(src, dest)
            else:
                os.makedirs(dest, exist_ok=True)
        except OSError:
            pass
        env[var] = dest


def svg_preview(path):
    """A PNG of an SVG the script saved, unless it saved a PNG of the same name itself."""
    stem = os.path.splitext(path)[0]
    if os.path.exists(stem + ".png"):
        return None
    try:
        import cairosvg

        out = stem + ".png"
        cairosvg.svg2png(url=path, write_to=out, output_width=1400, unsafe=False)
        return out
    except Exception as e:  # a broken SVG still comes back as a file; say why there's no picture
        sys.stderr.write(f"(no preview of {os.path.basename(path)}: {e})\n")
        return None


def collect(inputs):
    found = []
    for root, dirs, names in os.walk(WORK):
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d != "__pycache__")
        for n in names:
            if n.startswith("."):
                continue
            p = os.path.join(root, n)
            if not os.path.isfile(p) or os.path.islink(p):
                continue
            rel = os.path.relpath(p, WORK)
            if rel in inputs and inputs[rel] == digest(p):
                continue  # an attached file the script only read
            found.append(p)
    found.sort(key=lambda p: os.path.getmtime(p))
    previews = {}
    for p in list(found):
        if p.lower().endswith(".svg"):
            png = svg_preview(p)
            if png:
                previews[png] = os.path.relpath(p, WORK)
                found.append(png)
    out, total, skipped = [], 0, []
    for p in found:
        rel = os.path.relpath(p, WORK)
        size = os.path.getsize(p)
        if len(out) >= MAX_FILES or total + size > MAX_TOTAL:
            skipped.append(rel)
            continue
        with open(p, "rb") as f:
            data = f.read()
        total += size
        entry = {"name": rel, "size": size, "data": base64.b64encode(data).decode("ascii")}
        mime = image_type(data[:16])
        if mime:
            entry["mime"] = mime
            try:
                from PIL import Image

                with Image.open(p) as im:
                    entry["width"], entry["height"] = im.size
            except Exception:
                pass
        if p in previews:
            entry["preview_of"] = previews[p]
        out.append(entry)
    return out, skipped


def run_bundle(boundary, job):
    os.makedirs(WORK, exist_ok=True)
    taken, inputs, notes = set(), {}, []
    for f in job.get("files") or []:
        name = safe_name(f.get("name"), taken)
        try:
            with open(os.path.join(WORK, name), "wb") as fh:
                fh.write(base64.b64decode(f.get("data") or ""))
            inputs[name] = digest(os.path.join(WORK, name))
        except OSError as e:
            notes.append(f"(couldn't copy {name} into the sandbox: {e.strerror})")
    env = dict(os.environ)
    seed_caches(env)
    started = time.monotonic()
    child = subprocess.Popen(
        [sys.executable, "-I", "-"], cwd=WORK, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True
    )
    out = {"data": b"", "cut": False}
    err = {"data": b"", "cut": False}
    readers = [threading.Thread(target=drain, args=(child.stdout, out)), threading.Thread(target=drain, args=(child.stderr, err))]
    for r in readers:
        r.start()
    try:
        child.stdin.write(job.get("code", "").encode("utf-8"))
        child.stdin.close()
    except BrokenPipeError:
        pass
    timed_out = False
    try:
        child.wait(timeout=CHILD_SECONDS)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except OSError:
            pass
        child.wait()
    for r in readers:
        r.join(timeout=2)
    code = child.returncode
    # The CPU-time limit (prlimit, 10 s) can end the script just before the wall clock does: a timeout too.
    if code in (-signal.SIGKILL, -signal.SIGXCPU) and time.monotonic() - started >= CHILD_SECONDS - 1:
        timed_out = True
    exit_code = 128 - code if code < 0 else code
    files, skipped = collect(inputs)
    if skipped:
        notes.append(f"(not returned, over the limit of {MAX_FILES} files or {MAX_TOTAL // (1024 * 1024)} MB: {', '.join(skipped)})")
    stderr = err["data"] + (("\n".join(notes) + "\n").encode() if notes else b"")
    sys.stderr.buffer.write(stderr)
    sys.stderr.flush()
    meta = {"exit_code": exit_code, "timed_out": timed_out, "truncated": out["cut"] or err["cut"], "files": files}
    sys.stdout.buffer.write(out["data"] + f"\n{boundary}\n".encode() + json.dumps(meta).encode())
    sys.stdout.flush()


def main():
    raw = sys.stdin.buffer.read()
    if raw.startswith(b"#redstone-bundle "):
        head, _, body = raw.partition(b"\n")
        run_bundle(head.split()[1].decode(), json.loads(body))
        return 0
    # The old protocol: the script itself, nothing in or out but text.
    os.makedirs(WORK, exist_ok=True)
    return subprocess.run([sys.executable, "-I", "-"], input=raw, cwd=WORK).returncode


if __name__ == "__main__":
    rc = main()
    sys.exit(128 - rc if rc < 0 else rc)

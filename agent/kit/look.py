"""look: turn almost any file into PNG images you can look at with the read tool.

    python -m look <file or URL> [--out <folder>] [--pages N]

Prints one PNG path per line. Handles:
  .pdf                    pages rendered with PyMuPDF
  .docx .doc .rtf         Word exports a PDF, then its pages
  .xlsx .xlsm .xls .csv   Excel exports a PDF (each sheet as it would print), then its pages
  .pptx .ppt              PowerPoint exports a PDF (one page per slide), then its pages
  .html .htm .svg, URLs   headless Chrome: desktop and phone screenshots
  .scad .stl .3mf .obj    OpenSCAD renders the model (STL/3MF/OBJ are imported)
  .kicad_pcb              KiCad renders the front and back
  images                  copied as PNG, scaled to at most 1600 px wide
Office files open in the real Office apps, hidden, so what you see is what John will see.
"""
import argparse
import os
import shutil
import subprocess
import sys
import tempfile

HOME = os.path.expanduser("~")
OPENSCAD = r"C:\Program Files\OpenSCAD\openscad.exe"
KICAD_CLI = r"D:\Downloads\KiCad_10.0.8\bin\kicad-cli.exe"
SHOT = os.path.join(HOME, "Nord", "tools", "shot.mjs")

# PowerShell that drives Office over COM: hidden, read-only, macros and alerts off, a dummy password so a protected
# file fails instead of prompting, and always quits. It writes the PID of the Office process it started (if it
# started one) so a hang can be ended without touching any Office window John has open.
OFFICE_PS = r"""
$ErrorActionPreference = 'Stop'
$src = $env:LOOK_SRC; $pdf = $env:LOOK_PDF; $kind = $env:LOOK_KIND
$proc = @{ word = 'WINWORD'; excel = 'EXCEL'; powerpoint = 'POWERPNT' }[$kind]
$before = @(Get-Process -Name $proc -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$prog = @{ word = 'Word.Application'; excel = 'Excel.Application'; powerpoint = 'PowerPoint.Application' }[$kind]
$app = New-Object -ComObject $prog
$mine = Get-Process -Name $proc -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | Select-Object -First 1
if ($mine) { Set-Content -Path $env:LOOK_PIDFILE -Value $mine.Id }
try {
  $app.AutomationSecurity = 3
  if ($kind -eq 'word') {
    $app.Visible = $false; $app.DisplayAlerts = 0
    $d = $app.Documents.Open($src, $false, $true, $false, 'redstone-no-password')
    $d.ExportAsFixedFormat($pdf, 17); $d.Close(0)
  } elseif ($kind -eq 'excel') {
    $app.Visible = $false; $app.DisplayAlerts = $false
    $w = $app.Workbooks.Open($src, 0, $true, [Type]::Missing, 'redstone-no-password')
    $w.ExportAsFixedFormat(0, $pdf); $w.Close($false)
  } else {
    $app.DisplayAlerts = 1
    $p = $app.Presentations.Open($src, $true, $false, $false)
    $p.SaveAs($pdf, 32); $p.Close()
  }
} finally { $app.Quit() }
"""
OFFICE_TIMEOUT = 120


def pdf_pages(pdf, out, stem, pages, zoom=1.5):
    import pymupdf
    doc = pymupdf.open(pdf)
    paths = []
    for i, page in enumerate(doc):
        if i >= pages:
            break
        p = os.path.join(out, f"{stem}-p{i + 1}.png")
        page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom)).save(p)
        paths.append(p)
    if doc.page_count > pages:
        print(f"(showing {pages} of {doc.page_count} pages; use --pages to see more)", file=sys.stderr)
    return paths


def _stop_office(pidfile, kind):
    """End the Office process this call started, by its PID, after checking it's still that hidden instance."""
    try:
        pid = int(open(pidfile).read().strip())
    except (OSError, ValueError):
        return "no Office process of its own to stop"
    exe = {"word": "WINWORD.EXE", "excel": "EXCEL.EXE", "powerpoint": "POWERPNT.EXE"}[kind]
    q = subprocess.run(["powershell", "-NoProfile", "-Command",
                        f"(Get-CimInstance Win32_Process -Filter 'ProcessId={pid}').CommandLine"],
                       capture_output=True, text=True, timeout=30).stdout
    if exe.lower() in q.lower() and "/automation" in q.lower():
        subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True)
        return f"stopped the hidden {exe} it started (PID {pid})"
    return "its Office process had already ended"


def office(src, out, stem, pages, kind):
    tmp = tempfile.mkdtemp()
    pdf = os.path.join(tmp, stem + ".pdf")
    pidfile = os.path.join(tmp, "office.pid")
    env = dict(os.environ, LOOK_SRC=os.path.abspath(src), LOOK_PDF=pdf, LOOK_KIND=kind, LOOK_PIDFILE=pidfile)
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", OFFICE_PS], env=env,
                           capture_output=True, text=True, timeout=OFFICE_TIMEOUT)
    except subprocess.TimeoutExpired:
        what = _stop_office(pidfile, kind)
        raise SystemExit(f"Office didn't finish exporting {src} in {OFFICE_TIMEOUT} s (a hidden dialog, or a file it "
                         f"can't open); {what}. Check the file another way: read it back with its Python library.")
    if not os.path.exists(pdf):
        _stop_office(pidfile, kind)
        raise SystemExit(f"Office couldn't export {src}: {(r.stderr or r.stdout).strip()[-600:]}")
    return pdf_pages(pdf, out, stem, pages)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("--out", default=None)
    ap.add_argument("--pages", type=int, default=4)
    a = ap.parse_args()
    src = a.src
    is_url = src.startswith(("http://", "https://", "file://"))
    if not is_url and not os.path.exists(src):
        raise SystemExit(f"No such file: {src}")
    stem = "page" if is_url else os.path.splitext(os.path.basename(src))[0]
    out = a.out or (os.path.join(tempfile.gettempdir(), "look") if is_url else os.path.join(os.path.dirname(os.path.abspath(src)), "_look"))
    os.makedirs(out, exist_ok=True)
    ext = "" if is_url else os.path.splitext(src)[1].lower()

    if ext == ".pdf":
        paths = pdf_pages(src, out, stem, a.pages)
    elif ext in (".docx", ".doc", ".rtf", ".odt"):
        paths = office(src, out, stem, a.pages, "word")
    elif ext in (".xlsx", ".xlsm", ".xls", ".csv", ".ods"):
        paths = office(src, out, stem, a.pages, "excel")
    elif ext in (".pptx", ".ppt", ".odp"):
        paths = office(src, out, stem, a.pages, "powerpoint")
    elif is_url or ext in (".html", ".htm", ".svg"):
        url = src if is_url else "file:///" + os.path.abspath(src).replace("\\", "/")
        prefix = os.path.join(out, stem)
        subprocess.run(["node", SHOT, url, prefix], capture_output=True, text=True, timeout=120)
        paths = [p for p in (f"{prefix}-desktop.png", f"{prefix}-phone.png") if os.path.exists(p)]
        if not paths:
            raise SystemExit("Chrome took no screenshot (is the page or server up?)")
    elif ext in (".scad", ".stl", ".3mf", ".obj", ".off", ".amf"):
        scad = src
        if ext != ".scad":
            scad = os.path.join(tempfile.mkdtemp(), "view.scad")
            open(scad, "w").write(f'import("{os.path.abspath(src).replace(chr(92), "/")}");\n')
        paths = []
        for name, cam in (("iso", None), ("top", "0,0,0,0,0,0,0")):
            p = os.path.join(out, f"{stem}-{name}.png")
            cmd = [OPENSCAD, "-o", p, "--imgsize=1200,900", "--autocenter", "--viewall", "--colorscheme=Tomorrow"]
            if cam:
                cmd += ["--camera=" + cam, "--projection=ortho"]
            r = subprocess.run(cmd + [scad], capture_output=True, text=True, timeout=300)
            if not os.path.exists(p):
                raise SystemExit(f"OpenSCAD failed: {r.stderr[-600:]}")
            paths.append(p)
    elif ext == ".kicad_pcb":
        paths = []
        for side, name in (("top", "front"), ("bottom", "back")):
            p = os.path.join(out, f"{stem}-{name}.png")
            subprocess.run([KICAD_CLI, "pcb", "render", "--quality", "high", "--use-board-stackup-colors", "--width", "2000",
                            "--height", "1200", "--side", side, "-o", p, src], capture_output=True, timeout=300)
            if os.path.exists(p):
                paths.append(p)
    elif ext in (".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tif", ".tiff", ".ico"):
        from PIL import Image
        im = Image.open(src)
        im.seek(0)
        im = im.convert("RGBA")
        if im.width > 1600:
            im = im.resize((1600, round(im.height * 1600 / im.width)))
        p = os.path.join(out, stem + ".png")
        im.save(p)
        paths = [p]
    else:
        raise SystemExit(f"look doesn't know {ext or src}; open it another way")
    for p in paths:
        print(p)


if __name__ == "__main__":
    main()

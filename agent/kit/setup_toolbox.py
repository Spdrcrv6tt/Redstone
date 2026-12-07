"""Set up (or repair) Redstone Code's toolbox Python: a uv venv at ~/.redstone/code/py with the libraries the skills
use, the kits in this folder on its import path, and the Inter fonts pcbart uses.

    python agent/kit/setup_toolbox.py            (any Python; needs uv in ~/.local/bin or on PATH)

Safe to run again: it only adds what's missing and points the import path at this checkout's kit folder.
"""
import os
import shutil
import subprocess
import sys
from pathlib import Path

HOME = Path.home()
VENV = Path(os.environ.get("REDSTONE_TOOLBOX", HOME / ".redstone" / "code" / "py"))
FONTS = HOME / ".redstone" / "code" / "fonts"
KIT = Path(__file__).resolve().parent
PACKAGES = [
    "shapely", "fonttools", "uharfbuzz", "segno", "pillow", "numpy", "pandas", "matplotlib", "scipy",
    "openpyxl", "python-docx", "python-pptx", "pypdf", "pymupdf", "trimesh", "build123d",
    "requests", "beautifulsoup4", "lxml", "pyyaml",
]


def uv():
    for p in (HOME / ".local" / "bin" / "uv.exe", shutil.which("uv")):
        if p and Path(p).exists():
            return str(p)
    sys.exit("uv not found: install it from https://docs.astral.sh/uv/")


def main():
    py = VENV / "Scripts" / "python.exe"
    if not py.exists():
        subprocess.run([uv(), "venv", "--python", "3.12", str(VENV)], check=True)
    subprocess.run([uv(), "pip", "install", "--python", str(py), "-q", *PACKAGES], check=True)
    site = Path(subprocess.check_output([str(py), "-c", "import sysconfig; print(sysconfig.get_paths()['purelib'])"], text=True).strip())
    (site / "redstone_kit.pth").write_text(str(KIT) + "\n", encoding="utf-8")
    FONTS.mkdir(parents=True, exist_ok=True)
    for f in (KIT / "fonts").glob("*"):
        if not (FONTS / f.name).exists():
            shutil.copy2(f, FONTS / f.name)
    subprocess.run([str(py), "-c", "import pcbart, look; print('toolbox ready:', pcbart.__file__)"], check=True)


if __name__ == "__main__":
    main()

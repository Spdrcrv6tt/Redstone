# This PC, for Redstone Code

John's desktop: Windows 10 Pro, Ryzen 9 7950X3D (16 cores), 64 GB RAM, RTX 4090. Big data lives on D:.
You run as John's user with full access. Shell tools: Git Bash (`bash`) and Windows PowerShell 5.1 (`powershell`).

## Where to learn more
- John's notes on every project, tool and rule: `C:\Users\John McAllister\.claude\projects\C--Users-John-McAllister\memory\MEMORY.md`
  is an index; each line names a note file in the same folder. Read the note before working on that project.
- His standing rules for agents: `C:\Users\John McAllister\.claude\CLAUDE.md`.
- A project's own `CLAUDE.md` / `AGENTS.md` / `README.md`, when it has one.

## Sharing the PC (important)
- Many agent sessions share this PC. Anything likely to use over 4 GB of RAM, or any GPU (training, Blender
  Cycles/Eevee renders, ComfyUI, big builds), runs through the hub:
  `~/Nord/hub/hub run --mem <GB> [--vram <GB>] --who CODE --what "<job>" -- <command>`
  (`--sh` for a quoted shell string). `~/Nord/hub/hub status` shows free memory. Guide: `~/Nord/hub/README.md`.
- The 4090 is mostly taken by Ollama (that's you). Don't load other large models.
- Stop processes only by a PID you've checked (`Stop-Process -Id <pid> -Force` in the powershell tool), never by name.

## Programs
- Node 22 (`node`, `npm`, `npx`), Python 3.14 (`python`), uv (`~/.local/bin/uv.exe`) for venvs, git and `gh`
  (GitHub CLI, signed in; John's repos are under Spdrcrv6tt), 7-Zip (`C:\Program Files\7-Zip\7z.exe`), GIMP 3.
- Headless Chrome screenshots of a web page: `node ~/Nord/tools/shot.mjs <url> <outPrefix>` (phone and desktop PNGs).

## 3D models and CAD
- **OpenSCAD** (best for parts): `"/c/Program Files/OpenSCAD/openscad.exe"`.
  - STL: `openscad -o part.stl part.scad`
  - Preview to look at: `openscad -o preview.png --imgsize=1200,900 --autocenter --viewall --colorscheme=Tomorrow part.scad`,
    then `read preview.png`. Add `--camera=<tx,ty,tz,rx,ry,rz,d>` for other angles. Check every model visually
    before calling it done.
- **Blender 4.5** (organic shapes, scenes, format conversion):
  `"/c/Program Files/Blender Foundation/Blender 4.5/blender.exe" -b --factory-startup -P script.py` runs a Python
  script headless (bpy). Modeling and export (STL/OBJ/GLB) use only the CPU. Start the script by clearing the
  default scene. For a picture of the result, don't render in Blender (the GPU is usually full): preview the
  exported STL with OpenSCAD (below). If John asks for a real render, use Cycles on the CPU
  (`scene.cycles.device = 'CPU'`, 32 samples, 1280x720) through the hub with `--mem 8`.
- **Preview any STL** (from Blender, downloads, anywhere): write `import("model.stl");` into view.scad and run
  `openscad -o view.png --imgsize=1200,900 --autocenter --viewall view.scad`, then `read view.png`.
- **Python CAD** (build123d / CadQuery) isn't installed; make a venv with uv and `pip install build123d` if a
  task needs real fillets and B-rep solids.
- **3D printing**: Flashforge Adventurer 5M. Slice with portable OrcaSlicer 2.5.1 in `D:\Downloads\OrcaSlicer_2.5.1`
  and John's AD5M profile; the exact CLI and the required thumbnail step are in the memory note
  `reference_3d_printing.md`. Never send anything to the printer without asking John.
- **PCBs**: KiCad 10 portable in `D:\Downloads\KiCad_10.0.8`; read `reference_kicad10.md` first.

## Documents
- **PDF**: write an HTML page (CSS for layout and print sizing: `@page { size: letter; margin: 0.5in }`), then
  `"/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new --no-pdf-header-footer --print-to-pdf="C:\\full\\path\\out.pdf" "file:///C:/full/path/page.html"`.
  To check it, screenshot the HTML (`node ~/Nord/tools/shot.mjs file:///C:/full/path/page.html C:\\full\\path\\check`)
  and read the PNG.
- Word, Excel, PowerPoint files: make a venv with uv and `pip install python-docx openpyxl python-pptx` as needed.
- Web pages you build: check them with `shot.mjs` (above) and look at the PNGs before saying they're done.

## Images
- AI images: ComfyUI (FLUX, Z-Image) in `D:\Downloads\ComfyUI_windows_portable`, API at http://127.0.0.1:8188 when
  running. Only when John asks for generated images, never on your own: it shares the GPU with the model you run
  on, both slow to a crawl and you stall (Dec 5: a website job queued Z-Image photos and the session died). When he
  asks, tell him first that you'll pause while it runs, and go through the hub with `--vram`.
- Look at any image with `read`; take a screenshot of the desktop with `screenshot`.

## The desktop
- `screenshot` shows the whole desktop (all monitors); `computer` clicks, types, presses keys and scrolls using that
  screenshot's pixel positions. Take a new screenshot after each action to check it worked. Prefer command-line
  tools when there is one; use the desktop for programs that have no CLI.
- If the PC is locked, screenshots fail: say so instead of guessing.

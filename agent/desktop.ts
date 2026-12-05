// Seeing and using the desktop: images for the model (files and screenshots) and mouse/keyboard control.
// Runs as John's user in his logged-in session, so it sees and drives his real screen.
import { spawn } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Images sent to the model are scaled to fit both limits (vision tokens grow with pixel count). An ultrawide
 *  5120x1440 desktop comes out about 2390x670, still readable. */
const MAX_SIDE = 2560;
const MAX_PIXELS = 1_600_000;

export const IMAGE_EXT = /\.(png|jpe?g|gif|bmp|webp|tiff?)$/i;

const USER32 = `
Add-Type -ReferencedAssemblies System.Drawing,System.Windows.Forms @"
using System; using System.Runtime.InteropServices;
public static class RcU32 {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr extra);
}
"@
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
[void][RcU32]::SetProcessDPIAware()
`;

function ps(script: string, signal?: AbortSignal, timeoutMs = 30_000): Promise<{ code: number | null; out: string }> {
  const encoded = Buffer.from(`$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n${script}`, "utf16le").toString("base64");
  return new Promise((done) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (b: Buffer) => (out += b.toString("utf8")));
    child.stderr.on("data", (b: Buffer) => (out += b.toString("utf8")));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    signal?.addEventListener("abort", () => child.kill(), { once: true });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out: out.replace(/#< CLIXML[\s\S]*$/, "").trim() });
    });
  });
}

/** Scale-to-fit script shared by screenshots and image files: writes a JPEG and prints "w h scale". */
const SHRINK = `
function Save-ForModel($bmp, $outPath) {
  $scale = [Math]::Min([Math]::Min(1.0, ${MAX_SIDE} / [Math]::Max($bmp.Width, $bmp.Height)), [Math]::Sqrt(${MAX_PIXELS} / ($bmp.Width * $bmp.Height)))
  $w = [int][Math]::Round($bmp.Width * $scale); $h = [int][Math]::Round($bmp.Height * $scale)
  $small = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($small)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($bmp, 0, 0, $w, $h); $g.Dispose()
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $params = New-Object System.Drawing.Imaging.EncoderParameters 1
  $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 85L
  $small.Save($outPath, $codec, $params); $small.Dispose()
  return "$w $h $scale"
}
`;

export interface ModelImage {
  base64: string;
  width: number;
  height: number;
  /** Image pixels per screen pixel (screenshots) or per original pixel (files). */
  scale: number;
}

async function readTemp(file: string): Promise<string> {
  const data = await fs.readFile(file);
  await fs.rm(file, { force: true });
  return data.toString("base64");
}

/** An image file, scaled for the model. */
export async function imageFile(p: string, signal?: AbortSignal): Promise<ModelImage | string> {
  const tmp = path.join(os.tmpdir(), `rc-img-${process.pid}-${Date.now()}.jpg`);
  const r = await ps(`${USER32}${SHRINK}$img = [System.Drawing.Image]::FromFile(${JSON.stringify(p)})\n$bmp = New-Object System.Drawing.Bitmap $img\n$img.Dispose()\nSave-ForModel $bmp ${JSON.stringify(tmp)}`, signal);
  const m = r.out.match(/(\d+) (\d+) ([\d.]+)\s*$/);
  if (r.code !== 0 || !m || !existsSync(tmp)) return `Couldn't open the image: ${r.out.slice(0, 300)}`;
  return { base64: await readTemp(tmp), width: Number(m[1]), height: Number(m[2]), scale: Number(m[3]) };
}

/** Where the last screenshot was taken, to map its pixels back to the screen. */
export interface ScreenMap {
  left: number;
  top: number;
  scale: number;
  width: number;
  height: number;
}

/** Failed captures in a row. After two, more tries are refused for a while: a weak model will otherwise keep
 *  retrying and inventing its own ways to wake the screen (Dec 5, 2026: 12 tries in 2.5 minutes). */
const misses = { count: 0, at: 0 };
const MISS_WINDOW_MS = 120_000;

export async function screenshot(signal?: AbortSignal): Promise<{ image: ModelImage; map: ScreenMap } | string> {
  if (misses.count >= 2 && Date.now() - misses.at < MISS_WINDOW_MS)
    return `The screen is still unavailable (${misses.count} failed captures in the last few minutes). Stop trying: don't retry, and don't try to wake or unlock it any other way. Finish what you can without the screen and tell John the screen is off or locked.`;
  const r0 = await capture(signal);
  if (typeof r0 === "string") {
    misses.count++;
    misses.at = Date.now();
  } else {
    misses.count = 0;
  }
  return r0;
}

async function capture(signal?: AbortSignal): Promise<{ image: ModelImage; map: ScreenMap } | string> {
  const tmp = path.join(os.tmpdir(), `rc-shot-${process.pid}-${Date.now()}.jpg`);
  const script = `${USER32}${SHRINK}
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
function Grab { try { $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size); return $true } catch { return $false } }
if (-not (Grab)) {
  # Usually the display is asleep: nudge the mouse a pixel and back to wake it (a locked PC stays locked).
  [RcU32]::mouse_event(0x0001, 1, 0, 0, [UIntPtr]::Zero); [RcU32]::mouse_event(0x0001, -1, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 1500
  if (-not (Grab)) {
    $session = (Get-Process -Id $PID).SessionId
    if (Get-Process LogonUI -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session }) { "LOCKED" } else { "NOWAKE" }
    exit 3
  }
}
$g.Dispose()
$cursor = [System.Windows.Forms.Cursor]::Position
"$($b.Left) $($b.Top) $($b.Width) $($b.Height) $($cursor.X) $($cursor.Y)"
Save-ForModel $bmp ${JSON.stringify(tmp)}`;
  const r = await ps(script, signal);
  if (r.out.includes("LOCKED"))
    return "The PC is locked, so the screen can't be seen or used until John unlocks it. Don't retry or try to unlock it; finish what you can without the screen and tell John.";
  if (r.out.includes("NOWAKE"))
    return "The screen couldn't be captured: the display is off or asleep and didn't wake (the monitors may be switched off). You may try once more in a few seconds; if that fails, don't try to wake it any other way. Tell John the screen is unavailable.";
  const lines = r.out.trim().split(/\r?\n/);
  const geo = lines.find((l) => /^-?\d+ -?\d+ \d+ \d+ -?\d+ -?\d+$/.test(l.trim()));
  const fit = lines[lines.length - 1].match(/^(\d+) (\d+) ([\d.]+)$/);
  if (r.code !== 0 || !geo || !fit || !existsSync(tmp)) return `Screenshot failed: ${r.out.slice(0, 300)}`;
  const [left, top] = geo.trim().split(" ").map(Number);
  const image = { base64: await readTemp(tmp), width: Number(fit[1]), height: Number(fit[2]), scale: Number(fit[3]) };
  return { image, map: { left, top, scale: image.scale, width: image.width, height: image.height } };
}

// SendKeys needs these escaped; named keys map to its {NAME} form.
const SENDKEYS_SPECIAL = /[+^%~(){}[\]]/g;
const NAMED: Record<string, string> = {
  enter: "{ENTER}", return: "{ENTER}", tab: "{TAB}", esc: "{ESC}", escape: "{ESC}", backspace: "{BACKSPACE}", delete: "{DELETE}", del: "{DELETE}",
  up: "{UP}", down: "{DOWN}", left: "{LEFT}", right: "{RIGHT}", home: "{HOME}", end: "{END}", pageup: "{PGUP}", pagedown: "{PGDN}", space: " ",
  f1: "{F1}", f2: "{F2}", f3: "{F3}", f4: "{F4}", f5: "{F5}", f6: "{F6}", f7: "{F7}", f8: "{F8}", f9: "{F9}", f10: "{F10}", f11: "{F11}", f12: "{F12}",
};

function sendKeysFor(combo: string): string | null {
  const parts = combo.toLowerCase().split("+").map((s) => s.trim()).filter(Boolean);
  let mods = "";
  let key = "";
  for (const p of parts) {
    if (p === "ctrl" || p === "control") mods += "^";
    else if (p === "alt") mods += "%";
    else if (p === "shift") mods += "+";
    else if (NAMED[p]) key = NAMED[p];
    else if (p.length === 1) key = p.replace(SENDKEYS_SPECIAL, (c) => `{${c}}`);
    else return null;
  }
  return key ? mods + key : null;
}

/** One mouse or keyboard action, in screenshot pixels. Returns a short description of what happened. */
export async function computerAction(args: Record<string, unknown>, map: ScreenMap | null, signal?: AbortSignal): Promise<{ ok: boolean; output: string }> {
  const action = String(args.action ?? "");
  const toScreen = (): { x: number; y: number } | string => {
    if (!map) return "Take a screenshot first, so coordinates refer to it.";
    const x = Number(args.x);
    const y = Number(args.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return "x and y are required (pixels in the last screenshot).";
    if (x < 0 || y < 0 || x > map.width || y > map.height) return `(${x}, ${y}) is outside the last screenshot (${map.width}x${map.height}).`;
    return { x: Math.round(map.left + x / map.scale), y: Math.round(map.top + y / map.scale) };
  };
  let script = USER32;
  switch (action) {
    case "move":
    case "click":
    case "double_click":
    case "right_click": {
      const p = toScreen();
      if (typeof p === "string") return { ok: false, output: p };
      script += `[void][RcU32]::SetCursorPos(${p.x}, ${p.y}); Start-Sleep -Milliseconds 60\n`;
      const down = action === "right_click" ? "0x0008" : "0x0002";
      const up = action === "right_click" ? "0x0010" : "0x0004";
      const clicks = action === "double_click" ? 2 : action === "move" ? 0 : 1;
      for (let i = 0; i < clicks; i++) script += `[RcU32]::mouse_event(${down},0,0,0,[UIntPtr]::Zero); [RcU32]::mouse_event(${up},0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 80\n`;
      break;
    }
    case "scroll": {
      const amount = Math.max(-50, Math.min(50, Math.round(Number(args.amount ?? -5))));
      if (args.x !== undefined) {
        const p = toScreen();
        if (typeof p === "string") return { ok: false, output: p };
        script += `[void][RcU32]::SetCursorPos(${p.x}, ${p.y}); Start-Sleep -Milliseconds 60\n`;
      }
      script += `[RcU32]::mouse_event(0x0800,0,0,${amount * 120},[UIntPtr]::Zero)\n`;
      break;
    }
    case "type": {
      const text = String(args.text ?? "");
      if (!text) return { ok: false, output: "text is required." };
      const escaped = text.replace(SENDKEYS_SPECIAL, (c) => `{${c}}`).replace(/\r?\n/g, "{ENTER}");
      script += `[System.Windows.Forms.SendKeys]::SendWait(${JSON.stringify(escaped)})\n`;
      break;
    }
    case "key": {
      const combo = String(args.keys ?? "");
      if (/^(win|windows|super)$/i.test(combo)) {
        script += "[RcU32]::keybd_event(0x5B,0,0,[UIntPtr]::Zero); [RcU32]::keybd_event(0x5B,0,2,[UIntPtr]::Zero)\n";
        break;
      }
      const keys = sendKeysFor(combo);
      if (!keys) return { ok: false, output: `Unknown key combination "${combo}". Use forms like enter, ctrl+s, alt+f4, shift+tab, ctrl+shift+n.` };
      script += `[System.Windows.Forms.SendKeys]::SendWait(${JSON.stringify(keys)})\n`;
      break;
    }
    default:
      return { ok: false, output: "action must be one of: click, double_click, right_click, move, scroll, type, key." };
  }
  const r = await ps(script, signal);
  if (r.code !== 0) return { ok: false, output: `That didn't work: ${r.out.slice(0, 300)}` };
  return { ok: true, output: `Done: ${action}. Take a screenshot to see the result.` };
}

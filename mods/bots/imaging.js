// What the mod needs of the system for pictures and packages, the same on macOS and Windows:
// a picture's size and its 512 px square (sips on macOS; PowerShell and Windows' own image
// decoder on Windows), the picture on the clipboard, and zip files (zip and unzip on macOS;
// tar.exe, which Windows 10 and later has, on Windows).

import { exec, IS_WINDOWS } from "./win.js";
import { home, writeTextFile } from "herdr";

const TMP = () => `${home()}/.herdr/bots-state`;

// PowerShell: a script is written to a file and run with its arguments, so no path needs quoting.
async function powershell(name, script, args = []) {
  await exec("mkdir", ["-p", TMP()]);
  const file = `${TMP()}/.ps-${name}-${Date.now()}.ps1`;
  await writeTextFile(file, script, null);
  try { return await exec("powershell", ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", file, ...args]); }
  finally { exec("rm", ["-f", file]).catch(() => {}); }
}

// Reads a picture, crops it square from its center and writes it as a PNG `size` px wide.
// An .icns file gives its largest PNG. Prints "<width> <height>"; exit 3 when it is under 128 px.
const SQUARE = `param($src, $out, $size)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore, WindowsBase
$b = [IO.File]::ReadAllBytes($src)
if ($b.Length -gt 8 -and [Text.Encoding]::ASCII.GetString($b, 0, 4) -eq 'icns') {
  $at = 8; $pick = $null
  while ($at + 8 -le $b.Length) {
    $len = ([int]$b[$at + 4] -shl 24) -bor ([int]$b[$at + 5] -shl 16) -bor ([int]$b[$at + 6] -shl 8) -bor [int]$b[$at + 7]
    if ($len -lt 9) { break }
    if ($at + 9 -lt $b.Length -and $b[$at + 8] -eq 0x89 -and $b[$at + 9] -eq 0x50 -and (-not $pick -or $len -gt $pick[1])) { $pick = @(($at + 8), $len) }
    $at += $len
  }
  if (-not $pick) { exit 2 }
  $b = $b[$pick[0]..($pick[0] + $pick[1] - 9)]
}
$ms = New-Object IO.MemoryStream (, $b)
$frame = [Windows.Media.Imaging.BitmapDecoder]::Create($ms, 'PreservePixelFormat', 'OnLoad').Frames[0]
$w = $frame.PixelWidth; $h = $frame.PixelHeight
[Console]::Out.WriteLine([string]$w + ' ' + [string]$h)
$side = [Math]::Min($w, $h)
if ($side -lt 128) { exit 3 }
$rect = New-Object Windows.Int32Rect -ArgumentList ([int](($w - $side) / 2)), ([int](($h - $side) / 2)), $side, $side
$crop = New-Object Windows.Media.Imaging.CroppedBitmap -ArgumentList $frame, $rect
$bgra = New-Object Windows.Media.Imaging.FormatConvertedBitmap -ArgumentList $crop, ([Windows.Media.PixelFormats]::Bgra32), $null, 0
$k = [double]$size / $side
$scaled = New-Object Windows.Media.Imaging.TransformedBitmap -ArgumentList $bgra, (New-Object Windows.Media.ScaleTransform -ArgumentList $k, $k)
$enc = New-Object Windows.Media.Imaging.PngBitmapEncoder
$enc.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($scaled))
$o = [IO.File]::Create($out); $enc.Save($o); $o.Close()
`;

/** A reason a picture was not used: "type" (can't be read), "small" (under 128 px). */
export class PictureError extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}

/** The size of a file in bytes (0 when it isn't there). */
export async function fileSize(file) {
  const r = await exec("sh", ["-c", 'stat -f %z "$1" 2>/dev/null || stat -c %s "$1"', "sh", file]);
  return Number(r.stdout.trim()) || 0;
}

/**
 * Crops a picture square from its center into a PNG `size` px wide at `out`.
 * Throws a PictureError when it can't be read or is under 128 px on its short side.
 */
export async function squarePng(file, out, size = 512) {
  if (IS_WINDOWS) {
    const r = await powershell("square", SQUARE, [file, out, String(size)]);
    if (r.code === 3) throw new PictureError("small");
    if (r.code !== 0) throw new PictureError("type");
    return;
  }
  const dims = (await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file])).stdout;
  const w = Number(/pixelWidth: (\d+)/.exec(dims)?.[1]), h = Number(/pixelHeight: (\d+)/.exec(dims)?.[1]);
  if (!w || !h) throw new PictureError("type");
  if (Math.min(w, h) < 128) throw new PictureError("small");
  const side = Math.min(w, h);
  let r = await exec("sips", ["-s", "format", "png", "-c", String(side), String(side), file, "--out", out]);
  if (r.code === 0) r = await exec("sips", ["-z", String(size), String(size), out]);
  if (r.code !== 0) throw new PictureError("type");
}

const CLIPBOARD = `param($out)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
if ([Windows.Forms.Clipboard]::ContainsImage()) {
  $i = [Windows.Forms.Clipboard]::GetImage()
  $i.Save($out, [Drawing.Imaging.ImageFormat]::Png)
  exit 0
}
if ([Windows.Forms.Clipboard]::ContainsFileDropList()) {
  foreach ($f in [Windows.Forms.Clipboard]::GetFileDropList()) {
    if ($f -match '\\.(png|jpe?g|gif|webp|bmp|avif|icns)$') { Copy-Item -LiteralPath $f -Destination $out; exit 0 }
  }
}
exit 1
`;

/** An image on the clipboard, saved as a PNG and returned as a path (null when there is none). */
export async function clipboardPng() {
  const out = `${TMP()}/.paste-${Date.now()}.png`;
  await exec("mkdir", ["-p", TMP()]);
  if (IS_WINDOWS) {
    const r = await powershell("clip", CLIPBOARD, [out]);
    if (r.code !== 0) { await exec("rm", ["-f", out]); return null; }
    return out;
  }
  const r = await exec("osascript", ["-e", `set f to (open for access POSIX file "${out}" with write permission)`, "-e", "try", "-e", "write (the clipboard as «class PNGf») to f", "-e", "close access f",
    "-e", "on error", "-e", "close access f", "-e", 'error "no image"', "-e", "end try"]);
  if (r.code !== 0) { await exec("rm", ["-f", out]); return null; }
  return out;
}

// Windows' own bsdtar reads and writes zip files.
const TAR = "C:/Windows/System32/tar.exe";
const ZIP_PS = `param($dir, $out, $mode)
Add-Type -AssemblyName System.IO.Compression.FileSystem
if ($mode -eq 'pack') { [IO.Compression.ZipFile]::CreateFromDirectory($dir, $out) } else { [IO.Compression.ZipFile]::ExtractToDirectory($out, $dir) }
`;

/** Packs a folder's contents into a zip at `out` (replacing one). Throws with the reason it couldn't. */
export async function zipFolder(dir, out) {
  await exec("rm", ["-f", out]);
  if (!IS_WINDOWS) {
    const r = await exec("sh", ["-c", 'cd "$1" && zip -qr "$2" .', "sh", dir, out]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "Couldn't write the zip.");
    return;
  }
  let r = await exec(TAR, ["-a", "-c", "-f", out, "-C", dir, "."]).catch(() => ({ code: 1, stderr: "" }));
  if (r.code !== 0) { await exec("rm", ["-f", out]); r = await powershell("zip", ZIP_PS, [dir, out, "pack"]); }
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "").trim() || "Couldn't write the zip.");
}

/** Unpacks a zip into `dir`. Returns false when it couldn't be opened. */
export async function unzipTo(zip, dir) {
  await exec("mkdir", ["-p", dir]);
  if (!IS_WINDOWS) return (await exec("unzip", ["-qo", zip, "-d", dir])).code === 0;
  const r = await exec(TAR, ["-x", "-f", zip, "-C", dir]).catch(() => ({ code: 1 }));
  if (r.code === 0) return true;
  return (await powershell("unzip", ZIP_PS, [dir, zip, "unpack"])).code === 0;
}

// Making bots: from the New bot dialog, a template, another bot's proposal, a package another
// Herdr made, or what a bot in another app wrote out for the move. Also a bot's own picture.

import { exec, find, platform, powershell, IS_WINDOWS } from "./win.js";
import { home, appHome, readTextFile, writeTextFile } from "herdr";
import { put, saveMeta, isoNow, removedDir } from "./store.js";
import { newRights } from "./rights.js";
import { root, slugify, soulStarter, MEMORY_STARTER } from "./bot.js";

// The first of base, base-2, base-3… that was never a bot's: no folder under the bots root, whatever
// is in it, no run state and nothing in bots-removed by that name (run state and old chats go by the
// folder's name). `mkdir` without -p is the claim, so two windows never get the same one, and it
// comes before the history is looked at, so no bot can be put away under the name meanwhile.
const CLAIM = `mkdir -p "$1" || exit 2
s=$4 n=2
while [ "$n" -le 1000 ]; do
  if mkdir "$1/$s" 2>/dev/null; then
    used=
    [ -e "$2/$s" ] && used=1
    for f in "$3/$s"-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-*; do [ -e "$f" ] && used=1; done
    [ -z "$used" ] && { printf %s "$s"; exit 0; }
    rmdir "$1/$s" || exit 2
  else
    [ -e "$1/$s" ] || [ -L "$1/$s" ] || exit 2
  fi
  s=$4-$n n=$((n+1))
done
exit 2`;

/** Makes a new bot's folder, empty, and returns its name (the slug). */
async function claimFolder(name) {
  const r = await exec("sh", ["-c", CLAIM, "sh", root(home()), `${home()}/.herdr/bots-state`, removedDir(), slugify(name)]);
  if (r.code !== 0 || !r.stdout.trim()) throw new Error(`Couldn't make the bot's folder${r.stderr.trim() ? `: ${r.stderr.trim()}` : "."}`);
  return r.stdout.trim();
}
// A bot that couldn't be made leaves nothing: its folder was made for it just now.
async function filling(slug, fill) {
  try { return await fill(); }
  catch (e) { await exec("rm", ["-rf", "--", `${root(home())}/${slug}`]); throw e; }
}
/** The names no new bot's folder can have: folders there are, and those of bots there were. */
export async function takenFolders() {
  const r = await exec("sh", ["-c", 'for d in "$1" "$2"; do ls "$d" 2>/dev/null; done; echo ::; ls "$3" 2>/dev/null; true', "sh", root(home()), `${home()}/.herdr/bots-state`, removedDir()]);
  const [there, removed = ""] = r.stdout.split("::").map((part) => part.split("\n").map((n) => n.trim()).filter(Boolean));
  return new Set([...there, ...removed.map((n) => /^(.+)-\d{4}-\d\d-\d\d-/.exec(n)?.[1]).filter(Boolean)]);
}
/** The folder a new bot of this name would get, as far as `taken` goes (claimFolder decides). */
export function folderFor(name, taken) {
  const base = slugify(name);
  let slug = base;
  for (let n = 2; taken?.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}
// A new bot's own files are only ever made: it is refused if one is there.
const make = (path, text) => writeTextFile(path, text, null);

/** What the owner pastes into a bot in another app, so it writes out its setup for the move (Orca's words). */
export const EXPORT_PROMPT = "I'm moving to another assistant and need a complete copy of your setup. Don't change, pause or delete anything. If you keep your setup in files (persona or soul, memory, user notes, skills, routines), save copies of those files, unchanged, into a folder in my Downloads called <your name>-export, then list what you saved. Write out in full in your reply anything that isn't in a file. Never include passwords, API keys, tokens or cookies.";
/** "sage-export" (what that prompt asks for) is "Sage". */
export function nameFromExport(path) {
  const id = String(path).replace(/\/+$/, "").split("/").pop().replace(/[-_ ]export$/i, "").replace(/[_-]+/g, " ").trim();
  return id ? id[0].toUpperCase() + id.slice(1) : "";
}

/**
 * Makes a bot's folder. spec: { name, about, agent, model?, effort?, permission?, mascot, color, outfit?, picture?,
 * template?, skills? (the template's skills to install), templates? (templates.json), kick? (words added to its
 * first message), files?: [{ path, text }], copy?: { from, to } }. Returns its slug. It greets when first shown.
 */
export async function createBot(spec, bots) {
  const name = String(spec.name ?? "").trim();
  if (!name) throw new Error("Add a name");
  if (bots.some((b) => b.name.toLowerCase() === name.toLowerCase())) throw new Error("Another bot already has that name.");
  const slug = await claimFolder(name), dir = `${root(home())}/${slug}`;
  return filling(slug, async () => {
    await exec("mkdir", ["-p", `${dir}/memory`, `${dir}/items`, `${dir}/automations`, `${dir}/outbox`, `${dir}/workers`, `${dir}/requests`, `${dir}/.claude/skills`]);
    const tp = spec.template ?? null;
    const meta = { name, agent: spec.agent || "claude", ...(spec.model ? { model: spec.model } : {}), ...(spec.effort ? { effort: spec.effort } : {}),
      ...(spec.permission ? { permission: spec.permission } : {}), avatar: spec.picture ? "image" : `mascot:${spec.mascot}`, color: spec.color,
      ...(spec.outfit ? { outfit: spec.outfit } : {}), ...(spec.picture ? { picture: spec.picture } : {}), created: new Date().toISOString(), first: true,
      ...(tp ? { template: tp.id } : {}), ...(spec.kick ? { kick: spec.kick } : {}) };
    await make(`${dir}/SOUL.md`, soulStarter(name, spec.about));
    await make(`${dir}/MEMORY.md`, MEMORY_STARTER);
    if (tp) {
      // A template brings its skills (the ones left switched on), and its schedules turned off.
      for (const skill of spec.skills ?? tp.skills ?? []) if (spec.templates?.skills?.[skill]) {
        await exec("mkdir", ["-p", `${dir}/.claude/skills/${skill}`]);
        await put(`${dir}/.claude/skills/${skill}/SKILL.md`, spec.templates.skills[skill]);
      }
      for (const s of tp.schedules ?? []) await put(`${dir}/automations/${slugify(`${tp.id}-${s.id}`)}.json`,
        JSON.stringify({ name: `${tp.name}: ${s.what}`, cron: s.rrule, prompt: s.prompt, enabled: false }, null, 2) + "\n");
    }
    for (const f of spec.files ?? []) { await exec("mkdir", ["-p", `${dir}/${f.path}`.replace(/\/[^/]+$/, "")]); await put(`${dir}/${f.path}`, f.text); }
    if (spec.copy) {
      await exec("mkdir", ["-p", `${dir}/${spec.copy.to}`]);
      const r = await exec("cp", ["-R", `${spec.copy.from}/.`, `${dir}/${spec.copy.to}/`], { timeout: 5 * 60000 });
      if (r.code !== 0) throw new Error(`Couldn't copy the old bot's files: ${r.stderr.trim() || "cp failed"}`);
    }
    if (spec.picture) await exec("cp", [`${appHome()}/${spec.picture}`, `${dir}/avatar.png`]);
    await newRights(slug, meta); // what it may do is kept by the app; bot.json only shows it
    await make(`${dir}/bot.json`, JSON.stringify(meta, null, 2) + "\n");
    return slug;
  });
}

// Not Expand-Archive: with a short 8.3 name in the path (RUNNER~1) PowerShell 5.1 can refuse its own files.
const EXTRACT = "Add-Type -AssemblyName System.IO.Compression.FileSystem\n[IO.Compression.ZipFile]::ExtractToDirectory($args[0], $args[1])";

// Git for Windows may lack unzip, and so may a small Linux.
async function unpack(zip, dir) {
  const slow = { timeout: 5 * 60000 };
  let r = await exec("unzip", ["-qo", zip, "-d", dir], slow);
  if (r.code === 127) {
    r = IS_WINDOWS ? await powershell("unzip", EXTRACT, [zip, dir], slow)
      : await exec("sh", ["-c", 'command -v python3 >/dev/null 2>&1 || { echo "Install unzip to import a zip." >&2; exit 2; }; python3 -I -m zipfile -e "$1" "$2"', "sh", zip, dir], slow);
  }
  if (r.code !== 0) {
    await exec("rm", ["-rf", dir]);
    const said = (r.stderr || r.stdout).trim().replace(/\s+/g, " ").slice(0, 300);
    throw new Error(r.code === 2 && said.includes("Install unzip") ? "Install unzip to import a zip." : `That zip couldn't be opened${said ? `: ${said}` : "."}`);
  }
}

/**
 * Makes a bot from a package (work.js `exportBot`: a zip, or the folder it unpacks to): its soul, picture,
 * skills, topic files and schedules, the schedules turned off. Returns its slug.
 */
export async function importPackage(path, bots) {
  let dir = path;
  if (/\.zip$/i.test(path)) {
    dir = `${home()}/.herdr/bots-state/.import-${Date.now()}`;
    await exec("mkdir", ["-p", dir]);
    await unpack(path, dir);
  }
  let manifest = null;
  try { manifest = JSON.parse((await readTextFile(`${dir}/manifest.json`)) ?? "null"); } catch {}
  // A whole bot folder (an older export, or one copied by hand) is taken as it is.
  let old = null;
  try { old = JSON.parse((await readTextFile(`${dir}/bot.json`)) ?? "null"); } catch {}
  if (!manifest && !old && (await readTextFile(`${dir}/SOUL.md`)) == null) throw new Error("That is not a bot: it has no manifest.json, bot.json or SOUL.md.");
  const from = manifest ?? old ?? {};
  let name = String(from.name ?? "").trim() || nameFromExport(path.replace(/\.zip$/i, "").replace(/-bot$/, "")) || "Imported bot";
  const plain = name;
  for (let n = 2; bots.some((b) => b.name.toLowerCase() === name.toLowerCase()); n++) name = `${plain} ${n}`;
  const slug = await claimFolder(name), home_ = `${root(home())}/${slug}`;
  return filling(slug, async () => {
    await exec("mkdir", ["-p", `${home_}/memory`, `${home_}/items`, `${home_}/automations`, `${home_}/outbox`, `${home_}/workers`, `${home_}/requests`, `${home_}/.claude/skills`]);
    const copied = await exec("sh", ["-c", `cd "$1" || exit 1; cp SOUL.md "$2/" 2>/dev/null; cp avatar.png "$2/" 2>/dev/null
[ -d skills ] && cp -R skills/. "$2/.claude/skills/"; [ -d .claude/skills ] && cp -R .claude/skills/. "$2/.claude/skills/"
  for f in memory/*.md; do [ -f "$f" ] && cp "$f" "$2/memory/"; done; [ -f MEMORY.md ] && cp MEMORY.md "$2/"; true`, "sh", dir, home_], { timeout: 5 * 60000 });
    if (copied.code !== 0) throw new Error(`Couldn't copy the package: ${copied.stderr.trim() || "cp failed"}`);
    if ((await readTextFile(`${home_}/SOUL.md`)) == null) await make(`${home_}/SOUL.md`, soulStarter(name, from.purpose ?? ""));
    if ((await readTextFile(`${home_}/MEMORY.md`)) == null) await make(`${home_}/MEMORY.md`, MEMORY_STARTER);
    for (const s of manifest?.schedules ?? []) if (s?.name && s?.cron) await put(`${home_}/automations/${slugify(s.name)}.json`,
      JSON.stringify({ name: s.name, cron: s.cron, prompt: String(s.prompt ?? ""), ...(s.runs_in ? { runs_in: s.runs_in } : {}), ...(s.react ? { react: true } : {}), enabled: false }, null, 2) + "\n");
    let picture = null;
    if ((await exec("test", ["-f", `${home_}/avatar.png`])).code === 0) { try { picture = await makePicture(`${home_}/avatar.png`, slug); } catch {} }
    await newRights(slug, { agent: from.agent || "claude" });
    await make(`${home_}/bot.json`, JSON.stringify({ name, agent: from.agent || "claude", avatar: picture ? "image" : from.avatar ?? "mascot:A1", color: from.color ?? "#b3dbf4",
      ...(from.outfit ? { outfit: from.outfit } : {}), ...(picture ? { picture } : {}), created: new Date().toISOString(), first: true,
      kick: "You were brought over from a package: your soul, skills and notes came with you, and your schedules arrived turned off. In your first reply, say in one line what you are for, then ask whether to turn each schedule on.", imported: isoNow() }, null, 2) + "\n");
    if (dir !== path) await exec("rm", ["-rf", dir]);
    return slug;
  });
}

/**
 * Makes a bot to take over one from another app, from the folder that bot wrote out (`EXPORT_PROMPT`)
 * and, when there is one, what it replied. The new bot's first turn reads those files itself.
 */
export async function importExport(folder, reply, name, bots) {
  if ((await exec("test", ["-d", folder])).code !== 0) throw new Error("Choose the folder the old bot made.");
  const files = [];
  if (String(reply ?? "").trim()) files.push({ path: "import/old-bot-reply.md", text: `${String(reply).trim()}\n` });
  const kick = `Your owner made you to take over "${name}" from another app. Its files are in import/ in your home${files.length ? ", and what it wrote back is in import/old-bot-reply.md" : ""}. `
    + "Bring it over instead of the usual setup: read every file there; write your SOUL.md from its persona and rules, and your MEMORY.md from what it remembered (one dated fact per line; leave out anything that looks like a password, key or token); "
    + "make an automation, turned off, for each routine it ran; copy each skill into .claude/skills/<name>/SKILL.md. Then tell your owner, in a short list, what you brought over, what you left out and why, and what they should check before turning anything on.";
  return createBot({ name, about: `Taking over from "${name}" in another app. (Being set up from its files.)`, agent: "claude", mascot: "A1", color: "#b3dbf4", kick, files, copy: { from: folder, to: "import" } }, bots);
}

// ---- a bot's own picture ----

/**
 * Checks an image and makes a bot's picture of it: a square from its center, as a 512 px PNG
 * (Orca's rules: PNG, JPEG, WebP, GIF, AVIF or ICNS, up to 10 MB, at least 128 px). Returns its
 * path under the app's folder, which is what ui.js `picture` draws. `key`: a word for its file name.
 */
export async function makePicture(file, key) {
  const ext = String(file).toLowerCase().split(".").pop();
  if (!["png", "jpg", "jpeg", "webp", "gif", "avif", "icns"].includes(ext)) throw new Error("Herdr can't read that image. Try PNG or JPEG.");
  const size = Number((await exec("sh", ["-c", 'stat -c %s "$1" 2>/dev/null || stat -f %z "$1"', "sh", file])).stdout.trim());
  if (size > 10 * 1024 * 1024) throw new Error("That image is over 10 MB.");
  const dir = `${appHome()}/bot-avatars`, name = `${slugify(key)}-${Date.now()}.png`, out = `${dir}/${name}`;
  await exec("mkdir", ["-p", dir]);
  const os = await platform();
  await (os === "windows" ? squareWindows : os === "macos" ? squareMac : squareLinux)(file, out);
  return `bot-avatars/${name}`;
}

const UNREADABLE = "Herdr can't read that image. Try PNG or JPEG.";
const sized = (w, h) => {
  if (!w || !h) throw new Error(UNREADABLE);
  if (Math.min(w, h) < 128) throw new Error("Too small. Use an image at least 128 px.");
  return Math.min(w, h);
};
async function squareMac(file, out) {
  const dims = (await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file])).stdout;
  const side = sized(Number(/pixelWidth: (\d+)/.exec(dims)?.[1]), Number(/pixelHeight: (\d+)/.exec(dims)?.[1]));
  let r = await exec("sips", ["-s", "format", "png", "-c", String(side), String(side), file, "--out", out]);
  if (r.code === 0) r = await exec("sips", ["-z", "512", "512", out]);
  if (r.code !== 0) throw new Error(UNREADABLE);
}
// ImageMagick: 7 is `magick`, 6 is `convert` and `identify`. [0]: the first frame of a GIF.
async function squareLinux(file, out) {
  const magick = await find("magick"), convert = magick ?? (await find("convert")), identify = magick ?? (await find("identify"));
  if (!convert || !identify) throw new Error("Install ImageMagick to use your own picture.");
  const dims = await exec(identify, [...(magick ? ["identify"] : []), "-format", "%w %h", `${file}[0]`]);
  const [w, h] = dims.code === 0 ? dims.stdout.trim().split(/\s+/).map(Number) : [];
  const side = sized(w, h);
  const r = await exec(convert, [`${file}[0]`, "-gravity", "center", "-crop", `${side}x${side}+0+0`, "+repage", "-resize", "512x512", out]);
  if (r.code !== 0) throw new Error(UNREADABLE);
}
// System.Drawing reads PNG, JPEG and GIF.
async function squareWindows(file, out) {
  const r = await powershell("square", `Add-Type -AssemblyName System.Drawing
$i = [System.Drawing.Image]::FromFile($args[0])
$s = [Math]::Min($i.Width, $i.Height)
if ($s -lt 128) { 'small'; exit 0 }
$b = New-Object System.Drawing.Bitmap 512, 512
$g = [System.Drawing.Graphics]::FromImage($b)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.DrawImage($i, (New-Object System.Drawing.Rectangle 0, 0, 512, 512), [int](($i.Width - $s) / 2), [int](($i.Height - $s) / 2), $s, $s, [System.Drawing.GraphicsUnit]::Pixel)
$b.Save($args[1], [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $b.Dispose(); $i.Dispose()
'ok'`, [file, out]);
  if (r.stdout.trim() === "small") throw new Error("Too small. Use an image at least 128 px.");
  if (r.code !== 0 || r.stdout.trim() !== "ok") throw new Error(UNREADABLE);
}

// The person takes their time in a file window.
const CHOOSING = { timeout: 60 * 60000 };
// The system's own "choose a file" window. Returns the path, or null when cancelled.
async function choose(title, patterns, macType) {
  const os = await platform();
  let r;
  if (os === "macos") r = await exec("osascript", ["-e", `POSIX path of (choose file with prompt "${title}" of type {"${macType}"})`], CHOOSING);
  else if (os === "windows") {
    r = await powershell("choose", `Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.OpenFileDialog
$d.Title = $args[0]; $d.Filter = $args[1]
if ($d.ShowDialog() -ne 'OK') { exit 1 }
$d.FileName`, [title, `${title}|${patterns.join(";")}`], CHOOSING);
  } else {
    r = await exec("sh", ["-c", `if command -v zenity >/dev/null 2>&1; then zenity --file-selection --title="$1" --file-filter="$2"
elif command -v kdialog >/dev/null 2>&1; then kdialog --title "$1" --getopenfilename "$HOME" "$2"
else exit 127; fi`, "sh", title, patterns.join(" ")], CHOOSING);
    if (r.code === 127) throw new Error("Install zenity or kdialog to choose files, or drop the file here.");
  }
  // 1: closed or cancelled (macOS says "User canceled").
  if (r.code !== 0 && r.code !== 1) throw new Error(r.stderr.trim() || "Couldn't open the file window.");
  const path = r.code === 0 ? r.stdout.trim() : "";
  return (os === "windows" ? path.replace(/\\/g, "/") : path) || null;
}
/** The system's own "choose a file" window, for a picture. Returns its path, or null when cancelled. */
export const chooseImage = () => choose("Choose a picture", ["*.png", "*.jpg", "*.jpeg", "*.webp", "*.gif"], "public.image");
/** The same, for a bot package. */
export const chooseZip = () => choose("Choose a bot package", ["*.zip"], "public.zip-archive");

/** An image on the clipboard, saved as a PNG and returned as a path (null when there is none). */
export async function clipboardImage() {
  const out = `${home()}/.herdr/bots-state/.paste-${Date.now()}.png`;
  await exec("mkdir", ["-p", `${home()}/.herdr/bots-state`]);
  const os = await platform();
  let r;
  if (os === "macos") {
    r = await exec("osascript", ["-e", `set f to (open for access POSIX file "${out.replace(/["\\]/g, "\\$&")}" with write permission)`, "-e", "try", "-e", "write (the clipboard as «class PNGf») to f", "-e", "close access f",
      "-e", "on error", "-e", "close access f", "-e", 'error "no image"', "-e", "end try"]);
  } else if (os === "windows") {
    r = await powershell("paste", `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$i = [System.Windows.Forms.Clipboard]::GetImage()
if ($i -eq $null) { exit 1 }
$i.Save($args[0], [System.Drawing.Imaging.ImageFormat]::Png)`, [out]);
  } else {
    r = await exec("sh", ["-c", `if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-paste >/dev/null 2>&1; then wl-paste -t image/png > "$1" 2>/dev/null
elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard -t image/png -o > "$1" 2>/dev/null
else exit 127; fi; [ -s "$1" ]`, "sh", out]);
    if (r.code === 127) throw new Error("Install wl-clipboard or xclip to paste pictures.");
  }
  if (r.code !== 0) { await exec("rm", ["-f", out]); return null; }
  return out;
}

/** Gives a bot its owner's own picture (a file's path), or takes it away again (null: back to its mascot). */
export async function setPicture(b, file) {
  if (!file) { await saveMeta(b, { avatar: `mascot:${String(b.mascotWas ?? "A1")}`, picture: null }); return; }
  const picture = await makePicture(file, b.slug);
  await exec("cp", [`${appHome()}/${picture}`, `${b.home}/avatar.png`]);
  const was = String(b.avatar ?? "").startsWith("mascot:") ? String(b.avatar).slice(7) : b.mascotWas;
  await saveMeta(b, { avatar: "image", picture, ...(was ? { mascotWas: was } : {}) });
}

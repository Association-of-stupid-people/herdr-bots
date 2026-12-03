// Making bots: from the New bot dialog, a template, another bot's proposal, a package another
// Herdr made, or what a bot in another app wrote out for the move. Also a bot's own picture.

import { exec, IS_WINDOWS } from "./win.js";
import { home, appHome, readTextFile } from "herdr";
import { put, saveMeta, isoNow } from "./store.js";
import { root, slugify, soulStarter, MEMORY_STARTER } from "./bot.js";

/** A folder name for a new bot that none of these bots has. */
export function freeSlug(name, bots) {
  const taken = new Set(bots.map((b) => b.slug)), base = slugify(name);
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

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
  const slug = freeSlug(name, bots), dir = `${root(home())}/${slug}`;
  await exec("mkdir", ["-p", `${dir}/memory`, `${dir}/items`, `${dir}/automations`, `${dir}/outbox`, `${dir}/workers`, `${dir}/requests`, `${dir}/.claude/skills`]);
  const tp = spec.template ?? null;
  const meta = { name, agent: spec.agent || "claude", ...(spec.model ? { model: spec.model } : {}), ...(spec.effort ? { effort: spec.effort } : {}),
    ...(spec.permission ? { permission: spec.permission } : {}), avatar: spec.picture ? "image" : `mascot:${spec.mascot}`, color: spec.color,
    ...(spec.outfit ? { outfit: spec.outfit } : {}), ...(spec.picture ? { picture: spec.picture } : {}), created: new Date().toISOString(), first: true,
    ...(tp ? { template: tp.id } : {}), ...(spec.kick ? { kick: spec.kick } : {}) };
  await put(`${dir}/SOUL.md`, soulStarter(name, spec.about));
  await put(`${dir}/MEMORY.md`, MEMORY_STARTER);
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
  if (spec.copy) { await exec("mkdir", ["-p", `${dir}/${spec.copy.to}`]); await exec("cp", ["-R", `${spec.copy.from}/.`, `${dir}/${spec.copy.to}/`]); }
  if (spec.picture) await exec("cp", [`${appHome()}/${spec.picture}`, `${dir}/avatar.png`]);
  await put(`${dir}/bot.json`, JSON.stringify(meta, null, 2) + "\n");
  return slug;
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
    const r = await exec("unzip", ["-qo", path, "-d", dir]);
    if (r.code !== 0) throw new Error("That zip couldn't be opened.");
  }
  let manifest = null;
  try { manifest = JSON.parse((await readTextFile(`${dir}/manifest.json`)) ?? "null"); } catch {}
  // A whole bot folder (an older export, or one copied by hand) is taken as it is.
  let old = null;
  try { old = JSON.parse((await readTextFile(`${dir}/bot.json`)) ?? "null"); } catch {}
  if (!manifest && !old && (await readTextFile(`${dir}/SOUL.md`)) == null) throw new Error("That is not a bot: it has no manifest.json, bot.json or SOUL.md.");
  const from = manifest ?? old ?? {};
  let name = String(from.name ?? "").trim() || nameFromExport(path.replace(/\.zip$/i, "").replace(/-bot$/, "")) || "Imported bot";
  for (let n = 2; bots.some((b) => b.name.toLowerCase() === name.toLowerCase()); n++) name = `${String(from.name ?? "Imported bot").trim()} ${n}`;
  const slug = freeSlug(name, bots), home_ = `${root(home())}/${slug}`;
  await exec("mkdir", ["-p", `${home_}/memory`, `${home_}/items`, `${home_}/automations`, `${home_}/outbox`, `${home_}/workers`, `${home_}/requests`, `${home_}/.claude/skills`]);
  await exec("sh", ["-c", `cd "$1"; cp SOUL.md "$2/" 2>/dev/null; cp avatar.png "$2/" 2>/dev/null
[ -d skills ] && cp -R skills/. "$2/.claude/skills/"; [ -d .claude/skills ] && cp -R .claude/skills/. "$2/.claude/skills/"
for f in memory/*.md; do [ -f "$f" ] && cp "$f" "$2/memory/"; done; [ -f MEMORY.md ] && cp MEMORY.md "$2/"; true`, "sh", dir, home_]);
  if ((await readTextFile(`${home_}/SOUL.md`)) == null) await put(`${home_}/SOUL.md`, soulStarter(name, from.purpose ?? ""));
  if ((await readTextFile(`${home_}/MEMORY.md`)) == null) await put(`${home_}/MEMORY.md`, MEMORY_STARTER);
  for (const s of manifest?.schedules ?? []) if (s?.name && s?.cron) await put(`${home_}/automations/${slugify(s.name)}.json`,
    JSON.stringify({ name: s.name, cron: s.cron, prompt: String(s.prompt ?? ""), ...(s.runs_in ? { runs_in: s.runs_in } : {}), ...(s.react ? { react: true } : {}), enabled: false }, null, 2) + "\n");
  let picture = null;
  if ((await exec("test", ["-f", `${home_}/avatar.png`])).code === 0) { try { picture = await makePicture(`${home_}/avatar.png`, slug); } catch {} }
  await put(`${home_}/bot.json`, JSON.stringify({ name, agent: from.agent || "claude", avatar: picture ? "image" : from.avatar ?? "mascot:A1", color: from.color ?? "#b3dbf4",
    ...(from.outfit ? { outfit: from.outfit } : {}), ...(picture ? { picture } : {}), created: new Date().toISOString(), first: true,
    kick: "You were brought over from a package: your soul, skills and notes came with you, and your schedules arrived turned off. In your first reply, say in one line what you are for, then ask whether to turn each schedule on.", imported: isoNow() }, null, 2) + "\n");
  if (dir !== path) await exec("rm", ["-rf", dir]);
  return slug;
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
  const size = Number((await exec("sh", ["-c", 'stat -f %z "$1" 2>/dev/null || stat -c %s "$1"', "sh", file])).stdout.trim());
  if (size > 10 * 1024 * 1024) throw new Error("That image is over 10 MB.");
  const dims = (await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file])).stdout;
  const w = Number(/pixelWidth: (\d+)/.exec(dims)?.[1]), h = Number(/pixelHeight: (\d+)/.exec(dims)?.[1]);
  if (!w || !h) throw new Error("Herdr can't read that image. Try PNG or JPEG.");
  if (Math.min(w, h) < 128) throw new Error("Too small. Use an image at least 128 px.");
  const dir = `${appHome()}/bot-avatars`, name = `${slugify(key)}-${Date.now()}.png`, side = Math.min(w, h);
  await exec("mkdir", ["-p", dir]);
  let r = await exec("sips", ["-s", "format", "png", "-c", String(side), String(side), file, "--out", `${dir}/${name}`]);
  if (r.code === 0) r = await exec("sips", ["-Z", "512", `${dir}/${name}`]);
  if (r.code !== 0) throw new Error("Herdr can't read that image. Try PNG or JPEG.");
  return `bot-avatars/${name}`;
}

/** The system's own "choose a file" window, for a picture. Returns its path, or null when cancelled. */
export async function chooseImage() {
  const r = await exec("osascript", ["-e", 'POSIX path of (choose file with prompt "Choose a picture" of type {"public.image"})']);
  return r.code === 0 ? r.stdout.trim() || null : null;
}
/** The same, for a bot package. */
export async function chooseZip() {
  const r = await exec("osascript", ["-e", 'POSIX path of (choose file with prompt "Choose a bot package" of type {"public.zip-archive"})']);
  return r.code === 0 ? r.stdout.trim() || null : null;
}
/** An image on the clipboard, saved as a PNG and returned as a path (null when there is none). macOS: osascript; Windows: PowerShell (System.Windows.Forms.Clipboard). */
export async function clipboardImage() {
  const out = `${home()}/.herdr/bots-state/.paste-${Date.now()}.png`;
  await exec("mkdir", ["-p", `${home()}/.herdr/bots-state`]);
  const r = IS_WINDOWS
    ? await exec("powershell", ["-NoProfile", "-STA", "-NonInteractive", "-Command",
      `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $i = [System.Windows.Forms.Clipboard]::GetImage(); if (-not $i) { exit 3 }; $i.Save('${out.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`])
    : await exec("osascript", ["-e", `set f to (open for access POSIX file "${out}" with write permission)`, "-e", "try", "-e", "write (the clipboard as «class PNGf») to f", "-e", "close access f",
      "-e", "on error", "-e", "close access f", "-e", 'error "no image"', "-e", "end try"]);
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

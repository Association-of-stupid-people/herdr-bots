// Making bots: from the New bot dialog, a template, another bot's proposal, a package another
// Herdr made, or a bot from another app (the folder it wrote out, or the one the app keeps). Also
// a bot's own picture. bot.json fields written here: `first` (nothing said to it yet), `template`
// (a template's id), `kick` (words added to its first message, kept as `kickWas` once sent so
// Try again can send it again), `importedFrom` ({ app, path, agent?, files?, name, reply? }: where an
// imported bot came from, to find it on a re-import).

import { exec } from "./win.js";
import { home, appHome, readTextFile, pickFiles } from "herdr";
import { put, saveMeta, isoNow, agentOf } from "./store.js";
import { root, slugify, soulStarter, MEMORY_STARTER, kickoff } from "./bot.js";
import { fileSize, squarePng, clipboardPng, unzipTo, PictureError } from "./imaging.js";
import { IMPORT_APPS } from "./importsrc.js";

/** A folder name for a new bot that none of these bots has. */
export function freeSlug(name, bots) {
  const taken = new Set(bots.map((b) => b.slug)), base = slugify(name);
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

/** The name, or "Name 2", "Name 3"... when a bot already has it (Orca: freeBotName). */
export function freeName(name, bots) {
  const used = new Set(bots.map((b) => b.name.trim().toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) { const c = `${name.slice(0, 64 - ` ${n}`.length)} ${n}`; if (!used.has(c.toLowerCase())) return c; }
}

/** What the owner pastes into a bot in another app, so it writes out its setup for the move (Orca's words). */
export const EXPORT_PROMPT = "I'm moving to another assistant and need a complete copy of your setup. Don't change, pause or delete anything. If you keep your setup in files (persona or soul, memory, user notes, skills, routines), save copies of those files, unchanged, into a folder in my Downloads called <your name>-export, then list what you saved. Write out in full in your reply anything that isn't in a file. Never include passwords, API keys, tokens or cookies.";
/** "sage-export" (what that prompt asks for) is "Sage". */
export function nameFromExport(path) {
  const id = String(path).replace(/[\\/]+$/, "").split(/[\\/]/).pop().replace(/[-_ ]export$/i, "").replace(/[_-]+/g, " ").trim();
  return id ? id[0].toUpperCase() + id.slice(1) : "";
}

/** A bot's first message: Herdr's first-run rules for its template, then what its maker added (an import's brief). */
export const firstMessage = (b, tp) => `${kickoff(tp)}${b.kick ?? b.kickWas ? `\n\n${b.kick ?? b.kickWas}` : ""}`;

const HOME_DIRS = (dir) => ["memory", "items", "automations", "outbox", "workers", "requests", ".claude/skills"].map((d) => `${dir}/${d}`);

/**
 * Makes a bot's folder. spec: { name, about, agent, model?, effort?, permission?, mascot, color, outfit?, picture?,
 * template?, skills? (the template's skills to install), templates? (templates.json), kick? (words added to its
 * first message), files?: [{ path, text }], copy?: { from, to }, readable?: { from, to } (the text files of a
 * folder, no secrets), meta? (more bot.json fields) }. Returns its slug. It greets when first shown.
 */
export async function createBot(spec, bots) {
  const name = String(spec.name ?? "").trim();
  if (!name) throw new Error("Add a name");
  if (bots.some((b) => b.name.toLowerCase() === name.toLowerCase())) throw new Error("Another bot already has that name.");
  const slug = freeSlug(name, bots), dir = `${root(home())}/${slug}`;
  await exec("mkdir", ["-p", ...HOME_DIRS(dir)]);
  const tp = spec.template ?? null;
  const meta = { name, agent: spec.agent || "claude", ...(spec.model ? { model: spec.model } : {}), ...(spec.effort ? { effort: spec.effort } : {}),
    ...(spec.permission ? { permission: spec.permission } : {}), avatar: spec.picture ? "image" : `mascot:${spec.mascot}`, color: spec.color,
    ...(spec.outfit ? { outfit: spec.outfit } : {}), ...(spec.picture ? { picture: spec.picture, mascotWas: spec.mascot } : {}), created: new Date().toISOString(), first: true,
    ...(tp ? { template: tp.id } : {}), ...(spec.kick ? { kick: spec.kick } : {}), ...(spec.meta ?? {}) };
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
  if (spec.readable) await copyReadable(spec.readable.from, `${dir}/${spec.readable.to}`);
  if (spec.picture) await exec("cp", [`${appHome()}/${spec.picture}`, `${dir}/avatar.png`]);
  await put(`${dir}/bot.json`, JSON.stringify(meta, null, 2) + "\n");
  return slug;
}

/** Copies a folder's text files (md, txt, json, yaml, toml, under 1 MB) into `to`, never what looks like a key, token or login. */
async function copyReadable(from, to) {
  await exec("mkdir", ["-p", to]);
  await exec("sh", ["-c", `cd "$1" || exit 1
find . -maxdepth 6 \\( -name node_modules -o -name .git -o -name __pycache__ -o -name .venv -o -name venv -o -name cache -o -name logs -o -name sessions \\) -prune -o -type f \\( -name '*.md' -o -name '*.txt' -o -name '*.json' -o -name '*.yaml' -o -name '*.yml' -o -name '*.toml' \\) -size -1024k ! -iname '.env*' ! -iname '*secret*' ! -iname '*token*' ! -iname '*credential*' ! -iname 'auth*' ! -iname '*.key' ! -iname 'config.yaml' ! -iname 'config.json' -print0 | tar -cf - --null -T - | tar -xf - -C "$2"; true`, "sh", from, to]);
}

/**
 * Makes a bot from a package (work.js `exportBot`: a zip, or the folder it unpacks to): its soul, picture,
 * skills, topic files and schedules, the schedules turned off. Returns its slug.
 */
export async function importPackage(path, bots) {
  let dir = path;
  if (/\.zip$/i.test(path)) {
    dir = `${home()}/.herdr/bots-state/.import-${Date.now()}`;
    if (!(await unzipTo(path, dir))) throw new Error("That zip couldn't be opened.");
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
  await exec("mkdir", ["-p", ...HOME_DIRS(home_)]);
  const copied = await exec("sh", ["-c", `cd "$1" || exit 1; cp SOUL.md "$2/" 2>/dev/null; cp avatar.png "$2/" 2>/dev/null
[ -d skills ] && cp -R skills/. "$2/.claude/skills/"; [ -d .claude/skills ] && cp -R .claude/skills/. "$2/.claude/skills/"
for f in memory/*.md; do [ -f "$f" ] && cp "$f" "$2/memory/"; done; [ -f MEMORY.md ] && cp MEMORY.md "$2/"; true`, "sh", dir, home_]);
  if (copied.code !== 0) { await exec("rm", ["-rf", home_]); throw new Error("That package couldn't be read."); }
  if ((await readTextFile(`${home_}/SOUL.md`)) == null) await put(`${home_}/SOUL.md`, soulStarter(name, from.purpose ?? ""));
  if ((await readTextFile(`${home_}/MEMORY.md`)) == null) await put(`${home_}/MEMORY.md`, MEMORY_STARTER);
  for (const s of manifest?.schedules ?? []) if (s?.name && s?.cron) await put(`${home_}/automations/${slugify(s.name)}.json`,
    JSON.stringify({ name: s.name, cron: s.cron, prompt: String(s.prompt ?? ""), ...(s.runs_in ? { runs_in: s.runs_in } : {}), ...(s.react ? { react: true } : {}), enabled: false }, null, 2) + "\n");
  let picture = null;
  if ((await exec("test", ["-f", `${home_}/avatar.png`])).code === 0) { try { picture = await makePicture(`${home_}/avatar.png`, slug); } catch {} }
  // A package is not trusted: only these shapes of agent, picture, color and outfit are taken from it.
  const mascot = /^mascot:[A-Za-z0-9_-]{1,16}$/.test(String(from.avatar)) ? from.avatar : "mascot:A1";
  const color = /^#[0-9a-f]{6}$/i.test(String(from.color)) ? from.color : "#b3dbf4";
  const outfit = /^[A-Za-z0-9_-]{1,32}$/.test(String(from.outfit)) ? from.outfit : "";
  await put(`${home_}/bot.json`, JSON.stringify({ name, agent: agentOf({ agent: from.agent }), avatar: picture ? "image" : mascot, color,
    ...(outfit ? { outfit } : {}), ...(picture ? { picture } : {}), created: new Date().toISOString(), first: true,
    kick: "You were brought over from a package: your soul, skills and notes came with you, and your schedules arrived turned off. In your first reply, say in one line what you are for, then ask whether to turn each schedule on.", imported: isoNow() }, null, 2) + "\n");
  if (dir !== path) await exec("rm", ["-rf", dir]);
  return slug;
}

const BRING_OVER = "Bring it over instead of the usual setup: read every file there; write your SOUL.md from its persona and rules, and your MEMORY.md from what it remembered (one dated fact per line; leave out anything that looks like a password, key or token); "
  + "make an automation, turned off, for each routine it ran; copy each skill into .claude/skills/<name>/SKILL.md. Then tell your owner, in a short list, what you brought over, what you left out and why, and what they should check before turning anything on.";

/**
 * Makes a bot to take over one from another app. `from`: { app: "export", folder, files?, reply? } (the folder that bot
 * wrote out for `EXPORT_PROMPT`, files dropped besides it, and what it replied) or
 * { app: "openclaw" | "hermes" | "openbot", path, agent, oldName } (a bot the app keeps here).
 * `look`: { agent, model, effort, permission, mascot, color, outfit, picture } for the new bot.
 * The new bot's first turn reads those files itself.
 */
export async function importBot(from, name, look, bots) {
  const label = IMPORT_APPS[from.app] ?? "another app";
  const files = [], reply = String(from.reply ?? "").trim();
  if (reply) files.push({ path: "import/old-bot-reply.md", text: `${reply}\n` });
  let where;
  const spec = {};
  if (from.app === "export") {
    if ((await exec("test", ["-d", from.folder])).code !== 0) throw new Error("Choose the folder the old bot made.");
    spec.copy = { from: from.folder, to: "import" };
    where = `Its files are in import/ in your home${reply ? ", and what it wrote back is in import/old-bot-reply.md" : ""}. `;
  } else {
    if ((await exec("test", ["-d", from.path])).code !== 0) throw new Error(`${from.oldName || "That bot"}'s folder isn't there any more.`);
    spec.readable = { from: from.path, to: "import" };
    where = `It is ${from.agent ? `"${from.agent}" ` : ""}in ${from.path.replace(home().replace(/\\/g, "/"), "~")}; its text files (without keys or logins) are copied to import/ in your home. `;
  }
  const extra = (from.files ?? []).filter(Boolean);
  const kick = `Your owner made you to take over "${from.oldName || name}" from ${label}. ${where}${extra.length ? `Files your owner added are in import/files/. ` : ""}${BRING_OVER}`;
  const slug = await createBot({ ...spec, name, about: `Taking over from "${from.oldName || name}" in ${label}. (Being set up from its files.)`, kick, files, ...look,
    meta: { importedFrom: { app: from.app, path: from.folder ?? from.path, ...(from.agent ? { agent: from.agent } : {}), ...(extra.length ? { files: extra } : {}), name: from.oldName || name, ...(reply ? { reply: true } : {}) } } }, bots);
  const dir = `${root(home())}/${slug}`;
  if (extra.length) { await exec("mkdir", ["-p", `${dir}/import/files`]); for (const f of extra) await exec("cp", ["-R", f, `${dir}/import/files/`]); }
  return slug;
}

/** The older entry point (the folder an old bot wrote out, and its reply): see `importBot`. */
export const importExport = (folder, reply, name, bots, look = {}) => importBot({ app: "export", folder, reply }, name, { mascot: "A1", color: "#b3dbf4", agent: "claude", ...look }, bots);

// ---- a bot's own picture ----

const PICTURE_ERRORS = { type: "Herdr can't read that image. Try PNG or JPEG.", small: "Too small. Use an image at least 128 px.", big: "That image is over 10 MB." };

/**
 * Checks an image and makes a bot's picture of it: a square from its center, as a 512 px PNG
 * (Orca's rules: PNG, JPEG, WebP, GIF, AVIF or ICNS, up to 10 MB, at least 128 px). Returns its
 * path under the app's folder, which is what ui.js `picture` draws. `key`: a word for its file name.
 */
export async function makePicture(file, key) {
  const ext = String(file).toLowerCase().split(".").pop();
  if (!["png", "jpg", "jpeg", "webp", "gif", "avif", "icns"].includes(ext)) throw new Error(PICTURE_ERRORS.type);
  if ((await fileSize(file)) > 10 * 1024 * 1024) throw new Error(PICTURE_ERRORS.big);
  const dir = `${appHome()}/bot-avatars`, name = `${slugify(key)}-${Date.now()}.png`;
  await exec("mkdir", ["-p", dir]);
  try { await squarePng(file, `${dir}/${name}`, 512); }
  catch (e) { throw new Error(PICTURE_ERRORS[e instanceof PictureError ? e.reason : "type"]); }
  return `bot-avatars/${name}`;
}

/** The system's own "choose a file" window, for a picture. Returns its path, or null when cancelled. */
export async function chooseImage() {
  return (await pickFiles({ prompt: "Choose a picture" }))?.[0] ?? null;
}
/** The same, for a bot package. */
export async function chooseZip() {
  const file = (await pickFiles({ prompt: "Choose a bot package" }))?.[0] ?? null;
  if (file && !/\.zip$/i.test(file)) throw new Error("Choose a .zip bot package.");
  return file;
}
/** An image on the clipboard, saved as a PNG and returned as a path (null when there is none). */
export const clipboardImage = clipboardPng;

/** Gives a bot its owner's own picture (a file's path), or takes it away again (null: back to its mascot). */
export async function setPicture(b, file) {
  if (!file) { await saveMeta(b, { avatar: `mascot:${String(b.mascotWas ?? "A1")}`, picture: null }); return; }
  const picture = await makePicture(file, b.slug);
  await exec("cp", [`${appHome()}/${picture}`, `${b.home}/avatar.png`]);
  const was = String(b.avatar ?? "").startsWith("mascot:") ? String(b.avatar).slice(7) : b.mascotWas;
  await saveMeta(b, { avatar: "image", picture, ...(was ? { mascotWas: was } : {}) });
}

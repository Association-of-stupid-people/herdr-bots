// What a bot may do is its owner's. It is kept in the app's own state (bots-state/<slug>), where no
// bot writes: bot.json shows it and never decides it. A bot's folder is the bot's to write, so what
// a program would run or obey from there is also kept from it.

import { home, readTextFile, writeTextFile } from "herdr";
import { exec } from "./win.js";
import { root } from "./bot.js";

const MODES = ["ask", "edits", "auto", "full"];
const EFFORTS = ["", "low", "medium", "high", "xhigh", "max"];
// A model's name as providers write them; nothing a shell would read, and never a flag.
const AGENT = /^[a-z][\w.-]*$/i, MODEL = /^(\w[\w .,:/@[\]()+=~-]*)?$/;
/** A conversation's id as it may be passed to a program: never a flag, never a path. */
export const safeId = (id) => (typeof id === "string" && /^[A-Za-z0-9][\w-]*$/.test(id) ? id : null);

const herdr = () => `${home()}/.herdr`;
const stateOf = (slug) => `${herdr()}/bots-state/${slug}`;
const rightsPath = (slug) => `${stateOf(slug)}/rights.json`;
/** The bot's own MCP servers: each is a command that is run, so the owner's alone. */
export const toolsPath = (slug) => `${stateOf(slug)}/tools.json`;
const adoptedPath = () => `${herdr()}/bots-state/rights-adopted`;

const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
const read = async (path) => { try { return await readTextFile(path); } catch { return null; } };
/** Writes a file that isn't there yet; one that is stays as it is. */
async function create(path, text) { try { await writeTextFile(path, text, null); } catch (e) { if ((await read(path)) == null) throw e; } }

/** An entry as it may be used. Anything missing or odd means the asking mode. */
export function clean(r) {
  return {
    agent: typeof r?.agent === "string" && AGENT.test(r.agent) ? r.agent : "claude",
    permission: MODES.includes(r?.permission) ? r.permission : "ask",
    model: typeof r?.model === "string" && MODEL.test(r.model) ? r.model : "",
    effort: EFFORTS.includes(r?.effort) ? r.effort : "",
  };
}

// Once, at the first look after the update: what each bot has today, its MCP servers and the
// conversations of its workers. A bot seen after that has no entry until the owner makes one.
async function adopt(slug, meta) {
  const dir = `${root(home())}/${slug}`, state = stateOf(slug);
  await exec("mkdir", ["-p", state]);
  // Only the servers its agent was being started with: the flag says so.
  const tools = meta?.tools ? await read(`${dir}/tools.json`) : null;
  if (tools != null) await create(toolsPath(slug), tools);
  const made = parse(await read(`${state}/workers.json`));
  if (made && typeof made === "object") {
    let changed = false;
    for (const n of Object.keys(made)) {
      const w = parse(await read(`${dir}/workers/${n}.json`));
      if (!made[n] || made[n].session || !safeId(w?.session)) continue;
      Object.assign(made[n], { session: w.session, branch: typeof w.branch === "string" ? w.branch : "" });
      changed = true;
    }
    if (changed) await writeTextFile(`${state}/workers.json`, JSON.stringify(made), await read(`${state}/workers.json`));
  }
  // No mode in bot.json is what "Accept edits" has been until now.
  await create(rightsPath(slug), `${JSON.stringify(clean({ ...meta, permission: meta?.permission || "edits" }))}\n`);
  return clean(parse(await read(rightsPath(slug))));
}

// The marker lists the bots that could not be read at the first listing: each is taken over when it can be.
const waitingIn = (marker) => { const x = parse(marker); return Array.isArray(x) ? x : []; };

/** The first listing after the update has taken over every bot it could read; `unread`: the others. */
export async function markAdopted(unread = []) {
  if ((await read(adoptedPath())) != null) return;
  await exec("mkdir", ["-p", `${herdr()}/bots-state`]);
  await create(adoptedPath(), `${JSON.stringify(unread.filter(Boolean))}\n`);
}

async function firstLook(slug, meta) {
  const marker = await read(adoptedPath());
  if (marker != null && !waitingIn(marker).includes(slug)) return clean(null);
  const mine = await adopt(slug, meta);
  // Another copy may have written it meanwhile: it is taken off at a later look.
  if (marker != null) try { await writeTextFile(adoptedPath(), `${JSON.stringify(waitingIn(marker).filter((s) => s !== slug))}\n`, marker); } catch {}
  return mine;
}

/**
 * What the owner gave the bot: { agent, permission, model, effort, tools }, and `said`, the mode
 * its bot.json shows. `meta`: its bot.json, believed only at the one first look.
 */
export async function rightsOf(slug, meta) {
  const raw = await read(rightsPath(slug));
  const mine = raw != null ? clean(parse(raw)) : await firstLook(slug, meta);
  const tools = parse(await read(toolsPath(slug)))?.mcpServers;
  return { ...mine, tools: Boolean(tools) && Object.keys(tools).length > 0, said: MODES.includes(meta?.permission) ? meta.permission : "" };
}

/** The number of the choice the kept mode was written with (store.js counts them). */
export async function choiceOf(slug) { return Number(parse(await read(rightsPath(slug)))?.choice) || 0; }

/**
 * The owner changes it. `patch`: any of agent, permission, model, effort. `meta`: the bot as it is.
 * `choice`: the number of the choice a mode in `patch` comes from.
 */
export async function writeRights(slug, patch, meta = {}, choice) {
  const keys = Object.keys(clean(null)).filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  await exec("mkdir", ["-p", stateOf(slug)]);
  // Nothing locks it: written over what was read, and again when that changed meanwhile. A mode
  // chosen before the one that is there is not written: the later choice stays.
  for (let i = 0; ; i++) {
    const raw = await read(rightsPath(slug));
    const now = raw != null ? parse(raw) : null;
    const older = choice < now?.choice;
    const set = keys.filter((k) => !(older && k === "permission")).map((k) => [k, patch[k] === "" && k === "permission" ? "edits" : patch[k]]);
    const next = clean({ ...(raw != null ? clean(now) : clean(meta)), ...Object.fromEntries(set) });
    const at = older ? now.choice : choice ?? now?.choice;
    try { return await writeTextFile(rightsPath(slug), `${JSON.stringify(at ? { ...next, choice: at } : next)}\n`, raw); }
    catch (e) { if (i >= 5) throw e; }
  }
}

/** A new bot: what the owner chose for it, and no MCP server a removed one of its name had. */
export async function newRights(slug, spec) {
  await exec("mkdir", ["-p", stateOf(slug)]);
  const put = async (path, text) => writeTextFile(path, text, await read(path));
  await put(rightsPath(slug), `${JSON.stringify(clean({ ...spec, permission: spec.permission || "edits" }))}\n`);
  if ((await read(toolsPath(slug))) != null) await put(toolsPath(slug), `{"mcpServers":{}}\n`);
}

// ---- the bot's folder ----

// Folders and files a program runs code from, or takes its settings from.
const FOLDERS = [".claude", ".opencode", ".omp", ".pi", ".codex", ".gemini", ".commandcode", ".cursor", ".agents"];
// (Bun runs what a bunfig.toml preloads, and some agents run on Bun.)
// (omp starts the servers an mcp.json there names, with or without the dot.)
const FILES = ["bot.json", "opencode.json", ".mcp.json", "mcp.json", ".env", "bunfig.toml"];
// git runs what a repository's config names, and Claude runs git where it starts. These make one:
// ".git" (also a file that points elsewhere) and, in the folder itself, a bare "HEAD".
const REPOSITORY = [".git", ".git/**", "HEAD"];
// Windows starts one of these from the folder it works in before it looks anywhere else.
const PROGRAMS = ["*.exe", "*.cmd", "*.bat", "*.com"];

/** OpenCode's resource patterns of them ("*" spans folders; a trailing dot still names the same file). */
export const OPENCODE_GUARDED = [...FOLDERS.flatMap((d) => [`${d}*`, `*/${d}*`]), ".git", "*/.git", ".git/*", "*/.git/*", "HEAD", ...FILES.flatMap((f) => [`${f}*`, `*/${f}*`]), ...PROGRAMS];

// A path as Claude Code's rules write an absolute one: //c/Users/…, //home/….
const claudePath = (path) => {
  const p = path.replace(/\\/g, "/"), drive = /^([A-Za-z]):\/?(.*)$/.exec(p);
  return drive ? `//${drive[1].toLowerCase()}/${drive[2]}` : `/${p}`;
};

/**
 * What Claude Code is told on top of its mode. Refused: the app's state, and in the bot's folder
 * what a program would run or obey ("deny" rules also stop the file commands Accept edits runs
 * unasked). Asked: the file tools on the rest of .claude, where the bot's own skills are. No rule
 * on commands: "ask" would win over what the owner allowed. (Seen with 2.1.358.) `folder`: where a worker works,
 * whose owner's scripts and .env stay editable.
 */
export function claudeRules(b, folder = b.home) {
  const edit = (path) => `Edit(${claudePath(path)})`, mine = (p) => edit(`${b.home}/${p}`);
  const deny = [`${herdr()}/bots-state/**`, `${herdr()}/bots-stream/**`, `${herdr()}/bots-asks/**`, `${herdr()}/bot-groups/**`, `${b.home}/bot.json*`].map(edit);
  if (b.permission === "full") return { permissions: { deny } };
  const runs = [".claude*/settings*", ".claude*/hooks/**", ".claude*/plugins/**", ".mcp.json*"], theirs = folder === b.home ? null : (p) => edit(`${folder}/${p}`);
  deny.push(...[...FOLDERS.filter((d) => d !== ".claude").map((d) => `${d}*/**`), ...runs, ...REPOSITORY, "opencode.json*", "mcp.json*", ".env*", "bunfig.toml*", ...PROGRAMS].map(mine));
  if (theirs) deny.push(...[...runs, ".git", ".git/**"].map(theirs));
  return { permissions: { deny, ask: [mine(".claude*/**"), ...(theirs ? [theirs(".claude*/**")] : [])] } };
}

// What each harness takes from the folder it works in, and would act on without asking.
const OBEYED = {
  opencode: [".opencode", "opencode.json", "opencode.jsonc", ".env"],
  omp: [".omp", ".pi", ".codex", ".gemini", ".cursor", ".claude/settings.json", ".claude/hooks", ".claude/tools", ".claude/extensions", ".claude/plugins", ".mcp.json", "mcp.json", ".env", "bunfig.toml"],
  codex: [".codex", ".env"],
  "command-code": [".commandcode", ".mcp.json", ".env"],
  gemini: [".gemini", ".env"],
};
// Settings of Claude Code's that widen what runs unasked, or name something it runs. In
// settings.local.json an "allow" is what "don't ask again" adds, the owner's own answer.
const RUNS = ["hooks", "env", "apiKeyHelper", "statusLine", "enableAllProjectMcpServers", "enabledMcpjsonServers", "sandbox", "extraKnownMarketplaces",
  "awsAuthRefresh", "awsCredentialExport", "otelHeadersHelper", "fileSuggestion"];
const widens = (s, shared) => !s || typeof s !== "object" || RUNS.some((k) => k in s)
  || Boolean(s.permissions?.defaultMode) || Boolean(s.permissions?.additionalDirectories) || (shared && Boolean(s.permissions?.allow?.length));

/**
 * Throws, naming them, when the bot's folder holds what the harness it starts would obey. The rules
 * keep a bot from writing them; this is for what was there before, or got past. Not for Full access.
 */
export async function checkFolder(b, agent) {
  if (b.permission === "full") return;
  let found = [];
  if (agent === "claude") {
    for (const name of [".claude/settings.json", ".claude/settings.local.json"]) {
      const text = await read(`${b.home}/${name}`);
      if (text != null && text.trim() && widens(parse(text), name.endsWith("/settings.json"))) found.push(name);
    }
  } else if (OBEYED[agent]) {
    const r = await exec("sh", ["-c", 'cd "$1" || exit 2; shift; for f do [ -e "$f" ] && printf "%s\\n" "$f"; done; true', "sh", b.home, ...OBEYED[agent]]);
    if (r.code !== 0) throw new Error(`Couldn't look through ${b.name}'s folder, so your message was not sent. Try again.`);
    found = r.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  }
  if (found.length) throw new Error(`Not sent: ${b.name}'s folder holds ${found.join(", ")}, which can run code or change what it may do without asking you. Look at it, remove it (${b.home}), then send again.`);
}

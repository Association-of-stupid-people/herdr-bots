// Bots on disk and their running chats.
//
// A bot runs on one of the agents installed here, its `agent` in bot.json:
//
//   claude    Claude Code, kept running in the bot's folder in a core terminal
//             that has no pane (labels bot=<slug>, chat=<id>). Messages are typed
//             into it with `hc send`; the conversation is read back from Claude's
//             own session file, so it can also be opened as a raw terminal.
//   opencode  OpenCode: each message is posted to its service, all in one session;
//             a program in such a terminal follows the turn (opencode.js). The
//             conversation is read with `opencode session export`. Its models are whatever
//             `opencode models` lists (the providers the person connected).
//   others    any other installed agent Herdr can start: it runs in such a
//             terminal with AGENTS.md as its brief, and its chat is its screen.
//
// A bot has one Home Chat (bot.json `session`) and any number of side chats
// (`chats`: [{ id, title, session }]); every function here takes the chat's id.

import { exec, find, argvOf, within, CMD_REFUSED, IS_WINDOWS } from "./win.js";
import { need, noteAgents } from "./env.js";
import { launchArgs, clear, sweep } from "./stream.js";
import { dropWords } from "./unsaved.js";
import { send as sendTurn, asking, unfinished, settle, ended, free, waitsStopped, turnDir } from "./opencode.js";
import { entryOf, opencodeRules, opencodeModels, modeOf, modesOf, screenArgs, cached, remember } from "./harness.js";
import { rightsOf, writeRights, choiceOf, markAdopted, claudeRules, checkFolder, toolsPath, safeId } from "./rights.js";
import { home, readTextFile, writeTextFile, terminals } from "herdr";
import { root, uuid, identity, instructions, KICKOFF, quiet } from "./bot.js";

/** Replaces a file whatever it holds now (writeTextFile wants the text it replaces). */
export async function put(path, text) {
  const now = await readTextFile(path);
  if (now !== text) await writeTextFile(path, text, now);
}

/**
 * Changes a JSON file as it is now, so two writers (two copies of the mod) don't undo each other.
 * `change(value)` returns the new value, or undefined to leave the file. `empty`: the value of a
 * file that isn't there or can't be read. Returns what the file holds afterwards.
 */
export async function update(path, change, empty = [], indent) {
  for (let i = 0; ; i++) {
    const raw = await readTextFile(path);
    let now = empty;
    try { if (raw != null) now = JSON.parse(raw); } catch {}
    const next = change(now);
    if (next === undefined) return now;
    try { await writeTextFile(path, JSON.stringify(next, null, indent) + (indent ? "\n" : ""), raw); return next; }
    catch (e) { if (i >= 5) throw e; }
  }
}

export const HOME = "home";
const two = (n) => String(n).padStart(2, "0");
const hex = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
export const isoNow = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;

// ---- agents ----

/** The agents a bot runs on with a full chat: its program key (as knownAgents() names it) and what the composer offers. */
export const AGENTS = {
  claude: {
    name: "Claude Code",
    models: [["", "Default"], ["fable", "Fable"], ["opus", "Opus"], ["sonnet", "Sonnet"], ["haiku", "Haiku"]],
    efforts: [["", "Auto"], ["low", "Low"], ["medium", "Med"], ["high", "High"], ["xhigh", "XHigh"], ["max", "Max"]],
  },
  opencode: { name: "OpenCode", models: null, efforts: null },
};
// Other installed agents, as knownAgents() gave them: key -> { name, run }. The harnesses known by
// name are there from the start, so a bot on one is never taken for a Claude bot.
const others = new Map(["codex", "omp", "command-code"].map((key) => [key, { name: entryOf(key).name, run: [entryOf(key).bins[0]] }]));
/** Tells the store which agents are installed here (from knownAgents()). */
export function registerAgents(list) {
  for (const a of list ?? []) if (a.installed && !AGENTS[a.key] && Array.isArray(a.run)) others.set(a.key, { name: a.name ?? a.key, run: a.run });
  noteAgents(list);
}
export const agentName = (key) => AGENTS[key]?.name ?? others.get(key)?.name ?? key;
export const agentOf = (b) => (AGENTS[b.agent] || others.has(b.agent) ? b.agent : "claude");
/** How the mod drives the bot's agent: "claude", "opencode" or "screen" (any other). */
export const driverOf = (b) => (AGENTS[agentOf(b)] ? agentOf(b) : "screen");

/** How much a bot may do without asking, as Orca names the modes; the last entry is Claude Code's --permission-mode. */
export const PERMISSIONS = [
  ["ask", "Ask for approval", "Asks before it edits a file or runs a command.", "default"],
  ["edits", "Accept edits", "Edits files in its folder; asks before it runs a command.", "acceptEdits"],
  ["auto", "Approve for me", "Decides by itself what is safe to run; asks about the rest.", "auto"],
  ["full", "Full access", "Edits and runs anything without asking. Only for bots you trust with your computer.", "bypassPermissions"],
];
export const permissionOf = (b) => (PERMISSIONS.find(([key]) => key === b.permission) ?? PERMISSIONS[0]);

/** The mode a chat of the bot is started with: what its agent is told, or "own" where nothing tells it. */
const modeNow = (b) => (agentOf(b) === "claude" ? permissionOf(b)[0] : modeOf(b, agentOf(b)) ?? "own");
/** A terminal's label that says which rights it was started with. */
export const rightsLabel = (b) => `rights=${agentOf(b)}:${modeNow(b)}`;
/** The bot's running terminals (chats and workers) that were started with other rights than it has now. */
export const staleTerms = (b) => termsOf(b).filter((t) => `rights=${t.labels?.rights}` !== rightsLabel(b));
/**
 * A word to the owner when the mode kept for the bot is one its agent can't be held to, or looser
 * than the one its bot.json shows (an older Herdr writes only there), else null.
 */
export function rightsNote(b) {
  const modes = modesOf(agentOf(b));
  if (agentOf(b) !== "claude" && modes.length && !modes.includes(b.permission)) return `${agentName(agentOf(b))} can’t be held to “${permissionOf(b)[1]}”, so ${b.name} asks first.`;
  const rank = (mode) => PERMISSIONS.findIndex(([key]) => key === mode);
  if (b.said && rank(b.said) < rank(b.permission)) {
    const theirs = PERMISSIONS[rank(b.said)][1];
    return `${b.name}'s bot.json says “${theirs}”, but it has “${permissionOf(b)[1]}” here. If you meant “${theirs}”, choose it in the bot's settings.`;
  }
  return null;
}

/** A program's full path (win.js `find`), or its bare name when it can't be found. */
export const resolve = async (cmd) => (await find(cmd)) ?? cmd;

let opencodeList = null;

/** Takes what detection found (harness.js): a harness it can start, wherever it is, a bot can run on. */
export function registerHarnesses(rows) {
  for (const r of rows ?? []) if (r.state === "ready" && r.path && !AGENTS[r.key]) others.set(r.key, { name: r.name, run: [r.path] });
}

/** The models an agent offers: [[key, label]], "" being the agent's own default. */
export async function modelsOf(agent) {
  if (agent !== "opencode") return AGENTS[agent]?.models ?? [["", "Default"], ...((await cached()).find((r) => r.key === agent)?.models ?? [])];
  if (opencodeList) return opencodeList;
  const { r, list: ids } = await opencodeModels(await resolve("opencode"));
  const list = [["", "Default"], ...ids.map((id) => [id, id.split("/").slice(1).join("/")])];
  if (r.code === 0 && ids.length) opencodeList = list; // a failed or empty answer is asked again
  return list;
}

// A model that is gone would end OpenCode's run with a word only its closed terminal shows.
async function modelThere(model) {
  if ((await cached()).find((r) => r.key === "opencode")?.models?.some(([id]) => id === model)) return;
  const oc = await resolve("opencode");
  // A list asked for while its server starts can lack a provider: it is asked again.
  for (let look = 1; ; look++) {
    const { r, list } = await opencodeModels(oc);
    if (r.code !== 0 || !list.length || list.includes(model)) return;
    if (look === 3) throw new Error(`Not sent: OpenCode no longer offers the model ${model}. Pick another one, then send again.`);
    await exec("sleep", ["1"]);
  }
}

// ---- bots ----

const why = (r, otherwise) => (r.stderr || r.stdout).trim() || otherwise;
/**
 * The error for a program that failed. `unsure`: it was given up on and may still finish, so
 * what it did must never be sent or run again by itself.
 */
export function failed(r, otherwise) {
  if (r.code !== 124) return new Error(why(r, otherwise));
  return Object.assign(new Error("It took too long to answer, and may still go through. Check its terminal before trying again."), { unsure: true });
}

let lastBots = [];
/**
 * Every folder under the bots root that has a bot.json. Newest first, as Orca lists them.
 * `listBots.problems`: [{ slug, error }] for the ones that can't be read ("" for the whole folder).
 */
// ---- a deleted bot (trash.js) ----

// The mark in bot.json counts only with its record in the run state, made for that very deletion.
// The final move turns the record to `removed`, so a folder brought back by hand is a living bot.
export const deletionPath = (slug) => `${home()}/.herdr/bots-state/${slug}/deleted.json`;
/** The record of a bot's deletion, { at, final?, undoing?, removed? }, or null. */
export async function deletion(slug) {
  try { return JSON.parse((await readTextFile(deletionPath(slug))) ?? "null"); } catch { return null; }
}
async function marked(slug, at) {
  const record = at ? await deletion(slug) : null;
  return Boolean(record) && record.at === at && !record.removed;
}
async function unmarked(slug, meta) {
  if (meta.deletedAt && !(await marked(slug, meta.deletedAt))) delete meta.deletedAt;
  return meta;
}
/**
 * True when the bot is not there to be sent anything: marked deleted, or moved away, as the disk says
 * now (`b` may be from a list read before). Asked right before anything goes out.
 */
export async function isDeleted(b) {
  const raw = await readTextFile(`${b.home}/bot.json`);
  if (raw == null) return Boolean((await deletion(b.slug))?.removed);
  let meta = null;
  try { meta = JSON.parse(raw); } catch {}
  return marked(b.slug, meta?.deletedAt);
}
export async function present(b) {
  if (await isDeleted(b)) throw Object.assign(new Error(`${b.name ?? b.slug} has been deleted.`), { gone: true });
}

// `deleted`: the ones waiting to be put away (trash.js), which are otherwise left out; `all`: both.
export async function listBots({ deleted = false, all = false } = {}) {
  sweep(); // what a chat left of a reply being written goes (stream.js); not waited for
  const dir = root(home());
  const r = await exec("sh", ["-c", 'if [ -e "$1" ]; then ls "$1" >/dev/null || exit 2; fi; for d in "$1"/*/; do [ -f "${d}bot.json" ] && basename "$d"; done; true', "sh", dir]);
  // A listing that failed is not an empty one: the bots seen last stay. (A glob over a folder that
  // can't be listed matches nothing and fails nothing, so it is listed first.)
  if (r.code !== 0) { listBots.problems = [{ slug: "", error: `Couldn't read the bots folder: ${why(r, "sh failed")}` }]; return lastBots; }
  const found = [], problems = [];
  for (const slug of r.stdout.split("\n").map((l) => l.trim()).filter(Boolean)) {
    try {
      const meta = JSON.parse((await readTextFile(`${dir}/${slug}/bot.json`)) ?? "{}");
      if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new Error("it is not a JSON object");
      found.push({ ...(await unmarked(slug, meta)), ...(await rightsOf(slug, meta)), slug, home: `${dir}/${slug}`, name: nameOf(meta, slug) });
    } catch (e) { problems.push({ slug, home: `${dir}/${slug}`, why: String(e?.message ?? e), error: `bot.json can't be read (${e?.message ?? e}). Fix or remove ${dir}/${slug}/bot.json.` }); }
  }
  await markAdopted(problems.map((p) => p.slug));
  listBots.problems = problems;
  const made = (b) => (typeof b.created === "string" ? b.created : "");
  found.sort((a, b) => made(b).localeCompare(made(a)) || a.name.localeCompare(b.name));
  lastBots = found.filter((b) => !b.deletedAt);
  listBots.deleted = found.filter((b) => b.deletedAt);
  return all ? found : deleted ? found.filter((b) => b.deletedAt) : lastBots;
}
listBots.problems = [];
listBots.deleted = [];
/** One bot as listBots gives it, or null when its bot.json isn't there or can't be read. No program is started. */
export async function readBot(slug) {
  const dir = root(home());
  try {
    const meta = JSON.parse(await readTextFile(`${dir}/${slug}/bot.json`));
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
    return { ...(await unmarked(slug, meta)), ...(await rightsOf(slug, meta)), slug, home: `${dir}/${slug}`, name: nameOf(meta, slug) };
  } catch { return null; }
}
// (A name that isn't one must not take the bot off the list, where it is stopped from.)
const nameOf = (meta, slug) => (["string", "number"].includes(typeof meta.name) && String(meta.name)) || slug;

/** Changes bot.json as it is on disk now. `patch`: the keys to set, or a function of the current ones that returns them. */
export async function saveMeta(b, patch) {
  const { slug: _s, home: _h, said: _d, ...mine } = b;
  let applied = {};
  await update(`${b.home}/bot.json`, (now) => {
    const meta = now && typeof now === "object" ? now : mine;
    const { slug: _a, home: _b, ...set } = typeof patch === "function" ? patch({ ...mine, ...meta }) : patch;
    applied = set;
    return { ...meta, ...set };
  }, null, 2);
  Object.assign(b, applied);
}

/** The bot's chats: its Home Chat first, then its side chats. */
/**
 * The bot a bot's words name: by its folder as written, else by name. A name two carry (one was put
 * back by hand) names neither: `shared` then lists their folders.
 */
export function namedBot(bots, said) {
  const written = String(said ?? "").trim(), want = written.toLowerCase(), named = bots.filter((x) => x.name.toLowerCase() === want);
  const found = bots.find((x) => x.slug === written) ?? (named.length === 1 ? named[0] : named.length ? null : bots.find((x) => x.slug === want));
  return { found: found ?? null, shared: !found && named.length > 1 ? named.map((x) => x.slug).join(", ") : "" };
}
// The lists of chats in bot.json are the bot's to write: only entries that are objects with an id
// count, and a title that isn't words is none. Whatever reads one takes it through this.
export const entries = (list) => (Array.isArray(list) ? list : []).filter((c) => c && typeof c === "object" && typeof c.id === "string" && c.id)
  .map((c) => (typeof c.title === "string" ? c : { ...c, title: "" }));
// (A session id is the bot's to write, and goes on a command line: an odd one is none.)
export const chatsOf = (b) => [{ id: HOME, title: "Home Chat", session: safeId(b.session) }, ...entries(b.chats).map((c) => ({ ...c, session: safeId(c.session) }))];
/** The bot's conversations in group rooms (groups.js): [{ id: "g-<group>", title, session, room: true }]. They are not listed among its chats. */
export const roomsOf = (b) => entries(b.rooms).map((r) => ({ ...r, session: safeId(r.session), room: true }));
/** Every conversation of the bot: its chats, then its group rooms. */
export const allChats = (b) => [...chatsOf(b), ...roomsOf(b)];
export const chatOf = (b, chat) => allChats(b).find((c) => c.id === chat) ?? chatsOf(b)[0];
async function saveSession(b, chat, session, more = {}) {
  const set = (list) => entries(list).map((c) => (c.id === chat ? { ...c, session } : c));
  if (chat === HOME) await saveMeta(b, { session, ...more });
  else if (String(chat).startsWith("g-")) await saveMeta(b, (now) => ({ rooms: set(now.rooms), ...more }));
  else await saveMeta(b, (now) => ({ chats: set(now.chats), ...more }));
}
/** Gives the bot a conversation for a group room (a new one, when it has none), and takes it away again. */
export async function joinRoom(b, id, title) {
  await saveMeta(b, (now) => ({ rooms: [...entries(now.rooms).filter((r) => r.id !== id), { id, title, session: entries(now.rooms).find((r) => r.id === id)?.session ?? newSession(b) }] }));
}
export async function leaveRoom(b, id) {
  if (!entries(b.rooms).some((r) => r.id === id)) return;
  await stop(b, id);
  await clear(b, id);
  await saveMeta(b, (now) => ({ rooms: entries(now.rooms).filter((r) => r.id !== id) }));
}

/** A chat's running terminal, or null: Claude's chat, or an OpenCode message being answered. */
export function term(b, chat = HOME) {
  return terminals().find((t) => t.labels?.bot === b.slug && !t.labels?.worker && !t.labels?.run && (t.labels?.chat ?? HOME) === chat && t.state === "live") ?? null;
}
/** Every live terminal of the bot: its chats and its workers. */
export const termsOf = (b) => terminals().filter((t) => t.labels?.bot === b.slug && t.state === "live");

/**
 * "working" | "blocked" | "done" | "idle" while something of the chat's runs, else null.
 * "starting": its agent runs but hasn't reported yet. That passes in a second or two,
 * unless the agent stopped to ask something first (Claude Code: "trust this folder?").
 */
export function statusOf(b, chat = HOME) {
  const t = term(b, chat);
  // An OpenCode turn runs at the service: its follower, there or not, doesn't say whether it does.
  // (A terminal that follows nothing is an `opencode run` of an earlier version.)
  if (driverOf(b) === "opencode") {
    if (t && !t.labels?.turn) return "working";
    return unfinished(b, chat) ? (asking(b.slug, chat) ? "blocked" : "working") : null;
  }
  if (!t) return null;
  if (typeof t.status === "string") return t.status;
  return driverOf(b) === "claude" ? "starting" : "idle";
}
/** A terminal's status, "starting" until its agent reports one. */
export const statusAt = (t) => (t.labels?.turn ? (asking(t.labels.bot, t.labels.chat) ? "blocked" : "working") : typeof t.status === "string" ? t.status : "starting");

/** The most urgent status over the bot's chats and workers (blocked > starting > working > done > idle), or null. */
export function overall(b) {
  const order = ["blocked", "starting", "working", "done", "idle"];
  const all = [...allChats(b).map((c) => statusOf(b, c.id)), ...termsOf(b).filter((t) => t.labels?.worker || t.labels?.run).map(statusAt)].filter(Boolean);
  return order.find((s) => all.includes(s)) ?? null;
}

const newSession = (b) => (driverOf(b) === "opencode" ? `ses_bot${hex(20)}` : uuid());
// The chat's session, if it is one its agent can use.
function sessionOf(b, chat) {
  const session = chatOf(b, chat).session;
  return session && (driverOf(b) === "opencode") === String(session).startsWith("ses_") ? session : newSession(b);
}

/** Starts a program in a core terminal that has no pane, with these labels. */
export async function start(labels, cwd, argv) {
  const slug = labels.find((l) => l.startsWith("bot="))?.slice(4);
  if (slug) await present({ slug, home: `${root(home())}/${slug}` });
  argv = [...argvOf(argv[0]), ...argv.slice(1)];
  // A bare agent name would be found as its .cmd on Windows, and cmd.exe would read the message.
  if (IS_WINDOWS && /(^(claude|opencode)$)|\.(cmd|bat)$/i.test(argv[0]) && argv.some((a) => /[\r\n]/.test(a))) throw new Error(CMD_REFUSED);
  const r = await exec("hc", ["run", "--bg", "--json", "--no-parent", ...labels.flatMap((l) => ["--label", l]), "--cwd", cwd, "--", ...argv], { timeout: 60000 });
  if (r.code !== 0) throw failed(r, "hc run failed");
  try { return JSON.parse(r.stdout).address; } catch { return null; }
}

// ---- the choices made for a bot's settings ----

// Counted by name, where the bot does not write: what is written after a slow step is written only if
// nothing newer was chosen, and a start looks whether the mode was chosen again meanwhile.
const choicesPath = (b) => `${stateDir(b)}/choices.json`;
async function choicesOf(b) { try { return JSON.parse((await readTextFile(choicesPath(b))) ?? "{}") ?? {}; } catch { return {}; } }
// One write of a bot's settings at a time, in this window and across windows.
function oneByOne(b, fn) {
  const key = `settings-${b.slug}`;
  return inLane(key, async () => {
    for (let i = 0; i < 100; i++) {
      const done = await locked(key, async () => ({ value: await fn() }));
      if (done) return done.value;
      await exec("sleep", ["0.1"]);
    }
    throw new Error(`${b.name}'s settings are being changed in another window. Try again.`);
  });
}

// ---- starting with the rights the owner gives now ----

// bot.json only shows the mode: what is kept is copied there, and again if it changed meanwhile.
async function showMode(b) {
  for (let i = 0; i < 3; i++) {
    await rightsNow(b);
    const mode = b.permission;
    b.said = mode;
    await saveMeta(b, { permission: mode });
    if ((await rightsOf(b.slug, b)).permission === mode) return;
  }
}
const rankOf = (mode) => PERMISSIONS.findIndex(([key]) => key === mode);
/** What the owner gives the bot now, read from its file and put on `b`: never what an object remembers. */
export async function rightsNow(b) {
  const { said: _, ...now } = await rightsOf(b.slug, b);
  return Object.assign(b, now);
}
/** Whether a terminal was started with more than the bot may do now. */
export const looser = (t, b) => rankOf(String(t.labels?.rights ?? "").split(":")[1]) > rankOf(permissionOf(b)[0]);
// Whether a worker has to end for a bot held to `mode`: it has more, or doesn't say what it has.
const exceeds = (t, mode) => !t.labels?.rights || rankOf(t.labels.rights.split(":")[1]) > rankOf(mode);
/** How many of the bot's workers at work a change to `mode` ends: none unless it lowers. */
export const workersToStop = (b, mode) => (rankOf(mode || "edits") < rankOf(permissionOf(b)[0])
  ? termsOf(b).filter((t) => t.labels?.worker && exceeds(t, mode || "edits")).length : 0);

/** Looks now; what it gives says later whether Claude has written any of this conversation since: then it may have read what it was given. */
export async function claudeHad(session) {
  const size = async () => {
    const path = await sessionFile(session);
    if (!path) return 0;
    const r = await exec("sh", ["-c", 'wc -c < "$1"', "sh", path]);
    return r.code === 0 ? Number(r.stdout) : NaN; // not known: it may have
  };
  const before = await size();
  return async () => (await size()) !== before;
}

/**
 * The one way an agent of a bot is started. What it may do is read from the owner's file right before
 * (never taken from the bot object) and again once its terminal is there: lowered meanwhile, it is
 * ended and started again with what holds now.
 *   make(bot): { labels, cwd, argv } for the rights it has; asked again after a lowering. Or
 *          { labels, run(labels) }, which starts it itself and gives its terminal's address.
 *   had(): looks before a start; what it gives says whether the ended one may have got what it was
 *          given. Then nothing is given twice, and that is said (`what`).
 *   undo(): what ending the terminal does not end.
 *   ready(): waited for between the start and the second look.
 */
export async function startAllowed(b, make, { had, undo, ready, what = "your message, so it was not sent again" } = {}) {
  const agent = agentOf(b), rank = () => rankOf(permissionOf(b)[0]); // the harness the caller's command is for
  await rightsNow(b);
  for (let i = 0; i < 3; i++) {
    const given = rank(), label = rightsLabel(b), chosen = (await choicesOf(b)).permission;
    const stale = async () => { await rightsNow(b); return agentOf(b) !== agent || rank() < given; };
    const { labels, cwd, argv, run } = await make({ ...b });
    const took = await had?.();
    if (await stale()) { await undo?.(); if (agentOf(b) !== agent) break; continue; }
    const mine = () => termsOf(b).filter((t) => labels.every((l) => { const [k, v] = l.split("="); return t.labels?.[k] === v; }));
    let address = null;
    try { address = await (run ? run([...labels, label]) : start([...labels, label], cwd, argv)); }
    catch (e) { // given up on, it may still run
      if (e?.unsure && (await stale())) for (const t of mine()) await signal(t).catch(() => {});
      throw e;
    }
    for (let n = 0; address && n < 25 && !terminals().some((t) => t.address === address); n++) await exec("sleep", ["0.2"]);
    await ready?.();
    // Lowered and raised again meanwhile, the first change ended it though the rights are as they were.
    const gone = Boolean(address) && !terminals().some((t) => t.address === address && t.state === "live") && (await choicesOf(b)).permission !== chosen;
    const low = await stale();
    if (!low && !gone) return address;
    let unended = null;
    try { await undo?.(); } catch (e) { unended = e; }
    for (const t of address ? [{ address }] : mine()) try { await signal(t); } catch (e) { unended = e; }
    const why = `${b.name}'s rights were ${low ? "lowered" : "changed"} while this was starting`;
    if (unended) throw Object.assign(new Error(`${why}, and it couldn't be stopped. Close its terminal. ${unended.message}`), { unsure: true, stuck: true });
    if (await took?.()) throw Object.assign(new Error(`${why}, so it was stopped. It may already have read ${what}.`), { unsure: true, lowered: true });
    if (agentOf(b) !== agent) break;
  }
  throw new Error(`Not sent: ${b.name}'s rights or harness changed while this was starting. Send it again.`);
}

let workerStopping = async () => null;
/** work.js: called before a lowering ends a worker; gives what to call after, with the error if it lives on. */
export const onWorkerStopped = (fn) => { workerStopping = fn; };
// Ends a terminal; a worker that has more than the bot may do now says why, and `tell` gets what tells its bot.
const endFor = (b, tell, spare, words) => async (t) => {
  if (await spare?.([t])) return;
  if (!t.labels?.worker || !exceeds(t, permissionOf(b)[0])) return signal(t);
  const after = await workerStopping(b, t.labels.worker, words?.(t)).catch(() => null);
  try { await signal(t); } catch (e) { await after?.(e); throw e; }
  tell.push(after);
};
const tellAll = async (tell) => { for (const after of tell) await after?.().catch(() => {}); };

const files = new Map(); // Claude session id -> its file, once it exists

/** Where Claude keeps a session's conversation, or null before its first message. */
export async function sessionFile(session) {
  if (!session) return null;
  if (files.has(session)) return files.get(session);
  const r = await exec("sh", ["-c", 'ls "$HOME"/.claude/projects/*/"$1".jsonl 2>/dev/null | head -n 1', "sh", session]);
  const path = r.stdout.trim() || null;
  if (path) files.set(session, path);
  return path;
}

/** What starts Claude Code for this bot: its flags for permission, model and effort. */
export const claudeFlags = (b, folder) => ["--permission-mode", permissionOf(b)[3], "--settings", JSON.stringify(claudeRules(b, folder)),
  ...(b.model ? ["--model", b.model] : []), ...(b.effort ? ["--effort", b.effort] : []), ...(b.tools ? ["--mcp-config", toolsPath(b.slug)] : [])];

// ---- the bot's own tools and skills ----

async function toolsOf(b) { try { return JSON.parse((await readTextFile(toolsPath(b.slug))) ?? "{}").mcpServers ?? {}; } catch { return {}; } }
/** The MCP servers only this bot has (kept with its rights, given to its agent on top of the owner's own): [{ name, what }]. */
export async function listTools(b) {
  return Object.entries(await toolsOf(b)).map(([name, x]) => ({ name, what: x.url ?? [x.command, ...(x.args ?? [])].join(" ") }));
}
async function saveTools(b, servers) {
  await exec("mkdir", ["-p", stateDir(b)]);
  await put(toolsPath(b.slug), JSON.stringify({ mcpServers: servers }, null, 2) + "\n");
  await stopChats(b); // its next message starts its agent with them
  await saveMeta(b, { tools: Object.keys(servers).length > 0 });
}
/** Adds a server from what the owner typed: an http(s) URL, or a command to run (in the bot's home folder). */
export async function addTool(b, text) {
  const typed = String(text).trim(), servers = await toolsOf(b);
  let name, server;
  if (/^https?:\/\//i.test(typed)) {
    const host = /^https?:\/\/([^/?#]+)/i.exec(typed)?.[1] ?? "";
    if (!host || host.includes("@")) throw new Error("Use an http(s) URL without a user name or password in it.");
    name = host.replace(/:\d+$/, "").replace(/^(www|mcp|api)\./, "").split(".")[0];
    server = { type: "http", url: typed };
  } else {
    const parts = typed.split(/\s+/);
    if (parts.length > 65) throw new Error("A command takes up to 64 arguments.");
    name = (parts.slice(1).find((x) => !x.startsWith("-")) ?? parts[0]).split("/").pop().replace(/^(server|mcp)-/, "").replace(/@.*$/, "");
    server = { command: parts[0], args: parts.slice(1) };
  }
  name = name.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^-+/, "").slice(0, 60) || "tool";
  let unique = name;
  for (let n = 2; servers[unique]; n++) unique = `${name}-${n}`;
  await saveTools(b, { ...servers, [unique]: server });
}
/** Removes one of the bot's servers. */
export async function setTool(b, name, server) {
  const servers = await toolsOf(b);
  if (server) servers[name] = server; else delete servers[name];
  await saveTools(b, servers);
}
/** The bot's own skills (.claude/skills/<name>/SKILL.md): [{ name, about }]. */
export async function listSkills(b) {
  const r = await exec("sh", ["-c", '[ -e "$1/.claude/skills" ] && { ls "$1/.claude/skills" >/dev/null || exit 2; }; cd "$1/.claude/skills" 2>/dev/null || exit 0; for d in */; do [ -f "${d}SKILL.md" ] && printf "%s\\t%s\\n" "${d%/}" "$(grep -m1 "^description:" "${d}SKILL.md" | sed "s/^description:[[:space:]]*//")"; done; true', "sh", b.home]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "the skills folder can't be listed");
  return r.stdout.split("\n").filter(Boolean).map((l) => { const [name, about] = l.split("\t"); return { name, about: about ?? "" }; });
}

/**
 * Writes what a chat is told before its first message (bot.js `instructions`), from the soul and
 * memory as they are now: CLAUDE.md for Claude Code, AGENTS.md for agents that read that.
 */
export async function brief(b) {
  const soul = (await readTextFile(`${b.home}/SOUL.md`)) ?? "";
  const memory = (await readTextFile(`${b.home}/MEMORY.md`)) ?? "";
  const text = instructions(b.name, soul, memory);
  // The folders its tools name exist before it looks for them.
  await exec("mkdir", ["-p", `${b.home}/items`, `${b.home}/automations`, `${b.home}/outbox`, `${b.home}/workers`, `${b.home}/memory`, `${b.home}/requests`]);
  await put(`${b.home}/CLAUDE.md`, text);
  await put(`${b.home}/AGENTS.md`, text);
  try { await writeRoster(await listBots()); } catch {}
}

/**
 * Gives every bot `bots.md`: the other bots on this computer and what each is for,
 * so none of them has to look in another bot's folder (which would need a command).
 */
export async function writeRoster(bots) {
  const purposes = new Map();
  for (const x of bots) purposes.set(x.slug, await purposeOf(x));
  for (const b of bots) {
    const rest = bots.filter((x) => x.slug !== b.slug);
    const text = ["# Other bots on this computer", "",
      "Generated by Herdr. To tell one something, ask it or hand it a job, write to your outbox (see your tools).", "",
      ...(rest.length ? rest.map((x) => `- ${x.name}: ${purposes.get(x.slug) || "(it hasn't said what it is for yet)"}`) : ["(none yet)"]), ""].join("\n");
    await put(`${b.home}/bots.md`, text);
  }
}

// Claude Code: starts the chat in a terminal without a pane. `prompt`: its first message.
async function launchClaude(b, chat, prompt) {
  await brief(b);
  const session = sessionOf(b, chat);
  // Kept before the start: one given up on may still run, and its conversation must not be lost.
  await saveSession(b, chat, session);
  const claude = await resolve("claude");
  const address = await startAllowed(b, async (x) => {
    await checkFolder(x, "claude");
    const resume = Boolean(await sessionFile(session));
    // The reply is written to files as it comes, for the view to show (stream.js).
    const argv = await launchArgs(x, chat, [claude, ...claudeFlags(x), "--append-system-prompt", identity(x.name),
      ...(resume ? ["--resume", session] : ["--session-id", session]), ...(prompt ? ["--", prompt] : [])]);
    return { labels: [`bot=${b.slug}`, `chat=${chat}`], cwd: b.home, argv };
  }, { had: prompt ? () => claudeHad(session) : undefined });
  await saveSession(b, chat, session, { first: false });
  return address;
}

// OpenCode takes a repository above the bot's folder (.git, .hg) as its project, and everything in
// it as the bot's folder. It is asked, being what decides; what it remembers may be old, so it is
// told to look again once. (Seen with 2.0.16.)
async function ownFolder(b, api, must) {
  const where = `location%5Bdirectory%5D=${encodeURIComponent(b.home)}`;
  let found = null;
  for (let look = 0; look < 2; look++) {
    if (look) await api("delete", `/api/debug/location?${where}`);
    found = null;
    try { found = JSON.parse((await must(await api("get", `/api/location?${where}`))).stdout); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
    if (found?.project?.directory && samePath(found.project.directory, found.directory)) return;
  }
  const top = found?.project?.directory;
  throw new Error(top ? `Not sent: ${b.name}'s folder lies inside the repository ${top}, and OpenCode would count all of that as the bot's folder. Run git init in ${b.home} and send again, or give ${b.name} Full access.`
    : `Couldn't tell which folder OpenCode works in for ${b.name}, so your message was not sent. Try again.`);
}

/**
 * The chat's session in the OpenCode service: made here when it isn't there, its permission rules
 * set to the bot's mode before every message.
 */
async function openSession(b, oc, session, title, mode) {
  const api = (method, path, data, more = []) => exec(oc, ["api", method, path, ...more, ...(data ? ["--data", JSON.stringify(data)] : [])], { cwd: b.home, timeout: 60000 });
  const must = async (r) => {
    if (r.code === 0) return r;
    const version = /\d+(?=\.\d+)/.exec((await exec(oc, ["--version"], { timeout: 15000 })).stdout)?.[0];
    if (version && Number(version) < 2) throw new Error("Bots needs OpenCode 2 or newer. Update it (npm i -g @opencode/cli), then send again.");
    throw failed(r, "OpenCode couldn't open the chat's session");
  };
  // Before anything is made there: its "folder" is its project, which must be the bot's own.
  if (mode !== "full") await ownFolder(b, api, must);
  const at = `/api/session/${session}`;
  const had = await api("get", at);
  if (had.code !== 0) {
    if (!/SessionNotFound/.test(had.stdout + had.stderr)) await must(had);
    // Made asking about everything, so it is never looser than meant, whatever happens next.
    await must(await api("post", "/api/session", { id: session, title, location: { directory: b.home }, permissions: [{ action: "*", resource: "*", effect: "ask" }] }));
  }
  let theirs = null, agents = [];
  // The list is empty until OpenCode has loaded the folder's settings.
  for (let i = 0; !theirs && i < 5; i++) {
    if (i) await exec("sleep", ["0.3"]);
    const r = await must(await api("get", "/api/agent", null, ["--param", `location[directory]=${b.home}`]));
    try { const { data } = JSON.parse(r.stdout); agents = Array.isArray(data) ? data : []; theirs = agents.find((a) => a.id === "build").permissions; } catch {}
  }
  // With the list loaded and no "build" in it, the service takes the message and never runs it.
  // The list above is of the folder the service started in: the bot's own folder may switch "build" off too.
  // (Only whether it is there is taken from that one, no rules.)
  const has = (list) => !list.length || list.some((a) => a.id === "build");
  const folder = await folderAgents(b, api);
  if (!has(agents) || !has(folder ?? [])) throw new Error(`OpenCode's agent "build" is switched off or missing in OpenCode's settings (yours, or those in ${b.name}'s folder), and ${b.name} runs on it, so your message was not sent. Switch it on again, then send.`);
  if (folder && !folder.length) throw new Error(`OpenCode hasn't loaded ${b.name}'s folder yet, so your message was not sent. Try again.`);
  if (!theirs && mode !== "full") throw new Error("Couldn't read OpenCode's permission rules, so your message was not sent. Try again.");
  // The turn runs as "build", whatever their default agent is: the built-in Plan refuses every edit.
  await must(await api("post", `${at}/agent`, { agent: "build" }));
  const own = await ownerSettings(b, api);
  // An agent of their own that they made the default keeps what it refuses.
  const its = own.agent && !["build", "plan"].includes(own.agent) ? agents.find((a) => a.id === own.agent)?.permissions ?? [] : [];
  const refused = its.filter((r) => r.effect !== "allow" && !theirs?.some((x) => x.action === r.action && x.resource === r.resource && x.effect === r.effect));
  // With Full, what the files in the bot's own folder refuse holds too. (With less, a send from a folder
  // with such a file is refused already.)
  const there = (mode === "full" ? await folderDenies(b, api) : []).filter((r) => !theirs?.some((x) => x.action === r.action && x.resource === r.resource && x.effect === r.effect));
  // (Full with their rules unread: none of ours, so theirs decide and what they ask is a card.)
  await must(await api("patch", at, { permissions: theirs ? opencodeRules(mode, [...theirs, ...refused, ...there], own.allows) : [] }));
}

// The agents listed for the bot's folder: empty while it isn't loaded, null when that can't be told.
async function folderAgents(b, api) {
  for (let i = 0; i < 5; i++) {
    if (i) await exec("sleep", ["0.3"]);
    let data = null;
    try { data = JSON.parse((await api("get", `/api/agent?location%5Bdirectory%5D=${encodeURIComponent(b.home)}`)).stdout).data; } catch {}
    if (!Array.isArray(data)) return null;
    if (data.length) return data; // (empty until OpenCode has loaded the folder's settings)
  }
  return [];
}

// What the settings files inside the bot's own folder refuse. Never what they allow (the bot can write
// them), nor anything of a folder above, which would hold for other bots too.
async function folderDenies(b, api) {
  let docs = [];
  try { docs = JSON.parse((await api("get", `/api/config?location%5Bdirectory%5D=${encodeURIComponent(b.home)}`)).stdout); } catch {}
  const flat = (p) => `${String(p ?? "").replace(/\\/g, "/").toLowerCase()}/`;
  return (Array.isArray(docs) ? docs : []).filter((d) => d?.type === "document" && flat(d.path).startsWith(flat(b.home)))
    .flatMap((d) => [...(d.info?.permissions ?? []), ...(d.info?.agents?.build?.permissions ?? [])]).filter((r) => r?.effect === "deny");
}

// What the person's own settings files say, without those under ~/.herdr, which bots can write:
// the agent they made their default, and what they allow again after refusing something.
async function ownerSettings(b, api) {
  let docs = [];
  try { docs = JSON.parse((await api("get", "/api/config", null, ["--param", `location[directory]=${b.home}`])).stdout); } catch {}
  const flat = (p) => `${String(p ?? "").replace(/\\/g, "/").toLowerCase()}/`;
  const own = (Array.isArray(docs) ? docs : []).filter((d) => d.type === "document" && ![b.home, `${home()}/.herdr`].some((x) => flat(d.path).startsWith(flat(x)))).map((d) => d.info ?? {});
  const agent = own.map((i) => i.default_agent).filter(Boolean).at(-1) ?? null;
  const rules = own.flatMap((i) => [...(i.permissions ?? []), ...(i.agents?.build?.permissions ?? []), ...(i.agents?.[agent]?.permissions ?? [])]);
  const from = rules.findIndex((r) => r.effect === "deny");
  return { agent, allows: from < 0 ? [] : rules.slice(from).filter((r) => r.effect === "allow") };
}

// Looks now; what it gives says later whether the session has been handed a message since.
async function opencodeHad(b, oc, session) {
  const ids = async () => {
    const found = new Set();
    for (const [path, type] of [[`/api/session/${session}/inbox`, null], [`/api/session/${session}/message?limit=20`, "user"]]) {
      const r = await exec(oc, ["api", "get", path], { cwd: b.home, timeout: 30000 });
      let data = null;
      try { data = JSON.parse(r.stdout).data; } catch {}
      if (!Array.isArray(data)) return null;
      for (const x of data) if (!type || x.type === type) found.add(x.id);
    }
    return found;
  };
  const before = await ids();
  return async () => {
    await exec("sleep", ["0.5"]); // one on its way arrives
    const now = await ids();
    return !before || !now || [...now].some((id) => !before.has(id));
  };
}

// OpenCode: the message is posted to its service, where the turn runs; the chat's terminal only
// follows it (opencode.js). It reads AGENTS.md, which is written before each message.
async function postOpencode(b, chat, text) {
  await brief(b);
  const oc = await resolve("opencode");
  let session = sessionOf(b, chat);
  // One of another bot's folder (or of this one's under an older name) is not this chat's: nothing here could end its turn.
  const folder = await folderOf(b, oc, session);
  if (elsewhere(b, folder)) {
    await endTurn(b, session, { over: true }); // what it still does there: nothing would name it after this (another bot's is left alone)
    // Its conversation stays in the history, as New chat keeps one. Never another bot's, nor a room's.
    if (!String(chat).startsWith("g-") && !(await anothers(b, folder))) {
      const kept = { id: `c${hex(6)}`, title: `${chatOf(b, chat).title} · ${isoNow().slice(5, 16).replace("T", " ")}`, session, created: isoNow(), past: true };
      await saveMeta(b, (now) => ({ chats: [...entries(now.chats), kept] }));
    }
    session = newSession(b);
  }
  await saveSession(b, chat, session);
  const title = `${b.name} · ${chatOf(b, chat).title}`;
  const address = await startAllowed(b, async (x) => {
    // A lowering that is still ending things would end this turn too: waited for, a few seconds at most.
    for (let i = 0; i < 20 && Date.now() - Number(await readTextFile(endingPath(b)).catch(() => null)) < 30000; i++) await exec("sleep", ["0.3"]);
    const mode = modeOf(x, "opencode");
    await checkFolder(x, "opencode");
    await openSession(x, oc, session, title, mode);
    // Handed over only after the looks above and before the one that follows, as a run's own start.
    return { labels: [`bot=${b.slug}`, `chat=${chat}`], run: (labels) => sendTurn(x, chat, text, labels) };
  // (Lowered meanwhile, the session may hold the old rules, and a turn of it may be going on.)
  }, { had: () => opencodeHad(b, oc, session), undo: () => endTurn(b, session, { lock: true }) });
  await saveSession(b, chat, session, { first: false });
  return address;
}

// Any other agent: started as Herdr starts it, with AGENTS.md as its brief; the message is typed once it is up.
async function launchScreen(b, chat, text) {
  await brief(b);
  const run = others.get(agentOf(b))?.run ?? [agentOf(b)];
  const path = await resolve(run[0]);
  await startAllowed(b, async (x) => {
    await checkFolder(x, agentOf(x));
    return { labels: [`bot=${b.slug}`, `chat=${chat}`], cwd: b.home, argv: [path, ...run.slice(1), ...(await screenArgs(agentOf(x), x))] };
  }, { ready: async () => {
    await saveSession(b, chat, chatOf(b, chat).session ?? uuid(), { first: false });
    for (let i = 0; i < 20 && !term(b, chat); i++) await exec("sleep", ["0.3"]);
    await exec("sleep", ["2.5"]);
  } });
  const t = term(b, chat);
  if (!t) throw new Error(`${agentName(agentOf(b))} didn't open a terminal, so your message was not sent. Run ${run[0]} yourself to see why, then send again.`);
  await type(t, text);
}

async function type(t, text) {
  const r = await exec("hc", ["send", "--", t.address, text]);
  if (r.code !== 0) throw failed(r, "hc send failed");
}
// Ends or interrupts a terminal. A failure matters only while the terminal is still live.
export async function signal(t, how = "kill") {
  const r = await exec("hc", [how, t.address]);
  if (r.code !== 0 && terminals().some((x) => x.address === t.address && x.state === "live")) throw new Error(`Couldn't ${how === "kill" ? "stop" : "interrupt"} it: ${why(r, `hc ${how} failed`)}`);
}

// "[Herdr time: 2026-01-31 17:05 Sat]": what every message to a bot starts with.
function stamp(now = new Date()) {
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][now.getDay()];
  return `[Herdr time: ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())} ${day}]`;
}

const riders = [];
/**
 * Registers what rides on messages to a bot (Orca's turn context): `fn(b, chat, opts)` returns
 * text for the chat's agent, or "". It is asked before every message, and its text travels in a
 * `<herdr_context>` block the chat view never shows.
 */
export const addRider = (fn) => { riders.push(fn); };
export const CONTEXT = /^<herdr_context>\n([\s\S]*?)\n<\/herdr_context>\n?/;

// Messages to one chat go one at a time, in the order they were sent. One that never ends is passed
// after longer than any real send takes (and than the start lock lives).
const lanes = new Map(), LANE = 5 * 60000;
function inLane(key, fn) {
  let pass;
  const tail = new Promise((r) => { pass = r; });
  const run = (lanes.get(key) ?? Promise.resolve()).then(() => {
    const sending = fn();
    within(sending, LANE).then(pass);
    return sending;
  });
  lanes.set(key, tail);
  tail.then(() => { if (lanes.get(key) === tail) lanes.delete(key); });
  return run;
}
const SLASH = /^\/([a-z][\w:-]*)(\s|$)/i;
// Folders at the top of a disk: "/tmp is full" is about one. (No command of Claude Code's has these names.)
const FOLDERS = new Set(["applications", "bin", "boot", "dev", "etc", "home", "lib", "library", "media", "mnt", "opt", "private", "proc", "root", "sbin", "srv", "sys", "system", "tmp", "users", "usr", "var", "volumes"]);
/** True for a slash command of the agent's own ("/compact"), not a path that starts a message. */
export const isCommand = (text) => { const name = SLASH.exec(text)?.[1]; return Boolean(name) && !FOLDERS.has(name.toLowerCase()); };

/**
 * Sends a message to one of the bot's chats, starting its agent when it isn't running: the one
 * place that delivers. It carries the time it was sent. `opts.owner`: the owner typed it in the
 * chat (false for what Herdr sends). A message sent before (Try again, the mail queue) may come
 * with its old time and context: they are taken off, and what rode along then goes once more.
 * Throws with `unsure` when it may have arrived, `busy` when another window is starting the chat.
 */
export function send(b, message, chat = HOME, opts = {}) {
  return inLane(`${b.home}\n${chat}`, async () => {
    await present(b);
    await inRoom(b, chat); // first: a room chat its bot no longer has would go to its Home Chat below
    // A side chat that was removed: the Home Chat, its label and its session alike.
    if (chat !== HOME) {
      let meta = null;
      try { meta = JSON.parse((await readTextFile(`${b.home}/bot.json`)) ?? "null"); } catch {}
      if (meta && !allChats({ ...b, ...meta }).some((c) => c.id === chat)) {
        // Closed for being finished or quiet: what is sent to it opens it again. Removed: the Home Chat.
        if (!closedChats({ ...b, ...meta }).some((c) => c.id === chat)) return send(b, message, HOME, opts);
        await reopenChat(b, chat);
      }
    }
    // Before anything is written or started: is what it takes there? (NotReady says what to do.)
    const agent = driverOf(b) === "screen" ? agentOf(b) : driverOf(b);
    await need(term(b, chat) && agent !== "opencode" ? null : agent, others.get(agent)?.run[0] ?? agent);
    if (agent !== "opencode" && term(b, chat)) return deliver(b, message, chat, opts);
    // What it would be started on: its rights as they are now, a folder that holds nothing to obey,
    // and a model that is still there.
    try { Object.assign(b, await rightsOf(b.slug, b)); } catch {}
    await checkFolder(b, agentOf(b));
    if (agentOf(b) === "opencode" && b.model) await modelThere(b.model);
    // Starting it: one window at a time, until its terminal shows. (The lock expires by itself.)
    for (let i = 0; ; i++) {
      const sent = await locked(`send-${b.slug}-${chat}`, async () => {
        // Another window may have just started it: its conversation is the one to use.
        try {
          const meta = JSON.parse((await readTextFile(`${b.home}/bot.json`)) ?? "{}");
          for (const key of ["session", "chats", "rooms"]) if (meta[key] !== undefined) b[key] = meta[key];
        } catch {}
        await deliver(b, message, chat, opts);
        return true;
      });
      if (sent) return;
      if (i >= 10) throw Object.assign(new Error(`${b.name} is being started by another window. Send this again in a moment.`), { busy: true });
      await exec("sleep", ["0.3"]);
    }
  });
}

async function deliver(b, message, chat, opts) {
  let body = String(message).replace(/^\[Herdr time: [^\]]*\]\s*/, "");
  const rode = CONTEXT.exec(body);
  if (rode) body = body.slice(rode[0].length);
  // A command is only one bare: with anything in front, Claude Code reads it as text.
  const command = Boolean(opts.owner) && isCommand(body);
  const running = term(b, chat);
  let context = rode?.[1] ?? "";
  // Each reads and marks its own files, so they run together; what they give is joined in their order.
  const rides = await Promise.all((command ? [] : riders).map(async (fn) => { try { return await fn(b, chat, { ...opts, launching: !running }); } catch { return ""; } }));
  for (const more of rides) if (more && !context.includes(more)) context += `${context ? "\n\n" : ""}${more}`;
  const carried = `${context ? `<herdr_context>\n${context}\n</herdr_context>\n` : ""}${body}`;
  const text = command ? body : `${stamp()}\n${carried}`;
  const driver = driverOf(b);
  await inRoom(b, chat); // again, right before it goes: a member may have been taken out meanwhile
  await present(b); // or the bot deleted
  if (driver !== "opencode" && running) {
    // One that couldn't be ended when the mode was lowered is given nothing more.
    if (looser(running, await rightsNow(b))) throw new Error(`${b.name}'s terminal still runs with more rights than you allow now, so your message was not sent. Press Restart above the chat, then send it again.`);
    return type(running, text);
  }
  if (driver === "opencode") {
    // Its turn may run with no follower. One whose turn has ended is only still on its way out.
    if ((running && !running.labels?.turn) || !(await free(b, chat))) throw new Error(`${b.name} is still working. Send this when it has finished.`);
    if (running) await signal(running);
  }
  // Kept until a turn logs it: if the agent never gets that far, Try again sends this.
  await exec("mkdir", ["-p", stateDir(b)]);
  await put(keptPath(b, chat), JSON.stringify({ at: Date.now(), message: carried, owner: Boolean(opts.owner) }) + "\n");
  const address = await (driver === "claude" ? launchClaude : driver === "opencode" ? postOpencode : launchScreen)(b, chat, text);
  for (let i = 0; address && i < 25 && !terminals().some((t) => t.address === address); i++) await exec("sleep", ["0.2"]);
}

// A room's message goes only to who is in the room now. The group's file is read for every send, so
// nothing a window has kept, and no change it has missed, can reach a bot that was taken out.
async function inRoom(b, chat) {
  if (!String(chat).startsWith("g-")) return;
  let group = null;
  for (let i = 0; i < 2 && !group; i++) { // twice: it may be read while it is being written
    try { group = JSON.parse((await readTextFile(`${home()}/.herdr/bot-groups/${String(chat).slice(2)}/group.json`)) ?? "null"); } catch {}
  }
  if (!group?.members?.includes(b.slug)) throw new Error(group ? `${b.name} is not in this group any more.` : `${b.name} wasn't sent it: the group couldn't be read.`);
}

const endingPath = (b) => `${stateDir(b)}/ending`; // when a lowering began to end things, "" once done
const keptPath = (b, chat) => `${stateDir(b)}/launch-${String(chat).replace(/[^\w.-]/g, "_")}.json`;
/** What the chat was last started with, when no turn has logged it since: { at, message, owner }, else null. */
export async function unanswered(b, chat = HOME) {
  let kept = null;
  try { kept = JSON.parse((await readTextFile(keptPath(b, chat))) ?? "null"); } catch {}
  if (!kept) return null;
  return (await transcript(b, chat)).some((i) => i.raw != null && i.at >= kept.at - 5000) ? null : kept;
}

/** What a terminal shows now (its last lines), or "". */
export async function screenAt(address, lines = 40) {
  const r = await exec("hc", ["read", address, "--lines", String(lines)]);
  return r.code === 0 ? r.stdout : "";
}

// The paragraphs of the dialog at the bottom of a screen: what follows its last full-width rule, or
// null. The rule starts at the first column: what a command or a file draws inside Claude Code's
// boxes is indented or behind a border.
function dialogOf(screen) {
  const lines = String(screen ?? "").split("\n").map((l) => l.trimEnd());
  // (`hc read` adds a line of its own, "[hc] ...", under some screens.)
  while (lines.length && (!lines[lines.length - 1] || lines[lines.length - 1].startsWith("[hc] "))) lines.pop();
  let from = lines.length - 1;
  while (from >= 0 && !/^[─━]{10,}$/.test(lines[from])) from--;
  if (from < 0) return null;
  const paragraphs = [[]];
  for (const line of lines.slice(from + 1)) {
    if (line.trim()) paragraphs[paragraphs.length - 1].push(line.trim());
    else if (paragraphs[paragraphs.length - 1].length) paragraphs.push([]);
  }
  return paragraphs.filter((p) => p.length);
}

// Claude Code's trust question, word for word (as 2.1.355 and 2.0.76 draw it). Anything else is not it.
const TRUST = [
  { title: "Trust this folder?", text: "Files here can run code without asking. Learn more", yes: "Yes, I trust this folder", keys: "enter to confirm · esc to cancel" },
  { title: "Do you trust the files in this folder?", text: "Claude Code may read, write, or execute files contained in this directory. This can pose security risks, so only use files from trusted sources. Learn more",
    yes: "Yes, proceed", keys: "Enter to confirm · Esc to cancel" },
];
const squash = (lines) => [].concat(lines).join("").replace(/\s+/g, ""); // a narrow terminal wraps anywhere

/**
 * Claude Code's question before it works in a new folder, or null: the whole dialog must be exactly
 * its title, the folder, its own text, its two answers and its key hint, with nothing after. `folder`:
 * the lines that name it (a long path wraps). `yes`: the marker is on the yes answer; `below`: that
 * answer is under "No, exit".
 */
export function trustPrompt(screen) {
  const p = dialogOf(screen);
  if (!p || p.length < 5) return null;
  // A wrapped path is drawn with "│ " before each of its lines.
  const [title] = p, folder = p[1].map((l) => l.replace(/^│\s*/, "")), answers = p[p.length - 2], keys = p[p.length - 1];
  const w = TRUST.find((x) => squash(title) === squash(x.title));
  // (A terminal that shows no links writes the address out.)
  const text = squash(p.slice(2, -2).flat()).replace(/Learnmore:https:\/\/code\.claude\.com\/docs\/en\/permissions$/, "Learnmore");
  if (!w || text !== squash(w.text) || squash(keys) !== squash(w.keys) || answers.length !== 2) return null;
  if (folder.length > 20 || !/^([\/~]|[A-Za-z]:[\\/]|\\\\)/.test(folder[0])) return null;
  const marked = answers.map((l) => l.startsWith("❯")), named = answers.map((l) => l.replace(/^❯\s*/, "").replace(/^\d\.\s*/, ""));
  const y = named.indexOf(w.yes);
  if (y < 0 || named[1 - y] !== "No, exit" || marked[0] === marked[1]) return null;
  return { folder, yes: marked[y], below: y === 1 };
}
export const asksTrust = (screen) => Boolean(trustPrompt(screen));
/** The warning Claude Code shows once before it first runs in Bypass Permissions mode (Full access). */
export function asksBypass(screen) {
  const lines = (dialogOf(screen) ?? []).flat();
  return lines.some((l) => /Bypass Permissions mode/.test(l)) && lines.some((l) => /^(❯\s*)?(\d\.\s*)?Yes, I accept$/.test(l)) && /enter to confirm/i.test(lines[lines.length - 1]);
}

/** What `hc` knows of a terminal: its agent's status message and kind, and the turns it has had. Null: it couldn't say. */
export async function hcState(address) {
  const r = await exec("hc", ["get", address, "--json"]);
  if (r.code !== 0) return null;
  try {
    const d = JSON.parse(r.stdout);
    return { msg: String(d.status?.msg ?? ""), kind: String(d.status?.kind ?? ""), turn: Number(d.turn) || 0 };
  } catch { return null; }
}
/**
 * May what is on its screen be the trust question? It is asked before the first turn, and `hc` reports
 * it by name when it reports anything: a permission box quotes its command there, which may say the
 * same words.
 */
export async function mayAskTrust(address) {
  const s = await hcState(address);
  return Boolean(s) && !s.turn && (!s.msg || /^trust this folder$/i.test(s.msg));
}

const slashes = (p) => String(p ?? "").replace(/\\/g, "/");
/** True when two paths name the same folder, as written (~, slashes and, on Windows, case aside). */
export const samePath = (a, b) => Boolean(a) && Boolean(b) && normal(a) === normal(b);
function normal(p, end = true) {
  let s = slashes(p).replace(/^~(?=$|\/)/, () => slashes(home()));
  if (end) s = s.replace(/(?<=.)\/+$/, "");
  return IS_WINDOWS ? s.toLowerCase() : s;
}
// Whether the dialog's folder lines are `folder`: a wrapped path may or may not have had a space at the break.
function shows(lines, folder) {
  const whole = normal(folder), [first, ...rest] = lines;
  let read = normal(first, false);
  for (const line of rest) {
    const next = IS_WINDOWS ? slashes(line).toLowerCase() : line;
    read += whole.startsWith(read + next) ? next : ` ${next}`;
  }
  return Boolean(folder) && normal(read) === whole;
}

/**
 * Answers that question with "Yes, I trust this folder". `folder`: answered only when the screen
 * names exactly this one. The screen is read right before the keys and looked at after, and only one
 * copy of the mod at a time presses them. Returns true when the question is gone, false when it was
 * pressed at and is still there, null when nothing was pressed.
 */
export const trustAt = (address, folder) => locked(`keys-${address}`, () => pressTrust(address, folder));

/** What a chat shows for the 'Continue' Herdr sent after a usage limit (keeper.js looks for it). */
export const CONTINUED = "Continued after its usage limit reset";

// ---- signs of life ----

// The copies of the mod can't always see each other's memory (keeper.js), so each module of it says
// in a file that it is there, and whoever waits on another watches that file change.
export const MODULE = uuid();
const GONE = 8000; // watched this long without a new sign: that module is gone
const AWAY = 5000; // this long without a sign of my own: my timers stood still, and I judge nobody
const stateRoot = () => `${home()}/.herdr/bots-state`;
const watched = new Map(); // module -> { sign, since }
let spoke = -Infinity, signs = 0;

/** Says this module is there. keeper.js calls it on every tick of every copy. */
export async function alive(now = Date.now()) {
  if (Math.abs(now - spoke) < 1000) return;
  if (Math.abs(now - spoke) > AWAY) watched.clear(); // asleep meanwhile: what was seen says nothing
  spoke = now;
  const path = `${stateRoot()}/alive-${MODULE}`, sign = `${now} ${++signs}`;
  try { await put(path, sign); }
  catch { try { await exec("mkdir", ["-p", stateRoot()]); await put(path, sign); } catch {} }
}

/** Is module `id` known to be gone? Only after watching it give no sign; never one that gave none at all. */
export async function gone(id, now = Date.now()) {
  if (!id || id === MODULE || Math.abs(now - spoke) > AWAY) return false;
  const sign = await readTextFile(`${stateRoot()}/alive-${id}`);
  if (sign == null) return false;
  const seen = watched.get(id);
  if (seen?.sign !== sign) { watched.set(id, { sign, since: now }); return false; }
  return now - seen.since >= GONE;
}

// A lock is an empty folder, as the version before made it, so that going back to that one never finds
// a lock it can't clear (it removes one left for 3 minutes, when it is empty). Who holds it is a folder
// beside it, `<lock>.by-<module>_<n>`, one name for each taking. $1 the locks' folder, $2 the lock, $3
// the holder's mark: takes the lock when it is free (exit 0). One left for 3 minutes is dropped first,
// but a holder that gives signs of life keeps its own for 15: it may only be slow. (One whose signs have
// stopped goes within seconds, see `gone`. `$2`/by-* is where an earlier build named its holder.)
const TAKE = `mkdir -p "$1"
[ -d "$2" ] && {
  m=3
  for x in "$2".by-* "$2"/by-*; do [ -d "$x" ] || continue; who=\${x##*by-}; [ -f "$1/alive-\${who%_*}" ] && m=15; done
  [ -n "$(find "$2" -maxdepth 0 -mmin +$m 2>/dev/null)" ] && { rmdir "$2".by-* "$2"/by-* 2>/dev/null; rmdir "$2" 2>/dev/null; }
}
mkdir "$2" && { for x in "$2".by-*; do [ -d "$x" ] && rmdir "$x"; done; mkdir "$3"; exit 0; }
exit 1`;
// $1 the lock: whether it is there, and its holders' marks.
const HOLDER = `[ -d "$1" ] || exit 1; for x in "$1".by-*; do [ -d "$x" ] && printf '%s\\n' "\${x##*.by-}"; done; true`;
let taken = 0;

/**
 * Runs `fn` while no other copy of the mod runs one under `name`; null (and nothing run) when one
 * does. A lock whose holder is known to be gone is taken (a crash). Any other expires: after 15
 * minutes when its holder gives signs of life, else after 3. Throws, with `lock` set, when the lock
 * can't be made at all.
 */
export async function locked(name, fn, { now = Date.now() } = {}) {
  const dir = stateRoot(), lock = `${dir}/${String(name).replace(/[^\w.-]/g, "_")}.lock`, mine = `${lock}.by-${MODULE}_${++taken}`;
  const take = () => exec("sh", ["-c", TAKE, "sh", dir, lock, mine]);
  // Null: not there. `mark`: its holder's, when it says.
  const holder = async () => { const r = await exec("sh", ["-c", HOLDER, "sh", lock]); return r.code === 0 ? { mark: /^[\w-]+$/m.exec(r.stdout)?.[0] } : null; };
  let r = await take();
  if (r.code !== 0) {
    const there = await holder();
    if (there) {
      if (!(await gone(there.mark?.split("_")[0], now))) return null;
      // Of all who see it gone, one removes its mark, and that one takes the lock off.
      if ((await exec("rmdir", [`${lock}.by-${there.mark}`])).code !== 0) return null;
      await exec("rmdir", [lock]);
    }
    r = await take(); // whoever had it may have just finished
    if (r.code !== 0) {
      if (await holder()) return null;
      throw Object.assign(new Error(`Herdr can't write in ${dir}: ${why(r, "mkdir failed")}`), { lock: true });
    }
  }
  try { return await fn(); }
  // (Without the mark it is somebody else's by now, and stays.)
  finally { await exec("sh", ["-c", 'rmdir "$1" 2>/dev/null && rmdir "$2"', "sh", mine, lock]); }
}

async function pressTrust(address, folder) {
  const read = async () => {
    if (!(await mayAskTrust(address))) return null;
    const q = trustPrompt(await screenAt(address));
    return q && (!folder || shows(q.folder, folder)) ? q : null;
  };
  const press = async (key) => {
    const r = await exec("hc", ["keys", address, key]);
    if (r.code !== 0) throw failed(r, "hc keys failed");
    await exec("sleep", ["0.3"]);
  };
  let q = await read(), pressed = false;
  if (!q) return null;
  // "No, exit" is the chosen one at first.
  if (!q.yes) { await press(q.below ? "down" : "up"); pressed = true; q = await read(); }
  if (!q?.yes) return pressed ? false : null;
  await press("enter");
  for (let i = 0; i < 10; i++) {
    if (!trustPrompt(await screenAt(address))) return true;
    await exec("sleep", ["0.3"]);
  }
  return false;
}

/** Answers that question for the owner who just pressed a button: yes is "1. Yes" (this once), no is Esc, which declines. */
export async function answerAt(address, yes) {
  const r = await exec("hc", ["keys", address, yes ? "1" : "esc"]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc keys failed");
}

// The OpenCode session to end for a chat id, of a deleted or closed chat too. Never the Home Chat's
// for an id that names no chat, as chatOf would give.
const sessionToEnd = (b, chat) => safeId([...allChats(b), ...entries(b.deleted), ...entries(b.closed)].find((c) => c.id === chat)?.session);
// `b`, or the bot read again when it was read before the chat was made: else nothing of it would end.
const knowing = async (b, chat) => ([...allChats(b), ...entries(b.deleted), ...entries(b.closed)].some((c) => c.id === chat) ? b : (await readBot(b.slug)) ?? b);

// A bot whose bot.json can't be read is off the list, and what it runs goes on: its terminals are
// ended, and an OpenCode turn by the session kept for its follower, where the bot does not write.
export async function stopUnread(slug) {
  const b = { slug, name: slug, home: `${root(home())}/${slug}` };
  await endEach(b, termsOf(b), null, async (t) => {
    if (t.labels?.turn) {
      const kept = await readTextFile(`${turnDir(b, t.labels.chat ?? HOME)}/config.json`);
      await endTurn(b, JSON.parse(kept ?? "{}").session, { over: true });
    }
    await signal(t);
  });
}

/** Stops what a chat is doing now, as its stop key would; the chat stays. */
export async function interrupt(b, chat = HOME) {
  b = await knowing(b, chat);
  const t = term(b, chat);
  const done = driverOf(b) === "opencode" && (await endTurn(b, sessionToEnd(b, chat)));
  if (t) await signal(t, driverOf(b) === "opencode" ? "kill" : "interrupt");
  if (done) await ended(b, chat);
}

// An OpenCode turn runs in its server: ending the program that shows it does not end it. A sub-agent
// runs in a session of its own, which can go on after the chat's turn, and a command started in the
// background outlives both. `over`: the chat's programs are ended, so those commands are too, as
// ending Claude Code's terminal ends its own. `lock`: the bot's rights are being lowered, so each
// session is first told to ask about everything: nothing goes on under the old rules.
// Gives true when it did end it.
// `onCut`: told when a turn was running and is ended by that.
// Whether `folder` is among the bots' folders and is not this bot's.
function elsewhere(b, folder) {
  const flat = (p) => `${String(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()}/`;
  return typeof folder === "string" && flat(folder).startsWith(flat(root(home()))) && !flat(folder).startsWith(flat(b.home));
}
// Whether that folder is another bot's now: only then its turn is not this bot's to end.
async function anothers(b, folder) {
  if (!elsewhere(b, folder)) return false;
  // (Renamed by hand, its old folder is gone. One that is there is a bot's, listed or not.)
  const at = String(folder).replace(/\\/g, "/").slice(root(home()).length + 1).split("/")[0];
  return (await readTextFile(`${root(home())}/${at}/bot.json`).catch(() => "")) != null;
}
async function folderOf(b, oc, session) {
  try { return JSON.parse((await exec(oc, ["api", "get", `/api/session/${session}`], { cwd: b.home, timeout: 30000 })).stdout).data.location.directory; } catch { return null; }
}
async function endTurn(b, session, { lock = false, over = lock, spare = async () => false, onCut } = {}) {
  if (!String(session ?? "").startsWith("ses_")) return;
  const oc = await find("opencode");
  if (!oc) return;
  // The id is the bot's word. A session of another bot's folder is not its to end.
  const folder = await folderOf(b, oc, session);
  if (await anothers(b, folder)) return;
  let failed = null;
  const api = async (method, path, data) => {
    const r = await exec(oc, ["api", method, path, ...(data ? ["--data", JSON.stringify(data)] : [])], { cwd: b.home, timeout: 30000 });
    if (r.code !== 0 && !/(Session|Shell)NotFound/.test(r.stdout + r.stderr)) failed ??= why(r, "opencode api failed");
    return r;
  };
  // What a list answers, or null (and it is then not known what else is running).
  const list = async (path) => {
    const r = await api("get", path);
    try { const data = JSON.parse(r.stdout).data; if (data && typeof data === "object") return data; } catch {}
    failed ??= why(r, "it didn't say what else is running");
    return null;
  };
  const kin = kinOf(api, session, () => { failed ??= "it didn't say what else is running"; });
  const tell = async (id) => { if (lock) await api("patch", `/api/session/${id}`, { permissions: opencodeRules("ask") }); };
  const end = (id) => api("post", `/api/session/${id}/interrupt`);
  if (await spare()) return;
  await tell(session);
  if (onCut && (await list("/api/session/active"))?.[session]) onCut();
  await end(session);
  const ended = new Set([session]);
  // Looked at again after some were ended: one may have started another just before.
  for (let pass = 0; pass < 2; pass++) {
    const under = [];
    for (const id of Object.keys((await list("/api/session/active")) ?? {})) if (!ended.has(id) && await kin(id)) under.push(id);
    if (under.length && (await spare())) return;
    for (const id of under) await tell(id);
    for (const id of under) { await end(id); ended.add(id); }
    if (!under.length) break;
  }
  if (over && !(await spare())) {
    // (A folder renamed by hand: what was started before is listed under its old name.)
    for (const dir of [b.home, ...(elsewhere(b, folder) ? [folder] : [])]) {
      const where = `location%5Bdirectory%5D=${encodeURIComponent(dir)}`;
      for (const x of (await list(`/api/shell?${where}`)) ?? []) {
        if (x.status === "running" && /^sh_\w+$/.test(x.id) && await kin(x.metadata?.sessionID)) await api("delete", `/api/shell/${x.id}?${where}`);
      }
    }
  }
  if (failed) throw new Error(`Couldn't stop OpenCode's turn: ${failed}. It may still be working.`);
  return true;
}

/** Says whether a session is `session` or a sub-agent under it. */
function kinOf(api, session, unknown) {
  const parents = new Map();
  return async (id) => {
    let at = id;
    for (let up = 0; up < 10 && at !== session && /^ses_\w+$/.test(at ?? ""); up++) {
      if (!parents.has(at)) {
        const r = await api("get", `/api/session/${at}`);
        let data = null;
        try { data = JSON.parse(r.stdout).data; } catch {}
        if (!data && !/SessionNotFound/.test(r.stdout + r.stderr)) unknown();
        parents.set(at, data?.parentID ?? null);
      }
      at = parents.get(at);
    }
    return at === session;
  };
}

/** Ends what one chat is running. */
export async function stop(b, chat = HOME) {
  b = await knowing(b, chat);
  const t = term(b, chat);
  // With nothing shown, an OpenCode that can't be asked (it won't start) holds nothing back.
  let done = false;
  if (driverOf(b) === "opencode") done = await endTurn(b, sessionToEnd(b, chat), { over: true }).catch((e) => { if (t) throw e; });
  if (t) await signal(t);
  if (done) await ended(b, chat);
}
// Past this many, the service is first asked what is at work, and only that is ended: asked one by
// one, a long list would hold a lowering up for as long as it is long.
const MANY = 30;
async function busyOnes(b, chats) {
  const oc = await find("opencode");
  if (!oc) return [];
  const get = async (path) => { try { return JSON.parse((await exec(oc, ["api", "get", path], { cwd: b.home, timeout: 30000 })).stdout).data ?? null; } catch { return null; } };
  const active = await get("/api/session/active");
  if (!active) return chats.slice(0, MANY); // (it can't be asked: ending each would fail as well)
  const shells = await get(`/api/shell?location%5Bdirectory%5D=${encodeURIComponent(b.home)}`);
  // What runs, and what that runs under: a sub-agent's or a command's chat is one to end.
  const busy = new Set();
  let unknown = false; // (whose it is can't be said: each is ended the long way, which says what it couldn't)
  for (const id of [...Object.keys(active), ...(Array.isArray(shells) ? shells.map((x) => x?.metadata?.sessionID) : [])]) {
    for (let at = id, up = 0; up < 10 && safeId(at) && !busy.has(at); up++) { busy.add(at); const it = await get(`/api/session/${at}`); if (!it) unknown = true; at = it?.parentID; }
  }
  if (unknown) return chats;
  return chats.filter((c) => busy.has(c.session));
}
// Ending a terminal leaves an OpenCode turn going: each chat's is ended at the server, all of them
// whatever fails for one.
async function endTurns(b, how, spare) {
  if (driverOf(b) !== "opencode") return;
  // A deleted chat waiting for its Undo may still have a turn going: that one is ended too.
  // Once per session, and only chats that have one. (The bot wrote the lists: they may be very long.)
  const all = [...allChats(b), ...entries(b.deleted).map((c) => ({ ...c, session: safeId(c.session) }))].filter((c) => c.session?.startsWith("ses_"));
  let chats = [...new Map(all.reverse().map((c) => [c.session, c])).values()].reverse();
  if (chats.length > MANY) chats = await busyOnes(b, chats);
  const its = (c) => spare && (() => spare(chatTerms(b).filter((t) => (t.labels?.chat ?? HOME) === c.id)));
  const done = await Promise.allSettled(chats.map(async (c) => { if (await endTurn(b, c.session, { over: true, ...how, spare: its(c), onCut: how?.onCut && (() => how.onCut(c)) })) await ended(b, c.id); }));
  const bad = chats.filter((_, i) => done[i].status === "rejected");
  if (bad.length) throw new Error(`${done.find((d) => d.status === "rejected").reason.message} (${bad.map((c) => c.title).join(", ")})`);
}
const chatTerms = (b) => termsOf(b).filter((t) => !t.labels?.worker);
export const termName = (b, t) => (t.labels?.worker ? `worker ${t.labels.worker}` : t.labels?.run ? "a scheduled run" : chatOf(b, t.labels?.chat ?? HOME).title);
// Ends every one of them, whatever fails for one; then what is left is named, after `before`.
async function endEach(b, terms, before = null, end = signal) {
  const left = [];
  for (const t of terms) await end(t).catch((e) => left.push(`${termName(b, t)} (${e.message.replace(/^Couldn't stop it: /, "")})`));
  const said = [before?.message, left.length ? `Couldn't stop ${left.join(", ")}. Close ${left.length > 1 ? "those terminals" : "that terminal"}.` : null].filter(Boolean);
  if (said.length) throw new Error(said.join(" "));
}
// Ends every chat of the bot (its workers go on), so the next message starts with what changed.
// With a terminal of one shown, a turn that can't be ended stops the change. With none, what kept
// the turns from being ended is returned, and the change goes on.
async function stopChats(b, how, spare) {
  const shown = chatTerms(b).length;
  let unended = null;
  try { await endTurns(b, how, spare); } catch (e) { unended = e; }
  await endEach(b, chatTerms(b), shown ? unended : null, async (t) => { if (!(await spare?.([t]))) await signal(t); });
  return unended;
}
/** Ends the terminals that still run with other rights; their next message starts them with these. */
export async function restartStale(b) {
  await rightsNow(b);
  const terms = staleTerms(b);
  let unended = null;
  for (const t of terms) {
    if (!t.labels?.worker && (driverOf(b) === "opencode" || t.labels?.rights?.startsWith("opencode:"))) await endTurn(b, sessionToEnd(b, t.labels?.chat ?? HOME), { over: true }).catch((e) => { unended ??= e; });
  }
  const tell = [];
  // (One with no label was started before the update: its rights are not known to have been lowered.)
  try { await endEach(b, terms, unended, endFor(b, tell, undefined, (t) => (t.labels?.rights ? undefined : "Stopped: restarted by you"))); }
  finally { await tellAll(tell); }
}

/**
 * Changes how the bot runs ({ agent } / { model } / { effort } / { permission }; "" is the
 * agent's own default). Running chats are ended so their next message resumes the same
 * conversation with the new choice. Another agent starts new conversations: the soul and
 * memory carry over, the chats so far stay with the agent that had them. Refused while it works.
 * A harness that only runs in a terminal can't resume: a new model alone waits for its next one.
 */
export async function configure(b, patch) {
  await rightsNow(b); // another window may have changed it
  // (Read now: a turn just over is over, though its follower is on its way out. One with no follower is
  // ended by the change, as ever.)
  if (driverOf(b) === "opencode") for (const c of chatsOf(b)) if (term(b, c.id)) await settle(b, c.id);
  if (chatsOf(b).some((c) => term(b, c.id) && statusOf(b, c.id) === "working")) throw new Error(`${b.name} is working. Change this when it has finished.`);
  const waits = driverOf(b) === "screen" && Object.keys(patch).every((k) => k === "model");
  const harness = Boolean(patch.agent) && patch.agent !== agentOf(b);
  const lowered = patch.permission !== undefined && rankOf(patch.permission || "edits") < rankOf(permissionOf(b)[0]);
  // The mode is written at once and never again: a stricter one holds from now on, whatever ending
  // the old run does. (Only a raise that comes with another harness waits for that one.)
  const early = patch.permission !== undefined && (lowered || !harness);
  // Counting it and writing the mode take no lock, so a lowering waits for nothing.
  await exec("mkdir", ["-p", stateDir(b)]);
  const names = [...Object.keys(patch), ...(harness ? ["model", "effort"] : [])]; // another harness takes these with it
  const floor = names.includes("permission") ? await choiceOf(b.slug) : 0; // above the kept one, also when the count was lost
  const mine = await update(choicesPath(b), (all) => ({ ...all, ...Object.fromEntries(names.map((k) => [k, Math.max(all[k] ?? 0, k === "permission" ? floor : 0) + 1])) }), {});
  // Said before the mode is, so that a message sent under it waits for the ending to be done.
  const ends = lowered && (driverOf(b) === "opencode");
  // (It only makes sends wait: the mode matters more.)
  if (ends) await put(endingPath(b), String(Date.now())).catch(() => {});
  if (early) {
    await writeRights(b.slug, { permission: patch.permission }, b, mine.permission);
    await showMode(b);
  }
  // The rest is written when the chats are ended: what nobody has chosen again since.
  const save = () => oneByOne(b, async () => {
    const now = await choicesOf(b), last = (k) => now[k] === mine[k];
    if (harness && !last("agent")) return;
    const keep = Object.fromEntries(Object.entries(patch).filter(([k]) => last(k) && !(k === "permission" && early)));
    if (harness) {
      Object.assign(b, { agent: patch.agent });
      Object.assign(keep, { agent: patch.agent }, last("model") ? { model: patch.model ?? "" } : {}, last("effort") ? { effort: "" } : {});
    }
    if (!Object.keys(keep).length) return;
    await writeRights(b.slug, keep, b, keep.permission === undefined ? undefined : mine.permission);
    const { permission, ...shown } = keep;
    // (The chats are read as they are now: one added meanwhile stays.)
    // (A session this app made for OpenCode, found on the way back to it, is from before a rename by
    // hand, which left the bot on another harness: kept, so that the next message puts it in the
    // history. Never another id, which may name a chat of the owner's own.)
    const next = (id) => (patch.agent === "opencode" && /^ses_bot[0-9a-f]{20}$/.test(id) ? id : newSession(b));
    await saveMeta(b, harness ? (meta) => ({ ...shown, session: next(meta.session), chats: entries(meta.chats).map((c) => ({ ...c, session: next(c.session) })),
      rooms: entries(meta.rooms).map((c) => ({ ...c, session: next(c.session) })) }) : shown);
    if (permission !== undefined) await showMode(b);
    if (keep.model) await remember(agentOf(b), keep.model, put).catch(() => {});
    await rightsNow(b);
  });
  // Chosen again meanwhile (something that ends the chats as this does), this change ends only what
  // has more than the bot may do now: the newer one ends what else it has to.
  const ending = ["permission", "agent", "effort", ...(driverOf(b) === "screen" ? [] : ["model"])];
  const spare = async (terms) => {
    const now = await choicesOf(b);
    if (!ending.some((k) => now[k] > (mine[k] ?? 0))) return false;
    await rightsNow(b);
    // (No terminal says nothing: an OpenCode turn runs at the server, and its session is ended.)
    return terms.length > 0 && !terms.some((t) => exceeds(t, permissionOf(b)[0]));
  };
  // A lowering waits for no send, so one of the same moment can be ended by it: the owner is told.
  const cut = [], onCut = lowered ? (c) => cut.push(c.title) : undefined;
  let unended = null;
  const also = (e) => { unended = unended ? new Error(`${unended.message} ${e.message}`) : e; };
  try { if (!waits) { const e = await stopChats(b, { lock: lowered, onCut }, spare); if (e) also(e); } }
  catch (e) {
    if (lowered) also(e);
    else throw early ? new Error(`Saved the mode. ${e.message}`) : e;
  }
  // Workers run with the rights the bot had when they started, and are no chats: lowering ends them.
  const tell = [];
  if (lowered) await endEach(b, termsOf(b).filter((t) => t.labels?.worker && exceeds(t, permissionOf(b)[0])), null, endFor(b, tell, spare)).catch(also);
  const kept = !(lowered && harness && unended);
  if (kept && !(early && Object.keys(patch).every((k) => k === "permission"))) await save();
  if (ends) await put(endingPath(b), "").catch(() => {});
  await tellAll(tell); // the bot is told once it is all saved
  const said = [unended?.message, cut.length ? `It stopped what ${b.name} was doing in ${cut.join(", ")}. If a message got no reply, send it again.` : null].filter(Boolean);
  if (lowered && said.length) throw new Error(`${kept ? "Saved." : "Saved the stricter mode, not the new harness."} ${said.join(" ")}`);
}

/** Ends a chat's run and points it at a new, empty conversation. */
export async function newChat(b, chat = HOME) {
  await stop(b, chat);
  await clear(b, chat);
  const old = chatOf(b, chat);
  // The conversation it replaces stays in history, as a chat of its own.
  if (chat === HOME && old.session && (await sessionFile(old.session))) {
    const kept = { id: `c${hex(6)}`, title: `Home Chat · ${isoNow().slice(5, 16).replace("T", " ")}`, session: old.session, created: isoNow(), past: true };
    await saveMeta(b, (now) => ({ chats: [...entries(now.chats), kept] }));
    // What its messages were sent with goes with it (drafts.js).
    await exec("sh", ["-c", '[ -f "$1" ] && mv -f -- "$1" "$2"; true', "sh", `${stateDir(b)}/sent-${chat}.json`, `${stateDir(b)}/sent-${kept.id}.json`]);
  }
  await saveSession(b, chat, newSession(b));
  // A side chat begun again counts as new from here (care.js).
  if (chat !== HOME) await saveMeta(b, (now) => ({ chats: entries(now.chats).map((c) => (c.id === chat ? { ...c, reopenedAt: Date.now() } : c)) }));
}
/** The owner looked at a side chat: its quiet days count from here. Written at most once a minute. */
export async function lookedAt(b, chat) {
  const c = entries(b.chats).find((x) => x.id === chat);
  if (!c || Date.now() - (c.touchedAt ?? 0) < 60000) return;
  await saveMeta(b, (now) => ({ chats: entries(now.chats).map((x) => (x.id === chat ? { ...x, touchedAt: Date.now() } : x)) }));
}

/** Adds a side chat ("a separate topic with this bot") and returns its id. */
export async function addChat(b, title) {
  const id = `c${hex(6)}`;
  const made = { id, title: String(title || "Side chat").slice(0, 60), session: newSession(b), created: isoNow() };
  await saveMeta(b, (now) => ({ chats: [...entries(now.chats), made] }));
  return id;
}

/** Closes a side chat: its run ends and it leaves the bot's list (its conversation stays with the agent). */
export async function removeChat(b, chat) {
  if (chat === HOME) return;
  await stop(b, chat);
  await clear(b, chat);
  await saveMeta(b, (now) => ({ chats: entries(now.chats).filter((c) => c.id !== chat) }));
}

// A side chat that is finished or quiet is closed, not removed: its run ends and it moves from
// bot.json `chats` to `closed`, with its session, so it opens again as it was (care.js decides which).
/** The bot's closed chats its agent can still open, oldest closed first. */
export const closedChats = (b) => entries(b.closed).filter((c) => c.agent === agentOf(b));
export async function closeChat(b, chat) {
  if (chat === HOME) return;
  await stop(b, chat);
  await clear(b, chat);
  await saveMeta(b, (now) => {
    const chats = entries(now.chats), c = chats.find((x) => x.id === chat);
    return c ? { chats: chats.filter((x) => x !== c), closed: [...entries(now.closed).filter((x) => x.id !== chat), { ...c, agent: agentOf(b), closedAt: isoNow() }] } : {};
  });
}
export async function reopenChat(b, chat) {
  await saveMeta(b, (now) => {
    const closed = entries(now.closed), c = closed.find((x) => x.id === chat);
    if (!c) return {};
    const { agent: _a, closedAt: _c, ...back } = c;
    return { closed: closed.filter((x) => x !== c), chats: [...entries(now.chats).filter((x) => x.id !== chat), { ...back, reopenedAt: Date.now() }] };
  });
}

/** Where a deleted bot's folder is kept: ~/.herdr/bots-removed. */
export const removedDir = () => `${home()}/.herdr/bots-removed`;
/** Ends every terminal of the bot, and the turns OpenCode's server runs for it; one it shows that can't be ended throws. */
export async function endBot(b) {
  await endTurns(b).catch((e) => { if (chatTerms(b).length) throw e; });
  for (const t of termsOf(b)) await signal(t);
}
/**
 * Deletes a bot: ends what it runs and moves its folder (soul, memory, items, automations) to
 * `removedDir()`, where it stays. Only a folder directly under the bots root that holds a bot.json is moved.
 */
export async function removeBot(b) {
  const dir = root(home());
  if (!b.slug || b.slug.includes("/") || b.slug.startsWith(".") || b.home !== `${dir}/${b.slug}`) throw new Error("Not a bot folder.");
  if ((await readTextFile(`${b.home}/bot.json`)) == null) throw new Error("Not a bot folder.");
  // Says so, and keeps the bot, when a turn it shows can't be ended.
  await endBot(b);
  await exec("mkdir", ["-p", removedDir()]);
  const kept = `${removedDir()}/${b.slug}-${isoNow().replace("T", "-").replace(/:/g, "")}`;
  const move = () => exec("mv", ["--", b.home, kept]);
  let r = await move();
  // What just ended may still hold the folder for a moment (Windows).
  if (r.code !== 0) { await exec("sleep", ["1"]); r = await move(); }
  if (r.code !== 0) throw new Error(`Couldn't move ${b.name}'s folder: something may still be using it. Try again. (${why(r, "mv failed")})`);
  // Another folder of the name, or this one put back, asks, with the same agent and model and no MCP server.
  await writeRights(b.slug, { permission: "ask" }, b);
  await exec("rm", ["-f", "--", toolsPath(b.slug)]);
  // The mark no longer counts, and the words not saved go with the bot.
  await exec("rm", ["-rf", "--", `${stateDir(b)}/unsaved`]);
  await exec("mkdir", ["-p", stateDir(b)]);
  await put(deletionPath(b.slug), JSON.stringify({ at: b.deletedAt ?? Date.now(), removed: true }) + "\n");
  await update(`${kept}/bot.json`, (meta) => (meta?.deletedAt ? { ...meta, deletedAt: undefined } : undefined), null);
  dropWords(`file:${b.slug}/`, `auto:${b.slug}:`);
  await clear(b);
}

// ---- conversations ----

const base = (p) => String(p ?? "").replace(/\/+$/, "").split("/").pop();
const clip = (s, n) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

// One line for a tool call, as a person would say it. Claude's tool names are
// capitalized and OpenCode's are not; their inputs name files differently.
function step(name, input) {
  const i = input ?? {};
  const file = base(i.file_path ?? i.filePath ?? i.path);
  const tool = String(name ?? "").toLowerCase();
  if (tool === "edit" || tool === "multiedit" || tool === "patch") return `Edited ${file}`;
  if (tool === "write") return `Wrote ${file}`;
  if (tool === "read") return `Read ${file}`;
  if (tool === "bash" || tool === "shell") return `Ran ${clip(i.description || i.command, 90)}`;
  if (tool === "grep" || tool === "glob") return `Searched for ${clip(i.pattern, 60)}`;
  if (tool === "webfetch") return `Fetched ${clip(i.url, 70)}`;
  if (tool === "websearch") return `Searched the web for ${clip(i.query, 60)}`;
  if (tool === "agent" || tool === "task") return `Started a helper: ${clip(i.description, 70)}`;
  return String(name ?? "Used a tool");
}

/**
 * A message without what it was carried in (hc, a paste) and the time before it. Its first characters
 * are looked at before a pattern is run: the app's engine tries even a "^" one at every place in a text.
 */
export function unwrapped(sent) {
  let s = String(sent ?? "");
  if (s.trimStart().startsWith("<hc")) s = s.replace(/^\s*<hc[^>]*>([\s\S]*)<\/hc>\s*$/, "$1");
  if (s.trimStart().startsWith("<pasted_content")) s = s.replace(/^\s*<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">\s*$/, "$2");
  s = s.trim();
  // ("y": tried at the start and nowhere else.)
  return s.replace(/^\[Herdr time: [^\]]*\]\s*/y, "");
}

// A step that failed was only tried.
const TRIED = { Edited: "Tried to edit", Wrote: "Tried to write", Read: "Tried to read", Ran: "Tried to run", "Searched the web for": "Tried to search the web for", "Searched for": "Tried to search for", Fetched: "Tried to fetch", "Started a helper:": "Tried to start a helper:" };
const tried = (said) => { const word = Object.keys(TRIED).find((k) => said.startsWith(`${k} `)); return word ? TRIED[word] + said.slice(word.length) : `${said} (failed)`; };

// What a message from the owner's side is: their words, a schedule firing, an answer on an
// item, a worker reporting, another bot writing.
// `raw`: the message as it was sent, without the time it was stamped with.
function fromOwner(id, sent, at) {
  const raw = unwrapped(sent);
  const item = readOwner(id, raw, at);
  return item && { ...item, raw };
}
function readOwner(id, raw, at) {
  let text = raw;
  // What rode along (store.js `addRider`) is not the message; its marks become a caption.
  const rode = text.startsWith("<herdr_context>") ? CONTEXT.exec(text) : null;
  const marks = rode ? [...rode[1].matchAll(/^\[Herdr mark: ([^\]]*)\]$/gm)].map((m) => m[1]) : [];
  if (rode) text = text.slice(rode[0].length).trim();
  if (!text || text.startsWith("<")) return null; // tool results, command output
  const herdr = text.startsWith("[Herdr "), said = (pattern) => (herdr ? text.match(pattern) : null);
  const items = said(/^\[Herdr items: (\w+) ([\d,]+)(?: to ([\w ]+))?\]\s*([\s\S]*)$/y);
  if (items) return { id, kind: "owner-items", verb: items[1], ns: items[2].split(",").map(Number), to: items[3] ?? "", at };
  const result = said(/^\[Herdr result: ([^\]]*)\]\s*([\s\S]*)$/y);
  if (result) return { id, kind: "sched", text: result[1], body: result[2], result: true, at };
  if (text.startsWith("[Herdr group ")) return { id, kind: "note", text: "Asked in a group", at, ask: /(?:^|\n)Original human instruction \(room message [\w-]+, ask ([\w-]+)\):/.exec(text)?.[1] }; // `ask`: which of the group's askings
  if (text.startsWith("[Herdr limit]")) return { id, kind: "note", text: CONTINUED, at };
  if (text.startsWith("[Herdr handed over]")) return { id, kind: "note", text: `Handed over: ${clip(text.replace(/^\[Herdr handed over\]\s*/, "").split("\n")[0], 80)}`, at };
  const sched = said(/^\[Herdr schedule: ([^\]]*)\]\s*([\s\S]*)$/y);
  const answer = said(/^\[Herdr item #(\d+) (answered|comment)\]\s*([\s\S]*)$/y);
  const mail = said(/^\[Herdr from ([^\]·]*?)(?: · (\w+))?\]\s*([\s\S]*)$/y);
  const worker = said(/^\[Herdr worker #(\d+) (\w+)\]\s*([\s\S]*)$/y);
  if (sched) return { id, kind: "sched", text: sched[1], body: sched[2], at };
  if (answer) return { id, kind: "user", text: answer[3].split("\n\n")[0], tag: `#${answer[1]}`, at }; // the owner's words, without what Herdr adds for the bot
  if (worker) return { id, kind: "worker", n: Number(worker[1]), type: worker[2], text: worker[3], at };
  if (mail) return { id, kind: "mail", from: mail[1].trim(), type: mail[2] ?? "", text: mail[3].replace(/\n\n\(The final message of this turn is mailed back[^)]*\)\s*$/, ""), at };
  if (text.startsWith(KICKOFF)) return { id, kind: "note", text: "Bot created", at };
  if (text.startsWith("[Request interrupted")) return { id, kind: "note", text: "Interrupted", at };
  return { id, kind: "user", text, at, marks };
}

// What a write to an item's file did, from the words written: "added" | "asked" | "done" | "canceled" | "commented" | "linked" | "updated".
function itemVerb(name, input) {
  const wrote = name === "Write" ? String(input?.content ?? "") : name === "Edit" ? String(input?.new_string ?? "") : (input?.edits ?? []).map((e) => e.new_string).join("\n");
  const status = /"status"\s*:\s*"([a-z_-]+)"/.exec(wrote)?.[1]?.replace("-", "_");
  if (name === "Write") return status === "needs_you" ? "added-asked" : "added";
  if (status === "done" || status === "canceled") return status;
  if (status === "needs_you") return "asked";
  if (/"by"\s*:\s*"bot"/.test(wrote)) return "commented";
  if (/"links"\s*:/.test(wrote) && !/"status"/.test(wrote)) return "linked";
  return status ? `moved:${status}` : "updated";
}

/**
 * Claude Code's own line when a plan's usage limit stops a turn, as Orca reads it:
 * { reset: ms | null, window: "session" | "weekly" | "" }, or null for any other text.
 */
export function limitOf(text) {
  const t = String(text ?? "").trim();
  if (t.length > 2000) return null; // the line is Claude Code's own, and short
  const old = /^Claude AI usage limit reached\|(\d{9,11})\s*$/.exec(t);
  if (old) return { reset: Number(old[1]) * 1000, window: "" };
  const hit = /^You(?:'|’)ve hit your ((?:[\w-]+ )*)limit\b/.exec(t);
  const pooled = /all available accounts have exhausted a shared session or weekly usage limit/i.test(t);
  if (!hit && !pooled) return null;
  const window = /week/i.test(hit?.[1] ?? "") ? "weekly" : /session|5-hour/i.test(hit?.[1] ?? "") ? "session" : "";
  const iso = /earliest reset at (\S+)/.exec(t);
  if (iso && Number.isFinite(Date.parse(iso[1]))) return { reset: Date.parse(iso[1]), window };
  const at = /resets (?:(\w{3}) (\d{1,2}),? (?:(\d{4}),? )?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(t);
  if (!at) return { reset: null, window };
  const d = new Date();
  if (at[1]) { const m = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(at[1].toLowerCase()); if (m >= 0) d.setMonth(m, Number(at[2])); if (at[3]) d.setFullYear(Number(at[3])); }
  d.setHours((Number(at[4]) % 12) + (at[6].toLowerCase() === "pm" ? 12 : 0), Number(at[5] ?? 0), 0, 0);
  if (!at[1] && d.getTime() < Date.now() - 60000) d.setDate(d.getDate() + 1); // "resets 3am", said in the evening
  return { reset: d.getTime(), window };
}

// What of a line is never drawn and can be any size: pictures, and the whole of an edited file.
// (awk rules: sed takes seconds over a few screenshots. The backslashes of its pattern are made here:
// on Windows a script's doubled ones do not all reach Git's sh.)
export const STRIP = String.raw`BEGIN { b = sprintf("%c%c", 92, 92); edited = "\"originalFile\":\"[^\"" b "]*(" b ".[^\"" b "]*)*\"" }
length($0) > 1000 {
  gsub(/"data":"[A-Za-z0-9+\/=]+"/, "\"data\":\"\""); gsub(/"base64":"[A-Za-z0-9+\/=]+"/, "\"base64\":\"\"")
  if (index($0, "\"originalFile\":\"")) gsub(edited, "\"originalFile\":null")
}`;
// A session file only grows, so a read starts at the line the one before it ended on, and no earlier
// line is read again. Claude's file also holds whole API requests (hundreds of KB a turn): only the
// turns are kept, and the few other lines the step cards are made from (cards.js takes them from this
// read, so that the file is read once). A message sent while it works is no user line but a
// "queued_command" attachment.
// Printed: "#first <bytes> <start>" of the line the read began on, the turns (the newest N; one on the
// file's last line, which may still be growing, is marked "+"), and "#last <offset> <bytes> <start>"
// of that last line, its offset counted from where the read began.
const KEPT = ['"type":"user"', '"type":"assistant"', '"type":"queued_command"',
  '"type":"task_status"', '"subtype":"compact_boundary"', '"subtype":"api_error"', '"subtype":"turn_duration"'];
const READ = `exec < "$3" || exit 2; tail -c "+$(($1 + 1))" | LC_ALL=C awk -v BINMODE=3 -v N="$2" '
NR == 1 { print "#first " length($0) " " substr($0, 1, 200) }
{ if (NR > 1) at += size + 1; size = length($0); start = substr($0, 1, 200)
  if (held != "") ring[n++ % N] = held
  held = "" }
index($0, "\\"type\\":\\"api-request") || !(${KEPT.map((k) => `index($0, ${JSON.stringify(k)})`).join(" || ")}) { next }
# (Its pictures stay in the file: a script that is given megabytes is ended before it is through them.)
${STRIP}
{ held = $0 }
END { for (i = n > N ? n - N : 0; i < n; i++) print ring[i % N]
  if (held != "") print "+" held
  print "#last " at + 0 " " size + 0 " " start }'`;
// The chats read last: { off or done, lines, growing, items, epoch, total }. `epoch` is the same while
// lines are only added to what was read, and `total` counts them, for one who takes them as they come.
const tails = new Map(), TAILS = 6;
let epochs = 0;
/** What the last read of a session's conversation left of its lines, or null. */
export const tailOf = (path, last = 400) => tails.get(`${last}\n${path}`) ?? null;
const keepTail = (key, next) => {
  tails.delete(key);
  tails.set(key, next);
  if (tails.size > TAILS) tails.delete(tails.keys().next().value);
  return next;
};
// The same lines READ keeps.
const turnLine = (l) => !l.includes('"type":"api-request') && KEPT.some((k) => l.includes(k));

// A file the app can read itself (up to 1 MiB) needs no program, and only what was added to it is
// looked at again. Null: it can't be read that way (too big, not there, not readable).
const TEXT_MOST = 1 << 20; // the app refuses a longer one, at once
async function textLines(path, last, parsing) {
  let text;
  try { text = await readTextFile(path); } catch { return null; } // the program says what is wrong, if anything is
  if (text == null || text.length > TEXT_MOST) return null;
  parsing?.(true);
  const key = `${last}\n${path}`, had = tails.get(key);
  const grown = had?.done != null && text.startsWith(had.done);
  const end = text.lastIndexOf("\n") + 1;
  const fresh = text.slice(grown ? had.done.length : 0, end).split("\n").filter(turnLine);
  const lines = (grown ? had.lines.concat(fresh) : fresh).slice(-last);
  const rest = text.slice(end), growing = turnLine(rest) ? rest : "";
  return keepTail(key, { done: text.slice(0, end), lines, growing, items: grown && !fresh.length && had.growing === growing ? had.items : null,
    epoch: grown ? had.epoch : ++epochs, total: grown ? had.total + fresh.length : fresh.length });
}

async function sessionLines(path, last, strict, parsing) {
  const key = `${last}\n${path}`;
  for (;;) {
    const had = tails.get(key);
    parsing?.(false);
    const r = await exec("sh", ["-c", READ, "sh", String(had?.off ?? 0), String(last), path]);
    if (r.code !== 0) {
      if (strict) throw new Error(r.stderr.trim() || `reading ${path} failed (${r.code})`);
      return null;
    }
    parsing?.(true);
    const fresh = [];
    let first = null, end = null, growing = "";
    // (The "s": JSON leaves U+2028 and U+2029 as they are, and a plain "." stops at them.)
    for (const line of r.stdout.split("\n")) {
      // (The first character first: the app's engine tries a pattern at every place in a line.)
      const mark = line[0] === "#" ? /^#(first|last) (.*)$/s.exec(line) : null;
      if (mark?.[1] === "first") first = /^(\d+) (.*)$/s.exec(mark[2]);
      else if (mark) end = /^(\d+) (\d+) (.*)$/s.exec(mark[2]);
      else if (line[0] === "+") growing = line.slice(1);
      else if (line) fresh.push(line);
    }
    // The line it began on is not the one it was: the file was rewritten, so all of it is read.
    if (had?.off && !(first && Number(first[1]) >= had.size && first[2].startsWith(had.start))) { tails.delete(key); continue; }
    const lines = had?.off ? had.lines.concat(fresh).slice(-last) : fresh;
    const same = had && !fresh.length && had.growing === growing;
    const next = { off: (had?.off ?? 0) + Number(end?.[1] ?? 0), size: Number(end?.[2] ?? 0), start: end?.[3] ?? "", lines, growing, items: same ? had.items : null,
      epoch: had?.off != null ? had.epoch : ++epochs, total: had?.off ? had.total + fresh.length : fresh.length };
    return keepTail(key, next);
  }
}

/** A Claude session's conversation (see `transcript`). `last`: only its final lines. */
export async function claudeTranscript(session, last = 400, strict = false, parsing = null, pause = null) {
  const path = await sessionFile(session);
  if (!path) return [];
  const most = Number(last) || 400, read = (await textLines(path, most, parsing)) ?? (await sessionLines(path, most, strict, parsing));
  if (!read) return [];
  const lines = () => (read.growing ? [...read.lines, read.growing] : read.lines).slice(-most);
  if (!read.items) {
    const all = lines();
    read.items = pause && isHeavy(all) ? await inStretches(all, pause) : itemsOf(all);
  }
  return [...read.items];
}

// $1 the message's id, $2 the session file: how many of the lines READ keeps are from that message on.
const SINCE = `LC_ALL=C awk -v BINMODE=3 -v want="\\"uuid\\":\\"$1\\"" 'index($0, "\\"type\\":\\"api-request") { next }
${KEPT.map((k) => `index($0, ${JSON.stringify(k)})`).join(" || ")} { if (!found && index($0, want)) found = 1; if (found) n++ } END { print n + 0 }' "$2"`;
/** How many lines back from its end a session's message of this id is, for `claudeTranscript`; 0: not found. */
export async function linesSince(session, id) {
  const path = await sessionFile(session);
  if (!path || !/^[\w-]+$/.test(id)) return 0;
  const r = await exec("sh", ["-c", SINCE, "sh", id, path]);
  return r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
}

/** Where the session's file is, when it has been found: no program is started. */
export const sessionPath = (session) => files.get(session) ?? null;

function itemsOf(lines) {
  const read = itemReader();
  for (const line of lines) read.line(line);
  return read.items;
}

// The same for a long read, with `pause` between stretches: Herdr ends a script at about 50 ms, and
// nothing after that runs.
export const STRETCH = { lines: 100, chars: 1 << 20, ms: 15 };
/** Too much to work through in one stretch of script. */
export const isHeavy = (lines) => lines.length > 400 || lines.reduce((sum, l) => sum + l.length, 0) > STRETCH.chars;
async function inStretches(lines, pause) {
  const read = itemReader();
  let n = 0, chars = 0, began = Date.now();
  for (const line of lines) {
    read.line(line);
    chars += line.length;
    if (++n >= STRETCH.lines || chars >= STRETCH.chars || Date.now() - began >= STRETCH.ms) { await pause(); n = 0; chars = 0; began = Date.now(); }
  }
  return read.items;
}

/** Takes a session's lines in order: `line(text)` adds what it shows to `items`. */
function itemReader() {
  const items = [];
  const textOf = (content) => (typeof content === "string" ? content : (content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n"));
  // One delivery can be logged both ways: its lines name each other. The same words sent twice are two.
  const heard = new Set();
  const owner = (ids, text, at, queued, prompt) => {
    const same = ids.filter(Boolean), twin = same.some((id) => heard.has(id));
    for (const id of same) heard.add(id);
    if (twin) return;
    const item = fromOwner(ids[0], text, at);
    // `prompt`: which turn it began, for a reply still being written (stream.js).
    if (item) items.push({ ...item, ...(queued ? { queued } : {}), ...(prompt ? { prompt } : {}) }); // queued: it arrived during a turn and starts none
  };
  const line = (raw) => {
    let d;
    try { d = JSON.parse(raw); } catch { return; }
    const m = d.message, a = d.attachment, at = Date.parse(d.timestamp) || 0;
    if (d.isSidechain || d.isMeta || d.isCompactSummary) return; // a compaction's summary is nobody's message
    if (a?.type === "queued_command" && a.commandMode === "prompt" && !a.isMeta) owner([d.uuid, a.source_uuid, a.delivery_id], textOf(a.prompt), at, true);
    if (!m) return;
    if (d.type === "user") {
      owner([d.uuid, d.source_uuid, d.delivery_id], textOf(m.content), at, false, d.promptId);
    } else if (d.type === "assistant") {
      (m.content ?? []).forEach((c, n) => {
        // A reply that is only NO_REPLY tells nobody; nor does what Claude Code says by itself when a stopped chat resumes.
        const said = c.type === "text" && c.text.trim() !== "No response requested." ? quiet(c.text) : null;
        const error = Boolean(d.isApiErrorMessage || d.apiError); // "Not logged in" is shown, and is no reply
        const limit = said ? limitOf(said.text) : null;
        if (limit) items.push({ id: `${d.uuid}-${n}`, kind: "limit", text: said.text.split("|")[0].trim(), reset: limit.reset, window: limit.window, at });
        else if (said?.text.trim()) items.push({ id: `${d.uuid}-${n}`, kind: "text", text: said.text, at, ...(error ? { error } : {}) });
        if (c.type === "tool_use") {
          // A write to items/<n>.json is the bot changing its task board: shown as a note, not a step.
          const item = String(c.input?.file_path ?? "").match(/\/items\/(\d+)\.json$/);
          if (item && ["Write", "Edit", "MultiEdit"].includes(c.name)) items.push({ id: `${d.uuid}-${n}`, kind: "item", n: Number(item[1]), verb: itemVerb(c.name, c.input), text: c.name === "Write" ? "Added" : "Updated", at });
          else items.push({ id: `${d.uuid}-${n}`, kind: "step", text: step(c.name, c.input), at });
        }
      });
    }
  };
  return { items, line };
}

// `opencode run` (how earlier versions sent) wrapped an argument that has a space in quotes, and
// escaped those inside. What Bots sends starts with its stamp, or with "/" for a command.
const unquoted = (text) => (/^"(\[Herdr time: |\/)[\s\S]*"$/.test(text ?? "") ? text.slice(1, -1).replace(/\\"/g, '"') : text);

async function opencodeTranscript(b, session) {
  if (!String(session ?? "").startsWith("ses_")) return [];
  const r = await exec(await resolve("opencode"), ["session", "export", session], { cwd: b.home });
  const from = r.stdout.indexOf("{");
  if (r.code !== 0 || from < 0) return []; // no session yet
  const items = [];
  for (const m of JSON.parse(r.stdout.slice(from)).messages ?? []) {
    if (m.type === "user") {
      const item = fromOwner(m.id, unquoted(m.text), m.time?.created);
      if (item) items.push(item);
    } else if (m.type === "assistant") {
      const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : Array.isArray(m.content) ? m.content : [];
      const at = m.time?.completed ?? m.time?.created ?? 0;
      let refused = false;
      parts.forEach((c, n) => {
        const said = c.type === "text" ? quiet(c.text) : null;
        if (said?.text.trim()) items.push({ id: `${m.id}-${n}`, kind: "text", text: said.text, at });
        if (c.type === "tool") {
          const did = step(c.tool ?? c.name, c.input ?? c.state?.input);
          items.push({ id: `${m.id}-${n}`, kind: "step", text: c.state?.status === "error" ? tried(did) : did, at });
        }
        refused ||= c.type === "tool" && c.state?.status === "error" && /declined/i.test(c.state.error?.message ?? "");
      });
      // A refusal ends the turn, and OpenCode calls that "Step interrupted".
      if (refused) items.push({ id: `${m.id}-error`, kind: "error", text: "Not run: you didn't allow it." });
      else if (m.error?.message) items.push({ id: `${m.id}-error`, kind: "error", text: m.error.message });
    }
  }
  return items;
}

/**
 * A chat's conversation so far, oldest first:
 * { id, kind: "user" | "text" | "step" | "item" | "note" | "sched" | "mail" | "worker" | "error" | "screen", text, at }.
 */
/**
 * `strict` (the chat being looked at): a read that fails throws, where the others take it for nothing said.
 * `parsing(on)`: told when the output is in hand and only script is left to run, and when it is not.
 * `last`: how many of a Claude session's final lines are read. `pause`: for a long read, awaited
 * between the stretches it is parsed in.
 */
export async function transcript(b, chat = HOME, { strict = false, parsing = null, last = 400, pause = null } = {}) {
  const session = chatOf(b, chat).session;
  const driver = driverOf(b);
  if (driver === "opencode") {
    if (!(await waitsStopped(b, chat))) return opencodeTranscript(b, session);
    if (strict) throw new Error("OpenCode's service is stopped in the middle of a turn here. Start it (opencode service start), or press Stop.");
    return [];
  }
  if (driver === "claude") return claudeTranscript(session, last, strict, parsing, pause);
  const t = term(b, chat); // any other agent: its chat is what its terminal shows
  return t ? [{ id: `screen-${t.address}`, kind: "screen", text: (await screenAt(t.address, 200)).trimEnd(), at: Date.now() }] : [];
}

// ---- items: the bot's task board, items/<n>.json, written by the bot ----

const lastDirs = new Map();
/**
 * The *.json files (dot files too) of several folders, in one process however many there are: on
 * Windows each one costs, so nothing is started per folder or per file. A Map of folder ->
 * [{ file, mtime }] (null for a folder that is there and can't be listed: `cantList` says so until
 * it can), or null when they couldn't be listed just now.
 */
export async function listDirs(dirs) {
  // One `ls` over the folders that are there; only if it fails, one each to tell which of them it was.
  // GNU stat first (Linux and Git Bash): its `-f` prints file system facts before failing. BSD stat rejects -c silently.
  const r = await exec("sh", ["-c", 'n=$#; for d do [ -d "$d" ] && set -- "$@" "$d"; done; shift $n; [ $# = 0 ] || ls "$@" >/dev/null 2>&1 || for d do ls "$d" >/dev/null 2>&1 || echo "!$d"; done; n=$#; for d do for f in "$d"/*.json "$d"/.*.json; do [ -f "$f" ] && set -- "$@" "$f"; done; done; shift $n; [ $# = 0 ] || stat -c "%Y %n" "$@" 2>/dev/null || stat -f "%m %N" "$@" 2>/dev/null; true', "sh", ...dirs]);
  if (r.code !== 0) return null;
  const out = new Map(dirs.map((d) => [d, []]));
  // Git's sh may write a folder another way than it was given (slashes, the drive letter's case).
  const known = new Map(dirs.map((d) => [normal(d), { dir: d, list: out.get(d) }]));
  const shut = new Set();
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("!")) { const it = known.get(normal(line.slice(1).trimEnd())); if (it) shut.add(it.dir); continue; }
    const m = /^(\d+) (.+)\/([^/]+)$/.exec(line.trimEnd());
    const list = m && known.get(normal(m[2]))?.list;
    if (list && !list.some((x) => x.file === m[3])) list.push({ file: m[3], mtime: Number(m[1]) * 1000 });
  }
  for (const d of dirs) if (shut.has(d)) { out.set(d, null); unlisted.add(normal(d)); } else unlisted.delete(normal(d));
  return out;
}
const unlisted = new Set();
/** True while a folder is there and the last look could not list it: what is shown of it is what was read before. */
export const cantList = (dir) => unlisted.has(normal(dir));
// Every *.json file in a folder: [{ file, raw, data, mtime }], skipping ones that don't hold a JSON object.
// `listed`: what listDirs already found, for several folders at once.
export async function readJsonDir(dir, listed = null) {
  const files = (listed?.has(dir) ? listed : await listDirs([dir]))?.get(dir);
  if (!files) return lastDirs.get(dir) ?? []; // it couldn't be read just now: as it was
  const read = await Promise.all(files.filter((f) => !f.file.startsWith(".")).sort((a, b) => (a.file < b.file ? -1 : 1)).map(async ({ file, mtime }) => {
    try {
      const raw = await readTextFile(`${dir}/${file}`);
      const data = JSON.parse(raw);
      return data && typeof data === "object" && !Array.isArray(data) ? { file, mtime, raw, data } : null;
    } catch { return null; }
  }));
  const out = read.filter(Boolean);
  lastDirs.set(dir, out);
  return out;
}

export const ITEM_STATUSES = ["needs_you", "working", "waiting", "planned", "done", "canceled"];
export const STATUS_NAMES = { needs_you: "Needs you", working: "In progress", waiting: "Waiting", planned: "Planned", done: "Done", canceled: "Canceled" };
/** Days without a change after which an open item counts as stale: the bot's own setting (3, 5, 7, 14, or 0 for never), Orca's default being 5. */
export const STALE_CHOICES = [3, 5, 7, 14, 0];
export const staleDays = (b) => (STALE_CHOICES.includes(b.stale) ? b.stale : 5);
/** Orca's limits on an item and on what it asks. */
export const ITEM_LIMITS = { title: 200, description: 20000, done_means: 2000, links: 50, questions: 5, options: 8, question: 500, option: 150, detail: 500, wait: 200 };

/** Where the mod keeps what a bot must not be able to rewrite: its memory as last recorded, its history, look-around state, run results. */
export const stateDir = (b) => `${home()}/.herdr/bots-state/${b.slug}`;

// A question the bot put on an item. `ask` in its file is one, or a list of them. An option is words, or { label, detail }.
function askOf(a) {
  if (!a || typeof a.question !== "string" || !a.question.trim()) return null;
  const options = (Array.isArray(a.options) ? a.options : []).slice(0, ITEM_LIMITS.options).map((o) => (o && typeof o === "object"
    ? { label: String(o.label ?? o.text ?? "").slice(0, ITEM_LIMITS.option), detail: String(o.detail ?? "").slice(0, ITEM_LIMITS.detail) }
    : { label: String(o).slice(0, ITEM_LIMITS.option), detail: "" })).filter((o) => o.label);
  return {
    context: a.context ? String(a.context) : "", question: a.question.slice(0, ITEM_LIMITS.question), options,
    recommended: Number.isInteger(a.recommended) && a.recommended >= 0 && a.recommended < options.length ? a.recommended : null,
    multi: a.multi === true,
  };
}

/** The bot's items, newest first. `live`: the numbers of the items a worker is running for now. */
export async function listItems(b, live = new Set(), listed = null) {
  const found = await readJsonDir(`${b.home}/items`, listed);
  const now = Date.now(), days = staleDays(b);
  // What stays of an item handed on (reassignItem) keeps its number taken and is otherwise not there.
  const moved = [];
  const list = found.filter(({ file, data }) => !data.moved_to || !moved.push(Number(data.n) || Number(file.replace(/\D+/g, "")) || 0)).map(({ file, data, mtime }) => {
    const raw = String(data.status ?? "planned").replace("-", "_");
    const status = ITEM_STATUSES.includes(raw) ? raw : "planned";
    const n = Number(data.n) || Number(file.replace(/\D+/g, "")) || 0;
    const asks = (Array.isArray(data.ask) ? data.ask : [data.ask]).map(askOf).filter(Boolean).slice(0, ITEM_LIMITS.questions);
    const until = data.snoozed_until ? Date.parse(String(data.snoozed_until)) : NaN;
    const open = status !== "done" && status !== "canceled";
    const snoozed = open && Number.isFinite(until) && until > now ? until : null;
    // Stale, as Orca counts it: from the last change (or the end of a snooze); Planned waits three times
    // as long; In progress and Waiting only while no worker runs for them.
    const since = Math.max(mtime, Number.isFinite(until) && until <= now ? until : 0);
    const patience = days * 86400000 * (status === "planned" ? 3 : 1);
    const stale = open && !snoozed && days > 0 && since > 0 && now - since > patience && !((status === "working" || status === "waiting") && live.has(n));
    return {
      file, mtime, n, title: String(data.title ?? "Untitled").slice(0, ITEM_LIMITS.title), status,
      done_means: data.done_means ? String(data.done_means).slice(0, ITEM_LIMITS.done_means) : "",
      description: data.description ? String(data.description).slice(0, ITEM_LIMITS.description) : "",
      waiting_on: data.waiting_on ? String(data.waiting_on) : "",
      close_note: data.close_note ? String(data.close_note) : "",
      asks: status === "needs_you" ? asks : [], ask: status === "needs_you" ? asks[0] ?? null : null,
      snoozed, stale, chat: data.chat ? String(data.chat) : HOME,
      assignee: data.assignee === "owner" ? "owner" : "", // handed back: the bot leaves it alone
      links: Array.isArray(data.links) ? data.links.map(String).slice(0, ITEM_LIMITS.links) : [],
      activity: Array.isArray(data.activity) ? data.activity.filter((a) => a && a.text).map((a) => ({ at: a.at ? String(a.at) : "", text: String(a.text), by: ["bot", "owner", "herdr"].includes(a.by) ? a.by : "", ...(a.delivered ? { delivered: true } : {}) })) : [],
    };
  }).sort((x, y) => y.n - x.n);
  Object.defineProperty(list, "moved", { value: moved.sort((x, y) => x - y) });
  return list;
}

/**
 * Gives the bot `items.md`: all its items and workers in one file it can read at once, so it has
 * no reason to open every file (or loop over them with a shell command, which may stop to ask).
 * `workers`: work.js `listWorkers`.
 */
export async function writeDigest(b, items, workers = []) {
  const line = (i) => `- #${i.n} ${i.title}${i.status === "needs_you" && i.ask ? ` — asked: ${i.ask.question}` : ""}${i.status === "waiting" && i.waiting_on ? ` — waiting on: ${i.waiting_on}` : ""}${i.snoozed ? ` — snoozed until ${isoNow(new Date(i.snoozed)).replace("T", " ").slice(0, 16)}` : ""}${i.assignee ? " — handed to your owner: leave it" : ""}${i.stale ? " — stale" : ""}${i.close_note ? ` — ${i.status}: ${i.close_note}` : ""}`;
  const open = items.filter((i) => i.status !== "done" && i.status !== "canceled").sort((x, y) => x.n - y.n);
  const shut = items.filter((i) => i.status === "done" || i.status === "canceled").slice(0, 20);
  const part = (title, list) => (list.length ? [`## ${title}`, ...list.map(line), ""] : []);
  const text = ["# Your items", "", "Generated by Herdr from `items/*.json` whenever one changes. Read this instead of opening every file; to change an item, edit its own file (`items/<n>.json`).", "",
    ...(items.length ? [] : ["(none yet)", ""]),
    ...(items.moved?.length ? [`Numbers of items you handed on, not to be used again: ${items.moved.join(", ")}.`, ""] : []),
    ...part("Needs you", open.filter((i) => i.status === "needs_you")), ...part("In progress", open.filter((i) => i.status === "working")),
    ...part("Waiting", open.filter((i) => i.status === "waiting")), ...part("Planned", open.filter((i) => i.status === "planned")),
    ...part(`Closed (latest ${shut.length})`, shut),
    ...(workers.length ? ["# Your workers", "", ...workers.slice(0, 20).map((w) => `- worker ${w.n} "${w.title}": ${w.status}${w.item ? `, for item ${w.item}` : ""}${w.branch ? `, branch ${w.branch}` : ""}${w.pr?.line ? `, ${w.pr.line}` : ""}`), ""] : [])].join("\n");
  await put(`${b.home}/items.md`, text);
}

// Rewrites an item file, keeping whatever else the bot put in it.
export async function patchItem(b, item, change) {
  const path = `${b.home}/items/${item.file}`;
  const raw = await readTextFile(path);
  const data = JSON.parse(raw ?? "{}");
  change(data);
  await writeTextFile(path, JSON.stringify(data, null, 2) + "\n", raw);
}
const note = (d, entry) => { d.activity = [...(Array.isArray(d.activity) ? d.activity : []), { at: isoNow(), ...entry }]; };

let mailer = null;
/** How what Herdr tells a bot is sent (mail.js `mail`: held while the bot is paused or its chat can't take it). */
export const setMailer = (fn) => { mailer = fn; };
const tell = (b, text, chat = HOME) => (mailer ? mailer(b, text, chat) : send(b, text, chat));

const CHECK = (ns) => `Check ${ns.length === 1 ? `items/${ns[0]}.json` : "the items' files"} before acting: items may have changed since, and mail can repeat. If nothing needs doing, end the turn without a chat reply.`;

/**
 * The owner's answers to an item's questions, sent as one comment: recorded on the item, the
 * answered questions taken off it (the item is In progress again once none is left), then told to the bot.
 * `answers`: [{ question, answer }].
 */
export async function answerItem(b, item, answers) {
  const asked = new Set(answers.map((a) => a.question));
  const lines = answers.length === 1 && item.asks.length === 1 ? answers[0].answer : answers.map((a) => `${a.question} → ${a.answer}`).join("\n");
  let left = 0;
  await patchItem(b, item, (d) => {
    const rest = (Array.isArray(d.ask) ? d.ask : [d.ask]).filter((a) => a && !asked.has(a.question));
    left = rest.length;
    d.ask = rest.length ? rest : null;
    if (!rest.length) d.status = "working"; // nothing left to decide
    d.snoozed_until = null; delete d.assignee;
    note(d, { by: "owner", text: lines });
  });
  const sent = await tell(b, `[Herdr item #${item.n} answered] ${lines}\n\n${left
    ? `Your owner answered ${answers.length === 1 ? "one of your questions" : "some of your questions"} on item ${item.n} "${item.title}"; the rest still wait on them, so the item stays Needs you.`
    : `Your owner answered your question on item ${item.n} "${item.title}", and the item is In progress again: carry on with that answer. If your question still stands, set it to Needs you again with only what's left.`}\n${CHECK([item.n])}`, item.chat);
  // Marked only once it was handed to the agent (not queued, not in doubt). A mark that fails to
  // save just leaves the answer without "Delivered": it was sent, and saying otherwise would be worse.
  if (sent !== "held" && sent !== "unsure") await patchItem(b, item, (d) => { const a = [...(d.activity ?? [])].reverse().find((x) => x.by === "owner" && x.text === lines); if (a) a.delivered = true; }).catch(() => {});
}

/** The owner's comment on an item: recorded on it, then sent to the bot. A reply to a Needs you item moves it to In progress; any comment ends a snooze. */
export async function commentItem(b, item, text) {
  const replied = item.status === "needs_you";
  await patchItem(b, item, (d) => {
    note(d, { by: "owner", text });
    if (replied) { d.status = "working"; d.ask = null; }
    delete d.assignee; // the owner writes to the bot about it: it is the bot's again
    if (d.snoozed_until) { d.snoozed_until = null; note(d, { by: "herdr", text: "Back from snooze early" }); }
  });
  await tell(b, `[Herdr item #${item.n} comment] ${text}${replied
    ? `\n\nYour owner replied to your question on item ${item.n} "${item.title}", so the item moved to In progress. If their reply doesn't answer it, set it to Needs you again with only what's left.` : ""}\n${CHECK([item.n])}`, item.chat);
}

const VERBS = { done: "marked it Done", canceled: "canceled it" };
/**
 * The owner moves items by hand (one write per item, one message to the bot for all of them).
 * `note_`: the reason for a cancel, or what a Waiting item waits on.
 */
export async function setItemStatus(b, items, status, note_ = "") {
  const list = (Array.isArray(items) ? items : [items]).filter((i) => i.status !== status || status === "waiting");
  if (!list.length) return;
  if (status === "canceled" && !note_.trim()) throw new Error("Canceling needs a reason.");
  if (status === "waiting" && !note_.trim()) throw new Error("Say what it is waiting on.");
  if (status === "waiting" && (note_.length > ITEM_LIMITS.wait || note_.includes("\n"))) throw new Error(`Keep the wait to one line (up to ${ITEM_LIMITS.wait} characters).`);
  // What the owner closed is kept where the bot can't write: care.js never takes it back.
  if (status === "done" || status === "canceled") {
    await exec("mkdir", ["-p", stateDir(b)]);
    await update(`${stateDir(b)}/owner-closed.json`, (now) => ({ ...now, ...Object.fromEntries(list.map((i) => [i.n, Date.now()])) }), {});
  }
  const lines = [];
  for (const item of list) {
    const was = item.status === "done" || item.status === "canceled";
    const verb = VERBS[status] ?? (was ? `reopened it as ${STATUS_NAMES[status]}` : `moved it to ${STATUS_NAMES[status]}${note_ ? `: "${note_}"` : ""}`);
    await patchItem(b, item, (d) => {
      d.status = status; d.snoozed_until = null; delete d.assignee;
      if (status !== "needs_you") d.ask = null;
      if (status === "done" || status === "canceled") d.close_note = note_ || d.close_note || null;
      if (status === "waiting") d.waiting_on = note_;
      note(d, { by: "owner", text: `${status === "done" ? "marked this done" : status === "canceled" ? "canceled this" : was ? "reopened this" : `moved this to ${STATUS_NAMES[status]}`}${note_ ? `: ${note_}` : ""}` });
    });
    lines.push(`- item ${item.n} "${item.title}": ${verb}${status === "canceled" && note_ ? ` ("${note_}")` : ""}`);
  }
  const next = status === "done" || status === "canceled" ? "If something linked to a closed item is still running, stop or redirect it."
    : status === "waiting" ? "A Waiting item waits on what its note says: leave it until that happens, and don't start work on it." : "Pick a moved item up from there.";
  const ns = list.map((i) => i.n);
  // One message per chat that made the items (the Home Chat for most).
  const chats = [...new Set(list.map((i) => i.chat))];
  let untold = null; // one that can't be told doesn't lose the rest
  for (const chat of chats) {
    const mine = list.filter((i) => i.chat === chat);
    await tell(b, `[Herdr items: ${status} ${mine.map((i) => i.n).join(",")}]\nYour owner changed ${mine.length === 1 ? `item ${mine[0].n} "${mine[0].title}"` : `${mine.length} items`}:\n${lines.filter((l) => mine.some((i) => l.startsWith(`- item ${i.n} `))).join("\n")}\n${next}\n${CHECK(ns)}`, chat).catch((e) => { untold ??= e; });
  }
  if (untold) throw untold;
}

/** Hides items until a time (ms), or brings them back (null). Their status stays, and the bot is not told. */
export async function snoozeItem(b, items, until) {
  for (const item of Array.isArray(items) ? items : [items]) {
    await patchItem(b, item, (d) => {
      d.snoozed_until = until ? isoNow(new Date(until)) : null;
      note(d, { by: "owner", text: until ? `snoozed this until ${isoNow(new Date(until)).replace("T", " ").slice(0, 16)}` : "unsnoozed this" });
    });
  }
}

// ---- handing an item on ----

const HELD_BY_WORKER = ["requested", "starting", "running", "asked"];
/**
 * Hands an item of `from` to another bot (`to`: that bot) or back to the owner (`to`: "owner").
 * Returns { slug, n }: where it is now. The file is renamed aside first and removed only once the
 * copy is written, so a handover cut short neither loses nor doubles it (see recoverMoves).
 * `by`: "owner" (the app) or "bot" (requests/reassign.json); `why` rides along.
 */
export async function reassignItem(from, item, to, { by = "owner", why: reason = "" } = {}) {
  const workers = await readJsonDir(`${from.home}/workers`);
  if (workers.some((w) => Number(w.data.item) === item.n && HELD_BY_WORKER.includes(w.data.status ?? "requested")))
    throw new Error(`A worker is still on #${item.n}. Stop it, or let it finish, then hand the item on.`);
  const more = reason ? ` ${reason}` : "";
  if (to === "owner") {
    await patchItem(from, item, (d) => {
      d.assignee = "owner"; d.status = "needs_you"; d.ask = null; d.waiting_on = null; d.snoozed_until = null;
      note(d, { by, text: `handed this ${by === "bot" ? "to you" : "back to yourself"}${reason ? `: ${reason}` : ""}` });
    });
    if (by === "owner") await tell(from, `[Herdr from Herdr · status] Your owner took item ${item.n} "${item.title}" back.${more} Stop work on it and remove any wait you set for it; leave it to them.`, item.chat);
    return { slug: from.slug, n: item.n };
  }
  if (to.slug === from.slug) return { slug: from.slug, n: item.n };
  const dir = `${from.home}/items`, src = `${dir}/${item.file}`, moving = `${dir}/.moving-${item.file}`;
  if (!(await claim(src, moving))) throw new Error(`#${item.n} just changed. Try again.`);
  let n;
  try {
    const raw = await readTextFile(moving);
    const data = JSON.parse(raw);
    data.handoff = { id: uuid(), from: from.slug, n: item.n, to: to.slug };
    await writeTextFile(moving, JSON.stringify(data, null, 2) + "\n", raw);
    await exec("mkdir", ["-p", `${to.home}/items`]);
    const there = (await listDirs([`${to.home}/items`]))?.get(`${to.home}/items`);
    if (!there) throw new Error(`Couldn't read ${to.name}'s items.`);
    n = Math.max(0, ...there.map((f) => Number(/^(\d+)\b/.exec(f.file)?.[1] ?? 0))) + 1;
    const copy = { ...data, n, chat: undefined, assignee: undefined, snoozed_until: null };
    note(copy, { by, text: `handed over from ${from.name}${reason ? `: ${reason}` : ""}` });
    for (let i = 0; ; i++, n++) {
      data.handoff.as = n; // for recoverMoves, should the other bot rewrite the copy without its mark
      await put(moving, JSON.stringify(data, null, 2) + "\n");
      try { await writeTextFile(`${to.home}/items/${n}.json`, JSON.stringify({ ...copy, n }, null, 2) + "\n", null); break; }
      catch (e) { if (i >= 5) throw e; } // the bot made one with that number meanwhile
    }
  } catch (e) {
    await exec("mv", ["-n", "--", moving, src]);
    throw e;
  }
  await leave(dir, item.file, moving, { n: item.n, title: item.title }, to);
  // Both are told; one that can't be doesn't undo the handover.
  let untold = null;
  await tell(to, `[Herdr from ${from.name} · status] Item ${n} "${item.title}" is yours now (it was ${from.name}'s item ${item.n}).${more} Read items/${n}.json and take it from there.`).catch((e) => { untold = e; });
  if (by === "owner") await tell(from, `[Herdr from Herdr · status] Your owner handed item ${item.n} "${item.title}" to ${to.name}. It is off your list: stop work on it and remove any wait you set for it.`, item.chat).catch((e) => { untold ??= e; });
  if (untold) throw new Error(`#${item.n} is ${to.name}'s now, but not every bot was told. ${untold.message}`);
  return { slug: to.slug, n };
}
// The old file goes; a tombstone keeps its number, so old workers and waits attach to no new item.
async function leave(dir, file, moving, { n, title }, to) {
  const stone = { n, title, status: "canceled", close_note: `Handed to ${to.name}`, moved_to: to.slug };
  try { await writeTextFile(`${dir}/${file}`, JSON.stringify(stone, null, 2) + "\n", null); } catch {} // the bot already made another there
  await exec("rm", ["-f", "--", moving]);
}
/** Ends handovers the app closed in the middle of: the copy is there, so the old file goes; else it comes back. */
export async function recoverMoves(b, bots) {
  const dir = `${b.home}/items`;
  const old = await exec("sh", ["-c", 'for f in "$1"/.moving-*.json; do [ -f "$f" ] && [ -n "$(find "$f" -mmin +10)" ] && printf "%s\\n" "${f##*/}"; done; true', "sh", dir]);
  for (const file of old.stdout.split("\n").map((l) => l.trim()).filter(Boolean)) {
    let data = null;
    try { data = JSON.parse(await readTextFile(`${dir}/${file}`)); } catch {}
    const h = data?.handoff, to = h && bots.find((x) => x.slug === h.to);
    const arrived = to && (await readJsonDir(`${to.home}/items`)).some((x) => x.data.handoff?.id === h.id || (x.file === `${h.as}.json` && x.data.title === data.title));
    if (arrived) await leave(dir, file.slice(".moving-".length), `${dir}/${file}`, data, to);
    else await exec("mv", ["-n", "--", `${dir}/${file}`, `${dir}/${file.slice(".moving-".length)}`]);
  }
}

/** What the bot is for: the first paragraph of its SOUL.md that isn't a heading or the starter text. */
export async function purposeOf(b) {
  let soul = "";
  try { soul = (await readTextFile(`${b.home}/SOUL.md`)) ?? ""; } catch {}
  for (const para of soul.split(/\n\s*\n/)) {
    const line = para.replace(/\s+/g, " ").trim();
    if (!line || line.startsWith("#") || line.startsWith("(not set up yet)") || line.startsWith("Describe ")) continue;
    return line;
  }
  return "";
}

/** Whoever renames a file first owns it: how several copies of the mod do a thing once. */
export async function claim(path, claimed) {
  // The touch marks when it was claimed, for `recover`.
  // Touched first (-c: never created), so it is never seen claimed and old. A claim still there is not
  // written over: it waits for `recover`.
  const r = await exec("sh", ["-c", '[ -f "$1" ] && [ ! -e "$2" ] && touch -c "$1" && mv "$1" "$2"', "sh", path, claimed]);
  return r.code === 0;
}
/**
 * Puts back the files claimed as `.<mark>-<name>.json` over ten minutes ago: whoever had them never
 * finished (the app closed). When a newer file has the name, the older one comes back as
 * `<name>.r<n>.json`: both are kept.
 */
export async function recover(dir, mark) {
  await exec("sh", ["-c", 'for f in "$1/.$2-"*.json; do [ -f "$f" ] && [ -n "$(find "$f" -mmin +10)" ] || continue; name=${f##*/.$2-}; to="$1/$name"; n=1; while [ -e "$to" ]; do to="$1/${name%.json}.r$n.json"; n=$((n+1)); done; mv "$f" "$to"; done; true', "sh", dir, mark]);
}

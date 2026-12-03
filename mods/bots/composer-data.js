// What the composer (composer.js) works with, apart from how it is drawn: the slash commands
// of each agent, picker triggers, the files an `@` can name, drafts, the queue, the clipboard.
//
// State, outside the bot's home (so a bot can't rewrite it):
//   ~/.herdr/bots-state/composer.json        { followUp: "queue" | "steer" }  what a send does while the agent works
//   ~/.herdr/bots-state/drafts.json          { "<slug>/<chat>": { text, tokens: [{ range, token }], atts: { <id>: { kind, path, name, ... } } } }
//   ~/.herdr/bots-state/<slug>/queue-<chat>.json
//                                            { paused, sentAt, items: [{ id, at, text, shown, images, mentions, hold?: "failed", error? }] }
//                                            messages held back while the chat's agent works; the first goes when it is free.
//   ~/.herdr/bots-state/<slug>/restart.json  ["<chat>", ...]  chats to restart for their next message (model, effort or permission changed)
// A token's id says what it is: "img:<n>", "txt:<n>", "file:<path>", "skill:<name>", "bot:<slug>[:<chat>]", "cmd:side" (the Side chat pill, sidechat.js).
// A queued or sent entry may carry raw: true (a slash command, sent without the time stamp). Goal mode is v.cmp.goalMode (goal.js).

import { exec, IS_WINDOWS } from "./win.js";
import { home, readTextFile } from "herdr";
import * as S from "./store.js";
import { clipboardImage } from "./create.js";

const STATE = () => `${home()}/.herdr/bots-state`;

async function readJson(path, fallback) {
  try { return JSON.parse((await readTextFile(path)) ?? "null") ?? fallback; } catch { return fallback; }
}

// ---- settings and drafts ----

/** The composer's own settings. */
export async function loadSettings() { return { followUp: "queue", ...(await readJson(`${STATE()}/composer.json`, {})) }; }
export async function saveSettings(s) { await exec("mkdir", ["-p", STATE()]); await S.put(`${STATE()}/composer.json`, JSON.stringify(s)); }
/** Every unsent draft, by "<slug>/<chat>". */
export const loadDrafts = () => readJson(`${STATE()}/drafts.json`, {});
/** Writes the drafts of `keys` (kept or dropped as `mine` has them) into what is on disk, so another copy's drafts stay. */
export async function saveDrafts(mine, keys) {
  await exec("mkdir", ["-p", STATE()]);
  const all = await loadDrafts();
  for (const k of keys) { if (mine[k]) all[k] = mine[k]; else delete all[k]; }
  await S.put(`${STATE()}/drafts.json`, JSON.stringify(all));
}

// ---- the queue ----

const queuePath = (b, chat) => `${S.stateDir(b)}/queue-${chat}.json`;
/** What is held for a chat: { paused, items, sentAt }, the first item going first (`sentAt`: when one was last taken). */
export async function readQueue(b, chat) {
  const q = await readJson(queuePath(b, chat), null);
  return { paused: Boolean(q?.paused), items: Array.isArray(q?.items) ? q.items : [], sentAt: Number(q?.sentAt ?? 0) };
}
export async function writeQueue(b, chat, q) {
  await exec("mkdir", ["-p", S.stateDir(b)]);
  if (q.items.length || q.paused) await S.put(queuePath(b, chat), JSON.stringify(q));
  else await exec("rm", ["-f", queuePath(b, chat)]);
}
// Every read-modify-write of a queue runs under a lock folder (mkdir is atomic), so copies of the mod don't lose each other's messages.
async function withQueueLock(b, chat, fn) {
  const lock = `${queuePath(b, chat)}.lock`;
  await exec("mkdir", ["-p", S.stateDir(b)]);
  let got = false;
  for (let i = 0; i < 60 && !got; i++) {
    await exec("sh", ["-c", 'find "$1" -maxdepth 0 -mmin +1 -exec rmdir {} \\; 2>/dev/null; true', "sh", lock]); // one left by a copy that died
    got = (await exec("mkdir", [lock])).code === 0;
    if (!got) await exec("sleep", ["0.05"]);
  }
  if (!got) throw new Error("The queue is busy.");
  try { return await fn(); } finally { await exec("rmdir", [lock]); }
}
/** Changes what is held for a chat: `fn` gets { paused, items, sentAt } and returns what is held now (or nothing to keep it). */
export const changeQueue = (b, chat, fn) => withQueueLock(b, chat, async () => { const q = await readQueue(b, chat); await writeQueue(b, chat, fn(q) ?? q); });
/** Adds a message at the end (or the front). */
export const pushQueue = (b, chat, entry, front = false) => changeQueue(b, chat, (q) => ({ ...q, items: front ? [entry, ...q.items] : [...q.items, entry] }));
/**
 * Takes one message out of the queue (the first, or `id`) for sending. The file is claimed by
 * renaming it, so of several copies of the mod only one gets the message.
 */
export const takeQueued = (b, chat, id) => withQueueLock(b, chat, () => takeLocked(b, chat, id));
async function takeLocked(b, chat, id) {
  const path = queuePath(b, chat), taken = `${path}.taking-${Date.now()}`;
  if (!(await S.claim(path, taken))) return null;
  let q = { items: [] };
  try { q = JSON.parse((await readTextFile(taken)) ?? "{}"); } catch {}
  const items = Array.isArray(q.items) ? q.items : [];
  const at = id ? items.findIndex((e) => e.id === id) : 0;
  const entry = at >= 0 ? items[at] : null;
  const rest = items.filter((_, i) => i !== at);
  // What was added while the file was claimed comes after the rest.
  const now = await readQueue(b, chat);
  await writeQueue(b, chat, { paused: Boolean(q.paused), sentAt: Date.now(), items: [...rest, ...now.items.filter((e) => !rest.some((r) => r.id === e.id))] });
  await exec("rm", ["-f", taken]);
  return entry;
}

// A chat running while its model, effort or permission changed is restarted for its next message: the chats to restart.
const restartPath = (b) => `${S.stateDir(b)}/restart.json`;
export async function markRestart(b, chats) {
  if (!chats.length) return;
  await exec("mkdir", ["-p", S.stateDir(b)]);
  const had = await readJson(restartPath(b), []);
  await S.put(restartPath(b), JSON.stringify([...new Set([...(Array.isArray(had) ? had : []), ...chats])]));
}
/** True once for a chat marked by `markRestart`. */
export async function takeRestart(b, chat) {
  const had = await readJson(restartPath(b), []);
  if (!Array.isArray(had) || !had.includes(chat)) return false;
  const rest = had.filter((c) => c !== chat);
  if (rest.length) await S.put(restartPath(b), JSON.stringify(rest)); else await exec("rm", ["-f", restartPath(b)]);
  return true;
}

// ---- commands, skills and what a trigger in the text means ----

// Orca's descriptions (native-chat-slash-command-descriptions.ts and the per-agent tables).
const SHARED = [["clear", "Clear the conversation"], ["compact", "Summarize and compact the conversation"], ["context", "Show context usage"], ["help", "Show available commands"],
  ["init", "Initialize a CLAUDE.md"], ["model", "Choose the model"], ["effort", "Choose reasoning effort"], ["review", "Review the current changes"], ["mcp", "Manage MCP servers"]];
const CLAUDE = [...SHARED, ["cost", "Show token usage and cost"], ["resume", "Resume a previous conversation"], ["status", "Show session status"], ["memory", "Edit memory files"],
  ["permissions", "Manage permission rules"], ["config", "Open settings"], ["agents", "Manage subagents"], ["add-dir", "Add a working directory"], ["rewind", "Rewind the conversation"],
  ["export", "Export the conversation"], ["doctor", "Check the installation"], ["login", "Sign in"], ["logout", "Sign out"]];
const CODEX = [["clear", "Clear the terminal and start a new chat"], ["compact", "Compact the conversation"], ["init", "Create an AGENTS.md file"], ["model", "Choose the model and reasoning effort"],
  ["permissions", "Choose what Codex is allowed to do"], ["approve", "Approve one auto-review retry"], ["memories", "Configure memory use"], ["skills", "Manage and use skills"],
  ["hooks", "View lifecycle hooks"], ["rename", "Rename the current thread"], ["new", "Start a new chat"], ["resume", "Resume a saved chat"], ["fork", "Fork the current chat"],
  ["plan", "Switch to Plan mode"], ["goal", "Set or view the goal"], ["side", "Start a side conversation"], ["copy", "Copy the last response as markdown"], ["diff", "Show the working diff"],
  ["mention", "Mention a file"], ["status", "Show session configuration and usage"], ["usage", "View account usage"], ["mcp", "List configured MCP tools"], ["plugins", "Browse plugins"],
  ["logout", "Log out of Codex"], ["exit", "Exit Codex"], ["feedback", "Send logs to maintainers"], ["ps", "List background terminals"], ["stop", "Stop all background terminals"],
  ["personality", "Choose a communication style"], ["vim", "Toggle Vim mode"], ["experimental", "Toggle experimental features"], ["import", "Import setup from Claude Code"]];
const OPENCODE = [["models", "Open the model selector in Terminal"], ["agents", "Choose the agent in Terminal"], ["sessions", "Switch sessions in Terminal"], ["skills", "Browse skills in Terminal"],
  ["mcps", "Manage MCP servers in Terminal"], ["connect", "Connect a provider in Terminal"], ["status", "View status in Terminal"], ["themes", "Choose a theme in Terminal"],
  ["diff", "Open the diff viewer in Terminal"], ["editor", "Open your editor in Terminal"], ["debug", "View debug info in Terminal"], ["help", "Show help in Terminal"],
  ["fork", "Fork the session in Terminal"], ["rename", "Rename the session in Terminal"], ["timeline", "Browse the session timeline in Terminal"], ["export", "Export the session in Terminal"]];
const OMP = [["clear", "Clear context while keeping the session"], ["context", "Show estimated context usage"], ["model", "Open the model selector in Terminal"], ["rename", "Rename the session"],
  ["new", "Start a new session"], ["resume", "Resume a session; without arguments, choose in Terminal"], ["fork", "Fork from a previous message in Terminal"], ["plan", "Toggle plan mode"],
  ["usage", "Show provider usage and limits"], ["switch", "Open the temporary model selector in Terminal"], ["branch", "Rewind to a previous message in Terminal"],
  ["tree", "Browse the session tree in Terminal"], ["session", "Show session information and controls"], ["fast", "Toggle priority service tier"], ["tools", "Show tools visible to the agent"],
  ["jobs", "Show background jobs"], ["git", "Open the Git viewer in Terminal"], ["export", "Export the session to HTML"], ["settings", "Open settings in Terminal"],
  ["extensions", "Open the extension dashboard in Terminal"], ["hotkeys", "Show keyboard shortcuts in Terminal"]];

/** The slash commands of a bot's agent: [[name, description]] ([] for an agent whose commands aren't known). */
export function commandsFor(agent) {
  const a = String(agent ?? "");
  if (a.includes("codex")) return CODEX;
  if (a.includes("opencode") && !a.includes("opencode2")) return OPENCODE;
  if (a === "omp" || a.includes("oh-my-pi")) return OMP;
  if (a.includes("claude") || a === "openclaude") return CLAUDE;
  return [];
}
/** Codex names a skill `$name`; every other agent `/name`. */
export const skillSigil = (agent) => (String(agent ?? "").includes("codex") ? "$" : "/");

// Orca's picker triggers (native-chat-picker-triggers.ts): a slash leading the draft, a slash after a space, a `$` for Codex, an `@` after a space.
const LEADING = /^\/(\S*)$/, MID = /\s\/(skill:\S*|[^\s/]*)$/, DOLLAR = /(?:^|\s)\$(\S*)$/, AT = /(?:^|\s)@(\S*)$/;
const ENV = new Set("PATH HOME USER SHELL PWD TMPDIR TEMP TMP LANG TERM XDG_CONFIG_HOME".split(" "));
function dollarQuery(before) {
  const q = before.match(DOLLAR)?.[1] ?? null;
  if (!q) return q;
  const name = q.match(/^[\w:-]*/)?.[0] ?? "";
  if (name === "" || name === "_" || /^[-\d]/.test(name)) return null;
  return !/[a-z]/.test(name) && ENV.has(name.toUpperCase()) ? null : q;
}
/** What the text before the caret asks a picker for: { kind: "slash" | "skill" | "mention", query, start, leading } or null. */
export function triggerOf(before, agent) {
  const lead = LEADING.exec(before);
  if (lead) return { kind: "slash", query: lead[1], start: 0, leading: true };
  const at = AT.exec(before);
  const dollar = skillSigil(agent) === "$" ? dollarQuery(before) : null;
  const mid = dollar === null ? MID.exec(before)?.[1] : undefined;
  if (dollar !== null) return { kind: "skill", query: dollar, start: before.length - dollar.length - 1, leading: false };
  if (at && !(mid !== undefined && /\s\//.test(at[1]))) return { kind: "mention", query: at[1], start: before.length - at[1].length - 1 };
  if (mid !== undefined) return { kind: "slash", query: mid, start: before.length - mid.length - 1, leading: false };
  return null;
}

/** Items whose text has the query, the nearest match first: [[item, score]] sorted, at most `limit`. */
export function rank(list, query, text, limit = 50) {
  const q = query.toLowerCase();
  if (!q) return list.slice(0, limit);
  const out = [];
  for (const item of list) {
    const s = text(item).toLowerCase(), at = s.indexOf(q);
    if (at < 0) continue;
    out.push([item, at === 0 ? 0 : /[\s/_.:-]/.test(s[at - 1]) ? 1 : 2]);
  }
  return out.sort((x, y) => x[1] - y[1]).slice(0, limit).map((x) => x[0]);
}

const scanSkills = async (dir, scope) => {
  const r = await exec("sh", ["-c", 'cd "$1" 2>/dev/null || exit 0; for d in */; do [ -f "${d}SKILL.md" ] && printf "%s\\t%s\\n" "${d%/}" "$(grep -m1 "^description:" "${d}SKILL.md" | sed "s/^description:[[:space:]]*//")"; done; true', "sh", dir]);
  return r.stdout.split("\n").filter(Boolean).map((l) => { const [name, about] = l.split("\t"); return { name, about: about ?? "", scope }; });
};
/** The skills a chat can name: the bot's own ("Project", as Orca says of a repo's) and the owner's own (~/.claude/skills, "Personal"). */
export async function skillsOf(b) {
  const own = await scanSkills(`${b.home}/.claude/skills`, "Project");
  const mine = await scanSkills(`${home()}/.claude/skills`, "Personal");
  return [...own, ...mine.filter((s) => !own.some((o) => o.name === s.name))];
}

// ---- files an `@` can name ----

const pools = new Map(); // root -> { at, files: [rel], dirs: [rel], loading }
const FILE_CAP = 15000;
/** The files of a folder, as `git ls-files` lists them (else a shallow `find`), with its folders. */
async function listRoot(root) {
  let files = [];
  try {
    const r = await exec("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, timeout: 10000 });
    if (r.code === 0) files = r.stdout.split("\n").map((l) => l.trim().replace(/^"|"$/g, "")).filter(Boolean);
  } catch {}
  if (!files.length) {
    const r = await exec("sh", ["-c", 'cd "$1" 2>/dev/null && find . -maxdepth 4 -type f -not -path "*/.*" -not -path "*/node_modules/*" 2>/dev/null | head -n 6000', "sh", root]);
    files = r.stdout.split("\n").map((l) => l.trim().replace(/^\.\//, "")).filter(Boolean);
  }
  files = files.slice(0, FILE_CAP);
  const dirs = new Set();
  for (const f of files) { const parts = f.split("/"); for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/")); }
  return { files, dirs: [...dirs].slice(0, 4000) };
}
/** Reads the folders (once a minute at most); true once every one is known. */
export async function loadPool(roots) {
  await Promise.all(roots.map(async (root) => {
    const had = pools.get(root);
    if (had && (had.loading || Date.now() - had.at < 60000)) return;
    pools.set(root, { ...(had ?? { files: [], dirs: [] }), at: Date.now(), loading: true });
    try { const got = await listRoot(root); pools.set(root, { at: Date.now(), ...got, loading: false }); }
    catch { pools.set(root, { at: Date.now(), files: [], dirs: [], loading: false, failed: true }); }
  }));
}
/** What is known of the folders now: { entries: [{ path, rel, dir, root }], loading, failed }. */
export function poolOf(roots) {
  const entries = [];
  let loading = false, failed = false;
  for (const root of roots) {
    const p = pools.get(root);
    if (!p) { loading = true; continue; }
    loading ||= p.loading; failed ||= Boolean(p.failed);
    const tag = roots.length > 1 ? root.split("/").pop() : "";
    for (const d of p.dirs) entries.push({ path: `${root}/${d}`, rel: `${d}/`, dir: true, root: tag });
    for (const f of p.files) entries.push({ path: `${root}/${f}`, rel: f, dir: false, root: tag });
  }
  return { entries, loading, failed };
}

// ---- attachments ----

export const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|heic|avif|tiff?)$/i;
export const baseName = (p) => String(p ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop();
/** What the pills of a message say in its queue card: the text with each pill as its label. */
export function shownText(content) {
  let out = "", at = 0;
  for (const { range, token } of [...content.tokens].sort((x, y) => x.range.start - y.range.start)) {
    out += content.text.slice(at, range.start) + (token.label ?? token.text);
    at = range.end;
  }
  return (out + content.text.slice(at)).trim();
}
export const kindOf = (id) => String(id).split(":")[0];
export const imageCount = (content) => content.tokens.filter((t) => kindOf(t.token.id) === "img").length;

/** How many bytes a text takes in UTF-8. */
export const byteLength = (s) => unescape(encodeURIComponent(s)).length;
/** Orca's long-paste size (native-chat-long-paste.ts): 32 KiB. */
export const LONG_PASTE = 32 * 1024;
export const isLongPaste = (s) => s.length >= LONG_PASTE || (s.length > 10930 && byteLength(s) >= LONG_PASTE);

/**
 * What the clipboard holds that a message box can take, when no text was pasted:
 * { image: path } (saved as a PNG), { files: [paths] } (copied in the file manager), or null.
 */
export async function clipboardThing() {
  const image = await clipboardImage();
  if (image) return { image };
  if (!IS_WINDOWS) return null;
  const r = await exec("powershell", ["-NoProfile", "-STA", "-NonInteractive", "-Command",
    "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::GetFileDropList() | ForEach-Object { $_ }"]);
  const files = r.code === 0 ? r.stdout.split("\n").map((l) => l.trim().replace(/\\/g, "/")).filter(Boolean) : [];
  return files.length ? { files } : null;
}
/** Moves a file the clipboard gave into the bot's uploads folder; the new path. */
export async function keepUpload(b, file, name) {
  await exec("mkdir", ["-p", `${b.home}/uploads`]);
  const to = `${b.home}/uploads/${name}`;
  const r = await exec("mv", [file, to]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "Couldn't keep the image.");
  return to;
}
/** True when each file still exists (a draft restored after the file went away). */
export async function exists(path) {
  const r = await exec("test", ["-e", path]);
  return r.code === 0;
}

// ---- context ----

/**
 * The context window of a Claude session as its last answer used it (the usage that answer carries),
 * as the ring and its card show it: { used, window, pct, rows: [[name, tokens]] } or null.
 */
export async function contextOf(session, model) {
  const path = await S.sessionFile(session);
  if (!path) return null;
  const r = await exec("sh", ["-c", `grep -v '"type":"api-request' "$1" | grep '"type":"assistant"' | tail -n 1`, "sh", path]);
  let d;
  try { d = JSON.parse(r.stdout.trim().split("\n").pop()); } catch { return null; }
  const u = d?.message?.usage;
  if (!u) return null;
  const fresh = Number(u.input_tokens ?? 0), read = Number(u.cache_read_input_tokens ?? 0), written = Number(u.cache_creation_input_tokens ?? 0);
  const used = fresh + read + written;
  const said = `${d.message?.model ?? ""} ${model ?? ""}`;
  const window = /\[1m\]|-1m|1m\b/i.test(said) ? 1_000_000 : 200_000;
  return { used, window, pct: Math.min(100, Math.round((used / window) * 1000) / 10), rows: [["From cache", read], ["Written to cache", written], ["New input", fresh]].filter((x) => x[1] > 0) };
}
/** `18.6k`, `981.4k`, `1M`: capital M, as Orca writes it. */
export function tokens(n) {
  n = Math.max(0, n);
  const t = (x) => x.toFixed(1).replace(/\.0$/, "");
  if (Math.round(n / 100) >= 10000) return `${t(n / 1e6)}M`;
  return n >= 1000 ? `${t(n / 1000)}k` : String(Math.round(n));
}

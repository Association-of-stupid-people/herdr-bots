// Bots on disk and their running chats.
//
// A bot runs on one of the agents installed here, its `agent` in bot.json:
//
//   claude    Claude Code, kept running in the bot's folder in a core terminal
//             that has no pane (labels bot=<slug>, chat=<id>). Messages are typed
//             into it with `hc send`; the conversation is read back from Claude's
//             own session file, so it can also be opened as a raw terminal.
//   opencode  OpenCode, one `opencode run` per message in the same kind of
//             terminal, all in one OpenCode session; the conversation is read
//             with `opencode session export`. Its models are whatever
//             `opencode models` lists (the providers the person connected).
//   others    any other installed agent Herdr can start: it runs in such a
//             terminal with AGENTS.md as its brief. Its chat is read from its own
//             session file where Orca reads one (readers/: Codex, Grok, oh-my-pi,
//             OpenClaude; OpenCode 2 and ZCode from their SQLite databases when the
//             sqlite3 program is installed), else it is its screen. The file it found
//             is kept on the chat (`file`, with `session`; `launched` until then), and
//             the agent resumes it when the chat's terminal is started again.
//
// A bot has one Home Chat (bot.json `session`) and any number of side chats
// (`chats`: [{ id, title, session }]); every function here takes the chat's id.

import { exec, IS_WINDOWS, mtimeOf } from "./win.js";
import { home, readTextFile, writeTextFile, terminals, shared } from "herdr";
import { root, uuid, identity, instructions, KICKOFF, quiet } from "./bot.js";
import { inputProblem, originOf, freeName, parseOne } from "./toolparse.js";
import { CONTEXT, limitOf, contextTokens, resolveImages } from "./readers/common.js";
import { readClaude, claudeLines, readClaudeSubagent } from "./readers/claude.js";
import { readCodex } from "./readers/codex.js";
import { readGrok } from "./readers/grok.js";
import { readOmp } from "./readers/omp.js";
import { readOpencode, parseOpencode } from "./readers/opencode.js";
import { FINDABLE, findSession, resumeArgs, inDatabase, readDbSession } from "./readers/find.js";

/** Replaces a file whatever it holds now (writeTextFile wants the text it replaces). */
export async function put(path, text) {
  const now = await readTextFile(path);
  if (now !== text) await writeTextFile(path, text, now);
}

/** Adds one line (a JSON row) to a file in a single append, so two writers never replace each other's rows. */
export async function appendLine(path, line) {
  await exec("sh", ["-c", 'mkdir -p "${2%/*}"; printf "%s\\n" "$1" >> "$2"', "sh", line, path]);
}

/** `put` for a file that holds a secret: owner-only (0600) from its first byte, in a bots-state folder only the owner can open (0700). */
export async function putPrivate(path, text) {
  const lock = ["-c", 'umask 077; mkdir -p "${1%/*}"; chmod 700 "$2" "${1%/*}" 2>/dev/null; [ -e "$1" ] || : > "$1"; chmod 600 "$1"', "sh", path, `${home()}/.herdr/bots-state`];
  await exec("sh", lock);
  await put(path, text);
  await exec("sh", lock);
}

const quoted = (v) => `"${String(v).replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}"`;
/** Runs curl with the secret options ([["header", "K: V"], ["data-urlencode", "k=v"], ...]) in a 0600 config file (`-K`), not on its command line where ps shows them; the file is removed right after. */
export async function curlSecret(args, secret, options) {
  if (!secret.length) return exec("curl", args, options);
  const file = `${home()}/.herdr/bots-state/.curl-${Date.now()}-${hex(8)}`;
  try {
    await putPrivate(file, secret.map(([k, v]) => `${k} = ${quoted(v)}\n`).join(""));
    return await exec("curl", ["-K", file, ...args], options);
  } finally { await exec("rm", ["-f", file]); }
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
// Other installed agents, as knownAgents() gave them: key -> { name, run }.
const others = new Map();
/** Tells the store which agents are installed here (from knownAgents()). */
export function registerAgents(list) {
  for (const a of list ?? []) if (a.installed && !AGENTS[a.key] && Array.isArray(a.run)) others.set(a.key, { name: a.name ?? a.key, run: a.run });
}
export const agentName = (key) => AGENTS[key]?.name ?? others.get(key)?.name ?? key;
export const agentOf = (b) => (AGENTS[b.agent] || others.has(b.agent) ? b.agent : "claude");
// The agents whose chats read as OpenCode's (Orca maps OpenCode 2 and ZCode to its OpenCode transcript).
const OPENCODES = new Set(["opencode", "opencode2", "zcode"]);
/** How the mod drives the bot's agent: "claude", "opencode" (one run per message) or "screen" (any other). */
export const driverOf = (b) => (AGENTS[agentOf(b)] ? agentOf(b) : "screen");
/**
 * Whose session file the chat is read from (Orca resolveNativeChatTranscriptAgent): "claude"
 * (Claude Code, OpenClaude), "codex", "grok", "omp", "opencode" (also OpenCode 2, ZCode), or null (its screen).
 */
export const readerOf = (b) => { const a = agentOf(b); return a === "claude" || a === "openclaude" ? "claude" : OPENCODES.has(a) ? "opencode" : ["codex", "grok", "omp"].includes(a) ? a : null; };

/** How much a bot may do without asking, as Orca names the modes; the last entry is Claude Code's --permission-mode. */
export const PERMISSIONS = [
  ["ask", "Ask for approval", "Asks before it edits a file or runs a command.", "default"],
  ["edits", "Accept edits", "Edits files in its folder; asks before it runs a command.", "acceptEdits"],
  ["auto", "Approve for me", "Decides by itself what is safe to run; asks about the rest.", "auto"],
  ["full", "Full access", "Edits and runs anything without asking. Only for bots you trust with your computer.", "bypassPermissions"],
  ["plan", "Plan", "Researches and plans first; changes nothing until you approve the plan.", "plan"],
];
/** What a chat starts with when its bot has no choice of its own ("Same as chats" in its settings): Accept edits, unless `shared("bots.chatPermission")` says another. */
const chatDefault = () => PERMISSIONS.find(([key]) => key === shared("bots.chatPermission")) ?? PERMISSIONS[1];
/** The bot's own permission choice, or null: it follows the chats' setting. */
export const permissionChoice = (b) => PERMISSIONS.find(([key]) => key === b.permission) ?? null;
export const permissionOf = (b) => permissionChoice(b) ?? chatDefault();
export { chatDefault };

/**
 * The modes an agent's chats offer (Orca's agent-chat-permission-support.ts), as this mod names them:
 * an array, or null for an agent that asks nothing and always runs with full access (Pi, Auggie).
 */
const ALL = ["ask", "edits", "auto", "full"];
const MODES = {
  claude: ALL, antigravity: ALL, "qwen-code": ALL, devin: ALL, codebuddy: ALL,
  codex: ["ask", "auto", "full"], kimi: ["ask", "auto", "full"], goose: ["ask", "auto", "full"], droid: ["ask", "auto", "full"],
  hermes: ["ask", "edits", "full"],
  grok: ["ask", "full"], opencode: ["ask", "full"], opencode2: ["ask", "full"], omp: ["ask", "full"], copilot: ["ask", "full"], cursor: ["ask", "full"], kiro: ["ask", "full"],
  kilo: ["ask", "full"], "mimo-code": ["ask", "full"], cline: ["ask", "full"], dsh: ["ask", "full"],
  pi: null, aug: null,
};
export const permissionModes = (agent) => (agent in MODES ? MODES[agent] : ALL);

const bins = new Map();

// A program's path: as the app finds it, else as the login shell does
// (tools a profile adds to PATH, like ~/.opencode/bin).
export async function resolve(cmd) {
  if (bins.has(cmd)) return bins.get(cmd);
  let path = cmd;
  try {
    const r = await exec("sh", ["-c", 'command -v "$1" || "${SHELL:-/bin/zsh}" -lic "command -v $1" 2>/dev/null | tail -n 1', "sh", cmd]);
    const found = r.stdout.trim().split("\n").pop();
    if (found && found.startsWith("/")) path = found;
  } catch {}
  bins.set(cmd, path);
  return path;
}

let opencodeModels = null;

/** The models an agent offers: [[key, label]], "" being the agent's own default. */
export async function modelsOf(agent) {
  if (agent !== "opencode") return AGENTS[agent]?.models ?? [["", "Default"]];
  if (!opencodeModels) {
    const r = await exec(await resolve("opencode"), ["models"]);
    const ids = r.stdout.split("\n").map((l) => l.trim()).filter((l) => /^[^\s/]+\/\S+$/.test(l));
    opencodeModels = [["", "Default"], ...ids.map((id) => [id, id.split("/").slice(1).join("/")])];
  }
  return opencodeModels;
}

// ---- bots ----

/** Every folder under the bots root that has a bot.json. Newest first, as Orca lists them. */
export async function listBots() {
  const dir = root(home());
  const r = await exec("sh", ["-c", 'for d in "$1"/*/; do [ -f "${d}bot.json" ] && basename "$d"; done; true', "sh", dir]);
  const found = [];
  for (const slug of r.stdout.split("\n").filter(Boolean)) {
    try {
      const meta = JSON.parse((await readTextFile(`${dir}/${slug}/bot.json`)) ?? "{}");
      found.push({ ...meta, slug, home: `${dir}/${slug}`, name: meta.name || slug });
    } catch {}
  }
  return found.sort((a, b) => String(b.created ?? "").localeCompare(String(a.created ?? "")) || a.name.localeCompare(b.name));
}

export async function saveMeta(b, patch) {
  const { slug: _s, home: _h, ...meta } = { ...b, ...patch };
  await put(`${b.home}/bot.json`, JSON.stringify(meta, null, 2) + "\n");
  Object.assign(b, patch);
}

/** The bot's chats: its Home Chat first, then its side chats. */
export const chatsOf = (b) => [{ ...(b.homeChat ?? {}), id: HOME, title: "Home Chat", session: b.session ?? null }, ...(Array.isArray(b.chats) ? b.chats : [])];
/** The bot's conversations in group rooms (groups.js): [{ id: "g-<group>", title, session, room: true }]. They are not listed among its chats. */
export const roomsOf = (b) => (Array.isArray(b.rooms) ? b.rooms : []).map((r) => ({ ...r, room: true }));
/** Every conversation of the bot: its chats, then its group rooms. */
export const allChats = (b) => [...chatsOf(b), ...roomsOf(b)];
const chatOf = (b, chat) => allChats(b).find((c) => c.id === chat) ?? chatsOf(b)[0];
// A chat's agent session; a new one drops what was found for the old (its session file, when its agent was started).
async function saveSession(b, chat, session, more = {}) {
  const same = chatOf(b, chat).session === session;
  const set = (c) => (same ? { ...c, session } : { ...c, session, file: null, launched: null });
  if (chat === HOME) await saveMeta(b, { session, ...(same ? {} : { homeChat: { ...(b.homeChat ?? {}), file: null, launched: null } }), ...more });
  else if (String(chat).startsWith("g-")) await saveMeta(b, { rooms: (b.rooms ?? []).map((c) => (c.id === chat ? set(c) : c)), ...more });
  else await saveMeta(b, { chats: (b.chats ?? []).map((c) => (c.id === chat ? set(c) : c)), ...more });
}
// Changes fields of one chat's record (Home's extra fields live in bot.json `homeChat`).
async function patchChat(b, chat, patch) {
  if (chat === HOME) await saveMeta(b, { homeChat: { ...(b.homeChat ?? {}), ...patch } });
  else if (String(chat).startsWith("g-")) await saveMeta(b, { rooms: (b.rooms ?? []).map((c) => (c.id === chat ? { ...c, ...patch } : c)) });
  else await saveMeta(b, { chats: (b.chats ?? []).map((c) => (c.id === chat ? { ...c, ...patch } : c)) });
}
/** Gives the bot a conversation for a group room (a new one, when it has none), and takes it away again. */
export async function joinRoom(b, id, title) {
  const rooms = (b.rooms ?? []).filter((r) => r.id !== id);
  await saveMeta(b, { rooms: [...rooms, { id, title, session: (b.rooms ?? []).find((r) => r.id === id)?.session ?? newSession(b) }] });
}
export async function leaveRoom(b, id) {
  if (!(b.rooms ?? []).some((r) => r.id === id)) return;
  await stop(b, id);
  await saveMeta(b, { rooms: (b.rooms ?? []).filter((r) => r.id !== id) });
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
  if (!t) return null;
  if (driverOf(b) === "opencode") return "working"; // its terminal lives only while it answers
  if (typeof t.status === "string") return t.status;
  return driverOf(b) === "claude" ? "starting" : "idle";
}
/** A terminal's status, "starting" until its agent reports one. */
export const statusAt = (t) => (typeof t.status === "string" ? t.status : "starting");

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
  const r = await exec("hc", ["run", "--bg", "--json", "--no-parent", ...labels.flatMap((l) => ["--label", l]), "--cwd", cwd, "--", ...argv]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc run failed");
}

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

/** What starts Claude Code for this bot: its flags for permission, model, effort, its tools and the projects it loads skills from. */
export const claudeFlags = (b) => ["--permission-mode", permissionOf(b)[3],
  ...(b.model ? ["--model", b.model] : []), ...(b.effort ? ["--effort", b.effort] : []),
  ...(b.tools ? ["--mcp-config", `${stateDir(b)}/mcp-launch.json`] : []),
  ...(skillPaths(b).length ? ["--add-dir", ...skillPaths(b)] : [])];

// ---- the bot's own tools (MCP servers) ----
//
//   <home>/tools.json          { mcpServers: { name: { type: "http", url, headerKeys: [...] } | { command, args, envKeys: [...] } } }
//                              what the bot has, with no secret value. Older files held the values inline; they move out on first read.
//   <state>/tool-secrets.json  { name: { headers: { K: V }, env: { K: V } } }   the values, outside the bot's folder
//   <state>/mcp-launch.json    the same servers with their values, as Claude Code's --mcp-config reads them (rewritten when anything changes)
//   <state>/tool-secrets/      one file per value, which OpenCode's config reads with {file:...}
//   <home>/opencode.json       generated for OpenCode: the servers, their values read from those files
// Codex gets them on its command line (`-c mcp_servers...`). This app has no keychain: the state folder is plain text.

const secretsPath = (b) => `${stateDir(b)}/tool-secrets.json`;
const parseJson = (text, empty) => { try { const v = JSON.parse(text ?? ""); return v && typeof v === "object" ? v : empty; } catch { return empty; } };

/** The bot's servers and their values, with any value an older tools.json held inline moved to the secrets file. */
async function readTools(b) {
  const servers = parseJson(await readTextFile(`${b.home}/tools.json`), {}).mcpServers ?? {};
  const secrets = parseJson(await readTextFile(secretsPath(b)), {});
  let moved = false;
  for (const [name, s] of Object.entries(servers)) {
    for (const [field, keys] of [["headers", "headerKeys"], ["env", "envKeys"]]) {
      if (s[field] && typeof s[field] === "object" && !Array.isArray(s[field])) {
        secrets[name] = { ...(secrets[name] ?? {}), [field]: { ...(secrets[name]?.[field] ?? {}), ...s[field] } };
        s[keys] = Object.keys(s[field]); delete s[field]; moved = true;
      }
    }
  }
  if (moved) await writeTools(b, servers, secrets, false);
  return { servers, secrets };
}
async function writeTools(b, servers, secrets, restart = true) {
  await exec("mkdir", ["-p", stateDir(b)]);
  await putPrivate(secretsPath(b), JSON.stringify(secrets, null, 1) + "\n");
  await put(`${b.home}/tools.json`, JSON.stringify({ mcpServers: servers }, null, 2) + "\n");
  await writeLaunchTools(b, servers, secrets);
  if (restart) await stopChats(b); // its next message starts its agent with them
  await saveMeta(b, { tools: Object.keys(servers).length > 0 });
}
const valuesOf = (secrets, name, field) => secrets[name]?.[field] ?? {};
const toClaude = (s, name, secrets) => (s.url ? { type: "http", url: s.url, ...(Object.keys(valuesOf(secrets, name, "headers")).length ? { headers: valuesOf(secrets, name, "headers") } : {}) }
  : { command: s.command, args: s.args ?? [], ...(Object.keys(valuesOf(secrets, name, "env")).length ? { env: valuesOf(secrets, name, "env") } : {}) });

/** Writes what each agent reads of the bot's tools: Claude's launch config and OpenCode's opencode.json. */
export async function writeLaunchTools(b, servers, secrets) {
  if (!servers) ({ servers, secrets } = await readTools(b));
  const names = Object.keys(servers);
  if (names.length) await exec("mkdir", ["-p", stateDir(b)]);
  await putPrivate(`${stateDir(b)}/mcp-launch.json`, JSON.stringify({ mcpServers: Object.fromEntries(names.map((n) => [n, toClaude(servers[n], n, secrets)])) }, null, 2) + "\n");
  // OpenCode: values stay in files outside the folder, named with {file:...}.
  const marker = `${stateDir(b)}/opencode.written`, had = (await readTextFile(marker)) != null;
  if (!names.length) {
    if (had) { await exec("rm", ["-f", `${b.home}/opencode.json`, marker]); }
    return;
  }
  await exec("mkdir", ["-p", `${stateDir(b)}/tool-secrets`]);
  const file = async (name, field, key, value) => { const path = `${stateDir(b)}/tool-secrets/${name}.${field}.${key}`; await putPrivate(path, value); return `{file:${path}}`; };
  const mcp = {};
  for (const n of names) {
    const s = servers[n];
    if (s.url) {
      const headers = {};
      for (const [k, v] of Object.entries(valuesOf(secrets, n, "headers"))) headers[k] = await file(n, "header", k, String(v));
      mcp[n] = { type: "remote", url: s.url, enabled: true, ...(Object.keys(headers).length ? { headers } : {}) };
    } else {
      const environment = {};
      for (const [k, v] of Object.entries(valuesOf(secrets, n, "env"))) environment[k] = await file(n, "env", k, String(v));
      mcp[n] = { type: "local", command: [s.command, ...(s.args ?? [])], enabled: true, ...(Object.keys(environment).length ? { environment } : {}) };
    }
  }
  await put(`${b.home}/opencode.json`, JSON.stringify({ $schema: "https://opencode.ai/config.json", mcp }, null, 2) + "\n");
  await put(marker, "1\n");
}

const toml = (v) => (Array.isArray(v) ? `[${v.map(toml).join(", ")}]` : v && typeof v === "object" ? `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)} = ${toml(x)}`).join(", ")} }` : JSON.stringify(String(v)));
const shq = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * What launching Codex needs for the bot's tools (thread config): { args, wrapper }. The values stay off the command line (any user
 * can read it with ps): headers go by environment variable name (`env_http_headers`), a command's env is forwarded (`env_vars`),
 * and `wrapper` (or null) is a 0600 script in the state folder that sets those variables and execs the rest. Windows has no `sh`
 * for the terminal to run, so there the values go inline.
 */
export async function toolArgs(b) {
  if (agentOf(b) !== "codex" || !b.tools) return { args: [], wrapper: null };
  const { servers, secrets } = await readTools(b), vars = {};
  // A command's env is forwarded by its bare name, so it is process-wide: a name two servers set, or one the agent itself reads, stays inline.
  const seen = {};
  for (const n of Object.keys(servers)) for (const k of Object.keys(valuesOf(secrets, n, "env"))) seen[k] = (seen[k] ?? 0) + 1;
  const SHARED = /^(PATH|HOME|USER|SHELL|TMPDIR|TEMP|TMP|LANG|LC_\w+|NODE_\w+|PYTHON\w*|CODEX_\w+|OPENAI_\w+|LD_\w+|DYLD_\w+)$/;
  let nth = 0;
  const hide = (value, name, env) => {
    if (IS_WINDOWS || !ENV_NAME.test(name) || name in vars) return false;
    if (env && (seen[name] > 1 || SHARED.test(name))) return false;
    vars[name] = String(value); return true;
  };
  const args = Object.entries(servers).flatMap(([n, s]) => {
    const key = `mcp_servers.${n}`;
    if (s.url) {
      const inline = {}, byEnv = {};
      Object.entries(valuesOf(secrets, n, "headers")).forEach(([k, v]) => { const name = `HERDR_TOOL_${nth++}_${n}`.replace(/[^A-Za-z0-9_]/g, "_"); if (hide(v, name, false)) byEnv[k] = name; else inline[k] = v; });
      return ["-c", `${key}.url=${toml(s.url)}`, ...(Object.keys(inline).length ? ["-c", `${key}.http_headers=${toml(inline)}`] : []), ...(Object.keys(byEnv).length ? ["-c", `${key}.env_http_headers=${toml(byEnv)}`] : [])];
    }
    const inline = {}, forwarded = [];
    for (const [k, v] of Object.entries(valuesOf(secrets, n, "env"))) { if (hide(v, k, true)) forwarded.push(k); else inline[k] = v; }
    return ["-c", `${key}.command=${toml(s.command)}`, "-c", `${key}.args=${toml(s.args ?? [])}`, ...(forwarded.length ? ["-c", `${key}.env_vars=${toml(forwarded)}`] : []), ...(Object.keys(inline).length ? ["-c", `${key}.env=${toml(inline)}`] : [])];
  });
  const wrapper = `${stateDir(b)}/codex-env.sh`;
  if (!Object.keys(vars).length) { await exec("rm", ["-f", wrapper]).catch(() => {}); return { args, wrapper: null }; }
  await putPrivate(wrapper, `${Object.entries(vars).map(([k, v]) => `export ${k}=${shq(v)}`).join("\n")}\nexec "$@"\n`);
  return { args, wrapper };
}

/** The servers only this bot has: [{ name, mode: "url" | "command", what, remote }] (`what`: its URL or command line). */
export async function listTools(b) {
  return Object.entries((await readTools(b)).servers).map(([name, s]) => ({ name, mode: s.url ? "url" : "command", remote: Boolean(s.url), what: s.url ?? [s.command, ...(s.args ?? [])].join(" ") }));
}
/** A tool as the editor opens it, its values hidden: { name, mode, url, command, args, headers: [{ key, configured }], env: [...] } or null. */
export async function toolDraft(b, name) {
  const { servers } = await readTools(b), s = servers[name];
  if (!s) return null;
  return { name, mode: s.url ? "url" : "command", url: s.url ?? "", command: s.command ?? "", args: [...(s.args ?? [])],
    headers: (s.headerKeys ?? []).map((key) => ({ key, configured: true })), env: (s.envKeys ?? []).map((key) => ({ key, configured: true })) };
}
/** The values a tool holds, for checking it: { server, headers, env }. */
export async function toolValues(b, name) {
  const { servers, secrets } = await readTools(b);
  return { server: servers[name] ?? null, headers: valuesOf(secrets, name, "headers"), env: valuesOf(secrets, name, "env") };
}
/**
 * Saves a tool from the editor: `input` { name, mode, url, command, args, headers: [{ key, value? | keep? }], env } (see
 * toolparse.js `inputProblem`); `prev`: the name it had when it is being edited. A saved value kept ("keep") stays only for
 * the same server: another URL or command needs it entered again.
 */
export async function saveTool(b, input, prev = null) {
  const bad = inputProblem(input, IS_WINDOWS);
  if (bad) throw new Error(bad);
  const { servers, secrets } = await readTools(b);
  if (input.name !== prev && servers[input.name]) throw new Error(`A tool named ${input.name} already exists. Choose another name.`);
  const old = prev ? servers[prev] : null, remote = input.mode === "url", field = remote ? "headers" : "env", rows = (remote ? input.headers : input.env) ?? [];
  const same = old && (remote ? Boolean(old.url) && originOf(old.url) === originOf(input.url) : !old.url && old.command === input.command);
  const have = prev ? valuesOf(secrets, prev, field) : {};
  const values = {};
  for (const r of rows) {
    if (r.keep) {
      if (!same) throw new Error("Enter the saved values again: they can't be sent to a different server or command.");
      if (!(r.key in have)) throw new Error("A saved value is missing. Enter it again.");
      values[r.key] = have[r.key];
    } else values[r.key] = r.value;
  }
  if (prev) { delete servers[prev]; delete secrets[prev]; }
  servers[input.name] = remote ? { type: "http", url: input.url, ...(rows.length ? { headerKeys: rows.map((r) => r.key) } : {}) }
    : { command: input.command, args: input.args ?? [], ...(rows.length ? { envKeys: rows.map((r) => r.key) } : {}) };
  if (rows.length) secrets[input.name] = { [field]: values };
  await writeTools(b, servers, secrets);
}
/** Adds servers from a paste ([{ name, url, headers? } | { name, command, args, env? }], renamed when a name is taken); returns the names added. */
export async function addServers(b, list) {
  // Every entry is checked as the editor checks one (a name is a file name under the state folder and a config key): one bad entry rejects the paste.
  for (const s of list) {
    const rows = Object.entries((s.url ? s.headers : s.env) ?? {}).map(([key, value]) => ({ key, value }));
    const bad = inputProblem({ name: s.name, mode: s.url ? "url" : "command", url: s.url, command: s.command, args: s.args ?? [], headers: s.url ? rows : [], env: s.url ? [] : rows }, IS_WINDOWS);
    if (bad) throw new Error(`${bad}${s.name ? ` (${String(s.name).slice(0, 40)})` : ""}`);
  }
  const { servers, secrets } = await readTools(b);
  const taken = new Set(Object.keys(servers)), added = [];
  for (const s of list) {
    const name = freeName(s.name, taken);
    taken.add(name); added.push(name);
    const values = s.url ? s.headers : s.env;
    servers[name] = s.url ? { type: "http", url: s.url, ...(s.headers ? { headerKeys: Object.keys(s.headers) } : {}) } : { command: s.command, args: s.args ?? [], ...(s.env ? { envKeys: Object.keys(s.env) } : {}) };
    if (values) secrets[name] = { [s.url ? "headers" : "env"]: values };
  }
  await writeTools(b, servers, secrets);
  return added;
}
/** Adds one server from what the owner typed: an http(s) URL, or a command to run (in the bot's home folder). */
export async function addTool(b, text) { return addServers(b, [parseOne(text, IS_WINDOWS)]); }
/** Removes one of the bot's servers (`server` null), or replaces it. */
export async function setTool(b, name, server) {
  const { servers, secrets } = await readTools(b);
  if (server) servers[name] = server; else { delete servers[name]; delete secrets[name]; }
  await writeTools(b, servers, secrets);
}
export const removeTool = (b, name) => setTool(b, name, null);
/**
 * Sets one header of a URL tool (`value` null removes it) without ending the bot's chats: an app sign-in's token (toolauth.js) or a
 * key the owner gave an app. Its value is kept with the other secrets. Returns false when there is no such URL tool.
 */
export async function setToolHeader(b, name, key, value) {
  const { servers, secrets } = await readTools(b), s = servers[name];
  if (!s?.url) return false;
  const headers = { ...valuesOf(secrets, name, "headers") };
  if (value == null) delete headers[key]; else headers[key] = value;
  s.headerKeys = Object.keys(headers);
  if (!s.headerKeys.length) delete s.headerKeys;
  secrets[name] = { ...(secrets[name] ?? {}), headers };
  await writeTools(b, servers, secrets, false);
  return true;
}
/** One header's value of a URL tool, or null. */
export async function toolHeader(b, name, key) { const { secrets } = await readTools(b); return valuesOf(secrets, name, "headers")[key] ?? null; }
/** Functions run before a chat's launch files are written (brief): an app sign-in renews its token there. */
const launchHooks = [];
export const addLaunchHook = (fn) => { launchHooks.push(fn); };

// ---- the bot's skills ----
//
// Its own skills are folders with a SKILL.md: skills/ (which Orca links into every agent's folder), and the agents' own
// folders, .claude/skills (what Claude Code loads) and .agents/skills (what other agents read). Projects the owner
// links are scanned the same way: Claude Code gets them as extra folders at launch, other agents a list in their brief.
// bot.json `skillProjects`: [folder] (up to 20).

export const MAX_SKILL_PROJECTS = 20;
const skillPaths = (b) => (Array.isArray(b.skillProjects) ? b.skillProjects.filter((p) => typeof p === "string" && p).slice(0, MAX_SKILL_PROJECTS) : []);
export { skillPaths };

// The skills in one folder: [{ folder, name, about }].
async function scanSkills(dir) {
  const r = await exec("sh", ["-c", 'cd "$1" 2>/dev/null || exit 0; for d in */; do d="${d%/}"; [ -f "$d/SKILL.md" ] && printf "%s\\t%s\\n" "$d" "$(grep -m1 "^description:" "$d/SKILL.md" | sed "s/^description:[[:space:]]*//")"; done; true', "sh", dir]);
  return r.stdout.split("\n").filter(Boolean).map((l) => { const [folder, about = ""] = l.split("\t"); return { folder, name: folder, about: about.replace(/^["'>|-]+\s*/, "").replace(/["']+$/, "").trim() }; });
}
/**
 * The bot's own skills: { dir, skills: [{ folder, name, about, loadedBy: ["claude" | "agents"] }] }. `dir`: the folder Open folder shows.
 * `loadedBy`: which agents' folders reach the skill, so a row can say Claude only, Not for Claude, or that no agent loads it.
 */
export async function listSkills(b) {
  const [own, claude, agents] = await Promise.all([scanSkills(`${b.home}/skills`), scanSkills(`${b.home}/.claude/skills`), scanSkills(`${b.home}/.agents/skills`)]);
  const c = new Set(claude.map((x) => x.folder)), a = new Set(agents.map((x) => x.folder)), ownNames = new Set(own.map((x) => x.folder));
  const mark = (x) => ({ ...x, loadedBy: [...(c.has(x.folder) ? ["claude"] : []), ...(a.has(x.folder) ? ["agents"] : [])] });
  const only = [...claude, ...agents.filter((x) => !c.has(x.folder))].filter((x) => !ownNames.has(x.folder));
  const dir = own.length || (!claude.length && !agents.length) ? `${b.home}/skills` : claude.length ? `${b.home}/.claude/skills` : `${b.home}/.agents/skills`;
  return { dir, skills: [...own.map(mark), ...only.map(mark)] };
}
/** Gives each skill in skills/ a link in the agents' folders where one is missing (never replaces anything). Not on Windows, where a link isn't one every program reads. */
export async function linkOwnSkills(b) {
  if (IS_WINDOWS) return;
  await exec("sh", ["-c", 'cd "$1" 2>/dev/null || exit 0; [ -d skills ] || exit 0; mkdir -p .claude/skills .agents/skills; for d in skills/*/; do n=$(basename "$d"); [ -f "skills/$n/SKILL.md" ] || continue; for t in .claude/skills .agents/skills; do [ -e "$t/$n" ] || [ -L "$t/$n" ] || ln -s "../../skills/$n" "$t/$n" 2>/dev/null; done; done; true', "sh", b.home]);
}
/** The linked projects with their skills: [{ path, name, status: "local" | "missing", dir, skills }]. */
export async function linkedSkills(b, names = {}) {
  const out = [];
  for (const path of skillPaths(b)) {
    const name = names[path] ?? path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
    if ((await exec("test", ["-d", path])).code !== 0) { out.push({ path, name, status: "missing", dir: null, skills: [] }); continue; }
    const claude = await scanSkills(`${path}/.claude/skills`), agents = await scanSkills(`${path}/.agents/skills`);
    const seen = new Set(claude.map((x) => x.folder));
    const dir = claude.length ? `${path}/.claude/skills` : agents.length ? `${path}/.agents/skills` : null;
    out.push({ path, name, status: "local", dir, skills: [...claude.map((x) => ({ ...x, at: `${path}/.claude/skills/${x.folder}/SKILL.md` })), ...agents.filter((x) => !seen.has(x.folder)).map((x) => ({ ...x, at: `${path}/.agents/skills/${x.folder}/SKILL.md` }))] });
  }
  return out;
}
/** Links or unlinks projects (folders): a running chat is ended, so its next message starts with their skills. */
export async function setSkillProjects(b, paths) {
  await saveMeta(b, { skillProjects: paths.slice(0, MAX_SKILL_PROJECTS) });
  await stopChats(b);
}
/** What the brief says of linked projects' skills for an agent that can't load them itself; "" when there are none (Claude Code loads them from its launch folders). */
export async function linkedSkillsText(b) {
  if (driverOf(b) === "claude") return "";
  const found = (await linkedSkills(b)).filter((p) => p.skills.length);
  if (!found.length) return "";
  return found.map((p) => `- ${p.name}\n${p.skills.map((s) => `  - ${s.name}${s.about ? `: ${s.about}` : ""} (${s.at})`).join("\n")}`).join("\n");
}

/**
 * Writes what a chat is told before its first message (bot.js `instructions`), from the soul and
 * memory as they are now: CLAUDE.md for Claude Code, AGENTS.md for agents that read that.
 */
export async function brief(b) {
  const soul = (await readTextFile(`${b.home}/SOUL.md`)) ?? "";
  const memory = (await readTextFile(`${b.home}/MEMORY.md`)) ?? "";
  const text = instructions(b.name, soul, memory, await linkedSkillsText(b));
  // The folders its tools name exist before it looks for them.
  await exec("mkdir", ["-p", `${b.home}/items`, `${b.home}/automations`, `${b.home}/outbox`, `${b.home}/workers`, `${b.home}/memory`, `${b.home}/requests`]);
  // Its tools and skills, as each agent reads them (a sign-in's token renewed first).
  for (const hook of launchHooks) { try { await hook(b); } catch {} }
  try { await writeLaunchTools(b); await linkOwnSkills(b); } catch {}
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
  const resume = Boolean(await sessionFile(session));
  await start([`bot=${b.slug}`, `chat=${chat}`], b.home, ["claude", ...claudeFlags(b), "--append-system-prompt", identity(b.name),
    ...(resume ? ["--resume", session] : ["--session-id", session]), ...(prompt ? ["--", prompt] : [])]);
  await saveSession(b, chat, session, { first: false });
}

// OpenCode: one run per message. It reads AGENTS.md, which is written before each run.
async function runOpencode(b, chat, text) {
  if (term(b, chat)) throw new Error(`${b.name} is still working. Send this when it has finished.`);
  await brief(b);
  const session = sessionOf(b, chat);
  await start([`bot=${b.slug}`, `chat=${chat}`], b.home, [await resolve("opencode"), "run", "-s", session, "--title", `${b.name} · ${chatOf(b, chat).title}`,
    ...(b.model ? ["-m", b.model] : []), ...(b.permission === "full" ? ["--auto"] : []), text.startsWith("-") ? ` ${text}` : text]);
  await saveSession(b, chat, session, { first: false });
}

// Any other agent: started as Herdr starts it, with AGENTS.md as its brief; the message is typed once it is up.
// One whose session file was found before resumes it; else the time it started is kept, to find its file by.
async function launchScreen(b, chat, text) {
  await brief(b);
  const run = others.get(agentOf(b))?.run ?? [agentOf(b)], c = chatOf(b, chat);
  const tools = await toolArgs(b), argv = [await resolve(run[0]), ...run.slice(1), ...resumeArgs(agentOf(b), c), ...tools.args];
  await start([`bot=${b.slug}`, `chat=${chat}`], b.home, tools.wrapper ? ["sh", tools.wrapper, ...argv] : argv);
  await saveSession(b, chat, c.session ?? uuid(), { first: false });
  if (!c.file) await patchChat(b, chat, { launched: Date.now() });
  for (let i = 0; i < 20 && !term(b, chat); i++) await exec("sleep", ["0.3"]);
  await exec("sleep", ["2.5"]);
  const t = term(b, chat);
  if (t) await exec("hc", ["send", "--", t.address, text]);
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

/**
 * Sends a message to one of the bot's chats, starting its agent when it isn't running. It carries
 * the time it was sent. `opts.owner`: the owner typed it in the chat (false for what Herdr sends).
 */
export async function send(b, message, chat = HOME, opts = {}) {
  let context = "";
  for (const fn of riders) {
    try { const more = await fn(b, chat, { ...opts, launching: !term(b, chat) }); if (more) context += `${context ? "\n\n" : ""}${more}`; } catch {}
  }
  // `opts.raw`: a slash command sent as typed (a time stamp before it would stop the agent reading it as one).
  const text = opts.raw ? message : `${stamp()}\n${context ? `<herdr_context>\n${context}\n</herdr_context>\n` : ""}${message}`;
  const driver = driverOf(b);
  if (driver === "opencode") return runOpencode(b, chat, text);
  const t = term(b, chat);
  if (!t) return driver === "claude" ? launchClaude(b, chat, text) : launchScreen(b, chat, text);
  const r = await exec("hc", ["send", "--", t.address, text]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc send failed");
}

/** What a terminal shows now (its last lines), or "". */
export async function screenAt(address, lines = 40) {
  const r = await exec("hc", ["read", address, "--lines", String(lines)]);
  return r.code === 0 ? r.stdout : "";
}

/** True when a screen shows Claude Code's first-run question: "Is this a project you trust?" */
export const asksTrust = (screen) => /trust this folder/i.test(screen) && /Enter to confirm/i.test(screen);

/**
 * Answers that question with "Yes, I trust this folder", for the owner who just
 * said so with a button. The marker ❯ sits on the chosen answer; "No, exit" comes first.
 */
export async function trustAt(address) {
  const screen = await screenAt(address);
  if (!asksTrust(screen)) return;
  const onYes = screen.split("\n").some((l) => l.includes("❯") && /Yes, I trust/i.test(l));
  const r = await exec("hc", ["keys", address, ...(onYes ? [] : ["down"]), "enter"]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc keys failed");
}

/**
 * What a blocked agent is asking on its screen (Claude Code's permission box): the lines
 * between the last rule and its key hints, or null when the screen shows no question.
 */
export function promptOf(screen) {
  const lines = String(screen ?? "").split("\n");
  let from = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^[─━]{10,}/.test(lines[i].trim())) { from = i; break; }
  if (from < 0) return null;
  const body = [];
  for (const raw of lines.slice(from + 1)) {
    const line = raw.replace(/^\s*[│|]\s?/, "").trimEnd();
    if (/^\s*Esc to cancel/.test(line) || /^\[hc\]/.test(line)) break;
    if (!line.trim() || /^\s*[╌─]{6,}\s*$/.test(line) || /^\s*Tip:/.test(line)) continue;
    body.push(line.trim());
  }
  if (!body.some((l) => /Do you want|\b1\.\s*Yes\b/.test(l))) return null;
  // What is asked, without the numbered answers: those become buttons.
  return body.filter((l) => !/^(❯\s*)?\d\.\s/.test(l)).slice(0, 10).map((l) => (l.length > 220 ? `${l.slice(0, 219)}…` : l)).join("\n");
}

/** Answers that question for the owner who just pressed a button: yes is "1. Yes" (this once), no is Esc, which declines. */
export async function answerAt(address, yes) {
  const r = await exec("hc", ["keys", address, yes ? "1" : "esc"]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc keys failed");
}

/** Stops what a chat is doing now, as its stop key would; the chat stays. */
export async function interrupt(b, chat = HOME) {
  const t = term(b, chat);
  if (!t) return;
  if (driverOf(b) === "opencode") { await exec("hc", ["kill", t.address]); return; }
  await exec("hc", ["interrupt", t.address]);
}

/** Ends what one chat is running. */
export async function stop(b, chat = HOME) {
  const t = term(b, chat);
  if (t) await exec("hc", ["kill", t.address]);
}
// Ends every chat of the bot (its workers go on), so the next message starts with what changed.
export async function stopChats(b) {
  for (const t of termsOf(b).filter((x) => !x.labels?.worker)) await exec("hc", ["kill", t.address]);
}

/**
 * Changes how the bot runs ({ agent } / { model } / { effort } / { permission }; "" is the
 * agent's own default). Running chats are ended so their next message resumes the same
 * conversation with the new choice. Another agent starts new conversations: the soul and
 * memory carry over, the chats so far stay with the agent that had them. Refused while it works.
 */
export async function configure(b, patch) {
  if (chatsOf(b).some((c) => statusOf(b, c.id) === "working")) throw new Error(`${b.name} is working. Change this when it has finished.`);
  await stopChats(b);
  if (patch.agent && patch.agent !== agentOf(b)) {
    Object.assign(b, { agent: patch.agent });
    patch = { agent: patch.agent, model: "", effort: "", session: newSession(b), chats: (b.chats ?? []).map((c) => ({ ...c, session: newSession(b) })),
      rooms: (b.rooms ?? []).map((c) => ({ ...c, session: newSession(b) })) };
  }
  await saveMeta(b, patch);
}

/** Ends a chat's run and points it at a new, empty conversation. */
export async function newChat(b, chat = HOME) {
  await stop(b, chat);
  const old = chatOf(b, chat);
  // The conversation it replaces stays in history, as a chat of its own.
  const kept = chat === HOME && old.session && (await sessionFile(old.session))
    ? [...(b.chats ?? []), { id: `c${hex(6)}`, title: `Home Chat · ${isoNow().slice(5, 16).replace("T", " ")}`, session: old.session, created: isoNow(), past: true }] : null;
  if (kept) await saveMeta(b, { chats: kept });
  await saveSession(b, chat, newSession(b));
}

/** Adds a side chat ("a separate topic with this bot") and returns its id. `more`: extra meta (agent, ...). */
export async function addChat(b, title, more = {}) {
  const id = `c${hex(6)}`;
  await saveMeta(b, { chats: [...(b.chats ?? []), { id, title: String(title || "New chat").slice(0, 60), session: newSession(b), created: isoNow(), ...more }] });
  return id;
}

/** Deletes a side chat: its run ends and it leaves the bot's list for good (its conversation stays with the agent). */
export async function removeChat(b, chat) {
  if (chat === HOME) return;
  await stop(b, chat);
  await saveMeta(b, { chats: (b.chats ?? []).filter((c) => c.id !== chat), closedChats: closedChatsOf(b).filter((c) => c.id !== chat) });
}

// ---- chat meta ----
// A side chat is { id, title, session, created, titled?, forkOf?, seed?, agent? }: `titled` once the owner named it
// (an unnamed one takes its title from its first message, see chats.js), `forkOf` = { id, title } of the chat it was
// forked from, `seed` = what a fork on an agent whose sessions can't be copied reads with its first message.
// A chat closed from its tab moves to `closedChats` (same shape, plus closedAt in ms): Session History lists those.

/** An untitled chat's title: the default names a new chat gets. */
export const UNTITLED = /^(Chat \d+|New chat)$/;
export const closedChatsOf = (b) => (Array.isArray(b.closedChats) ? b.closedChats : []);
/** Names a side chat. `auto`: the title came from its first message, so the owner can still name it. */
export async function renameChat(b, chat, title, auto = false) {
  const name = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name || chat === HOME) return;
  const patch = (c) => (c.id === chat ? { ...c, title: name, titled: !auto } : c);
  await saveMeta(b, { chats: (b.chats ?? []).map(patch), closedChats: closedChatsOf(b).map(patch) });
}
/** Closes a side chat from its tab: its run ends and it moves to Session History (its conversation is kept). */
export async function closeChat(b, chat) {
  const c = (b.chats ?? []).find((x) => x.id === chat);
  if (!c) return;
  await stop(b, chat);
  await saveMeta(b, { chats: (b.chats ?? []).filter((x) => x.id !== chat), closedChats: [{ ...c, closedAt: Date.now() }, ...closedChatsOf(b).filter((x) => x.id !== chat)] });
}
/** Brings a closed chat back as a tab. */
export async function reopenChat(b, chat) {
  const c = closedChatsOf(b).find((x) => x.id === chat);
  if (!c) return;
  const { closedAt: _gone, ...open } = c;
  await saveMeta(b, { chats: [...(b.chats ?? []), open], closedChats: closedChatsOf(b).filter((x) => x.id !== chat) });
}

// Copies a Claude session's file under a new id, up to and including the entry `at` (all of it without one); a cut
// that would leave a tool call without its result is moved back to before the call.
const COPY_SESSION = `f="$1"; out="$2"; at="$3"; old="$4"; new="$5"; tmp="$out.tmp"; n=""
[ -n "$at" ] && n=$(grep -n -m1 "\\"uuid\\":\\"$at\\"" "$f" | cut -d: -f1)
if [ -n "$at" ] && [ -z "$n" ]; then echo "That message isn't in the conversation." >&2; exit 1; fi
if [ -n "$n" ]; then head -n "$n" "$f" > "$tmp"; else cat "$f" > "$tmp"; fi
while [ -n "$n" ] && [ -s "$tmp" ] && tail -n 1 "$tmp" | grep -q '"type":"tool_use"'; do c=$(wc -l < "$tmp"); head -n $((c - 1)) "$tmp" > "$tmp.2"; mv "$tmp.2" "$tmp"; done
sed "s/$old/$new/g" "$tmp" > "$out"; rm -f "$tmp"`;

/**
 * Forks a chat into a new side chat, "Fork of {title}", and returns its id. `atUuid`: only up to and including that
 * transcript entry. Claude: its session file is copied under a new session id. Another agent: the new chat starts
 * empty and its first message carries what was said so far (chats.js `seedRider`).
 */
export async function forkChat(b, chat, atUuid) {
  const from = chatOf(b, chat);
  const id = `c${hex(6)}`, session = newSession(b);
  let seed = null;
  if (driverOf(b) === "claude") {
    const path = await sessionFile(from.session);
    const at = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(String(atUuid ?? ""))?.[0] ?? "";
    if (atUuid && !at) throw new Error("That message isn't in the conversation.");
    if (path) {
      const r = await exec("sh", ["-c", COPY_SESSION, "sh", path, path.replace(/[^/]+$/, `${session}.jsonl`), at, from.session, session]);
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "Couldn't copy the conversation.");
    }
  } else {
    let items = await transcript(b, chat);
    const cut = atUuid ? items.map((i) => i.uuid === atUuid || i.id === atUuid).lastIndexOf(true) : -1; // OpenClaude rows are `${uuid}-${n}`: match the entry uuid too, through its last row
    if (cut >= 0) items = items.slice(0, cut + 1);
    const said = items.filter((i) => i.kind === "user" || i.kind === "text").map((i) => `${i.kind === "user" ? "Owner" : b.name}: ${i.text}`).join("\n\n");
    if (said) seed = said.length > 12000 ? `…${said.slice(-12000)}` : said;
  }
  await saveMeta(b, { chats: [...(b.chats ?? []), { id, title: `Fork of ${from.title}`.slice(0, 60), session, created: isoNow(), titled: true,
    forkOf: { id: chat, title: from.title }, ...(seed ? { seed } : {}) }] });
  return id;
}

/** Where a deleted bot's folder is kept: ~/.herdr/bots-removed. */
export const removedDir = () => `${home()}/.herdr/bots-removed`;
/**
 * Deletes a bot: ends what it runs and moves its folder (soul, memory, items, automations) to
 * `removedDir()`, where it stays. Only a folder directly under the bots root that holds a bot.json is moved.
 */
export async function removeBot(b) {
  const dir = root(home());
  if (!b.slug || b.slug.includes("/") || b.slug.startsWith(".") || b.home !== `${dir}/${b.slug}`) throw new Error("Not a bot folder.");
  if ((await readTextFile(`${b.home}/bot.json`)) == null) throw new Error("Not a bot folder.");
  for (const t of termsOf(b)) await exec("hc", ["kill", t.address]);
  await exec("mkdir", ["-p", removedDir()]);
  const r = await exec("mv", ["--", b.home, `${removedDir()}/${b.slug}-${isoNow().replace("T", "-").replace(/:/g, "")}`]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "Couldn't move the folder.");
}

// ---- conversations ----

export { CONTEXT, limitOf };

/** A Claude session's conversation (see `transcript`). `last`: only its final lines. */
export async function claudeTranscript(session, last = 400) {
  return readClaude(await sessionFile(session), last);
}

const usages = new Map(); // "slug/chat" -> what its context holds, as last read (contextUsage)

/** A model's context window in tokens, when known: Claude's is 200k unless its name ends in [1m] (Orca claude-context-usage.ts). */
export function windowOf(model, reader) {
  if (reader === "claude") return /\[1m\]$/i.test(String(model ?? "").trim()) ? 1000000 : 200000;
  return null;
}

/**
 * What a chat's context holds, from its newest usage-bearing reply (Orca deriveNativeChatContextUsage):
 * { used, window, percent, rows: [[name, tokens]], model } or null (nothing measured yet, or compacted since).
 * The composer draws it with transcript.js `renderContextRing`.
 */
export function contextUsage(b, chat = HOME) {
  return usages.get(`${b.slug}/${chat}`) ?? null;
}
function measure(b, chat, items) {
  let found = null;
  for (let k = items.length - 1; k >= 0; k--) {
    const i = items[k];
    if (i.kind === "compact") break;
    if (i.usage) { found = i; break; }
  }
  const used = found ? contextTokens(found.usage) : 0;
  // Replies don't name a [1m] model; the bot's model setting may, and a context past 200k can only be the larger window.
  const named = windowOf(/\[1m\]/i.test(String(b.model ?? "")) ? b.model : found?.model, readerOf(b));
  const window = found ? found.window ?? (named && used > named ? 1000000 : named) : null;
  const u = found && used > 0 && window ? {
    used, window, percent: Math.round((used / window) * 100), model: found.model ?? null,
    rows: [["Cached", found.usage.cacheRead], ["New this turn", found.usage.input + found.usage.cacheWrite], ["Last reply", found.usage.output]].filter((r) => r[1] > 0),
  } : null;
  usages.set(`${b.slug}/${chat}`, u);
}

// A screen agent's session file, once its agent has written one in the bot's folder (kept on the chat).
async function screenFile(b, chat) {
  const c = chatOf(b, chat);
  if (c.file) return c.file;
  if (!FINDABLE.has(agentOf(b)) || !c.launched) return null;
  // What other chats found already: their files (one database holds every session of a SQLite agent: its ids).
  const taken = allChats(b).filter((x) => x.id !== chat && x.file).map((x) => (inDatabase(agentOf(b)) ? x.session : x.file));
  const hit = await findSession(agentOf(b), b.home, c.launched, taken);
  if (!hit) return null;
  if (hit.session) await saveSession(b, chat, hit.session);
  await patchChat(b, chat, { file: hit.file }); // after: a new session id clears the old one's file
  return hit.file;
}

/** The session file a chat is read from (Claude's, or a screen agent's), or null. */
export async function chatFile(b, chat = HOME) {
  const reader = readerOf(b);
  if (reader === "claude" && agentOf(b) === "claude") return sessionFile(chatOf(b, chat).session);
  if (reader && reader !== "opencode") return screenFile(b, chat);
  return null; // OpenCode's sessions are read whole: no pages
}

/**
 * A chat's conversation so far, oldest first. `opts.last`: how many lines of its session file to read
 * (the chat view pages back by raising it). Items keep the kinds callers know, with more fields:
 *   user      { text, tag?, marks, images: [{ path, file? }], files: [{ kind, file, name }], uuid }
 *   text      { text, usage?, model?, uuid }       what the bot said
 *   thinking  { text, took }                       its reasoning (empty when the agent hides it)
 *   step      a tool call: { text, name, input, category, file, command, output, error, exit, done,
 *             diff?: { file, lines, added, removed }, tasks?: [{ text, status }], images, sub?, callId, uuid }
 *   item      the bot changed one of its items: { n, verb, text }
 *   limit     a usage limit stopped the turn: { text, reset, window }
 *   compact   the agent compacted its context
 *   notice    { tone: "fork", text }
 *   note | sched | mail | worker | owner-items | error | screen (an agent without a reader: its screen)
 * Any item may carry `turnTook` (the agent's own measure of the turn that ended there).
 */
export async function transcript(b, chat = HOME, opts = {}) {
  const session = chatOf(b, chat).session, reader = readerOf(b), last = opts.last;
  let items;
  if (reader === "opencode" && agentOf(b) === "opencode") items = await readOpencode(await resolve("opencode"), b.home, session);
  else if (reader === "opencode") {
    const file = await screenFile(b, chat), data = file ? await readDbSession(file, chatOf(b, chat).session) : null;
    items = data ? await parseOpencode(data) : null;
  }
  else if (reader === "claude" && agentOf(b) === "claude") items = await readClaude(await sessionFile(session), last ?? 400);
  else if (reader) {
    const file = await screenFile(b, chat);
    items = !file ? null : reader === "codex" ? await readCodex(file, last ?? 600) : reader === "grok" ? await readGrok(file, last ?? 600)
      : reader === "omp" ? await readOmp(file, last ?? 600) : await readClaude(file, last ?? 400);
  }
  if (!items) {
    const t = term(b, chat); // no session file to read: its chat is what its terminal shows
    return t ? [{ id: `screen-${t.address}`, kind: "screen", text: (await screenAt(t.address, 200)).trimEnd(), at: Date.now() }] : [];
  }
  await resolveImages(items);
  measure(b, chat, items);
  return items;
}

/** How many lines a chat's session file has, so the view knows whether earlier messages are left (0: unknown). */
export async function transcriptLines(b, chat = HOME) {
  const file = await chatFile(b, chat);
  if (!file) return 0;
  return readerOf(b) === "claude" ? claudeLines(file) : Number((await exec("sh", ["-c", 'wc -l < "$1"', "sh", file])).stdout.trim()) || 0;
}

/** A Task/Agent step's own conversation (Claude only): its subagent's file next to the session. */
export async function subagentTranscript(b, chat, callId) {
  return readerOf(b) === "claude" ? resolveImages(await readClaudeSubagent(await chatFile(b, chat), callId)) : [];
}

// ---- items: the bot's task board, items/<n>.json, written by the bot ----

// Every *.json file in a folder: [{ file, raw, data, mtime }], skipping ones that don't parse.
export async function readJsonDir(dir) {
  const r = await exec("sh", ["-c", 'for f in "$1"/*.json; do [ -f "$f" ] && { printf "\\n@@FILE %s %s\\n" "' + mtimeOf('"$f"') + '" "$(basename "$f")"; cat "$f"; }; done; true', "sh", dir]);
  const out = [];
  for (const chunk of r.stdout.split("\n@@FILE ").slice(1)) {
    const nl = chunk.indexOf("\n");
    const head = chunk.slice(0, nl), raw = chunk.slice(nl + 1);
    const sp = head.indexOf(" ");
    try { out.push({ file: head.slice(sp + 1), mtime: Number(head.slice(0, sp)) * 1000, raw, data: JSON.parse(raw) }); } catch {}
  }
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
export async function listItems(b, live = new Set()) {
  const found = await readJsonDir(`${b.home}/items`);
  const now = Date.now(), days = staleDays(b);
  return found.map(({ file, data, mtime }) => {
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
      links: Array.isArray(data.links) ? data.links.map(String).slice(0, ITEM_LIMITS.links) : [],
      created: Date.parse(String(data.created_at ?? data.created ?? data.createdAt ?? "")) || 0,
      // An entry: who, when, what; for the owner's own also what it answered (answers, total, reply_to) and carried (images, files).
      activity: Array.isArray(data.activity) ? data.activity.filter((a) => a && a.text).map((a) => ({ at: a.at ? String(a.at) : "", text: String(a.text), by: ["bot", "owner", "herdr"].includes(a.by) ? a.by : "",
        ...(a.kind ? { kind: String(a.kind), data: a.data && typeof a.data === "object" ? a.data : {} } : {}),
        ...(Array.isArray(a.answers) ? { answers: a.answers.map((x) => ({ question: String(x.question ?? ""), answer: String(x.answer ?? "") })), total: Number(a.total) || a.answers.length } : {}),
        ...(a.reply_to ? { reply_to: String(a.reply_to) } : {}), ...(Array.isArray(a.images) ? { images: a.images.map(String) } : {}), ...(Array.isArray(a.files) ? { files: a.files.map(String) } : {}) })) : [],
    };
  }).sort((x, y) => y.n - x.n);
}

/**
 * Gives the bot `items.md`: all its items and workers in one file it can read at once, so it has
 * no reason to open every file (or loop over them with a shell command, which may stop to ask).
 * `workers`: work.js `listWorkers`.
 */
export async function writeDigest(b, items, workers = []) {
  const line = (i) => `- #${i.n} ${i.title}${i.status === "needs_you" && i.ask ? ` — asked: ${i.ask.question}` : ""}${i.status === "waiting" && i.waiting_on ? ` — waiting on: ${i.waiting_on}` : ""}${i.snoozed ? ` — snoozed until ${isoNow(new Date(i.snoozed)).replace("T", " ").slice(0, 16)}` : ""}${i.stale ? " — stale" : ""}${i.close_note ? ` — ${i.status}: ${i.close_note}` : ""}`;
  const open = items.filter((i) => i.status !== "done" && i.status !== "canceled").sort((x, y) => x.n - y.n);
  const shut = items.filter((i) => i.status === "done" || i.status === "canceled").slice(0, 20);
  const part = (title, list) => (list.length ? [`## ${title}`, ...list.map(line), ""] : []);
  const text = ["# Your items", "", "Generated by Herdr from `items/*.json` whenever one changes. Read this instead of opening every file; to change an item, edit its own file (`items/<n>.json`).", "",
    ...(items.length ? [] : ["(none yet)", ""]),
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
    d.snoozed_until = null;
    note(d, { by: "owner", text: lines, answers, total: item.asks.length });
  });
  await tell(b, `[Herdr item #${item.n} answered] ${lines}\n\n${left
    ? `Your owner answered ${answers.length === 1 ? "one of your questions" : "some of your questions"} on item ${item.n} "${item.title}"; the rest still wait on them, so the item stays Needs you.`
    : `Your owner answered your question on item ${item.n} "${item.title}", and the item is In progress again: carry on with that answer. If your question still stands, set it to Needs you again with only what's left.`}\n${CHECK([item.n])}`, item.chat);
}

/** The owner's comment on an item: recorded on it, then sent to the bot. A reply to a Needs you item moves it to In progress; any comment ends a snooze. */
export async function commentItem(b, item, text, extra = {}) {
  const replied = item.status === "needs_you";
  await patchItem(b, item, (d) => {
    note(d, { by: "owner", text, ...(extra.images?.length ? { images: extra.images } : {}), ...(extra.files?.length ? { files: extra.files } : {}), ...(extra.reply_to ? { reply_to: extra.reply_to } : {}) });
    if (replied) { d.status = "working"; d.ask = null; }
    if (d.snoozed_until) { d.snoozed_until = null; note(d, { by: "herdr", text: "Back from snooze early" }); }
  });
  await tell(b, `[Herdr item #${item.n} comment] ${text}${extra.skills?.length ? `\n\nUse these skills for it: ${extra.skills.join(", ")}.` : ""}${replied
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
  const lines = [];
  for (const item of list) {
    const was = item.status === "done" || item.status === "canceled";
    const verb = VERBS[status] ?? (was ? `reopened it as ${STATUS_NAMES[status]}` : `moved it to ${STATUS_NAMES[status]}${note_ ? `: "${note_}"` : ""}`);
    await patchItem(b, item, (d) => {
      d.status = status; d.snoozed_until = null;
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
  for (const chat of chats) {
    const mine = list.filter((i) => i.chat === chat);
    await tell(b, `[Herdr items: ${status} ${mine.map((i) => i.n).join(",")}]\nYour owner changed ${mine.length === 1 ? `item ${mine[0].n} "${mine[0].title}"` : `${mine.length} items`}:\n${lines.filter((l) => mine.some((i) => l.startsWith(`- item ${i.n} `))).join("\n")}\n${next}\n${CHECK(ns)}`, chat);
  }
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

/** What the bot is for: the first paragraph of its SOUL.md that isn't a heading or the starter text. */
export async function purposeOf(b) {
  const soul = (await readTextFile(`${b.home}/SOUL.md`)) ?? "";
  for (const para of soul.split(/\n\s*\n/)) {
    const line = para.replace(/\s+/g, " ").trim();
    if (!line || line.startsWith("#") || line.startsWith("(not set up yet)") || line.startsWith("Describe ")) continue;
    return line;
  }
  return "";
}

/** Whoever renames a file first owns it: how several copies of the mod do a thing once. */
export async function claim(path, claimed) {
  const r = await exec("sh", ["-c", '[ -f "$1" ] && mv "$1" "$2"', "sh", path, claimed]);
  return r.code === 0;
}

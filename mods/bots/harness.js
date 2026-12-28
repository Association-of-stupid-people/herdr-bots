// The agent programs ("harnesses") of this machine: which are here, whether each can be used, what
// models it offers, and how much each is allowed to do.
//
// Nothing here reads a harness's credentials. Whether it is signed in comes from its own status or
// model-list command, and only what is named below is kept of what that prints.

import { home, readTextFile } from "herdr";
import { exec, find, forget, platform, IS_WINDOWS } from "./win.js";
import { probe } from "./probe.js";
import { OPENCODE_GUARDED } from "./rights.js";

export const CATALOG = [
  { key: "claude", name: "Claude Code", bins: ["claude"], signin: "claude auth login" },
  { key: "codex", name: "Codex", bins: ["codex"], pkg: "@openai/codex", signin: "codex login" },
  { key: "opencode", name: "OpenCode", bins: ["opencode"], pkg: "@opencode/cli", signin: "opencode auth login" },
  { key: "omp", name: "omp", bins: ["omp"], pkg: "@oh-my-pi/pi-coding-agent", signin: "omp login" },
  { key: "command-code", name: "Command Code", bins: ["command-code", "cmdc"], pkg: "command-code", signin: "cmdc login", needs: "Needs Node.js 22 or newer." },
];
export const entryOf = (key) => CATALOG.find((e) => e.key === key);

export const installCommand = (entry, os) => entry.pkg ? `npm i -g ${entry.pkg}`
  : os === "windows" ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash";

// ---- what each may do ----

const ALL = ["ask", "edits", "auto", "full"], THREE = ["ask", "edits", "full"], TWO = ["ask", "full"];
// "Accept edits" only where the harness can be held to it: edits stay in the folder, and never touch
// what it would obey there. Codex, omp and the rest can't be (their own settings, or no sandbox).
const MODES = { claude: ALL, codex: TWO, opencode: THREE, omp: TWO, "command-code": TWO, gemini: TWO };
/** The permission modes a harness can be held to; none: it goes by its own settings. */
export const modesOf = (key) => MODES[key] ?? [];

// Harnesses a bot could always be set to "Accept edits" on without that giving it more than before.
// The others ask by themselves until the person says otherwise.
const EDITS_BY_DEFAULT = ["claude", "codex", "opencode", "omp"];

/** The mode a bot runs `key` in, or null where nothing enforces one. A mode it lacks becomes a stricter one. */
export function modeOf(b, key) {
  const has = modesOf(key);
  if (!has.length) return null;
  const chosen = b.permission || (EDITS_BY_DEFAULT.includes(key) ? "edits" : "ask");
  return has.includes(chosen) ? chosen : chosen === "auto" && has.includes("edits") ? "edits" : "ask";
}

const FULL = "Edits and runs anything without asking. Only for bots you trust with your computer.";
// Said of a harness whose asking mode was never run here.
const UNCHECKED = "Asks by its own settings; Bots has not checked this.";
const WORDS = {
  codex: { ask: "Codex asks in its own terminal before it edits a file or runs a command it doesn’t trust." },
  opencode: {
    ask: "Reads and searches without asking, and asks you here before it edits a file, fetches from the web or leaves its folder. It runs no commands and has no sub-agents here.",
    edits: "Edits files in its folder, but not the settings there that programs obey, and asks you before the web or other folders. It runs no commands and has no sub-agents here.",
  },
  omp: { ask: "omp asks in its own terminal before it writes a file or runs a command. It reads without asking, web pages too, and does what your own omp settings allow. It has no sub-agents here." },
  "command-code": { ask: UNCHECKED },
  gemini: { ask: UNCHECKED },
};
/** What the chosen mode means on this harness, in words. */
export const modeWords = (key, mode, name) => mode == null ? `Herdr can’t set how much ${name} may do: it goes by its own settings.`
  : mode === "full" ? FULL : WORDS[key]?.[mode] ?? "";

const FLAGS = {
  codex: { ask: ["-a", "untrusted", "-s", "read-only"], full: ["-a", "never", "-s", "danger-full-access"] },
  // Ask: its built-in tools without "task" and "eval" (whose agent() starts one too): one yes to a
  // sub-agent would cover all it runs (19.8.12).
  omp: { ask: ["--approval-mode", "always-ask", "--tools", "read,edit,write,bash,grep,glob,wait,todo,web_search"], full: ["--approval-mode", "yolo"] },
  "command-code": { ask: ["--permission-mode", "default"], full: ["--permission-mode", "yolo"] },
  gemini: { ask: ["--approval-mode", "default"], full: ["--approval-mode", "yolo"] },
};
const MODEL_FLAG = { codex: "-m", omp: "--model", "command-code": "-m", gemini: "-m" };

/** What a harness that runs in a terminal is started with, after its program: its mode and model. */
export async function screenArgs(key, b) {
  const mode = modeOf(b, key);
  return [...(mode ? FLAGS[key][mode] : []), ...(b.model && MODEL_FLAG[key] ? [MODEL_FLAG[key], b.model] : [])];
}

const rule = (action, effect, resource = "*") => ({ action, resource, effect });
// OpenCode's own scratch folders, the only outside ones left open. (Its settings folder is not one.)
const SCRATCH = /[\\/]opencode[\\/](shell|tool-output)[\\/]|[\\/](tmp|temp|t)[\\/]opencode[\\/]\*$/i;

/**
 * The permission rules of an OpenCode session. `theirs`: the rules of the person's own settings, as
 * OpenCode gives them for its build agent. The last rule that matches wins: what theirs ask about or
 * refuse comes after what is allowed here, and what is denied here comes after theirs, so that no
 * "ask" of theirs turns it back on. Of what they allow, only OpenCode's own scratch folders are kept.
 * `allowed`: what their own settings allow again after refusing something, kept with Full.
 */
export function opencodeRules(mode, theirs = [], allowed = []) {
  // The service takes no flag for "everything": it is allowed by rule, their refusals kept ("no
  // shell but git" among them).
  if (mode === "full") {
    const from = theirs.findIndex((r) => r.effect === "deny");
    const kept = (r) => r.effect === "deny" || (r.effect === "allow" && allowed.some((x) => x.action === r.action && x.resource === r.resource));
    return [rule("*", "allow"), ...(from < 0 ? [] : theirs.slice(from).filter(kept))];
  }
  return [
    rule("*", "ask"), rule("read", "allow"), rule("glob", "allow"), rule("grep", "allow"), rule("skill", "allow"),
    rule("question", "allow"), // asking the owner is what a question is for
    ...(mode === "edits" ? [rule("edit", "allow")] : []),
    rule("external_directory", "ask"),
    ...theirs.filter((r) => r.effect !== "allow" || (r.action === "external_directory" && SCRATCH.test(r.resource))),
    // Denied, so last. What a program would obey in the folder is never edited.
    ...(mode === "edits" ? OPENCODE_GUARDED.map((r) => rule("edit", "deny", r)) : []),
    // No sub-agents: one can be taken up again later, with the rules it had when it was made (2.0.16).
    rule("subagent", "deny"),
    // Its code sandbox fetches from the web, and runs under "ask" without asking (2.0.16).
    rule("execute", "deny"),
    // No shell at all: it checks the commands it can name, and a PowerShell expression names none,
    // so it would run unasked.
    rule("shell", "deny"),
  ];
}

// ---- detection ----

const versionIn = (text) => /\d+\.\d+(\.\d+)?/.exec(text)?.[0] ?? null;
// Every look at a program has a limit, and leaves nothing of it running.
const run = (path, args, timeout = 30000) => probe(path, args, timeout);
const json = (text) => { try { return JSON.parse(text.slice(text.search(/[[{]/))); } catch { return null; } };
const ids = (text) => text.split("\n").map((l) => l.trim()).filter((l) => /^[^\s/]+\/\S+$/.test(l));

const SUBSCRIPTION = "Anthropic models on a Claude Pro or Max sign-in aren’t offered here: that sign-in is only for Anthropic’s own apps.";
const CANT_TELL = "How Anthropic models are billed follows omp’s own sign-in. A Claude Pro or Max sign-in may only be used in Anthropic’s own apps.";

/**
 * `opencode models`, as ids. It answers with nothing the first time it is asked from a folder it has
 * not loaded yet, so an empty list is asked for again before it is believed.
 */
export async function opencodeModels(path) {
  for (let i = 0; ; i++) {
    const r = await run(path, ["models"], 30000), list = ids(r.stdout);
    if (list.length || r.code !== 0 || i >= 2) return { r, list };
    await exec("sleep", ["0.5"]);
  }
}

// Each: { ok: signed in (false: say how; null: can't tell), models: [[id, label]], note }.
const STATUS = {
  async claude(path) {
    const r = await run(path, ["auth", "status", "--json"], 15000);
    const ok = json(r.stdout)?.loggedIn;
    return { ok: typeof ok === "boolean" ? ok : null, models: null };
  },
  async codex(path) {
    // Its words hold part of the key: only the exit code is looked at.
    const ok = (await run(path, ["login", "status"], 15000)).code === 0;
    const list = json((await run(path, ["debug", "models"])).stdout)?.models ?? [];
    return { ok, models: list.filter((m) => m.visibility !== "hide").map((m) => [m.slug, m.display_name ?? m.slug]) };
  },
  async opencode(path) {
    let { r, list } = await opencodeModels(path), note = null;
    if (list.some((id) => id.startsWith("anthropic/"))) {
      // "signed in with a subscription" is what OpenCode itself calls OAuth.
      const auth = json((await run(path, ["auth", "list", "--format", "json"])).stdout);
      const oauth = Array.isArray(auth) && auth.some((c) => (c.integrationID ?? c.providerID ?? c.provider ?? c.id) === "anthropic" && /oauth/i.test(String(c.type ?? c.value?.type ?? c.method ?? "")));
      if (oauth) { list = list.filter((id) => !id.startsWith("anthropic/")); note = SUBSCRIPTION; }
    }
    return { ok: r.code === 0 ? list.length > 0 || note != null : null, models: list.map((id) => [id, id.slice(id.indexOf("/") + 1)]), note };
  },
  async omp(path) {
    const r = await run(path, ["models", "--json"], 60000);
    const list = json(r.stdout)?.models;
    if (!Array.isArray(list)) return { ok: null, models: [] };
    const models = list.filter((m) => !m.kind || m.kind === "chat").map((m) => [m.selector ?? `${m.provider}/${m.id}`, m.name ?? m.id]);
    return { ok: list.length > 0, models, note: list.some((m) => m.provider === "anthropic") ? CANT_TELL : null };
  },
  async "command-code"(path) {
    const r = await run(path, ["status"], 30000);
    return { ok: r.code === 0 && !/not\s+(logged|signed|authenticated)/i.test(r.stdout + r.stderr), models: [] };
  },
};

// Where npm keeps global packages: a folder there with no program to start is a broken install.
function npmRoots() {
  const h = home().replace(/\\/g, "/");
  return IS_WINDOWS ? [`${h}/AppData/Roaming/npm/node_modules`] : [`${h}/.npm-global/lib/node_modules`, "/usr/local/lib/node_modules", "/opt/homebrew/lib/node_modules"];
}

/** One harness as this machine has it: { key, name, state, version, path, models, note, command }. */
export async function look(entry, os) {
  const row = (state, more = {}) => ({ key: entry.key, name: entry.name, state, version: null, path: null, models: [], note: null, command: null, ...more });
  let path = null;
  for (const bin of entry.bins) if ((path = await find(bin))) break;
  if (!path) {
    if (entry.pkg) {
      const r = await exec("sh", ["-c", 'for d do [ -d "$d" ] && exit 0; done; exit 1', "sh", ...npmRoots().map((root) => `${root}/${entry.pkg}`)]);
      if (r.code === 0) return row("broken", { note: "Its package is installed, but there is no program to start. Install it again:", command: installCommand(entry, os) });
    }
    return row("absent", { note: entry.needs ?? null, command: installCommand(entry, os) });
  }
  const said = await run(path, ["--version"], 20000);
  const version = versionIn(said.stdout);
  if (said.code !== 0) return row("broken", { path, note: "It is installed, but it doesn’t start. Install it again:", command: installCommand(entry, os) });
  if (entry.key === "opencode" && version && Number(version.split(".")[0]) < 2) return row("broken", { path, version, note: "Bots needs OpenCode 2 or newer. Update it:", command: installCommand(entry, os) });
  const { ok, models, note = null } = await STATUS[entry.key](path);
  if (ok === false) return row("signin", { path, version, note: "Installed, but not signed in. Run:", command: entry.signin });
  return row("ready", { path, version, models: models ?? [], note: note ?? (ok == null ? "Couldn’t check whether it is signed in." : null) });
}

// The models chosen lately, latest first, by harness: listed first where there are many.
const recentPath = () => `${home()}/.herdr/bots-state/models.json`;
let recent = {};
export async function loadRecent() {
  try { const kept = JSON.parse((await readTextFile(recentPath())) ?? "{}"); if (kept && typeof kept === "object") recent = kept; } catch {}
  return recent;
}
export const recentOf = (key) => (Array.isArray(recent[key]) ? recent[key] : []);
/** Notes a model as just chosen; `keep(path, text)` writes it down. */
export async function remember(key, model, keep) {
  if (!model) return;
  await loadRecent();
  recent = { ...recent, [key]: [model, ...recentOf(key).filter((m) => m !== model)].slice(0, 12) };
  await keep(recentPath(), `${JSON.stringify(recent)}\n`);
}

const cachePath = () => `${home()}/.herdr/bots-state/harness.json`;
let rows = null, running = null;

/** What was found last, without looking: this window's, else the one a window wrote down. */
export async function cached() {
  if (rows) return rows;
  try { const kept = JSON.parse((await readTextFile(cachePath())) ?? "null"); if (Array.isArray(kept)) rows ??= kept; } catch {}
  return rows ?? [];
}
export const rowsNow = () => rows ?? [];

/**
 * Looks for every harness at once; `onRow(rows)` as each answers. One look at a time. `force` looks
 * again for programs found before. `keep(rows)` writes down what was found.
 */
// Everyone who waits on the look that is running hears each row; one that can't be told any more
// (its dialog was closed) is dropped.
const listeners = new Set();
const tell = (rows) => { for (const f of [...listeners]) { try { f(rows); } catch { listeners.delete(f); } } };

export function detect({ force = false, onRow, keep } = {}) {
  if (onRow) listeners.add(onRow);
  if (running) return running;
  running = (async () => {
    if (force) forget();
    await cached();
    const os = await platform(), found = new Map((rows ?? []).map((r) => [r.key, r]));
    const ordered = () => CATALOG.map((e) => found.get(e.key)).filter(Boolean);
    await Promise.all(CATALOG.map(async (entry) => {
      try { found.set(entry.key, await look(entry, os)); }
      catch (e) { found.set(entry.key, { key: entry.key, name: entry.name, state: "broken", version: null, path: null, models: [], note: `Couldn’t check it: ${e?.message ?? e}`, command: null }); }
      rows = ordered();
      tell(rows);
    }));
    try { await keep?.(cachePath(), `${JSON.stringify(rows)}\n`); } catch {}
    return rows;
  })().finally(() => { running = null; listeners.clear(); });
  return running;
}
export function reset() { rows = null; running = null; recent = {}; listeners.clear(); }

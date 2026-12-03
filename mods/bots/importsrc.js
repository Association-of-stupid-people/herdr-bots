// Which bots other apps keep on this computer, for "Import from another app" and the first-bot
// nudge (Orca: main/bots/bot-import-sources.ts and shared/bots/bot-import.ts). Reads folder names and
// a workspace's IDENTITY.md name line only: config, keys and databases are never opened.

import { exec, IS_WINDOWS } from "./win.js";
import { home, readTextFile } from "herdr";

export const IMPORT_APPS = { openclaw: "OpenClaw", hermes: "Hermes", openbot: "OpenBot", export: "another app" };
const MAX_BOTS_PER_APP = 24;

/** "research-desk" -> "Research desk". */
export const nameFromId = (id) => { const words = String(id).replace(/[_-]+/g, " ").trim(); return words ? words[0].toUpperCase() + words.slice(1) : String(id); };

const tilde = (path) => { const h = home().replace(/\\/g, "/"); return path === h ? "~" : path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path; };
const isDir = async (path) => (await exec("test", ["-d", path])).code === 0;
const isFile = async (path) => (await exec("test", ["-f", path])).code === 0;
/** The names of a folder's sub-folders, hidden ones left out, sorted. */
async function childFolders(path) {
  const r = await exec("sh", ["-c", 'for d in "$1"/*/; do [ -d "$d" ] && basename "$d"; done; true', "sh", path]);
  return r.stdout.split("\n").map((s) => s.trim()).filter(Boolean).sort();
}
/** The name OpenClaw's IDENTITY.md gives the agent ("- **Name:** Molty"), if it has one. */
async function identityName(workspace) {
  const text = await readTextFile(`${workspace}/IDENTITY.md`).catch(() => null);
  const name = /^[\s*-]*\**name\**\s*:\s*\**\s*(.+?)\s*$/im.exec(text ?? "")?.[1]?.replace(/\*+$/, "").trim();
  return name && name.length <= 120 && !name.startsWith("(") ? name : null;
}

async function openClaw(env) {
  const h = home().replace(/\\/g, "/");
  // Earlier names of the same app; the first that exists is the one in use.
  let root = null;
  for (const c of [env.OPENCLAW_STATE_DIR, ...[".openclaw", ".clawdbot", ".moltbot"].map((n) => `${h}/${n}`)].filter(Boolean)) if (await isDir(c)) { root = c; break; }
  if (!root) return null;
  const ids = await childFolders(`${root}/agents`);
  const agents = ids.length ? ids : (await isDir(`${root}/workspace`)) ? ["main"] : [];
  const bots = [];
  for (const agent of agents.slice(0, MAX_BOTS_PER_APP)) {
    let workspace = null;
    for (const place of [...(agent === "main" ? [`${root}/workspace`] : []), `${root}/workspace-${agent}`, `${root}/workspace/${agent}`]) if (await isDir(place)) { workspace = place; break; }
    // An agent without a workspace Herdr can see is still listed; its bot finds the folder.
    const folder = workspace ?? `${root}/agents/${agent}`;
    bots.push({ agent, name: (workspace && (await identityName(workspace))) ?? nameFromId(agent), path: tilde(folder), absolutePath: folder });
  }
  return { app: "openclaw", home: tilde(root), bots };
}

const isHermesProfile = async (folder) => (await isFile(`${folder}/SOUL.md`)) || (await isFile(`${folder}/config.yaml`));
async function hermes(env) {
  const set = env.HERMES_HOME?.replace(/[\\/]profiles[\\/][^\\/]+[\\/]?$/, "");
  const root = set || `${home().replace(/\\/g, "/")}/.hermes`;
  if (!(await isDir(root))) return null;
  const bots = [];
  if (await isHermesProfile(root)) bots.push({ agent: "default", name: "Hermes", path: tilde(root), absolutePath: root });
  for (const profile of await childFolders(`${root}/profiles`)) {
    const folder = `${root}/profiles/${profile}`;
    if (bots.length < MAX_BOTS_PER_APP && (await isHermesProfile(folder))) bots.push({ agent: profile, name: nameFromId(profile), path: tilde(folder), absolutePath: folder });
  }
  return { app: "hermes", home: tilde(root), bots };
}

async function openBot(env) {
  const h = home().replace(/\\/g, "/");
  const mac = !IS_WINDOWS && (await isDir(`${h}/Library`));
  const data = mac ? `${h}/Library/Application Support/OpenBot` : IS_WINDOWS ? `${(env.APPDATA ?? `${h}/AppData/Roaming`).replace(/\\/g, "/")}/OpenBot` : `${env.XDG_CONFIG_HOME ?? `${h}/.config`}/OpenBot`;
  const agentsRoot = `${h}/OpenBot/Agents`;
  if (!(await isDir(data)) && !(await isDir(agentsRoot))) return null;
  const bots = (await childFolders(agentsRoot)).slice(0, MAX_BOTS_PER_APP).map((agent) => {
    const id = agent.replace(/^(agent|bot)-/, "");
    // Older agents are named by a random id; their bot reads the real name from OpenBot.
    const named = !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id), folder = `${agentsRoot}/${agent}`;
    return { agent, name: named ? nameFromId(id) : "OpenBot agent", path: tilde(folder), absolutePath: folder };
  });
  return { app: "openbot", home: tilde(data), bots };
}

/**
 * The apps found, each `{ app, home, bots: [{ agent, name, path, absolutePath, importedAs? }] }`, and the bot
 * an earlier import made from each (`importedAs: { slug, name }`, from a bot's `importedFrom`).
 */
export async function findImportSources(bots = []) {
  const e = await exec("sh", ["-c", 'printf "%s\\n%s\\n%s\\n%s" "$OPENCLAW_STATE_DIR" "$HERMES_HOME" "$APPDATA" "$XDG_CONFIG_HOME"']).catch(() => ({ stdout: "" }));
  const [OPENCLAW_STATE_DIR, HERMES_HOME, APPDATA, XDG_CONFIG_HOME] = e.stdout.split("\n").map((s) => s.trim() || undefined);
  const env = { OPENCLAW_STATE_DIR, HERMES_HOME, APPDATA, XDG_CONFIG_HOME };
  const found = await Promise.all([openClaw(env), hermes(env), openBot(env)].map((p) => p.catch(() => null)));
  return found.filter(Boolean).map((source) => ({
    ...source,
    bots: source.bots.map((c) => {
      const earlier = bots.find((b) => b.importedFrom?.app === source.app && b.importedFrom.path === c.absolutePath);
      return earlier ? { ...c, importedAs: { slug: earlier.slug, name: earlier.name } } : c;
    }),
  }));
}

/** The first-bot nudge's line: OpenClaw's bots, else Hermes'. */
export function importNudge(sources) {
  for (const app of ["openclaw", "hermes"]) {
    const count = sources.find((s) => s.app === app)?.bots.length ?? 0;
    if (count > 0) return { app, label: IMPORT_APPS[app], count };
  }
  return null;
}

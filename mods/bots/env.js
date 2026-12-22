// What this machine has of what bots need, and how to get the rest.
//
// hc and, on Windows, Git for Windows' sh are required; Claude Code is required unless another
// agent is installed; git, opencode and gh only switch features on. Nothing here calls sh on Windows.

import { home, terminals } from "herdr";
import { exec, find, forget, platform, shimOf, IS_WINDOWS } from "./win.js";

/** Thrown before anything is started, when a program it needs is missing. `tool`: its key. */
export class NotReady extends Error {
  constructor(tool, message) { super(message); this.name = "NotReady"; this.tool = tool; }
}

const KEYS = ["hc", "sh", "claude", "git", "opencode", "gh"];
// The PortableGit install.ps1 pins (a test holds them equal): downloaded, checked, then run.
const GIT_TAG = "v2.56.1.windows.2";
const GIT_BUILDS = {
  x64: ["PortableGit-2.56.1.2-64-bit.7z.exe", "61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391"],
  arm64: ["PortableGit-2.56.1.2-arm64.7z.exe", "6f417e0941afd7fb2db81ffea2984bb77b8df23e595cb183bc38fb3b6d43e30e"],
};
const PORTABLE_GIT = `if (Get-Command winget -ErrorAction SilentlyContinue) { winget install --id Git.Git -e --source winget }
else { $ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
  $b = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { '${GIT_BUILDS.arm64.join("', '")}' } else { '${GIT_BUILDS.x64.join("', '")}' }
  $f = Join-Path $env:TEMP $b[0]
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing -Uri ('https://github.com/git-for-windows/git/releases/download/${GIT_TAG}/' + $b[0]) -OutFile $f
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash.ToLowerInvariant() -ne $b[1]) { Remove-Item -LiteralPath $f; throw 'The download does not match the pinned SHA-256, so it was not run.' }
  $to = Join-Path $env:LOCALAPPDATA 'herdr-bots\\git'
  $p = Start-Process -FilePath $f -ArgumentList ('-o"' + $to + '"'), '-y' -Wait -PassThru
  Remove-Item -LiteralPath $f
  if ($p.ExitCode -ne 0) { throw 'Unpacking Git failed.' } }`;
const LINUX_GIT = "if command -v apt-get >/dev/null; then sudo apt-get install -y git; elif command -v dnf >/dev/null; then sudo dnf install -y git; elif command -v pacman >/dev/null; then sudo pacman -S --noconfirm git; elif command -v zypper >/dev/null; then sudo zypper install -y git; else echo 'Install git with your package manager.'; fi";

// The official way to get each tool here: { name, why, fix: { label, url, command } }.
function about(key, os) {
  const win = os === "windows", mac = os === "macos";
  const fix = (label, url, command = "") => ({ label, url, command });
  const git = fix("Install Git", "https://git-scm.com/downloads", win ? "winget install --id Git.Git -e --source winget" : mac ? "xcode-select --install" : "sudo apt-get install -y git");
  return {
    hc: { name: "hc (Herdr core)", why: "Runs every bot's terminal.", fix: fix("Get Herdr", "https://herdr.dev") },
    sh: { name: win ? "Git for Windows" : "sh", why: "Runs the file tools the mod uses.", fix: win ? { ...git, label: "Install Git for Windows", url: "https://git-scm.com/download/win" } : fix("Install sh", "") },
    claude: { name: "Claude Code", why: "The agent bots run on by default.", fix: fix("Install Claude Code", "https://code.claude.com/docs/en/setup", win ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash") },
    git: { name: "git", why: "Gives workers their own worktree.", fix: git },
    opencode: { name: "OpenCode", why: "Another agent bots can run on.", fix: fix("Install OpenCode", "https://opencode.ai", win ? "" : "curl -fsSL https://opencode.ai/install | bash") },
    gh: { name: "GitHub CLI", why: "Lets bots read pull requests and issues.", fix: fix("Install GitHub CLI", "https://cli.github.com", win ? "winget install --id GitHub.cli -e --source winget" : mac ? "brew install gh" : "") },
  }[key];
}

let last = null, running = null, otherAgents = 0;

/** The last state detect() found, or null. Cheap: safe while drawing. */
export const envNow = () => last;

// Which tools are required depends on which agents are there.
function judge(state) {
  const t = state.tools;
  t.claude.required = !(t.opencode.ok || otherAgents > 0);
  state.missing = KEYS.filter((k) => t[k].required && !t[k].ok);
  state.ready = state.missing.length === 0;
  return state;
}
/** The agents knownAgents() found, from store.js registerAgents. */
export function noteAgents(list) {
  otherAgents = (list ?? []).filter((a) => a.installed && a.key !== "claude" && a.key !== "opencode" && Array.isArray(a.run)).length;
  if (last) judge(last);
}

async function look(key, os) {
  const path = await find(key);
  let version = null;
  if (path) version = /\d+\.\d+(\.\d+)?/.exec((await exec(path, ["--version"], { timeout: 10000 })).stdout)?.[0] ?? null;
  const { name, why, fix } = about(key, os);
  return { key, name, ok: Boolean(path), path, version, required: key === "hc" || key === "sh", why, fix };
}

// true | false | null (can't tell). `claude auth status` exits 1 when signed out, and still prints JSON.
async function signedInAs(claude) {
  if (!claude) return null;
  const r = await exec(claude, ["auth", "status", "--json"], { timeout: 15000 });
  try { const v = JSON.parse(r.stdout).loggedIn; return typeof v === "boolean" ? v : null; } catch { return null; }
}

async function scan() {
  try {
    const os = await platform();
    const tools = Object.fromEntries(await Promise.all(KEYS.map(async (k) => [k, await look(k, os)])));
    last = judge({ at: Date.now(), platform: os, ready: false, missing: [], signedIn: await signedInAs(tools.claude.path), tools });
  } catch {
    last ??= judge({ at: Date.now(), platform: IS_WINDOWS ? "windows" : "linux", ready: false, missing: [], signedIn: null,
      tools: Object.fromEntries(KEYS.map((k) => [k, { key: k, ...about(k, IS_WINDOWS ? "windows" : "linux"), ok: false, path: null, version: null, required: k === "hc" || k === "sh" }])) });
  }
  return last;
}

/** Looks at the machine. One look at a time; `force` looks again for what was found before. */
export function detect({ force = false } = {}) {
  if (running && !(force && !running.force)) return running.p;
  const before = running?.p;
  const mine = { force };
  mine.p = (async () => {
    if (before) await before;
    if (force) forget();
    const state = await scan();
    if (running === mine) running = null;
    return state;
  })();
  running = mine;
  return mine.p;
}

const SAY = {
  hc: "hc (Herdr core) isn't installed or can't be found. Update Herdr, then send again.",
  sh: "Git for Windows is missing. Install it from Setup, then try again.",
  claude: "Claude Code isn't installed. Install it from Setup, then send again.",
  opencode: "OpenCode isn't installed. Install it from Setup, or give this bot another agent.",
};
// An npm shim with nothing behind it that can be started safely is not "not installed".
const missing = (agent, program) => (shimOf(program)
  ? `${SAY[agent]?.split(" isn't")[0] ?? program} here is only an npm .cmd file (${shimOf(program)}), which Herdr can't safely send a message through. Install the native ${SAY[agent]?.split(" isn't")[0] ?? program} from Setup.`
  : SAY[agent] ?? `${program} isn't installed. Install it, or give this bot another agent.`);
/**
 * Throws NotReady unless hc (and, on Windows, sh) and `agent`'s program are there.
 * `agent`: null when nothing new starts. `program`: what that agent runs, when not its key.
 */
export async function need(agent, program = agent) {
  for (const key of ["hc", ...(IS_WINDOWS ? ["sh"] : [])]) if (!(await find(key))) throw new NotReady(key, SAY[key]);
  if (agent && !(await find(program))) throw new NotReady(agent, missing(agent, program));
}

// What the terminal runs for a tool, or an error saying what to do by hand.
async function installer(key, os) {
  const { name, fix } = about(key, os);
  const byHand = () => new Error(`Herdr can't install ${name} for you here. ${key === "hc" ? "It comes with Herdr: update or reinstall Herdr." : fix.url ? `See ${fix.url}` : "Install it with your package manager."}`);
  if (os === "windows") {
    const script = key === "claude" ? "irm https://claude.ai/install.ps1 | iex" : key === "sh" || key === "git" ? PORTABLE_GIT : key === "gh" ? fix.command : null;
    if (!script) throw byHand();
    return ["powershell.exe", "-NoExit", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script];
  }
  const script = key === "claude" || key === "opencode" ? fix.command : key === "git" ? (os === "macos" ? "xcode-select --install" : LINUX_GIT)
    : key === "gh" && os === "macos" && (await find("brew")) ? "brew install gh" : null;
  if (!script) throw byHand();
  return ["sh", "-c", `${script}\nprintf '\\nDone. Press Enter to close. '; read _`];
}

/** Runs a tool's official installer in a terminal the owner can watch: { terminal }. Only from a button. */
export async function installTool(key) {
  if (!KEYS.includes(key)) throw new Error(`There is no tool "${key}".`);
  const os = await platform(), argv = await installer(key, os);
  if (!(await find("hc"))) throw new Error(`hc isn't installed, so Herdr can't open a terminal. Run this yourself: ${about(key, os).fix.command}`);
  const r = await exec("hc", ["run", "--bg", "--json", "--no-parent", "--label", `install=${key}`, "--cwd", home(), "--", ...argv], { timeout: 60000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "Couldn't open a terminal for the installer.");
  let terminal = null;
  try { const j = JSON.parse(r.stdout); terminal = j.address ?? j.terminal?.address ?? j.terminal ?? j.id ?? null; } catch {}
  terminal ??= terminals().find((t) => t.labels?.install === key && t.state === "live")?.address ?? (r.stdout.trim() || null);
  if (!terminal) throw new Error("The installer started, but its terminal can't be found. Look for it in Herdr's terminals.");
  return { terminal };
}

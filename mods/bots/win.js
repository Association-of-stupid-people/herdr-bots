// How the mod runs programs, on every system.
//
// `exec` is Herdr's own, but it always settles to { code, stdout, stderr } (a missing program,
// a rejection and a timeout are codes, not exceptions) and it always has a time limit, so one
// hung child can't freeze a loop for good. `find` says where a program is installed.
//
// Windows: the rest of the mod calls Unix tools (sh, mkdir, cp, stat, tail, ...) and a few macOS
// ones (open, pbcopy, osascript, sips). On Windows `exec` runs the Unix tools from Git for
// Windows (usr/bin), maps `open` and `pbcopy` to their Windows counterparts, and turns the Git
// Bash paths a shell prints (/c/Users/...) into paths Windows reads (C:/Users/...). Linux gets
// xdg-open and wl-copy/xclip/xsel in place of `open` and `pbcopy`.

import { exec as herdrExec, home, readTextFile, writeTextFile } from "herdr";

export const IS_WINDOWS = /^[A-Za-z]:[\\/]/.test(home() ?? "");
/** A full path, on either system (C:/x, C:\x, \\server\x, /x). */
export const isAbsolute = (p) => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(String(p ?? ""));

const UNIX = new Set(["sh", "mkdir", "cp", "mv", "rm", "rmdir", "test", "sleep", "unzip", "stat", "tail", "cat", "ls", "find", "uname", "touch"]);
const MAC_ONLY = new Set(["osascript", "sips", "pbcopy", "caffeinate"]);
/** How long a program may take when its caller doesn't say. */
const TIMEOUT = 30000, GRACE = 5000;

// ---- running ----

const waiting = new Set(); // { due, end } of every program still running
// The runtime has no timer to count on, so beside options.timeout every call also ends the ones
// that are long overdue. The mod runs something several times a second or minute, so a child the
// runtime failed to stop is given up on at the next call.
export function sweep(now = Date.now()) {
  for (const w of waiting) {
    if (now <= w.due) continue;
    // Overdue once may be the computer waking from sleep: a live program gets a moment to finish. A long
    // silence since that first look is another sleep.
    if (w.late == null || now - w.late > 60000) w.late = now;
    else if (now - w.late >= GRACE) { waiting.delete(w); w.end({ code: 124, stdout: "", stderr: "It took too long." }); }
  }
}

/** Resolves when `promise` settles, or once `ms` are long over: something waits on it that must not for ever. */
export function within(promise, ms) {
  return new Promise((done) => {
    const w = { due: Date.now() + ms, end: done };
    waiting.add(w);
    const end = () => { waiting.delete(w); done(); };
    promise.then(end, end);
  });
}

const failure = (command, e) => {
  const message = String(e?.message ?? e);
  return { code: /timed? ?out/i.test(message) ? 124 : 127, stdout: "", stderr: message.includes(command) ? message : `${command}: ${message}` };
};

function settle(command, args, options) {
  sweep();
  // A script an npm shim runs (claude's cli.js) is started by node, never through cmd.exe.
  if (runAs.has(command)) { args = [...runAs.get(command).slice(1), ...args]; command = runAs.get(command)[0]; }
  if (IS_WINDOWS && throughCmd(command, args)) return Promise.resolve({ code: 126, stdout: "", stderr: CMD_REFUSED });
  const timeout = options?.timeout ?? TIMEOUT;
  return new Promise((done) => {
    const w = { due: Date.now() + timeout + 5000, end: done };
    waiting.add(w);
    const end = (r) => { waiting.delete(w); done(r); };
    try {
      Promise.resolve(herdrExec(command, args, { ...options, timeout })).then(
        (r) => end({ code: r?.code ?? 124, stdout: r?.stdout ?? "", stderr: r?.stderr ?? "" }),
        (e) => end(failure(command, e)));
    } catch (e) { end(failure(command, e)); }
  });
}

// ---- where programs are ----

// cmd.exe reads a new line as a new command, and a message holds text others wrote.
const throughCmd = (command, args) => /\.(cmd|bat)$/i.test(command) && args.some((a) => /[\r\n]/.test(String(a)));
export const CMD_REFUSED = "Herdr won't send a message through a .cmd file. Install the native program from Setup.";
const runAs = new Map(); // a script's path -> [what runs it, the script]
/** What to start for a path `find` gave: [path], or [node, script] for one that is a Node script. */
export const argvOf = (path) => runAs.get(path) ?? [path];
const shimmed = new Map(); // name -> the .cmd found for it that leads to nothing Herdr can start
/** The .cmd shim that is all there is of an agent on Windows, or null. */
export const shimOf = (name) => shimmed.get(keyFor(name)) ?? null;

const found = new Map(), looking = new Map(); // only what was found is kept: a tool installed later is noticed
const keyFor = (name) => `${home()}\n${name}`;
/** Forgets where programs were, so they are looked for again. */
// What runs a script (runAs) stays: a path found just before may be about to be started.
export const forget = () => { found.clear(); looking.clear(); full.clear(); shimmed.clear(); };

/** The full path of an installed program, or null. */
export async function find(name) {
  if (isAbsolute(name)) return name;
  const key = keyFor(name);
  if (found.has(key)) return found.get(key);
  if (!looking.has(key)) {
    looking.set(key, (IS_WINDOWS ? findWindows(name) : findUnix(name)).catch(() => null).then((path) => {
      looking.delete(key);
      if (path) found.set(key, path);
      return path;
    }));
  }
  return looking.get(key);
}

const lastLine = (text) => String(text ?? "").trim().split("\n").pop().trim();

// As the app finds it, else in the places installers use, else as the login shell does
// (tools a profile adds to PATH, like ~/.opencode/bin). A profile may block, so it has a limit.
async function findUnix(name) {
  const h = home();
  const places = [`${h}/.local/bin`, `${h}/.claude/local`, `${h}/.opencode/bin`, `${h}/.npm-global/bin`, "/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin"];
  const here = await settle("sh", ["-c", 'p=$(command -v "$1") && { printf "%s\\n" "$p"; exit 0; }; shift; for f in "$@"; do [ -f "$f" ] && [ -x "$f" ] && { printf "%s\\n" "$f"; exit 0; }; done; exit 1', "sh", name, ...places.map((d) => `${d}/${name}`)]);
  if (here.code === 0 && isAbsolute(lastLine(here.stdout))) return lastLine(here.stdout);
  if (!/^[\w.+-]+$/.test(name)) return null;
  const login = await settle("sh", ["-c", 's=${SHELL:-sh}; command -v "$s" >/dev/null 2>&1 || s=sh; "$s" -lic "command -v $1" 2>/dev/null </dev/null | tail -n 1', "sh", name], { timeout: 10000 });
  return isAbsolute(lastLine(login.stdout)) ? lastLine(login.stdout) : null;
}

/** Where Git for Windows may be, the app's own portable copy included. */
function gitRoots() {
  const h = home().replace(/\\/g, "/");
  return ["C:/Program Files/Git", `${h}/AppData/Local/Programs/Git`, `${h}/AppData/Local/herdr-bots/git`, "C:/Program Files (x86)/Git", `${h}/scoop/apps/git/current`];
}
function windowsPlaces(name) {
  const h = home().replace(/\\/g, "/"), local = `${h}/AppData/Local`, npm = `${h}/AppData/Roaming/npm/${name}.cmd`;
  if (name === "sh") return gitRoots().map((r) => `${r}/usr/bin/sh.exe`);
  if (name === "git") return gitRoots().map((r) => `${r}/cmd/git.exe`);
  if (name === "hc") return [`${local}/Programs/herdr-core/hc.exe`, `${h}/.local/bin/hc.exe`];
  if (name === "gh") return ["C:/Program Files/GitHub CLI/gh.exe", `${local}/Programs/GitHub CLI/gh.exe`];
  if (name === "node") return ["C:/Program Files/nodejs/node.exe", `${local}/Programs/nodejs/node.exe`];
  // the native installers' places first, npm's shim last
  return [`${h}/.local/bin/${name}.exe`, `${h}/.claude/local/${name}.exe`, `${h}/.opencode/bin/${name}.exe`,
    `${local}/Microsoft/WinGet/Links/${name}.exe`, `${h}/scoop/shims/${name}.exe`, npm];
}

// Where npm's packages keep the program their `.cmd` runs, under the shim's folder. The platform
// package comes first: the wrapper's own bin is a text stub when npm skipped its install script.
const CLAUDE_PKG = "@anthropic-ai/claude-code";
const PACKAGES = {
  claude: [...["x64", "arm64"].flatMap((a) => [`${CLAUDE_PKG}/node_modules/${CLAUDE_PKG}-win32-${a}/claude.exe`, `${CLAUDE_PKG}-win32-${a}/claude.exe`]),
    `${CLAUDE_PKG}/bin/claude.exe`, `${CLAUDE_PKG}/cli.js`],
  opencode: ["opencode-ai/bin/opencode.exe", ...["x64", "x64-baseline", "arm64"].flatMap((a) => [`opencode-ai/node_modules/opencode-windows-${a}/bin/opencode.exe`, `opencode-windows-${a}/bin/opencode.exe`]),
    "opencode-ai/bin/opencode"],
};
const works = async (path) => (await settle(path, ["--version"], { timeout: 10000 })).code === 0;

// The real program behind a shim, or null. Also reads the shim, for layouts other than npm's (pnpm).
async function unshim(name, shim) {
  const dir = shim.replace(/\/[^/]*$/, "");
  let text = "";
  try { text = (await readTextFile(shim)) ?? ""; } catch {}
  const named = [...text.matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+)"/gi)].map((m) => `${dir}/${m[1].replace(/\\/g, "/")}`).filter((p) => !/\/node\.exe$/i.test(p));
  for (const path of [...PACKAGES[name].map((p) => `${dir}/node_modules/${p}`), ...named]) {
    if (/\.(cmd|bat)$/i.test(path)) continue;
    if (/\.exe$/i.test(path)) { if (await works(path)) return path; continue; }
    const node = await find("node");
    if (!node) continue;
    runAs.set(path, [node, path]);
    if (await works(path)) return path;
    runAs.delete(path);
  }
  return null;
}

const where = async (name) => {
  const r = await settle("where.exe", [name]);
  return r.code === 0 ? r.stdout.split("\n").map((l) => l.trim().replace(/\\/g, "/")).filter(isAbsolute) : [];
};
// No sh here: this is also how sh itself is looked for.
async function findWindows(name) {
  if (name === "sh") {
    // Next to the git on PATH, e.g. C:/Program Files/Git/mingw64/libexec/git-core
    const r = await settle("git", ["--exec-path"]);
    const m = /^(.*?)\/(mingw64|mingw32|clangarm64)\/libexec\/git-core$/i.exec(r.stdout.trim().replace(/\\/g, "/"));
    if (r.code === 0 && m && (await works(`${m[1]}/usr/bin/sh.exe`))) return `${m[1]}/usr/bin/sh.exe`;
    for (const path of windowsPlaces(name)) if (await works(path)) return path;
    return (await where("sh")).find((l) => /\/sh\.exe$/i.test(l)) ?? null;
  }
  const hits = await where(name), places = windowsPlaces(name);
  // Any .exe, wherever it is, before a .cmd. A where.exe hit is only taken once it runs.
  for (const path of [...hits, ...places]) if (/\.exe$/i.test(path) && (await works(path))) return path;
  const shims = [...new Set([...hits, ...places])].filter((l) => /\.(cmd|bat)$/i.test(l));
  for (const shim of shims) {
    if (!PACKAGES[name]) { if (hits.includes(shim) || (await works(shim))) return shim; continue; }
    // An agent gets its message as an argument: only the real program behind the shim will do.
    const real = await unshim(name, shim);
    if (real) return real;
    let there = hits.includes(shim);
    try { there ||= (await readTextFile(shim)) != null; } catch {}
    if (there) shimmed.set(keyFor(name), shim);
  }
  return null;
}

async function unixBin() {
  const sh = await find("sh");
  return sh ? sh.replace(/\/sh\.exe$/i, "").replace(/(?<!\/usr)\/bin$/i, "/usr/bin") : "C:/Program Files/Git/usr/bin";
}

// Programs that may be installed where the app's PATH doesn't look: tried by name, and by full path once the name fails.
const BY_NAME = new Set(["hc", "git"]);
const full = new Map();
const notThere = (r) => r.code === 127 && (!r.stderr || /ENOENT|not found|no such file|cannot find|os error 2/i.test(r.stderr));
async function named(command, args, options) {
  const known = full.get(keyFor(command));
  if (known) return settle(known, args, options);
  const r = await settle(command, args, options);
  if (!notThere(r)) return r;
  const path = await find(command);
  if (!path || path === command) return r;
  full.set(keyFor(command), path);
  return settle(path, args, options);
}

// ---- the system ----

let system = null;
/** "macos" | "windows" | "linux". */
export async function platform() {
  if (IS_WINDOWS) return "windows";
  if (system) return system;
  const r = await settle("uname", ["-s"]);
  if (r.code !== 0 || !r.stdout.trim()) return home().startsWith("/Users/") ? "macos" : "linux";
  system = r.stdout.trim() === "Darwin" ? "macos" : "linux";
  return system;
}

// /c/Users/x -> C:/Users/x, at the start of each line
const winPaths = (s) => String(s ?? "").replace(/^\/([a-zA-Z])\//gm, (_, d) => `${d.toUpperCase()}:/`);

// `pbcopy` where there is none (Linux). Its output is dropped: these keep running to serve the clipboard.
// macOS's own reads bytes as Mac Roman without a locale, which an app started from the Dock lacks.
const PBCOPY = 'if command -v pbcopy >/dev/null 2>&1; then export LC_CTYPE=UTF-8; else pbcopy() { if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null 2>&1; then wl-copy >/dev/null 2>&1; elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard >/dev/null 2>&1; elif command -v xsel >/dev/null 2>&1; then xsel -ib >/dev/null 2>&1; else echo "Install wl-clipboard or xclip to copy." >&2; return 127; fi; }; fi\n';

export async function exec(command, args = [], options) {
  // on another machine (options.on) the tools are that machine's own
  if (options?.on) return settle(command, args, options);
  const script = command === "sh" && args[0] === "-c" && typeof args[1] === "string" ? args[1] : null;
  const rewritten = (next) => [args[0], next, ...args.slice(2)];
  if (!IS_WINDOWS) {
    if (command === "open" && (await platform()) === "linux") {
      return settle("sh", ["-c", 'command -v xdg-open >/dev/null 2>&1 || { echo "Install xdg-utils to open files and links." >&2; exit 127; }; xdg-open "$1" >/dev/null 2>&1 &', "sh", String(args[0] ?? "")], options);
    }
    if (script && /\bpbcopy\b/.test(script)) return settle(command, rewritten(PBCOPY + script), options);
    return BY_NAME.has(command) ? named(command, args, options) : settle(command, args, options);
  }
  if (command === "open") {
    const target = String(args[0] ?? "");
    if (!target) return { code: 127, stdout: "", stderr: "open: nothing to open" };
    const where = /^[a-z]+:\/\//i.test(target) ? target : target.replace(/\//g, "\\");
    const r = await settle("explorer", [where], options);
    return r.code === 127 ? r : { ...r, code: 0 }; // explorer exits 1 even when it opened the target
  }
  if (MAC_ONLY.has(command)) return { code: 127, stdout: "", stderr: `${command}: not available on Windows` };
  if (UNIX.has(command)) {
    const bin = await unixBin();
    // the script's own tools (cat, tail, stat, ...) come from Git's usr/bin too; `| pbcopy` becomes Windows' clip.exe
    const a = script ? rewritten(`PATH="/usr/bin:$PATH"; ${script.replace(/\bpbcopy\b/g, "clip.exe")}`) : args;
    const r = await settle(`${bin}/${command}.exe`, a, options);
    if (r.code === 127 && !(await find("sh"))) return { ...r, stderr: "Git for Windows is missing. Install it from Setup." };
    return command === "sh" ? { ...r, stdout: winPaths(r.stdout) } : r;
  }
  return BY_NAME.has(command) ? named(command, args, options) : settle(command, args, options);
}

/**
 * Runs a PowerShell script (Windows). The script is written to a file and `args` go to it as
 * arguments, so no path or text is ever part of the code.
 */
export async function powershell(name, script, args = [], options) {
  const dir = `${home()}/.herdr/bots-state`, path = `${dir}/ps-${name}.ps1`;
  await exec("mkdir", ["-p", dir]);
  const code = `$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n${script}\n`;
  const had = await readTextFile(path);
  if (had !== code) await writeTextFile(path, code, had);
  return settle("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", path, ...args], options);
}

/** Puts text on the clipboard. Throws, saying what to install, when it can't. */
export async function copyText(text) {
  const r = IS_WINDOWS
    ? await powershell("copy", "Set-Clipboard -Value $args[0]", [String(text)])
    : await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", String(text)]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't copy to the clipboard.");
}

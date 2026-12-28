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
  // (The app words it "took longer than 30 s and was stopped".)
  return { code: /timed? ?out|took longer than .* was stopped/i.test(message) ? 124 : 127, stdout: "", stderr: message.includes(command) ? message : `${command}: ${message}` };
};

function settle(command, args, options) {
  sweep();
  // A script an npm shim runs (claude's cli.js) is started by node, never through cmd.exe.
  if (runAs.has(command)) { args = [...runAs.get(command).slice(1), ...args]; command = runAs.get(command)[0]; }
  if (IS_WINDOWS && throughCmd(command, args)) return Promise.resolve({ code: 126, stdout: "", stderr: CMD_REFUSED });
  if (IS_WINDOWS && !options?.on && onLine(command) + lineLength(args) > 32700) {
    const name = command.split(/[\\/]/).pop();
    return Promise.resolve({ code: 126, stdout: "", stderr: `${name}: this text is too long to send (Windows takes about 32,000 characters). Nothing was sent.` });
  }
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
  const places = [`${h}/.local/bin`, `${h}/.claude/local`, `${h}/.opencode/bin`, `${h}/.npm-global/bin`, `${h}/.bun/bin`, `${h}/.local/share/pnpm`, `${h}/Library/pnpm`, "/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin"];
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
    `${local}/Microsoft/WinGet/Links/${name}.exe`, `${h}/scoop/shims/${name}.exe`, `${h}/.bun/bin/${name}.exe`, `${local}/pnpm/${name}.cmd`, npm];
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

// ---- arguments for Git's tools ----

// Git's tools read their command line over again. Herdr puts quotes around an argument only when it
// has a space or a tab (or is empty): without them, quotes, braces, stars, `~`, `@` and new lines
// change what arrives, so that a name like shot[1].png can name shot1.png. Within quotes, two
// backslashes become one. So a backslash is doubled where one would be lost, and when an argument
// would be read over, every one is given a space in front (which quotes it) that sh takes off again.
// They also cut a quoted argument at 8,186 characters and report success: long ones go by a file.
const SPACED = /[ \t]/;
// (Letters and digits of any script too: a folder named Nguyễn needs nothing.)
const PLAIN = /^[\p{L}\p{M}\p{N}_\\\/.:=,+%-]*$/u; // arrives as it is without quotes (backslashes too: a Windows path)
// Tools that do not wait for anything: not worth a program that watches the time.
const QUICK = new Set(["basename", "chmod", "date", "dirname", "ln", "mkdir", "mv", "rm", "rmdir", "stat", "test", "touch", "uname"]);
const asIs = (a) => SPACED.test(a) || PLAIN.test(a); // needs nothing done to it
const kept = (a) => (SPACED.test(a) ? a.replace(/\\{2,}(?!["\\]|$)/g, (run) => run + run) : a); // (one alone arrives as it is)
// The longest quoted argument handed over, and the longest command line: Windows takes 32,767.
const LONG = 8000, LINE = 32000, LONG_LINE = 30000; // (the last: room for the program and its options)
// How long `a` is on the command line Herdr makes: it escapes quotes and the backslashes before them.
const onLine = (a) => {
  const quoted = a === "" || SPACED.test(a);
  let n = a.length + (quoted ? 3 : 1);
  for (const [run, quote] of a.matchAll(/\\*("|$)/g)) n += quote ? run.length : quoted ? run.length : 0;
  return n;
};
const lineLength = (list) => list.reduce((n, a) => n + onLine(String(a)), 0);
// (No backslash in these, and only what sh itself does: no program is started to take the spaces off.)
const UNSPACE = '_n=$#; while [ "$_n" -gt 0 ]; do _a=$1; shift; set -- "$@" "${_a# }"; _n=$((_n-1)); done; unset _n _a; ';
// $0 can only be put right by bash 5. An older one says so instead of running with a space in it.
const OLD_BASH = '{ echo "Git for Windows is too old for this name. Update it, then try again." >&2; exit 126; }';
const UNSPACE_0 = `[ "\${BASH_VERSINFO:-0}" -ge 5 ] || ${OLD_BASH}; BASH_ARGV0=\${0# }; `;
// Reads the script, $0 and the arguments from the file named by $1, each ended by a NUL; $2 is how many.
const READ = '_f=${1# }; _c=$2; set --; while IFS= read -r -d "" _a; do set -- "$@" "$_a"; done < "$_f"; ' +
  '/usr/bin/rm -f -- "$_f"; /usr/bin/find "${_f%/*}" -name "*.args" -mmin +60 -delete 2>/dev/null; ' +
  '[ $# = "$_c" ] || { echo "The text to send could not be read. Nothing was done." >&2; exit 126; }; ' +
  '_s=$1; _z=$2; shift 2; if [ "$_z" != sh ]; then [ "${BASH_VERSINFO:-0}" -ge 5 ] || ' + OLD_BASH + '; BASH_ARGV0=$_z; fi; eval "$_s"';
let sent = 0;
const longFile = (kind) => `${home()}/.herdr/bots-state/long-args/${Date.now()}-${++sent}-${Math.floor(Math.random() * 1e9)}.${kind}`;
// sh writes a long line in pieces, so two appended at once can end up in each other: they take turns.
// (Two windows of the app could still meet; that takes the same instant.)
let appending = Promise.resolve();

// What to start in Git's folder `bin` for a tool and its arguments: { path, args }, or, when that is too
// long to hand over, { path, long: what goes into the file }. `seconds`: the tool's time limit.
function gitTool(bin, command, args, seconds) {
  const all = args.map(String);
  // A script gets the PATH of Git's tools (cat, tail, stat, ...); `| pbcopy` becomes Windows' clip.exe.
  const script = command === "sh" && all[0] === "-c" && all.length > 1 ? `PATH="/usr/bin:$PATH"; ${all[1].replace(/\bpbcopy\b/g, "clip.exe")}` : null;
  const rest = script == null ? all : all.slice(2);
  // Another tool is started by sh when its arguments need it. Herdr's time limit then ends only sh,
  // so `timeout` ends the tool itself, a second later.
  const timed = QUICK.has(command) ? "" : `command -v timeout >/dev/null 2>&1 && exec timeout -k 5 ${seconds + 1} "$@"; `;
  const run = script ?? `PATH="/usr/bin:$PATH"; ${timed}exec "$@"`;
  const given = script == null ? ["sh", command, ...all] : rest.length ? rest : ["sh"];
  let path = `${bin}/sh.exe`, list;
  if (rest.every(asIs)) {
    path = `${bin}/${command}.exe`;
    list = script == null ? all.map(kept) : ["-c", kept(script), ...rest.map(kept)];
  } else {
    const [zero, ...others] = given, pad = !asIs(zero);
    list = ["-c", kept((pad ? UNSPACE_0 : "") + UNSPACE + run), pad ? kept(` ${zero}`) : kept(zero), ...others.map((a) => kept(` ${a}`))];
  }
  // A quoted argument past LONG would be cut; a longer line than LINE would not start.
  const cut = list.some((a) => a.length > LONG && (SPACED.test(a) || !PLAIN.test(a)));
  if (!cut && onLine(path) + lineLength(list) <= LINE) return { path, args: list };
  return { path: `${bin}/sh.exe`, long: [run, ...given] };
}

// Runs one of Git's tools. Long arguments go to it by a file, which sh reads and removes.
async function runGitTool(bin, command, args, options) {
  const made = gitTool(bin, command, args, Math.ceil((options?.timeout ?? TIMEOUT) / 1000));
  if (!made.long) return settle(made.path, made.args, options);
  const file = longFile("args");
  try {
    await exec("mkdir", ["-p", file.replace(/\/[^/]*$/, "")]);
    await writeTextFile(file, made.long.map((a) => `${a}\0`).join(""), null);
  } catch (e) {
    return { code: 126, stdout: "", stderr: `${command}: the text is too long to send and could not be put in a file (${e?.message ?? e}). Nothing was done.` };
  }
  const start = () => settle(made.path, ["-c", READ, "sh", ` ${file}`, String(made.long.length)], options);
  const appends = made.long[0].includes(">> \"$");
  const ran = appends ? appending.then(start) : start();
  if (appends) appending = ran;
  const r = await ran;
  if (r.code >= 124) await exec("rm", ["-f", "--", file]); // it may not have been read
  return r;
}

// /c/Users/x -> C:/Users/x, at the start of each line
const winPaths = (s) => String(s ?? "").replace(/^\/([a-zA-Z])\//gm, (_, d) => `${d.toUpperCase()}:/`);

// `pbcopy` where there is none (Linux). Its output is dropped: these keep running to serve the clipboard.
// macOS's own reads bytes as Mac Roman without a locale, which an app started from the Dock lacks.
const PBCOPY = 'if command -v pbcopy >/dev/null 2>&1; then export LC_CTYPE=UTF-8; else pbcopy() { if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null 2>&1; then wl-copy >/dev/null 2>&1; elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard >/dev/null 2>&1; elif command -v xsel >/dev/null 2>&1; then xsel -ib >/dev/null 2>&1; else echo "Install wl-clipboard or xclip to copy." >&2; return 127; fi; }; fi\n';

// sh writes a long line in pieces here too, and each window of the app appends by programs of its
// own. So an append first locks the folder it adds to (not the file: trimming replaces that), and the
// system lets go when the holder ends, however it ends. Linux has flock, macOS perl's. With neither,
// it is added without a turn rather than not at all.
const APPENDS = />> "\$(\d)"/;
const inTurn = (script, n) => `if [ -d "\${${n}%/*}" ]; then exec 9<"\${${n}%/*}"; { flock 9 || perl -e 'open(L, "<&=", 9) and flock(L, 2) or die'; } 2>/dev/null; fi\n${script}`;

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
    const added = script && APPENDS.exec(script);
    if (added) return settle(command, rewritten(inTurn(script, added[1])), options);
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
    const r = await runGitTool(await unixBin(), command, args, options);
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
  const s = String(text);
  let r;
  if (!IS_WINDOWS) r = await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", s]);
  else if (onLine(s) <= LONG_LINE) r = await powershell("copy", "Set-Clipboard -Value $args[0]", [s]);
  else {
    // Too long for a command line: PowerShell reads it from a file.
    const file = longFile("copy");
    await exec("mkdir", ["-p", file.replace(/\/[^/]*$/, "")]);
    await writeTextFile(file, s, null);
    r = await powershell("copy-long", "Set-Clipboard -Value ([IO.File]::ReadAllText($args[0]))", [file]);
    await exec("rm", ["-f", "--", file]);
  }
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't copy to the clipboard.");
}

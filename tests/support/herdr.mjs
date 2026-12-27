// A fake of the "herdr" runtime module: everything the mods import from it. State lives in `fake`,
// calls are counted in `fake.count`, and reset() starts over with a new temp home.
// Programs really run, but with HOME in the temp folder, so the machine's own hc and claude are never
// reached. They stand on Linux whatever this machine is: `uname` says so, and PATH is fake.bin plus a
// folder of the system's programs without those in BLOCKED. reset({ real: true }) sees the machine.
import { spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { own } from "./temps.mjs";

export const fake = {};

// What would open a window or a dialog (a test then waits for ever), touch the clipboard, or make a
// test depend on what the machine has installed. A test that needs one writes its own into fake.bin.
const BLOCKED = new Set(["osascript", "pbcopy", "pbpaste", "sips", "open", "xdg-open", "gio", "zenity", "kdialog", "xclip", "xsel", "wl-copy", "wl-paste",
  "gh", "magick", "convert", "identify", "screencapture", "security", "defaults", "xcode-select", "say", "caffeinate", "hc", "claude", "opencode"]);
let tools = null;
function standIn() {
  if (tools) return tools;
  tools = mkdtempSync(join(own(), "tools-"));
  for (const dir of ["/usr/bin", "/bin"]) {
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      if (BLOCKED.has(name)) continue;
      try { symlinkSync(join(dir, name), join(tools, name)); } catch (e) { if (e.code !== "EEXIST") throw e; }
    }
  }
  return tools;
}

const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
let busy = 0, steps = 0;
async function tracked(work) {
  // fake.gate(run): a test that orders what two copies do, step by step, or stops one for good.
  if (fake.gate) { const run = work; work = () => fake.gate(run); }
  busy++; steps++;
  try { return await work(); } finally { busy--; steps++; }
}

/** Waits until no program or file call of the mod is in flight (its endless waits don't count). */
// (Longer off Linux: Windows starts Git's tools 50-200 ms apart, and shared macOS runners are slow.)
export async function idle(timeout = process.platform === "linux" ? 10000 : 30000) {
  const end = Date.now() + timeout;
  for (let quiet = 0, last = -1; quiet < 5;) {
    await new Promise((r) => setTimeout(r, 2));
    quiet = !busy && steps === last ? quiet + 1 : 0;
    last = steps;
    if (Date.now() > end) throw new Error(`still busy after ${timeout} ms`);
  }
}

let mods = null;
function installed() {
  if (mods) return mods;
  mods = join(mkdtempSync(join(own(), "installed-")), "mods");
  cpSync(fileURLToPath(new URL("../../mods/", import.meta.url)), mods, { recursive: true });
  return mods;
}

export function reset(options = {}) {
  const temp = mkdtempSync(join(own(), "test-"));
  const home = join(temp, "home"), appHome = join(temp, "app"), bin = join(temp, "bin");
  for (const dir of [home, appHome, bin, join(temp, "tmp")]) mkdirSync(dir, { recursive: true });
  // The installed mods, as the app has them (templates.json, outfits.json, look-hook.sh): one copy a
  // process, linked into each home (copying them took 120 ms of every test). No test writes into it.
  symlinkSync(installed(), join(appHome, "mods"), "junction");
  for (const name of ["hc", "claude"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${join(temp, "programs.log")}"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  // The mod copies through Windows' own clip.exe: the test's stands in front of it.
  if (process.platform === "win32") writeFileSync(join(bin, "clip.exe"), '#!/bin/sh\ncat > "$HOME/clipboard"\n');
  if (!options.real) { writeFileSync(join(bin, "uname"), "#!/bin/sh\necho Linux\n"); chmodSync(join(bin, "uname"), 0o755); }
  for (const k of Object.keys(fake)) delete fake[k];
  Object.assign(fake, {
    temp, home, appHome, bin,
    missing: "reject",     // a program that is not there: "reject", or "127" to resolve with code 127
    timedOut: "reject",    // a program past its timeout: "reject", or "resolve" with code 124
    makeParents: true,     // whether writeTextFile creates missing folders (the real one is unknown)
    after: null,           // run after each program and each file read, before the caller goes on
    tools: null,           // programs answered here, by name (inprocess.mjs)
    env: {},               // extra environment for programs
    after: null,           // run after each program and each file read, before the caller goes on
    tools: null,           // programs answered here, by name (inprocess.mjs)
    stubs: true,           // on Windows, where.exe names the fake hc and claude
    absent: new Set(),     // programs this machine does not have, however they are looked for
    commands: {},          // name -> (args, options) => result, instead of spawning (also hc's)
    terminals: [], panes: [], spaces: [], agents: [], machines: [], knownAgents: [],
    focused: null, layout: null, props: {}, checking: false, pickFolder: null,
    window: { active: true, platform: "macos" },
    settings: { zoom: 1, font_family: "monospace" },
    shared: new Map(), storage: new Map(),
    count: {}, log: { exec: [], run: [], notify: [], openOverlay: [], closeOverlay: [], setAgentOrder: [] },
    queue: [], waiting: [], watchers: [],
    onRun: null,           // (name, args) => {}
    afterWrite: null,      // (path) => {}, after writeTextFile has written
    ...options,
  });
  fake.tools ??= makeTools?.(fake) ?? null;
  return fake;
}
let makeTools = null;
/** Every reset() from now on has these programs answered in this process, and so has the one going. */
export function answerHere(make) { makeTools = make; fake.tools = make(fake); }
/** What a program of `fake.tools` answers to have the real one run. */
export const PASS = Symbol("run it");
reset();

const count = (name) => { fake.count[name] = (fake.count[name] ?? 0) + 1; };

/** Sends the mod a command, as a menu or key would ("bots.open-x" arrives as "open-x"). */
export function command(c) {
  const next = fake.waiting.shift();
  if (next) next(c); else fake.queue.push(c);
}
/** Ends the waits of watchFolder(): all of them, or those on `path`. */
export function folderChanged(path) {
  const hit = fake.watchers.filter((w) => !path || w.path === path);
  fake.watchers = fake.watchers.filter((w) => !hit.includes(w));
  for (const w of hit) w.done();
}

export const home = () => { count("home"); return fake.home; };
export const appHome = () => { count("appHome"); return fake.appHome; };

function programEnv() {
  // Their temp files too: the real tools leave folders behind.
  const tmp = join(fake.temp, "tmp");
  const set = { HOME: fake.home, SHELL: "/bin/sh", LANG: "C.UTF-8", TMPDIR: tmp, TMP: tmp, TEMP: tmp, ...fake.env };
  if (process.platform !== "win32") return { PATH: [fake.bin, ...(fake.real ? ["/usr/bin", "/bin"] : [standIn()])].join(delimiter), ...set };
  // Windows needs its own variables to start anything; the Unix tools are Git's.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
  const git = join(env.ProgramFiles ?? "C:\\Program Files", "Git");
  const PATH = [fake.bin, join(git, "usr", "bin"), join(git, "cmd"), join(env.SystemRoot ?? "C:\\Windows", "System32")].join(delimiter);
  // Under the runner TEMP stays its folder for Git's /tmp (tests/index.js says why).
  const temp = process.env.HB_HOMES ? { TMP: process.env.TMP, TEMP: process.env.TEMP } : {};
  return { ...env, PATH, USERPROFILE: fake.home, ...set, ...temp };
}

// Windows finds programs by .exe, so the fake hc and claude (sh scripts) are answered here:
// where.exe names them, and running that path runs the test's handler or succeeds.
function windowsStub(command_) {
  const names = ["hc", "claude"].filter((n) => existsSync(join(fake.bin, n)));
  const exe = (n) => `${fake.bin.replaceAll("\\", "/")}/${n}.exe`;
  if (command_ === "where.exe") return (args) => (names.includes(args[0]) ? ok(`${exe(args[0])}\r\n`) : undefinedProgram(args[0]));
  const hit = names.find((n) => command_.replaceAll("\\", "/") === exe(n));
  // hc is found by running --version: it answers that whatever the test's fake hc does otherwise.
  return hit && ((args, options) => (hit === "hc" && args[0] === "--version" ? ok("hc 1.0.0") : fake.commands[hit]?.(args, options) ?? ok()));
}
const undefinedProgram = (name) => ({ code: 1, stdout: "", stderr: `not found: ${name}` });

// Herdr is a Rust program: on Windows it puts quotes around an argument only when it has a space or a
// tab (or is empty), which is not what Node does. Git's sh reads an unquoted argument over again, so a
// test has to start programs the way Herdr does.
function rustQuoted(arg) {
  const around = arg === "" || arg.includes(" ") || arg.includes("\t");
  let out = around ? '"' : "", slashes = 0;
  for (const c of arg) {
    if (c === "\\") slashes++;
    else { if (c === '"') out += "\\".repeat(slashes + 1); slashes = 0; }
    out += c;
  }
  return around ? `${out}${"\\".repeat(slashes)}"` : out;
}
const start = (command, args, options) => (process.platform === "win32"
  ? spawn(command, args.map(rustQuoted), { ...options, windowsVerbatimArguments: true, argv0: `"${command}"` })
  : spawn(command, args, options));

// probe.js starts a program through a wrapper: a fake program still answers for itself.
function wrapped(command_, args) {
  const script = args[args.indexOf("-File") + 1];
  if (command_ === "powershell.exe" && /ps-probe\.ps1$/.test(script ?? "")) return args.slice(args.indexOf("-File") + 3);
  if (command_ === "sh" && args[1]?.startsWith("# herdr-probe")) return args.slice(4);
  return null;
}
const handlerOf = (command_) => fake.commands[command_] ?? fake.tools?.[command_.split(/[\\/]/).at(-1).replace(/\.exe$/i, "")] ?? (process.platform === "win32" && fake.stubs ? windowsStub(command_) : undefined);

// What a call would find or run a program by: where.exe (Windows), the mod's "command -v" scripts
// (Linux, macOS), or the path of one of the places an installer uses.
function sought(command_, args) {
  if (command_ === "where.exe") return args[0];
  if (args[0] === "-c" && /command -v "?\$1/.test(String(args[1]))) return args[3];
  return /[\\/]/.test(command_) ? command_.split(/[\\/]/).at(-1).replace(/\.(exe|cmd|bat)$/i, "") : null;
}

export function exec(command_, args = [], options = {}) {
  count("exec");
  fake.log.exec.push({ command: command_, args, options });
  return tracked(() => fake.after ? Promise.resolve(run()).then(async (r) => { await fake.after(); return r; }) : run());
  async function run() {
    const name = sought(command_, args);
    // Looked for: not found. Run by a path it was found at before: the code for no such program.
    if (fake.absent.has(name)) return /[\\/]/.test(command_) ? { code: 127, stdout: "", stderr: `${name}: not found` } : undefinedProgram(name);
    // (A fake program answers for itself also when probe.js starts it through its wrapper.)
    const [program, ...rest] = wrapped(command_, args) ?? [];
    const wrappedFor = program && handlerOf(program);
    const handler = wrappedFor || handlerOf(command_);
    const answer = !handler ? PASS : wrappedFor ? handler(rest, options, program) : handler(args, options, command_);
    if (answer !== PASS) return answer;
    return new Promise((resolve, reject) => {
      const env = programEnv();
      const child = start(command_, args.map(String), { cwd: options.cwd ?? fake.home, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
      let stdout = "", stderr = "", late = false;
      const timer = options.timeout && setTimeout(() => {
        late = true;
        try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      }, options.timeout);
      // Decoded as one stream: a character can lie across two chunks.
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (d) => { stdout += d; });
      child.stderr.on("data", (d) => { stderr += d; });
      child.on("error", (e) => {
        clearTimeout(timer);
        if (e.code === "ENOENT" && fake.missing === "127") resolve({ code: 127, stdout: "", stderr: `${command_}: not found` });
        else reject(new Error(`${command_}: ${e.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (!late) resolve({ code: code ?? 1, stdout, stderr });
        else if (fake.timedOut === "resolve") resolve({ code: 124, stdout, stderr });
        else reject(new Error(`${command_}: timed out after ${options.timeout} ms`));
      });
    });
  }
}
export const hc = (args, options) => { count("hc"); return fake.commands.hc ? Promise.resolve(fake.commands.hc(args, options ?? {})) : Promise.resolve(ok()); };

export function readTextFile(path) {
  count("readTextFile");
  return tracked(async () => {
    let text = null;
    try { text = await readFile(path, "utf8"); } catch (e) { if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e; }
    if (fake.after) await fake.after();
    return text;
  });
}
// Throws when the file no longer holds `expected` (null: it should not exist yet). Compared and written
// in one step: one write at a time for a file.
const writing = new Map(); // path -> the last write of it, done or not
export function writeTextFile(path, text, expected) {
  count("writeTextFile");
  return tracked(() => {
    const done = (writing.get(path) ?? Promise.resolve()).catch(() => {}).then(async () => {
      let now = null;
      try { now = await readFile(path, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
      if (expected !== undefined && now !== expected) throw new Error(`${path} changed on disk`);
      if (fake.makeParents) await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
      fake.afterWrite?.(path); // what another copy does between this write and what follows it
    });
    writing.set(path, done);
    return done;
  });
}

const list = (name) => () => { count(name); return fake[name]; };
export const terminals = list("terminals");
export const panes = list("panes");
export const spaces = list("spaces");
export const agents = list("agents");
export const machines = list("machines");
export const focused = list("focused");
export const layout = list("layout");
export const window = list("window");
export const settings = list("settings");
export const props = list("props");
export const checking = list("checking");

export async function knownAgents() { count("knownAgents"); return fake.knownAgents; }
export async function pickFolder() { count("pickFolder"); return fake.pickFolder; }

const copy = (v) => (v === undefined || v === null ? v : structuredClone(v));
export const shared = (key) => { count("shared"); return copy(fake.shared.get(key)); };
export const setShared = (key, value) => { count("setShared"); fake.shared.set(key, copy(value)); };

export const run = (name, args) => { count("run"); fake.log.run.push({ name, args }); return fake.onRun?.(name, args); };
export const notify = (note) => { count("notify"); fake.log.notify.push(note); };
export const openOverlay = (spec) => { count("openOverlay"); fake.log.openOverlay.push(spec); };
export const closeOverlay = (id) => { count("closeOverlay"); fake.log.closeOverlay.push(id); };
export const setAgentOrder = (order) => { count("setAgentOrder"); fake.log.setAgentOrder.push(order); };

export function nextCommand() {
  count("nextCommand");
  return fake.queue.length ? Promise.resolve(fake.queue.shift()) : new Promise((resolve) => fake.waiting.push(resolve));
}
export function watchFolder(path) {
  count("watchFolder");
  return new Promise((done) => fake.watchers.push({ path, done }));
}

// Any color a mod asks of the theme: t.foreground, t.ansi[3], t.ansi.red.
const color = "#808080";
const ansi = new Proxy([], { get: (a, k) => (typeof k === "symbol" || k in Array.prototype ? a[k] : color) });
const palette = new Proxy({}, { get: (_o, k) => (typeof k === "symbol" || k === "then" ? undefined : k === "ansi" ? ansi : color) });
export const theme = () => { count("theme"); return palette; };

// The runtime gives the mods a localStorage global.
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (k) => fake.storage.get(k) ?? null,
  setItem: (k, v) => { fake.storage.set(k, String(v)); },
  removeItem: (k) => { fake.storage.delete(k); },
} });

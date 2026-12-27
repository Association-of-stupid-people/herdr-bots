// Herdr Bots' reader (Node, no packages): one for each running OpenCode turn. It reads the OpenCode
// service's event stream and writes this chat's events where the app follows them.
//   node reader.cjs <dir>
// <dir>/config.json: { opencode: argv, session, cwd, aliveMs, silenceMs, quietMs, graceMs, rotate, askMs }.
// It writes <dir>/events-<n>.jsonl and <dir>/state.json { status: connecting | up | polling | ended,
// reason, file, beat }, and reads <dir>/alive, which the app touches while it is there.
//
// It only reads: prompts and answers go through "opencode api". The service's password comes from
// OpenCode's own command and stays in this process's memory: never in an argument, a child's
// environment, a file or a message. Only a service on this machine is talked to. Without a stream it
// waits for the turn with "opencode api", and the app reads by itself. A service that was stopped is
// left stopped. What this chat said is on disk only while this runs.
"use strict";

const fs = require("fs"), path = require("path"), http = require("http");
const { spawn } = require("child_process");

const dir = path.resolve(process.argv[2]);
const file = (name) => path.join(dir, name);
const config = JSON.parse(fs.readFileSync(file("config.json"), "utf8"));
const { opencode, session, cwd } = config;
const ALIVE = config.aliveMs ?? 60000, SILENCE = config.silenceMs ?? 45000, QUIET = config.quietMs ?? 10 * 60000;
const GRACE = config.graceMs ?? 1500, ROTATE = config.rotate ?? 400 * 1024;
const LINE = 200 * 1024, TEXT = 20000, STALE = 15000, TRIES = 5;
// How long a stream holds before it counts as working again, and how much of one line or answer is taken.
const STEADY = config.steadyMs ?? 5000, MOST = config.maxLine ?? 8 * 1024 * 1024;
const ENDED = /^session\.execution\.(succeeded|failed|interrupted)$/;
// What makes Node print what it sends, the password's header among it, or loads more into it.
const LOUD = /^NODE_(DEBUG|DEBUG_NATIVE|OPTIONS)$/i;

// ---- one reader a chat ----

const running = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
function take() {
  const lock = file("lock");
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: "wx" }); return true; } catch (e) { if (e.code !== "EEXIST") throw e; }
    let pid = 0, age = 0;
    try { pid = Number(fs.readFileSync(lock, "utf8")); age = Date.now() - fs.statSync(lock).mtimeMs; } catch { continue; }
    if (pid && running(pid) && age < STALE) return false;
    const aside = `${lock}.${process.pid}`; // only one of those who see it gets to move it away
    try { fs.renameSync(lock, aside); fs.unlinkSync(aside); } catch {}
  }
  return false;
}

// Another took the lock (this one was thought dead): it leaves, and what is there is the other's.
function owns() { try { return fs.readFileSync(file("lock"), "utf8") === String(process.pid); } catch { return false; } }
function leave() {
  stopped = true;
  request?.destroy();
  child?.kill();
  process.exit(0);
}

// ---- state and events ----

const state = { v: 1, pid: process.pid, status: "connecting", reason: null, file: 1, beat: 0 };
function save(more) {
  Object.assign(state, more, { beat: Date.now() });
  const tmp = file(`state.json.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(state));
  // Someone may be reading it: Windows then refuses for a moment.
  for (let i = 0; i < 20; i++) {
    try { return fs.renameSync(tmp, file("state.json")); } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); }
  }
}

// `secrets`: every password, its header form and every sign-in link seen: none of them is written.
let password = "", size = 0;
const secrets = new Set();
const eventsFile = (n) => file(`events-${n}.jsonl`);
const trim = (value) => {
  if (typeof value === "string") return value.length > TEXT ? `${value.slice(0, TEXT)}…(cut)` : value;
  if (Array.isArray(value)) return value.slice(0, 200).map(trim);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trim(v)]));
  return value;
};
function write(type, data) {
  const at = Date.now();
  let line = JSON.stringify({ at, type, data });
  // A bot may print the password itself: it goes no further.
  for (const s of secrets) line = line.split(JSON.stringify(s).slice(1, -1)).join("(hidden)");
  if (line.length > TEXT) line = JSON.stringify(trim(JSON.parse(line)));
  if (Buffer.byteLength(line) > LINE) line = JSON.stringify({ at, type, data: { sessionID: session, cut: true } });
  if (size > ROTATE) {
    state.file++; size = 0; save();
    try { fs.unlinkSync(eventsFile(state.file - 2)); } catch {}
  }
  fs.appendFileSync(eventsFile(state.file), `${line}\n`);
  size += Buffer.byteLength(line) + 1;
}

// ---- ending ----

let stopped = false, child = null, request = null;
function finish(reason) {
  if (stopped) return;
  if (!owns()) return leave();
  stopped = true;
  request?.destroy();
  child?.kill();
  // What the chat said goes with this program: the conversation keeps it.
  for (let n = Math.max(1, state.file - 1); n <= state.file; n++) try { fs.unlinkSync(eventsFile(n)); } catch {}
  try { save({ status: "ended", reason }); } catch {}
  try { fs.unlinkSync(file("lock")); } catch {}
  process.exit(0);
}

const asked = new Set();
let heard = Date.now(), over = null, service = null;
function watch() {
  setInterval(() => {
    if (!owns()) return leave();
    let age;
    try { age = Date.now() - fs.statSync(file("alive")).mtimeMs; } catch { return finish("app"); }
    if (age > ALIVE) return finish("app");
    // A long quiet says nothing: a command may take that long. What runs is asked.
    if (state.status === "up" && !asked.size && Date.now() - heard > QUIET) { heard = Date.now(); if (!over) stillRunning(service); }
    try { fs.utimesSync(file("lock"), new Date(), new Date()); } catch {}
    save();
  }, Math.min(1000, ALIVE / 4, QUIET / 4));
}

// ---- OpenCode's commands ----

/** What a command of OpenCode's prints. Its output is never written anywhere: it may hold the password. */
const ask = (args) => new Promise((done) => {
  const p = spawn(opencode[0], [...opencode.slice(1), ...args], { cwd, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  let out = "";
  const timer = setTimeout(() => p.kill(), 30000);
  p.stdout.on("data", (d) => (out += d));
  p.on("error", () => done(""));
  p.on("close", () => { clearTimeout(timer); done(out); });
});

// Whether "service status" answered and named no address: the service was stopped. ("api" would
// start it again.)
const stoppedBy = (status) => status.trim() !== "" && !/\bhttps?:\/\//.test(status);

/** Where the service is, when that is this machine: { host, port }, else null. */
function local(status) {
  const found = /\bhttp:\/\/\S+/.exec(status)?.[0];
  let url;
  try { url = new URL(found); } catch { return null; }
  const name = url.hostname.toLowerCase();
  // (Listening on every address includes loopback; the password is sent nowhere else.)
  if (!(name === "localhost" || name === "[::1]" || name === "0.0.0.0" || name === "[::]" || /^127\.\d+\.\d+\.\d+$/.test(name))) return null;
  return { host: name === "[::1]" ? "::1" : "127.0.0.1", port: Number(url.port || 80) };
}

// Without a stream: this program lasts as long as the turn does, and the app reads by itself.
async function wait() {
  if (stopped) return;
  if (stoppedBy(await ask(["service", "status"]))) return finish("service");
  if (stopped) return;
  save({ status: "polling" });
  child = spawn(opencode[0], [...opencode.slice(1), "api", "post", `/api/experimental/session/${session}/wait`], { cwd, stdio: "ignore", windowsHide: true });
  child.on("error", () => finish("error"));
  // One that fails says nothing of the turn.
  child.on("close", (code) => (code === 0 ? finish("turn") : watchRunning()));
}

// Waiting failed (an OpenCode that lost that way): what runs is asked instead, now and then.
async function watchRunning() {
  while (!stopped) {
    await new Promise((done) => setTimeout(done, config.askMs ?? 5000));
    if (stopped) return;
    if (stoppedBy(await ask(["service", "status"]))) return finish("service");
    let data;
    try { data = JSON.parse(await ask(["api", "get", "/api/session/active"])).data; } catch {}
    if (!data) return finish("error");
    if (!data[session]) return finish("turn");
  }
}

// ---- the stream ----

const basic = () => Buffer.from(`opencode:${password}`).toString("base64");
let tries = 0, connected = false;

function event(e) {
  const data = e?.data ?? {};
  if (stopped || (data.sessionID ?? data.form?.sessionID) !== session || typeof e.type !== "string") return;
  if (!owns()) return leave();
  heard = Date.now();
  if (e.type === "permission.asked" || e.type === "form.created") asked.add(data.id ?? data.form?.id);
  if (e.type === "permission.replied" || /^form\.(replied|cancelled)$/.test(e.type)) asked.delete(data.requestID ?? data.id ?? data.formID);
  write(e.type, data);
  if (ENDED.test(e.type)) { asked.clear(); over = setTimeout(() => finish("turn"), GRACE); }
  else if (over && e.type === "session.execution.started") { clearTimeout(over); over = null; }
}

// The turn may have ended before the stream was open: then nothing more is to come.
function stillRunning(where) {
  const since = heard;
  http.get({ ...where, path: "/api/session/active", agent: new http.Agent(), headers: { authorization: `Basic ${basic()}` } }, (answer) => {
    let body = "";
    answer.setEncoding("utf8");
    answer.on("data", (d) => { if ((body += d).length > MOST) answer.destroy(); });
    answer.on("error", () => {});
    answer.on("end", () => {
      let data;
      try { data = JSON.parse(body).data; } catch { return; }
      if (answer.statusCode === 200 && data && !data[session] && heard === since && !over) over = setTimeout(() => finish("turn"), GRACE);
    });
  }).on("error", () => {});
}

function connect(where) {
  if (stopped) return;
  service = where;
  let silence, steady, lost = false;
  const again = () => {
    if (lost || stopped) return;
    lost = true;
    clearTimeout(silence);
    clearTimeout(steady);
    request?.destroy();
    if (++tries > TRIES) return wait();
    setTimeout(reach, Math.min(4000, 100 * 2 ** tries));
  };
  const hear = () => { clearTimeout(silence); silence = setTimeout(again, SILENCE); };
  hear();
  // (Its own agent: no proxy from the environment. Nothing here follows a redirect.)
  request = http.get({ ...where, path: "/api/event", agent: new http.Agent(), headers: { authorization: `Basic ${basic()}`, accept: "text/event-stream" } }, (answer) => {
    if (answer.statusCode !== 200) {
      answer.resume();
      // Refused or sent elsewhere: trying again would change nothing.
      if (answer.statusCode < 500) { lost = true; clearTimeout(silence); return wait(); }
      return again();
    }
    if (connected) write("reader.gap", { sessionID: session }); // what was said meanwhile is read once
    if (!connected) heard = Date.now(); // the quiet is counted from here, not from a slow start
    connected = true;
    steady = setTimeout(() => (tries = 0), STEADY); // one that drops at once is not tried forever
    save({ status: "up" });
    stillRunning(where);
    let buffer = "", skipping = false;
    answer.setEncoding("utf8");
    answer.on("data", (chunk) => {
      hear();
      if (skipping) {
        const end = chunk.indexOf("\n");
        if (end < 0) return;
        chunk = chunk.slice(end + 1);
        skipping = false;
      }
      buffer += chunk;
      for (let end; (end = buffer.indexOf("\n")) >= 0;) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line.startsWith("data:")) continue;
        let e;
        try { e = JSON.parse(line.slice(5)); } catch { continue; }
        event(e);
      }
      // Thrown away to its end, and said: it may have been a question, which the app then looks up.
      if (buffer.length > MOST && !stopped) { buffer = ""; skipping = true; heard = Date.now(); write("reader.gap", { sessionID: session }); }
    });
    answer.on("end", again);
    answer.on("error", again);
  });
  request.on("error", again);
}

// The service as it is now. Asked again after every drop: it may have come back on another port,
// and the password goes to none but the one it names now.
async function reach() {
  if (stopped) return;
  const status = await ask(["service", "status"]);
  if (stopped) return;
  if (stoppedBy(status)) return finish("service");
  const where = local(status);
  password = "";
  if (where) {
    const paired = await ask(["pair"]);
    password = /^\s*Password\s+(\S+)/m.exec(paired)?.[1] ?? "";
    if (password) secrets.add(password).add(basic());
    // The sign-in link signs in too: it and the token in it are hidden like the password.
    const link = /^\s*Link\s+(\S+)/m.exec(paired)?.[1];
    for (const s of link ? [link, link.split(/[#=]/).pop()] : []) if (s.length >= 8) secrets.add(s);
  }
  if (stopped) return;
  if (where && password) connect(where); else wait();
}

async function main() {
  if (!take()) return;
  for (const name of fs.readdirSync(dir)) if (/^events-\d+\.jsonl$/.test(name)) fs.unlinkSync(file(name));
  save();
  watch();
  await reach();
}

// Nothing of an error is printed: it could quote what must not be kept.
process.on("uncaughtException", () => finish("error"));
process.on("unhandledRejection", () => finish("error"));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => finish("stopped"));
// Node reads those variables as it starts: it is started again without them, and this one only waits.
const quiet = Object.fromEntries(Object.entries(process.env).filter(([name]) => !LOUD.test(name)));
if (Object.keys(quiet).length === Object.keys(process.env).length) main();
else {
  child = spawn(process.execPath, [__filename, dir], { env: quiet, stdio: "inherit", windowsHide: true });
  child.on("error", () => process.exit(1));
  child.on("close", (code) => process.exit(code ?? 0));
}

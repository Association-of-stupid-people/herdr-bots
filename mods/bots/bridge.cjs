// Herdr Bots' bridge (Node, no packages): drives one agent that speaks ACP over stdio, for one chat.
//   node bridge.cjs <dir>
// <dir>/config.json says what to start: { argv, cwd, session, model, env, idleMs, stopMs }.
// The app writes requests into <dir>/inbox: { id, type: "prompt" | "answer" | "cancel" | "close" }.
// A cancel or close says which `run` it is for: one left over from an earlier run does nothing. Only a
// cancel for the run just before this one counts: Stop was pressed while this one was starting.
// What happens is appended to <dir>/events-<n>.jsonl and summed up in <dir>/state.json.
//
// Nothing is ever allowed here. An agent's question is answered "selected" only by a request that
// names it and one of its own options; stop, close, a crash and silence never allow.
"use strict";

const fs = require("fs"), path = require("path");
const { spawn, execFileSync } = require("child_process");

const dir = path.resolve(process.argv[2]);
const inbox = path.join(dir, "inbox"), sent = path.join(dir, "sent");
const lockPath = path.join(dir, "lock"), statePath = path.join(dir, "state.json");

const BEAT = 1000, STALE = 15000, ROTATE = 400 * 1024, LINE = 200 * 1024, TEXT = 20000;
const IDLE = 30 * 60000, STOP = 10000;

// ---- the folder: nobody but this user ----

function lockDown() {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") return void fs.chmodSync(dir, 0o700);
  const sys = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
  const run = (exe, args) => execFileSync(path.join(sys, exe), args, { encoding: "utf8", windowsHide: true });
  const sid = /S-1-[\d-]+/.exec(run("whoami.exe", ["/user", "/fo", "csv", "/nh"]))[0];
  // First back to what is inherited: entries of the folder's own would else stay (a newer Node's
  // mkdir with this mode writes them, for SYSTEM and Administrators too; seen with 24.24).
  run("icacls.exe", [dir, "/reset"]);
  run("icacls.exe", [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`]);
}

// ---- one bridge a chat ----

const running = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The lock as it is: whose, and when that one last said it runs. Null: none, or not readable now. */
const lockAt = (file) => { try { return { pid: Number(fs.readFileSync(file, "utf8")), beat: fs.statSync(file).mtimeMs }; } catch { return null; } };

// A running pid in the lock proves nothing: a killed bridge's is soon another program's (Windows
// gives them out again within seconds). Only a bridge touches the lock, so one that runs is known by
// its next beat, and one that is gone by none for STALE.
function take() {
  const giveUp = Date.now() + 2 * STALE;
  for (let last = null; ; pause(100)) {
    // Windows also refuses for a moment while someone reads or removes it.
    try { fs.writeFileSync(lockPath, String(process.pid), { flag: "wx" }); return true; }
    catch (e) { if (!["EEXIST", "EPERM", "EACCES", "EBUSY"].includes(e.code) || (e.code !== "EEXIST" && Date.now() > giveUp)) throw e; }
    const lock = lockAt(lockPath);
    if (lock && last?.pid === lock.pid && last.beat !== lock.beat) return false;
    last = lock ?? last;
    if (Date.now() > giveUp) return false;
    // No pid yet: it is just being written.
    const gone = lock && ((lock.pid && (lock.pid === process.pid || !running(lock.pid))) || Date.now() - lock.beat >= STALE);
    if (!gone) continue;
    const aside = `${lockPath}.${process.pid}`;
    try { fs.renameSync(lockPath, aside); } catch { continue; }
    // Another that saw the same may have been first, and this the lock it made: that goes back.
    const moved = lockAt(aside);
    if (moved?.pid !== lock.pid || moved.beat !== lock.beat) try { fs.copyFileSync(aside, lockPath, fs.constants.COPYFILE_EXCL); } catch {}
    try { fs.unlinkSync(aside); } catch {}
  }
}

// ---- state and events ----

const run = `${Date.now().toString(36)}-${process.pid}`;
const state = { v: 1, run, pid: process.pid, agentPid: null, status: "starting", session: null, file: 1, beat: 0, asks: [], usage: null, error: null };
let size = 0, count = 0, before = null; // before: the run this one follows

function save() {
  state.beat = Date.now();
  const tmp = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  // Someone may be reading it: Windows then refuses for a moment.
  for (let i = 0; i < 20; i++) {
    try { fs.renameSync(tmp, statePath); return; } catch { pause(10); }
  }
}

const eventsFile = (n) => path.join(dir, `events-${n}.jsonl`);
function openEvents() {
  const all = fs.readdirSync(dir).map((f) => Number(/^events-(\d+)\.jsonl$/.exec(f)?.[1] ?? 0));
  state.file = Math.max(1, ...all);
  try {
    const text = fs.readFileSync(eventsFile(state.file), "utf8");
    size = Buffer.byteLength(text);
    // A line cut off by a kill ends here, so the next one stands alone.
    if (text && !text.endsWith("\n")) { fs.appendFileSync(eventsFile(state.file), "\n"); size++; }
  } catch { size = 0; }
}

const trim = (value) => {
  if (typeof value === "string") return value.length > TEXT ? `${value.slice(0, TEXT)}…(cut)` : value;
  if (Array.isArray(value)) return value.slice(0, 200).map(trim);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trim(v)]));
  return value;
};

function log(event) {
  const at = Date.now();
  let line = `${JSON.stringify({ n: `${run}-${++count}`, at, ...trim(event) })}\n`;
  if (Buffer.byteLength(line) > LINE) line = `${JSON.stringify({ n: `${run}-${count}`, at, type: "error", text: "Something too large to show was left out." })}\n`;
  if (size > ROTATE) { state.file++; size = 0; save(); }
  fs.appendFileSync(eventsFile(state.file), line);
  size += Buffer.byteLength(line);
}

// ---- the agent, JSON-RPC over its stdin and stdout ----

let agent = null, ended = false, stderr = "", nextId = 0;
const waiting = new Map(); // our request id -> { resolve, reject }
const asks = new Map(); // ask id -> { rpc, options }
let asked = 0, turn = null, loading = false, stopTimer = null, stopMs = STOP;

const write = (message) => { if (agent?.stdin.writable) agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`); };
const call = (method, params) => new Promise((resolve, reject) => {
  const id = ++nextId;
  waiting.set(id, { resolve, reject });
  write({ id, method, params });
});

function received(message) {
  if (message.method === undefined) {
    const w = waiting.get(message.id);
    if (!w) return;
    waiting.delete(message.id);
    return message.error ? w.reject(new Error(message.error.message || "The agent refused.")) : w.resolve(message.result ?? {});
  }
  const params = message.params ?? {};
  if (message.id === undefined) {
    if (message.method !== "session/update" || loading || params.sessionId !== state.session) return;
    if (params.update?.sessionUpdate === "usage_update") { state.usage = trim(params.update); return save(); }
    return log({ type: "update", update: params.update });
  }
  if (message.method !== "session/request_permission") return write({ id: message.id, error: { code: -32601, message: "Not available in Herdr." } });
  const options = (params.options ?? []).filter((o) => typeof o?.optionId === "string");
  if (!turn || params.sessionId !== state.session || !options.length) return write({ id: message.id, result: { outcome: { outcome: "cancelled" } } });
  const id = `${run}-${++asked}`;
  asks.set(id, { rpc: message.id, options: options.map((o) => o.optionId) });
  const call_ = params.toolCall ?? {};
  const ask = trim({ id, tool: call_.toolCallId ?? null, title: call_.title ?? "", kind: call_.kind ?? "", input: call_.rawInput ?? null, content: call_.content ?? null,
    options: options.map((o) => ({ id: o.optionId, name: o.name ?? o.optionId, kind: o.kind ?? "" })) });
  state.asks.push(ask);
  log({ type: "ask", ask });
  save();
}

/** Ends an ask: with the option named, or refused. */
function settle(id, option) {
  const ask = asks.get(id);
  if (!ask) return;
  asks.delete(id);
  write({ id: ask.rpc, result: { outcome: option ? { outcome: "selected", optionId: option } : { outcome: "cancelled" } } });
  state.asks = state.asks.filter((a) => a.id !== id);
  log({ type: "answered", ask: id, option: option ?? null });
  save();
}
const refuseAll = () => { for (const id of [...asks.keys()]) settle(id, null); };

function finish(code, error) {
  if (ended) return;
  ended = true;
  if (error) { state.error = error; log({ type: "error", text: error }); }
  // Whatever is still asked was never allowed, and now can't be.
  state.asks = [];
  state.status = error ? "dead" : "stopped";
  save();
  try { agent?.kill("SIGKILL"); } catch {}
  try { if (fs.readFileSync(lockPath, "utf8") === String(process.pid)) fs.unlinkSync(lockPath); } catch {}
  process.exit(code); // what the agent started ends with whatever holds this bridge
}

// Long runs of letters and digits may be keys.
const safe = (text) => text.replace(/[A-Za-z0-9_\-.=+]{24,}/g, "…").trim().split(/\r?\n/).slice(-3).join(" ").slice(-300);

async function start(config) {
  const [program, ...args] = config.argv;
  agent = spawn(program, args, { cwd: config.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...config.env } });
  state.agentPid = agent.pid ?? null;
  agent.on("error", (e) => finish(1, `The agent couldn't be started: ${e.message}`));
  agent.on("exit", (code) => finish(1, `The agent stopped (exit ${code ?? "by force"}). ${safe(stderr)}`.trim()));
  agent.stdin.on("error", () => {});
  agent.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
  let buffered = "";
  agent.stdout.setEncoding("utf8");
  agent.stdout.on("data", (d) => {
    buffered += d;
    for (let at; (at = buffered.indexOf("\n")) >= 0;) {
      const line = buffered.slice(0, at);
      buffered = buffered.slice(at + 1);
      let message = null;
      try { message = JSON.parse(line); } catch {}
      if (message && typeof message === "object") received(message);
    }
  });

  const hello = await call("initialize", { protocolVersion: 1, clientInfo: { name: "herdr-bots", version: "1" },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  const where = { cwd: config.cwd, mcpServers: [] };
  let opened = null;
  if (config.session && hello.agentCapabilities?.loadSession) {
    state.session = config.session;
    loading = true; // it says the whole conversation again, which is here already
    try { opened = await call("session/load", { sessionId: config.session, ...where }); } catch { state.session = null; }
    loading = false;
  }
  if (!opened) {
    opened = await call("session/new", where);
    state.session = opened.sessionId;
    if (config.session) log({ type: "note", text: "The earlier conversation couldn't be resumed: this one is new to the agent." });
  }
  offered = opened;
  wanted = config.model || "";
  await choose();
  log({ type: "session", session: state.session });
}

// The model, set through what the agent offers: a config option, or the older set_model. It is done
// before every message, and an option has to say it took it: never another model silently.
let offered = null, wanted = "";
async function choose() {
  if (!wanted) return;
  const option = offered.configOptions?.find((o) => o.id === "model" || o.category === "model");
  const values = (option?.options ?? []).flatMap((o) => o.options ?? [o]).map((o) => o.value);
  if (option && values.includes(wanted)) {
    const after = await call("session/set_config_option", { sessionId: state.session, configId: option.id, value: wanted });
    if (after?.configOptions?.find((o) => o.id === option.id)?.currentValue === wanted) return;
    throw new Error(`It didn't confirm the model ${wanted}, so nothing was sent.`);
  }
  if (offered.models?.availableModels?.some((m) => m.modelId === wanted)) return void (await call("session/set_model", { sessionId: state.session, modelId: wanted }));
  throw new Error(`It doesn't offer the model ${wanted}. Pick another, then send again.`);
}

// ---- requests ----

const requests = () => {
  let names = [];
  try { names = fs.readdirSync(inbox).filter((f) => f.endsWith(".json")).sort(); } catch {}
  // One still being written doesn't parse yet: it is read at the next look.
  return names.map((name) => ({ name, request: readJson(path.join(inbox, name)) })).filter((r) => r.request);
};
const drop = (file) => { try { fs.unlinkSync(file); } catch {} };

function prompt(name, request) {
  const held = path.join(sent, name);
  // Out of the inbox before it goes: from here on it may have reached the agent, and is not sent again.
  fs.renameSync(path.join(inbox, name), held);
  turn = request.id;
  let going = false; // nothing reaches the agent until the model is confirmed
  cancelled = false;
  state.status = "busy";
  log({ type: "user", id: request.id, text: String(request.text ?? "") });
  save();
  const done = (event) => {
    if (ended) return;
    clearTimeout(stopTimer);
    refuseAll();
    turn = null;
    state.status = "idle";
    log(event);
    drop(held);
    save();
  };
  const text = String(request.text ?? "");
  choose().then(() => {
    if (cancelled) return done({ type: "unsent", id: request.id, text }); // stopped before it went
    going = true;
    return call("session/prompt", { sessionId: state.session, prompt: [{ type: "text", text }] })
      .then((r) => done({ type: "end", id: request.id, stopReason: r.stopReason ?? "" }));
  }).catch((e) => done({ type: "error", id: request.id, text: safe(e.message), ...(going ? {} : { unsent: true }) }));
}

let quietSince = Date.now(), ready = false, idleMs = IDLE, cancelled = false;

function look() {
  if (ended) return;
  const queued = []; // prompts that wait for their turn
  for (const { name, request } of requests()) {
    const file = path.join(inbox, name);
    const ours = request.run === run || (request.type === "cancel" && before && request.run === before);
    if ((request.type === "cancel" || request.type === "close") && !ours) {
      drop(file);
    } else if (request.type === "answer") {
      drop(file);
      const ask = asks.get(request.ask);
      // Only the ask it names, with one of the options that ask offered.
      if (ask?.options.includes(request.option)) settle(request.ask, request.option);
    } else if (request.type === "cancel") {
      drop(file);
      refuseAll();
      // Stop also takes back what was sent before it and hasn't gone: it stays readable here.
      for (const q of queued.splice(0)) {
        log({ type: "unsent", id: q.request.id, text: String(q.request.text ?? "") });
        drop(path.join(inbox, q.name));
      }
      if (turn) {
        cancelled = true;
        write({ method: "session/cancel", params: { sessionId: state.session } });
        clearTimeout(stopTimer);
        stopTimer = setTimeout(() => finish(0, "It didn't stop when asked, so it was ended."), stopMs);
      }
    } else if (request.type === "close") {
      drop(file);
      refuseAll();
      finish(0);
    } else if (request.type === "prompt") {
      if (ready && !turn) prompt(name, request);
      else queued.push({ name, request });
    } else drop(file);
  }
  if (turn || !ready) quietSince = Date.now();
  else if (Date.now() - quietSince > idleMs && !requests().length) finish(0);
}

function main() {
  const parent = process.ppid;
  const orphaned = () => process.platform !== "win32" && process.ppid !== parent;
  lockDown();
  if (!take()) return console.log("This chat already has a bridge running.");
  fs.mkdirSync(inbox, { recursive: true });
  fs.mkdirSync(sent, { recursive: true });
  openEvents();
  if (orphaned()) return finish(1); // its terminal was closed while it waited for the lock
  // What an earlier run had taken when it ended may or may not have reached the agent.
  for (const name of fs.readdirSync(sent)) {
    const request = readJson(path.join(sent, name));
    if (request?.type === "prompt") log({ type: "unsure", id: request.id, text: String(request.text ?? "") });
    drop(path.join(sent, name));
  }
  const config = readJson(path.join(dir, "config.json"));
  if (!config?.argv?.length) return finish(1, "The bridge has no program to start.");
  idleMs = config.idleMs ?? IDLE;
  stopMs = config.stopMs ?? STOP;
  before = readJson(statePath)?.run ?? null;
  save();
  console.log("Herdr's bridge to this chat's agent. Closing this terminal stops the agent.");
  setInterval(() => {
    // Whoever holds this is gone: so is the agent.
    if (orphaned()) finish(1);
    save();
    try { const now = new Date(); fs.utimesSync(lockPath, now, now); } catch {}
  }, BEAT);
  setInterval(look, 150);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, () => finish(0));
  process.on("uncaughtException", (e) => finish(1, `The bridge failed: ${safe(e.message)}`));
  start(config).then(() => { ready = true; if (!ended) { state.status = "idle"; save(); } }, (e) => finish(1, safe(e.message)));
}

main();

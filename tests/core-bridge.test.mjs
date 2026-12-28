// drivers.js and bridge.cjs as real processes, with the fake ACP agent: nothing lost, nothing left
// running, nothing allowed unasked.
import test, { after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";
import { ok } from "./support/programs.mjs";

const AGENT = fileURLToPath(new URL("./support/fake-acp.cjs", import.meta.url));
const BRIDGE = fileURLToPath(new URL("../mods/bots/bridge.cjs", import.meta.url));
const WINDOWS = process.platform === "win32";

const live = new Map(); // terminal address -> its process
let made = 0;
/** Ends a terminal as the core does: its program and whatever that holds. */
function endTerminal(address) {
  const child = live.get(address);
  if (!child) return;
  if (WINDOWS) child.kill("SIGKILL");
  else try { process.kill(-child.pid, "SIGHUP"); } catch {}
}
function core(args) {
  if (args[0] === "--version") return ok("hc 1.0.0");
  if (args[0] === "kill") { endTerminal(args[1]); fake.terminals = fake.terminals.filter((t) => t.address !== args[1]); return ok(); }
  if (args[0] !== "run") return ok("{}");
  const labels = Object.fromEntries(args.flatMap((a, i) => (a === "--label" ? [args[i + 1].split(/=(.*)/s).slice(0, 2)] : [])));
  const argv = args.slice(args.indexOf("--") + 1), address = `t${++made}`;
  const child = spawn(argv[0], argv.slice(1), { cwd: args[args.indexOf("--cwd") + 1], stdio: "ignore", windowsHide: true, detached: !WINDOWS });
  live.set(address, child);
  fake.terminals = [...fake.terminals, { address, state: "live", status: "idle", labels }];
  child.on("exit", () => { live.delete(address); fake.terminals = fake.terminals.filter((t) => t.address !== address); });
  return ok(JSON.stringify({ address }));
}
const endAll = () => { for (const address of [...live.keys()]) endTerminal(address); };
afterEach(endAll);
after(endAll);

async function scout({ node = true } = {}) {
  reset({ real: true });
  if (WINDOWS) fake.env = { PATH: `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0;${process.env.PATH}` };
  fake.appHome = fileURLToPath(new URL("..", import.meta.url)).replaceAll("\\", "/").replace(/\/$/, "");
  const exe = (name) => ok(`${fake.bin.replaceAll("\\", "/")}/${name}.exe\r\n`);
  fake.commands["where.exe"] = ([name]) => (name === "node" ? ok(`${process.execPath}\r\n`) : name === "hc" || name === "claude" ? exe(name) : { code: 1, stdout: "", stderr: "" });
  fake.commands.hc = core;
  if (!node) fake.absent.add("node");
  const S = await mod("bots/store.js"), D = await mod("bots/drivers.js");
  const home = await makeBot("scout", { first: false });
  const [b] = await S.listBots();
  const spec = (more = {}) => ({ argv: [process.execPath, AGENT], ...more });
  const chat = "home";
  const dir = D.bridgeDir(b, chat);
  const received = () => readFileSync(join(home, "received.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const prompts = () => received().filter((m) => m.method === "session/prompt").map((m) => m.params.prompt[0].text);
  // Everything the bridge said, as a reader that keeps its place sees it.
  const seen = [];
  let cursor;
  const look = async () => { const r = await D.read(b, chat, cursor); cursor = r.cursor; seen.push(...r.events); return r; };
  const until = async (test, what = "it never happened") => {
    for (let i = 0; i < 400; i++) {
      const r = await look();
      if (await test(r)) return r;
      await new Promise((done) => setTimeout(done, 50));
    }
    assert.fail(`${what}: ${JSON.stringify({ terminals: fake.terminals.length, seen: seen.slice(-6) })}`);
  };
  const said = () => seen.filter((e) => e.update?.sessionUpdate === "agent_message_chunk").map((e) => e.update.content.text).join("");
  const ended = (id) => (r) => seen.some((e) => e.type === "end" && e.id === id) && r.status === "idle";
  const state = () => JSON.parse(readFileSync(`${dir}/state.json`, "utf8"));
  return { D, S, b, home, chat, dir, spec, received, prompts, seen, look, until, said, ended, state, send: (text, more) => D.send(b, chat, text, spec(more)) };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function gone(pid) {
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((done) => setTimeout(done, 100));
  return !alive(pid);
}

test("a message goes to the agent over its stdin, its words come back, and one bridge serves the chat", async () => {
  const t = await scout();
  const words = 'two\nlines "quoted" %PATH% $HOME & more';
  const first = await t.send(words);
  await t.until(t.ended(first));
  assert.equal(t.said(), `said: ${words}`);
  assert.deepEqual(t.prompts(), [words]);
  const second = await t.send("again");
  await t.until(t.ended(second));
  assert.equal(t.received().filter((m) => m.method === "initialize").length, 1, "one agent");
  assert.equal((await t.look()).session, t.received().find((m) => m.method === "session/prompt").params.sessionId);
  assert.deepEqual(t.seen.filter((e) => e.type === "user").map((e) => e.text), [words, "again"]);
});

test("a question is answered by its id and one of its options, and by nothing else", async () => {
  const t = await scout();
  await t.send("ask");
  const r = await t.until((r) => r.status === "blocked");
  const [ask] = r.asks;
  assert.deepEqual(ask.options.map((o) => o.id), ["once", "no"]);
  assert.equal(await t.D.answer(t.b, t.chat, "nope", "once"), false);
  assert.equal(await t.D.answer(t.b, t.chat, ask.id, "always"), false);
  // the same, written past the app: the bridge holds to it too
  writeFileSync(`${t.dir}/inbox/0-a.json`, JSON.stringify({ id: "a", type: "answer", ask: "nope", option: "once" }));
  writeFileSync(`${t.dir}/inbox/0-b.json`, JSON.stringify({ id: "b", type: "answer", ask: ask.id, option: "always" }));
  await new Promise((done) => setTimeout(done, 1500));
  assert.equal((await t.look()).status, "blocked");
  assert.ok(!existsSync(join(t.home, "made.txt")));
  assert.ok(t.received().every((m) => m.method !== "fs/write_text_file"));
  assert.equal(await t.D.answer(t.b, t.chat, ask.id, "once"), true);
  await t.until(() => existsSync(join(t.home, "made.txt")));
  const answers = readFileSync(join(t.home, "received.jsonl"), "utf8");
  assert.ok(answers.includes('"fs":{"jsonrpc":"2.0","id"') && answers.includes("Not available in Herdr."), "files are never written for an agent");
});

test("Stop refuses what is asked, ends the turn, and hands back what hadn't gone", async () => {
  const t = await scout();
  await t.send("ask");
  await t.until((r) => r.status === "blocked");
  const waiting = await t.send("after that");
  await t.D.stop(t.b, t.chat);
  await t.until((r) => r.status === "idle" && t.seen.some((e) => e.type === "unsent" && e.id === waiting));
  assert.ok(!existsSync(join(t.home, "made.txt")));
  assert.match(readFileSync(join(t.home, "received.jsonl"), "utf8"), /"outcome":"cancelled"/);
  assert.deepEqual(t.prompts(), ["ask"], "what was taken back never reaches the agent");
});

test("an agent that ignores Stop is ended, with what it started", async () => {
  const t = await scout();
  await t.send("stubborn", { stopMs: 1500 });
  await t.until((r) => r.status === "busy");
  const agent = t.state().agentPid;
  await t.D.stop(t.b, t.chat);
  const r = await t.until((r) => r.status === "dead");
  assert.match(r.error, /didn.t stop/);
  assert.ok(await gone(agent));
});

for (const how of ["the bridge", "its terminal"]) {
  test(`a killed ${how.replace("the ", "").replace("its ", "")} leaves no agent running, loses no message and sends none twice`, async () => {
    const t = await scout();
    const first = await t.send("tree");
    await t.until(() => existsSync(join(t.home, "child.pid")));
    const child = Number(readFileSync(join(t.home, "child.pid"), "utf8")), { agentPid, pid } = t.state();
    await t.send("meanwhile");
    await new Promise((done) => setTimeout(done, 700));
    if (how === "the bridge") process.kill(pid, "SIGKILL");
    else endTerminal(fake.terminals[0].address);
    assert.ok(await gone(agentPid), "the agent");
    assert.ok(await gone(child), "what the agent started, detached or not");
    await new Promise((done) => setTimeout(done, 300));
    const then = await t.send("and now");
    await t.until(t.ended(then));
    assert.deepEqual(t.prompts(), ["tree", "meanwhile", "and now"]);
    assert.deepEqual(t.seen.filter((e) => e.type === "unsure").map((e) => [e.id, e.text]), [[first, "tree"]]);
  });
}

/** The bridge killed with a message waiting, and its pid given to a program that runs (this one), as Windows soon does. */
async function killedAndPidReused(t) {
  await t.send("tree");
  await t.until(() => existsSync(join(t.home, "child.pid")));
  const { agentPid, pid } = t.state();
  await t.send("meanwhile");
  process.kill(pid, "SIGKILL"); // a terminal's end lets it say goodbye, but on Windows
  assert.ok(await gone(agentPid) && await gone(pid));
  await t.until(() => !fake.terminals.length);
  // As young as after a beat: also on a slow machine the next bridge finds it before it is stale.
  writeFileSync(`${t.dir}/lock`, String(process.pid));
}

test("a killed bridge whose pid another program got keeps no message waiting", async () => {
  const t = await scout();
  await killedAndPidReused(t);
  const then = await t.send("and now");
  await t.until(t.ended(then));
  assert.deepEqual(t.prompts(), ["tree", "meanwhile", "and now"]);
});

test("Stop, while the next bridge waits to see whether the killed one still runs, takes back what waits", async () => {
  const t = await scout();
  await killedAndPidReused(t);
  const then = await t.send("and now");
  assert.deepEqual(await t.D.stop(t.b, t.chat), []);
  await t.until(() => t.seen.some((e) => e.type === "unsent" && e.id === then));
  const last = await t.send("after Stop");
  await t.until(t.ended(last));
  assert.deepEqual(t.prompts(), ["tree", "after Stop"]);
});

test("of the bridges started for a chat one runs, also when all find the lock of one that is gone", async () => {
  const t = await scout();
  const first = await t.send("one");
  await t.until(t.ended(first));
  const start = () => new Promise((done) => {
    const child = spawn(process.execPath, [BRIDGE, t.dir], { stdio: "ignore", windowsHide: true, detached: !WINDOWS });
    live.set(`x${child.pid}`, child);
    child.on("exit", () => { live.delete(`x${child.pid}`); done(child.pid); });
  });
  const { pid } = t.state();
  await start(); // sees the first one's beat, and ends
  assert.equal(t.state().pid, pid);
  process.kill(pid, "SIGKILL");
  assert.ok(await gone(pid));
  const others = Array.from({ length: 4 }, start);
  let ends = 0;
  for (const other of others) other.then(() => ends++);
  await t.until(() => ends === 3);
  await new Promise((done) => setTimeout(done, 1500));
  assert.equal(ends, 3, "one is left");
  assert.equal(t.received().filter((m) => m.method === "initialize").length, 2, "one agent for the first bridge, one for the others");
});

test("an agent that dies is said, without what looks like a key, and nothing of it is allowed", async () => {
  const t = await scout();
  await t.send("crash");
  const r = await t.until((r) => r.status === "dead");
  assert.match(r.error, /exit 7.*boom/);
  assert.doesNotMatch(r.error, /sk-0123456789/);
  assert.deepEqual(r.asks, []);
});

test("output too large to keep leaves the files small enough to read", async () => {
  const t = await scout();
  const id = await t.send("huge");
  await t.until(t.ended(id));
  for (const f of readdirSync(t.dir).filter((f) => f.startsWith("events-"))) assert.ok(statSync(`${t.dir}/${f}`).size < 1024 * 1024, f);
  assert.ok(t.seen.some((e) => e.type === "update" || e.type === "error"));
});

test("only this user can read the bridge's files", async () => {
  const t = await scout();
  // A newer Node's mkdir(0o700) writes the folder entries of its own, for Administrators among others:
  // there before the bridge starts, they must be gone after it.
  if (WINDOWS) {
    mkdirSync(t.dir, { recursive: true });
    execFileSync(`${process.env.SystemRoot}\\System32\\icacls.exe`, [t.dir.replaceAll("/", "\\"), "/grant", "*S-1-5-32-544:(OI)(CI)F"]);
  }
  const id = await t.send("hello");
  await t.until(t.ended(id));
  if (!WINDOWS) return void assert.equal(statSync(t.dir).mode & 0o777, 0o700);
  const icacls = (path) => execFileSync(`${process.env.SystemRoot}\\System32\\icacls.exe`, [path], { encoding: "utf8" }).split("\n").filter((l) => /:\(/.test(l));
  for (const path of [t.dir, `${t.dir}/state.json`, `${t.dir}/config.json`]) {
    const who = icacls(path.replaceAll("/", "\\"));
    assert.equal(who.length, 1, `${path}: ${who.join("")}`);
    assert.ok(who[0].includes(process.env.USERNAME), who[0]);
  }
});

test("a bridge ended for want of work comes back for the next message, with the same conversation", async () => {
  const t = await scout();
  const first = await t.send("one", { idleMs: 700 });
  await t.until(t.ended(first));
  await t.until((r) => r.status === "stopped" && !fake.terminals.length);
  const { session } = await t.look();
  const second = await t.send("two", { idleMs: 700 });
  await t.until(() => t.seen.some((e) => e.type === "end" && e.id === second));
  assert.equal(t.received().find((m) => m.method === "session/load")?.params.sessionId, session);
  assert.ok(!t.said().includes("said long ago"), "the history it replays is not shown twice");
});

test("a bridge started with other rights takes no further message", async () => {
  const t = await scout();
  const first = await t.send("one");
  await t.until(t.ended(first));
  const before = t.state().agentPid;
  await t.S.configure(t.b, { permission: "full" });
  [t.b.permission] = ["full"];
  const second = await t.send("two");
  await t.until(t.ended(second));
  assert.ok(await gone(before));
  assert.equal(fake.terminals.length, 1);
  assert.equal(fake.terminals[0].labels.rights, "claude:full");
});

test("Stop with no bridge left to ask hands back what waits, and it is never sent", async () => {
  const t = await scout();
  await t.send("tree");
  await t.until(() => existsSync(join(t.home, "child.pid")));
  const { agentPid } = t.state();
  await t.send("meanwhile");
  endTerminal(fake.terminals[0].address);
  assert.ok(await gone(agentPid));
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual(await t.D.stop(t.b, t.chat), ["meanwhile"]);
  // a cancel written for the run that is gone takes nothing back from the next one
  writeFileSync(`${t.dir}/inbox/9999999999999-z.json`, JSON.stringify({ id: "z", type: "cancel", run: "gone" }));
  const then = await t.send("and now");
  await t.until(t.ended(then));
  assert.deepEqual(t.prompts(), ["tree", "and now"]);
});

test("Close ends the chat's agent and hands back what waits", async () => {
  const t = await scout();
  await t.send("hang");
  await t.until((r) => r.status === "busy");
  const { agentPid } = t.state();
  await t.send("meanwhile");
  assert.deepEqual(await t.D.close(t.b, t.chat), ["meanwhile"]);
  assert.ok(await gone(agentPid));
  await t.until((r) => r.status === "stopped" && !fake.terminals.length);
  assert.deepEqual((await t.look()).waiting, []);
});

test("without Node.js nothing is kept to be sent later", async () => {
  const t = await scout({ node: false });
  await assert.rejects(() => t.send("hello"), /needs Node\.js/);
  assert.ok(!existsSync(`${t.dir}/inbox`) || !readdirSync(`${t.dir}/inbox`).length);
  assert.equal(fake.terminals.length, 0);
});

test("a message goes only once the agent says it runs the model asked for, every time", async () => {
  const t = await scout();
  const first = await t.send("one", { model: "zen/b" });
  await t.until(t.ended(first));
  writeFileSync(join(t.home, "stays.txt"), "x"); // from here on the agent answers, and keeps another model
  const second = await t.send("two", { model: "zen/b" });
  await t.until(() => t.seen.some((e) => e.type === "error" && e.id === second));
  assert.match(t.seen.find((e) => e.type === "error" && e.id === second).text, /model zen\/b/);
  assert.deepEqual(t.prompts(), ["one"]);
});

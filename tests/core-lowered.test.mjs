// The owner lowers a bot's mode while something of it is starting, runs, or cannot be ended. Another
// window does the lowering, so it goes through a second bot object.
import { split } from "./support/parts.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot, idle, command } from "./support/harness.mjs";
import { view } from "./ui-helpers.mjs";
import { ok, programs } from "./support/programs.mjs";
import { inProcess } from "./support/inprocess.mjs";

const test = split(3); // in parts side by side: a runner starts programs slowly

const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const put = (file, data) => { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data)); };
const state = () => join(fake.home, ".herdr", "bots-state", "scout");
const after = (argv, flag) => argv[argv.indexOf(flag) + 1];

/** A Full bot, and a machine whose hc and OpenCode record what they are asked. */
async function world(meta = {}, { status = "idle" } = {}) {
  reset();
  fake.tools = inProcess(fake, { nowait: true });
  await makeBot("scout", { first: false, permission: "full", ...meta });
  const S = await mod("bots/store.js"), W = await mod("bots/work.js"), R = await mod("bots/runs.js");
  const [b] = await S.listBots();
  const [other] = await S.listBots(); // another window's
  const runs = [], killed = [], sent = [], rules = [], prompts = [], stubborn = new Set();
  let onRun = null, rows = [];
  programs("opencode", "omp");
  fake.commands.git = () => ({ code: 1, stdout: "", stderr: "not a repository" });
  fake.commands.opencode = (args) => {
    if (args[0] !== "api") return ok("2.0.16");
    const [, method, path] = args, data = args.includes("--data") ? JSON.parse(args[args.indexOf("--data") + 1]) : undefined;
    if (method === "patch") rules.push(data.permissions);
    // A prompt is the service's from then on; an interrupt of its session stops what it has.
    if (path.endsWith("/prompt")) { prompts.push({ path, text: data.text }); rows = [...rows, { id: `msg_p${prompts.length}`, type: "user" }]; }
    if (path.endsWith("/interrupt")) for (const p of prompts) if (p.path.split("/")[3] === path.split("/")[3]) p.stopped = true;
    if (path.startsWith("/api/location")) return ok(JSON.stringify({ directory: b.home, project: { directory: b.home } }));
    if (path.startsWith("/api/agent")) return ok('{"data":[{"id":"build","permissions":[]}]}');
    if (path === "/api/session/active") return ok('{"data":{}}');
    if (/\/(inbox|message)\b/.test(path)) return ok(JSON.stringify({ data: rows }));
    if (path.startsWith("/api/shell?")) return ok('{"data":[]}');
    return ok('{"data":{}}');
  };
  fake.commands.hc = (args) => {
    if (args[0] === "run") {
      const labels = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === "--label" ? [a.split("=")] : [])));
      const run = { address: `t${runs.length + 1}`, argv: args.slice(args.indexOf("--") + 1), labels };
      runs.push(run);
      fake.terminals = [...fake.terminals, { address: run.address, state: "live", status, labels }];
      const then = onRun;
      return then ? Promise.resolve(then(run)).then(() => ok(JSON.stringify({ address: run.address }))) : ok(JSON.stringify({ address: run.address }));
    }
    if (args[0] === "kill") {
      if (stubborn.has(args[1])) return { code: 1, stdout: "", stderr: "it would not die" };
      killed.push(args[1]);
      fake.terminals = fake.terminals.filter((t) => t.address !== args[1]);
    }
    if (args[0] === "send") sent.push({ to: args.at(-2), text: args.at(-1) });
    return ok("{}");
  };
  return { S, W, R, b, other, runs, killed, sent, rules, prompts, stubborn, onRun: (f) => { onRun = f; }, rows: (x) => { rows = x; } };
}
const lower = (w) => w.S.configure(w.other, { permission: "ask" });
const live = (w) => w.runs.filter((r) => fake.terminals.some((t) => t.address === r.address));
const rightsNow = () => json(join(state(), "rights.json")).permission;
/** Nothing that runs has more than "ask". */
function holds(w, where) {
  for (const r of live(w)) {
    assert.ok(r.labels.rights.endsWith(":ask"), `${where}: ${r.labels.rights} is live`);
    if (r.argv.includes("--permission-mode")) assert.equal(after(r.argv, "--permission-mode"), "default", where);
    assert.ok(!r.argv.includes("--auto"), `${where}: --auto is live`);
  }
}

/**
 * Starts something once per host call it makes, lowering the mode right after that call, and looks
 * at what runs then. `make()`: a fresh world with `go()` (the start) and `check(w, error, where)`.
 */
async function everywhere(make) {
  let calls = 0;
  {
    const w = await make();
    fake.after = () => { calls++; };
    await w.go();
    fake.after = null;
    assert.ok(calls > 3, `${calls} calls`);
  }
  const counted = { calls, lowered: 0, refused: 0, "still going after 8 s": 0 };
  for (let k = 1; k <= calls; k++) {
    const w = await make();
    let n = 0, lowering = null;
    fake.after = async () => {
      if (++n !== k || lowering || (w.from && !w.from())) return;
      fake.after = null;
      // (It may have to wait for a file the paused start is writing: then both go on.)
      lowering = lower(w).then(() => null, (e) => e);
      let timer;
      const slow = new Promise((r) => { timer = setTimeout(() => { counted["still going after 8 s"]++; r(); }, 8000); });
      await Promise.race([lowering.then(() => clearTimeout(timer)), slow]);
    };
    const error = await w.go().then(() => null, (e) => e);
    fake.after = null;
    if (!lowering) continue;
    const refused = await lowering;
    if (refused) assert.match(refused.message, /is working|Saved/, `call ${k}: ${refused.message}`);
    if (/is working/.test(refused?.message)) { counted.refused++; continue; }
    counted.lowered++;
    assert.equal(rightsNow(), "ask", `call ${k}`);
    holds(w, `after call ${k} of ${calls}`);
    await w.check?.(w, error, `after call ${k} of ${calls}`);
  }
  console.log(JSON.stringify(counted));
}

const carrying = (runs, word) => runs.filter((r) => r.argv.some((a) => a.includes(word)));
/** Never sent twice; not lost without a word unless its terminal was ended by the lowering itself. */
function once(w, word, error, where) {
  assert.ok(carrying(live(w), word).length <= 1, `${where}: sent twice`);
  if (!carrying(w.runs, word).length) assert.ok(error, `${where}: not sent, and nothing said`);
}

test("a message: wherever the lowering falls in the start, nothing runs with the old rights", async () => {
  await everywhere(async () => {
    const w = await world();
    return { ...w, go: () => w.S.send(w.b, "hello"), check: (x, e, where) => once(x, "hello", e, where) };
  });
});

test("a scheduled run: the same", async () => {
  await everywhere(async () => {
    const w = await world();
    return { ...w, go: () => w.R.runAutomation(w.b, { name: "Daily", prompt: "tidy-up-now" }), check: (x, e, where) => once(x, "tidy-up-now", e, where) };
  });
});

/** A worker asked for, in a project that is open. */
async function withWorker(w, more = {}) {
  const project = join(fake.home, "proj").replaceAll("\\", "/");
  mkdirSync(project, { recursive: true });
  put(join(w.b.home, "workers", "1.json"), { n: 1, project: "p", title: "Fix login", spec: "fix-the-login", status: "requested", ...more });
  return { project, tick: () => w.W.tickWorkers(w.b, [{ name: "p", path: project }]), file: () => json(join(w.b.home, "workers", "1.json")) };
}

test("a new worker: the same", async () => {
  await everywhere(async () => {
    const w = await world(), k = await withWorker(w);
    return { ...w, go: k.tick, check: (x, e, where) => once(x, "fix-the-login", k.file().error, where) };
  });
});

test("a worker started again for a follow-up: the same, and the follow-up isn't lost", async () => {
  await everywhere(async () => {
    const w = await world(), k = await withWorker(w, { status: "asked", session: "s1", message: "go-on-please" });
    const folder = join(fake.home, "proj").replaceAll("\\", "/");
    put(join(w.b.home, "workers", "1.json"), { ...k.file(), folder });
    put(join(state(), "workers.json"), { 1: { folder, project: folder, own: true, session: "s1" } });
    return { ...w, go: k.tick, check: (x, e, where) => {
      assert.ok(carrying(live(x), "go-on-please").length <= 1, `${where}: sent twice`);
      if (!carrying(x.runs, "go-on-please").length) assert.equal(k.file().message, "go-on-please", `${where}: lost`);
    } };
  });
});

test("an OpenCode message: the same, and its session is left asking", async () => {
  await everywhere(async () => {
    const w = await world({ agent: "opencode" });
    return { ...w, go: () => w.S.send(w.b, "hello"), check: (x, e, where) => {
      const told = x.prompts.filter((p) => p.text.includes("hello"));
      assert.ok(told.filter((p) => !p.stopped).length <= 1, `${where}: handed over twice`);
      if (!told.length) assert.ok(e, `${where}: not sent, and nothing said`);
      if (x.rules.length && live(x).length) assert.ok(x.rules.at(-1).some((r) => r.action === "shell" && r.effect === "deny"), `${where}: the session still has Full's rules`);
    } };
  });
});

test("an agent that is typed into: nothing is typed into one started with the old rights", async () => {
  await everywhere(async () => {
    const w = await world({ agent: "omp" });
    return { ...w, go: () => w.S.send(w.b, "hello"), check: (x, e, where) => {
      const typed = x.sent.filter((s) => s.text.includes("hello"));
      assert.ok(typed.length <= 1, `${where}: typed twice`);
      for (const s of typed) assert.ok(x.runs.find((r) => r.address === s.to).labels.rights.endsWith(":ask") || x.killed.includes(s.to), `${where}: typed into ${s.to} with the old rights`);
    } };
  });
});

test("what may have read the message is not given it again, and that is said", async () => {
  const w = await world();
  // As Claude would: it writes its session down, then the mode is lowered.
  w.onRun(async (run) => {
    if (w.runs.length > 1) return;
    put(join(fake.home, ".claude", "projects", "p", `${after(run.argv, "--session-id")}.jsonl`), '{"type":"user"}\n');
    await lower(w);
  });
  const e = await w.S.send(w.b, "hello").then(() => null, (x) => x);
  assert.match(e?.message ?? "", /lowered.*may already have read your message.*not sent again/is);
  assert.equal(e.unsure, true);
  assert.equal(w.runs.length, 1);
  assert.equal(live(w).length, 0);
});

test("a run and a worker that may have read it are not started again either", async () => {
  const w = await world();
  w.onRun(async (run) => {
    put(join(fake.home, ".claude", "projects", "p", `${after(run.argv, "--session-id")}.jsonl`), '{"type":"user"}\n');
    await lower(w);
  });
  await assert.rejects(w.R.runAutomation(w.b, { name: "Daily", prompt: "tidy" }), /lowered.*not started again/is);
  assert.equal(w.runs.length, 1);
  const [row] = await w.R.results(w.b);
  assert.deepEqual([row.outcome, /lowered/.test(row.text)], ["failed", true]);

  const x = await world();
  const k = await withWorker(x);
  x.onRun(async (run) => {
    if (!run.labels.worker) return; // the bot itself, started to be told
    put(join(fake.home, ".claude", "projects", "p", `${after(run.argv, "--session-id")}.jsonl`), '{"type":"user"}\n');
    await lower(x);
  });
  await k.tick();
  assert.equal(x.runs.filter((r) => r.labels.worker).length, 1);
  assert.deepEqual([k.file().status, k.file().error], ["stopped", "Stopped: rights were lowered"]);
});

test("one that can't be ended is said, not left unsaid", async () => {
  const w = await world();
  w.onRun(async (run) => { w.stubborn.add(run.address); await lower(w).catch(() => {}); });
  await assert.rejects(w.S.send(w.b, "hello"), /lowered.*couldn.t be stopped.*close its terminal/is);
  assert.equal(w.runs.length, 1);
});

const chat = (w, address, labels) => { fake.terminals = [...fake.terminals, { address, state: "live", status: "idle", labels: { bot: "scout", ...labels } }]; };

test("Stop ends the chat's own OpenCode turn before it looks for anything else", async () => {
  const w = await world({ agent: "opencode", session: "ses_a1", permission: "ask" });
  const asked = [], was = fake.commands.opencode;
  fake.commands.opencode = (args) => { if (args[0] === "api") asked.push(`${args[1]} ${args[2]}`); return was(args); };
  await w.S.stop(w.b);
  // (Only whose session it is comes before: the id is the bot's word.)
  assert.deepEqual(asked.slice(0, 2), ["get /api/session/ses_a1", "post /api/session/ses_a1/interrupt"], asked.join("\n"));
});

test("one terminal that can't be ended leaves none untried, and those left are named", async () => {
  const w = await world({ chats: [{ id: "c1", title: "Build", session: "x" }] });
  chat(w, "t-home", { chat: "home", rights: "claude:full" });
  chat(w, "t-side", { chat: "c1", rights: "claude:full" });
  chat(w, "t-run", { run: "r1", rights: "claude:full" });
  chat(w, "t-work", { worker: "1", rights: "claude:full" });
  w.stubborn.add("t-home");
  const e = await lower(w).then(() => null, (x) => x);
  assert.deepEqual(w.killed.sort(), ["t-run", "t-side", "t-work"]);
  assert.match(e?.message ?? "", /Saved\..*Home Chat/s);
  assert.equal(rightsNow(), "ask");
  chat(w, "t-side2", { chat: "c1", rights: "claude:full" });
  w.killed.length = 0;
  await assert.rejects(w.S.restartStale(w.other), /Home Chat/);
  assert.deepEqual(w.killed, ["t-side2"]);
});

test("a new harness and a lower mode saved together: the lower mode holds", async () => {
  const w = await world();
  await w.S.configure(w.b, { agent: "omp", permission: "ask" });
  assert.deepEqual([json(join(state(), "rights.json")).agent, rightsNow()], ["omp", "ask"]);

  const x = await world();
  chat(x, "t-home", { chat: "home", rights: "claude:full" });
  x.stubborn.add("t-home");
  await assert.rejects(x.S.configure(x.other, { agent: "omp", permission: "ask" }), /stricter mode.*not the new harness/is);
  assert.deepEqual([json(join(state(), "rights.json")).agent, rightsNow()], ["claude", "ask"]);

  const y = await world();
  chat(y, "t-home", { chat: "home", rights: "claude:full" });
  y.stubborn.add("t-home");
  await assert.rejects(y.S.configure(y.other, { agent: "claude", permission: "ask" }), /Saved\./);
  assert.equal(rightsNow(), "ask");
});

test("what is compared with is the mode kept for the bot, not the object's", async () => {
  const w = await world({ permission: "edits" });
  await w.S.configure(w.b, { permission: "full" });
  chat(w, "t-work", { worker: "1", rights: "claude:full" });
  await w.S.configure(w.other, { permission: "edits" }); // the other window still thinks "edits"
  assert.deepEqual(w.killed, ["t-work"]);
});

test("a terminal that still has more rights gets no message", async () => {
  const w = await world({ permission: "ask" });
  const k = await withWorker(w, { status: "asked", session: "s1", message: "go on" });
  put(join(w.b.home, "workers", "1.json"), { ...k.file(), folder: k.project });
  put(join(state(), "workers.json"), { 1: { folder: k.project, project: k.project, own: true, session: "s1" } });
  chat(w, "t-work", { worker: "1", rights: "claude:full" });
  await k.tick();
  assert.deepEqual(w.sent, []);
  assert.equal(k.file().message, "go on");
  assert.match(k.file().error, /more rights/);
  chat(w, "t-home", { chat: "home", rights: "claude:full" });
  await assert.rejects(w.S.send(w.b, "hello"), /more rights.*not sent/is);
  assert.deepEqual(w.sent, []);
});

test("workers that are stopped say why: on the card and to the bot, and the owner is told how many first", async () => {
  const w = await world();
  const k = await withWorker(w, { status: "running", session: "s1" });
  put(join(w.b.home, "workers", "1.json"), { ...k.file(), folder: k.project });
  chat(w, "t-work", { worker: "1", rights: "claude:full" });
  assert.equal(w.S.workersToStop(w.b, "ask"), 1);
  assert.equal(w.S.workersToStop(w.b, "full"), 0);
  const told = [];
  w.onRun((run) => told.push(run.argv.join(" ")));
  await lower(w);
  assert.deepEqual([k.file().status, k.file().error], ["stopped", "Stopped: rights were lowered"]);
  assert.match(told.join("\n"), /\[Herdr worker #1 stopped\] Stopped: rights were lowered\. Its work so far is in /);
  await k.tick();
  assert.equal(k.file().status, "stopped");

  const x = await world();
  const j = await withWorker(x, { status: "running", session: "s1" });
  put(join(x.b.home, "workers", "1.json"), { ...j.file(), folder: j.project });
  chat(x, "t-work", { worker: "1", rights: "claude:full" });
  x.stubborn.add("t-work");
  await assert.rejects(lower(x), /Saved\..*worker 1/is);
  assert.equal(j.file().status, "running");
  assert.match(j.file().error, /Couldn.t stop it.*more rights/s);
});

test("the owner is asked first when workers are at work, and says yes or nothing changes", async () => {
  const { v, cx } = await view("view");
  fake.tools = inProcess(fake);
  await makeBot("scout", { first: false, permission: "full" });
  const S = await mod("bots/store.js");
  v.bots = await S.listBots(); v.sel = "scout"; v.chat = "home"; v.itemsBy.scout = []; v.workersBy.scout = []; v.purpose.scout = "";
  fake.commands.hc = (args) => { if (args[0] === "kill") fake.terminals = fake.terminals.filter((t) => t.address !== args[1]); return ok("{}"); };
  fake.terminals = ["1", "2"].map((n) => ({ address: `w${n}`, state: "live", status: "idle", labels: { bot: "scout", worker: n, rights: "claude:full" } }));
  v.configure(v.bots[0], { permission: "ask" }, cx);
  await idle();
  assert.equal(fake.log.openOverlay.at(-1).props.title, "2 workers will be stopped");
  assert.deepEqual([rightsNow(), fake.terminals.length], ["full", 2]);
  command(fake.log.openOverlay.at(-1).props.command.name.replace(/^bots\./, ""));
  for (let i = 0; i < 100 && (rightsNow() !== "ask" || fake.terminals.length); i++) await idle();
  assert.deepEqual([rightsNow(), fake.terminals.length], ["ask", 0]);
});

test("a harness switched meanwhile gets no start made for the old one", async () => {
  const w = await world();
  await w.S.configure(w.other, { agent: "omp" }); // w.b still says Claude Code
  const k = await withWorker(w);
  await k.tick();
  assert.deepEqual(w.runs.filter((r) => r.labels.worker), []);
  await assert.rejects(w.S.startAllowed({ ...w.b, agent: "claude" }, async () => ({ labels: ["bot=scout", "chat=home"], cwd: w.b.home, argv: ["claude"] })), /harness changed/);
  assert.deepEqual(w.runs.filter((r) => r.labels.chat === "home" && r.argv[0] === "claude"), []);
});

test("Restart says why a worker stopped too; a lowering leaves those that have no more than it", async () => {
  const w = await world({ permission: "ask" });
  const k = await withWorker(w, { status: "running", session: "s1" });
  put(join(w.b.home, "workers", "1.json"), { ...k.file(), folder: k.project });
  chat(w, "t-work", { worker: "1", rights: "claude:full" });
  await w.S.restartStale(w.other);
  assert.deepEqual([w.killed, k.file().status, k.file().error], [["t-work"], "stopped", "Stopped: rights were lowered"]);

  const x = await world();
  const j = await withWorker(x, { status: "running", session: "s1" });
  put(join(x.b.home, "workers", "1.json"), { ...j.file(), folder: j.project });
  chat(x, "t-work", { worker: "1", rights: "claude:ask" }); // started before the bot was given Full
  assert.equal(x.S.workersToStop(x.b, "edits"), 0);
  await x.S.configure(x.other, { permission: "edits" });
  assert.deepEqual([x.killed, j.file().status], [[], "running"]);

  const y = await world({ permission: "ask" });
  chat(y, "t-old", { worker: "1" }); // started by a version that didn't say with what
  assert.equal(y.S.workersToStop(y.b, "edits"), 0, "a raise ends nothing, so nothing is asked");
  assert.equal(y.S.workersToStop(y.b, "ask"), 0, "and no change is none");
});

// ---- choices made one after another ----

const raise = (w, to = "full") => w.S.configure(w.other, { permission: to });
/** The first `hc kill` waits to be let go: a change that takes long to end what runs. */
function slowFirstKill(w) {
  let go, held = null;
  const was = fake.commands.hc;
  const gate = new Promise((r) => { go = r; });
  fake.commands.hc = (args) => (args[0] === "kill" && !held ? (held = gate.then(() => was(args))) : was(args));
  return { go, held: () => held !== null };
}
const settle = async (what) => { for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(what()); };
const meta = () => json(join(fake.home, ".herdr", "bots", "scout", "bot.json"));
const kept = () => json(join(state(), "rights.json"));

/** `first` is still ending things when `second` is chosen and finishes. */
async function twice(first, second, { window = "other", meta: more = {} } = {}) {
  const w = await world(more);
  chat(w, "t-home", { chat: "home", rights: "claude:full" });
  const slow = slowFirstKill(w);
  const a = w.S.configure(w.b, first).then(() => null, (e) => e);
  await settle(slow.held);
  const b = await w.S.configure(window === "other" ? w.other : w.b, second).then(() => null, (e) => e);
  slow.go();
  return { w, errors: [await a, b] };
}

test("the mode chosen last stays, also when the earlier change finishes last", async () => {
  for (const window of ["other", "same"]) {
    for (const first of ["edits", "auto"]) {
      await twice({ permission: first }, { permission: "ask" }, { window });
      assert.deepEqual([kept().permission, meta().permission], ["ask", "ask"], `${first} then ask, ${window} window`);
    }
    await twice({ permission: "ask" }, { permission: "edits" }, { window });
    assert.deepEqual([kept().permission, meta().permission], ["edits", "edits"], `ask then edits, ${window} window`);
  }
});

test("a model, an effort or a harness chosen last stays too", async () => {
  await twice({ model: "opus" }, { model: "haiku" });
  assert.deepEqual([kept().model, meta().model], ["haiku", "haiku"]);
  await twice({ effort: "max" }, { effort: "low" });
  assert.equal(kept().effort, "low");
  const { w } = await twice({ agent: "omp", model: "m1" }, { agent: "codex", model: "m2" }, { meta: { chats: [{ id: "c1", title: "Build", session: "x" }] } });
  assert.deepEqual([kept().agent, kept().model, meta().agent], ["codex", "m2", "codex"], "codex was chosen last");
  assert.equal((await w.S.listBots())[0].chats.length, 1);
  await twice({ model: "opus" }, { permission: "ask" });
  assert.deepEqual([kept().model, kept().permission], ["opus", "ask"], "another setting's choice takes nothing back");
});

test("a chat added while the harness is switched is not lost", async () => {
  const w = await world({ chats: [{ id: "c1", title: "Build", session: "x" }] });
  chat(w, "t-home", { chat: "home", rights: "claude:full" });
  const slow = slowFirstKill(w);
  const a = w.S.configure(w.b, { agent: "omp" });
  await settle(slow.held);
  await w.S.addChat(w.other, "Another");
  slow.go();
  await a;
  assert.deepEqual(meta().chats.map((c) => c.title), ["Build", "Another"]);
});

// ---- lowered and raised again while something starts ----

test("lowered and raised again while a message starts: it runs, or it is said", async () => {
  for (const agent of ["claude", "omp"]) {
    const w = await world({ agent });
    w.onRun(async () => { if (w.runs.length === 1) { await lower(w); await raise(w); } });
    await w.S.send(w.b, "hello");
    const delivered = agent === "omp" ? w.sent.filter((s) => s.text.includes("hello") && !w.killed.includes(s.to)).length : carrying(live(w), "hello").length;
    assert.equal(delivered, 1, `${agent}: ${w.runs.length} starts, killed ${w.killed}`);
  }
  const x = await world();
  x.onRun(async (run) => {
    if (x.runs.length > 1) return;
    put(join(fake.home, ".claude", "projects", "p", `${after(run.argv, "--session-id")}.jsonl`), '{"type":"user"}\n');
    await lower(x);
    await raise(x);
  });
  await assert.rejects(x.S.send(x.b, "hello"), /may already have read your message.*not sent again/is);
  assert.equal(x.runs.length, 1);
});

// ---- a worker lowered before its card says it runs ----

test("a new worker that is ended says why, wherever the lowering fell", async () => {
  await everywhere(async () => {
    const w = await world(), k = await withWorker(w);
    return { ...w, go: k.tick, check: async (x, e, where) => {
      put(join(x.b.home, "workers", "1.json"), { ...k.file(), started: 0, launched: 0 });
      await k.tick(); // what a later look makes of it
      if (live(x).some((r) => r.labels.worker)) return;
      assert.deepEqual([k.file().status, k.file().error], ["stopped", "Stopped: rights were lowered"], where);
      assert.ok(!x.runs.some((r) => r.argv.some((a) => a.includes("without a final message"))), `${where}: the bot isn't told why`);
    } };
  });
});

test("a message that reaches OpenCode's server after the lowering is stopped there too", async () => {
  const w = await world({ agent: "opencode", session: "ses_a1" });
  let working = false;
  const was = fake.commands.opencode;
  fake.commands.opencode = (args) => { if (args[2] === "/api/session/ses_a1/interrupt") working = false; return was(args); };
  w.onRun(async () => {
    if (w.runs.length > 1) return;
    const listed = fake.terminals;
    fake.terminals = []; // not listed yet, else the change is refused ("is working")
    await lower(w); // ends what runs then
    fake.terminals = listed;
    working = true; // and only now does the server take the message
    w.rows([{ id: "msg_1", type: "user" }]);
  });
  await assert.rejects(w.S.send(w.b, "hello"), /may already have read your message/);
  assert.equal(working, false, "the turn goes on at the server");
  assert.ok(w.rules.at(-1).some((r) => r.action === "shell" && r.effect === "deny"));
});

// ---- a lowering waits for nothing ----

/** Another window holds the settings lock, and does not let go. */
const holdSettings = () => mkdirSync(join(fake.home, ".herdr", "bots-state", "settings-scout.lock", "by-other"), { recursive: true });

test("a lowering is written while another window holds the settings lock", async () => {
  const w = await world();
  chat(w, "t-home", { chat: "home", rights: "claude:full" });
  holdSettings();
  await lower(w);
  assert.deepEqual([kept().permission, meta().permission, w.killed], ["ask", "ask", ["t-home"]]);
});

test("an older change's late write of the mode never lands over a newer choice", async () => {
  const older = [["edits", { permission: "full" }], ["full", { permission: "edits" }], ["edits", { agent: "omp", permission: "full" }]];
  for (const [from, patch] of older) {
    await everywhere(async () => {
      const w = await world({ permission: from });
      const counted = join(state(), "choices.json");
      return { ...w, from: () => existsSync(counted), go: () => w.S.configure(w.b, patch) };
    });
  }
});

// ---- what a newer choice started is not ended by an older one ----

test("a worker started under a mode chosen since is left to run", async () => {
  const w = await world();
  chat(w, "t-home", { chat: "home", rights: "claude:full" });
  const slow = slowFirstKill(w);
  const older = w.S.configure(w.b, { permission: "ask" });
  await settle(slow.held);
  await raise(w);
  const k = await withWorker(w);
  await w.W.tickWorkers(w.other, [{ name: "p", path: k.project }]);
  chat(w, "t-new", { chat: "home", rights: "claude:full" });
  slow.go();
  await older;
  const workers = live(w).filter((r) => r.labels.worker);
  assert.deepEqual([workers.length, k.file().status, k.file().error ?? null], [1, "running", null], String(w.killed));
  assert.ok(!w.killed.includes("t-new"), String(w.killed));
  assert.equal(kept().permission, "full");
});

test("an OpenCode turn started under a mode chosen since is left to run", async () => {
  const w = await world({ agent: "opencode", session: "ses_a1" });
  let go, held = null, sent = false;
  const gate = new Promise((r) => { go = r; }), after = [], was = fake.commands.opencode;
  fake.commands.opencode = (args) => {
    const [, method, path] = args;
    if (sent && method !== "get" && args[0] === "api") after.push(`${method} ${path}`);
    if (path === "/api/session/ses_a1/interrupt" && !held) return (held = gate.then(() => was(args)));
    if (sent && path === "/api/session/active") return ok('{"data":{"ses_a1":{"type":"running"}}}');
    return was(args);
  };
  const older = w.S.configure(w.b, { permission: "edits" });
  await settle(() => held !== null);
  await lower(w);
  await w.S.send(w.b, "hello");
  sent = true;
  go();
  await older;
  assert.deepEqual([after, live(w).map((r) => r.labels.rights), kept().permission], [[], ["opencode:ask"], "ask"]);
});

// ---- a session saved over the mode ----

test("a session saved over the mode just written does not bring the old one back", async () => {
  // A chat that starts saves its session in bot.json. Where the host compares and writes in two
  // steps, one that compared before the lowering may land after it: bot.json then shows the old mode,
  // and what the bot may do is not read from there.
  const file = () => join(fake.home, ".herdr", "bots", "scout", "bot.json");
  for (const when of ["at once", "while the chats are ended"]) {
    const w = await world();
    chat(w, "t-home", { chat: "home", rights: "claude:full" });
    const stale = JSON.stringify({ ...meta(), session: "s-new" });
    let landed = false;
    const land = () => { landed = true; writeFileSync(file(), stale); };
    if (when === "at once") fake.afterWrite = (path) => { if (!landed && path.endsWith("bot.json") && meta().permission === "ask") land(); };
    else { const was = fake.commands.hc; fake.commands.hc = (args) => { if (args[0] === "kill" && !landed) land(); return was(args); }; }
    await lower(w);
    fake.afterWrite = null;
    assert.ok(landed, when);
    assert.deepEqual([rightsNow(), meta().session], ["ask", "s-new"], when);
    holds(w, when);
    await w.S.send(w.b, "hello");
    holds(w, `${when}, and a message after`);
  }
});

// An OpenCode turn runs at the server: no terminal of ours says so, and it is not "nothing to end".
test("an OpenCode turn with no terminal is asked about and ended, though another choice follows at once", async () => {
  const w = await world({ agent: "opencode", session: "ses_a1" });
  let counted = false;
  // The mode is written; then another window counts a choice of its own, and goes away.
  fake.after = () => {
    if (counted || !existsSync(join(state(), "rights.json")) || kept().permission !== "ask") return;
    counted = true;
    const file = join(state(), "choices.json"), all = json(file);
    put(file, { ...all, model: (all.model ?? 0) + 1 });
  };
  await lower(w);
  fake.after = null;
  assert.ok(counted, "the other choice was counted");
  assert.ok(w.rules.length, "its session is told to ask");
  assert.ok(fake.log.exec.some((e) => e.args.includes("/api/session/ses_a1/interrupt")), "and its turn is ended");
});

test("Restart of a worker with no label, started before the update, says it was restarted, not that rights were lowered", async () => {
  const w = await world({ permission: "ask" });
  const k = await withWorker(w, { status: "running", session: "s1" });
  put(join(w.b.home, "workers", "1.json"), { ...k.file(), folder: k.project });
  chat(w, "t-work", { worker: "1" });
  await w.S.restartStale(w.other);
  assert.deepEqual([w.killed, k.file().status, k.file().error], [["t-work"], "stopped", "Stopped: restarted by you"]);
});

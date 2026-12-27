// An OpenCode chat that is not open: its terminal only follows the turn and says nothing of what it
// waits on, so the sidebar and the notification must take that from the chat's cards.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fake, reset, mod, mount, texts, makeBot, idle } from "./support/harness.mjs";
import { ok, programs } from "./support/programs.mjs";
import { LAYOUT, term } from "./ui-helpers.mjs";

const SESSION = "ses_bot1";
const PERMIT = { id: "per_1", action: "shell", resources: ["ls"] };
const FORM = { id: "frm_1", title: "Pick", fields: [{ key: "a", type: "string", title: "Which one?", options: [{ label: "A", value: "a" }] }] };

async function sidebar({ also = [] } = {}) {
  reset({ layout: LAYOUT });
  await makeBot("scout", { first: false, agent: "opencode", session: SESSION, permission: "ask" });
  await makeBot("clerk", { first: false });
  const S = await mod("bots/store.js"), O = await mod("bots/opencode.js");
  const scout = (await S.listBots()).find((b) => b.slug === "scout");
  programs("opencode", "node", "claude");
  const now = { permissions: [], forms: [] }, asked = [];
  fake.commands.opencode = (args) => {
    if (args[0] === "session") return ok('{"messages":[]}');
    if (args[0] !== "api") return ok("2.0.16");
    const path = args[2];
    return ok(JSON.stringify({ data: path.endsWith("/permission") ? now.permissions : path.endsWith("/form") ? now.forms : { [SESSION]: {} } }));
  };
  fake.commands.hc = (args) => { if (args[0] === "get") asked.push(args.join(" ")); return ok("{}"); };
  fake.terminals = [term("scout", null, { chat: "home", turn: "1", rights: "opencode:ask" }, "t-turn"), ...also];
  const dir = O.turnDir(scout, "home");
  let written = "";
  const wrote = (type) => {
    written += `${JSON.stringify({ at: 1, type, data: { sessionID: SESSION } })}\n`;
    mkdirSync(dirname(`${dir}/events-1.jsonl`), { recursive: true });
    writeFileSync(`${dir}/events-1.jsonl`, written);
    writeFileSync(`${dir}/state.json`, JSON.stringify({ status: "up", pid: 7, file: 1, beat: Date.now() }));
  };
  wrote("session.execution.started");
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, { role: "sidebar", block: "bots" });
  await idle();
  const ticks = async (n = 4) => { for (let i = 0; i < n; i++) { await m.view.keeper.elect(); for (const ms of [500, 2000]) m.cx.tick(ms); await idle(); } };
  await ticks();
  const said = () => texts(m.draw()).join("\n");
  const told = () => fake.log.notify.filter((x) => /needs you/.test(x.title)).map((x) => x.title);
  return { ...m, now, asked, wrote, ticks, said, told };
}

for (const [kind, set, line] of [["an approval", (now) => { now.permissions = [PERMIT]; }, /Wants your approval/], ["a question", (now) => { now.forms = [FORM]; }, /Has a question/]]) {
  test(`${kind} of an OpenCode chat that isn't open: on its row, told once, gone when answered elsewhere`, async () => {
    const w = await sidebar();
    assert.doesNotMatch(w.said(), line);
    set(w.now);
    w.wrote("permission.asked");
    const drawn = w.cx.notified;
    await w.ticks(6);
    assert.match(w.said(), line);
    assert.ok(w.cx.notified > drawn, "the row is drawn again");
    assert.deepEqual(w.told(), ["Scout needs you"]);
    assert.deepEqual(w.asked, [], "nothing is asked of its terminal");
    w.now.permissions = [];
    w.now.forms = [];
    w.wrote("permission.replied");
    await w.ticks();
    assert.doesNotMatch(w.said(), line);
    assert.deepEqual(w.told(), ["Scout needs you"]);
  });
}

test("a Claude bot blocked in its terminal is said as before", async () => {
  const w = await sidebar();
  fake.terminals = [...fake.terminals, term("clerk", "blocked", { chat: "home" })];
  await w.ticks();
  assert.match(w.said(), /Wants your approval/);
  assert.deepEqual(w.told(), ["Clerk needs you"]);
  assert.ok(w.asked.some((x) => x.includes("t-clerk-home")), "its terminal is asked what it waits for");
});

test("with a turn waiting and nothing new, a look starts no program", async () => {
  const w = await sidebar();
  w.now.permissions = [PERMIT];
  w.wrote("permission.asked");
  await w.ticks(6);
  const before = fake.log.exec.filter((x) => /opencode/i.test(JSON.stringify(x))).length;
  await w.ticks(8);
  assert.equal(fake.log.exec.filter((x) => /opencode/i.test(JSON.stringify(x))).length, before);
});

// ---- the row and the chat agree, whether or not a follower is there ----

async function looked(w) {
  const S = await mod("bots/store.js"), O = await mod("bots/opencode.js"), side = await mod("bots/side.js");
  const b = w.view.bots.find((x) => x.slug === "scout");
  await O.watch(b, "home");
  await idle();
  const s = side.snapshot(w.view).of(b);
  return [S.statusOf(b, "home"), s.statusOf("home"), s.overall, S.overall(b), side.lineOf(w.view, b)[0]];
}

test("with its follower, and without a terminal while the turn goes on: working on the row and in the chat", async () => {
  const w = await sidebar();
  assert.deepEqual(await looked(w), ["working", "working", "working", "working", "Replying"]);
  fake.terminals = [];
  assert.deepEqual(await looked(w), ["working", "working", "working", "working", "Replying"]);
});

test("a turn that ended while nobody followed: the row lets go", async (t) => {
  const w = await sidebar();
  fake.terminals = [];
  const was = fake.commands.opencode;
  fake.commands.opencode = (args) => (args[2] === "/api/session/active" ? ok('{"data":{}}') : was(args));
  const real = Date.now;
  Date.now = () => real() + 20000;
  t.after(() => { Date.now = real; });
  assert.deepEqual((await looked(w)).slice(0, 4), [null, null, null, null]);
});

// ---- told at the right times ----

test("a bot already waiting when the app opens is said, once, also when another copy looks after", async () => {
  const w = await sidebar({ also: [term("clerk", "blocked", { chat: "home" })] });
  assert.deepEqual(w.told(), ["Clerk needs you"]);
  w.view.was = {}; // the copy that leads now has looked at nothing yet
  await w.ticks();
  assert.deepEqual(w.told(), ["Clerk needs you"]);
});

test("an ask already told is not told again when the chat's follower is started anew", async () => {
  const w = await sidebar(), turn = fake.terminals[0];
  w.now.permissions = [PERMIT];
  w.wrote("permission.asked");
  await w.ticks(6);
  assert.deepEqual(w.told(), ["Scout needs you"]);
  fake.terminals = [];
  await w.ticks();
  fake.terminals = [{ ...turn, address: "t-turn2" }];
  w.wrote("permission.asked");
  await w.ticks(6);
  assert.match(w.said(), /Wants your approval/);
  assert.deepEqual(w.told(), ["Scout needs you"]);
  w.now.permissions = [];
  w.wrote("permission.replied");
  await w.ticks();
  w.now.permissions = [{ ...PERMIT, id: "per_2" }];
  w.wrote("permission.asked");
  await w.ticks(6);
  assert.deepEqual(w.told(), ["Scout needs you", "Scout needs you"], "a new one is");
});

test("a bot whose bot.json can't be read has a Stop on its notice while something of it runs", async () => {
  const w = await sidebar();
  writeFileSync(`${fake.home}/.herdr/bots/clerk/bot.json`, "{ not json");
  fake.terminals = [...fake.terminals, term("clerk", "working", { chat: "home" })];
  await w.view.reload(w.cx);
  await idle();
  assert.match(w.said(), /Couldn't read the bot “clerk”/);
  assert.match(w.said(), /(^|\n)Stop(\n|$)/);
});

const titles = () => fake.log.notify.map((x) => x.title).filter((t) => /needs? you/.test(t));

test("several bots waiting when the app opens are said in one notification", async () => {
  await sidebar({ also: [term("clerk", "blocked", { chat: "home" }), term("scout", "blocked", { worker: "1" })] });
  assert.deepEqual(titles(), ["2 bots need you"]);
});

test("a worker that starts to wait is told while an ask already told still waits", async () => {
  const w = await sidebar();
  w.now.permissions = [PERMIT];
  w.wrote("permission.asked");
  await w.ticks(6);
  assert.deepEqual(titles(), ["Scout needs you"]);
  fake.terminals = [...fake.terminals, term("scout", "blocked", { worker: "1" })];
  await w.ticks();
  assert.deepEqual(titles(), ["Scout needs you", "Scout needs you"]);
});

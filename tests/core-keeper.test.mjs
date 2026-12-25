// keeper.js: what is done for every bot, shown or not, by one copy of the mod at a time: queued
// messages go out, hooks are told a window is there, and a removed chat leaves nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, mod, makeBot, createContext, idle } from "./support/harness.mjs";
import { A, S, world, asked, press, within, bash } from "./support/asks.mjs";

const K = await mod("bots/keeper.js"), Q = await mod("bots/queue.js"), D = await mod("bots/drafts.js");

const settle = async (cx) => { for (let i = 0; i < 4; i++) { await idle(); await Promise.all(cx.spawned); } if (cx.failures.length) throw cx.failures[0]; };
const alive = () => join(fake.home, ".herdr", "bots-asks", ".alive");

/** Two copies of the mod, as a layout with a sidebar and a panel has them. */
function copies(bots) {
  const clock = { t: Date.parse("2026-12-01T12:00:00Z") }, sent = [];
  const queue = () => Q.createQueue({ send: async (b, text) => { sent.push(`${b.slug}: ${text}`); }, seen: async () => 0, now: () => clock.t });
  const copy = (me, rank) => {
    const cx = createContext(), q = queue();
    const keeper = K.createKeeper({ me, rank, bots: () => bots, queue: q, now: () => clock.t });
    return { cx, keeper, q, tick: async () => { keeper.tick(cx); await settle(cx); } };
  };
  return { clock, sent, side: copy("side", 2), panel: copy("panel", 1) };
}

test("queued messages go out once, with two copies, and after either is closed", async () => {
  const w = await world(), c = copies([w.b]);
  fake.terminals = [];
  const add = (text) => c.panel.q.add(w.b, "home", text);
  const both = async () => { c.clock.t += 10000; await c.side.tick(); await c.panel.tick(); };
  await add("one");
  await add("two");
  await both();
  await both();
  assert.deepEqual(c.sent, ["scout: one", "scout: two"]);
  // The panel is closed: the sidebar goes on.
  await add("three");
  c.clock.t += 10000;
  await c.side.tick();
  // The sidebar is closed: the panel takes over, once the sidebar has been silent a while.
  await add("four");
  await c.panel.tick();
  assert.equal(c.sent.length, 3);
  c.clock.t += 10000;
  await c.panel.tick();
  assert.deepEqual(c.sent, ["scout: one", "scout: two", "scout: three", "scout: four"]);
});

test("one bot's slow start holds no other bot's queue", async () => {
  const w = await world();
  await makeBot("clerk", { first: false });
  const bots = await S.listBots();
  let open;
  const sent = [], slow = new Promise((r) => { open = r; });
  const q = Q.createQueue({ send: async (b, text) => { if (b.slug === "clerk") await slow; sent.push(b.slug); }, seen: async () => 0 });
  const keeper = K.createKeeper({ me: "one", rank: 2, bots: () => bots, queue: q }), cx = createContext();
  fake.terminals = [];
  for (const b of bots) await q.add(b, "home", "go");
  keeper.tick(cx);
  for (let i = 0; i < 50 && !sent.includes("scout"); i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(sent, ["scout"]);
  open();
  await settle(cx);
  assert.deepEqual(sent.sort(), ["clerk", "scout"]);
});

test("a request of a bot nobody looks at gets its buttons, and nothing runs while no chat is live", async () => {
  const w = await world(), c = copies([w.b]);
  rmSync(alive());
  fake.terminals = [];
  fake.log.exec.length = 0;
  c.clock.t += 60000;
  await c.side.tick();
  assert.ok(!existsSync(alive()), "no chat is live");
  // After the first look nothing more is started.
  fake.log.exec.length = 0;
  c.clock.t += 60000;
  await c.side.tick();
  await c.side.tick();
  assert.equal(fake.log.exec.length, 0);
  w.add("t1", {});
  c.clock.t += 5000;
  await c.panel.tick();
  assert.ok(!existsSync(alive()), "the panel is not the one");
  await c.side.tick();
  assert.ok(existsSync(alive()));
  // Claude's hook, run for real, now waits; the bot is opened only then.
  const h = await asked(w, "Bash", bash("ls"));
  const [ask] = await A.readAsks(w.b);
  assert.equal((await A.answer(w.b, ask, press(ask, "deny"))).ok, true);
  assert.ok(await within(h));
  // Not again within ten seconds.
  rmSync(alive());
  c.clock.t += 2000;
  await c.side.tick();
  assert.ok(!existsSync(alive()));
});

test("a chat being trusted is known to every copy, and a mark left behind runs out", () => {
  K.trusting("t1", true, 1000);
  assert.ok(K.isTrusting("t1", 2000));
  assert.ok(!K.isTrusting("t2", 2000));
  K.trusting("t1", false, 3000);
  assert.ok(!K.isTrusting("t1", 3000));
  K.trusting("t1", true, 1000);
  assert.ok(!K.isTrusting("t1", 1000 + 10 * 60000));
});

test("a removed chat or bot leaves no queue, draft or request, and a run that fails removes nothing", async () => {
  const w = await world(), drafts = D.createDrafts(), q = Q.createQueue({ send: async () => {}, seen: async () => 0 });
  await q.add(w.b, "home", "later");
  drafts.set(w.b, "home", { text: "typed", attachments: [] });
  await drafts.flush({ all: true });
  await assert.rejects(K.forget(w.b, ["home"], { queue: q, end: async () => { throw new Error("no"); } }), /no/);
  assert.equal((await drafts.load(w.b, "home")).text, "typed");
  assert.equal((await q.list(w.b, "home")).items.length, 1);
  assert.equal(K.goneAt("scout/home"), 0);
  await K.forget(w.b, ["home"], { queue: q, end: async () => {} });
  assert.equal((await drafts.load(w.b, "home")).text, "");
  assert.equal((await q.list(w.b, "home")).items.length, 0);
  assert.ok(K.goneAt("scout/home") > 0);
});

test("small pictures no draft names are removed at the start; named and new ones stay", async () => {
  const w = await world(), c = copies([w.b]), dir = join(fake.appHome, "bot-thumbs");
  mkdirSync(dir, { recursive: true });
  const id = (n) => `01234567-89ab-4cde-8f01-${String(n).padStart(12, "0")}`;
  const thumb = (n, old) => {
    const path = join(dir, `thumb-scout-${id(n)}.png`);
    writeFileSync(path, "x");
    if (old) utimesSync(path, new Date(Date.now() - 3600000), new Date(Date.now() - 3600000));
  };
  thumb(1, true);
  thumb(2, true);
  thumb(3, false);
  const drafts = D.createDrafts();
  drafts.set(w.b, "home", { text: "", attachments: [{ id: id(2), kind: "image", path: "/x.png", name: "x.png" }] });
  await drafts.flush({ all: true });
  fake.terminals = [];
  await c.side.tick();
  assert.deepEqual(readdirSync(dir).sort(), [`thumb-scout-${id(2)}.png`, `thumb-scout-${id(3)}.png`]);
});

test("a removed bot takes its queue, drafts, waiting requests and small pictures with it", async () => {
  const w = await world(), dir = join(fake.appHome, "bot-thumbs"), q = Q.createQueue({ send: async () => {}, seen: async () => 0 });
  await q.add(w.b, "home", "later");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "thumb-scout-01234567-89ab-4cde-8f01-23456789abcd.png"), "x");
  w.add("t1", {});
  const h = await asked(w, "Bash", bash("ls"));
  await K.forget(w.b, ["home"], { queue: q, all: true, end: () => S.removeBot(w.b) });
  assert.ok(!existsSync(w.b.home));
  assert.deepEqual(readdirSync(dir), []);
  assert.ok(await within(h), "its hook is let go");
  assert.ok(K.goneAt("scout/home") > 0);
});

// keeper.js: what is done for every bot, shown or not, by one copy of the mod at a time: queued
// messages go out, hooks are told a window is there, and a removed chat leaves nothing.
import { split } from "./support/parts.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, mod, makeBot, createContext, idle } from "./support/harness.mjs";
import { A, S, world, asked, press, within, bash } from "./support/asks.mjs";
import { quick } from "./support/inprocess.mjs";

const test = split(2); // in parts side by side

quick({ real: ["lock"] }); // the locks are what this file is about: theirs run for real

const K = await mod("bots/keeper.js"), Q = await mod("bots/queue.js"), D = await mod("bots/drafts.js");

// Every task the look started, and those they started. (idle() alone costs some 80 ms on Windows: its
// waits are timer periods.)
const settle = async (cx) => {
  for (let n = -1; n !== cx.spawned.length;) { n = cx.spawned.length; await Promise.all(cx.spawned); await new Promise((r) => setImmediate(r)); }
  if (cx.failures.length) throw cx.failures[0];
};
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

test("the one that leads writes nothing every mod sees while the job stays its own", async () => {
  const w = await world(), c = copies([w.b]);
  fake.terminals = [];
  await c.side.tick();
  await c.panel.tick();
  const before = fake.count.setShared ?? 0;
  for (let i = 0; i < 30; i++) {
    c.clock.t += 2000;
    await c.side.tick();
    await c.panel.tick();
  }
  assert.equal(fake.count.setShared ?? 0, before, "each write redraws every mod");
  assert.equal(c.side.keeper.leads(), true);
  assert.equal(c.panel.keeper.leads(), false);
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
  for (let i = 0; i < 600 && !sent.includes("scout"); i++) await new Promise((r) => setTimeout(r, 100));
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

test("telling the hooks a window is there starts no program, unless their folder is missing", async () => {
  const w = await world(), c = copies([w.b]);
  w.add("t1", {}); // a live chat
  await c.side.tick();
  const programs = () => fake.log.exec.filter((e) => e.args.join(" ").includes(".alive")).length;
  const beats = async () => { c.clock.t += 10000; await c.side.tick(); };
  rmSync(alive());
  fake.log.exec.length = 0;
  await beats();
  const said = readFileSync(alive(), "utf8");
  assert.match(said, /^\d+\n$/, "digits and a line end, as the hook reads them");
  assert.ok(Math.abs(Number(said) - Date.now() / 1000) < 5, "the time now");
  assert.equal(programs(), 0);
  // A host that makes no folders: the program that does is run, then.
  fake.makeParents = false;
  rmSync(join(fake.home, ".herdr", "bots-asks"), { recursive: true, force: true });
  await beats();
  assert.ok(existsSync(alive()), "made anew");
  assert.equal(programs(), 1);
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

// ---- copies that don't share a module (review 3c, M1) ----

// After an install or update the app writes gpui-kit.d.ts anew, and the sidebar's copy and the bot
// view's then run in two modules: neither sees what the other keeps in a variable.
let modules = 0;
const otherModule = () => import(new URL(`../mods/bots/keeper.js?module=${++modules}`, import.meta.url).href);

async function apart() {
  const w = await world(), clock = { t: Date.parse("2026-12-01T12:00:00Z") }, sent = [];
  const queue = () => Q.createQueue({ send: async (b, text) => { sent.push(text); }, seen: async () => 0, now: () => clock.t });
  const copy = async (me, rank) => {
    const Mine = await otherModule(), cx = createContext(), q = queue();
    const keeper = Mine.createKeeper({ me, rank, bots: () => [w.b], queue: q, now: () => clock.t });
    return { cx, keeper, q, tick: async () => { keeper.tick(cx); await settle(cx); } };
  };
  const side = await copy("side", 2), panel = await copy("panel", 1);
  /** `n` beats of two seconds; returns how many of the looks found both leading. */
  const run = async (n, ...copies) => {
    let both = 0;
    for (let i = 0; i < n; i++) {
      clock.t += 2000;
      for (const c of copies) await c.tick();
      if (side.keeper.leads() && panel.keeper.leads()) both++;
    }
    return both;
  };
  fake.terminals = [];
  return { w, clock, sent, side, panel, run };
}

test("two modules have one leader, and no steady write that redraws", async () => {
  const c = await apart();
  await c.run(2, c.panel, c.side);
  const before = fake.count.setShared ?? 0;
  assert.equal(await c.run(20, c.side, c.panel), 0, "both led");
  assert.equal(fake.count.setShared ?? 0, before);
  assert.equal(c.side.keeper.leads(), true);
  assert.equal(c.panel.keeper.leads(), false);
});

test("in two modules a sidebar that is gone is replaced within seconds, and takes the job back", async () => {
  const c = await apart();
  await c.run(3, c.side, c.panel);
  await c.run(3, c.panel);
  assert.equal(c.panel.keeper.leads(), false, "not at once: it may only be late");
  await c.run(3, c.panel);
  assert.equal(c.panel.keeper.leads(), true);
  await c.run(3, c.side, c.panel);
  assert.equal(c.side.keeper.leads(), true);
  assert.equal(c.panel.keeper.leads(), false);
});

test("a sidebar that comes takes the job from a panel, and the two never lead at once", async () => {
  const c = await apart();
  await c.run(2, c.panel);
  assert.equal(c.panel.keeper.leads(), true);
  // In either order of their looks, and with the sidebar's between two of the panel's.
  assert.equal(await c.run(4, c.side, c.panel), 0, "both led");
  assert.equal(c.side.keeper.leads(), true);
  const d = await apart();
  await d.run(2, d.panel);
  for (let i = 0; i < 8; i++) {
    d.clock.t += 1000;
    await (i % 2 ? d.panel : d.side).tick();
    assert.ok(!(d.side.keeper.leads() && d.panel.keeper.leads()), `both led, step ${i}`);
  }
  assert.equal(d.side.keeper.leads(), true);
});

test("a copy whose timers stood still does not go on believing it leads", async () => {
  const c = await apart();
  await c.run(3, c.side, c.panel);
  c.clock.t += 3600000; // the computer slept
  assert.equal(c.side.keeper.leads(), false);
  assert.equal(await c.run(3, c.panel, c.side), 0);
  assert.equal(c.side.keeper.leads(), true);
  await c.run(1, c.panel);
  assert.equal(c.panel.keeper.leads(), false);
});

// ---- what a crash left locked (review 3c, m2) ----

const stateRoot = () => join(fake.home, ".herdr", "bots-state");
/** A lock as a copy of the module `id` took it, and that module's sign of life. */
function left(name, id, beat) {
  mkdirSync(join(stateRoot(), `${name}.lock`), { recursive: true });
  mkdirSync(join(stateRoot(), `${name}.lock.by-${id}_1`));
  if (beat != null) writeFileSync(join(stateRoot(), `alive-${id}`), beat);
}

test("a lock whose holder stopped giving signs of life is taken in seconds, by one only", async () => {
  await world();
  let now = Date.now();
  const look = async () => { now += 2000; await S.alive(now); return S.locked("send-scout-home", () => "ran", { now }); };
  left("send-scout-home", "dead", "1");
  for (let i = 0; i < 4; i++) assert.equal(await look(), null, "not yet: watched for too short a time");
  assert.equal(await look(), "ran");
  assert.ok(!existsSync(join(stateRoot(), "send-scout-home.lock")), "given back");
});

test("a lock of a copy that lives, or of one nobody knows, is waited for", async () => {
  await world();
  let now = Date.now(), beat = 0;
  const look = async (name) => { now += 2000; await S.alive(now); return S.locked(name, () => "ran", { now }); };
  const take = (name) => S.locked(name, () => "ran", { now });
  left("lives", "there", "0");
  left("silent", "never-said", null);
  mkdirSync(join(stateRoot(), "old.lock"), { recursive: true }); // made by the version before
  for (let i = 0; i < 10; i++) {
    writeFileSync(join(stateRoot(), "alive-there"), String(++beat));
    now += 4000; // (longer than it takes to be judged gone, over the ten looks)
    await S.alive(now);
    assert.deepEqual(await Promise.all(["lives", "silent", "old"].map(take)), [null, null, null]);
  }
  // Left long enough, any of them goes.
  utimesSync(join(stateRoot(), "old.lock"), new Date(0), new Date(0));
  utimesSync(join(stateRoot(), "silent.lock"), new Date(0), new Date(0));
  assert.equal(await look("old"), "ran");
  assert.equal(await look("silent"), "ran");
});

test("after a sleep nobody is judged gone on what was seen before it", async () => {
  await world();
  let now = Date.now();
  const look = async () => { await S.alive(now); return S.locked("send-scout-home", () => "ran", { now }); };
  left("send-scout-home", "asleep", "1");
  now += 2000;
  assert.equal(await look(), null);
  now += 3600000;
  assert.equal(await look(), null, "it has had no time to speak yet");
});

test("a lock of a holder that still gives signs of life is not taken after 3 minutes", async () => {
  await world();
  let now = Date.now(), beat = 0;
  const look = async (name) => { now += 2000; writeFileSync(join(stateRoot(), "alive-there"), String(++beat)); await S.alive(now); return S.locked(name, () => "ran", { now }); };
  const old = (name, minutes) => { const at = new Date(Date.now() - minutes * 60000); utimesSync(join(stateRoot(), `${name}.lock`), at, at); };
  left("slow", "there", "0");
  old("slow", 4);
  for (let i = 0; i < 6; i++) assert.equal(await look("slow"), null);
  // One this module holds itself: slow, in another copy that shares its memory.
  let open;
  const held = S.locked("own", () => new Promise((r) => { open = r; }), { now });
  for (let i = 0; i < 2400 && !open; i++) await new Promise((r) => setTimeout(r, 25));
  old("own", 4);
  assert.equal(await S.locked("own", () => "ran", { now }), null);
  open();
  await held;
  // Not for ever: one that was dropped without being given back goes after a quarter of an hour.
  old("slow", 16);
  assert.equal(await look("slow"), "ran");
});

// ---- 'Continue' after a usage limit (review 3c2) ----

const limit = () => fake.shared.get("bots.limit")?.scout;
const aged = () => fake.shared.set("bots.limit", { scout: { ...limit(), sending: Date.now() - 31000 } });
/** A bot whose Home Chat stopped at its limit, which has reset, and whose terminal is idle. */
async function stopped(status = "idle") {
  const w = await world();
  fake.terminals = [{ address: "t1", state: "live", status, labels: { bot: "scout", chat: "home" } }];
  fake.shared.set("bots.limit", { scout: { chat: "home", reset: Date.now() - 1000, continued: false } });
  return w;
}

test("'Continue' is not lost when its sender dies before it went, and goes once", async () => {
  const w = await stopped(), sent = [], send = async (text) => { sent.push(text); };
  K.goOn(w.b, () => new Promise(() => {})); // the app dies while it is on its way
  await idle();
  assert.ok(!limit().continued, "nothing says it went");
  await K.goOn(w.b, send);
  assert.equal(sent.length, 0, "too soon to say it never got there");
  aged();
  await K.goOn(w.b, send);
  await K.goOn(w.b, send);
  assert.deepEqual(sent, ["[Herdr limit]\nContinue where you left off."]);
  assert.equal(limit().continued, true);
});

test("'Continue' that did reach the chat, or finds it working, is not sent again", async () => {
  const w = await stopped("working"), sent = [], send = async (text) => { sent.push(text); };
  w.b.session = "66666666-6666-4666-8666-666666666666";
  fake.shared.set("bots.limit", { scout: { ...limit(), sending: Date.now() - 31000 } });
  await K.goOn(w.b, send);
  assert.deepEqual([sent.length, limit().continued], [0, false], "busy: looked at again later");
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${w.b.session}.jsonl`), `${JSON.stringify({ type: "user", uuid: "u1", timestamp: new Date().toISOString(), message: { role: "user", content: "[Herdr time: 2026-12-25 10:00 Fri]\n[Herdr limit]\nContinue where you left off." } })}\n`);
  await K.goOn(w.b, send);
  assert.deepEqual([sent.length, limit().continued], [0, true]);
});

test("a 'Continue' that may have gone is not sent again, and one that did not is", async () => {
  const w = await stopped();
  await assert.rejects(K.goOn(w.b, async () => { throw Object.assign(new Error("late"), { unsure: true }); }));
  assert.equal(limit().continued, true);
  fake.shared.set("bots.limit", { scout: { chat: "home", reset: Date.now() - 1000 } });
  await assert.rejects(K.goOn(w.b, async () => { throw new Error("gone"); }));
  assert.deepEqual([limit().continued ?? false, limit().failed, limit().sending], [false, true, undefined]);
});

test("after a crash the queue goes on within seconds, and each message once", async () => {
  const c = await apart(), dead = "crashed";
  await c.side.q.add(c.w.b, "home", "waits");
  left("send-scout-home", dead, "1");
  const q = Q.createQueue({ seen: async () => 0, now: () => c.clock.t, send: async (b, text) => {
    const done = await S.locked("send-scout-home", () => { c.sent.push(text); return true; }, { now: c.clock.t });
    if (!done) throw Object.assign(new Error("busy"), { busy: true });
  } });
  const Mine = await otherModule(), cx = createContext();
  const keeper = Mine.createKeeper({ me: "new", rank: 2, bots: () => [c.w.b], queue: q, now: () => c.clock.t });
  for (let i = 0; i < 8; i++) { c.clock.t += 2000; keeper.tick(cx); await settle(cx); }
  assert.deepEqual(c.sent, ["waits"]);
});

test("a message a dead copy was sending is in doubt within seconds, never sent again, and the rest go on", async () => {
  const c = await apart();
  const path = join(stateRoot(), "scout", "queue-home.json");
  mkdirSync(join(stateRoot(), "scout"), { recursive: true });
  writeFileSync(path, JSON.stringify({ paused: false, sentAt: 0, items: [
    { id: "a", at: c.clock.t, text: "half sent", state: "sending", by: "crashed/x", sentAt: c.clock.t },
    { id: "b", at: c.clock.t, text: "next", state: "waiting" },
    { id: "c", at: c.clock.t, text: "after it", state: "waiting" }] }));
  writeFileSync(join(stateRoot(), "alive-crashed"), "1");
  await c.run(2, c.side);
  assert.deepEqual(c.sent, [], "it may still be on its way");
  await c.run(15, c.side);
  assert.deepEqual(c.sent, ["next", "after it"]);
  const left = (await c.side.q.list(c.w.b, "home")).items;
  assert.deepEqual(left.map((i) => [i.text, i.state]), [["half sent", "unsure"]]);
  // Only the person sends it again, and once.
  await c.side.q.resend(c.w.b, "home", "a");
  await c.run(6, c.side);
  assert.deepEqual(c.sent, ["next", "after it", "half sent"]);
  assert.deepEqual((await c.side.q.list(c.w.b, "home")).items, []);
});

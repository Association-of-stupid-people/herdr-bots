// The whole-app review's smaller findings: a message that waited for weeks, locks the version before
// can clear, a bot deleted and then used by that version, a name two bots share, and a failing sweep.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot, idle, createContext } from "./support/harness.mjs";

const S = await mod("bots/store.js"), Q = await mod("bots/queue.js"), K = await mod("bots/keeper.js");
const { exec } = await mod("bots/win.js");
const DAY = 24 * 3600000;

/** A queue with a clock of its own, on one bot. */
async function queue() {
  reset();
  await makeBot("scout", { first: false });
  const [b] = await S.listBots(), clock = { t: Date.parse("2026-12-01T12:00:00Z") }, sent = [];
  const q = Q.createQueue({ send: async (_b, text) => sent.push(text), seen: async () => 0, now: () => clock.t });
  const run = () => q.pumpAll([b], { status: () => null });
  const texts = async () => (await q.list(b, "home")).items.map((i) => i.text);
  return { b, q, clock, sent, run, texts };
}

test("a message more than a day old is not sent by itself, and holds no newer one", async () => {
  const { b, q, clock, sent, run, texts } = await queue();
  await q.add(b, "home", "three weeks old");
  clock.t += 21 * DAY;
  await run();
  assert.deepEqual(sent, []);
  await q.add(b, "home", "fresh");
  await run();
  clock.t += Q.SETTLE;
  await run();
  assert.deepEqual(sent, ["fresh"]);
  assert.deepEqual(await texts(), ["three weeks old"]);
});

test("Send sends an old message; new words make it new again", async () => {
  const { b, q, clock, sent, run } = await queue();
  const first = await q.add(b, "home", "first"), second = await q.add(b, "home", "second");
  clock.t += 2 * DAY;
  await q.sendNow(b, "home", first.id, { status: null });
  assert.deepEqual(sent, ["first"]);
  await q.edit(b, "home", second.id, "second, reworded");
  clock.t += Q.SETTLE;
  await run();
  assert.deepEqual(sent, ["first", "second, reworded"]);
});

test("one a little under a day old goes as before", async () => {
  const { b, q, clock, sent, run } = await queue();
  await q.add(b, "home", "yesterday evening");
  clock.t += DAY - 60000;
  await run();
  assert.deepEqual(sent, ["yesterday evening"]);
});

// ---- locks ----

const stateRoot = () => join(fake.home, ".herdr", "bots-state");
const lockOf = (name) => join(stateRoot(), `${name}.lock`);
const age = (path, minutes) => { const at = new Date(Date.now() - minutes * 60000); utimesSync(path, at, at); };
/** Takes `name` and keeps it, as a copy that hangs or is killed would: `give()` lets it go. */
async function hold(name) {
  let give;
  const done = S.locked(name, () => new Promise((r) => { give = r; }));
  for (let i = 0; i < 400 && !give; i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(give, `${name} was taken`);
  return { give: async () => { give("done"); return done; } };
}
// What the version before runs before it takes a lock: it clears one left for 3 minutes, if it is empty.
const before = (lock) => exec("sh", ["-c", 'find "$1" -maxdepth 0 -mmin +3 -exec rmdir {} \\; 2>/dev/null; true', "sh", lock]);

test("a lock a killed copy left is one the version before can clear", async () => {
  reset();
  await hold("send-scout-home");
  age(lockOf("send-scout-home"), 4);
  await before(lockOf("send-scout-home"));
  assert.ok(!existsSync(lockOf("send-scout-home")));
});

test("a mark left beside no lock never gets a live lock taken", async () => {
  reset();
  mkdirSync(`${lockOf("send-scout-home")}.by-dead`, { recursive: true });
  writeFileSync(join(stateRoot(), "alive-dead"), "1");
  const held = await hold("send-scout-home");
  let now = Date.now();
  for (let i = 0; i < 8; i++) {
    now += 2000;
    await S.alive(now);
    assert.equal(await S.locked("send-scout-home", () => "ran", { now }), null);
  }
  assert.equal(await held.give(), "done");
  assert.ok(!existsSync(lockOf("send-scout-home")), "given back");
});

test("a lock taken over is not given back by its late holder", async () => {
  reset();
  const first = await hold("send-scout-home");
  age(lockOf("send-scout-home"), 20);
  const second = await hold("send-scout-home");
  await first.give();
  assert.ok(existsSync(lockOf("send-scout-home")), "the second holder's");
  await second.give();
  assert.ok(!existsSync(lockOf("send-scout-home")));
});

/** One tick of a keeper of its own: it sweeps what a crash left. */
async function sweep() {
  for (const f of existsSync(stateRoot()) ? readdirSync(stateRoot()) : []) if (f.startsWith("keeper-")) rmSync(join(stateRoot(), f));
  await makeBot("scout", { first: false });
  const all = await S.listBots(), keeper = K.createKeeper({ me: `k${Math.random()}`, rank: 2, bots: () => all }), cx = createContext();
  keeper.tick(cx);
  for (let i = 0; i < 8; i++) { await idle(); await Promise.all(cx.spawned); }
}

test("the sweep clears the name an earlier build left inside a lock, and old marks", async () => {
  reset();
  const inner = join(lockOf("send-scout-home"), "by-dead"), mark = `${lockOf("item-scout-1")}.by-dead`;
  mkdirSync(inner, { recursive: true });
  mkdirSync(mark, { recursive: true });
  const fresh = join(lockOf("keys-t1"), "by-there");
  mkdirSync(fresh, { recursive: true });
  age(inner, 30); age(mark, 2 * 24 * 60);
  await sweep();
  assert.ok(!existsSync(inner), "the version before can clear the lock now");
  assert.ok(!existsSync(mark));
  assert.ok(existsSync(fresh), "one just taken is left alone");
});

// ---- deleted, then used by the version before, which knows no deletion ----

const T = await mod("bots/trash.js");
const LONG_AGO = 20 * DAY;
let worlds = 0;
/** "scout", deleted twenty days ago; every file of it is from before that. */
async function deleted() {
  reset();
  await makeBot("scout", { first: false });
  const [b] = await S.listBots(), at = Date.now() - LONG_AGO;
  const session = `77777777-7777-7777-7777-${String(++worlds).padStart(12, "0")}`; // (the store remembers where one is)
  await S.saveMeta(b, { session });
  const dir = join(fake.home, ".claude", "projects", "p"), transcript = join(dir, `${session}.jsonl`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(transcript, "{}\n");
  const touch = (path, when) => utimesSync(path, new Date(when), new Date(when));
  const files = [join(b.home, "MEMORY.md"), join(b.home, "SOUL.md"), transcript];
  for (const f of files) { if (!existsSync(f)) writeFileSync(f, "old\n"); touch(f, at - DAY); }
  await T.deleteBot(await S.readBot("scout"), at);
  const after = async () => T.sweep(await S.listBots(), { now: Date.now() });
  return { b, at, touch, transcript, after, there: () => existsSync(join(b.home, "bot.json")) };
}

test("a bot nobody used since it was deleted is put away", async () => {
  const { after, there } = await deleted();
  await after();
  assert.ok(!there());
});

test("what its agent wrote as it was being ended doesn't bring a bot back", async () => {
  const { b, at, touch, transcript, after, there } = await deleted();
  writeFileSync(join(b.home, "MEMORY.md"), "- last words\n");
  touch(join(b.home, "MEMORY.md"), at + 60000);
  touch(transcript, at + 60000);
  await after();
  assert.ok(!there());
});

for (const [what, use] of [["its memory", ({ b }) => writeFileSync(join(b.home, "MEMORY.md"), "- learned since\n")],
  ["a chat", ({ transcript }) => writeFileSync(transcript, "{}\n{}\n")]])
  test(`a bot whose ${what.split(" ").pop()} was written days after the deletion is kept, and that is said`, async () => {
    const world = await deleted();
    use(world);
    await world.after();
    assert.ok(world.there(), `${what} says it was used`);
    assert.deepEqual((await S.listBots()).map((b) => b.slug), ["scout"]);
    assert.match(JSON.stringify(fake.log.notify), /used after it was deleted/);
  });

// ---- a name two bots carry ----

test("an item handed to a name two bots carry goes to neither; the folder name says which", async () => {
  reset();
  for (const slug of ["asker", "ann", "ann-2"]) await makeBot(slug, { first: false });
  const sent = [], W = await mod("bots/work.js");
  fake.commands.hc = (args) => { sent.push(args); return { code: 0, stdout: "{}", stderr: "" }; };
  for (const b of (await S.listBots()).filter((x) => x.slug !== "asker")) await S.saveMeta(b, { name: "Ann" });
  const bots = await S.listBots(), asker = bots.find((b) => b.slug === "asker");
  const put = (path, v) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, JSON.stringify(v)); };
  put(join(asker.home, "items", "1.json"), { n: 1, title: "T1", status: "working", activity: [] });
  const items = async (slug) => (await S.listItems(bots.find((b) => b.slug === slug))).map((i) => i.title);
  put(join(asker.home, "requests", "reassign.json"), { item: 1, to: "Ann" });
  await W.processRequests(asker, bots);
  assert.deepEqual([await items("asker"), await items("ann"), await items("ann-2")], [["T1"], [], []]);
  assert.match(sent.map((a) => a.at(-1)).join("\n"), /Several bots are named "Ann".*ann-2/s);
  put(join(asker.home, "requests", "reassign.json"), { item: 1, to: "ann-2" });
  await W.processRequests(asker, bots);
  assert.deepEqual([await items("ann"), await items("ann-2")], [[], ["T1"]]);
});

// ---- a sweep that fails ----

test("a sweep that fails is tried again later, not at every tick", async () => {
  reset();
  await makeBot("scout", { first: false });
  const all = await S.listBots(), clock = { t: Date.now() };
  let tries = 0;
  const drafts = { sweep: async () => { tries++; throw new Error("the folder can't be read"); }, chats: async () => [] };
  const keeper = K.createKeeper({ me: "one", rank: 2, bots: () => all, drafts, now: () => clock.t }), cx = createContext();
  const ticks = async (n) => { for (let i = 0; i < n; i++) { clock.t += 2000; keeper.tick(cx); await idle(); await Promise.all(cx.spawned); } };
  await ticks(10);
  assert.equal(tries, 1);
  clock.t += 10 * 60000;
  await ticks(10);
  assert.equal(tries, 2);
});

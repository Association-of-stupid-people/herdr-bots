// queue.js: messages that wait, handed to store.js's send by one owner: none lost, none sent twice.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";
import * as L from "./support/lines.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

const Q = await mod("bots/queue.js");
const S = await mod("bots/store.js");

const SESSION = "55555555-5555-5555-5555-555555555555";
async function scout() {
  reset();
  await makeBot("scout", { first: false, session: SESSION });
  return (await S.listBots())[0];
}
/** A queue with a clock of its own and a send that records what it is given. */
function rig(over = {}) {
  const clock = { t: Date.parse("2026-12-01T12:00:00Z") }, sent = [], arrived = new Map();
  const world = { clock, sent, arrived, fail: null };
  world.send = async (b, text, chat, opts) => {
    if (world.fail) throw world.fail;
    sent.push({ text, chat, opts });
  };
  world.open = (more = {}) => Q.createQueue({ send: world.send, seen: async (b, chat, item) => arrived.get(item.text) ?? 0, now: () => clock.t, ...over, ...more });
  return world;
}

test("add, edit, delete, reorder and pause, kept on disk for the next copy", async () => {
  const b = await scout(), w = rig(), q = w.open();
  const one = await q.add(b, "home", "one"), two = await q.add(b, "home", "two"), three = await q.add(b, "home", "three");
  await q.edit(b, "home", two.id, "two, better");
  await q.move(b, "home", three.id, 0);
  await q.remove(b, "home", one.id);
  await q.add(b, "home", "urgent", { front: true });
  await q.stop(b, "home", async () => {});
  const after = await w.open().list(b, "home"); // a reload
  assert.deepEqual(after.items.map((i) => i.text), ["urgent", "three", "two, better"]);
  assert.equal(after.paused, true);
  assert.ok(existsSync(Q.queuePath(b, "home")));
  await assert.rejects(q.add(b, "home", "   "), /empty/);
  await assert.rejects(q.add(b, "home", "x".repeat(Q.LONGEST + 1)), /too long/);
  await q.drop(b, "home", async () => {});
  assert.equal(existsSync(Q.queuePath(b, "home")), false);
});

test("it goes only when the chat is free, one at a time, and not while paused", async () => {
  const b = await scout(), w = rig(), q = w.open();
  await q.add(b, "home", "one");
  await q.add(b, "home", "two");
  for (const status of ["working", "blocked", "starting"]) assert.equal((await q.pump(b, "home", { status })).why, "working");
  await q.stop(b, "home", async () => {});
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "paused");
  await q.resume(b, "home");
  assert.equal((await q.pump(b, "home", { status: "done" })).sent.text, "one");
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "settling"); // it may not read "working" yet
  w.clock.t += Q.SETTLE;
  assert.equal((await q.pump(b, "home", { status: null })).sent.text, "two"); // its agent isn't running: send starts it
  assert.deepEqual(w.sent, [{ text: "one", chat: "home", opts: { owner: true } }, { text: "two", chat: "home", opts: { owner: true } }]);
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "empty");
  assert.equal(Q.shouldQueue("working"), true);
  assert.equal(Q.shouldQueue("idle", { items: [] }), false);
  assert.equal(Q.shouldQueue("idle", { items: [{}] }), true);
});

test("send now goes mid-turn and past a pause, but never into an open question", async () => {
  const b = await scout(), w = rig(), q = w.open();
  await q.add(b, "home", "one");
  const two = await q.add(b, "home", "two");
  await q.stop(b, "home", async () => {});
  assert.equal((await q.sendNow(b, "home", two.id, { status: "blocked" })).why, "blocked");
  assert.equal((await q.sendNow(b, "home", two.id, { status: "working" })).sent.text, "two");
  assert.deepEqual((await q.list(b, "home")).items.map((i) => i.text), ["one"]);
});

test("what did not go stays and holds the queue; what may have gone is never sent again by itself", async () => {
  const b = await scout(), w = rig(), q = w.open();
  await q.add(b, "home", "one");
  await q.add(b, "home", "two");
  w.fail = Object.assign(new Error("Claude Code is not installed."), { name: "NotReady" });
  assert.equal((await q.pump(b, "home", { status: null })).why, "failed");
  let items = (await q.list(b, "home")).items;
  assert.deepEqual(items.map((i) => [i.state, i.error]), [["failed", "Claude Code is not installed."], ["waiting", undefined]]);
  w.fail = null;
  w.clock.t += Q.SETTLE;
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "failed"); // until the person says so
  await q.resend(b, "home", items[0].id);
  w.fail = Object.assign(new Error("busy"), { busy: true });
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "busy");
  assert.equal((await q.list(b, "home")).items[0].state, "waiting"); // another window is starting it: later
  w.clock.t += Q.SETTLE;
  w.fail = Object.assign(new Error("timed out"), { unsure: true });
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "unsure");
  w.fail = null;
  w.clock.t += 10 * Q.STALE;
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "unsure");
  assert.equal(w.sent.length, 0);
  // New words don't send it: only the person's say-so does.
  items = (await q.list(b, "home")).items;
  await q.edit(b, "home", items[0].id, "one, reworded");
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "unsure");
  await q.edit(b, "home", items[0].id, "one");
  // The session shows it after all: it leaves, and the next goes.
  w.arrived.set("one", 1);
  assert.equal((await q.pump(b, "home", { status: "idle" })).sent.text, "two");
  assert.deepEqual((await q.list(b, "home")).items, []);
});

test("a copy that died with a message marked: delivered is dropped, else the person is asked", async () => {
  const b = await scout(), w = rig();
  // Dies after the hand-over, before the removal.
  const dead = w.open({ send: async (bot, text) => { w.sent.push({ text }); w.arrived.set(text, 1); await new Promise(() => {}); } });
  await dead.add(b, "home", "one");
  dead.pump(b, "home", { status: "idle" });
  while (!w.sent.length) await new Promise((r) => setTimeout(r, 5));
  const q = w.open();
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "empty");
  assert.equal(w.sent.length, 1);
  // Dies before the hand-over.
  const dead2 = w.open({ send: () => new Promise(() => {}) });
  await dead2.add(b, "home", "two");
  dead2.pump(b, "home", { status: "idle" });
  while ((await q.list(b, "home")).items[0]?.state !== "sending") await new Promise((r) => setTimeout(r, 5));
  w.clock.t += Q.SETTLE;
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "sending"); // whoever has it may still be at it
  assert.equal(await q.remove(b, "home", (await q.list(b, "home")).items[0].id), false);
  // Nor does another go beside it: one at a time, in any window.
  const behind = await q.add(b, "home", "behind");
  assert.equal((await q.sendNow(b, "home", behind.id, { status: "idle" })).why, "sending");
  await q.remove(b, "home", behind.id);
  w.clock.t += Q.STALE + 1;
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "unsure");
  assert.equal(w.sent.length, 1);
  const [item] = (await q.list(b, "home")).items;
  assert.deepEqual(await q.resend(b, "home", item.id), { queued: true });
  assert.equal((await q.pump(b, "home", { status: "idle" })).sent.text, "two");
  // Known to be gone, it is settled at once.
  const dead3 = w.open({ me: "w3", send: () => new Promise(() => {}) });
  await dead3.add(b, "home", "three");
  w.clock.t += Q.SETTLE;
  dead3.pump(b, "home", { status: "idle" });
  while ((await q.list(b, "home")).items[0]?.state !== "sending") await new Promise((r) => setTimeout(r, 5));
  await q.reconcile(b, "home", { alive: ["another"] });
  assert.equal((await q.list(b, "home")).items[0].state, "unsure");
});

test("the session says whether a message arrived, however it was written down", () => {
  L.restart();
  const sent = "[Herdr time: 2026-12-01 10:00 Tue]\n<herdr_context>\nold news\n</herdr_context>\ndo  the thing\nnow";
  const since = 0, count = (lines) => Q.deliveries(lines.join("\n"), "do the thing\nnow", since);
  assert.equal(count([L.user(sent)]), 1);
  assert.equal(count([L.user(`<pasted_content id="1">\n${sent}\n</pasted_content id="1">`)]), 1);
  assert.equal(count([L.enqueue(sent)]), 1);
  assert.equal(count([L.enqueue(sent), L.queued(sent)]), 1); // one delivery, written both ways
  assert.equal(count([L.user(sent), L.user(sent)]), 2);
  assert.equal(count([L.user("do the thing"), L.assistant([L.text(sent)])]), 0);
  assert.equal(Q.deliveries(L.user(sent), "do the thing now", Date.now() * 2), 0); // older than the hand-over
});

test("with store.js's own send: typed once into the running agent, and known from its session", async () => {
  const b = await scout();
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${SESSION}.jsonl`);
  writeFileSync(file, "");
  const typed = [];
  fake.commands.hc = (args) => {
    if (args[0] === "send") {
      typed.push(args[3]);
      writeFileSync(file, `${JSON.stringify({ type: "user", uuid: `u${typed.length}`, timestamp: new Date().toISOString(), message: { role: "user", content: args[3] } })}\n`);
    }
    return { code: 0, stdout: "{}", stderr: "" };
  };
  fake.terminals = [{ address: "t1", state: "live", status: "idle", labels: { bot: "scout", chat: "home" } }];
  const q = Q.createQueue();
  await q.add(b, "home", "hello there");
  assert.equal((await q.pump(b, "home", { status: "idle" })).sent.text, "hello there");
  assert.equal(typed.length, 1);
  assert.match(typed[0], /^\[Herdr time: [^\]]+\]\nhello there$/);
  assert.deepEqual((await q.list(b, "home")).items, []);
  // A copy died between typing and removing: the real session file settles it.
  const item = { text: "hello there", session: SESSION, sentAt: Date.now() - 5000 };
  assert.equal(await Q.seenInSession(b, "home", item), 1);
  writeFileSync(Q.queuePath(b, "home"), JSON.stringify({ items: [{ id: "x", ...item, state: "sending", by: "gone", before: 0 }] }));
  await Q.createQueue().reconcile(b, "home");
  assert.deepEqual((await q.list(b, "home")).items, []);
  assert.equal(typed.length, 1);
});

test("a file that can't be read is set aside, not overwritten", async () => {
  const b = await scout(), q = rig().open();
  mkdirSync(S.stateDir(b), { recursive: true });
  writeFileSync(Q.queuePath(b, "home"), "{half");
  await q.add(b, "home", "new");
  const { readdirSync } = await import("node:fs");
  const bad = readdirSync(S.stateDir(b)).find((f) => f.includes(".bad-"));
  assert.equal(readFileSync(join(S.stateDir(b), bad), "utf8"), "{half");
  assert.equal((await q.list(b, "home")).items[0].text, "new");
});

// ---- second re-check ----

test("an identical message whose send died is not taken for the earlier one's late line", async () => {
  const b = await scout(), lines = [];
  const clock = { t: Date.parse("2026-12-01T10:00:00Z") };
  const put = (o) => lines.push(JSON.stringify({ timestamp: new Date(clock.t).toISOString(), ...o }));
  const content = "[Herdr time: 2026-12-01 10:00 Tue]\ncontinue";
  const landed = () => put({ type: "user", message: { role: "user", content } });
  let dies = false;
  const q = Q.createQueue({ now: () => clock.t, session: async () => "s", seen: async (bot, chat, item) => Q.deliveries(lines.join("\n"), item.text, item.sentAt - 2000),
    send: async () => { if (dies) throw Object.assign(new Error("timed out"), { unsure: true }); put({ type: "queue-operation", operation: "enqueue", content }); } });
  const first = await q.add(b, "home", "continue");
  await q.sendNow(b, "home", first.id, { status: "working" }); // waits in Claude's own queue
  clock.t += 10000; dies = true;
  await q.add(b, "home", "continue");
  assert.equal((await q.pump(b, "home", { status: "idle" })).why, "unsure");
  clock.t += 30000;
  put({ type: "queue-operation", operation: "dequeue" });
  landed(); // the first one, as its turn takes it up
  await q.reconcile(b, "home");
  assert.deepEqual((await q.list(b, "home")).items.map((i) => i.state), ["unsure"]);
  landed(); // and had the second been typed after all, its own line would show it
  await q.reconcile(b, "home");
  assert.deepEqual((await q.list(b, "home")).items, []);
  // Written as an attachment mid-turn, too.
  const since = Date.parse("2026-12-01T11:00:00Z"), at = (ms, o) => JSON.stringify({ timestamp: new Date(since + ms).toISOString(), ...o });
  const enq = { type: "queue-operation", operation: "enqueue", content }, att = { type: "attachment", attachment: { type: "queued_command", prompt: content } };
  assert.equal(Q.deliveries([at(-9000, enq), at(5000, att)].join("\n"), "continue", since), 0);
  assert.equal(Q.deliveries([at(-9000, enq), at(-5000, att), at(5000, att)].join("\n"), "continue", since), 1);
  assert.equal(Q.deliveries([at(-9000, enq), at(1000, enq), at(2000, att), at(3000, att)].join("\n"), "continue", since), 1);
});

test("Stop is one call: the queue is held before the agent is stopped, after what is on its way", async () => {
  const b = await scout(), w = rig();
  let arrive;
  const q = w.open({ me: "a", send: () => new Promise((r) => { arrive = r; }), io: undefined });
  const other = w.open({ me: "b" });
  await q.add(b, "home", "one");
  await q.add(b, "home", "two");
  assert.equal(q.pause, undefined);
  await assert.rejects(q.stop(b, "home"), /stops the agent/);
  const sending = q.pump(b, "home", { status: "idle" });
  while (!arrive) await new Promise((r) => setTimeout(r, 5));
  const order = [];
  const stopping = q.stop(b, "home", async () => {
    order.push("halt");
    assert.equal((await q.list(b, "home")).paused, true);
    w.clock.t += Q.SETTLE;
    assert.equal((await other.pump(b, "home", { status: "idle" })).why, "paused"); // a tick while it stops
  });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(order, []); // the message on its way goes first
  order.push("arrived");
  arrive();
  assert.deepEqual(await stopping, {});
  await sending;
  assert.deepEqual(order, ["arrived", "halt"]);
  // A queue that can't be held doesn't keep the agent from being stopped.
  let halted = false;
  const stuck = w.open({ io: { read: async () => null, lock: async () => null, wait: async () => {} } });
  await assert.rejects(stuck.stop(b, "home", async () => { halted = true; }), (e) => e.busy);
  assert.ok(halted);
});

test("removing a chat is one call: nothing is sent or added around it, and nothing is left", async () => {
  const b = await scout(), w = rig();
  let gone = false, arrive;
  const exists = async () => !gone;
  const q = w.open({ me: "a", exists, send: () => new Promise((r) => { arrive = r; }) }), other = w.open({ me: "b", exists });
  await assert.rejects(q.drop(b, "home"), /removes/);
  await q.add(b, "home", "one");
  await q.add(b, "home", "two");
  const sending = q.pump(b, "home", { status: "idle" });
  while (!arrive) await new Promise((r) => setTimeout(r, 5));
  let ended = false;
  const dropping = q.drop(b, "home", async () => {
    w.clock.t += Q.SETTLE;
    assert.equal((await other.pump(b, "home", { status: "idle" })).why, "paused");
    gone = true; ended = true;
  });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(ended, false); // not from under a message on its way
  arrive();
  await dropping;
  await sending;
  assert.ok(ended);
  assert.equal(existsSync(Q.queuePath(b, "home")), false);
  await assert.rejects(other.add(b, "home", "late"), /gone/);
  assert.equal(existsSync(Q.queuePath(b, "home")), false);
  // Removal that fails keeps what waits.
  gone = false;
  await other.add(b, "home", "kept");
  await assert.rejects(other.drop(b, ["home"], async () => { throw new Error("in use"); }), /in use/);
  assert.deepEqual((await other.list(b, "home")).items.map((i) => i.text), ["kept"]);
});

test("`alive` names other copies only, and pump needs the chat's status", async () => {
  const b = await scout(), w = rig(), q = w.open();
  const hung = w.open({ me: "w2", send: () => new Promise(() => {}) });
  await hung.add(b, "home", "one");
  hung.pump(b, "home", { status: "idle" });
  while ((await q.list(b, "home")).items[0]?.state !== "sending") await new Promise((r) => setTimeout(r, 5));
  await assert.rejects(q.reconcile(b, "home", { alive: [q.me] }), /other/);
  await assert.rejects(q.pump(b, "home", { status: "idle", alive: ["x", q.me] }), /other/);
  await q.reconcile(b, "home", { alive: [] }); // says nothing about who lives
  assert.equal((await q.list(b, "home")).items[0].state, "sending");
  await assert.rejects(q.pump(b, "home"), /status/);
  await assert.rejects(q.pump(b, "home", {}), /status/);
});

// ---- review 3a ----

test("F3: Stop with nothing waiting leaves no pause behind, and an emptied queue is not paused", async () => {
  const b = await scout(), w = rig(), q = w.open();
  await q.stop(b, "home", async () => {}); // Stop, with an empty queue
  await q.add(b, "home", "next");
  assert.equal((await q.list(b, "home")).paused, false);
  assert.equal((await q.pump(b, "home", { status: "idle" })).sent.text, "next");
  const one = await q.add(b, "home", "one");
  await q.stop(b, "home", async () => {});
  assert.equal((await q.list(b, "home")).paused, true);
  await q.remove(b, "home", one.id);
  assert.equal((await q.list(b, "home")).paused, false);
});

const LONG_TURN = "77777777-7777-7777-7777-777777777777"; // (store.js keeps where each session file is)
function sessionFileOf(...lines) {
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${LONG_TURN}.jsonl`), lines.map((l) => `${l}\n`).join(""));
}
const later = (ms, line) => JSON.stringify({ ...JSON.parse(line), timestamp: new Date(ms).toISOString() });

test("F7: a message is known as arrived however long the turn after it, and however long it is", async () => {
  const b = await scout();
  const at = Date.now(), text = `do this\n${"and this line too\n".repeat(3000)}end`;
  L.restart();
  const tools = Array.from({ length: 600 }, (_, i) => later(at + 1000 + i, L.result(`t${i}`, "output\n".repeat(200))));
  sessionFileOf(later(at - 60000, L.user("old talk")), later(at + 500, L.user(`[Herdr time: now]\n${text}`)), ...tools);
  assert.equal(await Q.seenInSession(b, "home", { text, session: LONG_TURN, sentAt: at }), 1);
});

test("F8: text already in the terminal's box does not hide the arrival", () => {
  L.restart();
  const sent = "[Herdr time: 2026-12-01 10:00 Tue]\ndo the thing";
  const count = (content) => Q.deliveries(L.user(content), "do the thing", 0);
  assert.equal(count(`13\n\n<pasted_content id="7">\n${sent}\n</pasted_content id="7">`), 1);
  assert.equal(count(`13${sent}`), 1);
  assert.equal(count(`13 do the thing`), 0); // without our own mark, only the exact words
});

test("F9: an old send that answers late leaves the newer claim alone", async () => {
  const b = await scout(), w = rig();
  let fail;
  const slow = w.open({ send: () => new Promise((_, no) => { fail = no; }) });
  await slow.add(b, "home", "one");
  const late = slow.pump(b, "home", { status: "idle" });
  while (!fail) await new Promise((r) => setTimeout(r, 5));
  w.clock.t += Q.STALE + 1;
  const other = w.open({ send: () => new Promise(() => {}) });
  await other.reconcile(b, "home");
  await other.resend(b, "home", (await other.list(b, "home")).items[0].id);
  other.pump(b, "home", { status: "idle" });
  while ((await other.list(b, "home")).items[0]?.by !== other.me) await new Promise((r) => setTimeout(r, 5));
  fail(Object.assign(new Error("busy"), { busy: true }));
  await late;
  const [item] = (await other.list(b, "home")).items;
  assert.deepEqual([item.state, item.by], ["sending", other.me]);
});

test("F11: a clock set back holds nothing for ever, and a damaged file is said", async () => {
  const b = await scout(), w = rig(), q = w.open();
  await q.add(b, "home", "one");
  await q.add(b, "home", "two");
  await q.pump(b, "home", { status: "idle" });
  w.clock.t -= 3600000;
  assert.equal((await q.pump(b, "home", { status: "idle" })).sent?.text, "two");
  writeFileSync(Q.queuePath(b, "home"), "{half");
  assert.equal((await q.list(b, "home")).damaged, true);
});

test("F12: nothing is sent to a bot or a chat that is gone", async () => {
  const b = await scout(), w = rig(), q = w.open();
  await q.add(b, "home", "one");
  await assert.rejects(q.add(b, "c7", "for a chat that was removed"), /gone/);
  writeFileSync(Q.queuePath(b, "c7"), JSON.stringify({ items: [{ id: "left", text: "from before it was removed", state: "waiting" }] }));
  assert.equal((await q.pump(b, "c7", { status: null })).why, "gone");
  const { rmSync } = await import("node:fs");
  rmSync(join(b.home, "bot.json"));
  assert.equal((await q.pump(b, "home", { status: null })).why, "gone");
  assert.equal(w.sent.length, 0);
});

test("the file of a queue stays small enough to be read", async () => {
  const b = await scout(), q = rig().open();
  const big = "đ".repeat(Q.LONGEST);
  await assert.rejects(async () => { for (let i = 0; i < Q.MOST; i++) await q.add(b, "home", big); }, /too much waits/i);
  assert.ok(Buffer.byteLength(readFileSync(Q.queuePath(b, "home"))) < 1024 * 1024);
});

// ---- at random: two windows, dying anywhere ----

function random(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * One run: two windows do things to one queue while either may die before or after any effect of
 * its own (a file read or written, a lock, the send), and then a last window finishes the work.
 */
async function run(seed) {
  const rnd = random(seed), pick = (list) => list[Math.floor(rnd() * list.length)];
  const files = new Map(), locks = new Map(), delivered = new Map(), bodies = new Map(); // id -> every text it had on disk
  const clock = { t: 1_000_000 }, removing = new Set(), deleted = new Set();
  const itemsOf = (raw) => JSON.parse(raw ?? '{"items":[]}').items;
  // What was ever on disk, and what left it because the person deleted it.
  const note = (before, after) => {
    const stays = new Set(itemsOf(after).map((i) => i.id));
    for (const i of itemsOf(after)) (bodies.get(i.id) ?? bodies.set(i.id, new Set()).get(i.id)).add(i.text);
    for (const i of itemsOf(before)) if (!stays.has(i.id) && i.state !== "sending" && removing.has(i.id)) deleted.add(i.id);
  };
  const b = { slug: "scout", home: "/nowhere/scout" }, log = [];
  let windows = 0;
  const tick = () => new Promise((r) => (rnd() < 0.5 ? setImmediate(r) : queueMicrotask(r)));

  function open(dies) {
    const w = { id: `w${++windows}`, dead: false, busy: 0, sending: 0 };
    w.die = () => { w.dead = true; log.push(`${w.id} dies`); };
    // Nothing of a dead window ever comes back.
    const step = async (effect) => {
      await tick();
      if (dies && rnd() < 0.004) w.die();
      if (w.dead) await new Promise(() => {});
      const out = effect();
      if (dies && rnd() < 0.004) w.die();
      if (w.dead) await new Promise(() => {});
      return out;
    };
    const io = {
      read: (path) => step(() => files.get(path) ?? null),
      write: (path, value, expected) => step(() => { assert.equal(files.get(path) ?? null, expected, `seed ${seed}: written over another's change`); note(expected, value); files.set(path, value); }),
      remove: (path) => step(() => files.delete(path)),
      async lock(name, fn) {
        if (!(await step(() => !locks.has(name) && Boolean(locks.set(name, w))))) return null;
        try { return await fn(); } finally { await step(() => locks.delete(name)); }
      },
      wait: () => step(() => {}),
    };
    const send = async (bot, value) => {
      w.sending++;
      try {
        const how = rnd();
        if (how < 0.05) await step(() => { throw Object.assign(new Error("busy"), { busy: true }); });
        if (how < 0.1) await step(() => { throw new Error("no agent"); });
        const arrive = () => { delivered.set(value, (delivered.get(value) ?? 0) + 1); log.push(`${w.id} delivers ${value}`); };
        if (how < 0.2) await step(() => { if (rnd() < 0.5) arrive(); throw Object.assign(new Error("late"), { unsure: true }); });
        await step(arrive);
      } finally { w.sending--; }
    };
    w.q = Q.createQueue({ me: w.id, io, send, session: async () => "s", exists: async () => true, seen: (bot, chat, item) => step(() => delivered.get(item.text) ?? 0), now: () => clock.t });
    return w;
  }

  let live = [open(true), open(true)];
  const pending = new Set();
  const doing = (w, promise) => {
    w.busy++;
    const p = promise.catch((e) => { if (e?.code === "ERR_ASSERTION") throw e; if (!e?.busy) throw new Error(`seed ${seed}: ${e.stack}\n${log.join("\n")}`); }).finally(() => { w.busy--; pending.delete(p); });
    pending.add(p);
  };
  const listNow = () => itemsOf(files.get(Q.queuePath(b, "home")));
  let n = 0;
  for (let i = 0; i < 120; i++) {
    for (let k = 0; k < live.length; k++) {
      if (!live[k].dead) continue;
      for (const [name, owner] of locks) if (owner === live[k] && rnd() < 0.3) locks.delete(name); // its lock goes old
      if (rnd() < 0.2) { for (const [name, owner] of locks) if (owner === live[k]) locks.delete(name); live[k] = open(true); }
    }
    const w = pick(live);
    if (!w.dead && w.busy < 2) {
      const item = pick(listNow()), what = rnd();
      if (what < 0.25 && n < 25) {
        doing(w, w.q.add(b, "home", `m${++n}`, { front: rnd() < 0.1 }));
      } else if (what < 0.55) doing(w, w.q.pump(b, "home", { status: pick(["idle", "idle", null, "done", "working"]) }));
      else if (item && what < 0.6) doing(w, w.q.sendNow(b, "home", item.id, { status: "working" }));
      else if (item && what < 0.65) { removing.add(item.id); doing(w, w.q.remove(b, "home", item.id)); }
      else if (item && what < 0.7) doing(w, w.q.edit(b, "home", item.id, `${item.text}+`));
      else if (item && what < 0.75) doing(w, w.q.move(b, "home", item.id, Math.floor(rnd() * 4)));
      else if (what < 0.78) doing(w, rnd() < 0.5 ? w.q.stop(b, "home", async () => {}) : w.q.resume(b, "home"));
      else if (item && what < 0.85 && item.state !== "waiting") doing(w, w.q.resend(b, "home", item.id));
      else if (what < 0.9) doing(w, w.q.reconcile(b, "home"));
    }
    // Time passes. (A live send is over long before a mark is taken for abandoned.)
    if (rnd() < 0.3) clock.t += Q.SETTLE;
    if (rnd() < 0.05 && live.every((x) => x.dead || !x.sending)) clock.t += Q.STALE + 1;
    for (let k = Math.floor(rnd() * 8); k > 0; k--) await tick();
  }
  // Everything the living started comes to an end; the dead stay where they were.
  for (let k = 0; k < 4000 && live.some((w) => !w.dead && w.busy); k++) {
    for (const [name, owner] of locks) if (owner.dead) locks.delete(name);
    await new Promise((r) => setImmediate(r));
  }
  assert.ok(!live.some((w) => !w.dead && w.busy), `seed ${seed}: a live window hangs\n${log.join("\n")}`);
  for (const [name, owner] of locks) { assert.ok(owner.dead, `seed ${seed}: a lock is left by a live window`); locks.delete(name); }

  // A last window, started afresh: the person says to send what is in doubt, and it all goes.
  const last = open(false);
  clock.t += Q.STALE + 1;
  await last.q.resume(b, "home");
  for (let k = 0; k < 400 && listNow().length; k++) {
    clock.t += Q.SETTLE;
    const head = listNow()[0];
    if (head.state === "unsure" || head.state === "failed") await last.q.resend(b, "home", head.id);
    else await last.q.pump(b, "home", { status: "idle" });
  }
  assert.deepEqual(listNow(), [], `seed ${seed}: the queue does not empty\n${log.join("\n")}`);

  const times = (id) => [...bodies.get(id)].reduce((sum, value) => sum + (delivered.get(value) ?? 0), 0);
  for (const id of bodies.keys()) {
    assert.ok(times(id) <= 1, `seed ${seed}: ${[...bodies.get(id)]} sent ${times(id)} times\n${log.join("\n")}`);
    if (!deleted.has(id)) assert.equal(times(id), 1, `seed ${seed}: ${[...bodies.get(id)]} is lost\n${log.join("\n")}`);
  }
  return { added: bodies.size, died: windows - 3, delivered: delivered.size };
}

test("at random, two windows that die anywhere lose nothing and send nothing twice", async (t) => {
  reset();
  const total = { added: 0, died: 0, delivered: 0 };
  const seeds = Number(process.env.HB_QUEUE_SEEDS) || 600, from = Number(process.env.HB_QUEUE_SEED) || 1;
  for (let seed = from; seed < from + seeds; seed++) {
    const r = await run(seed);
    for (const k of Object.keys(total)) total[k] += r[k];
  }
  t.diagnostic(`${seeds} runs: ${total.added} messages added, ${total.delivered} delivered, ${total.died} windows died mid-work`);
  assert.ok(total.died > seeds / 2 && total.delivered > seeds, JSON.stringify(total));
});

test("a message too long to be typed on Windows is refused when it is queued, not when its turn comes", { skip: process.platform !== "win32" }, async () => {
  const b = await scout(), q = rig().open();
  await assert.rejects(q.add(b, "home", "x".repeat(24001)), /too long/);
  await assert.rejects(q.add(b, "home", '"'.repeat(13000)), /too long/); // each quote takes two on the way
  const item = await q.add(b, "home", "x".repeat(23000));
  await assert.rejects(q.edit(b, "home", item.id, "\\".repeat(13000)), /too long/);
});

test("a doubtful message is not taken for delivered when the same words go after it", async () => {
  const b = await scout(), w = rig();
  const go = w.send;
  let typed = true;
  w.send = async (...args) => {
    if (!typed) throw Object.assign(new Error("slow"), { unsure: true });
    await go(...args);
    w.arrived.set("continue", (w.arrived.get("continue") ?? 0) + 1); // the session shows it
  };
  const q = w.open();
  await q.add(b, "home", "continue");
  const second = await q.add(b, "home", "continue");
  typed = false;
  assert.equal((await q.sendNow(b, "home", second.id, { status: "working" })).why, "unsure");
  typed = true;
  w.clock.t += Q.SETTLE;
  assert.equal((await q.pump(b, "home", { status: "idle" })).sent.text, "continue"); // the first goes
  w.clock.t += Q.SETTLE;
  await q.pump(b, "home", { status: "idle" });
  await q.reconcile(b, "home");
  assert.deepEqual((await q.list(b, "home")).items.map((i) => [i.id, i.state]), [[second.id, "unsure"]]); // the person decides
  assert.equal(w.sent.length, 1);
  w.arrived.set("continue", 2); // it did arrive after all
  await q.reconcile(b, "home");
  assert.deepEqual((await q.list(b, "home")).items, []);
});

test("the chats that have a queue can be listed", async () => {
  const b = await scout(), w = rig(), q = w.open({ exists: async () => true });
  assert.deepEqual(await q.chats(b), []);
  await q.add(b, "home", "one");
  await q.add(b, "c1", "two");
  assert.deepEqual((await q.chats(b)).sort(), ["c1", "home"]);
  assert.deepEqual([await Q.waits(b, "c1"), await Q.waits(b, "c9")], [true, false]);
  await q.remove(b, "c1", (await q.list(b, "c1")).items[0].id);
  assert.equal(await Q.waits(b, "c1"), false);
  writeFileSync(Q.queuePath(b, "c1"), "{half");
  assert.equal(await Q.waits(b, "c1"), true); // what can't be read may hold something
});

test("words typed over a queued message outlive the app, and the old ones don't go meanwhile", async () => {
  const b = await scout(), w = rig(), q = w.open();
  const item = await q.add(b, "home", "old words");
  await q.hold(b, "home", item.id, true);
  await q.keep(b, "home", item.id, "new words");
  w.clock.t += 3 * Q.HOLD; // the app was closed, and is open again much later
  const again = w.open();
  assert.equal((await again.pump(b, "home", { status: "idle" })).why, "held");
  assert.deepEqual(await again.pumpAll([b], { status: () => "idle" }), []);
  assert.equal((await again.list(b, "home")).items[0].typed, "new words");
  await again.edit(b, "home", item.id, "new words");
  assert.equal((await again.list(b, "home")).items[0].typed, undefined);
  await again.pump(b, "home", { status: "idle" });
  assert.deepEqual(w.sent.map((s) => s.text), ["new words"]);
  // Put away without saving: the old words go as before.
  const other = await again.add(b, "home", "second");
  await again.hold(b, "home", other.id, true);
  await again.keep(b, "home", other.id, "half");
  await again.hold(b, "home", other.id, false);
  assert.equal((await again.list(b, "home")).items[0].typed, undefined);
});

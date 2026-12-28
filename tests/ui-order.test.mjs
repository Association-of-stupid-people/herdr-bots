// Replies on screen while the owner queues messages, follows up at once, presses Stop and reads come
// late, in a chat and in a room: at every step each reply is there at most once, in the order asked,
// and, once shown, stays. (A reply cut off and never saved is no reply: it may go when the next one is
// answered, and must not stay under it.)
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { fake, reset, mod, mount, texts } from "./support/harness.mjs";
import { env, LAYOUT, bot, term, idle } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

/** A seeded random, so a failure can be run again. */
const dice = (seed) => () => ((seed = (Math.imul(seed, 48271) >>> 0) % 2147483647 || 1) / 2147483647);
// Time passes only when told, so a seed gives the same run on a slow machine as on a fast one.
const clock = () => {
  const real = Date.now, base = real();
  let on = 0;
  Date.now = () => base + on;
  return { pass: (ms) => { on += ms; }, end: () => { Date.now = real; } };
};

async function setUp(room) {
  reset({ layout: LAYOUT });
  env.state = null;
  const T = await mod("bots/stream.js"), S = await mod("bots/store.js"), G = await mod("bots/groups.js");
  const b = bot("scout", { session: "s-home", ...(room ? { rooms: [{ id: "g-r1", title: "R", session: "s-room" }] } : {}) });
  const { default: Bots } = await mod("bots/main.js");
  fake.props = { role: "view" };
  const m = await mount(Bots, { role: "view" });
  await idle();
  const v = m.view;
  v.bots = [b]; v.itemsBy.scout = []; v.workersBy.scout = []; v.purpose.scout = "";
  v.sel = "scout"; v.chat = "home";
  const chat = room ? G.roomChat({ id: "r1" }) : "home";
  if (room) {
    const g = { id: "r1", name: "R", members: ["scout"], reply: { kind: "all" }, stopped: {} };
    v.groups = [g]; v.group = g; v.room = "r1"; v.roomAt.loadedKey = "room:r1"; v.roomItems = []; v.roomTurns = [];
  } else v.loadedKey = v.chatKey(b);
  const draw = () => { fake.props = { role: "view" }; return texts(m.draw()).join("\n"); };
  const status = (s) => { fake.terminals = [term("scout", s, room ? { chat } : {})]; };
  const { dir } = T.filesOf(b, chat);
  mkdirSync(dir, { recursive: true });
  return { T, S, v, b, chat, draw, status, dir };
}

/**
 * One run. Claude answers one asking at a time: its line goes to the session, its reply is written
 * line by line (the hook's files), saved, then the next. What the view has read, what is in flight and
 * what the room has posted lag behind by as much as the dice say.
 */
async function run(seed, room) {
  const c = clock(), roll = dice(seed), chance = (p) => roll() < p;
  const s = await setUp(room), { T, v, b, chat } = s;
  const session = []; // the session file, as items
  const asked = []; // { n, text, at, state: "queued" | "writing" | "done" | "cut", line, lines, saved, posted }
  let now = null, seen = 0, reply = 0;
  const reading = () => (room ? v.roomSaid("scout").since : null) != null;
  // The app reads the conversation every 1.5 s while the chat works or a message waits, and when its
  // status changes: late by up to 4 s here.
  // Now and then a look takes long (a busy machine, a view left for a while): seconds pass in it.
  const slow = dice(seed + 1);
  const stall = () => { if (slow() < 0.05) c.pass(Math.floor(slow() * 9000)); };
  const poll = async () => {
    if (!room && Date.now() - readAt > 4000) load();
    if (room && posting && Date.now() - taken > 2000) tick(); // the post is written right after the turn comes off
    const busy = fake.terminals.length ? v && ["working", "starting", "blocked"].includes(s.S.statusOf(b, chat)) : false;
    if (room) { const { said, since } = v.roomSaid("scout"); await T.poll(b, chat, said, { busy: busy || since != null, room: { since } }); }
    else await T.poll(b, chat, v.items, { busy });
    stall();
  };
  const owner = () => {
    const n = asked.length + 1, a = { n, text: `QUESTION-${n}.`, at: Date.now(), state: "queued", lines: 1 + Math.floor(roll() * 4), written: 0 };
    asked.push(a);
    if (room) {
      v.roomItems = [...v.roomItems, { id: `post-${n}`, author: "owner", text: a.text, at: a.at }];
      v.roomTurns = [...v.roomTurns, { bot: "scout", at: a.at, root: n }];
    } else v.pending = [...v.pending, { text: a.text, at: a.at, sent: a.at, seen: new Set() }];
  };
  const hook = (a, index, final) => {
    writeFileSync(`${s.dir}/p${a.n}.${index}`, JSON.stringify({ transcript_path: `${fake.home}/none.jsonl`, turn_id: "t", message_id: `m${a.n}`, index, final, delta: `ANSWER-${a.n}-line-${index}.\n` }) + "\n");
    writeFileSync(`${s.dir}/head`, `p${a.n}\n`);
  };
  const full = (a, lines = a.written) => Array.from({ length: lines }, (_, i) => `ANSWER-${a.n}-line-${i}.`).join("\n");
  // Claude's next step.
  const claude = () => {
    if (!now) {
      now = asked.find((a) => a.state === "queued");
      if (!now) { s.status("idle"); return; }
      now.state = "writing";
      s.status("working");
      session.push({ id: `u${now.n}`, kind: "user", text: now.text, at: Date.now(), prompt: `p${now.n}` });
      return;
    }
    s.status("working");
    hook(now, now.written, now.written === now.lines - 1);
    now.written++;
    if (now.written === now.lines) {
      session.push({ id: `a${now.n}-0`, kind: "text", text: full(now), at: Date.now() });
      now.state = "done";
      now = null;
      s.status("idle");
    }
  };
  // Stop (or Escape): Claude saves what it had said, or nothing at all.
  const stop = () => {
    if (!now || !now.written) return;
    const saves = chance(0.5);
    if (saves) session.push({ id: `a${now.n}-0`, kind: "text", text: full(now), at: Date.now() });
    session.push({ id: `i${now.n}`, kind: "note", text: "Interrupted", at: Date.now() });
    now.state = saves ? "done" : "cut";
    now = null;
    s.status("idle");
  };
  // What the view reads next: all of the session at this moment, and its sent messages with it.
  let readAt = 0;
  const load = () => {
    readAt = Date.now();
    v.items = [...session];
    v.pending = v.pending.filter((p) => !session.some((i) => i.kind === "user" && i.text === p.text));
  };
  // The room's tick: a finished turn comes off the list, and a moment later its reply is in the room.
  let posting = null, taken = 0;
  const tick = () => {
    if (posting) {
      const a = posting;
      posting = null;
      if (a.state === "done") v.roomItems = [...v.roomItems, { id: `bot-${a.n}`, author: { bot: "scout", name: "Scout" }, text: full(a), at: Date.now(), root: a.n }];
      else v.roomItems = [...v.roomItems, { id: `line-${a.n}`, author: { bot: "scout", name: "Scout" }, text: "Stopped", line: true, at: Date.now(), root: a.n }];
      a.posted = true;
      return;
    }
    const first = v.roomTurns[0];
    if (!first) return;
    const a = asked[first.root - 1];
    // (The room waits for a bot to be idle, at least 8 s after the asking.)
    if ((a.state === "done" || a.state === "cut") && Date.now() - first.at >= 8000 && !now) { v.roomTurns = v.roomTurns.slice(1); posting = a; taken = Date.now(); }
  };

  const shown = new Set(), steps = [];
  const check = (step) => {
    const screen = s.draw();
    const where = [];
    for (const a of asked) {
      const mark = `ANSWER-${a.n}-line-0.`, count = screen.split(mark).length - 1;
      const say = (what) => `seed ${seed} ${room ? "room" : "chat"}, step ${step} (${steps.slice(-8).join(" ")}): reply ${a.n} ${what}\n${screen.split("\n").filter((l) => /QUESTION|ANSWER|Working|Stopped/.test(l)).join("\n")}`;
      assert.ok(count <= 1, say(`is on screen ${count} times`));
      if (count) { shown.add(a.n); where.push([a.n, screen.indexOf(mark)]); }
      const later = asked.some((x) => x.n > a.n && x.state === "done" && (room ? x.posted : v.items.some((i) => i.id === `a${x.n}-0`)));
      if (shown.has(a.n) && a.state !== "cut") assert.ok(count === 1, say("was shown and is gone"));
      if (a.state === "cut" && later) assert.equal(count, 0, say("was cut off, a later one is answered, and it still shows"));
    }
    const order = [...where].sort((x, y) => x[1] - y[1]).map((x) => x[0]);
    assert.deepEqual(order, where.map((x) => x[0]), `seed ${seed} step ${step} (${steps.slice(-8).join(" ")}): order ${order}\n${screen.split("\n").filter((l) => /QUESTION|ANSWER/.test(l)).join("\n")}`);
    // A reply to a chat's message is not above its own question.
    for (const [n, i] of where) {
      const q = screen.indexOf(`QUESTION-${n}.`);
      if (q >= 0 && !room) assert.ok(q < i, `seed ${seed} step ${step} (${steps.slice(-8).join(" ")}): reply ${n} is above its question\n${screen.split("\n").filter((l) => /QUESTION|ANSWER/.test(l)).join("\n")}`);
    }
  };
  try {
    s.status("idle");
    owner();
    await poll();
    for (let step = 0; step < 90; step++) {
      const r = roll();
      const what = r < 0.08 && asked.length < 5 ? "ask" : r < 0.12 ? "stop" : r < 0.42 ? "claude" : r < 0.62 ? (room ? "tick" : "load") : r < 0.65 ? "wait" : "poll";
      steps.push(what);
      if (what === "ask") owner();
      else if (what === "stop") stop();
      else if (what === "claude") claude();
      else if (what === "load") load();
      else if (what === "tick") tick();
      // Time passes with nothing new, the chat still shown: looked at all the while.
      else if (what === "wait") for (let n = 6 + Math.floor(roll() * 10); n > 0; n--) { c.pass(500); await poll(); check(step); }
      // The view's timer runs far oftener than anything else happens.
      c.pass(150 + Math.floor(roll() * 500));
      await poll();
      check(step);
    }
    // All of it ends: every reply that was saved is there, once.
    for (let i = 0; i < 200; i++) { if (now || asked.some((a) => a.state === "queued")) claude(); if (room) tick(); else load(); c.pass(700); await poll(); check(`end ${i}`); }
    const screen = s.draw();
    for (const a of asked) assert.equal(screen.split(`ANSWER-${a.n}-line-0.`).length - 1, a.state === "cut" ? 0 : 1, `seed ${seed}: reply ${a.n} (${a.state}) at the end`);
    seen += shown.size;
    reply += asked.length;
  } finally {
    c.end();
    await s.T.clear(b);
  }
  return { seen, reply };
}

for (const room of [false, true]) {
  test(`random ${room ? "room" : "chat"}: queued messages, follow-ups, Stop and late reads never double, reorder or lose a reply`, async () => {
    let total = 0;
    for (let seed = 1; seed <= Number(process.env.ORDER_RUNS || 15); seed++) total += (await run(seed * 7919, room)).seen;
    assert.ok(total > 15, `${total} replies were watched`);
  });
}

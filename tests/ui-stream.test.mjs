// A reply while it is being written, as the views draw it: after the conversation, never beside the
// saved message, without pulling a reader who is up in it, and at no cost while nothing is written.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod, walk, fire, byId } from "./support/harness.mjs";
import { view, bot, term, idle } from "./ui-helpers.mjs";
import { said, line, sessions, wrote, shown, tick, textOf, times, live, sessionReads } from "./ui-stream-helpers.mjs";

/** The markdown rows of the conversation, in order, with how the row holding each is styled. */
const messages = (el) => walk(el).filter((e) => e.$kids.some((k) => k?.$tag === "markdown"))
  .map((e) => ({ text: e.$kids.find((k) => k?.$tag === "markdown").$args[1], style: JSON.stringify(e.$calls.filter(([n]) => n !== "child")) }));

test("a reply being written is drawn after the conversation, and the saved message takes its place", async () => {
  const m = await shown("ada");
  const { v, cx, b } = m;
  await tick(m);
  await wrote(b, "home", 0, "Rivers run\n");
  let el = await tick(m);
  assert.equal(times(el, "Rivers run"), 1);
  assert.ok(textOf(el).indexOf("the question") < textOf(el).indexOf("Rivers run"), "after what was said before");
  const writing = messages(el).at(-1);
  await wrote(b, "home", 1, "downhill.", { final: true });
  el = await tick(m);
  assert.equal(times(el, "Rivers run\ndownhill."), 1);
  // Saved: one of it, in a row drawn the same way, so nothing moves.
  said.get("s-ada").push(line("ada-2", "assistant", "Rivers run\ndownhill."));
  v.loadChat(cx); await idle();
  el = m.draw();
  assert.equal(times(el, "Rivers run"), 1);
  assert.equal(messages(el).at(-1).style, writing.style);
});

test("a reader at the end goes with the reply; one up in the chat stays and is told", async () => {
  const m = await shown("bea");
  const { v, cx, b, draw } = m, h = v.at.handle;
  h.view = 400; h.content = 2000; h.y = 1600;
  draw(); v.quick(cx);
  await tick(m);
  let n = h.scrolled.length;
  await wrote(b, "home", 0, "first\n");
  await tick(m);
  assert.equal(h.scrolled.length, n + 1, "taken along");
  fire(byId(draw(), "chat-rows-bea-home"), "on_scroll_wheel", { delta: { x: 0, y: 1300 } }, cx);
  h.y = 300; v.quick(cx);
  n = h.scrolled.length;
  await wrote(b, "home", 1, "second\n");
  const el = await tick(m);
  assert.equal(h.scrolled.length, n, "left where they are");
  assert.match(textOf(el), /Latest ↓/);
});

test("nothing is read for an idle chat, and nothing is drawn again when nothing new was written", async () => {
  const m = await shown("cid", "idle");
  const reads = () => fake.count.readTextFile ?? 0;
  await idle();
  let was = reads(), drawn = m.cx.notified;
  for (let i = 0; i < 5; i++) await tick(m);
  assert.deepEqual([reads(), m.cx.notified], [was, drawn]);
  fake.terminals = [term("cid", "working", { chat: "home" })];
  await wrote(m.b, "home", 0, "words\n");
  await tick(m);
  was = reads(); drawn = m.cx.notified;
  for (let i = 0; i < 5; i++) await tick(m);
  assert.equal(m.cx.notified, drawn);
  assert.ok(reads() > was, "still looked for");
});

test("nothing is previewed before the conversation it would follow is read", async () => {
  const m = await shown("dot");
  await wrote(m.b, "home", 0, "early words\n");
  await tick(m);
  m.v.loadedKey = null;
  assert.equal(times(m.draw(), "early words"), 0);
});

test("in a room, what a bot is writing shows where its message will stand, until it is posted", async () => {
  const m = await view("view");
  const { v, cx } = m;
  sessions();
  const G = await mod("bots/groups.js");
  const b = bot("eve");
  const group = { id: "g1", name: "Crew", members: ["eve"], reply: { kind: "all" } };
  v.bots = [b]; v.groups = [group]; v.listed = true; v.size = 1400;
  v.sel = "eve"; v.room = "g1"; v.group = group;
  v.roomItems = [{ id: "q", author: "owner", text: "who knows rivers?", at: Date.now() - 2000 }];
  v.roomTurns = [{ bot: "eve", root: "q", at: Date.now() - 1000 }];
  v.roomAt.loadedKey = "room:g1";
  fake.terminals = [term("eve", "working", { chat: G.roomChat(group) })];
  await wrote(b, G.roomChat(group), 0, "I do.\n", { final: true });
  cx.tick(200); await idle();
  cx.tick(200); await idle();
  let el = m.draw();
  assert.equal(times(el, "I do."), 0, "finished before anyone looked: it is posted when the turn ends");
  await wrote(b, G.roomChat(group), 1, "Mostly the long ones.\n", { message: "m2", index: 0 });
  el = await tick(m);
  assert.equal(times(el, "Mostly the long ones."), 1);
  assert.ok(textOf(el).indexOf("who knows rivers?") < textOf(el).indexOf("Mostly the long ones."));
  v.roomItems = [...v.roomItems, { id: "a", author: { bot: "eve", name: "Eve" }, text: "Mostly the long ones.", at: Date.now(), root: "q" }];
  assert.equal(times(m.draw(), "Mostly the long ones."), 1, "posted and still in the turns: once");
});

test("a write is read at once after a quiet second, then at most once a second, and as the turn ends", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("fay");
  const { v, cx } = m;
  const watch = () => fake.watchers.find((w) => w.path.includes(".claude/projects/") || w.path.includes(".claude\\projects\\"));
  const reads = () => fake.log.exec.filter((x) => String(x.args[1]).includes("api-request")).length;
  const look = async (ms) => { t.mock.timers.tick(ms); v.quick(cx); await idle(); }; // no 1.5 s timer runs
  await look(0);
  assert.ok(watch(), "watched");
  const write = async (text, name = "s-fay") => {
    said.get("s-fay").push(line(`fay-${said.get("s-fay").length + 1}`, "assistant", text));
    const w = watch();
    fake.watchers = fake.watchers.filter((x) => x !== w);
    w.done([`${w.path}/${name}.jsonl`]);
    await idle();
  };
  await look(1500);
  let before = reads();
  await write("a first step");
  assert.equal(reads() - before, 1, "at once, with nothing but the watch");
  assert.equal(times(m.draw(), "a first step"), 1);
  // Writes go on: nothing more within the second, then one read with all of them.
  for (const text of ["and a second", "and a third"]) { await look(300); await write(text); }
  assert.equal(reads() - before, 1);
  await look(500);
  assert.equal(reads() - before, 2, "the last writes are read when the second is up");
  assert.equal(times(m.draw(), "and a third"), 1);
  // Ten writes a second for three seconds: a read a second.
  before = reads();
  for (let i = 0; i < 30; i++) { await look(100); await write(`step ${i}`); }
  assert.ok(reads() - before >= 2 && reads() - before <= 3, `${reads() - before} reads`);
  // Another chat's file in the same folder reads nothing.
  await look(1500);
  before = reads();
  await write("not this chat's", "another");
  await look(1500);
  assert.equal(reads(), before);
  // The turn ends just after a read: read again at once, and watched a little longer, for a late write.
  await write("nearly there");
  before = reads();
  said.get("s-fay").push(line("fay-end", "assistant", "THE-END"));
  fake.terminals = [term("fay", "idle", { chat: "home" })];
  await look(100);
  assert.equal(reads() - before, 1);
  assert.equal(times(m.draw(), "THE-END"), 1);
  assert.ok(watch(), "still watched");
  await look(6000); await look(100); await look(100);
  assert.equal(v.followed, null, "the reply is there: watched no more");
});

test("a read the session file asked for draws only when the conversation changed", async () => {
  const m = await shown("kim");
  const { v, cx } = m;
  await idle();
  let drawn = 0;
  const notify = cx.notify;
  cx.notify = () => { drawn++; return notify.call(cx); };
  v.loadChat(cx, true); await idle();
  assert.equal(drawn, 0, "nothing new");
  said.get("s-kim").push(line("kim-2", "assistant", "A new step."));
  v.loadChat(cx, true); await idle();
  assert.equal(drawn, 1);
  v.drewAt = 0; // not drawn for a while: the time it has worked moves on
  v.loadChat(cx); await idle();
  assert.equal(drawn, 2, "the regular read still draws while it works");
  m.draw();
  v.loadChat(cx); await idle();
  assert.equal(drawn, 2, "but not right after a draw, with nothing new");
});

test("an idle chat's session folder is not watched", async () => {
  const m = await shown("gus", "idle");
  m.v.quick(m.cx); await idle();
  assert.equal(fake.watchers.filter((w) => w.path.includes("projects")).length, 0);
});

// ---- one asking, one place (review 2b, S1 to S4) ----

/** A saved user line of the asking `prompt`. */
const asking = (id, text, prompt, at = new Date().toISOString()) => JSON.stringify({ type: "user", uuid: id, promptId: prompt, timestamp: at, message: { content: text } });
const where = (el, ...marks) => { const all = textOf(el); return marks.map((m) => [m, all.indexOf(m)]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1]).map(([m]) => m).join(" < "); };
/** Lets `ms` pass while the chat stays shown. */
async function pass(t, m, ms) { for (let left = ms; left > 0; left -= 500) { t.mock.timers.tick(500); await tick(m); } }

test("a reply being written stays above a message sent after it was asked", async () => {
  const m = await shown("fay");
  const { v, cx, b } = m;
  said.set("s-fay", [asking("fay-1", "QUESTION-A", "p1")]);
  v.loadChat(cx); await idle();
  await tick(m);
  await wrote(b, "home", 0, "REPLY-TO-A\n");
  let el = await tick(m);
  v.pending = [{ text: "QUEUED-B", at: Date.now(), sent: Date.now(), seen: new Set(["fay-1"]) }];
  el = m.draw();
  assert.equal(where(el, "QUESTION-A", "REPLY-TO-A", "QUEUED-B"), "QUESTION-A < REPLY-TO-A < QUEUED-B");
  // Before A's question is read, too: the reply was being written when B was sent.
  v.items = []; v.pending = [{ text: "QUEUED-B", at: Date.now() + 1000, sent: 0, seen: new Set() }];
  assert.equal(where(m.draw(), "REPLY-TO-A", "QUEUED-B"), "REPLY-TO-A < QUEUED-B");
  // The answer to a message not yet read stands under it.
  v.pending = [{ text: "QUEUED-B", at: Date.now() - 60000, sent: Date.now(), seen: new Set() }];
  assert.equal(where(m.draw(), "REPLY-TO-A", "QUEUED-B"), "QUEUED-B < REPLY-TO-A");
});

test("a cut-off reply that was never saved stands at its asking, and goes when the next one is answered", async () => {
  const m = await shown("gil");
  const { v, cx, b } = m;
  said.set("s-gil", [asking("gil-1", "QUESTION-A", "p1")]);
  v.loadChat(cx); await idle();
  await tick(m);
  await wrote(b, "home", 0, "HALF-OF-A\n");
  await tick(m);
  // Stopped with nothing saved; B is sent and read.
  await new Promise((r) => setTimeout(r, 5));
  said.get("s-gil").push(asking("gil-2", "QUESTION-B", "p2"));
  v.loadChat(cx); await idle();
  let el = await tick(m);
  assert.equal(where(el, "QUESTION-A", "HALF-OF-A", "QUESTION-B"), "QUESTION-A < HALF-OF-A < QUESTION-B", "not under the later question");
  await wrote(b, "home", 0, "ANSWER-B\n", { prompt: "p2", message: "m2" });
  el = await tick(m);
  assert.equal(where(el, "QUESTION-A", "HALF-OF-A", "QUESTION-B", "ANSWER-B"), "QUESTION-A < QUESTION-B < ANSWER-B");
});

test("in a room, a posted reply is not previewed again under a follow-up, a long one cut to its end included", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("hal");
  const { v, b } = m;
  const chat = "g-r1", g = { id: "r1", name: "Pair", members: ["hal"], reply: { kind: "mentions" }, stopped: {} };
  v.groups = [g]; v.group = g; v.room = "r1"; v.roomAt.loadedKey = "room:r1"; v.roomItems = [];
  v.roomTurns = [{ bot: "hal", at: Date.now(), root: 1 }];
  fake.terminals = [term("hal", "working", { chat })];
  const long = `START ${"x".repeat(17000)} THE-END`;
  await tick(m);
  await wrote(b, chat, 0, long, { final: true });
  await pass(t, m, 500);
  assert.equal(times(m.draw(), "THE-END"), 1);
  v.roomItems = [{ id: "a1", author: { bot: "hal", name: "Hal" }, text: long.slice(-16000), at: Date.now(), root: 1 }];
  assert.equal(times(m.draw(), "THE-END"), 1, "posted, cut to its end: not twice");
  v.roomItems.push({ id: "q2", author: "owner", text: "again", at: Date.now() });
  v.roomTurns = [{ bot: "hal", at: Date.now() + 100, root: 2 }];
  await pass(t, m, 2000);
  assert.equal(times(m.draw(), "THE-END"), 1, "not again under the follow-up");
});

test("in a room, a quick reply stays until it is posted", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("ivy");
  const { v, b } = m;
  const chat = "g-r2", g = { id: "r2", name: "Pair", members: ["ivy"], reply: { kind: "mentions" }, stopped: {} };
  v.groups = [g]; v.group = g; v.room = "r2"; v.roomAt.loadedKey = "room:r2"; v.roomItems = [{ id: "q1", author: "owner", text: "quick?", at: Date.now() }];
  v.roomTurns = [{ bot: "ivy", at: Date.now(), root: 1 }];
  fake.terminals = [term("ivy", "working", { chat })];
  await tick(m);
  await wrote(b, chat, 0, "QUICK-ANSWER", { final: true });
  await pass(t, m, 500);
  fake.terminals = [term("ivy", "idle", { chat })];
  // The room posts 8 s after the asking at the soonest; then the turn is off the list before the post is there.
  for (let s = 0; s < 9; s++) { await pass(t, m, 1000); assert.equal(times(m.draw(), "QUICK-ANSWER"), 1, `after ${s + 2} s`); }
  v.roomTurns = [];
  await pass(t, m, 2000);
  assert.equal(times(m.draw(), "QUICK-ANSWER"), 1, "between its turn and its post");
  v.roomItems = [...v.roomItems, { id: "a1", author: { bot: "ivy", name: "Ivy" }, text: "QUICK-ANSWER", at: Date.now(), root: 1 }];
  await pass(t, m, 1000);
  assert.equal(times(m.draw(), "QUICK-ANSWER"), 1);
});

test("a read the host interrupted is made again at the next look, not in thirty seconds", async () => {
  const m = await shown("jo");
  const { v, cx } = m;
  v.parsing = false;
  v.loadChat(cx); await idle();
  assert.equal(v.parsing, true, "the read itself says when its output is in hand");
  said.get("s-jo").push(line("jo-2", "assistant", "LATE-ANSWER"));
  // As an interrupted read leaves it: begun, its output in hand, never finished.
  v.loading = Date.now(); v.parsing = true;
  v.slow(cx); await idle();
  assert.equal(times(m.draw(), "LATE-ANSWER"), 1);
  // One still waiting for its program is left alone.
  said.get("s-jo").push(line("jo-3", "assistant", "LATER-STILL"));
  v.loading = Date.now(); v.parsing = false;
  fake.terminals = [term("jo", "working", { chat: "home" })];
  v.slow(cx); await idle();
  assert.equal(times(m.draw(), "LATER-STILL"), 0);
});

test("the clock is not drawn again right after the view was", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("lee");
  const { v, cx } = m;
  const look = async (ms) => { t.mock.timers.tick(ms); v.quick(cx); await idle(); };
  const write = async () => {
    const w = fake.watchers.find((x) => x.path.includes(".claude"));
    fake.watchers = fake.watchers.filter((x) => x !== w);
    w.done([`${w.path}/s-lee.jsonl`]);
    await idle();
  };
  await look(0); await look(1500);
  said.get("s-lee").push(line("lee-2", "assistant", "a step"));
  await write(); m.draw(); // as the host does after the read asked for it
  let drawn = 0;
  const notify = cx.notify;
  cx.notify = () => { drawn++; return notify.call(cx); };
  const clock = async (ms) => { await look(ms); drawn = 0; v.slow(cx); await idle(); return drawn; };
  assert.equal(await clock(300), 0, "drawn 300 ms ago");
  await look(1200);
  await write(); // a write with nothing new in it: read, not drawn
  assert.equal(await clock(100), 1, "not drawn for a while: the time it has worked moves on");
});

// ---- after the turn ----

/** `shown` turned into a room of that one bot, at work on a post. */
async function inRoom(slug) {
  const m = await shown(slug);
  const { v, b } = m;
  const chat = `g-r-${slug}`, g = { id: `r-${slug}`, name: "Pair", members: [slug], reply: { kind: "mentions" }, stopped: {} };
  v.groups = [g]; v.group = g; v.room = g.id; v.roomAt.loadedKey = `room:${g.id}`;
  v.roomItems = [{ id: "q1", author: "owner", text: "go", at: Date.now() }];
  v.roomTurns = [{ bot: slug, at: Date.now(), root: 1 }];
  fake.terminals = [term(slug, "working", { chat })];
  const post = (text, more = {}) => ({ id: `a${v.roomItems.length}`, author: { bot: slug, name: b.name }, text, at: Date.now(), root: 1, ...more });
  return { ...m, chat, post, madeUp: true };
}

for (const [how, head] of [["stopped", "Stopped."], ["asked again", "Got another message while working."]]) {
  test(`in a room, a turn ${how} shows its words in one place at every moment`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const slug = how === "stopped" ? "cut" : "more", m = await inRoom(slug);
    const { v, b, chat, post } = m;
    await live(t, m, 1000);
    await wrote(b, chat, 0, "FIRST-LINE\n> a quote of its own\n");
    await live(t, m, 500);
    await wrote(b, chat, 1, "HALF-A-LI", { index: 1 });
    await live(t, m, 1000);
    const once = (when) => () => assert.equal(times(m.draw(), "FIRST-LINE"), 1, when);
    once("as it is written")();
    fake.terminals = [term(slug, "idle", { chat })];
    await live(t, m, 3000, once("interrupted"));
    v.roomTurns = [];
    await live(t, m, 1000, once("off the list, not posted yet"));
    // As groups.js posts it: what was saved, quoted, which may be less than was shown.
    v.roomItems = [...v.roomItems, post(`${head} Before that it had said:\n\n> FIRST-LINE\n> > a quote of its own`, { partial: true })];
    once("posted, at once")();
    await live(t, m, 12000, once("and after"));
    // What it writes next is shown again.
    v.roomTurns = [{ bot: slug, at: Date.now(), root: 2 }];
    fake.terminals = [term(slug, "working", { chat })];
    await live(t, m, 500);
    await wrote(b, chat, 0, "NEXT-ANSWER\n", { prompt: "p2", message: "m2" });
    await live(t, m, 1000);
    assert.equal(times(m.draw(), "NEXT-ANSWER"), 1);
    assert.equal(times(m.draw(), "FIRST-LINE"), 1);
  });
}

test("in a room, what is written for two posts does not read as one message", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await inRoom("duo");
  const { v, b, chat } = m;
  await live(t, m, 1000);
  await wrote(b, chat, 0, "ONE-ANSWER\n", { final: true });
  await live(t, m, 500);
  v.roomTurns.push({ bot: "duo", at: Date.now(), root: 2 });
  await wrote(b, chat, 0, "TWO-ANSWER\n", { prompt: "p2", message: "m2" });
  await live(t, m, 1000);
  const shownNow = textOf(m.draw());
  const between = shownNow.slice(shownNow.indexOf("ONE-ANSWER"), shownNow.indexOf("TWO-ANSWER"));
  assert.ok(between.includes(b.name), `a head of its own before the second: ${JSON.stringify(between)}`);
});

// ---- the cost of it ----

test("a reply being written is drawn about once a second, its last words soon after they come", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("fast");
  const { cx, b } = m;
  await live(t, m, 2000);
  let drawn = 0;
  const notify = cx.notify;
  cx.notify = () => { drawn++; m.draw(); return notify.call(cx); };
  for (let i = 0; i < 25; i++) { await wrote(b, "home", i, `line ${i}\n`, { index: i }); await live(t, m, 200, null, 200); }
  assert.ok(drawn >= 4 && drawn <= 9, `${drawn} draws in 5 s of writing`);
  await live(t, m, 1200, null, 200);
  assert.equal(times(m.draw(), "line 24"), 1);
  // Finished, with no new words: nothing to draw.
  drawn = 0;
  await wrote(b, "home", 25, "", { index: 25, final: true });
  await live(t, m, 1000, null, 200);
  assert.ok(drawn <= 1, `${drawn} draws for nothing new (only the clock)`);
});

test("a reader at the end is taken there again once the new lines are laid out", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("tall");
  const { v, b } = m;
  await live(t, m, 2000);
  const handle = v.at.handle;
  handle.view = 400; handle.content = 1000; handle.y = 600;
  await live(t, m, 200, null, 100);
  await wrote(b, "home", 0, "new lines\n");
  await live(t, m, 200, null, 100);
  m.draw(); // the scroll asked for here is worked out before the new lines have their height
  const asked = handle.scrolled.length;
  handle.content = 1100;
  await live(t, m, 300, null, 100);
  assert.ok(handle.scrolled.length > asked, "asked again");
  // Up in the chat, nobody is moved.
  fire(byId(m.draw(), "chat-rows-tall-home"), "on_scroll_wheel", { delta: { x: 0, y: 500 } }, m.cx);
  handle.y = 100;
  await live(t, m, 500, null, 100);
  const was = handle.scrolled.length;
  handle.content = 1300;
  await live(t, m, 1000, null, 100);
  assert.equal(handle.scrolled.length, was);
});

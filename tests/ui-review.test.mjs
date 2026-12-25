import test from "node:test";
import assert from "node:assert/strict";
import { fake, texts, walk, byId, fire } from "./support/harness.mjs";
import { view, bot, term, env, idle, type } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

async function shown(role = "view") {
  const m = await view(role);
  const { v } = m;
  v.bots = [bot("scout"), bot("clerk")];
  for (const b of v.bots) { v.itemsBy[b.slug] = []; v.workersBy[b.slug] = []; v.purpose[b.slug] = ""; }
  v.sel = "scout"; v.chat = "home";
  return m;
}
const later = (ms, fn) => { const real = Date.now; Date.now = () => real() + ms; try { return fn(); } finally { Date.now = real; } };

test("a message is not handed back before the conversation was read again", async () => {
  const { v, cx } = await shown();
  v.pending = [{ text: "answered long ago", at: Date.now() - 90000, sent: Date.now() - 90000, seen: new Set() }];
  v.pick("clerk", cx);
  v.pick("scout", cx);
  v.settleSent(v.bot, "idle", cx);
  assert.equal(v.msg.value(), "", "not judged on an unread conversation");
  assert.equal(v.pending.length, 1);
  await idle();
  v.settleSent(v.bot, "idle", cx);
  await idle();
  assert.equal(v.msg.value(), "answered long ago", "the read didn't show it either");
});

test("Try again never sends while the first send is unresolved", async () => {
  const { v, cx, draw } = await shown();
  fake.terminals = []; // not running: the message starts it (to a starting one it would be queued)
  let runs = 0;
  const held = [], wait = (ms) => new Promise((r) => setTimeout(r, ms)); // idle() would wait for the held command
  fake.commands.hc = () => { runs++; return new Promise((r) => held.push(r)); };
  type(v, cx, "hello");
  await idle();
  v.sendMsg(cx);
  for (let i = 0; i < 1200 && !runs; i++) await wait(50); // a slow machine takes its time to get there
  await wait(200);
  const first = runs;
  assert.ok(first > 0);
  fake.terminals = [term("scout", undefined)];
  v.startingAt = { "t-scout-home": Date.now() - 60000 };
  const button = byId(draw(), "retry-t-scout-home");
  v.retryStart(v.bot, cx, "t-scout-home");
  await wait(1500); // long enough for a second send to show on a slow machine
  const after = runs;
  fake.commands.hc = () => ({ code: 0, stdout: "", stderr: "" });
  for (const r of held) r({ code: 0, stdout: "", stderr: "" });
  await idle();
  assert.equal(after, first);
  assert.ok(!button, "no button meanwhile");
});

test("Try again from before the terminal appeared leaves that terminal alone", async () => {
  const { v, cx } = await shown();
  fake.terminals = [term("scout", undefined)];
  let runs = 0;
  fake.commands.hc = () => { runs++; return { code: 0, stdout: "", stderr: "" }; };
  v.retryStart(v.bot, cx, null);
  await idle();
  assert.equal(runs, 0);
});

test("signed out of Claude Code matters only when something needs it", async () => {
  const { v, draw } = await shown("sidebar");
  env.state = { missing: [], signedIn: false, tools: { claude: { key: "claude", required: false, ok: true } } };
  v.bots = [bot("scout", { agent: "opencode" })];
  assert.doesNotMatch(texts(draw()).join("\n"), /signed in/);
  v.bots = [bot("scout")];
  assert.match(texts(draw()).join("\n"), /signed in/);
});

test("back over the list with no button held ends the drag", async () => {
  const { v, cx } = await shown("sidebar");
  const press = () => { const key = v.entries()[0].key; v.dragDown(key, { position: { y: 0 } }); v.dragMove({ position: { y: 100 }, pressed_button: "left" }, cx); };
  press();
  v.dragHover(false, cx); v.dragHover(true, cx);
  v.dragMove({ position: { y: 120 } }, cx);
  assert.equal(v.drag, null);
  press();
  v.dragHover(false, cx); v.dragHover(true, cx);
  v.dragMove({ position: { y: 120 }, pressed_button: "left" }, cx);
  assert.ok(v.drag?.active, "still held: still dragging");
});

test("two failures taking turns are each notified once", async () => {
  const { v } = await shown("sidebar");
  for (let i = 0; i < 3; i++) { v.note = "one"; v.note = "two"; }
  assert.equal(fake.log.notify.length, 2);
  later(11 * 60000, () => { v.note = "one"; });
  assert.equal(fake.log.notify.length, 3, "said again much later");
});

test("upkeep that lost its turn goes no further", async () => {
  const { v, cx } = await shown();
  const seen = [];
  let mine = true;
  v.continueLimited = async (b) => { seen.push(b.slug); mine = false; };
  await v.keepGoing(cx, { mine: () => mine });
  assert.deepEqual(seen, ["scout"]);
});

test("Needs you is paged too", async () => {
  const { v, cx, draw } = await shown();
  v.side = "home"; v.size = 1400;
  v.itemsBy.scout = Array.from({ length: 80 }, (_, n) => ({ n, title: `Ask ${n}`, status: "needs_you", mtime: n, asks: [], links: [], activity: [], labels: [] }));
  let el = draw();
  const count = () => texts(el).filter((x) => /^Ask \d+$/.test(x)).length;
  assert.equal(count(), 20);
  fire(byId(el, "more-needs_you"), "on_click", {}, cx);
  el = draw();
  assert.equal(count(), 40);
});

test("the card buttons and the folder watch set no timer from inside a task", async () => {
  const { v, cx } = await shown();
  // Both ways to the clipboard answer here: sh, and on Windows PowerShell.
  fake.commands.sh = fake.commands["powershell.exe"] = () => ({ code: 0, stdout: "", stderr: "" });
  const timers = cx.timers.length;
  v.copySetup("git", "apt install git", cx);
  await idle();
  assert.equal(v.setup.copied, "git");
  assert.equal(cx.timers.length, timers);
  later(3000, () => cx.tick(2000));
  assert.equal(v.setup.copied, null);
});

test("moving from a picture into its card does not empty it", async () => {
  const { v, cx, draw } = await shown("sidebar");
  v.bots = [bot("a"), bot("b"), bot("c")];
  for (const b of v.bots) { v.itemsBy[b.slug] = []; v.workersBy[b.slug] = []; v.purpose[b.slug] = ""; }
  const cards = (el) => ["a", "b", "c"].filter((s) => byId(el, `card-home-${s}`));
  fire(byId(draw(), "side-a"), "on_hover", true, cx);
  let el = draw();
  fire(byId(el, "side-b"), "on_hover", true, cx); // crossed on the way to the card
  el = draw();
  assert.deepEqual(cards(el), ["a", "b"]);
  fire(byId(el, "hovercard-a"), "on_hover", true, cx); // arrived in it
  assert.ok(later(5000, () => cards(draw())).includes("a"));
  fire(byId(draw(), "side-c"), "on_hover", true, cx);
  assert.deepEqual(later(5000, () => cards(draw())), ["c"], "the others are let go after a moment");
});

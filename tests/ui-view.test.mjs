import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod, texts, walk, byId, fire } from "./support/harness.mjs";
import { view, bot, term, never, idle, type } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

/** The bot view with two bots, "scout" shown. */
async function shown() {
  const m = await view("view");
  const { v } = m;
  v.bots = [bot("scout"), bot("clerk")];
  for (const b of v.bots) { v.itemsBy[b.slug] = []; v.workersBy[b.slug] = []; v.purpose[b.slug] = ""; }
  v.sel = "scout"; v.chat = "home";
  return m;
}

test("upkeep never overlaps itself, and a hung one gives way", async () => {
  const { v, cx } = await shown();
  let runs = 0;
  fake.shared.set("layout", "main-bots"); // a view leads where no sidebar copy does
  v.keepGoing = () => { runs++; return never(); };
  v.upkeep(cx); v.upkeep(cx);
  await idle();
  assert.equal(runs, 1);
  v.flights.upkeep.at -= 11 * 60000;
  v.upkeep(cx);
  await idle();
  assert.equal(runs, 2);
});

test("a watch that fails is started again", async () => {
  const { v, cx } = await shown();
  fake.watchers = { push() { throw new Error("folder gone"); }, filter: () => [] };
  v.watch(cx);
  await idle();
  assert.match(v.note, /watch your bots folder/);
  fake.watchers = [];
  const real = Date.now;
  Date.now = () => real() + 6000;
  try { cx.tick(2000); } finally { Date.now = real; }
  await idle();
  assert.equal(fake.watchers.length, 1);
});

test("asking to reload during a read gets one more read, not two at once", async () => {
  const { v, cx } = await shown();
  let runs = 0, now = 0, most = 0, release;
  v.reloadOnce = async () => { runs++; most = Math.max(most, ++now); await new Promise((r) => { release = r; }); now--; };
  const a = v.reload(cx), b = v.reload(cx), c = v.reload(cx);
  release(); await idle(); release();
  await Promise.all([a, b, c]);
  assert.equal(runs, 2);
  assert.equal(most, 1);
});

test("picking a bot leaves Home's row counts an object", async () => {
  const { v, cx } = await shown();
  v.pick("clerk", cx);
  assert.deepEqual(v.more, {});
  v.tab("memory", cx);
  assert.equal(typeof v.more, "object");
  v.confirm(v.bot, "Sure?", "", "deleteyes");
  assert.equal(typeof v.more, "object");
  await idle();
});

test("what was typed stays with its bot and chat", async () => {
  const { v, cx } = await shown();
  type(v, cx, "for scout");
  v.pick("clerk", cx);
  assert.equal(v.msg.value(), "");
  type(v, cx, "for clerk");
  v.pick("scout", cx);
  assert.equal(v.msg.value(), "for scout");
  v.selectChat("side", cx);
  assert.equal(v.msg.value(), "");
  await idle();
});

test("a send that fails after switching bots goes back to the bot it was for", async () => {
  const { v, cx } = await shown();
  fake.commands.hc = () => ({ code: 1, stdout: "", stderr: "nope" });
  fake.terminals = [term("scout", "idle")];
  type(v, cx, "hello scout");
  await idle();
  v.sendMsg(cx);
  v.pick("clerk", cx);
  await idle();
  assert.equal(v.msg.value(), "");
  assert.match(v.note, /Couldn't send/);
  v.pick("scout", cx);
  assert.equal(v.msg.value(), "hello scout");
  await idle();
});

const sent = (text, ago = 0) => ({ text, at: Date.now() - ago, sent: Date.now() - ago, seen: new Set() });

test("a sent message is matched despite spacing, and never stays for ever", async () => {
  const { v, cx } = await shown();
  v.pending = [sent("do  this\n now")];
  v.seeSent([{ id: "u1", kind: "user", text: "do this now", at: Date.now() }]);
  assert.equal(v.pending.length, 0);

  // Shown differently: the bubble goes a little later.
  v.pending = [sent("look", 1000)];
  const other = [{ id: "u2", kind: "user", text: "[Image] look", at: Date.now() }];
  v.seeSent(other);
  assert.equal(v.pending.length, 1);
  v.pending[0].arrived -= 11000;
  v.seeSent(other);
  assert.equal(v.pending.length, 0);

  // An idle agent that never shows it: the text comes back with a reason.
  v.pending = [sent("lost words", 61000)];
  v.settleSent(v.bot, "idle", cx);
  assert.equal(v.pending.length, 0);
  await idle();
  assert.equal(v.msg.value(), "lost words");
  assert.match(v.note, /back in the box/);

  // Still being sent: not handed back just because no terminal is there yet.
  v.msg.set_value("");
  v.pending = [{ ...sent("starting up", 10000), sent: 0 }];
  v.goneAt = Date.now() - 5000;
  v.settleSent(v.bot, null, cx);
  assert.equal(v.pending.length, 1);
});

test("an agent that is long in starting gets a card to open or retry it", async () => {
  const { v, draw } = await shown();
  fake.terminals = [term("scout", undefined)];
  v.startingAt = { "t-scout-home": Date.now() - 60000 };
  const el = draw();
  assert.match(texts(el).join("\n"), /taking long to start/);
  assert.ok(byId(el, "retry-t-scout-home"));
  assert.ok(byId(el, "peek-t-scout-home"));
});

test("a long conversation draws only its newest part", async () => {
  const { v, cx, draw } = await shown();
  v.items = Array.from({ length: 400 }, (_, n) => ({ id: `i${n}`, kind: "user", text: `message ${n}`, at: 1000 + n }));
  let el = draw();
  const drawn = () => texts(el).filter((x) => x.startsWith("message ")).length;
  assert.equal(drawn(), 60);
  const list = v.derived.all;
  draw();
  assert.equal(v.derived.all, list, "worked out once for the same conversation");
  fire(byId(el, "chat-earlier"), "on_click", {}, cx);
  el = draw();
  assert.equal(drawn(), 120);
});

test("another bot's needs-you mark is left alone by a view out of sight", async () => {
  const { v, cx } = await shown();
  fake.shared.set("bots.view", false);
  fake.shared.set("bots.ask", { slug: "clerk", n: 1 });
  v.slow(cx);
  assert.deepEqual(fake.shared.get("bots.ask"), { slug: "clerk", n: 1 });
  fake.shared.set("bots.view", true);
  v.slow(cx);
  assert.equal(fake.shared.get("bots.ask"), null);
  await idle();
});

test("an error line goes away by itself; the sidebar says it once", async () => {
  const { v } = await view("sidebar");
  v.note = "broke"; v.note = "broke";
  assert.equal(fake.log.notify.length, 1);
  v.noteAt -= 31000;
  assert.equal(v.note, null);
});

test("a second press while the first is at work does nothing", async () => {
  const { v, cx } = await shown();
  let runs = 0;
  v.act(cx, () => { runs++; return never(); }, "k");
  v.act(cx, () => { runs++; return never(); }, "k");
  await idle();
  assert.equal(runs, 1);
});

test("Copied is said only when the clipboard took it", async () => {
  const { v, cx } = await shown();
  fake.commands.sh = () => ({ code: 1, stdout: "", stderr: "no clipboard" });
  v.copySetup("git", "apt install git", cx);
  await idle();
  assert.notEqual(v.setup.copied, "git");
  assert.equal(fake.log.notify.length, 1);
});

test("a file or link that can't be opened is said", async () => {
  await shown();
  fake.commands.open = fake.commands.sh = () => ({ code: 127, stdout: "", stderr: "no xdg-open" });
  const { openPath } = await mod("bots/ui.js");
  await openPath("/nowhere");
  assert.equal(fake.log.notify.at(-1).title, "Couldn't open it");
});

test("links with Windows paths open as they are", async () => {
  await shown();
  const { linkTarget } = await mod("bots/home.js");
  const b = { home: "C:/Users/x/.herdr/bots/scout" };
  for (const l of ["C:\\work\\a.txt", "C:/work/a.txt", "\\\\server\\share\\a", "/tmp/a", "https://example.com"]) assert.equal(linkTarget(b, l), l);
  assert.equal(linkTarget(b, "notes/a.md"), `${b.home}/notes/a.md`);
});

test("a Home section that can't be drawn leaves the others", async () => {
  const { v, draw } = await shown();
  v.side = "home"; v.size = 1400;
  v.workers = [{ n: 1, title: "Job", status: "finished" }];
  v.autos = [{ enabled: false, get file() { throw new Error("odd automation"); } }];
  const shownText = texts(draw()).join("\n");
  assert.match(shownText, /draw the automations/);
  assert.match(shownText, /Job/);
});

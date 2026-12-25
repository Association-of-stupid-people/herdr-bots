// A reply saved after its chat turned idle: the preview stays until the saved message is there, and the
// session file goes on being read for it, at a bounded rhythm.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod } from "./support/harness.mjs";
import { term, idle } from "./ui-helpers.mjs";
import { said, line, wrote, shown, textOf, times, live, sessionReads } from "./ui-stream-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

/** The watch on the session's folder says its file was written, if anything watches it. */
const written = async (name) => {
  const w = fake.watchers.find((x) => x.path.includes(".claude"));
  if (!w) return;
  fake.watchers = fake.watchers.filter((x) => x !== w);
  w.done([`${w.path}/${name}.jsonl`]);
  await idle();
};

// The session file can be written after the status has turned idle: by how much is not known.
for (const [n, delay] of [0.1, 0.3, 1, 3, 10, 40].entries()) for (const watched of [false, true]) {
  test(`a reply saved ${delay} s after idle is on screen all the while${watched ? "" : " (the watch misses it)"}`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const slug = `late${n}${watched ? "w" : ""}`, m = await shown(slug);
    await live(t, m, 1000);
    await wrote(m.b, "home", 0, "THE-ANSWER\n", { final: true });
    await live(t, m, 1000);
    assert.equal(times(m.draw(), "THE-ANSWER"), 1, "its preview");
    fake.terminals = [term(slug, "idle", { chat: "home" })];
    const once = (when) => () => assert.equal(times(m.draw(), "THE-ANSWER"), 1, when);
    await live(t, m, delay * 1000, once("until it is saved"), Math.max(100, Math.min(2000, delay * 250)));
    said.get(`s-${slug}`).push(line(`${slug}-2`, "assistant", "THE-ANSWER"));
    if (watched) await written(`s-${slug}`);
    await live(t, m, 6000, once("as it is saved"), 1000);
    assert.ok(m.v.items.some((i) => i.text === "THE-ANSWER"), `the saved message within ${watched ? "a moment" : "6 s"}`);
    const after = sessionReads();
    await live(t, m, 12000, once("and after"), 2000);
    assert.equal(sessionReads(), after, "no more reading once it is there");
  });
}

test("with no preview, a late reply is still read for, a few times only", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("mute");
  await live(t, m, 1000);
  fake.terminals = [term("mute", "idle", { chat: "home" })];
  let before = sessionReads();
  await live(t, m, 40000, null, 1000);
  assert.ok(sessionReads() - before <= 16, `${sessionReads() - before} reads in 40 s`);
  said.get("s-mute").push(line("mute-2", "assistant", "AT-LAST"));
  await live(t, m, 6000);
  assert.equal(times(m.draw(), "AT-LAST"), 1);
  // A reply that never comes is not asked after for ever.
  said.get("s-mute").push(line("mute-3", "user", "and again?"));
  fake.terminals = [term("mute", "working", { chat: "home" })];
  await live(t, m, 3000);
  fake.terminals = [term("mute", "idle", { chat: "home" })];
  await live(t, m, 100000, null, 5000);
  before = sessionReads();
  await live(t, m, 30000, null, 2000);
  assert.equal(sessionReads(), before);
});

test("a reply saved after the reader looked at another chat and came back is read for", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("sam");
  const { v, cx, b } = m;
  await live(t, m, 2000);
  fake.terminals = [term("sam", "idle", { chat: "home" })]; // the turn ends while another chat is shown
  v.selectChat("other", cx);
  await live(t, m, 3000);
  v.selectChat("home", cx);
  await live(t, m, 2000);
  said.get("s-sam").push(line("sam-late", "assistant", "SAVED-LATE"));
  await live(t, m, 8000);
  assert.equal(times(m.draw(), "SAVED-LATE"), 1);
});

test("a finished reply's preview stays until the saved one is on screen, however long the reading takes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("slow");
  await live(t, m, 1000);
  await wrote(m.b, "home", 0, "STILL-HERE\n", { final: true });
  await live(t, m, 1000);
  fake.terminals = [term("slow", "idle", { chat: "home" })];
  await live(t, m, 120000, () => assert.equal(times(m.draw(), "STILL-HERE"), 1), 4000);
});

// ---- rooms ----

test("a chat opened just after its turn ended reads for the reply still to be written", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("new", "idle"); // as after the app starts: its turn has just ended
  await live(t, m, 1000);
  said.get("s-new").push(line("new-2", "assistant", "JUST-WRITTEN"));
  await live(t, m, 8000, null, 1000);
  assert.equal(times(m.draw(), "JUST-WRITTEN"), 1);
  // Nothing is read for ever.
  await live(t, m, 100000, null, 5000);
  const before = sessionReads();
  await live(t, m, 20000, null, 2000);
  assert.equal(sessionReads(), before);
});

test("a reply cut short by its terminal ending is not left on screen for minutes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("gone");
  await live(t, m, 1000);
  await wrote(m.b, "home", 0, "HALF-SAID\n");
  await live(t, m, 1000);
  assert.equal(times(m.draw(), "HALF-SAID"), 1);
  fake.terminals = [];
  await live(t, m, 20000, null, 1000);
  assert.equal(times(m.draw(), "HALF-SAID"), 0);
});

test("a preview dropped just after another draw is still taken off the screen", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown("drop1");
  const { v, cx } = m;
  await live(t, m, 1000);
  await wrote(m.b, "home", 0, "GOES-AWAY\n");
  await live(t, m, 1000);
  assert.equal(times(m.draw(), "GOES-AWAY"), 1);
  fake.terminals = [];
  v.streamShown(cx); await idle(); // seen idle
  t.mock.timers.tick(6000);
  m.draw(); // something else draws the view
  v.streamShown(cx); await idle(); // and in the same moment the preview is let go
  const before = cx.notified;
  t.mock.timers.tick(2000);
  v.streamShown(cx); await idle();
  assert.equal(cx.notified, before + 1, "drawn without it");
});

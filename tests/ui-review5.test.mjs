// The whole-app review: a start with the bot view left open, a read far back that must not hold a chat
// up, and what the queue's strip says of an old message.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, idle, walk, texts } from "./support/harness.mjs";
import { LAYOUT } from "./ui-helpers.mjs";

const S = await mod("bots/store.js");
const settle = async () => { for (let i = 0; i < 12; i++) await idle(); };
const opacity = (el) => walk(el).find((e) => e.$calls.some(([n, a]) => n === "id" && a[0] === "bots-stage"))?.$calls.find(([n]) => n === "opacity")?.[1][0];
const drawn = (el) => walk(el).flatMap((e) => e.$calls.filter(([name]) => name === "id").map(([, a]) => String(a[0])));

async function view(before) {
  reset({ layout: LAYOUT });
  await makeBot("scout", { first: false });
  before?.();
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, { role: "view" });
  return { ...m, v: m.view };
}
const beat = async ({ v, cx }) => { for (let i = 0; i < 4; i++) { cx.tick(16); v.quick(cx); await idle(); } };

test("the app starts with the bot view left open: the view is drawn", async () => {
  const m = await view(() => {
    fake.shared.set("bots.view", true); fake.shared.set("bots.shown", "scout");
    fake.shared.set("bots.pick", { slug: "scout", n: Date.now() - 3600000 }); // the last pick, of before the close
  });
  await beat(m);
  assert.equal(opacity(m.v.render(m.cx)), 1);
});

test("the view shown again without a new pick is drawn too", async () => {
  const m = await view(() => fake.shared.set("bots.view", true));
  m.v.bots = await S.listBots(); m.v.pick("scout", m.cx); await beat(m);
  fake.shared.set("bots.view", false); await beat(m); m.v.render(m.cx);
  fake.shared.set("bots.view", true); await beat(m);
  assert.equal(opacity(m.v.render(m.cx)), 1);
  // Brought in once, not again at each look while it is still on its way.
  fake.shared.set("bots.view", false); await beat(m); m.v.render(m.cx);
  fake.shared.set("bots.view", true);
  m.v.quick(m.cx); await settle();
  const drawnSoFar = m.cx.notified;
  for (let i = 0; i < 3; i++) { m.v.quick(m.cx); await settle(); }
  assert.equal(m.cx.notified - drawnSoFar, 0);
});

// ---- a search hit far back ----

let n = 0;
const line = (i, text = `message ${i}`) => `${JSON.stringify({ type: "user", uuid: `u${i}`, timestamp: "2026-01-01T10:00:00Z", message: { content: text } })}\n`;
/** The Home Chat on a session file of `size` messages, and a pick as a search hit makes it. */
async function long(size) {
  const m = await view(() => fake.shared.set("bots.view", true));
  const { v, cx } = m, id = `66666666-6666-6666-6666-${String(++n).padStart(12, "0")}`, [b] = await S.listBots();
  await S.saveMeta(b, { session: id });
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  writeFileSync(file, Array.from({ length: size }, (_, i) => line(i)).join(""));
  v.bots = await S.listBots(); v.pick("scout", cx); await settle(); v.render(cx);
  const jump = async (message) => {
    fake.shared.set("bots.pick", { slug: "scout", chat: "home", message, n: Date.now() + Math.random() });
    v.quick(cx); await settle();
  };
  const searches = () => fake.log.exec.filter((x) => String(x.args[1]).includes("index($0, want)")).length;
  return { ...m, file, jump, searches };
}

test("a long read back is parsed in stretches, and begun once", async () => {
  const { v, cx, jump, searches } = await long(1700);
  let pauses = 0;
  cx.sleep = async () => { pauses++; };
  await jump("u200");
  v.loadChat(cx); await settle();
  assert.ok(pauses >= 10, `1520 lines in stretches, was ${pauses} pauses`);
  assert.ok(drawn(v.render(cx)).includes("msg-u200"));
  assert.equal(searches(), 1, "one read back for one jump");
});

test("a read back the host cuts off holds up no later read, is not begun again, and is said", async () => {
  const { v, cx, file, jump, searches } = await long(1700);
  cx.sleep = () => new Promise(() => {}); // cut here: nothing after it ever runs
  await jump("u200");
  appendFileSync(file, line(9001, "NEW after the jump"));
  v.loadChat(cx); await settle();
  assert.equal(v.items.at(-1).text, "NEW after the jump");
  v.loadChat(cx); await settle();
  assert.equal(searches(), 1);
  const real = Date.now;
  Date.now = () => real() + 40000;
  try { v.quick(cx); } finally { Date.now = real; }
  assert.equal(v.seek, null);
  assert.match(v.note ?? "", /far back|couldn't read back/i);
});

test("the queue says of an old message that it waits, with Send and Remove", async () => {
  const Q = await mod("bots/queue.js");
  const m = await view(() => fake.shared.set("bots.view", true));
  const { v, cx } = m, [b] = await S.listBots();
  mkdirSync(S.stateDir(b), { recursive: true });
  writeFileSync(Q.queuePath(b, "home"), JSON.stringify({ paused: false, sentAt: 0, items: [{ id: "q1", at: Date.now() - 21 * 24 * 3600000, text: "three weeks old", state: "waiting" }] }));
  v.bots = await S.listBots(); v.pick("scout", cx); await settle();
  const el = v.render(cx);
  assert.ok(drawn(el).includes("queued-q1-send"), "a Send button that says so");
  assert.ok(drawn(el).includes("queued-q1-remove"));
  assert.ok(texts(el).some((s) => /more than a day/.test(s)));
});

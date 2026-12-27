// A search hit far back in a long chat: what is drawn is a page around it, never all that follows
// (the app gives up on a draw of about 50 ms), and every way from there works: Latest, "Show earlier"
// and "Show newer", a reply that arrives meanwhile, and a second hit.

import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, idle, byId, fire, texts } from "./support/harness.mjs";
import { LAYOUT } from "./ui-helpers.mjs";

const S = await mod("bots/store.js");
const R = await mod("bots/reading.js");
const settle = async () => { for (let i = 0; i < 12; i++) await idle(); };
const COUNT = 2600, MOST_ROWS = 250; // 240 and the spacers and page buttons around them

const line = (n) => `${JSON.stringify(n % 2
  ? { type: "assistant", uuid: `u${n}`, timestamp: "2026-01-01T10:00:00Z", message: { role: "assistant", content: [{ type: "text", text: `message ${n}` }] } }
  : { type: "user", uuid: `u${n}`, timestamp: "2026-01-01T10:00:00Z", message: { role: "user", content: `message ${n}` } })}\n`;

let serial = 0;
async function long() {
  reset({ layout: LAYOUT });
  await makeBot("scout", { first: false });
  fake.shared.set("bots.view", true);
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, { role: "view" }), { view: v, cx } = m;
  const id = `66666666-6666-6666-6666-${String(++serial).padStart(12, "0")}`, [b] = await S.listBots();
  await S.saveMeta(b, { session: id });
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  writeFileSync(file, Array.from({ length: COUNT }, (_, n) => line(n)).join(""));
  v.bots = await S.listBots(); v.pick("scout", cx); await settle();
  const most = { rows: 0 };
  const draw = () => {
    const el = v.render(cx), rows = byId(el, "chat-rows-scout-home").$kids.length;
    most.rows = Math.max(most.rows, rows);
    assert.ok(rows <= MOST_ROWS, `${rows} rows drawn`);
    return el;
  };
  draw();
  const jump = async (n) => {
    fake.shared.set("bots.pick", { slug: "scout", chat: "home", message: `u${n}`, n: Date.now() + Math.random() });
    v.quick(cx); await settle(); v.render(cx); // the draw that goes to it
    return draw();
  };
  const press = (el, button) => { fire(byId(el, button), "on_click", {}, cx); const next = draw(); cx.tick(150); return next; };
  /** The area laid out, and the reader moved by the wheel to `y` (1600 is the end). */
  const scroll = (y) => {
    const h = v.at.handle;
    if (!h.view) { h.view = 400; h.content = 2000; h.y = 1600; }
    if (y !== h.y) R.wheel(v.at, { delta: { x: 0, y: h.y - y } });
    h.y = y; v.quick(cx);
  };
  return { ...m, v, cx, file, draw, jump, press, scroll, most };
}
const shown = (el) => texts(el).map((x) => /^message (\d+)$/.exec(x)?.[1]).filter(Boolean).map(Number);
const together = (list) => list.every((n, i) => !i || n === list[i - 1] + 1);

test("a hit far back draws a page around it, not all that follows", async () => {
  const { v, jump, draw } = await long();
  assert.equal(v.at.following, true);
  const el = await jump(200);
  assert.ok(byId(el, "msg-u200"), "the hit");
  assert.equal(v.at.following, false);
  assert.ok(byId(el, "chat-newer"), "Show newer");
  assert.ok(byId(draw(), "msg-u200"), "and it stays on the next draw");
});

test("Latest goes from the hit back to the end", async () => {
  const { v, cx, jump, press } = await long();
  let el = await jump(200);
  assert.ok(byId(el, "chat-latest"), "the way to the end is offered");
  el = press(el, "chat-latest");
  assert.equal(shown(el).at(-1), COUNT - 1);
  assert.equal(v.at.following, true);
  cx.tick(150);
});

test("Show earlier and Show newer load on from the hit, with no message left out", async () => {
  const { jump, press, scroll } = await long();
  let el = await jump(200);
  scroll(100);
  const first = shown(el)[0];
  el = press(el, "chat-earlier");
  assert.ok(shown(el)[0] < first, "older ones above");
  assert.ok(together(shown(el)), "in a row");
  assert.ok(byId(el, "held-place"), "the reader stays where they were");
  let last = shown(el).at(-1);
  for (let n = 0; n < 4; n++) {
    el = press(el, "chat-newer");
    assert.ok(shown(el).at(-1) > last, "newer ones below");
    assert.ok(together(shown(el)), "in a row");
    assert.ok(byId(el, "held-place"), "the reader stays where they were");
    last = shown(el).at(-1);
  }
});

test("a reply that arrives while the reader is at the hit moves nothing", async () => {
  const { v, cx, file, jump, draw } = await long();
  const before = shown(await jump(200));
  appendFileSync(file, line(COUNT) + line(COUNT + 1));
  v.loadChat(cx); await settle();
  const el = draw();
  assert.ok(byId(el, "msg-u200"));
  assert.deepEqual(shown(el), before, "what was in front of the reader is what is drawn");
  assert.equal(v.at.following, false);
  assert.ok(byId(el, "chat-latest"));
  assert.ok(v.items.some((i) => i.text === `message ${COUNT + 1}`), "and it was read");
});

test("a second hit nearer the end draws a page around that one", async () => {
  const { jump, press } = await long();
  await jump(200);
  let el = await jump(2000);
  assert.ok(byId(el, "msg-u2000"));
  el = press(el, "chat-latest");
  assert.equal(shown(el).at(-1), COUNT - 1);
});

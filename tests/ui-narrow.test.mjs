// The bot view in little room: a chat tab keeps a readable name or goes into the "more" menu, the
// bar's buttons become icons before a name is cut, and the panel gives way before the chat is squeezed.

import test from "node:test";
import assert from "node:assert/strict";
import { fake, byId, fire, walk, texts } from "./support/harness.mjs";
import { view, bot, term } from "./ui-helpers.mjs";

const TITLES = ["Medium", "Large", "Dài lắm rồi", "Nặng", "Release notes of the week"];
const chats = TITLES.map((title, n) => ({ id: `c${n + 1}`, title, session: `00000000-0000-0000-0000-00000000000${n + 1}` }));

/** A view `width` window pixels wide (as the app tells it), at `zoom`. */
async function shown(width, { zoom = 1, open = "home", waits = null, list = false } = {}) {
  const s = await view("view");
  if (!list) fake.shared.set("bots.sidebar", fake.shared.get("layout"));
  fake.settings.zoom = zoom;
  const b = bot("perf", { name: "Perfbot", chats });
  s.v.bots = [b]; s.v.sel = "perf"; s.v.listed = true; s.v.size = width; s.v.chat = open;
  fake.terminals = [term("perf", "idle", { chat: open }), ...(waits ? [term("perf", "blocked", { chat: waits })] : [])];
  const draw = () => s.v.render(s.cx);
  return { ...s, b, draw, done: () => { fake.settings.zoom = 1; } };
}
const tabs = (el) => walk(el).flatMap((e) => e.$calls.filter(([n]) => n === "id").map(([, a]) => String(a[0]))).filter((id) => id.startsWith("chat-tab-")).map((id) => id.slice(9));
const call = (el, name) => el.$calls.findLast(([n]) => n === name)?.[1][0];
const words = (el, id) => texts(byId(el, id)).join(" ");

test("with room, every chat has its tab and the buttons their words", async () => {
  const s = await shown(1600);
  const el = s.draw();
  assert.deepEqual(tabs(el), ["home", "c1", "c2", "c3", "c4", "c5"]);
  assert.equal(byId(el, "chat-more"), undefined);
  assert.match(words(el, "new-chat"), /New Home Chat/);
  assert.match(words(el, "terminal"), /Terminal/);
  s.done();
});

test("the buttons become icons with a tooltip before any name is cut", async () => {
  const s = await shown(1150); // the chat: 810
  const el = s.draw();
  assert.equal(tabs(el).length, 6);
  assert.equal(words(el, "new-chat"), "");
  assert.equal(call(byId(el, "new-chat"), "tooltip"), "New Home Chat");
  assert.equal(call(byId(el, "terminal"), "tooltip"), "Terminal");
  s.done();
});

test("what would not keep a readable name is in the menu, and the open chat is always in the row", async () => {
  const s = await shown(900, { open: "c5", waits: "c4" }); // the chat alone, and no panel
  const el = s.draw();
  const row = tabs(el);
  assert.ok(row.includes("c5"), `the open chat: ${row}`);
  assert.ok(row.length < 6, "not all of them");
  for (const id of row) assert.ok(call(byId(el, `chat-tab-${id}`), "min_w") >= (row.length > 1 ? 80 : 0), `${id} keeps a readable width`);
  assert.ok(byId(el, "chat-more"), "the others are in a menu");
  assert.ok(byId(el, "chat-more-needs"), "and one of them waits for an answer");
  fire(byId(el, "chat-more"), "on_click", {}, s.cx);
  const open = s.draw();
  const labels = walk(byId(open, "chat-more-menu")).map((e) => call(e, "accessibility_label")).filter(Boolean);
  const hidden = TITLES.filter((_t, n) => !row.includes(`c${n + 1}`));
  assert.deepEqual(labels.filter((x) => hidden.includes(x)), hidden, "each by its full name");
  assert.ok(texts(byId(open, "chat-more-menu")).includes("Needs your answer"));
  s.done();
});

test("the menu is as wide as its longest name needs, within a least and a most", async () => {
  const wide = async (titles) => {
    const s = await shown(900, { open: "home" });
    s.v.bots = [{ ...s.v.bots[0], chats: titles.map((title, n) => ({ id: `c${n + 1}`, title, session: chats[0].session })) }];
    fire(byId(s.draw(), "chat-more"), "on_click", {}, s.cx);
    const w = call(byId(s.draw(), "chat-more-menu"), "w");
    s.done();
    return w;
  };
  const short = await wide(["Medium", "Large", "Dài", "Nặng", "Nữa", "Sáu", "Bảy"]);
  const middle = await wide(["Large", "Dài", "Nặng", "Nữa", "Sáu", "Bảy", "Release notes of the week"]);
  const long = await wide(["Large", "Dài", "Nặng", "Nữa", "Sáu", "Bảy", "A title that goes on and on, far past anything a menu could hold"]);
  assert.equal(short, 160);
  assert.ok(middle > short && middle < long, `${short} ${middle} ${long}`);
  assert.equal(long, 320);
});

test("the row never asks for more than the bar has", async () => {
  for (const [width, zoom] of [[492, 1], [862, 1.5], [996, 1], [700, 1], [380, 1]]) {
    const s = await shown(width, { zoom, open: "c2" });
    const el = s.draw();
    const room = width / zoom - (width / zoom >= 860 ? 340 : 0);
    const least = tabs(el).reduce((sum, id) => sum + call(byId(el, `chat-tab-${id}`), "min_w"), 0);
    assert.ok(tabs(el).includes("c2"));
    assert.ok(least <= Math.max(room, 200), `${width} at ${zoom}: ${least} of ${room}`);
    s.done();
  }
});

test("below a readable chat width the panel gives way, at a zoom as in a narrow window", async () => {
  for (const [width, zoom, wide] of [[996, 1, true], [862, 1.5, false], [492, 1, false], [1300, 1.5, true]]) {
    const s = await shown(width, { zoom });
    const el = s.draw();
    assert.equal(Boolean(byId(el, "side-tabs-home") ?? byId(el, "side-settings")), wide, `${width} at ${zoom}: the panel`);
    assert.equal(Boolean(byId(el, "show-home")), !wide, `${width} at ${zoom}: the way to it`);
    s.done();
  }
});

test("a message keeps only a small gap for the actions that are out on demand, and the newest answer its whole row", async () => {
  const s = await shown(1600);
  s.v.items = [{ id: "u1", kind: "user", text: "one" }, { id: "a1", kind: "text", text: "first", at: 1 }, { id: "u2", kind: "user", text: "two" }, { id: "a2", kind: "text", text: "second", at: 2 }];
  s.v.loadedKey = s.v.chatKey(s.b);
  const high = (id, el) => call(byId(el, `msg-${id}`).$kids.at(-1), "h");
  let el = s.draw();
  assert.equal(high("u1", el), 10);
  assert.equal(high("a1", el), 10);
  assert.equal(high("a2", el), 24, "the newest answer's actions are always out");
  s.v.acted.over = "a1";
  el = s.draw();
  assert.equal(high("a1", el), 10, "out on demand, nothing moves");
  assert.ok(byId(el, "act-a1-actions"));
  s.done();
});

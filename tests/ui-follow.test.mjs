// A reader at the end of a chat or a room stays there while a reply is written and saved: the saved
// message takes the preview's place as the same element, and only the reader's own hand ends following,
// never a change of layout.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, fire, walk, byId } from "./support/harness.mjs";
import { term, idle } from "./ui-helpers.mjs";
import { said, line, wrote, shown, textOf, times, live } from "./ui-stream-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

/** The ids of the markdown elements drawn, with what each says. */
const marks = (el) => walk(el).filter((e) => e.$tag === "markdown").map((e) => ({ id: e.$args[0], text: e.$args[1] }));
const markOf = (el, start) => marks(el).filter((m) => m.text.startsWith(start));

const WORDS = {
  "1k": "ONE " + "word ".repeat(200),
  "3k": "THREE " + "word ".repeat(600),
  "10k": "TEN\n\n```js\n" + "const x = 1;\n".repeat(800) + "```\n",
  "40k": "FORTY\n\n| a | b |\n|---|---|\n" + "| cell | cell |\n".repeat(2500),
};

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
  return { ...m, chat, post, madeUp: true, rows: `room-rows-${g.id}`, at: () => v.roomAt };
}
async function inChat(slug) {
  const m = await shown(slug);
  return { ...m, chat: "home", rows: `chat-rows-${slug}-home`, at: () => m.v.at };
}

test("a saved reply takes the preview's place as the same element, one after another, in a chat", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await inChat("ann");
  await live(t, m, 1000);
  let n = 0;
  for (const [size, words] of Object.entries(WORDS)) {
    const start = words.slice(0, 3), name = `reply-${size}`;
    await wrote(m.b, "home", 0, words, { message: name, prompt: name, final: true });
    await live(t, m, 1500);
    const [preview] = markOf(m.draw(), start);
    assert.ok(preview, `${size}: previewed`);
    said.get("s-ann").push(line(`ann-${++n}0`, "assistant", words));
    let first = null;
    await live(t, m, 2000, () => {
      const drawn = markOf(m.draw(), start);
      assert.equal(drawn.length, 1, `${size}: once`);
      assert.equal(drawn[0].id, preview.id, `${size}: the same element`);
      first ??= drawn[0];
    }, 100);
  }
  // All of them are still the elements they were.
  assert.equal(new Set(marks(m.draw()).map((x) => x.id)).size, marks(m.draw()).length, "no element twice");
});

test("a post takes the preview's place as the same element, whole, cut to its end or cut short", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await inRoom("bel");
  await live(t, m, 1000);
  const posts = [
    ["whole", WORDS["3k"], (words) => m.post(words)],
    ["its end", "END " + "tail ".repeat(3000), (words) => m.post(words.slice(-4000))],
    ["cut short", "CUT " + "half ".repeat(100), (words) => m.post(`Stopped. Before that it had said:\n\n> ${words.trim()}`, { partial: true })],
  ];
  for (const [how, words, post] of posts) {
    m.v.roomTurns = [{ bot: "bel", at: Date.now(), root: 1 }];
    const name = how.replace(" ", "-");
    await wrote(m.b, m.chat, 0, words, { message: name, prompt: name, final: how !== "cut short" });
    await live(t, m, 1500);
    const [preview] = markOf(m.draw(), words.slice(0, 3));
    assert.ok(preview, `${how}: previewed`);
    const made = post(words);
    m.v.roomItems = [...m.v.roomItems, made]; m.v.roomTurns = [];
    await live(t, m, 1500, () => {
      const of = marks(m.draw()).filter((x) => x.text === made.text || x.id === preview.id);
      assert.deepEqual(of.map((x) => [x.id, x.text === made.text]), [[preview.id, true]], `${how}: one element, the post in it`);
    }, 100);
    await live(t, m, 2000);
  }
});

// ---- following ----

for (const [where, open] of [["a chat", inChat], ["a room", inRoom]]) {
  /** A reader at the end of a conversation 2000 high in a box of 400. */
  const atEnd = async (t, slug) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const m = await open(slug);
    await live(t, m, 1000);
    m.draw();
    const h = m.at().handle;
    const quick = async () => { t.mock.timers.tick(100); m.v.quick(m.cx); await idle(); };
    h.view = 400; h.content = 2000; h.y = 1600;
    await quick();
    const rows = () => byId(m.draw(), m.rows);
    const around = () => walk(m.draw()).find((e) => e.$on.on_window_mouse_up);
    return { ...m, h, quick, rows, around, following: () => m.at().following, asked: () => h.scrolled.length };
  };

  test(`${where}: content that is shorter for a moment, or a window made another height, leaves the reader following`, async (t) => {
    const m = await atEnd(t, "cy1"), { h, quick } = m;
    // The host draws less for a frame and brings the reader up with it; then it is all there again.
    h.content = 1200; h.y = 800; h.content = 2000;
    let before = m.asked();
    await quick();
    assert.equal(m.following(), true, "still following");
    assert.ok(m.asked() > before, "and taken back to the end");
    h.y = 1600; await quick();
    h.view = 700; h.y = 1300; await quick(); // a taller window
    h.view = 300; before = m.asked(); await quick(); // a shorter one
    assert.equal(m.following(), true);
    assert.ok(m.asked() > before);
    assert.equal(byId(m.draw(), `${where === "a chat" ? "chat" : "room"}-latest`), undefined);
  });

  test(`${where}: a wheel up ends following at once, whatever is on its way; a wheel down doesn't`, async (t) => {
    const m = await atEnd(t, "cy2"), { h, quick } = m;
    fire(m.rows(), "on_scroll_wheel", { delta: { x: 0, y: -40 } }, m.cx);
    assert.equal(m.following(), true, "down");
    const rows = m.rows();
    m.v.newBelow(m.at()); // the next draw goes to the end
    fire(rows, "on_scroll_wheel", { delta: { x: 0, y: 40 } }, m.cx);
    assert.equal(m.following(), false, "up: at once");
    h.y = 1560;
    const before = m.asked();
    m.draw();
    await quick(); await quick();
    assert.equal(m.asked(), before, "not taken anywhere");
    assert.equal(m.following(), false);
  });

  // (The scrollbar keeps its press to itself: it is seen as every press is, from outside an element.)
  test(`${where}: moving up with the button held over the conversation (its scrollbar) ends following`, async (t) => {
    const m = await atEnd(t, "cy3"), { h, quick } = m;
    const down = (x, y) => fire(walk(m.draw()).find((e) => e.$on.on_mouse_down_out), "on_mouse_down_out", { button: "left", position: { x, y }, bounds: { x: 100, y: 50, width: 700, height: 0 } }, m.cx);
    const up = () => fire(m.around(), "on_window_mouse_up", {}, m.cx);
    for (const [x, y] of [[50, 200], [900, 200], [400, 20], [400, 500]]) { // beside, above and below it
      down(x, y);
      assert.equal(m.at().held, false, `${x},${y}`);
      up();
    }
    down(799, 440);
    h.y = 900;
    await quick();
    assert.equal(m.following(), false, "while held");
    up();
    h.y = 1600; await quick();
    assert.equal(m.following(), false, "not brought back by the layout");
    down(799, 100); h.y = 1600; await quick(); up();
    assert.equal(m.following(), true, "brought back by the reader");
    // Pressed and let go between two looks.
    down(799, 100);
    h.y = 700;
    up();
    assert.equal(m.following(), false, "seen as it is let go");
  });

  test(`${where}: while the button is held nothing new takes the reader along`, async (t) => {
    const m = await atEnd(t, "cy5");
    const sensor = walk(m.draw()).find((e) => e.$on.on_mouse_down_out);
    m.v.newBelow(m.at()); // the next draw would go to the end
    fire(sensor, "on_mouse_down_out", { button: "left", position: { x: 400, y: 100 }, bounds: { x: 0, y: 0, width: 800, height: 0 } }, m.cx);
    const before = m.asked();
    m.v.newBelow(m.at()); m.draw(); await m.quick();
    assert.equal(m.asked(), before);
    fire(m.around(), "on_window_mouse_up", {}, m.cx);
    m.v.newBelow(m.at()); m.draw();
    assert.ok(m.asked() > before);
  });

  test(`${where}: a reader who is up is never moved, and one whose text all fits follows`, async (t) => {
    const m = await atEnd(t, "cy4"), { h, quick } = m;
    fire(m.rows(), "on_scroll_wheel", { delta: { x: 0, y: 400 } }, m.cx);
    h.y = 500; await quick();
    const before = m.asked();
    for (const [content, view] of [[2000, 400], [1200, 400], [3000, 400], [3000, 800], [3000, 200]]) {
      h.content = content; h.view = view;
      await quick(); m.draw(); await quick();
    }
    assert.equal(m.asked(), before);
    assert.equal(m.following(), false);
    h.content = 300; h.view = 400; h.y = 0; await quick();
    assert.equal(m.following(), true);
    fire(m.rows(), "on_scroll_wheel", { delta: { x: 0, y: 40 } }, m.cx);
    assert.equal(m.following(), true, "nothing to scroll");
  });
}

// The app gives an element with a mouse handler and no id one by its place among them, which changes
// from draw to draw: everything inside is then built anew, a frame with nothing laid out.
test("what listens to the mouse around a conversation keeps one id", async () => {
  for (const [slug, open] of [["dee1", inChat], ["dee2", inRoom]]) {
    const m = await open(slug);
    const listening = walk(m.draw()).filter((e) => e.$on.on_window_mouse_up || e.$on.on_scroll_wheel || e.$on.on_mouse_down_out);
    assert.equal(listening.length, 3, slug);
    for (const e of listening) assert.ok(e.$calls.some(([n]) => n === "id"), slug);
  }
});

for (const [where, open] of [["a chat", inChat], ["a room", inRoom]]) {
  // A scroll asked for just before the wheel turned can land after it, and put the reader back at the end.
  test(`${where}: one notch up stays up, though a scroll already on its way lands at the end`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const m = await open(where === "a chat" ? "eve1" : "eve2");
    await live(t, m, 1000);
    m.draw();
    const h = m.at().handle;
    const quick = async () => { t.mock.timers.tick(100); m.v.quick(m.cx); await idle(); };
    h.view = 400; h.content = 2000; h.y = 1600; await quick();
    const turn = (y) => fire(byId(m.draw(), m.rows), "on_scroll_wheel", { delta: { x: 0, y } }, m.cx);
    turn(60);
    h.y = 1600; // (it lands)
    await quick(); await quick();
    assert.equal(m.at().following, false);
    turn(-60); // the reader comes back down themselves
    await quick();
    assert.equal(m.at().following, true);
  });
}

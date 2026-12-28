// What makes the bots view feel steady: the reader is not pulled away, a switch draws at once,
// nothing of the last bot stays, nothing is called empty before it is read, closing a chat is not
// deleting it, and Stop stays while a bot works.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fake, mod, makeBot, command, texts, byId, fire, walk, ScrollHandle } from "./support/harness.mjs";
import { view, bot, term, idle, type } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

// ---- conversations the tests write, read back through the mod's own transcript reader ----

const said = new Map(); // session -> its lines
const held = new Map(); // session -> a promise a read of it waits for
const line = (id, who, text) => JSON.stringify(who === "user"
  ? { type: "user", uuid: id, timestamp: "2026-01-01T10:00:00Z", message: { content: text } }
  : { type: "assistant", uuid: id, timestamp: "2026-01-01T10:00:00Z", message: { content: [{ type: "text", text }] } });
const write = (session, count, more = []) => said.set(session, [...Array.from({ length: count }, (_, n) => line(`${session}-${n}`, "user", `${session} message ${n}`)), ...more]);
const append = (session, id, text) => said.get(session).push(line(id, "user", text));

/** Stands in for `sh`, which Windows starts by its full path. */
const stubSh = (commands, run) => new Proxy(commands, { get: (all, name) => (/(^|[\\/])sh(\.exe)?$/.test(String(name)) ? run : all[name]) });
let sh = null;
/** `sh` as the chat's reader uses it; everything else it is asked for finds nothing. */
function sessions() {
  said.clear(); held.clear();
  sh = async (args) => {
    const script = String(args[1]), last = String(args.at(-1));
    if (script.includes('ls "$HOME"/.claude')) return { code: 0, stdout: `/t/${last}.jsonl\n`, stderr: "" };
    if (!script.includes("api-request")) return { code: 0, stdout: "", stderr: "" };
    const session = /([^/]+)\.jsonl$/.exec(last)[1];
    await held.get(session);
    return { code: 0, stdout: (said.get(session) ?? []).slice(-Number(args.at(-2))).join("\n"), stderr: "" };
  };
  fake.commands = stubSh(fake.commands, (args, options) => sh(args, options));
}
const openers = new Set();
const gate = (session) => {
  let open;
  held.set(session, new Promise((r) => { open = r; }));
  openers.add(open);
  return () => { held.delete(session); openers.delete(open); open(); };
};
test.afterEach(() => { for (const open of openers) open(); openers.clear(); held.clear(); }); // a failure must not hang the next

// ---- the view, with two bots ----

const SCOUT = () => bot("scout", { session: "s-home", chats: [{ id: "c1", title: "Side", session: "s-side" }] });
async function shown(chats = { "s-home": 3, "s-side": 2, "s-clerk": 2 }) {
  const m = await view("view");
  const { v, cx } = m;
  sessions();
  for (const [s, n] of Object.entries(chats)) write(s, n);
  v.bots = [SCOUT(), bot("clerk", { session: "s-clerk" })];
  for (const b of v.bots) { v.itemsBy[b.slug] = []; v.workersBy[b.slug] = []; v.purpose[b.slug] = ""; }
  v.listed = true; v.size = 1400;
  v.pick("scout", cx);
  await idle();
  return m;
}
const textOf = (el) => texts(el).join("\n");
const handle = (v) => v.at?.handle ?? v.scroll;
const R = await mod("bots/reading.js");
/** The area laid out as a long conversation and the reader at `y` (1600 is the end, where it is first laid out). */
function at(m, y, h = handle(m.v)) {
  if (!h.view) { h.view = 400; h.content = 2000; h.y = 1600; m.v.quick(m.cx); }
  h.content = 2000;
  // A move is the reader's own doing: a turn of the wheel.
  if (y !== h.y) R.wheel([m.v.at, m.v.roomAt].find((x) => x.handle === h), { delta: { x: 0, y: h.y - y } });
  h.y = y;
  m.v.quick(m.cx);
}
const readAgain = async (m) => { m.v.loadChat(m.cx); await idle(); return m.draw(); };
const scrolls = (h) => h.scrolled.length;

// ---- 1: follow and release ----

test("new content takes a reader at the end with it, and leaves one who scrolled up where they are", async () => {
  const m = await shown();
  const { v, cx, draw } = m, h = handle(v);
  draw(); at(m, 1600);
  let n = scrolls(h);
  append("s-home", "new-1", "first new line");
  await readAgain(m);
  assert.equal(scrolls(h), n + 1, "at the end: taken along");

  at(m, 300);
  n = scrolls(h);
  append("s-home", "new-2", "second new line");
  let el = await readAgain(m);
  assert.equal(scrolls(h), n, "up in the chat: left there");
  assert.ok(byId(el, "chat-latest"));
  assert.match(textOf(byId(el, "chat-latest")), /Latest ↓/);

  fire(byId(el, "chat-latest"), "on_click", {}, cx);
  el = draw();
  assert.equal(scrolls(h), n + 1, "the pill goes to the end");
  assert.equal(byId(el, "chat-latest"), undefined);
  h.y = 1600;
  append("s-home", "new-3", "third new line");
  await readAgain(m);
  assert.equal(scrolls(h), n + 2, "and follows again");
});

test("scrolling back down by hand resumes following; content that only grows does not release", async () => {
  const m = await shown();
  const { v, draw } = m, h = handle(v);
  draw(); at(m, 1600);
  h.content = 2400; v.quick(m.cx); // something opened below, or the box grew
  let n = scrolls(h);
  append("s-home", "g-1", "after growth");
  await readAgain(m);
  assert.equal(scrolls(h), n + 1);

  at(m, 200);
  append("s-home", "g-2", "while away");
  assert.ok(byId(await readAgain(m), "chat-latest"));
  at(m, 1600);
  assert.equal(byId(draw(), "chat-latest"), undefined);
});

test("sending takes the reader to the end", async () => {
  const m = await shown();
  const { v, cx, draw } = m, h = handle(v);
  fake.terminals = [term("scout", "idle")];
  draw(); at(m, 100);
  const n = scrolls(h);
  type(v, cx, "hello");
  await idle();
  draw();
  v.sendMsg(cx);
  draw();
  assert.equal(scrolls(h), n + 1);
  await idle();
});

test("a permission or trust card does not pull the reader down, and the pill says something waits", async () => {
  const m = await shown();
  const { v, cx, draw } = m, h = handle(v);
  draw(); at(m, 100);
  const n = scrolls(h);
  fake.terminals = [term("scout", "blocked")];
  fake.commands.hc = () => ({ code: 0, stdout: "Bash command\n  rm x\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n", stderr: "" });
  v.slow(cx);
  await idle();
  const el = draw();
  assert.equal(scrolls(h), n);
  assert.ok(byId(el, "ask-card"), "docked above the box, where a reader up in the conversation sees it");
  assert.equal(byId(el, "chat-latest"), undefined);
});

test("new rows don't push old ones off above a reader, and Show earlier keeps their place", async () => {
  const m = await shown({ "s-home": 100 });
  const { v, cx, draw } = m, h = handle(v);
  let el = draw();
  const first = (tree) => texts(tree).find((x) => /^s-home message \d+$/.test(x));
  assert.equal(first(el), "s-home message 40");
  at(m, 100);
  append("s-home", "p-1", "another");
  append("s-home", "p-2", "and another");
  el = await readAgain(m);
  assert.equal(first(el), "s-home message 40", "what was above stays");

  // Near the top, asking for more: the row that was first stays where it was, with one move.
  at(m, 12);
  h.scrolled.length = 0;
  fire(byId(el, "chat-earlier"), "on_click", {}, cx);
  el = draw();
  assert.equal(first(el), "s-home message 0");
  heldAt(byId(el, "chat-rows-scout-home"), h, /^s-home message 40$/, 12);
  cx.tick(150);
  el = draw();
  assert.equal(byId(el, "held-place"), undefined, "the marker goes");
  assert.equal(h.scrolled.length, 1, "and nothing moves again");
});

/** The one move made: to a marker just before `was`, a view tall, taking no room, so that `was` lands where it stood. */
function heldAt(list, h, was, offset) {
  assert.equal(h.scrolled.length, 1, "one move, so no frame in between");
  const [marker, next] = list.$kids.slice(h.scrolled[0]);
  assert.ok(byId(marker, "held-place"), "to the marker");
  assert.match(textOf(next), was);
  const px = (name) => marker.$calls.find(([n]) => n === name)[1][0];
  assert.equal(px("h"), h.view);
  assert.equal(px("mt") + px("h") + px("mb"), 0, "it takes no room");
  assert.equal(px("mt"), -(8 + 40 - offset), "as far above the row as the spacer and button stood above it on screen");
}

test("a room's Show earlier keeps the place the same way, and it follows who starts working", async () => {
  const m = await shown();
  const { v, cx, draw } = m;
  const posts = Array.from({ length: 70 }, (_, n) => ({ id: `m${n}`, author: "owner", text: `post ${n}` }));
  v.groups = [{ id: "g1", name: "Pair", members: ["scout", "clerk"], reply: { kind: "mentions" } }];
  sh = async (args) => ({ code: 0, stdout: String(args[1]).includes("tail -n") ? posts.map((p) => JSON.stringify(p)).join("\n") : "", stderr: "" });
  v.reload = async () => { await v.loadRoom(); };
  v.openGroup("g1", cx);
  await idle();
  let el = draw();
  const h = v.roomAt.handle;
  h.view = 400; h.content = 2000; h.y = 1600; v.quick(cx);

  // Someone starts: the row with their Stop appears under a reader at the end, who is taken to it.
  h.scrolled.length = 0;
  fake.terminals = [term("scout", "working", { chat: "g-g1" })];
  draw();
  assert.equal(h.scrolled.length, 1);
  draw();
  assert.equal(h.scrolled.length, 1, "once");

  at(m, 10, h);
  h.scrolled.length = 0;
  fake.terminals = [...fake.terminals, term("clerk", "working", { chat: "g-g1" })];
  el = draw();
  assert.equal(h.scrolled.length, 0, "a reader who is up is left there");
  posts.push(...Array.from({ length: 5 }, (_, n) => ({ id: `l${n}`, author: "owner", text: `later ${n}` })));
  await v.loadRoom();
  el = draw();
  assert.match(textOf(el), /post 10\n/, "newer posts push nothing off above them");
  fire(byId(el, "room-earlier"), "on_click", {}, cx);
  el = draw();
  heldAt(byId(el, "room-rows-g1"), h, /post 10$/, 10);
});

// ---- long names and words ----

const has = (el, name, arg) => el.$calls.some(([n, a]) => n === name && (arg === undefined || a[0] === arg));
/** The element whose own child is exactly `text`. */
const holding = (tree, text) => walk(tree).find((e) => e.$kids.includes(text));

test("long names and words are cut or wrapped, so Stop and Send stay on screen", async () => {
  const m = await shown();
  const { v, cx, draw } = m;
  const long = `Scout ${"of-a-very-long-name-".repeat(8)}`;
  v.bots = [{ ...SCOUT(), name: long }, v.bots[1]];
  const column = (tree, id) => byId(tree, id).$kids.filter((r) => r.$tag === "h_flex" && r.$kids[0]?.$tag === "v_flex").map((r) => r.$kids[0]);
  let el = draw();
  const tab = byId(el, "chat-tab-home");
  const least = tab.$calls.find(([n]) => n === "min_w")[1][0];
  assert.ok(least <= 150 && !has(tab, "flex_none") && has(holding(tab, long), "truncate"), `a tab gives way to the bar's buttons, down to what can be read (${least})`);
  for (const c of column(el, "chat-rows-scout-home")) assert.ok(has(c, "min_w", 0), "a chat row can be narrower than its words");
  assert.ok(walk(el).filter((e) => has(e, "max_w", 600)).every((e) => has(e, "min_w", 0)), "and a bubble too");

  v.groups = [{ id: "g1", name: "Pair", members: ["scout", "clerk"], reply: { kind: "mentions" } }];
  const posts = [{ id: "m1", author: "owner", text: "x".repeat(300) }, { id: "m2", author: { bot: "scout", name: long }, text: "hi" }];
  sh = async (args) => ({ code: 0, stdout: String(args[1]).includes("tail -n") ? posts.map((p) => JSON.stringify(p)).join("\n") : "", stderr: "" });
  v.reload = async () => { await v.loadRoom(); };
  fake.terminals = [term("scout", "working", { chat: "g-g1" })];
  v.openGroup("g1", cx);
  await idle();
  el = draw();
  for (const c of column(el, "room-rows-g1")) assert.ok(has(c, "min_w", 0));
  assert.ok(walk(el).filter((e) => has(e, "max_w", 600)).every((e) => has(e, "min_w", 0)));
  const names = walk(el).filter((e) => e.$kids.includes(long));
  assert.ok(names.length >= 2 && names.every((e) => has(e, "truncate") && has(e, "min_w", 0)), "author and who is working");
  assert.ok(has(holding(el, `@${long}`), "truncate"), "the mention chip");
  const mentions = byId(el, "room-mentions");
  assert.ok(has(mentions, "min_w", 0) && has(mentions, "overflow_hidden"), "the chips give way to Send");
  assert.equal(byId(mentions, "room-send"), undefined);
  assert.ok(byId(el, "room-send") && byId(el, "rm-stop-scout"));
});

// ---- a long turn ending under a reader who is up in it ----

const turnLines = (session, steps) => [line(`${session}-ask`, "user", "do the long thing"), ...Array.from({ length: steps }, (_, n) => [
  JSON.stringify({ type: "assistant", uuid: `${session}-s${n}`, timestamp: "2026-01-01T10:00:00Z", message: { content: [{ type: "tool_use", name: "Bash", input: { command: `echo step ${n}` } }] } }),
  line(`${session}-t${n}`, "assistant", `Step ${n} done`)]).flat()];
/** How each row of the chat is drawn: its elements, their sizes and styles, and its words. */
const looks = (el) => byId(el, "chat-rows-scout-home").$kids.map((row) => JSON.stringify(walk(row).map((e) => [e.$tag,
  e.$calls.filter(([n]) => !["child", "children", "when"].includes(n) && !n.startsWith("on_")), e.$kids.filter((c) => typeof c !== "object")])));
const header = (rows) => rows.findIndex((x) => x.includes("turn-"));

// The same turn with each step's result, as a transcript has it (without, a step of an ended turn says it was stopped).
const answered = (session, steps) => turnLines(session, steps).flatMap((l, i) => (i && i % 2 ? [
  l.replace('"type":"tool_use",', `"type":"tool_use","id":"c${(i - 1) / 2}",`),
  JSON.stringify({ type: "user", uuid: `${session}-r${(i - 1) / 2}`, timestamp: "2026-01-01T10:00:00Z", message: { content: [{ type: "tool_result", tool_use_id: `c${(i - 1) / 2}`, content: "ok" }] } }),
] : [l]));

test("a turn that ends under a reader who is up in it stays as it was", async () => {
  const m = await shown({ "s-home": 0 });
  const { v, cx, draw } = m;
  said.set("s-home", answered("s-home", 20));
  fake.terminals = [term("scout", "working")];
  await readAgain(m);
  at(m, 1600);
  at(m, 100);
  said.set("s-home", answered("s-home", 24)); // more steps while they read
  const running = looks(await readAgain(m));
  assert.match(running.join(), /Working for/);
  assert.match(running.join(), /echo step 12\b/, "the oldest step drawn when they scrolled up stays");
  assert.doesNotMatch(running.join(), /echo step 3[^0-9]/, "older steps are not drawn while it runs");

  fake.terminals = [term("scout", "idle")];
  let el = await readAgain(m);
  const ended = looks(el), head = header(running);
  assert.match(ended[head], /Worked for/);
  assert.deepEqual([...ended.slice(0, head), ...ended.slice(head + 1)], [...running.slice(0, head), ...running.slice(head + 1)],
    "no row is added, removed or resized around the header");

  // They fold it themselves; unfolded again it is drawn as any ended turn, with every step.
  const press = () => fire(walk(draw()).find((e) => e.$calls.some(([n, a]) => n === "id" && String(a[0]).startsWith("turn-"))), "on_click", {}, cx);
  press();
  assert.doesNotMatch(textOf(draw()), /echo step/);
  press();
  assert.match(textOf(draw()), /echo step 3\n/);
});

test("a turn that ends under a reader at its end folds as before", async () => {
  const m = await shown({ "s-home": 0 });
  said.set("s-home", turnLines("s-home", 20));
  fake.terminals = [term("scout", "working")];
  await readAgain(m);
  at(m, 1600);
  fake.terminals = [term("scout", "idle")];
  const el = await readAgain(m);
  assert.doesNotMatch(textOf(el), /echo step/);
  assert.match(textOf(el), /Step 19 done/);
});

test("a room follows and releases the same way", async () => {
  const m = await shown();
  const { v, cx, draw } = m;
  const post = (n) => ({ id: `m${n}`, author: "owner", text: `post ${n}` });
  let posts = [post(1)];
  const group = { id: "g1", name: "Pair", members: ["scout", "clerk"], reply: { kind: "mentions" } };
  v.groups = [group];
  const chats = sh;
  sh = async (args) => (String(args[1]).includes("api-request") ? chats(args)
    : { code: 0, stdout: String(args[1]).includes("tail -n") ? posts.map((p) => JSON.stringify(p)).join("\n") : "", stderr: "" });
  v.reload = async () => { await v.loadRoom(); }; // no groups on disk here
  v.openGroup("g1", cx);
  await idle();
  draw();
  const h = v.roomAt?.handle ?? v.scroll;
  h.view = 400; h.content = 2000; h.y = 1600; v.quick(cx);
  let n = scrolls(h);
  posts = [...posts, post(2)];
  await v.loadRoom(); draw();
  assert.equal(scrolls(h), n + 1);
  at(m, 100, h);
  n = scrolls(h);
  append("s-home", "meanwhile", "chat news"); // a bot's own chat is still read while the room is shown
  v.loadChat(cx);
  await idle();
  posts = [...posts, post(3)];
  await v.loadRoom();
  const el = draw();
  assert.equal(scrolls(h), n);
  assert.match(textOf(byId(el, "room-latest")), /Latest ↓/);
});

// A jump that waits for a frame would be applied by the wheel's own repaint, over the notch that made it.
test("a jump asked for between frames is drawn at once, so none waits for the wheel to draw it", async () => {
  const m = await shown(), { v, cx } = m, h = handle(v);
  m.draw(); at(m, 1600);
  h.content = 2300; // the layout left a follower short of the end
  const asked = scrolls(h), drawn = cx.notified;
  v.quick(cx);
  assert.deepEqual([scrolls(h) - asked, cx.notified > drawn], [1, true]);
});

// ---- 2: switching chats and bots ----

// One frame as the app lays it out: the area holds its rows (short while the replies are not laid out
// yet) and any marker, and the offset never passes the end.
function frame(m, h, rows) {
  const el = m.draw(), mark = walk(el).find((e) => e.$calls.some(([n, a]) => n === "id" && a[0] === "held-offset"));
  const px = (name) => mark.$calls.find(([n]) => n === name)[1][0];
  h.content = Math.max(rows, mark ? px("mt") + px("h") : 0);
  h.y = Math.min(h.y, Math.max(0, h.content - h.view));
  m.v.quick(m.cx);
  return el;
}
const marked = (el) => walk(el).some((e) => e.$calls.some(([n, a]) => n === "id" && a[0] === "held-offset"));
const room = (m) => {
  const { v } = m, chats = sh, posts = Array.from({ length: 30 }, (_, n) => JSON.stringify({ id: `m${n}`, author: "owner", text: `post ${n}` }));
  v.groups = [{ id: "g1", name: "Pair", members: ["scout", "clerk"], reply: { kind: "mentions" } }];
  sh = async (args) => (String(args[1]).includes("api-request") || String(args[1]).includes('ls "$HOME"/.claude')
    ? chats(args) : { code: 0, stdout: String(args[1]).includes("tail -n") ? posts.join("\n") : "", stderr: "" });
  v.reload = async () => { await v.loadRoom(); };
  return posts;
};

for (const [elsewhere, leave, comeBack] of [
  ["another chat", (v, cx) => v.selectChat("c1", cx), (v, cx) => v.selectChat("home", cx)],
  ["another bot", (v, cx) => v.pick("clerk", cx), (v, cx) => v.pick("scout", cx)],
  ["a room", (v, cx) => v.openGroup("g1", cx), (v, cx) => v.pick("scout", cx)],
]) for (const news of [false, true]) test(`a reader up in a chat finds their place after ${elsewhere}${news ? ", with new messages meanwhile" : ""}`, async () => {
  const m = await shown({ "s-home": 100 }), { v, cx } = m, h = handle(v);
  room(m);
  m.draw(); at(m, 100);
  leave(v, cx); await idle(); m.draw(); v.quick(cx);
  if (news) append("s-home", "later", "it came while they were away");
  comeBack(v, cx); await idle();
  assert.equal(v.at.handle, h);
  // The first frames: the replies are not laid out, and all there is fits the view.
  for (let i = 0; i < 3; i++) frame(m, h, 380);
  assert.deepEqual([h.y, v.at.following], [100, false]);
  let el;
  for (let i = 0; i < 3; i++) el = frame(m, h, news ? 2100 : 2000);
  assert.deepEqual([h.y, v.at.following], [100, false]);
  assert.ok(!marked(el), "the marker goes once the rows are whole again");
  assert.equal(Boolean(byId(el, "chat-latest")), news, "Latest is offered for what is new");
});

test("a reader up in a room finds their place after a chat", async () => {
  const m = await shown(), { v, cx } = m;
  room(m);
  v.openGroup("g1", cx); await idle(); m.draw();
  const h = v.roomAt.handle;
  h.view = 400; h.content = 2000; h.y = 1600; v.quick(cx);
  at(m, 100, h);
  v.pick("scout", cx); await idle(); m.draw(); v.quick(cx);
  v.openGroup("g1", cx); await idle();
  for (let i = 0; i < 3; i++) frame(m, h, 380);
  for (let i = 0; i < 3; i++) frame(m, h, 2000);
  assert.deepEqual([h.y, v.roomAt.following], [100, false]);
});

test("a follower still follows after a switch, and the wheel ends a place being put back", async () => {
  const m = await shown({ "s-home": 100 }), { v, cx } = m, h = handle(v);
  m.draw(); at(m, 1600);
  v.selectChat("c1", cx); await idle(); m.draw();
  v.selectChat("home", cx); await idle();
  assert.ok(!marked(frame(m, h, 2000)));
  assert.ok(v.at.following);
  at(m, 100);
  v.selectChat("c1", cx); await idle(); m.draw();
  v.selectChat("home", cx); await idle();
  assert.ok(marked(frame(m, h, 380)));
  R.wheel(v.at, { delta: { x: 0, y: 40 } });
  assert.ok(!marked(m.draw()));
});

test("a chat already read is shown at once, where the reader left it", async () => {
  const m = await shown();
  const { v, cx, draw } = m, home = handle(v);
  draw(); at(m, 300);
  const open = gate("s-home");
  v.selectChat("c1", cx);
  await idle(30000).catch(() => {});
  draw();
  const side = handle(v);
  assert.notEqual(side, home, "each chat has its own position");
  home.scrolled.length = 0;
  v.selectChat("home", cx);
  const el = draw(); // before the read of it has come back
  assert.match(textOf(el), /s-home message 2/);
  assert.equal(byId(el, "reading"), undefined);
  assert.equal(handle(v), home);
  assert.deepEqual(home.scrolled, [], "not taken to the end");
  open();
  await idle();
});

test("a chat left at its end comes back at its end; one never read says nothing until it is", async () => {
  const m = await shown();
  const { v, cx, draw } = m, home = handle(v);
  draw(); at(m, 1600);
  const open = gate("s-side");
  v.selectChat("c1", cx);
  let el = draw();
  assert.ok(byId(el, "reading"), "a calm placeholder");
  assert.doesNotMatch(textOf(el), /A side chat|message/);
  open();
  await idle();
  el = draw();
  assert.match(textOf(el), /s-side message 1/);
  home.scrolled.length = 0;
  v.pick("clerk", cx); await idle();
  v.pick("scout", cx, "home");
  draw();
  assert.ok(home.scrolled.length >= 1, "to the end, where it was");
  await idle();
});

test("a slow read of the chat just left never lands in the one now shown", async () => {
  const m = await shown();
  const { v, cx, draw } = m;
  append("s-home", "late", "late answer");
  const open = gate("s-home");
  v.loadChat(cx);
  v.selectChat("c1", cx);
  await new Promise((r) => setTimeout(r, 20));
  open();
  await idle();
  assert.doesNotMatch(textOf(draw()), /late answer/);
  assert.match(textOf(draw()), /s-side message/);
});

// ---- 3: the panel is the shown bot's ----

const scoutData = (v) => {
  v.side = "home";
  v.autos = [{ file: "a.json", name: "Scout digest", enabled: false, valid: true, cron: "0 9 * * *" }];
  v.workers = [{ n: 1, title: "Scout job", status: "finished" }];
  v.sugg = { looked: null, list: [{ id: "s", state: "open", title: "Scout idea", at: Date.now() }] };
  v.tools = [{ name: "scout-tool", what: "npx x" }];
  v.history = [{ id: "h1", at: Date.now(), by: "owner", source: "", added: ["Scout fact"], removed: [] }];
};

test("after a switch nothing of the last bot's panel is shown", async () => {
  const { v, cx, draw } = await shown();
  scoutData(v);
  assert.match(textOf(draw()), /Scout digest[\s\S]*|Scout job/);
  v.pick("clerk", cx);
  for (const side of ["home", "settings", "memory"]) {
    v.side = side; v.memTab = "history";
    assert.doesNotMatch(textOf(draw()), /Scout (digest|job|idea|fact)|scout-tool/, side);
  }
  await idle();
});

test("a panel read that comes back late stays with its own bot", async () => {
  const { v, cx, draw } = await shown();
  let release;
  const slow = new Promise((r) => { release = r; });
  const read = v.readPanel.bind(v);
  v.readPanel = async (b) => {
    const got = await read(b);
    if (b.slug !== "scout") return got;
    await slow;
    return { ...got, autos: [{ file: "a.json", name: "Scout digest", enabled: false, valid: true, cron: "0 9 * * *" }] };
  };
  const late = v.reloadPanel(cx);
  v.pick("clerk", cx);
  await idle();
  release();
  await late;
  await idle();
  v.side = "home";
  assert.doesNotMatch(textOf(draw()), /Scout digest/);
  v.pick("scout", cx);
  v.side = "home";
  assert.match(textOf(draw()), /Scout digest/, "and is there at once on the way back");
  await idle();
});

test("typed words and a bot's soul stay with their bot", async () => {
  const { v, cx, draw } = await shown();
  v.side = "soul"; v.disk = "Scout's soul"; v.editor.set_value("Scout's soul"); v.shownFile = "scout/soul";
  v.memAdd.set_value("for scout"); v.toolIn.set_value("npx scout");
  v.pick("clerk", cx);
  v.side = "soul";
  assert.doesNotMatch(textOf(draw()), /Scout's soul|No instructions yet/);
  assert.equal(v.memAdd.value(), "");
  assert.equal(v.toolIn.value(), "");
  await idle();
  v.pick("scout", cx);
  assert.equal(v.memAdd.value(), "for scout");
  await idle();
});

// ---- 4: nothing is called empty before it is read ----

test("no welcome before the bots have been looked for", async () => {
  for (const role of ["view", "sidebar"]) {
    const m = await view(role);
    m.v.bots = []; m.v.listed = false;
    const el = m.draw();
    assert.doesNotMatch(textOf(el), /Your AI teammate/, role);
    assert.ok(byId(el, "reading"), role);
    m.v.listed = true;
    assert.match(textOf(m.draw()), /Your AI teammate/, role);
  }
});

test("bots that can't be read are an error, not a welcome", async () => {
  const commands = stubSh({}, (args) => (String(args[1]).includes("bot.json") ? { code: 1, stdout: "", stderr: "disk gone" } : { code: 0, stdout: "", stderr: "" }));
  for (const role of ["view", "sidebar"]) {
    const m = await view(role, { commands });
    const shownText = textOf(m.draw());
    assert.match(shownText, /disk gone/, role);
    assert.doesNotMatch(shownText, /Your AI teammate/, role);
  }
});

test("Home, Soul, Memory, Settings and a room say nothing is there only once they have looked", async () => {
  const { v, draw } = await shown();
  const empty = /Items appear here|No instructions yet|No facts saved yet|No changes yet|hasn't tidied yet|has no skills of its own|Start a conversation/;
  delete v.itemsBy.scout; v.shownFile = undefined; v.history = null; v.skills = null; v.tidy = null;
  for (const side of ["home", "soul", "memory", "settings"]) {
    v.side = side;
    assert.doesNotMatch(textOf(draw()), empty, side);
  }
  v.side = "memory"; v.memTab = "history";
  assert.doesNotMatch(textOf(draw()), empty, "history");
  v.botErrors = { scout: "Couldn't read Scout: nope" }; v.side = "home";
  assert.match(textOf(draw()), /Couldn't read Scout: nope/);
  v.group = { id: "g1", name: "Pair", members: ["scout"] }; v.room = "g1"; v.roomItems = []; v.roomTurns = [];
  assert.doesNotMatch(textOf(draw()), empty, "room");
});

test("a conversation that can't be read says so, and can be tried again", async () => {
  const m = await shown();
  const { v, cx, draw } = m;
  const real = sh;
  sh = async (args) => (String(args[1]).includes("api-request") ? { code: 2, stdout: "", stderr: "unreadable" } : real(args));
  v.selectChat("c1", cx);
  await idle();
  let el = draw();
  assert.match(textOf(byId(el, "read-error") ?? el), /unreadable/);
  assert.equal(byId(el, "reading"), undefined);
  assert.doesNotMatch(textOf(el), /A side chat/);
  sh = real;
  fire(byId(el, "read-retry"), "on_click", {}, cx);
  await idle();
  assert.match(textOf(draw()), /s-side message 1/);
});

// ---- 5: closing a chat is not deleting it ----

async function onDisk() {
  const m = await view("sidebar");
  const S = await mod("bots/store.js");
  const dir = await makeBot("scout", { chats: [{ id: "c1", title: "Side", session: "s1" }, { id: "c2", title: "Other", session: "s2" }] });
  m.v.bots = await S.listBots(); m.v.listed = true;
  const meta = async () => JSON.parse(await readFile(`${dir}/bot.json`, "utf8"));
  return { ...m, S, meta };
}

test("the x on a chat closes it, and it opens again from the closed ones", async () => {
  const { S, meta } = await onDisk();
  const m = await view("view");
  const dir = await makeBot("scout", { chats: [{ id: "c1", title: "Side", session: "s1" }] });
  m.v.bots = await S.listBots(); m.v.listed = true; m.v.itemsBy.scout = []; m.v.workersBy.scout = [];
  m.v.pick("scout", m.cx, "c1");
  await idle();
  fire(byId(m.draw(), "chat-close-c1"), "on_click", {}, m.cx);
  await idle();
  const saved = JSON.parse(await readFile(`${dir}/bot.json`, "utf8"));
  assert.deepEqual(saved.chats, []);
  assert.deepEqual(saved.closed.map((c) => [c.id, c.session]), [["c1", "s1"]]);
  assert.equal(m.v.chat, "home");
  assert.deepEqual(S.closedChats(m.v.bot).map((c) => c.id), ["c1"]);
  await S.reopenChat(m.v.bot, "c1");
  assert.deepEqual(S.chatsOf(m.v.bot).map((c) => c.id), ["home", "c1"]);
  assert.ok(meta);
});

test("delete stays in the chat's menu, and asks first", async () => {
  const { v, cx, meta } = await onDisk();
  v.chatMenu(v.bots[0], { id: "c1", title: "Side" });
  const items = fake.log.openOverlay.at(-1).props.items;
  assert.deepEqual(items.map((i) => i[0]), ["Open", "Close chat", "Delete chat…"]);

  command("chatclose-scout~c2");
  await idle();
  assert.deepEqual((await meta()).closed.map((c) => c.id), ["c2"]);

  command("chatdel-scout~c1");
  await idle();
  const asked = fake.log.openOverlay.at(-1).props;
  assert.match(asked.title, /Delete Side\?/);
  assert.deepEqual((await meta()).chats.map((c) => c.id), ["c1"], "nothing goes before the answer");
  command(asked.command.name.replace(/^bots\./, "")); // the confirmation names its own chat
  await idle();
  const saved = await meta();
  assert.deepEqual(saved.chats, []);
  assert.deepEqual(saved.closed.map((c) => c.id), ["c2"], "deleted, not closed");
  cx.notify();
});

// ---- 6: Stop ----

test("Stop is there while a bot works or starts, also with text in the box, beside Send", async () => {
  const { v, draw } = await shown();
  for (const status of ["working", "starting"]) {
    fake.terminals = [term("scout", status)];
    for (const text of ["", "and also this"]) {
      v.msg.set_value(text);
      const el = draw();
      assert.ok(byId(el, "stop"), `${status} "${text}"`);
      assert.ok(byId(el, "send"), `${status} "${text}"`);
    }
  }
  fake.terminals = [term("scout", "idle")];
  assert.equal(byId(draw(), "stop"), undefined);
});

test("in a room too", async () => {
  const { v, draw } = await shown();
  v.group = { id: "g1", name: "Pair", members: ["scout"] }; v.room = "g1"; v.roomItems = []; v.roomTurns = [];
  fake.terminals = [term("scout", "working", { chat: "g-g1" })];
  v.roomMsg.set_value("more");
  let el = draw();
  assert.ok(byId(el, "room-stop"));
  assert.ok(byId(el, "room-send"));
  fake.terminals = [];
  el = draw();
  assert.equal(byId(el, "room-stop"), undefined);
});

// ---- where the reader is (reading.js) ----

test("only the reader's move up releases; the kept conversations are bounded and let their handles go", async () => {
  const h = ScrollHandle.new(), at = R.reading(h);
  assert.equal(R.arrived(at), true, "not laid out yet: at the end");
  h.view = 100; h.content = 500; h.y = 400; R.look(at);
  h.content = 900;
  assert.equal(R.arrived(at), true, "growth");
  h.y = 300;
  assert.equal(R.arrived(at), true, "moved up by nothing the reader did");
  h.y = 400; R.look(at);
  R.wheel(at, { delta: { x: 0, y: 100 } });
  h.y = 300;
  assert.equal(R.arrived(at), false);
  assert.equal(at.below, true);
  h.y = 800; R.look(at);
  assert.equal(at.following, false, "at the end, but not brought there by the reader");
  R.wheel(at, { delta: { x: 0, y: -100 } });
  h.y = 500; R.look(at);
  assert.equal(at.following, false, "down, but not to the end");
  h.y = 800; R.look(at);
  assert.deepEqual([at.following, at.below], [true, false]);
  h.content = 1200; R.recheck(at);
  assert.equal(at.following, false, "asked afresh after the reader opened something");

  const kept = new Map(), first = R.openReading(kept, "k0", () => ScrollHandle.new());
  const used = R.openReading(kept, "k1", () => ScrollHandle.new());
  for (let n = 2; n < R.KEPT + 3; n++) R.openReading(kept, `k${n}`, () => ScrollHandle.new(), [used]);
  assert.equal(kept.size, R.KEPT);
  assert.equal(first.handle.released, true);
  assert.equal(used.handle.released, false);
  assert.ok(kept.has("k1"));
});

// ---- a conversation longer than what one read holds ----

const messages = (el) => texts(el).filter((x) => /^s-home message \d+$/.test(x));
async function upInALongOne(count) {
  const m = await shown({ "s-home": count });
  m.v.chatLimit = 5000; // as many rows as are drawn, as after "Show earlier"
  m.draw();
  at(m, 1600);
  at(m, 100);
  return m;
}
const more = (from, count) => { for (let n = from; n < from + count; n++) append("s-home", `s-home-${n}`, `s-home message ${n}`); };

const seq = (from, to) => Array.from({ length: to - from }, (_, n) => `s-home message ${from + n}`);
const press = (m, el, id) => { fire(byId(el, id), "on_click", {}, m.cx); const next = m.draw(); m.cx.tick(150); return next; };

test("lines that drop off the front of the read stay above a reader who is up in them, and the pill shows", async () => {
  const m = await upInALongOne(400); // 240 are drawn: 160 to 399
  more(400, 20);
  let el = await readAgain(m);
  assert.deepEqual(m.v.items.map((i) => i.text), seq(0, 420), "all of it is held");
  assert.deepEqual(messages(el), seq(160, 400), "and what was in front of the reader is still drawn");
  assert.match(textOf(byId(el, "chat-latest")), /Latest ↓/);

  more(420, 450); // more than one read holds: what went by unseen is said
  el = await readAgain(m);
  assert.equal(m.v.items[0].text, "s-home message 0");
  assert.equal(m.v.items.at(-1).text, "s-home message 869");
  assert.match(m.v.items.map((i) => i.text).join("\n"), /message 419\nSome messages in between are not shown here\ns-home message 470/);
  assert.deepEqual(messages(el), seq(160, 400));

  // Back at the end it is the newest again.
  fire(byId(el, "chat-latest"), "on_click", {}, m.cx);
  handle(m.v).y = 1600;
  more(870, 1);
  el = await readAgain(m);
  assert.equal(messages(el).at(-1), "s-home message 870");
  assert.equal(m.v.items[0].text, "s-home message 471");
});

const posted = (n) => ({ id: `m${n}`, author: "owner", text: `post ${n}` });
async function upInARoom(count) {
  const m = await shown();
  const { v, cx, draw } = m;
  const posts = Array.from({ length: count }, (_, n) => posted(n));
  v.groups = [{ id: "g1", name: "Pair", members: ["scout", "clerk"], reply: { kind: "mentions" } }];
  sh = async (args) => ({ code: 0, stdout: String(args[1]).includes("tail -n") ? posts.slice(-400).map((p) => JSON.stringify(p)).join("\n") : "", stderr: "" });
  v.reload = async () => { await v.loadRoom(); };
  v.openGroup("g1", cx);
  await idle();
  draw();
  const h = v.roomAt.handle;
  h.view = 400; h.content = 2000; h.y = 1600; v.quick(cx);
  at(m, 100, h);
  const add = async (n) => { posts.push(...Array.from({ length: n }, (_, i) => posted(posts.length + i))); await v.loadRoom(); return draw(); };
  return { ...m, add, h };
}
const postsOf = (el) => texts(el).filter((x) => /^post \d+$/.test(x));
const posts = (from, to) => Array.from({ length: to - from }, (_, n) => `post ${from + n}`);

test("a room keeps them too", async () => {
  const m = await upInARoom(400);
  const el = await m.add(20);
  assert.deepEqual(m.v.roomItems.map((x) => x.text), posts(0, 420));
  assert.deepEqual(postsOf(el), posts(340, 420), "nothing left from above the reader");
  assert.match(textOf(byId(el, "room-latest")), /Latest ↓/);
});

// However much came in while the reader was up, "Show earlier" adds older rows at once.
for (const added of [20, 60, 150, 300]) {
  test(`Show earlier adds older rows after ${added} new ones came in under a reader who is up`, async () => {
    const m = await shown({ "s-home": 200 });
    let el = m.draw();
    at(m, 1600); at(m, 100);
    more(200, added);
    el = await readAgain(m);
    for (let first = 140; first > 0;) {
      at(m, 12);
      el = press(m, el, "chat-earlier");
      first = Math.max(0, first - 60);
      assert.equal(messages(el)[0], `s-home message ${first}`, "sixty more above");
      assert.ok(messages(el).length <= 240, `no more than 240 drawn, not ${messages(el).length}`);
    }
    assert.equal(byId(el, "chat-earlier"), undefined);
    el = press(m, el, "chat-latest");
    assert.equal(messages(el).at(-1), `s-home message ${199 + added}`);
    assert.ok(m.v.at.following);
  });

  test(`a room's Show earlier does the same after ${added} new posts`, async () => {
    const m = await upInARoom(200);
    let el = await m.add(added);
    for (let first = 140; first > 0;) {
      at(m, 12, m.h);
      el = press(m, el, "room-earlier");
      first = Math.max(0, first - 60);
      assert.equal(postsOf(el)[0], `post ${first}`);
      assert.ok(postsOf(el).length <= 240);
    }
    el = press(m, el, "room-latest");
    assert.equal(postsOf(el).at(-1), `post ${199 + added}`);
    assert.ok(m.v.roomAt.following);
  });
}

test("no more than 240 rows are drawn, and Show newer brings the next without moving the reader", async () => {
  const m = await upInALongOne(400); // drawn: 160 to 399
  more(400, 300);
  let el = await readAgain(m);
  const h = handle(m.v);
  assert.deepEqual(messages(el), seq(160, 400));
  assert.match(textOf(byId(el, "chat-rows-scout-home")), /message 399\nShow newer$/);

  // At the foot of what is drawn is not at the end.
  at(m, 1600);
  assert.equal(m.v.at.following, false);
  assert.ok(byId(m.draw(), "chat-latest"), "the way to the end is offered");

  h.scrolled.length = 0;
  el = press(m, m.draw(), "chat-newer");
  assert.equal(h.scrolled.length, 1);
  assert.deepEqual(messages(el), seq(220, 460), "the next sixty, and as many gone from the top");
  const [marker, next] = byId(el, "chat-rows-scout-home").$kids.slice(h.scrolled[0]);
  assert.ok(byId(marker, "held-place"));
  assert.match(textOf(next), /message 400$/);
  // It stood where the button was: a spacer and the button above the end, the reader at 1600.
  assert.equal(marker.$calls.find(([n]) => n === "mt")[1][0], -(2000 - 36 - 40 - 1600));
  assert.equal(byId(el, "chat-rows-scout-home").$kids.at(-1).$calls.find(([n]) => n === "h")[1][0], 36, "room under the button for the pill");

  // On down to the end: following again.
  for (let n = 0; n < 8 && byId(el, "chat-newer"); n++) el = press(m, el, "chat-newer");
  assert.equal(messages(el).at(-1), "s-home message 699");
  assert.ok(messages(el).length <= 240);
  at(m, 1600);
  assert.ok(m.v.at.following);
});

test("a room's Show newer does the same, and what is at work is left to the end", async () => {
  const m = await upInARoom(400); // drawn: 340 to 399
  let el = await m.add(300);
  assert.deepEqual(postsOf(el), posts(340, 578)); // 240 rows with the spacer and the button
  fake.terminals = [{ ...term("scout", "working"), labels: { bot: "scout", chat: "room-g1" } }];
  el = press(m, el, "room-newer");
  assert.deepEqual(postsOf(el), posts(398, 638));
  assert.equal(byId(el, "rm-stop-scout"), undefined);
  el = press(m, el, "room-newer");
  el = press(m, el, "room-latest");
  assert.equal(postsOf(el).at(-1), "post 699");
});

// Past what is kept for a reader who is up, the newest is still kept: Latest goes to the true end.
test("at the cap, Latest still lands on the newest, and the reader has not moved", async () => {
  const m = await upInALongOne(400);
  let next = 400, el;
  while (next < 3600) { more(next, 390); next += 390; el = await readAgain(m); }
  assert.ok(m.v.items.length <= 3000, `${m.v.items.length} held`);
  assert.deepEqual(messages(el), seq(160, 400), "what was in front of the reader is still there");
  assert.equal(m.v.items.at(-1).text, `s-home message ${next - 1}`);
  el = press(m, el, "chat-latest");
  assert.equal(messages(el).at(-1), `s-home message ${next - 1}`);
});

test("at the cap with the reader at the oldest held, the newest read is kept past them", async () => {
  const { keepOlder, MOST } = await mod("bots/reading.js");
  const items = (from, to) => Array.from({ length: to - from }, (_, n) => ({ id: from + n }));
  const gap = () => ({ id: "gap" });
  const had = items(0, MOST), shown = had.slice(0, 240);
  const all = keepOlder(had, items(MOST - 10, MOST + 30), gap, shown);
  assert.equal(all.length, MOST);
  assert.deepEqual(all.slice(0, 240), shown, "nothing drawn left");
  assert.deepEqual(all.slice(-40), items(MOST - 10, MOST + 30), "the newest read is whole");
  assert.equal(all.at(-41).id, "gap");
  // Drawn further down: what is above them goes first, and nothing is missing below.
  const low = keepOlder(had, items(MOST - 10, MOST + 30), gap, had.slice(2000, 2240));
  assert.deepEqual(low.map((x) => x.id), items(30, MOST + 30).map((x) => x.id));
});

// A turn can be any length: it must not make the draw any longer than that.
test("a very long turn is drawn up to 240 parts, and what a reader up in it has stays", async () => {
  const m = await shown({ "s-home": 0 });
  const { v, cx, draw } = m, h = handle(v);
  fake.terminals = [term("scout", "working")];
  const all = turnLines("s-home", 190); // 380 parts, and all of it in one read
  said.set("s-home", all.slice(0, 20));
  let el = await readAgain(m);
  at(m, 1600); at(m, 900);
  const before = byId(el = draw(), "chat-rows-scout-home").$kids.length;
  said.set("s-home", all);
  el = await readAgain(m);
  const rows = byId(el, "chat-rows-scout-home").$kids;
  assert.ok(rows.length > before && rows.length <= 250, `${rows.length} rows`);
  assert.match(textOf(el), /\d+ more in this turn/);
  // And once it has ended, a finished turn opened by hand is bounded too.
  fake.terminals = [term("scout", "idle")];
  el = await readAgain(m);
  assert.ok(byId(el, "chat-rows-scout-home").$kids.length <= 250);
});

test("the rest of a long finished turn opened by hand is reached a page at a time", async () => {
  const m = await shown({ "s-home": 0 });
  const { v, cx, draw } = m, h = handle(v);
  const steps = Array.from({ length: 300 }, (_, n) => JSON.stringify({ type: "assistant", uuid: `w-${n}`, timestamp: "2026-01-01T10:00:00Z", message: { content: [{ type: "tool_use", name: "Bash", input: { command: `echo step-${n}.` } }] } }));
  said.set("s-home", [line("q", "user", "do it all"), ...steps, line("z", "assistant", "ALL DONE")]);
  let el = await readAgain(m);
  const header = walk(el).find((e) => e.$calls.some(([name, args]) => name === "id" && String(args[0]).startsWith("turn-")) && e.$on.on_click);
  fire(header, "on_click", {}, cx);
  el = draw();
  const has = (n) => textOf(el).includes(`step-${n}.`);
  assert.deepEqual([has(0), has(239), has(240)], [true, true, false]);
  assert.match(textOf(el), /60 more in this turn/);
  const press_ = (start) => fire(walk(el).find((e) => e.$calls.some(([name, args]) => name === "id" && String(args[0]).startsWith(start))), "on_click", {}, cx);
  const n = scrolls(h);
  press_("turn-more-");
  el = draw();
  assert.ok(scrolls(h) > n, "taken to the top of the turn");
  assert.deepEqual([has(240), has(299), has(239)], [true, true, false]);
  assert.match(textOf(el), /240 earlier in this turn/);
  assert.match(textOf(el), /ALL DONE/);
  press_("turn-before-");
  el = draw();
  assert.deepEqual([has(0), has(240)], [true, false]);
  assert.ok(byId(el, "chat-rows-scout-home").$kids.length <= 250);
});

// The limit on a turn's parts hides what is folded away once it ends, never its answer.
const asksYou = (id, n) => JSON.stringify({ type: "assistant", uuid: id, timestamp: "2026-01-01T10:00:00Z", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: `/h/items/${n}.json`, content: '{"status":"needs_you"}' } }] } });
const toolOnly = (n) => Array.from({ length: n }, (_, i) => JSON.stringify({ type: "assistant", uuid: `late-${i}`, timestamp: "2026-01-01T10:00:00Z", message: { content: [{ type: "tool_use", name: "Bash", input: { command: `echo late ${i}` } }] } }));
/** A reader who scrolled up while a turn ran. */
async function upWhileItRuns() {
  const m = await shown({ "s-home": 0 });
  fake.terminals = [term("scout", "working")];
  said.set("s-home", turnLines("s-home", 150).slice(0, 20));
  await readAgain(m);
  at(m, 1600); at(m, 900);
  return m;
}
const chatRows = (el) => byId(el, "chat-rows-scout-home").$kids;

for (const [ending, after] of [["on its answer", []], ["on a step", toolOnly(60)]]) {
  test(`a long turn that ends ${ending} under a reader who is up shows its answer at once, and on Latest`, async () => {
    const m = await upWhileItRuns();
    said.set("s-home", [...turnLines("s-home", 150), line("s-home-end", "assistant", "THE ANSWER"), ...after]);
    fake.terminals = [term("scout", "idle")];
    let el = await readAgain(m);
    assert.match(textOf(el), /THE ANSWER/);
    assert.ok(chatRows(el).length <= 250, `${chatRows(el).length} rows`);
    assert.match(textOf(el), /more in this turn/);
    el = press(m, el, "chat-latest"); // no read in between
    assert.ok(m.v.at.following);
    assert.match(textOf(el), /THE ANSWER/);
    if (!after.length) assert.match(textOf(chatRows(el).at(-2)), /THE ANSWER/, "it is where Latest lands");
  });
}

test("a long turn that still runs keeps its question, its permission card and, on Latest, its newest words", async () => {
  const m = await upWhileItRuns();
  const lines = turnLines("s-home", 150);
  said.set("s-home", [...lines.slice(0, 290), asksYou("s-home-q", 7), ...lines.slice(290)]);
  let el = await readAgain(m);
  assert.match(textOf(el), /#7/, "the question is shown");
  assert.match(textOf(el), /more in this turn/);
  assert.doesNotMatch(textOf(el), /Step 149 done/, "no answer yet: the newest words wait past the limit");
  // It stops to ask for permission.
  fake.terminals = [term("scout", "blocked")];
  fake.commands.hc = () => ({ code: 0, stdout: "Bash command\n  rm x\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n", stderr: "" });
  m.v.slow(m.cx);
  await idle();
  el = await readAgain(m);
  assert.match(textOf(el), /#7/);
  assert.ok(byId(el, "ask-card"), "the card is there, docked above the box");
  el = press(m, el, "chat-latest");
  assert.match(textOf(el), /Step 149 done/);
});

// A reader at the end can have more than 240 rows in front of them; scrolling up must not take any.
test("releasing from a long drawn part takes nothing away, and what comes then waits past it", async () => {
  const m = await shown({ "s-home": 0 });
  const { v, cx, draw } = m;
  const pairs = (from, to) => Array.from({ length: to - from }, (_, n) => [line(`q${from + n}`, "user", `question ${from + n}`), line(`a${from + n}`, "assistant", `answer ${from + n}`)]).flat();
  said.set("s-home", pairs(0, 150));
  v.chatLimit = 240; // 120 questions and their answers, a header each: 360 rows
  let el = await readAgain(m);
  const asked = (tree) => texts(tree).filter((x) => /^question \d+$/.test(x));
  assert.equal(asked(el).length, 120);
  at(m, 1600); at(m, 100);
  el = draw();
  assert.equal(asked(el).length, 120);
  said.get("s-home").push(...pairs(150, 160));
  el = await readAgain(m);
  assert.deepEqual([asked(el)[0], asked(el).at(-1)], ["question 30", "question 149"]);
  assert.match(textOf(byId(el, "chat-latest")), /Latest ↓/);
  el = press(m, el, "chat-newer");
  assert.equal(asked(el).at(-1), "question 159");
});

// Up, a turn ends, away and back: the same rows, the same place.
test("a switch away and back keeps the drawn part where the reader was", async () => {
  const m = await upInALongOne(400);
  at(m, 12);
  let el = press(m, m.draw(), "chat-earlier");
  assert.deepEqual(messages(el), seq(100, 338));
  at(m, 700);
  m.v.pick("clerk", m.cx); await idle(); m.draw();
  more(400, 100);
  m.v.pick("scout", m.cx); await idle(); el = m.draw();
  assert.deepEqual(messages(el), seq(100, 338));
  assert.equal(handle(m.v).y, 700);
  el = press(m, el, "chat-latest");
  assert.equal(messages(el).at(-1), "s-home message 499");
});

// ---- a read that is late, or fails ----

test("a new session under the chat gets its own time to be read before it is called slow", async () => {
  const m = await shown();
  const { v, cx } = m, now = Date.now;
  let later = 0;
  Date.now = () => now() + later;
  try {
    v.slow(cx);
    later = 120000; // the chat has been open a long time
    v.bots = [bot("scout", { session: "s-new" }), v.bots[1]];
    write("s-new", 1);
    const open = gate("s-new");
    v.slow(cx);
    assert.equal(v.readError ?? null, null);
    later += 120000;
    v.slow(cx);
    assert.match(v.readError.text, /taking long/);
    open();
    await idle();
  } finally { Date.now = now; }
});

test("a history, skills or topic list that can't be read says so, not that there is none", async () => {
  const m = await shown();
  const { v, cx, draw } = m, S = await mod("bots/store.js");
  await makeBot("scout");
  await mkdir(`${S.stateDir(v.bots[0])}/memory-history.jsonl`, { recursive: true }); // a folder where the file is
  const chats = sh;
  sh = async (args) => (/\.claude\/skills|\$1\/memory/.test(String(args[1])) ? { code: 2, stdout: "", stderr: "Permission denied" } : chats(args));
  v.tab("memory", cx); v.memTab = "history";
  await v.reloadPanel(cx); await idle();
  let shownText = textOf(draw());
  assert.match(shownText, /Couldn't read the history/);
  assert.doesNotMatch(shownText, /No changes yet/);
  v.memTab = "knows";
  assert.match(textOf(draw()), /Couldn't read the topic files: Permission denied/);
  v.tab("settings", cx);
  await idle();
  shownText = textOf(draw());
  assert.match(shownText, /Couldn't read the skills: Permission denied/);
  assert.doesNotMatch(shownText, /no skills of its own yet/);
});

test("a room that can't be read is an error, not an empty room", async () => {
  const m = await shown();
  const { v, cx, draw } = m;
  v.groups = [{ id: "g1", name: "Pair", members: ["scout", "clerk"], reply: { kind: "mentions" } }];
  sh = async (args) => (String(args[1]).includes("tail -n") ? { code: 1, stdout: "", stderr: "Permission denied" } : { code: 0, stdout: "", stderr: "" });
  v.reload = async () => { try { await v.loadRoom(); } catch (e) { v.roomFailed(e); } };
  v.openGroup("g1", cx);
  await idle();
  const shownText = textOf(draw());
  assert.match(shownText, /Couldn't read the room: Permission denied/);
  assert.doesNotMatch(shownText, /Start a conversation/);
});

test("closing a screen-only agent's chat says what is lost", async () => {
  const m = await shown();
  const { v, cx, draw } = m;
  const tip = () => byId(draw(), "chat-close-c1").$calls.find(([n]) => n === "tooltip")[1][0];
  v.selectChat("c1", cx); await idle();
  assert.match(tip(), /reopen it/);
  (await mod("bots/store.js")).registerAgents([{ key: "aider", name: "Aider", installed: true, run: ["aider"] }]);
  v.bots = [{ ...SCOUT(), agent: "aider" }, v.bots[1]];
  assert.match(tip(), /not kept/);
});

// ---- what one bot was being asked does not reach the next ----

test("Save does nothing until the file of the bot now shown is in the editor", async () => {
  const m = await shown();
  const { v, cx } = m;
  const scout = await makeBot("scout"), clerk = await makeBot("clerk");
  v.pick("scout", cx, "home", "soul"); await idle();
  assert.equal(v.editor.value(), "# scout\n\nA test bot.\n");
  v.pick("clerk", cx, "home", "soul");
  v.save(cx); // before clerk's file has come
  await idle();
  assert.equal(await readFile(`${clerk}/SOUL.md`, "utf8"), "# clerk\n\nA test bot.\n");
  assert.equal(await readFile(`${scout}/SOUL.md`, "utf8"), "# scout\n\nA test bot.\n");
});

test("a file read that comes back after the bot is switched away is dropped", async () => {
  const m = await shown();
  const { v } = m;
  await makeBot("scout"); await makeBot("clerk");
  v.sel = "scout"; v.side = "soul";
  const read = v.show();
  v.sel = "clerk";
  await read;
  assert.notEqual(v.shownFile, "scout/soul");
  assert.doesNotMatch(v.editor.value(), /scout/);
});

test("opening or folding a turn leaves a reader who is no longer at the end where they are", async () => {
  const m = await shown({ "s-home": 0 });
  const { v, cx, draw } = m;
  said.set("s-home", turnLines("s-home", 3));
  await readAgain(m);
  at(m, 1600);
  const h = handle(v);
  fire(walk(draw()).find((e) => e.$calls.some(([n, a]) => n === "id" && String(a[0]).startsWith("turn-"))), "on_click", {}, cx);
  h.content = 2400; // it opened below them
  cx.tick(60);
  const n = scrolls(h);
  append("s-home", "after-open", "something new");
  const el = await readAgain(m);
  assert.equal(scrolls(h), n);
  assert.ok(byId(el, "chat-latest"));
});

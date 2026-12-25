// The screens for finding, automations and chats as they are drawn, over stand-ins for the UI
// library: what a key or a press does, and what it must not do.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, reset, mod, createContext, idle, walk, texts, byId, fire } from "./support/harness.mjs";

globalThis.window = { viewport_size: () => ({ width: 1200, height: 900 }), focus_next() {}, focus_prev() {} };

const [Find, FindView, Auto, Chats, Sched, K, Words] = await Promise.all(["find", "findview", "autoview", "chatsview", "schedule", "kit", "unsaved"].map((n) => mod(`bots/${n}.js`)));

const T = { background: "#ffffff", foreground: "#111111", border: "#dddddd", input: "#cccccc", raised: "#f5f5f5", surface: "#ffffff", popover: "#ffffff", hover: "#eeeeee",
  selected: "#e8e8e8", solid: "#111111", solid_foreground: "#ffffff", accent: "#2563eb", accent_foreground: "#ffffff", muted: "#666666", dim: "#999999",
  ansi1: "#cf222e", ansi2: "#1a7f37", ansi3: "#9a6700", working: "#d97706", attention: "#ea580c", chrome: "#fafafa" };
const idOf = (e) => String(e.$calls.find(([n]) => n === "id")?.[1][0] ?? "");
const ids = (el) => walk(el).map(idOf).filter(Boolean);
// (The kit ends the id of a part of a dialog's frame with "~n": "auto-foot~5" is "auto-foot".)
const get = (el, id) => { const found = typeof id === "string" ? byId(el, id) ?? walk(el).find((e) => idOf(e).startsWith(`${id}~`)) : walk(el).find((e) => id.test(idOf(e))); assert.ok(found, `no ${id} in ${ids(el).join(" ")}`); return found; };
const press = (el, id, cx) => fire(get(el, id), "on_click", {}, cx);
const said = (el) => texts(el).join("\n");
const settle = async (cx) => { for (let i = 0; i < 4; i++) { await idle(); await Promise.all(cx.spawned); } if (cx.failures.length) throw cx.failures[0]; };
const type = (field, value, cx) => { field.set_value(value); field.fire("change", {}, cx); };
const NOW = new Date("2027-05-10T12:00:00").getTime();

// ---- the palette ----

const bot = (slug, name, more = {}) => ({ slug, name, home: `/h/${slug}`, paused: false, chats: [{ id: "c1", title: `${name} kế hoạch`, agent: "claude" }], closed: [], rooms: [], ...more });
const listOf = (bots) => Find.index(Find.entries({ bots, shortcuts: { new: "ctrl-shift-n" } }));
function palette(bots = [bot("scout", "Scout"), bot("clerk", "Thư ký")]) {
  reset();
  const cx = createContext(), state = FindView.findState(cx), ran = [];
  let closed = 0;
  const on = { run: (e) => ran.push(e.command), close: () => closed++ };
  const data = { indexed: listOf(bots), recent: {} };
  const draw = () => FindView.findView(T, state, data, on);
  const lit = (el) => walk(el).filter((e) => e.$calls.some(([n, a]) => n === "aria_selected" && a[0])).map(idOf);
  return { cx, state, ran, on, data, draw, lit, closed: () => closed, key: (k) => FindView.findKey(state, k, on, cx) };
}

test("the arrows move one light, Enter runs that row once, Esc closes", () => {
  const p = palette();
  type(p.state.input, "scout", p.cx);
  const first = p.lit(p.draw());
  assert.equal(first.length, 1);
  p.key("down");
  const second = p.lit(p.draw());
  assert.equal(second.length, 1);
  assert.notDeepEqual(second, first);
  p.state.scroll.view = 400;
  p.key("enter");
  p.key("enter");
  assert.deepEqual(p.ran, [p.state.shown[1].entry.command]);
  p.key("escape");
  assert.equal(p.closed(), 1);
});

test("Enter does not run a row that was wheeled out of sight; it brings it back", () => {
  const p = palette();
  p.draw();
  Object.assign(p.state.scroll, { view: 100, y: 500 });
  p.key("enter");
  assert.deepEqual(p.ran, []);
  assert.equal(p.state.scroll.scrolled.at(-1), 0);
  p.state.scroll.y = 0;
  p.key("enter");
  assert.equal(p.ran.length, 1);
});

test("a row's id is what it says, and the light stays with its entry when the list changes", () => {
  const p = palette();
  type(p.state.input, "scout", p.cx);
  const before = ids(p.draw()).filter((i) => i.startsWith("find-action:pause"));
  assert.equal(before.length, 1);
  while (!p.state.shown[p.state.at].entry.id.startsWith("action:pause")) { p.key("down"); p.draw(); }
  p.data.indexed = listOf([bot("aaa", "Scout đầu"), bot("scout", "Scout", { paused: true }), bot("clerk", "Thư ký")]);
  const el = p.draw();
  assert.equal(byId(el, before[0]), undefined, "Pause and Resume are not the same button");
  assert.equal(p.state.shown[p.state.at].entry.id, "action:pause/scout");
});

test("typing looks at once, and Enter runs nothing that isn't drawn yet", () => {
  const p = palette();
  p.draw();
  p.state.scroll.view = 400;
  type(p.state.input, "scout", p.cx);
  assert.equal(p.state.made.text, "scout");
  p.key("enter");
  assert.deepEqual(p.ran, []);
  p.draw();
  p.key("enter");
  assert.equal(p.ran.length, 1);
});

test("what matched is bold in the title, and no entry removes anything", () => {
  const p = palette();
  type(p.state.input, "ke hoach", p.cx);
  const el = p.draw();
  assert.ok(walk(el).some((e) => e.$calls.some(([n]) => n === "font_bold") && texts(e).join("") === "kế"));
  for (const { entry } of p.data.indexed) assert.doesNotMatch(entry.command, /delete|remove|reset|clear|rename/);
  assert.equal(FindView.keyName("ctrl-shift-space"), "Ctrl+Shift+Space");
});

// ---- automations ----

const AUTO = { file: "daily.json", name: "Báo cáo", cron: "30 9 * * *", at: null, atText: "", prompt: "Write the report", enabled: true, runsIn: "new", react: false, item: null, valid: true };
function automations({ again = false, ...more } = {}) {
  if (!again) { Words.flush(); reset(); }
  const cx = createContext(), state = Auto.autoState(cx), calls = [], bin = new Map();
  const on = Object.fromEntries(["save", "run", "pause", "open", "close"].map((k) => [k, async (...a) => { calls.push([k, ...a.slice(0, -1)]); }]));
  const data = { name: "Scout", slug: "scout", paused: false, autos: [AUTO], runs: [], now: NOW, ...more };
  on.remove = async (auto, at) => { calls.push(["remove", auto, at]); bin.set(`${auto.file}@${at}`, auto); data.autos = data.autos.filter((x) => x.file !== auto.file); data.deleted = [...(data.deleted ?? []), { key: auto.file, name: auto.name, at }]; };
  on.restore = async ({ key, at }) => { calls.push(["restore", key, at]); data.deleted = data.deleted.filter((d) => d.key !== key || d.at !== at); if (bin.has(`${key}@${at}`)) data.autos = [...data.autos, bin.get(`${key}@${at}`)]; };
  const draw = () => Auto.autoView(T, state, data, on);
  draw();
  return { cx, state, calls, data, on, draw, press: (id) => press(draw(), id, cx), made: (k) => calls.filter((c) => c[0] === k) };
}
const undos = (el) => ids(el).filter((i) => /-undo-/.test(i));
const esc = (el, id, action, cx) => fire(get(el, id), `on_action:${action}`, {}, cx);

test("a new automation is saved only when nothing is wrong, and says what is", async () => {
  const a = automations();
  a.press("auto-new");
  a.press("auto-save");
  assert.match(said(a.draw()), /Give it a name\./);
  assert.match(said(a.draw()), /Say what the bot should do\./);
  type(a.state.name, "Sáng", a.cx);
  type(a.state.prompt, "Đọc thư", a.cx);
  type(a.state.time, "25:00", a.cx);
  a.press("auto-save");
  assert.match(said(a.draw()), /Time: hours and minutes/);
  assert.deepEqual(a.made("save"), []);
  type(a.state.time, "07:15", a.cx);
  assert.match(said(a.draw()), /Tue, May 11, 7:15 AM/);
  a.press("auto-save");
  await settle(a.cx);
  const [, form] = a.made("save")[0];
  assert.deepEqual([form.name, form.prompt, form.when.kind, form.when.time], ["Sáng", "Đọc thư", "daily", "07:15"]);
  assert.equal(a.state.form, null, "back on the list");
});

test("Run now waits for unsaved changes, and leaving with them asks first", async () => {
  const a = automations();
  a.press("auto-row-daily.json");
  get(a.draw(), "auto-now-daily.json-false");
  press(a.draw(), "auto-now-daily.json-false", a.cx);
  await settle(a.cx);
  assert.equal(a.made("run").length, 1);
  type(a.state.prompt, "Something else", a.cx);
  assert.equal(get(a.draw(), "auto-now-daily.json-true").$on.on_click, undefined);
  a.press("auto-back");
  assert.ok(a.state.form, "still in the editor");
  assert.match(said(a.draw()), /Leave without saving\?/);
  a.press("auto-discard");
  assert.equal(a.state.form, null);
  assert.deepEqual(a.made("save"), []);
});

test("a delete is carried out at the press, and each one has its own Undo, which no time or toast takes away", async () => {
  const two = { ...AUTO, file: "weekly.json", name: "Tuần" };
  const a = automations({ autos: [AUTO, two] });
  a.press("auto-row-daily.json");
  a.press("auto-delete-daily.json");
  assert.deepEqual(a.made("remove").map((c) => c[1]), [AUTO], "at the press");
  assert.equal(byId(a.draw(), "auto-row-daily.json"), undefined);
  await settle(a.cx);
  a.press("auto-row-weekly.json");
  a.press("auto-delete-weekly.json");
  await settle(a.cx);
  a.cx.tick(K.TOAST_MS);
  assert.equal(undos(a.draw()).length, 2);
  assert.match(said(get(a.draw(), "auto-foot")), /Deleted “Tuần”[\s\S]*Deleted “Báo cáo”/);
  press(a.draw(), /-undo-daily\.json/, a.cx);
  await settle(a.cx);
  assert.deepEqual(a.made("restore").map((c) => c[1]), ["daily.json"]);
  get(a.draw(), "auto-row-daily.json");
  assert.equal(undos(a.draw()).length, 1);
});

test("a screen opened again still offers Undo, and a re-created name shows beside it", async () => {
  const a = automations({ autos: [AUTO], deleted: [{ key: "daily.json", name: "Cũ", at: 5 }] });
  get(a.draw(), "auto-row-daily.json");
  press(a.draw(), /-undo-daily\.json/, a.cx);
  await settle(a.cx);
  assert.deepEqual(a.made("restore"), [["restore", "daily.json", 5]]);
  a.press("auto-row-daily.json");
  a.press("auto-delete-daily.json");
  await settle(a.cx);
  a.data.autos = [AUTO];
  get(a.draw(), "auto-row-daily.json");
});

test("Undo pressed while the delete is under way waits for it; a delete that failed brings the row back", async () => {
  const a = automations();
  let done;
  const real = a.on.remove;
  a.on.remove = (auto, at) => new Promise((ok) => { done = () => ok(real(auto, at)); });
  a.press("auto-row-daily.json");
  a.press("auto-delete-daily.json");
  press(a.draw(), /-undo-daily\.json/, a.cx);
  await idle();
  assert.deepEqual(a.made("restore"), []);
  done();
  await settle(a.cx);
  assert.equal(a.made("restore").length, 1);
  get(a.draw(), "auto-row-daily.json");
  a.on.remove = async () => { throw new Error("no room"); };
  a.press("auto-row-daily.json");
  a.press("auto-delete-daily.json");
  await settle(a.cx);
  get(a.draw(), "auto-row-daily.json");
  assert.match(said(a.draw()), /wasn't deleted\. no room/);
  assert.equal(undos(a.draw()).length, 0);
});

test("words typed for a deleted one follow it to the name it comes back under, not to one made since", async () => {
  const a = automations();
  a.press("auto-row-daily.json");
  type(a.state.prompt, "Lời chưa lưu", a.cx);
  a.press("auto-delete-daily.json");
  await settle(a.cx);
  // The bot made one of the same name meanwhile: Undo brings the old one back as another file.
  const fresh = { ...AUTO, prompt: "Mới" }, back = { ...AUTO, file: "daily-2.json" };
  a.data.autos = [fresh];
  a.on.restore = async () => { a.data.autos = [fresh, back]; a.data.deleted = []; return "daily-2.json"; };
  press(a.draw(), /-undo-daily\.json/, a.cx);
  await settle(a.cx);
  a.press("auto-row-daily.json");
  assert.equal(a.state.prompt.value(), "Mới");
  a.press("auto-back");
  a.press("auto-row-daily-2.json");
  assert.equal(a.state.prompt.value(), "Lời chưa lưu");
  a.press("auto-save");
  await settle(a.cx);
  assert.equal(a.made("save")[0][1].file, "daily-2.json", "never over the new one");
});

test("a delete that fails leaves the unsaved words where they were", async () => {
  const a = automations();
  a.on.remove = async () => { throw new Error("no room"); };
  a.press("auto-row-daily.json");
  type(a.state.prompt, "Lời chưa lưu", a.cx);
  a.press("auto-delete-daily.json");
  await settle(a.cx);
  a.press("auto-row-daily.json");
  assert.equal(a.state.prompt.value(), "Lời chưa lưu");
});

test("pausing is applied at once, is no unsaved change, and its switch's id holds its state", async () => {
  const a = automations();
  a.press("auto-row-daily.json");
  a.press("auto-enabled-daily.json-true");
  await settle(a.cx);
  assert.deepEqual(a.made("pause"), [["pause", AUTO, false]]);
  assert.equal(Auto.unsaved(a.state), false);
  get(a.draw(), "auto-enabled-daily.json-false");
});

test("the history says when, how long, what came of it, and opens its chat", async () => {
  const run = { name: "Báo cáo", outcome: "failed", at: NOW - 3600000, ended: NOW - 3540000, took: 60000, text: "Couldn't log in.", session: "s1", chat: null };
  const a = automations({ runs: [run, { ...run, name: "other", text: "not this one" }] });
  a.press("auto-row-daily.json");
  assert.match(said(a.draw()), /11:00 AM · Failed/);
  press(a.draw(), /^auto-run-/, a.cx);
  assert.match(said(a.draw()), /Couldn't log in\./);
  assert.doesNotMatch(said(a.draw()), /not this one/);
  press(a.draw(), /^auto-open-/, a.cx);
  await settle(a.cx);
  assert.equal(a.made("open")[0][1], run);
});

// ---- chats ----

const rows = (n) => [{ chat: "home", title: "Home Chat", closed: false, session: "s", at: NOW, path: "p" },
  ...Array.from({ length: n }, (_, i) => ({ chat: `c${i}`, title: `Chat số ${i}`, closed: i === 1, session: `s${i}`, at: NOW - i * 1000, path: "p" }))];
function chats(n = 3, { again = false, ...more } = {}) {
  if (!again) { Words.flush(); reset(); }
  const cx = createContext(), state = Chats.chatsState(cx), calls = [], bin = new Map();
  const note = (k, answer) => async (...a) => { calls.push([k, ...a.filter((x) => x !== cx)]); return answer; };
  const on = { open: note("open"), rename: note("rename"), remove: note("remove"), export: note("export", { path: "D:/x/Scout - a.md" }),
    messages: note("messages", [{ id: "u1", role: "user", text: "Lên kế hoạch", at: NOW }]), fork: note("fork", { chat: "c9", draft: "again" }), search: note("search", { rows: [] }), more: note("more"), close: note("close") };
  const data = { name: "Scout", slug: "scout", rows: rows(n), previews: new Map([["c0", { role: "user", text: "xin chào", at: NOW }]]), now: NOW, ...more };
  on.remove = async (chat, at) => { calls.push(["remove", chat, at]); const row = data.rows.find((r) => r.chat === chat); bin.set(`${chat}@${at}`, row); data.rows = data.rows.filter((r) => r !== row); data.deleted = [...(data.deleted ?? []), { key: chat, name: row.title, at }]; };
  on.restore = async ({ key, at }) => { calls.push(["restore", key, at]); data.deleted = data.deleted.filter((d) => d.key !== key || d.at !== at); if (bin.has(`${key}@${at}`)) data.rows = [...data.rows, bin.get(`${key}@${at}`)]; };
  const draw = () => Chats.chatsView(T, state, data, on);
  draw();
  return { cx, state, calls, on, data, draw, press: (id) => press(draw(), id, cx), made: (k) => calls.filter((c) => c[0] === k) };
}

const rowIds = (el) => ids(el).filter((i) => i.startsWith("chat-row-") && !i.endsWith("-trailing"));
test("a chat's row is its own whatever the order, and pages come thirty at a time", () => {
  const c = chats(100);
  const first = rowIds(c.draw());
  assert.equal(first.length, Chats.PAGE);
  assert.match(said(c.draw()), /You: xin chào/);
  c.data.rows = [...c.data.rows].reverse();
  assert.ok(rowIds(c.draw()).every((i) => i.endsWith("Chat số " + i.split("-")[2].slice(1)) || i.endsWith("Home Chat")));
  c.press("chats-more");
  assert.equal(rowIds(c.draw()).length, 2 * Chats.PAGE);
  assert.equal(c.made("more")[0][1].length, Chats.PAGE);
});

test("typing searches once, after the last letter, and an older search says nothing", async () => {
  const c = chats(3);
  let late;
  c.on.search = async (text, opts) => { c.calls.push(["search", text]); if (text === "ke") { await new Promise((r) => { late = () => { opts.onRows([{ chat: "c2", title: "Chat số 2", hits: [] }]); r(); }; }); } return { rows: [{ chat: "c0", title: "Chat số 0", ranges: [[0, 4]], hits: [{ id: "m1", role: "bot", snippet: "Đây là kế hoạch", ranges: [[7, 9]] }] }] }; };
  c.draw();
  type(c.state.search, "k", c.cx);
  type(c.state.search, "ke", c.cx);
  c.cx.tick(200);
  await idle();
  type(c.state.search, "kế", c.cx);
  c.cx.tick(200);
  await idle();
  await idle();
  late();
  await settle(c.cx);
  assert.deepEqual(c.made("search").map((x) => x[1]), ["ke", "kế"]);
  const el = c.draw();
  assert.ok(byId(el, "chat-hit-c0-m1"));
  assert.equal(byId(el, "chat-row-c2-Chat số 2"), undefined);
  press(el, "chat-fork-at-c0-m1", c.cx);
  await settle(c.cx);
  assert.deepEqual(c.made("fork")[0].slice(1), ["c0", "m1"]);
  assert.deepEqual(c.made("open")[0].slice(1), ["c9", null, "again"]);
});

test("the Home Chat and a closed chat offer only what works on them", () => {
  const c = chats(3);
  c.press("chat-more-home");
  assert.equal(byId(c.draw(), "chat-rename-home"), undefined);
  assert.equal(byId(c.draw(), "chat-delete-home"), undefined);
  get(c.draw(), "chat-export-home");
  c.press("chat-more-c1");
  get(c.draw(), "chat-rename-c1");
  assert.equal(byId(c.draw(), "chat-delete-c1"), undefined, "closed");
  c.data.claude = false;
  assert.equal(byId(c.draw(), "chat-fork-c1"), undefined);
  assert.equal(byId(c.draw(), "chat-export-c1"), undefined);
});

test("rename, fork from a message, export and a delete that can be undone", async () => {
  const c = chats(3);
  c.press("chat-more-c0");
  c.press("chat-rename-c0");
  type(c.state.name, "  Tên mới ", c.cx);
  c.press("chat-name-save");
  await settle(c.cx);
  assert.deepEqual(c.made("rename")[0].slice(1), ["c0", "Tên mới"]);
  c.press("chat-more-c0");
  c.press("chat-fork-c0");
  await settle(c.cx);
  c.press("chat-from-c0-u1");
  await settle(c.cx);
  assert.deepEqual(c.made("fork")[0].slice(1), ["c0", "u1"]);
  c.press("chat-more-c0");
  c.press("chat-export-c0");
  assert.match(said(c.draw()), /Secrets may remain\. Read the file before you share it\./);
  assert.deepEqual(c.made("export"), [], "asked first");
  c.press("chat-export-go");
  await settle(c.cx);
  assert.deepEqual(c.made("export")[0].slice(1, 3), ["c0", { commands: false }]);
  assert.match(said(c.draw()), /Saved Scout - a\.md\. Read it before you share it\./);
  c.press("chat-export-c0");
  c.press("chat-export-commands");
  c.press("chat-export-go");
  await settle(c.cx);
  assert.deepEqual(c.made("export")[1].slice(1, 3), ["c0", { commands: true }]);
  c.press("chat-export-c0");
  esc(c.draw(), "chats-view", "bots-chats::escape", c.cx);
  assert.equal(byId(c.draw(), "chat-export-go"), undefined);
  get(c.draw(), "chat-export-c0");
  // The actions stayed open after the export, under the keyboard.
  c.press("chat-delete-c0");
  assert.deepEqual(c.made("remove").map((x) => x[1]), ["c0"], "at the press");
  assert.equal(byId(c.draw(), "chat-row-c0-Chat số 0"), undefined);
  await settle(c.cx);
  c.press("chat-more-c2");
  c.press("chat-export-c2");
  c.press("chat-export-go");
  await settle(c.cx);
  assert.equal(undos(c.draw()).length, 1, "another toast takes no Undo away");
  press(c.draw(), /-undo-c0/, c.cx);
  await settle(c.cx);
  get(c.draw(), "chat-row-c0-Chat số 0");
});

// ---- a search through every chat ----

const hitRow = (i, more = {}) => ({ chat: `c${i}`, title: `Chat số ${i}`, at: NOW - i * 1000, ranges: null, hits: [{ id: `m${i}`, role: "bot", snippet: "kế hoạch", ranges: [[0, 2]] }], ...more });
/** A search whose batches are given by hand. */
function byHand(n = 50) {
  const c = chats(n), runs = [];
  c.on.search = (text, opts) => new Promise((done) => runs.push({ text, opts, step: (rows, searched, total = 500) => opts.onRows(rows, { searched, total }), done: (rows, searched, total = 500, partial = searched < total) => done({ rows, searched, total, partial }) }));
  const look = async (word) => { type(c.state.search, word, c.cx); c.cx.tick(200); await idle(); return runs.at(-1); };
  return { ...c, look, runs, escape: () => fire(c.draw(), "on_action:bots-chats::escape", {}, c.cx) };
}
const order = (el) => ids(el).filter((i) => /^chat-(row|hit|also)-/.test(i) && !i.endsWith("-trailing"));

test("a search goes through every chat: what comes is added below, and how far it is is said", async () => {
  const c = byHand(), run = await c.look("kế");
  assert.equal(run.opts.budget, Infinity);
  assert.equal(run.opts.limit, Infinity);
  const titled = hitRow(9, { ranges: [[0, 4]], hits: [] });
  run.step([titled], 0);
  run.step([titled, hitRow(2)], 40);
  const first = order(c.draw());
  assert.match(said(c.draw()), /Searching… 40 of 500 chats/);
  // A later batch gives words to the chat found by its name: they are added below, not put into its row.
  const later = { ...titled, hits: hitRow(9).hits };
  run.step([later, hitRow(2), hitRow(30)], 80);
  const second = order(c.draw());
  assert.deepEqual(second.slice(0, first.length), first);
  assert.deepEqual(second.slice(first.length), ["chat-also-c9", "chat-hit-c9-m9", "chat-row-c30-Chat số 30", "chat-hit-c30-m30"]);
  run.done([later, hitRow(2), hitRow(30)], 500);
  await settle(c.cx);
  assert.deepEqual(order(c.draw()), second);
  assert.match(said(c.draw()), /Searched all 500 chats/);
});

test("nothing is said to be not found before every chat has been looked at", async () => {
  const c = byHand(), run = await c.look("zz");
  run.step([], 40);
  assert.doesNotMatch(said(c.draw()), /Nothing found/);
  run.done([], 460);
  await settle(c.cx);
  assert.match(said(c.draw()), /40 of 500 chats couldn't be searched/);
  assert.match(said(c.draw()), /Nothing found in the chats that could be read/);
});

test("Esc stops a search and keeps what it showed; a new word, and closing, stop it too", async () => {
  const c = byHand(), run = await c.look("kế");
  run.step([hitRow(2)], 40);
  c.escape();
  assert.ok(run.opts.stop());
  assert.equal(c.state.search.value(), "kế");
  assert.match(said(c.draw()), /Stopped after 40 of 500 chats/);
  assert.deepEqual(order(c.draw()), ["chat-row-c2-Chat số 2", "chat-hit-c2-m2"]);
  run.done([hitRow(2), hitRow(3)], 80);
  await settle(c.cx).catch(() => {});
  assert.equal(order(c.draw()).length, 2);
  c.escape();
  assert.equal(c.state.search.value(), "");
  const next = await c.look("hoạch");
  const other = await c.look("số");
  assert.ok(next.opts.stop());
  assert.ok(!other.opts.stop());
  press(c.draw(), "chats-close", c.cx);
  assert.ok(other.opts.stop());
});

test("a skipped run says why, without being opened", () => {
  const a = automations({ runs: [{ name: "Báo cáo", outcome: "skipped", at: NOW - 3600000, ended: NOW - 3600000, took: null, text: "Scout is paused, so Herdr skipped this run.", session: null, chat: null }] });
  a.press("auto-row-daily.json");
  assert.match(said(a.draw()), /Skipped\n[\s\S]*Scout is paused, so Herdr skipped this run\./);
});

// The body scrolls and Save doesn't: what Save refuses is said beside it, and nothing above it moves.
test("why Save refused is said beside Save, not at the top of the form", () => {
  const a = automations();
  a.press("auto-row-daily.json");
  type(a.state.time, "25:00", a.cx);
  const before = get(a.draw(), "auto-body");
  a.press("auto-save");
  const el = a.draw();
  assert.match(said(get(el, "auto-foot")), /Time: hours and minutes/);
  assert.equal(walk(get(el, "auto-body")).filter((e) => idOf(e).startsWith("auto-failed")).length, 0);
  assert.equal(walk(get(el, "auto-body")).filter((e) => idOf(e)).length, walk(before).filter((e) => idOf(e)).length);
  // Put right, the message goes.
  type(a.state.time, "07:15", a.cx);
  assert.doesNotMatch(said(get(a.draw(), "auto-foot")), /Time:/);
});

test("a new automation has the keyboard in its name; opening one takes no field", () => {
  const a = automations();
  a.press("auto-row-daily.json");
  assert.equal(a.state.name.focused, false);
  a.press("auto-back");
  a.press("auto-new");
  assert.equal(a.state.name.focused, true);
});

test("choosing how it repeats never starts with a number that is refused", () => {
  const a = automations();
  a.press("auto-new");
  const choose = (label) => {
    a.state.menu.open = true;
    const item = walk(a.draw()).find((e) => idOf(e).startsWith("auto-kind-menu") && e.$calls.some(([n]) => n === "on_click") && texts(e).includes(label));
    assert.ok(item, `no ${label} in ${ids(a.draw()).join(" ")}`);
    fire(item, "on_click", {}, a.cx);
    return said(a.draw());
  };
  assert.doesNotMatch(choose("Every few hours"), /a whole number/);
  assert.equal(a.state.every.value(), "2");
  assert.doesNotMatch(choose("Every few minutes"), /a whole number/);
  // A number that suits the new kind stays.
  assert.equal(a.state.every.value(), "2");
});

// An overlay is a new view each time: it takes the keyboard, and keeps it when what was pressed
// goes away, so Esc and Tab are heard without a click first.
test("automations: the keyboard is in the dialog from the start and after what was pressed is gone", () => {
  const a = automations();
  const at = a.state.dialog.start;
  a.cx.tick(50);
  assert.equal(at.focused, true, "on opening");
  const after = (what, id) => { at.focused = false; a.press(id); assert.equal(at.focused, true, what); };
  after("a row", "auto-row-daily.json");
  after("the switch, whose id changes", "auto-enabled-daily.json-true");
  after("back to the list", "auto-back");
  a.press("auto-row-daily.json");
  type(a.state.name, "khác", a.cx);
  a.press("auto-back");
  after("Keep editing", "auto-stay");
  a.press("auto-back");
  after("Discard", "auto-discard");
  a.press("auto-row-daily.json");
  after("Delete", "auto-delete-daily.json");
});

test("automations: after Save the keyboard stays", async () => {
  const a = automations();
  a.press("auto-row-daily.json");
  type(a.state.name, "khác", a.cx);
  a.state.dialog.start.focused = false;
  a.press("auto-save");
  await settle(a.cx);
  assert.equal(a.state.dialog.start.focused, true);
});

test("chats: opening takes the search field; closing a rename, a fork list or a menu keeps the keyboard", async () => {
  const c = chats();
  c.cx.tick(50);
  assert.equal(c.state.search.focused, true, "on opening");
  const at = c.state.dialog.start;
  const after = async (what, id) => { at.focused = false; c.press(id); await settle(c.cx); assert.equal(at.focused, true, what); };
  c.press("chat-more-c0");
  c.press("chat-rename-c0");
  assert.equal(c.state.name.focused, true);
  await after("Cancel of a rename", "chat-name-cancel");
  c.press("chat-more-c0");
  c.press("chat-rename-c0");
  await after("Save of a rename", "chat-name-save");
  c.press("chat-more-c0");
  c.press("chat-fork-c0");
  get(c.draw(), "chat-fork-c0");
  await after("Cancel of the fork list", "chat-fork-close");
  await after("Delete", "chat-delete-c0");
});

// ---- words not saved ----

test("typing is written down after a pause, not at every letter, and at once when the screen goes", () => {
  const a = automations(), written = () => JSON.stringify(fake.shared.get("bots.unsaved") ?? {});
  a.press("auto-row-daily.json");
  for (const name of ["Đ", "Đổ", "Đổi"]) type(a.state.name, name, a.cx);
  assert.equal(written(), "{}", "every mod redraws at each write");
  a.cx.tick(Words.PAUSE);
  assert.match(written(), /Đổi/);
  type(a.state.name, "Đổi nữa", a.cx);
  Words.flush();
  assert.match(written(), /Đổi nữa/);
  a.press("auto-back");
  a.press("auto-discard");
  assert.equal(written(), "{}", "dropped at once");
});

test("an automation typed and not saved is offered again on opening, however the screen went", async () => {
  const a = automations();
  a.press("auto-row-daily.json");
  type(a.state.name, "Đổi dở", a.cx);
  // The screen goes without a word to the view: a click beside it, the window, the app.
  const b = automations({ again: true });
  assert.match(said(b.draw()), /Unsaved changes/);
  b.press("auto-row-daily.json");
  assert.equal(b.state.form.name, "Đổi dở");
  assert.equal(Auto.unsaved(b.state), true);
  b.press("auto-back");
  b.press("auto-discard");
  assert.doesNotMatch(said(automations({ again: true }).draw()), /Unsaved changes/);
});

test("a new automation not saved is offered again, and goes once it is saved", async () => {
  const a = automations();
  a.press("auto-new");
  type(a.state.name, "Mới", a.cx);
  type(a.state.prompt, "Đọc thư", a.cx);
  const b = automations({ again: true });
  assert.match(said(b.draw()), /Not saved yet/);
  b.press("auto-draft");
  assert.deepEqual([b.state.form.name, b.state.form.prompt], ["Mới", "Đọc thư"]);
  b.press("auto-save");
  await settle(b.cx);
  assert.equal(byId(automations({ again: true }).draw(), "auto-draft"), undefined);
});

test("a chat's name typed and not saved stays offered: another row, Esc and closing keep it, Cancel drops it", () => {
  const c = chats();
  const rename = (x) => { x.press("chat-more-c0"); x.press("chat-rename-c0"); };
  rename(c);
  type(c.state.name, "Nửa chừng", c.cx);
  c.press("chat-more-c2");
  assert.match(said(c.draw()), /Unsaved name: “Nửa chừng”/);
  c.press("chat-more-c2");
  rename(c);
  assert.equal(c.state.name.value(), "Nửa chừng");
  esc(c.draw(), "chats-view", "bots-chats::escape", c.cx);
  assert.match(said(c.draw()), /Unsaved name: “Nửa chừng”/);
  const d = chats(3, { again: true });
  assert.match(said(d.draw()), /Unsaved name: “Nửa chừng”/);
  rename(d);
  assert.equal(d.state.name.value(), "Nửa chừng");
  d.press("chat-name-cancel");
  assert.doesNotMatch(said(d.draw()), /Unsaved name/);
});

// ---- the keyboard ----

test("what is pressed keeps its id, a click on nothing keeps the keyboard inside, and Undo is in the dialog", async () => {
  const c = chats();
  c.press("chat-more-c0");
  get(c.draw(), "chat-more-c0");
  for (const [el, id] of [[c.draw(), "chats-view"], [automations({ again: true }).draw(), "auto-view"]]) assert.ok(get(el, id).$calls.some(([n]) => n === "track_focus"), id);
  c.press("chat-delete-c0");
  await settle(c.cx);
  assert.equal(undos(get(c.draw(), "chats-foot")).length, 1);
  const a = automations();
  a.press("auto-new");
  a.state.advanced = true;
  a.press("auto-react");
  get(a.draw(), "auto-react");
  a.state.form.when = { ...a.state.form.when, kind: "weekly" };
  a.press("auto-day-2");
  get(a.draw(), "auto-day-2");
});

test("a click on the palette's blank space leaves the keyboard in the field", () => {
  const p = palette();
  p.state.input.focused = false;
  fire(get(p.draw(), "find"), "on_mouse_down:left", {}, p.cx);
  p.cx.tick(0);
  assert.equal(p.state.input.focused, true);
});

// ---- Run now ----

const disabled = (el, id) => get(el, id).$calls.some(([n, x]) => n === "disabled" && x[0]);
const tapOn = (a, id) => { if (get(a.draw(), id).$calls.some(([n]) => n === "on_click")) a.press(id); };

test("Run now runs once however often it is pressed, until that run is seen or refused", async () => {
  const id = "auto-now-daily.json-false";
  const a = automations();
  a.press("auto-row-daily.json");
  tapOn(a, id);
  await settle(a.cx);
  tapOn(a, id);
  await settle(a.cx);
  assert.equal(a.made("run").length, 1);
  assert.equal(disabled(a.draw(), id), true, "until the run is seen");
  a.press("auto-back");
  a.press("auto-row-daily.json");
  assert.equal(disabled(a.draw(), id), true, "opening it again changes nothing");
  a.data.runs = [{ name: "Báo cáo", outcome: "finished", at: Date.now() + 5, ended: Date.now() + 9, took: 4, text: "ok", session: "s", chat: null }];
  assert.equal(disabled(a.draw(), id), false);
  a.on.run = async () => { throw new Error("claude isn't installed"); };
  tapOn(a, id);
  await settle(a.cx);
  assert.equal(disabled(a.draw(), id), false, "refused");
  assert.match(said(a.draw()), /claude isn't installed/);
});

// ---- smaller things ----

test("a chat only partly searched is said, and nothing-found is not claimed", async () => {
  const c = byHand();
  type(c.state.search, "kế hoạch", c.cx);
  c.cx.tick(200);
  await idle();
  c.runs[0].done([], 500, 500, true);
  await settle(c.cx);
  assert.match(said(c.draw()), /Some chats couldn't be searched fully/);
  assert.match(said(c.draw()), /Nothing found in the chats that could be read/);
});

test("a save that lands late does not close what was opened since", async () => {
  const two = { ...AUTO, file: "weekly.json", name: "Tuần" };
  const a = automations({ autos: [AUTO, two] });
  let done;
  a.on.save = () => new Promise((ok) => { done = ok; });
  a.press("auto-row-daily.json");
  type(a.state.name, "khác", a.cx);
  a.press("auto-save");
  await idle();
  a.press("auto-back");
  a.press("auto-discard");
  a.press("auto-row-weekly.json");
  done();
  await settle(a.cx);
  assert.equal(a.state.form?.file, "weekly.json");
});

test("an automation changed while it was open is not written over without a word", async () => {
  const a = automations();
  a.press("auto-row-daily.json");
  type(a.state.name, "khác", a.cx);
  a.data.autos = [{ ...AUTO, prompt: "the bot's new words" }];
  a.press("auto-save");
  await settle(a.cx);
  assert.deepEqual(a.made("save"), []);
  assert.match(said(a.draw()), /changed while you had it open/);
  a.press("auto-save");
  await settle(a.cx);
  assert.equal(a.made("save").length, 1);
});

test("typing a cron line does not pull the field up, and past runs have their own heading", () => {
  const a = automations();
  a.press("auto-row-daily.json");
  a.state.advanced = true;
  const height = () => get(a.draw(), "auto-when").$calls.find(([n]) => n === "min_h")?.[1][0] ?? 0;
  // What the fields measured while they were there.
  fire(get(a.draw(), "auto-when"), "on_size_change", { width: 400, height: 50 }, a.cx);
  type(a.state.cron, "30 9 1 * *", a.cx);
  assert.ok(height() >= 50, String(height()));
  a.state.form.when = { ...a.state.form.when, kind: "once", date: "2027-06-01", time: "09:00" };
  assert.equal(said(a.draw()).split("\n").filter((x) => x === "Runs").length, 1);
});

test("however often Show more is pressed, a bounded number of chats is drawn, and the newer ones come back", () => {
  const c = chats(500);
  for (let i = 0; i < 8; i++) c.press("chats-more");
  assert.ok(rowIds(c.draw()).length <= Chats.MOST, String(rowIds(c.draw()).length));
  const seen = rowIds(c.draw())[0];
  c.press("chats-newer");
  assert.notEqual(rowIds(c.draw())[0], seen);
});

test("past runs are those of this automation's file, whatever it is called now", () => {
  const run = (more) => ({ outcome: "skipped", at: NOW - 3600000, ended: NOW - 3600000, took: null, session: null, chat: null, ...more });
  const a = automations({ runs: [run({ name: "old name", file: "daily.json", text: "kept after a rename" }), run({ name: "Báo cáo", file: "other.json", text: "a namesake's" }), run({ name: "Báo cáo", text: "from before files were noted" })] });
  a.press("auto-row-daily.json");
  assert.match(said(a.draw()), /kept after a rename/);
  assert.match(said(a.draw()), /from before files were noted/);
  assert.doesNotMatch(said(a.draw()), /a namesake's/);
});

// ---- the height of the dialogs ----

const bodyOf = (el, name) => walk(el).find((e) => e.$calls.some(([n, a]) => n === "id" && a[0] === `${name}-body`));
const range = (el, name) => ["min_h", "max_h"].map((what) => bodyOf(el, name).$calls.findLast(([n]) => n === what)?.[1][0]);
const fills = (el) => el.$calls.some(([n]) => n === "size_full" || n === "h_full" || n === "flex_1");

test("the chats dialog is as high as its list, between a floor and the window, and holds it while loading and searching", () => {
  const c = chats(2);
  assert.equal(fills(c.draw()), false, "the overlay is sized by it");
  const [floor, cap] = range(c.draw(), "chats");
  assert.ok(floor > 0 && floor < cap && cap < 900, `${floor} ${cap}`);
  const bars = () => walk(c.draw()).find((e) => e.$calls.some(([n, a]) => n === "id" && a[0] === "loading")).$kids?.length;
  const list = c.data.rows;
  c.data.rows = null;
  assert.deepEqual(range(c.draw(), "chats"), [floor, cap]);
  c.data.rows = list;
  // As high as the list is when the first letter is typed, until the box is empty again.
  c.state.dialog.scroll.viewport_size = () => ({ width: 560, height: 333 });
  type(c.state.search, "k", c.cx);
  assert.deepEqual(range(c.draw(), "chats"), [333, 333]);
  c.state.dialog.scroll.viewport_size = () => ({ width: 560, height: 120 });
  type(c.state.search, "ke", c.cx);
  assert.deepEqual(range(c.draw(), "chats"), [333, 333]);
  type(c.state.search, "", c.cx);
  assert.deepEqual(range(c.draw(), "chats"), [floor, cap]);
  // The messages of a fork need the room, and are read while it is held.
  c.press("chat-more-c0");
  c.press("chat-fork-c0");
  assert.deepEqual(range(c.draw(), "chats"), [cap, cap]);
});

test("the automations list is as high as its rows; the editor keeps the window's height", () => {
  const a = automations();
  assert.equal(fills(a.draw()), false);
  const [floor, cap] = range(a.draw(), "auto");
  assert.ok(floor > 0 && floor < cap && cap < 900, `${floor} ${cap}`);
  const list = a.data.autos;
  a.data.autos = null;
  assert.deepEqual(range(a.draw(), "auto"), [floor, cap]);
  a.data.autos = list;
  a.press(`auto-row-${list[0].file}`);
  assert.deepEqual(range(a.draw(), "auto"), [cap, cap]);
});

test("an export Herdr cuts off is said to have stopped, and a slow one that goes on is left to it", async (t) => {
  const c = chats(3);
  let pause = null;
  c.on.export = async (_chat, _cx, _opts, beat) => { pause = beat; await new Promise(() => {}); };
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  c.press("chat-more-c0"); c.press("chat-export-c0"); c.press("chat-export-go");
  await idle();
  const after = async (ms) => { t.mock.timers.tick(ms); c.cx.tick(2000); await idle(); return said(c.draw()); };
  assert.doesNotMatch(await after(600000), /stopped/, "the folder is still being chosen");
  await pause(); // each stretch of it gives a sign
  for (let i = 0; i < 4; i++) { assert.doesNotMatch(await after(8000), /stopped/); await pause(); }
  await pause(70000); // a program it waits for may take its own time
  assert.doesNotMatch(await after(60000), /stopped/);
  assert.match(await after(20000), /The export stopped before it was done: no file was saved\./);
  assert.equal(c.state.busy, "", "and can be asked for again");
});

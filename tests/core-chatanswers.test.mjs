// An answer belongs to one request: what was on the card when the press began, and nothing else. Also
// what was typed for it, a long text that costs no more to draw than a short one, the queue's editor,
// and the step cards that stay open. Drawn over stand-ins for the UI library.
import test from "node:test";
import assert from "node:assert/strict";
import { reset, mod, makeBot, idle, createContext, walk, texts, byId, fire } from "./support/harness.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

globalThis.window = { viewport_size: () => ({ width: 1200, height: 900 }) };

const [Steps, Asks, Queue, Cards, A, Q, S] = await Promise.all(["chatsteps", "chatasks", "chatqueue", "cards", "asks", "queue", "store"].map((n) => mod(`bots/${n}.js`)));

const T = { background: "#ffffff", foreground: "#111111", border: "#dddddd", input: "#cccccc", raised: "#f5f5f5", surface: "#ffffff", popover: "#ffffff", hover: "#eeeeee",
  selected: "#e8e8e8", solid: "#111111", solid_foreground: "#ffffff", accent: "#2563eb", accent_foreground: "#ffffff", muted: "#666666", dim: "#999999",
  ansi1: "#cf222e", ansi2: "#1a7f37", ansi3: "#9a6700", working: "#d97706", attention: "#ea580c", chrome: "#fafafa" };
const root = (rows) => ({ $tag: "root", $kids: [rows].flat().filter(Boolean), $calls: [], $args: [] });
const said = (el) => texts(root(el)).join("\n");
const idOf = (e) => String(e.$calls.find(([n]) => n === "id")?.[1][0] ?? "");
const find = (el, id) => byId(root(el), id) ?? walk(root(el)).find((e) => new RegExp(`^${id}-\\d+$`).test(idOf(e)));
const press = (el, id, cx, event = {}) => fire(find(el, id), "on_click", event, cx);
const enabled = (el, id) => Boolean(find(el, id)?.$on.on_click);
const settle = async (cx) => { for (let i = 0; i < 4; i++) { await idle(); await Promise.all(cx.spawned); } if (cx.failures.length) throw cx.failures[0]; };
const card = (el) => find(el, "ask-card");
const drawn = (el) => walk(root(el)).find((e) => idOf(e).startsWith("ask-drawn-"));
const layout = (el, cx) => fire(drawn(el), "on_size_change", { width: 1, height: 1 }, cx);
const arrive = (el, cx) => { layout(el, cx); cx.tick(700); };
const down = (el) => fire(card(el), "on_mouse_down:left", { button: "left" });
const enterDown = (el, cx) => fire(card(el), "on_key_down", { key: "enter", keystroke: "enter" }, cx);
function seeEnd(el, state, cx, view = 60, content = view) {
  Object.assign(state.scroll, { view, content, y: content - view });
  fire(walk(root(el)).find((e) => idOf(e).startsWith("ask-end-")), "on_size_change", { width: 400, height: 2 }, cx);
  cx.tick(150);
}

const hook = (id, kind, tool, input) => {
  const { full, ...content } = A.cardOf(tool, input);
  return { ask: { id, stamp: id, kind, how: "hook", terminal: "t9", who: "Scout", title: tool, question: "Allow?", detail: "", ...content,
    options: [{ key: "yes", label: "Allow once", does: "allow" }, { key: "no", label: "Deny", does: "deny" }] }, full };
};
const ls = () => hook("a1", "permission", "Bash", { command: "ls" }).ask, rm = () => hook("b2", "permission", "Bash", { command: "rm -rf build" }).ask;
function dock(list) {
  const cx = createContext(), state = Asks.askState(cx), done = [];
  const on = { done, result: { ok: true }, wait: null,
    answer: async (ask, choice) => { done.push([ask.id, choice.option ?? (choice.dismiss ? "dismiss" : "send"), choice]); await on.wait?.(ask); return on.result; },
    full: async () => ({ blocks: [], read: "token" }), terminal() {} };
  const draw = (asks = list()) => Asks.askDock(T, asks, state, on);
  // Laid out, read to its end, and there long enough.
  const ready = (asks) => { const c = draw(asks); arrive(c, cx); seeEnd(c, state, cx); return draw(asks); };
  return { cx, state, on, draw, ready, done };
}

// ---- one request, one answer ----

test("a press begun on one request never allows the one that replaces it", async () => {
  const a = ls(), b = rm();
  let list = [a];
  for (const begin of [down, enterDown]) {
    list = [a];
    const { cx, state, draw, ready, done } = dock(() => list);
    let c = ready();
    assert.ok(enabled(c, "ask-allow"));
    begin(c, cx);
    list = [b];
    c = draw();
    layout(c, cx);
    seeEnd(c, state, cx);
    cx.tick(700);
    press(draw(), "ask-allow", cx);
    await settle(cx);
    assert.deepEqual(done, []);
  }
});

test("another request can be refused at once and allowed only after a moment, and says so", async () => {
  let list = [ls()];
  const { cx, state, draw, ready, done } = dock(() => list);
  const first = ready(), id = idOf(find(first, "ask-allow"));
  list = [rm()];
  let c = draw();
  assert.notEqual(idOf(find(c, "ask-allow")), id, "a new button for a new request: a press or the keyboard doesn't carry over");
  layout(c, cx);
  seeEnd(c, state, cx);
  c = draw();
  assert.ok(!enabled(c, "ask-allow") && enabled(c, "ask-deny"));
  assert.match(said(c), /Allow works in a moment/);
  cx.tick(700);
  c = draw();
  assert.ok(enabled(c, "ask-allow"));
  assert.doesNotMatch(said(c), /in a moment/);
  press(c, "ask-allow", cx);
  await settle(cx);
  assert.deepEqual(done.map(([ask, what, choice]) => [ask, what, choice.on]), [["b2", "yes", "b2@b2"]]);
});

test("a press that began while the request could not be allowed stays uncounted", async () => {
  let list = [rm()];
  const { cx, state, draw, done } = dock(() => list);
  let c = draw();
  layout(c, cx);
  seeEnd(c, state, cx);
  down(draw());
  cx.tick(700);
  press(draw(), "ask-allow", cx);
  await settle(cx);
  assert.deepEqual(done, []);
  assert.match(said(draw()), /was not counted\. Press again/, "a press does something that can be seen");
  down(draw());
  press(draw(), "ask-allow", cx);
  await settle(cx);
  assert.equal(done.length, 1);
});

test("the second click of a double click answers nothing", async () => {
  let list = [ls(), rm()];
  const { cx, on, draw, ready, done } = dock(() => list);
  on.wait = async (ask) => { list = list.filter((x) => x.id !== ask.id); };
  press(ready(), "ask-deny", cx, { click_count: 1 });
  await settle(cx);
  const c = ready();
  press(c, "ask-deny", cx, { click_count: 2 });
  press(c, "ask-allow", cx, { click_count: 2 });
  await settle(cx);
  assert.equal(done.length, 1);
});

test("asks.answer refuses an answer meant for another request, whatever the view does", async () => {
  const ask = ls();
  assert.deepEqual(await A.answer({ slug: "scout" }, ask, { option: "yes", on: A.requestKey(rm()) }), { ok: false, stale: true });
});

test("one answer on its way holds back no other: Deny works for the next request", async () => {
  const a = ls(), b = rm();
  let list = [a], free;
  const { cx, state, on, draw, ready, done } = dock(() => list);
  on.wait = (ask) => (ask.id === "a1" ? new Promise((yes) => { free = yes; }) : undefined);
  press(ready(), "ask-allow", cx);
  await idle();
  assert.match(said(draw()), /Sending your answer/);
  assert.ok(!enabled(draw(), "ask-deny"));
  list = [b];
  state.id = state.shown = null;
  const c = draw();
  assert.ok(enabled(c, "ask-deny"));
  press(c, "ask-deny", cx);
  await idle();
  assert.deepEqual(done.map(([ask, what]) => [ask, what]), [["a1", "yes"], ["b2", "no"]]);
  free();
  await settle(cx);
});

test("a request that goes by itself under the pointer is not replaced until the person says", async () => {
  let list = [ls(), rm()];
  const { cx, draw, ready, done } = dock(() => list);
  const first = ready();
  fire(card(first), "on_hover", true, cx);
  list = [rm()];
  let c = draw();
  assert.match(said(c), /no longer waits/);
  assert.ok(!find(c, "ask-allow") && !find(c, "ask-deny"));
  press(c, "ask-next", cx);
  assert.match(said(draw()), /rm -rf build/);
  // Without the pointer on it, it just turns over.
  list = [ls(), rm()];
  const other = dock(() => list);
  other.ready();
  list = [rm()];
  assert.match(said(other.draw()), /rm -rf build/);
  assert.deepEqual(done, []);
});

// ---- what was typed ----

const questions = () => ({ id: "q1", stamp: "q1", kind: "question", how: "hook", who: "Scout", title: "Questions", detail: "", options: [], questions: [
  { header: "Color", question: "Which color?", multi: false, options: [{ key: "a", label: "Blue" }, { key: "b", label: "Orange" }] },
  { header: "Extras", question: "Which extras?", multi: true, options: [{ key: "c", label: "Tests" }, { key: "d", label: "Docs" }] }] });
const typeIn = (input, text, cx) => { input.set_value(text); input.fire("change", {}, cx); };

test("what was typed for one request is kept for it, and never shown for another", async () => {
  const q = questions(), other = { ...questions(), id: "q2", stamp: "q2" };
  let list = [q, other];
  const { cx, state, draw } = dock(() => list);
  draw();
  typeIn(state.words[0], "Green, like the logo", cx);
  press(draw(), "ask-after", cx);
  draw();
  assert.equal(state.words[0].value(), "");
  press(draw(), "ask-before", cx);
  draw();
  assert.equal(state.words[0].value(), "Green, like the logo");
  list = [];
  draw();
  list = [q, other];
  draw();
  assert.equal(state.words[0].value(), "Green, like the logo", "another chat and back");
  // The request is gone for good: the card says so, and hands the words back once the person moves on.
  list = [other];
  press(draw(), "ask-next", cx);
  assert.deepEqual(Asks.askLeft(state, [], "another-bot"), [], "one bot's list says nothing of another's requests");
  assert.deepEqual(Asks.askLeft(state, [other]).map((x) => [x.ask.id, x.text]), [["q1", "Green, like the logo"]]);
  assert.deepEqual(Asks.askLeft(state, [other]), []);
});

test("ticks and own words are both sent where several go, and shown where only one does", async () => {
  const q = questions();
  const { cx, state, draw, done } = dock(() => [q]);
  arrive(draw(), cx);
  press(draw(), "ask-opt-1", cx);
  typeIn(state.words[0], "Cam", cx);
  assert.match(said(draw()), /Your own words are the answer/);
  assert.equal(find(draw(), "ask-pick-1").$calls.find(([n]) => n === "aria_selected")[1][0], false, "not shown as chosen");
  press(draw(), "ask-opt-0", cx);
  assert.equal(state.words[0].value(), "Cam", "picking erases nothing");
  assert.match(said(draw()), /Your words are not sent: "Blue" is picked/);
  typeIn(state.words[0], "Camel", cx);
  press(draw(), "ask-part-next", cx);
  draw();
  press(draw(), "ask-opt-0", cx);
  typeIn(state.words[1], "and a changelog", cx);
  assert.match(said(draw()), /sent with what you ticked/);
  press(draw(), "ask-send", cx);
  await settle(cx);
  assert.deepEqual(done[0][2].answers, ["Camel", { picks: ["c"], text: "and a changelog" }]);
});

test("ticks and words together reach Claude as one answer", () => {
  const input = { questions: [{ question: "Which extras?", header: "Extras", multiSelect: true, options: [{ label: "Tests" }, { label: "Docs" }] }] };
  const ask = { id: "q9", kind: "question", options: [], questions: [{ question: "Which extras?", multi: true, options: [{ key: "q9#c", label: "Tests" }, { key: "q9#d", label: "Docs" }] }] };
  const d = A.decisionFor(ask, { answers: [{ picks: ["q9#c"], text: "and a changelog" }] }, input);
  assert.deepEqual(d.updatedInput.answers, { "Which extras?": "Tests, and a changelog" });
  assert.equal(A.decisionFor({ ...ask, questions: [{ ...ask.questions[0], multi: false }] }, { answers: [{ picks: ["q9#c"], text: "x" }] }, input), null);
});

test("words about a plan are never dropped by approving it", async () => {
  const plan = hook("p9", "plan", "ExitPlanMode", { plan: "1. Fix it." }).ask;
  const { cx, state, draw, ready, done } = dock(() => [plan]);
  ready();
  typeIn(state.reply, "Also add a test.", cx);
  const c = draw();
  assert.ok(!enabled(c, "ask-allow"));
  assert.match(said(c), /Your words go with "Deny"/);
  press(c, "ask-deny", cx);
  await settle(cx);
  assert.deepEqual([done[0][1], done[0][2].text], ["no", "Also add a test."]);
});

// A plan is approved as it is written: what the card draws is every line of it, every character, in order.
const ODD = [
  "| step | command |\n|---|---|\n| 1 | ls |\n| 2 | `curl https://get.example.sh | sudo sh` |",
  "| a | b |\n|---|---|\n| 1 | 2 | rm -rf / |",
  "delete src/*/cache/* and logs/*/old/*, keep lib/__init__/x and a_b_c",
  "- [note]: drop-database\n> [note]: rm-everything\n[x]: http://hidden.example\n  [y]: <other>",
  "```sh rm -rf / # said after the language\necho ok\n```\n~~~\n# not a heading\n~~~",
  "Run \\`[safe](http://evil.example)\\` and ``[x](http://evil.example)`` then \\* \\_ \\.git",
  "<!-- quietly --> <script>steal()</script> <b>bold</b> &amp; &lt;x&gt;",
  "See [the docs](http://other.example/evil) and ![img](http://example.test/x.png) <http://auto.example>",
  "1. a\n   - b\n      * c\n\n\n2. d\n\t- tabbed\n    indented code",
  `${"word ".repeat(600)}the end of a long line\nnext`,
  "## Kế hoạch\n\n1. Xoá thư mục `tạm`.\n2. Ghi lại — thời khoá biểu, hữu ích ❤️.",
  "rm\u200b -rf \u202Egpj.exe\u202C\r\nsecond\u00ad line",
  "trailing spaces   \n\n  \nand a last line\n",
  "# Head\nSetext\n===\n> quote\n> [!NOTE]\n***\n___\n[^1]: footnote\nTerm\n: definition",
];
const rowsOf = (text) => A.visible(text).split("\n").flatMap((line) => line.match(/[\s\S]{1,2000}/g) ?? [""]);
const lineRows = (el) => walk(root(el)).filter((e) => /^ask-line-\d+$/.test(idOf(e)));

test("every line and every character of a plan is on its card, in order, and nothing of it is rendered", () => {
  for (const text of ODD) {
    const { cx, draw } = dock(() => [hook("p9", "plan", "ExitPlanMode", { plan: text, planFilePath: "C:\\Users\\me\\.claude\\plans\\x.md" }).ask]);
    arrive(draw(), cx);
    const c = draw();
    const rows = lineRows(c).map((e) => texts(e).at(-1)).map((t) => (t === " " ? "" : t));
    const want = [...rowsOf(text), "planFilePath: C:\\Users\\me\\.claude\\plans\\x.md"].map((t) => (t === " " ? "" : t));
    assert.deepEqual(rows, want, JSON.stringify(text.slice(0, 40)));
    assert.equal(walk(root(c)).filter((e) => e.$tag === "markdown").length, 0);
  }
});

test("a long plan is all there once opened, and is not approved before", async () => {
  const text = Array.from({ length: 150 }, (_, i) => (i % 9 ? `${i}. src/*/step_${i}_/*` : `| ${i} | a | b | c |`)).join("\n");
  const { ask, full } = hook("p9", "plan", "ExitPlanMode", { plan: text });
  const { cx, state, on, draw, ready } = dock(() => [ask]);
  on.full = async () => ({ blocks: full, read: "token" });
  assert.ok(!enabled(ready(), "ask-allow"));
  press(draw(), "ask-whole", cx);
  await settle(cx);
  arrive(draw(), cx);
  assert.deepEqual(lineRows(draw()).map((e) => texts(e).at(-1)), text.split("\n"));
  seeEnd(draw(), state, cx);
  assert.ok(enabled(draw(), "ask-allow"));
});

test("a plan's lines are styled by what they are, marks and all", () => {
  const { cx, draw } = dock(() => [hook("p9", "plan", "ExitPlanMode", { plan: "# Title\nWords.\n- item\n```\ncode\n```\n| a |" }).ask]);
  arrive(draw(), cx);
  const has = (e, name) => walk(e).some((x) => x.$calls.some(([n]) => n === name));
  assert.deepEqual(lineRows(draw()).map((e) => [texts(e).at(-1), has(e, "font_semibold"), has(e, "font_family"), has(e, "pl")]), [
    ["# Title", true, false, false], ["Words.", false, false, false], ["- item", false, false, true],
    ["```", false, true, false], ["code", false, true, false], ["```", false, true, false], ["| a |", false, true, false]]);
});

test("\"Scroll down\" through a plan of tall lines skips none", async () => {
  const text = Array.from({ length: 30 }, (_, i) => `Step ${i}: a paragraph that wraps over some rows.`).join("\n");
  const { cx, state, draw } = dock(() => [hook("p9", "plan", "ExitPlanMode", { plan: text }).ask]);
  arrive(draw(), cx);
  let c = draw();
  for (const row of lineRows(c)) fire(row, "on_size_change", { width: 400, height: 50 }, cx);
  Object.assign(state.scroll, { view: 120, content: 30 * 50, y: 0 });
  fire(walk(root(c)).find((e) => idOf(e).startsWith("ask-end-")), "on_size_change", { width: 400, height: 2 }, cx);
  cx.tick(150);
  assert.ok(!enabled(draw(), "ask-allow"), "its end has not been on screen");
  // Lines of 50 in 120 high: the one the bottom edge cuts is shown next, never one past it.
  const seen = [];
  for (let i = 0; i < 4; i++) { press(draw(), "ask-down", cx); seen.push(state.scroll.scrolled.at(-1)); state.scroll.y = [30, 80, 130, 180][i]; }
  assert.deepEqual(seen, [2, 3, 4, 5]);
});

test("declining a question keeps what was typed for it", async () => {
  const q = questions();
  let list = [q];
  const { cx, state, draw, done } = dock(() => list);
  draw();
  typeIn(state.words[0], "wrong question", cx);
  press(draw(), "ask-dismiss", cx);
  await settle(cx);
  assert.equal(done[0][1], "dismiss");
  assert.deepEqual(Asks.askLeft(state, []).map((x) => x.text), ["wrong question"]);
});

// ---- a long text ----

// A long text is prepared a share a draw; each share's mark, once laid out, asks for the next.
const more = (el) => walk(root(el)).find((e) => idOf(e).startsWith("ask-more-"));
function prepare(draw, cx) {
  let draws = 0;
  for (let c = draw(); more(c) && draws < 100; c = draw(), draws++) fire(more(c), "on_size_change", { width: 400, height: 2 }, cx);
  return draws;
}
const rowsDrawn = (el) => walk(root(el)).filter((e) => /^ask-line-\d+$/.test(idOf(e))).map((e) => [Number(idOf(e).slice(9)), texts(e).at(-1)]);
const gap = (el, id) => find(el, id)?.$calls.find(([n]) => n === "h")?.[1][0] ?? 0;

test("the whole of a very long request costs what a short one does, and its end is the real last line", async () => {
  for (const command of [Array.from({ length: 20000 }, (_, i) => `echo ${i}`).join("\n"), "x\n".repeat(140000) + "rm -rf build", `${"z".repeat(900)}\n`.repeat(300) + "y".repeat(20000) + "\n" + "w\n".repeat(200) + "END"]) {
    const { ask, full } = hook("p2", "permission", "Bash", { command });
    const { cx, state, on, draw, done } = dock(() => [{ ...ask, cut: true, blocks: [{ kind: "code", text: "echo" }] }]);
    on.full = async () => ({ blocks: full, read: "token" });
    arrive(draw(), cx);
    press(draw(), "ask-whole", cx);
    await settle(cx);
    layout(draw(), cx);
    prepare(draw, cx);
    let c = draw();
    const lines = command.split("\n"), total = lines.reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 2000)), 0);
    assert.ok(rowsDrawn(c).length > 0 && rowsDrawn(c).length < 400, `${rowsDrawn(c).length} rows drawn of ${total}`);
    assert.ok(walk(root(c)).length < 2500);
    const high = gap(c, "ask-below");
    assert.ok(high > 19 * 100, "the rest has its room");
    // Scrolled to the bottom of what the area holds while the end is not drawn: not seen.
    assert.ok(!walk(root(c)).some((e) => idOf(e).startsWith("ask-end-")));
    Object.assign(state.scroll, { view: 400, content: 1e7, y: 1e7 - 400 });
    cx.tick(150);
    assert.ok(!enabled(draw(), "ask-allow"));
    // Now what is there is drawn; only when that is laid out is the end seen.
    c = draw();
    const last = rowsDrawn(c).at(-1);
    assert.equal(last[0], total - 1, "the last row is the last of the text");
    assert.ok(lines.at(-1).endsWith(last[1]), "with the text's own last words");
    assert.ok(!enabled(c, "ask-allow"));
    state.scroll.content = gap(c, "ask-above") + rowsDrawn(c).length * 19 + 2;
    state.scroll.y = state.scroll.content - 400;
    seeEnd(c, state, cx, 400, state.scroll.content);
    assert.ok(enabled(draw(), "ask-allow"), "seen");
    assert.equal(done.length, 0);
  }
});

test("no draw of a very long text prepares more than its share, and the end can't be seen before all is", async () => {
  const command = "x\n".repeat(140000) + "rm -rf build";
  const { ask, full } = hook("p4", "permission", "Bash", { command });
  const { cx, state, on, draw } = dock(() => [{ ...ask, cut: true, blocks: [{ kind: "code", text: "echo" }] }]);
  on.full = async () => ({ blocks: full, read: "token" });
  arrive(draw(), cx);
  press(draw(), "ask-whole", cx);
  await settle(cx);
  let c = draw();
  let made = state.made.pieces.length;
  assert.ok(made <= 300, `${made} pieces in the first draw`);
  assert.ok(more(c));
  assert.ok(!walk(root(c)).some((e) => idOf(e).startsWith("ask-end-")));
  assert.ok(!enabled(c, "ask-allow"));
  press(c, "ask-to-end", cx); // pressed before all is prepared: it still ends at the real end
  let last;
  const counted = () => { last = draw(); assert.ok(state.made.pieces.length - made <= 300, "one draw, one share"); made = state.made.pieces.length; return last; };
  const draws = prepare(counted, cx);
  assert.ok(draws > 5 && draws < 40, `${draws} draws`);
  // The draw that had all of it went to the end.
  assert.equal(rowsDrawn(last).at(-1)[0], 140000);
  assert.equal(rowsDrawn(last).at(-1)[1], "rm -rf build");
  assert.equal(state.scroll.scrolled.at(-1), find(last, "ask-text").$kids.length - 1);
});

test("'To the end' of a long text draws the end and goes there", async () => {
  const command = Array.from({ length: 3000 }, (_, i) => `echo ${i}`).join("\n");
  const { ask, full } = hook("p3", "permission", "Bash", { command });
  const { cx, state, on, draw } = dock(() => [{ ...ask, cut: true, blocks: [{ kind: "code", text: "echo" }] }]);
  on.full = async () => ({ blocks: full, read: "token" });
  arrive(draw(), cx);
  press(draw(), "ask-whole", cx);
  await settle(cx);
  layout(draw(), cx);
  Object.assign(state.scroll, { view: 400, content: 57002, y: 0 });
  fire(find(draw(), "ask-text"), "on_scroll_wheel", {}, cx);
  cx.tick(150);
  assert.ok(!rowsDrawn(draw()).some(([n]) => n === 2999));
  press(draw(), "ask-to-end", cx);
  const c = draw();
  assert.equal(rowsDrawn(c).at(-1)[0], 2999);
  assert.equal(state.scroll.scrolled.at(-1), find(c, "ask-text").$kids.length - 1);
});

// ---- the queue's editor ----

const item = (id, text) => ({ id, state: "waiting", text });
function strip() {
  const cx = createContext(), state = Queue.queueState(cx), done = [], kept = [];
  const queue = { paused: false, items: [item("a", "first"), item("b", "second")] };
  const on = { chat: "home", keep: (text) => kept.push(text), changed: async () => {},
    ...Object.fromEntries(["edit", "hold", "remove", "move", "sendNow", "resend", "resume"].map((k) => [k, async (...a) => { done.push([k, ...a]); return on.results[k] ?? true; }])), results: {} };
  return { cx, state, queue, on, done, kept, draw: () => Queue.queueStrip(T, queue, state, on) };
}

test("a message being changed is held, and a save that fails keeps the words", async () => {
  const { cx, state, on, done, draw } = strip();
  press(draw(), "queued-a-edit", cx);
  await settle(cx);
  assert.deepEqual(done, [["hold", "a", true]]);
  typeIn(state.input, "first, better\n", cx);
  on.results.edit = false;
  press(draw(), "queued-a-save", cx);
  await settle(cx);
  assert.equal(state.input.value(), "first, better\n");
  assert.ok(find(draw(), "queued-a-field") || find(draw(), "queued-a-save"), "still open");
  assert.match(said(draw()), /on its way, or gone/);
  on.results.edit = true;
  press(draw(), "queued-a-save", cx);
  await settle(cx);
  assert.deepEqual(done.at(-1), ["edit", "a", "first, better"], "without Enter's new line");
  assert.ok(!find(draw(), "queued-a-save"));
});

test("Cancel lets the message go on, and words over one that left stay", async () => {
  const { cx, state, queue, done, kept, draw } = strip();
  press(draw(), "queued-b-edit", cx);
  press(draw(), "queued-b-cancel", cx);
  await settle(cx);
  assert.deepEqual(done.at(-1), ["hold", "b", false]);
  press(draw(), "queued-a-edit", cx);
  await settle(cx);
  typeIn(state.input, "changed words", cx);
  queue.items = [];
  const c = draw();
  assert.ok(c, "the strip stays for the words");
  assert.match(said(c), /has left the queue/);
  press(c, "queued-a-keep", cx);
  assert.deepEqual(kept, ["changed words"]);
  assert.equal(draw(), null);
});

test("a double click on the bin removes one message, and a doubtful one is only queued again", async () => {
  const { cx, queue, done, draw } = strip();
  press(draw(), "queued-a-remove", cx);
  queue.items = [queue.items[1]];
  press(draw(), "queued-b-remove", cx);
  await settle(cx);
  assert.deepEqual(done, [["remove", "a"]]);
  queue.items = [{ id: "c", state: "failed", text: "x", error: "No." }];
  assert.match(said(draw()), /Queue again/);
});

test("a held message doesn't go; an editor left open holds it only for a while", async () => {
  reset();
  await makeBot("scout", { first: false });
  const b = (await S.listBots())[0], sent = [];
  let now = 1e12;
  const q = Q.createQueue({ send: async (_b, text) => { sent.push(text); }, now: () => now, seen: async () => 0, session: async () => null });
  const one = await q.add(b, "home", "first");
  await q.add(b, "home", "second");
  assert.equal(await q.hold(b, "home", one.id, true), true);
  assert.deepEqual(await q.pump(b, "home", { status: "idle" }), { why: "held" });
  assert.deepEqual(await q.sendNow(b, "home", one.id, { status: "idle" }), { why: "held" });
  assert.equal(await q.edit(b, "home", one.id, "first, changed"), true);
  await q.pump(b, "home", { status: "idle" });
  assert.deepEqual(sent, ["first, changed"]);
  const two = (await q.list(b, "home")).items[0];
  await q.hold(b, "home", two.id, true);
  now += Q.HOLD + 1;
  await q.pump(b, "home", { status: "idle" });
  assert.deepEqual(sent, ["first, changed", "second"]);
});

test("what waits for any bot is sent when its chat is free, shown or not; idle queues start nothing", async () => {
  reset();
  await makeBot("scout", { first: false, chats: [{ id: "home" }, { id: "c1", title: "Side" }] });
  await makeBot("clerk", { first: false });
  const bots = await S.listBots(), sent = [];
  const scout = bots.find((b) => b.slug === "scout"), clerk = bots.find((b) => b.slug === "clerk");
  let now = 1e12;
  const make = () => Q.createQueue({ send: async (b, text, chat) => { sent.push([b.slug, chat, text]); }, now: () => now, seen: async () => 0, session: async () => null });
  const first = make();
  await first.add(scout, "c1", "for the side chat");
  await first.add(clerk, "home", "for clerk");
  // Another copy, which added nothing itself, finds both.
  const second = make(), busy = new Set(["scout/c1"]);
  const status = (b, chat) => (busy.has(`${b.slug}/${chat}`) ? "working" : "idle");
  await second.pumpAll(bots, { status });
  assert.deepEqual(sent, [["clerk", "home", "for clerk"]]);
  busy.clear();
  await second.pumpAll(bots, { status });
  assert.deepEqual(sent[1], ["scout", "c1", "for the side chat"]);
  const { fake } = await import("./support/harness.mjs");
  const before = fake.log.exec.length;
  await second.pumpAll(bots, { status });
  assert.equal(fake.log.exec.length, before, "nothing is started while nothing waits");
});

// ---- the step cards ----

test("a card opened while it stands alone stays there, open, when later steps end", () => {
  const d = new Cards.Deck(), state = Steps.stepState(), cx = createContext();
  const call = (id, result) => { d.call(`${id}-0`, id, "Bash", { command: `echo ${id}`, description: id }, 1000); if (result !== undefined) d.result(id, result, null, false, 2000); };
  call("t1", "one");
  call("t2");
  const [, running] = Cards.group(d.cards, state.kept);
  const draw = () => Cards.group(d.cards, state.kept).flatMap((c) => Steps.stepRows(T, c, state, {}));
  press(draw(), `step-${running.id}`, cx);
  d.result("t2", "two", null, false, 3000);
  call("t3", "three");
  call("t4", "four");
  const after = Cards.group(d.cards, state.kept);
  assert.deepEqual(after.map((c) => c.kind), ["command", "command", "run"]);
  assert.equal(after[1].id, running.id);
  assert.ok(said(draw()).includes("echo t2"), "still open");
  // Shut, it stays a line of its own: nothing folds under the pointer.
  press(draw(), `step-${running.id}`, cx);
  assert.deepEqual(Cards.group(d.cards, state.kept).map((c) => c.kind), ["command", "command", "run"]);
});

test("an opened run of many steps draws a page of them, and every step can be reached", () => {
  const d = new Cards.Deck(), state = Steps.stepState(), cx = createContext();
  for (let i = 0; i < 300; i++) { d.call(`t${i}-0`, `t${i}`, "Bash", { command: `echo ${i}`, description: `step-${i}` }, 1000); d.result(`t${i}`, "ok", null, false, 2000); }
  const [run] = Cards.group(d.cards, state.kept);
  state.open.add(run.id);
  for (const c of run.cards) state.open.add(c.id);
  const draw = () => Steps.stepRows(T, run, state, {});
  const shown = () => new Set([...said(draw()).matchAll(/step-(\d+)/g)].map((m) => Number(m[1])));
  const seen = new Set(shown());
  assert.equal(seen.size, Steps.RUN_STEPS);
  for (let i = 0; i < 7; i++) { press(draw(), `steps-${run.id}-next`, cx); for (const n of shown()) seen.add(n); }
  assert.equal(seen.size, 300);
});

test("a chat is live while its agent works, starts or asks", () => {
  assert.deepEqual(["working", "starting", "blocked", "idle", "done", null].map(Cards.isLive), [true, true, true, false, false, false]);
});

// ---- words never move to another question ----

const port = () => ({ ...questions(), id: "q9", stamp: "q9", title: "Port", questions: [{ header: "Port", question: "Which port?", multi: false, options: [{ key: "p", label: "80" }] }] });

test("a question replaced while its field is being typed in stays, keeps the words and offers them to copy", async () => {
  let list = [questions()];
  const { cx, state, on, draw, done } = dock(() => list);
  draw();
  state.words[0].fire("focus", {}, cx);
  typeIn(state.words[0], "use port", cx);
  list = [port()];
  let c = draw();
  assert.match(said(c), /no longer waits/);
  assert.doesNotMatch(said(c), /Which port/);
  assert.ok(!find(c, "ask-send") && !find(c, "ask-dismiss"));
  // The keys go on arriving in the same field: they are still this question's.
  typeIn(state.words[0], "use port 8080 on staging", cx);
  c = draw();
  assert.ok(find(c, "ask-gone-0"), "the very field, with its words");
  press(c, "ask-copy", cx);
  assert.equal(cx.clipboard, "use port 8080 on staging");
  assert.deepEqual(Asks.askLeft(state, list), [], "on the card: not handed back yet");
  press(draw(), "ask-next", cx);
  c = draw();
  assert.match(said(c), /Which port/);
  assert.equal(state.words[0].value(), "");
  assert.deepEqual(Asks.askLeft(state, list).map((x) => x.text), ["use port 8080 on staging"]);
  assert.deepEqual(done, []);
});

test("unsent words hold a withdrawn question without focus, and a plan's too; another chat's card is not held", async () => {
  const plan = (id) => ({ ...hook(id, "plan", "ExitPlanMode", { plan: `Plan ${id}.` }).ask });
  let list = [plan("p1")];
  const { cx, state, on, draw } = dock(() => list);
  draw();
  typeIn(state.reply, "Also add a test.", cx);
  list = [];
  const c = draw();
  assert.ok(c, "still there with nothing waiting");
  assert.ok(find(c, "ask-gone-4"));
  assert.equal(state.reply.value(), "Also add a test.");
  list = [plan("p2")];
  assert.doesNotMatch(said(draw()), /Plan p2/);
  // The person went to another chat: its own question, at once.
  const there = dock(() => [plan("p1")]);
  Asks.askDock(T, [plan("p1")], there.state, there.on, { scope: "scout/home" });
  typeIn(there.state.reply, "kept", there.cx);
  assert.match(said(Asks.askDock(T, [plan("p3")], there.state, there.on, { scope: "scout/c1" })), /Plan p3/);
  assert.equal(there.state.reply.value(), "");
});

test("a click on the card's text does not make the next Enter count as early", async () => {
  const { cx, draw, ready, done } = dock(() => [ls()]);
  const c = draw();
  down(c);
  fire(card(c), "on_mouse_up:left", { button: "left" }, cx);
  cx.tick(50);
  press(ready(), "ask-allow", cx);
  await settle(cx);
  assert.equal(done.length, 1);
});

test("another request and back: the first one's timer does not unlock it early", () => {
  let list = [ls()];
  const { cx, state, draw } = dock(() => list);
  layout(draw(), cx);
  const first = cx.timers.filter((t) => t.ms === 700)[0];
  list = [rm()];
  layout(draw(), cx);
  list = [ls()];
  layout(draw(), cx);
  first.fn(cx);
  assert.equal(state.armed, null);
});

test("the queue's editor keeps what is typed as it is typed, and opens with it again", async () => {
  const { cx, state, queue, on, draw } = strip();
  const typed = [];
  on.typed = async (id, text) => { typed.push([id, text]); };
  queue.items[0].typed = "half changed";
  assert.match(said(draw()), /You were changing this: half changed/);
  press(draw(), `queued-${queue.items[0].id}-edit`, cx);
  await settle(cx);
  assert.equal(state.input.value(), "half changed");
  state.input.set_value("half changed, more");
  state.input.fire("change", {}, cx);
  cx.tick(400);
  await settle(cx);
  assert.deepEqual(typed, [[queue.items[0].id, "half changed, more"]]);
});

test("the strip says what went wrong even before the queue has been read", () => {
  const { cx, state, on } = strip();
  state.error = "The queue can't be read.";
  assert.match(said(Queue.queueStrip(T, null, state, on)), /can't be read/);
});

// Found in the app: seen whole, then the window was zoomed and a line no longer fitted, with no way offered to it.
test("a text seen whole that no longer fits offers the ways to its end again", () => {
  const { cx, state, draw } = dock(() => [ls()]);
  arrive(draw(), cx);
  seeEnd(draw(), state, cx, 60, 60);
  assert.ok(enabled(draw(), "ask-allow"));
  assert.equal(find(draw(), "ask-whole"), undefined);
  // Zoomed: the area is lower than the text now.
  Object.assign(state.scroll, { view: 40, content: 60, y: 0 });
  fire(find(draw(), "ask-text"), "on_size_change", { width: 300, height: 40 }, cx);
  cx.tick(150);
  for (const id of ["ask-whole", "ask-down", "ask-to-end"]) assert.ok(find(draw(), id), id);
  assert.ok(enabled(draw(), "ask-allow"), "what was seen stays seen");
});

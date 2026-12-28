// The chat's new pieces as they are drawn: step cards, the ask card, the queue strip, the composer
// with its menus, drafts and attachments. Drawn over stand-ins for the UI library; files are real.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot, idle, createContext, walk, texts, byId, fire, TextareaState } from "./support/harness.mjs";

globalThis.window = { viewport_size: () => ({ width: 1200, height: 900 }) };

const [Parts, Steps, Asks, Queue, Extras, Composer, Cards, A, S] = await Promise.all(["chatparts", "chatsteps", "chatasks", "chatqueue", "chatextras", "chatcomposer", "cards", "asks", "store"].map((n) => mod(`bots/${n}.js`)));

const T = { background: "#ffffff", foreground: "#111111", border: "#dddddd", input: "#cccccc", raised: "#f5f5f5", surface: "#ffffff", popover: "#ffffff", hover: "#eeeeee",
  selected: "#e8e8e8", solid: "#111111", solid_foreground: "#ffffff", accent: "#2563eb", accent_foreground: "#ffffff", muted: "#666666", dim: "#999999",
  ansi1: "#cf222e", ansi2: "#1a7f37", ansi3: "#9a6700", working: "#d97706", attention: "#ea580c", chrome: "#fafafa" };
const root = (rows) => ({ $tag: "root", $kids: [rows].flat().filter(Boolean), $calls: [], $args: [] });
const said = (el) => texts(root(el)).join("\n");
// (An answer's button has the request's number after its name.)
const idOf = (e) => String(e.$calls.find(([n]) => n === "id")?.[1][0] ?? "");
const find = (el, id) => byId(root(el), id) ?? walk(root(el)).find((e) => new RegExp(`^${id}-\\d+$`).test(idOf(e)));
// The card has been laid out and has been there long enough to be allowed.
const arrive = (card, cx) => { fire(walk(root(card)).find((e) => idOf(e).startsWith("ask-drawn-")), "on_size_change", { width: 1, height: 1 }, cx); cx.tick(700); };
const press = (el, id, cx) => fire(find(el, id), "on_click", {}, cx);
const enabled = (el, id) => Boolean(find(el, id)?.$on.on_click);
const settle = async (cx) => { for (let i = 0; i < 4; i++) { await idle(); await Promise.all(cx.spawned); } if (cx.failures.length) throw cx.failures[0]; };

test("a long text is cut into pages that lose nothing", () => {
  const text = `${"a".repeat(14000)}\n${Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n")}`;
  const pages = Parts.pagesOf(text);
  assert.ok(pages.length > 3);
  assert.ok(pages.every((p) => p.length <= 6000 + 120 && p.split("\n").length <= 120));
  assert.equal(pages.join("").replaceAll("\n", ""), text.replaceAll("\n", ""));
  assert.deepEqual(Parts.pagesOf(""), [""]);
});

// ---- steps ----

function deck() {
  const d = new Cards.Deck();
  const call = (id, name, input, result, { error = false, meta = null } = {}) => { d.call(`${id}-0`, id, name, input, 1000); if (result !== undefined) d.result(id, result, meta, error, 3000); };
  const lines = (w) => Array.from({ length: 300 }, (_, i) => `${w} ${i}`).join("\n");
  call("t1", "Edit", { file_path: "D:/w/a.ts", old_string: lines("old"), new_string: lines("new") }, "ok");
  call("t2", "Bash", { command: "npm test", description: "Run the tests" }, `${"x\n".repeat(5000)}END`, { error: true });
  call("t3", "Bash", { command: "sleep 100" });
  return d;
}

test("a step is one line until it is opened, then its command and output are under it, a page at a time", async () => {
  const [, run, going] = deck().cards, state = Steps.stepState(), cx = createContext();
  let asked = 0;
  const load = () => { asked++; };
  const closed = Steps.stepRows(T, run, state, { load });
  assert.equal(closed.length, 1);
  assert.ok(!said(closed).includes("npm test"));
  press(closed, `step-${run.id}`, cx);
  assert.ok(state.open.has(run.id));
  assert.equal(cx.notified, 1);
  const open = Steps.stepRows(T, run, state, { load });
  assert.ok(open.length > 2);
  assert.ok(said(open).includes("npm test"));
  press(open, `out-${run.id}-all`, cx);
  assert.equal(asked, 1);
  const running = Steps.stepRows(T, going, (state.open.add(going.id), state));
  assert.ok(said(running).includes("Still running."));
});

test("a 300 line change is shown in parts, and every line can be reached", () => {
  const [edit] = deck().cards, state = Steps.stepState(), cx = createContext();
  state.open.add(edit.id);
  const seen = new Set();
  for (let guard = 0; guard < 20; guard++) {
    const rows = Steps.stepRows(T, edit, state);
    const shown = walk(find(rows, `diff-${edit.id}-0`)).flatMap((e) => e.$kids.filter((c) => typeof c === "string"));
    assert.ok(shown.length <= Steps.DIFF_LINES);
    shown.forEach((l) => seen.add(l));
    const next = `diff-${edit.id}-0-pages-next`;
    if (!enabled(rows, next)) break;
    press(rows, next, cx);
  }
  const kept = edit.diff.files[0].hunks.flatMap((h) => h.lines);
  assert.ok(kept.every((l) => seen.has(l)));
});

test("finished steps in a row fold into one line that opens to them", () => {
  const d = new Cards.Deck();
  for (let i = 0; i < 6; i++) { d.call(`r${i}-0`, `c${i}`, "Read", { file_path: `D:/w/f${i}.ts` }, 1000); d.result(`c${i}`, "ok", null, false, 2000); }
  const [run] = Cards.group(d.cards), state = Steps.stepState(), cx = createContext();
  assert.equal(run.kind, "run");
  const closed = Steps.stepRows(T, run, state);
  assert.equal(closed.length, 1);
  press(closed, `step-${run.id}`, cx);
  const open = Steps.stepRows(T, run, state);
  assert.equal(open.length, 7, "its steps, a line each, none opened");
  press(open, `step-${run.cards[0].id}`, cx);
  assert.ok(Steps.stepRows(T, run, state).length > 7);
  press(Steps.stepRows(T, run, state), `step-${run.id}`, cx);
  press(Steps.stepRows(T, run, state), `step-${run.id}`, cx);
  assert.equal(Steps.stepRows(T, run, state).length, 7, "opened again, it is short again");
});

test("what couldn't be read whole says so", async () => {
  const [, run] = deck().cards, state = Steps.stepState(), cx = createContext();
  Steps.loadFull(state, join(fake.temp, "no-such-session.jsonl"), run, cx);
  await settle(cx);
  assert.ok(state.full.get(run.id).error);
});

// ---- the ask card ----

const hook = (id, kind, tool, input) => {
  const { full, ...content } = A.cardOf(tool, input);
  return { ask: { id, kind, how: "hook", terminal: "t9", who: "Scout", title: tool, question: "Allow?", detail: "", ...content,
    options: [{ key: "yes", label: "Allow once", does: "allow" }, { key: "no", label: "Deny", does: "deny" }] }, full };
};
const askOn = (full) => {
  const on = { answered: [], for: [], opened: 0, result: { ok: true } };
  Object.assign(on, { answer: async (_ask, choice) => { const { on: key, ...rest } = choice; on.answered.push(rest); on.for.push(key); return on.result; }, full: async () => ({ blocks: full, read: "token" }), terminal: (a) => { on.opened = a; } });
  return on;
};

test("a short command can be allowed, once, with what the card shows", async () => {
  const { ask, full } = hook("p1", "permission", "Bash", { command: "npm test" });
  const cx = createContext(), state = Asks.askState(cx), on = askOn(full);
  let card = Asks.askDock(T, [ask], state, on);
  assert.ok(said(card).includes("npm test"));
  await laidOut(card, state, cx, { view: 60, content: 60 });
  card = Asks.askDock(T, [ask], state, on);
  assert.ok(enabled(card, "ask-allow") && enabled(card, "ask-deny"));
  press(card, "ask-terminal", cx);
  assert.equal(on.opened, "t9");
  press(card, "ask-allow", cx);
  card = Asks.askDock(T, [ask], state, on);
  assert.ok(!enabled(card, "ask-allow") && !enabled(card, "ask-deny"), "nothing twice while it is sent");
  await settle(cx);
  assert.deepEqual(on.answered, [{ option: "yes" }]);
});

// What the scroll area would say, and the card's end being laid out; then the looks the card takes.
async function laidOut(card, state, cx, { view, content, at = 0 }) {
  Object.assign(state.scroll, { view, content, y: at });
  arrive(card, cx);
  const end = walk(card).find((e) => String(e.$calls.find(([n]) => n === "id")?.[1][0]).startsWith("ask-end-"));
  fire(end, "on_size_change", { width: 400, height: 2 }, cx);
  cx.tick(150);
}
const shownLines = (card) => walk(card).filter((e) => String(e.$calls.find(([n]) => n === "id")?.[1][0]).startsWith("ask-line-")).map((e) => texts(e).at(-1)).join("\n");

test("a long command: Allow waits until the END of that request's text has been on screen", async () => {
  const command = Array.from({ length: 40 }, (_, i) => `echo ${i}`).join("\n");
  const one = hook("p5", "permission", "Bash", { command }), two = hook("p6", "permission", "Bash", { command: `${command}\nrm -r build` });
  assert.ok(!one.ask.cut);
  const cx = createContext(), state = Asks.askState(cx), on = askOn(one.full);
  const draw = (ask = one.ask) => Asks.askDock(T, [ask], state, on);
  assert.ok(!enabled(draw(), "ask-allow"), "nothing is seen before it is laid out");
  assert.ok(enabled(draw(), "ask-deny") && enabled(draw(), "ask-terminal"));
  await laidOut(draw(), state, cx, { view: 200, content: 800 });
  assert.ok(!enabled(draw(), "ask-allow"));
  assert.ok(said(draw()).includes("There is more below: scroll to its end to allow it."));
  // All but the last line, which is only partly in view: not seen.
  state.scroll.y = 590;
  cx.tick(150);
  assert.ok(!enabled(draw(), "ask-allow"), "a part only partly visible doesn't count");
  state.scroll.y = 600;
  cx.tick(150);
  assert.ok(enabled(draw(), "ask-allow"));
  // Another request at the same place in the area: from its top, not seen.
  let card = draw(two.ask);
  assert.deepEqual(state.scroll.scrolled.at(-1), 0);
  cx.tick(150);
  assert.ok(!enabled(draw(two.ask), "ask-allow"), "the last one's end says nothing about this one");
  state.scroll.y = 0;
  await laidOut(draw(two.ask), state, cx, { view: 200, content: 830 });
  assert.ok(!enabled(draw(two.ask), "ask-allow"));
  press(draw(two.ask), "ask-to-end", cx);
  assert.equal(state.scroll.scrolled.at(-1), walk(draw(two.ask)).find((e) => e.$calls.some(([n, a]) => n === "id" && a[0] === "ask-text")).$kids.length - 1);
  state.scroll.y = 630;
  cx.tick(150);
  assert.ok(enabled(draw(two.ask), "ask-allow"));
});

test("the down button goes on from where the wheel left the text", async () => {
  const command = Array.from({ length: 60 }, (_, i) => `echo ${i}`).join("\n");
  const { ask, full } = hook("p10", "permission", "Bash", { command });
  const cx = createContext(), state = Asks.askState(cx), on = askOn(full);
  const draw = () => Asks.askDock(T, [ask], state, on);
  await laidOut(draw(), state, cx, { view: 200, content: 1220 });
  state.scroll.y = 600;
  fire(find(draw(), "ask-text"), "on_scroll_wheel", {}, cx);
  press(draw(), "ask-down", cx);
  const first = state.scroll.scrolled.at(-1);
  assert.ok(first > 40, `from row ${first}`);
  press(draw(), "ask-down", cx);
  assert.ok(state.scroll.scrolled.at(-1) > first, "and each press goes further");
});

test("an area too small to show two lines, or higher than the window, shows nothing for sure", async () => {
  const { ask, full } = hook("p7", "permission", "Bash", { command: "ls" });
  const cx = createContext(), state = Asks.askState(cx), on = askOn(full);
  const draw = () => Asks.askDock(T, [ask], state, on);
  // A sliver of a longer text, scrolled to its end.
  await laidOut(draw(), state, cx, { view: 30, content: 200, at: 170 });
  assert.ok(!enabled(draw(), "ask-allow"));
  state.scroll.view = state.scroll.content = 2000;
  cx.tick(150);
  assert.ok(!enabled(draw(), "ask-allow"));
  state.scroll.view = state.scroll.content = 60;
  cx.tick(150);
  assert.ok(enabled(draw(), "ask-allow"));
  assert.ok(!find(draw(), "ask-whole"), "what fits needs no larger view");
});

test("one line that fits is seen, though its area is one line high", async () => {
  const { ask, full } = hook("p9", "permission", "Bash", { command: "ls" });
  const cx = createContext(), state = Asks.askState(cx), on = askOn(full);
  const draw = () => Asks.askDock(T, [ask], state, on);
  await laidOut(draw(), state, cx, { view: 21, content: 21 });
  assert.ok(enabled(draw(), "ask-allow"));
});

test("it stops looking when nothing happens, and looks again when the card is touched", async () => {
  const { ask, full } = hook("p8", "permission", "Bash", { command: "ls" });
  const cx = createContext(), state = Asks.askState(cx), on = askOn(full);
  const card = Asks.askDock(T, [ask], state, on);
  await laidOut(card, state, cx, { view: 100, content: 500 });
  for (let i = 0; i < 100 && cx.timers.length; i++) cx.tick(150);
  assert.equal(cx.timers.length, 0, "no timer while nothing moves");
  state.scroll.y = 400;
  fire(find(card, "ask-text"), "on_scroll_wheel", {}, cx);
  cx.tick(150);
  assert.ok(enabled(Asks.askDock(T, [ask], state, on), "ask-allow"));
});

test("a cut command opens as one numbered view of all of it, and Allow works at its end", async () => {
  const command = Array.from({ length: 300 }, (_, i) => `echo number-${i}-${"y".repeat(40)}`).join("\n");
  const { ask, full } = hook("p2", "permission", "Bash", { command, dangerouslyDisableSandbox: true });
  assert.ok(ask.cut);
  const cx = createContext(), state = Asks.askState(cx), on = askOn(full);
  let card = Asks.askDock(T, [ask], state, on);
  assert.ok(!enabled(card, "ask-allow") && enabled(card, "ask-deny"));
  await laidOut(card, state, cx, { view: 200, content: 200 });
  assert.ok(!enabled(Asks.askDock(T, [ask], state, on), "ask-allow"), "seeing the cut text to its end is not enough");
  press(Asks.askDock(T, [ask], state, on), "ask-whole", cx);
  await settle(cx);
  card = Asks.askDock(T, [ask], state, on);
  assert.ok(Asks.isWhole(state));
  assert.ok(said(card).includes("outside the sandbox"), "the warning stays above the text");
  const all = shownLines(card);
  for (let i = 0; i < 300; i++) assert.ok(all.includes(`number-${i}-`), `line ${i} is in the view`);
  assert.ok(said(card).includes("300"), "lines are numbered");
  await laidOut(card, state, cx, { view: 400, content: 6000 });
  assert.ok(!enabled(Asks.askDock(T, [ask], state, on), "ask-allow"));
  assert.ok(enabled(Asks.askDock(T, [ask], state, on), "ask-deny") && enabled(Asks.askDock(T, [ask], state, on), "ask-terminal"));
  state.scroll.y = 5600;
  cx.tick(150);
  card = Asks.askDock(T, [ask], state, on);
  assert.ok(enabled(card, "ask-allow"));
  // Shut again, it was still seen.
  press(card, "ask-close", cx);
  card = Asks.askDock(T, [ask], state, on);
  assert.ok(!Asks.isWhole(state) && enabled(card, "ask-allow"));
  press(card, "ask-allow", cx);
  await settle(cx);
  assert.deepEqual(on.answered, [{ option: "yes", read: "token" }]);
});

test("an answer that wasn't taken is said, and the next ask starts clean", async () => {
  const one = hook("p3", "permission", "Bash", { command: "ls" }), two = hook("p4", "permission", "Bash", { command: "pwd" });
  const cx = createContext(), state = Asks.askState(cx), on = askOn(one.full);
  on.result = { ok: false, stale: true };
  await laidOut(Asks.askDock(T, [one.ask, two.ask], state, on), state, cx, { view: 60, content: 60 });
  press(Asks.askDock(T, [one.ask, two.ask], state, on), "ask-allow", cx);
  await settle(cx);
  let card = Asks.askDock(T, [one.ask, two.ask], state, on);
  assert.ok(said(card).includes("asks something else now"));
  press(card, "ask-after", cx);
  card = Asks.askDock(T, [one.ask, two.ask], state, on);
  assert.ok(said(card).includes("pwd") && !said(card).includes("asks something else now"));
  // The one on the card stays on it when an earlier one goes.
  assert.ok(said(Asks.askDock(T, [two.ask], state, on)).includes("pwd"));
  assert.equal(Asks.askDock(T, [{ id: "i", kind: "item" }], state, on), null);
});

test("questions are sent only when each has an answer", async () => {
  const ask = { id: "q1", kind: "question", how: "hook", who: "Scout", title: "Questions", detail: "", options: [], questions: [
    { header: "Color", question: "Which color?", multi: false, options: [{ key: "a", label: "Blue" }, { key: "b", label: "Orange" }] },
    { header: "Extras", question: "Which extras?", multi: true, options: [{ key: "c", label: "Tests" }, { key: "d", label: "Docs" }] }] };
  const cx = createContext(), state = Asks.askState(cx), on = askOn([]);
  const draw = () => Asks.askDock(T, [ask], state, on);
  assert.ok(!enabled(draw(), "ask-send"));
  arrive(draw(), cx);
  press(draw(), "ask-opt-0", cx);
  press(draw(), "ask-opt-1", cx); // one choice only: the second replaces the first
  press(draw(), "ask-part-next", cx);
  press(draw(), "ask-opt-0", cx);
  press(draw(), "ask-opt-1", cx);
  press(draw(), "ask-send", cx);
  await settle(cx);
  assert.deepEqual(on.answered, [{ answers: [["b"], ["c", "d"]] }]);
});

test("what only the terminal can answer offers just that", () => {
  const cx = createContext(), state = Asks.askState(cx), on = askOn([]);
  const card = Asks.askDock(T, [{ id: "x", kind: "terminal", how: "terminal", terminal: "t2", who: "Scout", title: "Wants your approval", question: "approve Bash: rm -r build", detail: "", options: [] }], state, on);
  assert.ok(said(card).includes("rm -r build"));
  assert.deepEqual(walk(card).filter((e) => e.$tag === "button").map((e) => e.$args[0]), ["ask-terminal"]);
});

// ---- the queue ----

test("the queue strip changes, moves, sends and removes what waits", async () => {
  const cx = createContext(), state = Queue.queueState(cx), done = [];
  const on = Object.fromEntries(["edit", "remove", "move", "sendNow", "resend", "resume"].map((k) => [k, async (...a) => { done.push([k, ...a]); return true; }]));
  const queue = { paused: true, items: [{ id: "a", state: "unsure", text: "first" }, { id: "b", state: "waiting", text: "second" }, { id: "c", state: "waiting", text: "third" }, { id: "d", state: "waiting", text: "fourth" }] };
  const draw = () => Queue.queueStrip(T, queue, state, on);
  assert.equal(Queue.queueStrip(T, { items: [] }, state, on), null);
  let strip = draw();
  assert.ok(find(strip, "queued-d"), "every row, in an area that scrolls");
  const tight = () => Queue.queueStrip(T, queue, state, on, { high: 34 });
  assert.ok(!find(tight(), "queued-a") && find(tight(), "queue-resume"));
  press(tight(), "queue-show", cx);
  assert.ok(find(tight(), "queued-d"));
  assert.ok(!find(strip, "queued-a-now"), "one that may have gone isn't simply sent");
  press(strip, "queued-a-again", cx);
  press(strip, "queued-b-down", cx);
  press(strip, "queued-b-now", cx);
  press(strip, "queued-c-remove", cx);
  press(strip, "queue-resume", cx);
  press(draw(), "queued-b-edit", cx);
  state.input.set_value("second, changed");
  press(draw(), "queued-b-save", cx);
  await settle(cx);
  assert.deepEqual(done, [["resend", "a"], ["move", "b", 2], ["sendNow", "b"], ["remove", "c"], ["resume"], ["edit", "b", "second, changed"]]);
});

test("Send now says why when it did nothing", async () => {
  const queue = { paused: false, items: [{ id: "a", state: "waiting", text: "first" }] };
  const after = async (result) => {
    const cx = createContext(), state = Queue.queueState(cx);
    const on = { sendNow: async () => result, changed: async () => {} };
    press(Queue.queueStrip(T, queue, state, on), "queued-a-now", cx);
    await settle(cx);
    return said(Queue.queueStrip(T, queue, state, on)).replace(said(Queue.queueStrip(T, queue, Queue.queueState(cx), on)), "").trim();
  };
  // What store.js `send` and queue.js `take` can answer, as they answer it.
  assert.match(await after({ why: "held" }), /being changed/);
  assert.match(await after({ why: "sending" }), /[Aa]nother message is on its way/);
  assert.match(await after({ why: "empty" }), /on its way, or gone/);
  assert.match(await after({ why: "gone" }), /chat is gone/);
  assert.match(await after({ why: "blocked" }), /asking something/);
  assert.match(await after({ why: "busy", error: new Error("Scout is being started by another window. Send this again in a moment.") }), /another window/);
  assert.match(await after({ why: "failed", error: new Error("No room.") }), /No room\./);
  assert.match(await after({ why: "failed" }), /wasn't sent/);
  // Its row says so already; and a message that went needs no words.
  assert.equal(await after({ why: "unsure" }), "");
  assert.equal(await after({ sent: queue.items[0] }), "");
});

test("the strip does not say a message will go when only the person can send it", () => {
  const cx = createContext(), state = Queue.queueState(cx);
  const head = (...states) => said(Queue.queueStrip(T, { items: states.map((s, n) => ({ id: `q${n}`, state: s, text: `m${n}` })) }, state, {}));
  assert.match(head("unsure"), /1 queued · waits for you/);
  assert.match(head("failed"), /waits for you/);
  assert.match(head("unsure", "waiting"), /sent one at a time when it is free/);
  assert.match(head("sending"), /sent one at a time when it is free/);
});

// ---- the composer ----

async function composer({ files = [] } = {}) {
  reset();
  await makeBot("scout", { first: false, chats: [{ id: "home" }, { id: "c1", title: "Side" }] });
  const b = (await S.listBots())[0], cx = createContext();
  const area = TextareaState.new({ value: "" });
  area.selected_range = () => ({ start: area.value().length, end: area.value().length });
  const state = Composer.composerState(cx, { area, sources: () => ({ agent: "claude", bots: [{ slug: "clerk", name: "Clerk" }], items: [{ n: 3, title: "Fix it", status: "needs_you" }] }),
    index: { search: async () => ({ entries: files, loading: false }) } });
  Composer.openDraft(state, b, "home", cx);
  await settle(cx);
  const type = async (value) => { area.set_value(value); area.fire("change", {}, cx); await settle(cx); };
  const draw = () => Composer.composerView(T, state, {});
  return { b, cx, area, state, type, draw };
}

test("@ opens a menu over the box; the arrows and Enter pick; Escape closes it until another", async () => {
  const { cx, area, state, type, draw } = await composer();
  assert.ok(cx.bound.some((k) => k.keystroke === "enter" && k.context === "BotsTypeahead > Input"));
  const box = () => find(draw(), "composer-box");
  const context = () => box().$calls.some(([n]) => n === "key_context");
  assert.ok(!context(), "the box's own keys work while there is no menu");
  await type("see @");
  assert.ok(context());
  assert.ok(said(draw()).includes("Clerk") && said(draw()).includes("needs you"));
  fire(box(), "on_action:bots-menu::down", null, cx);
  assert.equal(state.menu.at, 1);
  fire(box(), "on_action:bots-menu::up", null, cx);
  fire(box(), "on_action:bots-menu::enter", null, cx);
  assert.equal(area.value(), "see @Clerk ");
  assert.equal(state.menu, null);
  await type("see @Clerk @");
  fire(box(), "on_action:bots-menu::escape", null, cx);
  assert.equal(state.menu, null);
  await type("see @Clerk @c");
  assert.equal(state.menu, null, "stays closed for this one");
  await type("see @Clerk @c and @");
  assert.ok(state.menu);
});

test("plain typing draws nothing when the view says nothing it shows changed", async () => {
  const { cx, state, type } = await composer();
  state.same = () => true;
  await type("a");
  const drawn = cx.notified;
  await type("ab");
  await type("abc");
  assert.equal(cx.notified, drawn);
  await type("abc @");
  assert.ok(cx.notified > drawn, "a menu opens");
  const open = cx.notified;
  await type("abc @ ");
  assert.ok(cx.notified > open, "and closes");
});

test("a press on an entry picks it", async () => {
  const { cx, area, type, draw } = await composer();
  await type("@cl");
  press(draw(), "menu-0", cx);
  assert.equal(area.value(), "@Clerk ");
});

test("each chat keeps its draft, and a message that didn't go comes back", async () => {
  const { b, cx, area, state, type } = await composer();
  await type("half written");
  Composer.openDraft(state, b, "c1", cx);
  await settle(cx);
  assert.equal(area.value(), "");
  await type("the other");
  Composer.openDraft(state, b, "home", cx);
  await settle(cx);
  assert.equal(area.value(), "half written");
  assert.ok(Composer.submit(state, cx, async () => { throw new Error("The agent is not there."); }));
  assert.equal(area.value(), "");
  await settle(cx);
  assert.equal(area.value(), "half written");
  assert.equal(state.note, "The agent is not there.");
  const sent = [];
  Composer.submit(state, cx, async (text) => { sent.push(text); });
  await settle(cx);
  assert.deepEqual(sent, ["half written"]);
  assert.equal(area.value(), "");
  assert.equal(Composer.submit(state, cx, async () => {}), false, "nothing to send");
});

test("a long paste becomes a file, a dropped picture gets a small one the app can draw, and both can go", async () => {
  const { cx, area, state, type, draw } = await composer();
  const picture = join(fake.temp, "a picture.png").replaceAll("\\", "/");
  writeFileSync(picture, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(20)]));
  await type("look: ");
  await type(`look: ${"z".repeat(30000)}`);
  assert.equal(area.value(), "look: ");
  Composer.addFiles(state, [picture], cx);
  await settle(cx);
  assert.deepEqual(state.draft.attachments.map((a) => a.kind), ["paste", "image"]);
  const [paste, shot] = state.draft.attachments;
  // (Nothing here shrinks it: the picture is no picture. core-chatsend.test.mjs has real ones.)
  assert.equal(state.thumbs.get(shot.id), null);
  assert.ok(Composer.message(state).includes(paste.path));
  press(draw(), `att-${paste.id}-look`, cx);
  await settle(cx);
  assert.ok(state.text.startsWith("zzz"));
  press(draw(), `att-${paste.id}-off`, cx);
  await settle(cx);
  assert.deepEqual(state.draft.attachments, [shot]);
  assert.ok(!existsSync(paste.path), "its kept copy goes with it");
  Composer.addFiles(state, [join(fake.temp, "gone.txt").replaceAll("\\", "/")], cx);
  await settle(cx);
  assert.ok(state.note);
});

// ---- names and room ----

test("an open preview stays above the attachments, with its own way to close it", () => {
  const list = Array.from({ length: 10 }, (_, i) => ({ id: `f${i}`, kind: "file", name: `n${i}.log`, path: `/w/n${i}.log` }));
  const seen = [];
  const out = Extras.attachments(T, list, { preview: "f7", high: 116, scroll: Extras.chipScroll(), width: 320 }, { preview: (id) => seen.push(id), remove() {} });
  assert.ok(find(out, "att-preview"));
  assert.ok(!find(find(out, "attachments"), "att-preview"), "not in the part that scrolls");
  press(out, "att-preview-close", createContext());
  assert.deepEqual(seen, [null]);
});

test("a long name is cut in the middle, so that names that begin alike differ", () => {
  const a = Parts.middle("a-very-long-file-name-number-1.log", 14), b = Parts.middle("a-very-long-file-name-number-2.log", 14);
  assert.notEqual(a, b);
  assert.ok(a.startsWith("a-very") && a.endsWith("1.log") && a.includes("…") && a.length <= 14);
  assert.equal(Parts.middle("short.ts", 14), "short.ts");
  assert.ok(Parts.middle("ảnh chụp màn hình rất là dài số 12.png".normalize("NFD"), 14).normalize("NFC").endsWith("12.png"));
  assert.ok(!/\uFFFD|[\uD800-\uDBFF]…|…[\uDC00-\uDFFF]/.test(Parts.middle("🙂".repeat(30), 9)));
});

test("the card, the queue and the attachments share about half the chat", () => {
  for (const height of [600, 800, 1200]) {
    const s = Parts.shares(height, { ask: true, queued: true, files: 10 });
    assert.ok(s.ask + s.queue + s.chips <= height / 2 + 1, `${height}`);
  }
  const tight = Parts.shares(400, { ask: true, queued: true, files: 10 });
  assert.ok(tight.ask >= 220, "the card keeps what its buttons and two lines need");
});

// ---- the small pieces ----

test("the meter is there only when the size is known, and copying says so", async () => {
  assert.equal(Extras.meter(T, null), null);
  assert.ok(said(Extras.meter(T, { used: 156000, limit: 200000, percent: 78 })).includes("78%"));
  assert.ok(said(Extras.meter(T, { used: 84000, percent: null })).includes("84k"));
  const cx = createContext(), state = Extras.actionState();
  let copied = 0;
  const draw = () => Extras.messageActions(T, "m1", state, { copy: async () => { copied++; } });
  press(draw(), "m1-copy", cx);
  await settle(cx);
  assert.equal(copied, 1);
  assert.equal(state.copied, "m1");
  assert.equal(walk(draw()).filter((e) => e.$tag === "button").length, 1);
  assert.equal(Extras.quoted("a\nb"), "> a\n> b\n\n");
});

test("a card too narrow for one row of buttons says them in short words, and Approve stays in it", () => {
  const command = Array.from({ length: 40 }, (_, i) => `echo ${i}`).join("\n");
  const { ask, full } = hook("p11", "permission", "Bash", { command });
  const cx = createContext(), state = Asks.askState(cx), on = askOn(full);
  const draw = () => Asks.askDock(T, [ask], state, on);
  const at = (width) => { fire(find(draw(), "ask-text"), "on_size_change", { width, height: 100 }, cx); state.over = true; return said(draw()); };
  assert.ok(at(700).includes("Open the whole of it"));
  const narrow = at(580);
  assert.ok(narrow.includes("All of it") && narrow.includes("End") && narrow.includes("Terminal"), String(narrow));
  assert.ok(!narrow.includes("Open the whole of it"));
});

test("a card's title starts where its text does, and a radio is level with its label's line", () => {
  const ask = { id: "p12", kind: "question", how: "hook", terminal: "t9", who: "Scout", title: "a question", options: [],
    questions: [{ question: "Which way?", header: "Way", multi: false, options: [{ key: "Hot", label: "Hot" }, { key: "Cold", label: "Cold" }] }] };
  const cx = createContext(), state = Asks.askState(cx), el = root(Asks.askDock(T, [ask], state, askOn(async () => null)));
  const has = (e, name) => e.$calls.some(([n]) => n === name), call = (e, name) => e.$calls.find(([n]) => n === name)?.[1][0];
  const mark = walk(el).find((e) => String(call(e, "id")).startsWith("ask-drawn-"));
  assert.ok(has(mark, "absolute"), "what only reports the layout takes no room before the title");
  const option = byId(el, "ask-opt-0");
  assert.equal(call(option.$kids[0], "h"), call(option.$kids[1].$kids[0], "min_h"), "one height for both");
});

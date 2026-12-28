import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, mod, texts, walk, byId, fire, makeBot } from "./support/harness.mjs";
import { command } from "./support/herdr.mjs";
import { view, bot, idle } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

const item = (n, more = {}) => ({ n, title: `Item ${n}`, status: "planned", asks: [], links: [], activity: [], description: "", chat: "home", mtime: Date.now(), ...more });
async function shown(items) {
  const s = await view("view");
  const b = bot("ann");
  s.v.bots = [b]; s.v.sel = "ann"; s.v.side = "home"; s.v.itemsBy.ann = items;
  const H = await mod("bots/home.js");
  const t = (await import("./support/harness.mjs")).theme();
  return { ...s, b, home: () => H.side(s.v, b, t, true), draw: () => H.side(s.v, b, t, true) };
}

test("Home's search finds items in folded sections; arrows and Enter open one", async () => {
  const { v, cx, home } = await shown([item(1, { title: "Ship it" }), item(2, { title: "Café menu" }), item(3, { title: "Cafe two" })]);
  v.toggleItemSearch(cx);
  v.itemQuery.set_value("cafe");
  let el = home();
  assert.ok(!texts(el).includes("Ship it"));
  assert.ok(byId(el, "item-2") && byId(el, "item-3"), "Planned starts folded");
  v.itemSearchKey({ key: "down" }, cx);
  home();
  v.itemQuery.fire("submit", {}, cx);
  assert.equal(v.item, v.matches[1]);
  v.item = null;
  v.itemSearchKey({ key: "escape" }, cx);
  assert.equal(v.searchingItems, false);
  assert.ok(!byId(home(), "item-2"));
});

test("a row under the pointer offers Done, Snooze and Cancel", async () => {
  const { v, cx, home } = await shown([item(1, { status: "working" })]);
  v.hoverItem = 1;
  const el = home();
  assert.ok(byId(el, "item-done-1") && byId(el, "item-snz-1"));
  let asked;
  v.ask = (spec) => { asked = spec; };
  fire(byId(el, "item-cancel-1"), "on_click", {}, cx);
  assert.match(asked.title, /Cancel Item 1/);
});

const asks = [
  { question: "Which one?", context: "", options: [{ label: "A", detail: "" }, { label: "B", detail: "" }], recommended: null, multi: false },
  { question: "When?", context: "", options: [], recommended: null, multi: false },
  { question: "Who else?", context: "", options: [{ label: "Kim", detail: "" }, { label: "Lee", detail: "" }], recommended: null, multi: true },
];

test("several questions show at once; one is skipped and one Send takes them all", async () => {
  const { v, cx, home } = await shown([item(1, { status: "needs_you", asks, ask: asks[0] })]);
  v.item = 1;
  let el = home();
  for (const q of asks) assert.ok(texts(el).includes(q.question), q.question);
  const sent = [];
  v.sendAnswers = (b, i) => sent.push({ ...v.held["ann#1"] });
  fire(byId(el, "opt-0-1"), "on_click", {}, cx);
  fire(byId(home(), "ask-skip-1"), "on_click", {}, cx);
  fire(byId(home(), "opt-2-0"), "on_click", {}, cx);
  fire(byId(home(), "opt-2-1"), "on_click", {}, cx);
  assert.equal(sent.length, 0, "a question that takes several waits for Send");
  el = home();
  assert.ok(texts(el).includes("Which one? → B") && texts(el).includes("When? → Skipped"), texts(el).join("|"));
  assert.ok(texts(el).includes("2 answered, 1 skipped"));
  fire(byId(el, "asks-send"), "on_click", {}, cx);
  assert.deepEqual(sent, [{ "Which one?": "B", "When?": null, "Who else?": ["Kim", "Lee"] }]);
});

test("an answer handed to the agent is marked delivered; a queued one is not", async () => {
  await view("view");
  const S = await mod("bots/store.js"), dir = await makeBot("ann");
  const b = { slug: "ann", name: "Ann", home: dir, agent: "claude" };
  const one = async (n, result) => {
    await writeFile(join(dir, "items", `${n}.json`), JSON.stringify({ n, title: "T", status: "needs_you", ask: { question: "Q?" } }));
    S.setMailer(async () => result);
    const [i] = (await S.listItems(b)).filter((x) => x.n === n);
    await S.answerItem(b, i, [{ question: "Q?", answer: "yes" }]);
    return (await S.listItems(b)).find((x) => x.n === n).activity.at(-1).delivered;
  };
  assert.equal(await one(1, "sent"), true);
  assert.equal(await one(2, "held"), undefined);
});

test("a usage limit stands out with when it goes on; an emoji is not cut in half", async () => {
  const { v } = await view("sidebar");
  const side = await mod("bots/side.js"), ui = await mod("bots/ui.js"), b = bot("ann");
  v.bots = [b];
  fake.shared.set("bots.limit", { ann: { reset: Date.now() + 3600000, continued: false } });
  const [line, , color] = side.lineOf(v, b);
  assert.match(line, /^Usage limit · continues at \d/);
  assert.ok(color);
  assert.equal(ui.clip("ab😀cd", 4), "ab…");
});

test("memory upkeep's time of day is checked and saved", async () => {
  const { v, cx } = await view("view");
  const dir = await makeBot("ann", { tidy: "nightly" });
  v.bots = [bot("ann", { home: dir })]; v.sel = "ann";
  v.act = (_cx, work) => work();
  v.sTidyAt.set_value("25:00"); v.saveTidyAt(cx);
  assert.match(v.note, /HH:MM/);
  v.sTidyAt.set_value("9:30"); v.saveTidyAt(cx);
  await idle();
  assert.equal(JSON.parse(await readFile(join(dir, "bot.json"), "utf8")).tidy_at, "09:30");
});

test("Cancel stale counts what it cancels, and is not offered under a search", async () => {
  const { v, cx, home } = await shown([item(1, { stale: true, title: "Old one" }), item(2, { stale: true, title: "Other" })]);
  v.setFold(bot("ann"), "stale", false);
  assert.ok(byId(home(), "stale-cancel"));
  v.toggleItemSearch(cx); v.itemQuery.set_value("old");
  assert.ok(!byId(home(), "stale-cancel"));
  v.toggleItemSearch(cx);
  let got;
  v.cancelStale = (_b, _cx, list) => { got = list; };
  fire(byId(home(), "stale-cancel"), "on_click", {}, cx);
  const yes = byId(home(), "stale-yes");
  assert.ok(texts(yes).includes("Cancel 2"));
  fire(yes, "on_click", {}, cx);
  assert.deepEqual(got.map((i) => i.n).sort(), [1, 2]);
});

const q = (question, options = [], multi = false) => ({ question, context: "", options: options.map((label) => ({ label, detail: "" })), recommended: null, multi });
async function asked(list) {
  const s = await shown([item(1, { status: "needs_you", asks: list, ask: list[0] })]);
  s.v.item = 1;
  const sent = [], comments = [];
  s.v.sendAnswers = (_b, i) => sent.push({ ...s.v.held["ann#1"] });
  s.v.comment = (_b, _i, text) => comments.push(text);
  const change = (next) => { s.v.itemsBy.ann = [item(1, { status: "needs_you", asks: next, ask: next[0] })]; };
  const type = (text) => { s.v.reply.set_value(text); s.home(); };
  const send = () => s.v.answer(s.v.reply.value().trim(), s.cx);
  return { ...s, sent, comments, change, type, send, press: (id) => fire(byId(s.home(), id), "on_click", {}, s.cx) };
}

test("a held answer whose other question was dropped can still be sent", async () => {
  const { home, press, change, sent } = await asked([q("One?", ["A"]), q("Two?", ["B"])]);
  press("opt-0-0");
  change([q("One?", ["A"])]);
  assert.ok(byId(home(), "asks-send"));
  assert.ok(texts(home()).includes("1 of 1 answered"), texts(home()).join("|"));
  press("asks-send");
  assert.deepEqual(sent, [{ "One?": "A" }]);
});

test("a typed answer goes to the question it was asked for, picks held or not", async () => {
  const { v, press, type, send, sent } = await asked([q("One?"), q("Two?", ["x", "y"], true)]);
  press("opt-1-0");
  press("ask-type-1");
  type("z");
  send();
  assert.equal(v.held["ann#1"]["Two?"], "z");
  assert.ok(!("One?" in v.held["ann#1"]));
  assert.equal(sent.length, 0);
});

test("Skip or an option elsewhere leaves a typed reply aimed where it was", async () => {
  const { v, press, type, send } = await asked([q("One?"), q("Two?"), q("Three?", ["c"]), q("Four?", ["m"], true)]);
  press("ask-type-1");
  type("for two");
  press("opt-2-0");
  press("ask-skip-3");
  send();
  assert.equal(v.held["ann#1"]["Two?"], "for two");
});

test("a reply for a question that is gone is kept and said, never sent to another", async () => {
  const { v, press, type, send, change, comments, sent } = await asked([q("One?"), q("Two?")]);
  press("ask-type-1");
  type("for two");
  change([q("One?")]);
  send();
  assert.equal(v.reply.value(), "for two");
  assert.match(v.note, /no longer asked/);
  assert.deepEqual([sent, comments, v.held["ann#1"] ?? {}], [[], [], {}]);
  send();
  assert.deepEqual(comments, ["for two"]);
  assert.deepEqual(sent, []);
});

test("an option with a comma in it stays one pick", async () => {
  const { v, press, home, sent } = await asked([q("One?"), q("Two?", ["Red", "Red, blue"], true)]);
  press("opt-1-1");
  assert.ok(byId(home(), "opt-1-1"));
  assert.deepEqual(v.held["ann#1"]["Two?"], ["Red, blue"]);
});

test("what takes its own control away leaves the keyboard in the panel", async () => {
  const { v, cx, home } = await shown([item(1, { status: "working" }), item(2, { stale: true })]);
  const kept = (id, ...event) => {
    v.bodyFocus.focused = false;
    fire(byId(home(), id), "on_click", event[0] ?? {}, cx);
    assert.ok(v.bodyFocus.focused, id);
  };
  kept("item-1");
  assert.equal(v.item, 1);
  kept("item-back");
  v.setFold(bot("ann"), "stale", false);
  kept("stale-cancel");
  kept("stale-keep");
  v.toggleItemSearch(cx);
  v.bodyFocus.focused = false;
  v.toggleItemSearch(cx);
  assert.ok(v.bodyFocus.focused, "closing the search");
});

test("Home's and an item's controls are named buttons, and x picks a marked row", async () => {
  const { v, cx, home } = await shown([item(1, { status: "needs_you", asks: asks.slice(0, 1), ask: asks[0], links: ["notes.md"] }), item(2, { status: "working" })]);
  const buttons = (el, ids) => {
    for (const id of ids) {
      const found = byId(el, id);
      assert.equal(found?.$tag, "button", id);
    }
  };
  buttons(home(), ["sec-needs_you", "item-2", "items-search", "flt", "side-settings", "head-face", "head-more"]);
  const row = byId(home(), "item-2");
  fire(row, "on_key_up", { key: "tab" }, cx);
  fire(byId(home(), "item-2"), "on_key_down", { key: "x" }, cx);
  assert.deepEqual([...v.picked], [2]);
  buttons(home(), ["picks-move", "picks-clear"]);
  v.clearPicks();
  v.item = 1;
  buttons(home(), ["item-back", "item-status", "item-snooze", "item-chat", "link-0", "opt-0", "ask-type-0", "ask-reply", "item-send"]);
});

// The kit adds the rows' heights up to know what is in view: anything else in the area, and no key runs in it.
test("everything in Home's and an item's scrolling part is one of inView's rows", async () => {
  const { v, home } = await shown([item(1, { status: "needs_you", asks, ask: asks[0] })]);
  const rows = (area) => {
    const kids = byId(home(), area).$kids;
    assert.ok(kids.length > 1, area);
    for (const kid of kids) assert.ok(kid.$calls.some(([n, a]) => n === "id" && String(a[0]).includes("-at-")), `${area}: a child that is not a row`);
  };
  rows("home-rows");
  v.item = 1;
  rows("item-body");
});

test("\"Select\" in an item's menu picks that item", async () => {
  const { v, b } = await shown([item(1), item(2)]);
  v.itemMenu(b, [v.itemsBy.ann[1]], "row");
  const [label, verb] = fake.log.openOverlay.at(-1).props.items[0];
  assert.equal(label, "Select");
  command(verb);
  await idle();
  assert.deepEqual([...v.picked], [2]);
});

// Every copy of the mod hears a command: the next menu opens in the one whose menu asked for it.
test("a menu that opens the next one keeps both in the view, on the button that asked", async () => {
  const { v, cx, b } = await shown([item(1)]);
  b.closed = [{ id: "c2", title: "Old one", session: "s2", agent: "claude" }];
  b.chats ??= [];
  const draw = () => v.render();
  fire(byId(draw(), "head-more"), "on_click", {}, cx);
  const row = (label) => walk(byId(draw(), "bots-menu")).find((e) => e.$calls.some(([n, a]) => n === "accessibility_label" && a[0] === label));
  fire(row("Reopen a closed chat…"), "on_click", { stop_propagation() {} }, cx);
  assert.equal(byId(draw(), "bots-menu"), undefined, "the first menu shut");
  command("closed-ann");
  await idle();
  assert.ok(row("Old one"), "the closed chats hang from the same button");
  assert.equal(byId(draw(), "head-more-menu").$tag, "popup");
  assert.deepEqual(fake.log.openOverlay, []);
});

test("a suggestion offers Start first, then Dismiss, as before", async () => {
  const { v, b, draw } = await shown([]);
  v.sugg = { looked: null, list: [{ id: "s", state: "open", title: "Idea", at: Date.now() }] };
  const ids = walk(draw()).flatMap((e) => e.$calls.filter(([n, a]) => n === "id" && /^sg-(start|no)-s$/.test(a[0])).map(([, a]) => a[0]));
  assert.deepEqual(ids, ["sg-start-s", "sg-no-s"]);
});

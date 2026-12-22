import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, mod, texts, walk, byId, fire, makeBot } from "./support/harness.mjs";
import { view, bot, idle } from "./ui-helpers.mjs";

const item = (n, more = {}) => ({ n, title: `Item ${n}`, status: "planned", asks: [], links: [], activity: [], description: "", chat: "home", mtime: Date.now(), ...more });
async function shown(items) {
  const s = await view("view");
  const b = bot("ann");
  s.v.bots = [b]; s.v.sel = "ann"; s.v.side = "home"; s.v.itemsBy.ann = items;
  const H = await mod("bots/home.js");
  const t = (await import("./support/harness.mjs")).theme();
  return { ...s, b, home: () => H.side(s.v, b, t, true) };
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
  assert.deepEqual(sent, [{ "Which one?": "B", "When?": null, "Who else?": "Kim, Lee" }]);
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

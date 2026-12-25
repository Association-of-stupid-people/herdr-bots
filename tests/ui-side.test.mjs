import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod, texts, walk, byId, fire, renderOps, resetOps } from "./support/harness.mjs";
import { view, bot, term, env, idle } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

// `count` bots with 5 chats and 10 workers each, all running something.
function crowd(v, count, unfolded) {
  v.bots = Array.from({ length: count }, (_, n) => bot(`bot${n}`, { created: `2026-01-01T00:${String(n % 60).padStart(2, "0")}:00`, chats: [1, 2, 3, 4, 5].map((c) => ({ id: `c${c}`, title: `Chat ${c}` })) }));
  for (const b of v.bots) {
    v.workersBy[b.slug] = Array.from({ length: 10 }, (_, n) => ({ n, title: `Job ${n}`, status: n < 4 ? "running" : "finished" }));
    v.itemsBy[b.slug] = []; v.purpose[b.slug] = "Does things.";
  }
  fake.terminals = v.bots.flatMap((b) => [term(b.slug, "working"), term(b.slug, "idle", { chat: "c1" }), term(b.slug, "working", { worker: "0" })]);
  fake.shared.set("bots.unfolded", unfolded ? Object.fromEntries(v.bots.map((b) => [b.slug, true])) : {});
}
const cards = (el) => walk(el).filter((e) => e.$calls.some(([n, a]) => n === "id" && String(a[0]).startsWith("card-home-")));
const measure = (draw) => { resetOps(); fake.count = {}; const el = draw(); return { el, ops: renderOps() }; };

for (const unfolded of [false, true]) {
  test(`a sidebar of many bots costs no more for what is off screen (${unfolded ? "unfolded" : "folded"})`, async (t) => {
    const { v, draw } = await view("sidebar");
    const LIMITS = (await mod("bots/side.js")).LIMITS;
    const ms = LIMITS.ms;
    LIMITS.ms = 1e9; // the count is what is measured here
    try {
      crowd(v, 60, unfolded);
      const sixty = measure(draw);
      assert.equal(fake.count.terminals, 1, "one look at the terminals per render");
      assert.ok(fake.count.shared < 40, `shared() read ${fake.count.shared} times`);
      crowd(v, 240, unfolded);
      const more = measure(draw);
      t.diagnostic(`renderOps: 60 bots ${sixty.ops}, 240 bots ${more.ops}`);
      assert.ok(Math.abs(more.ops - sixty.ops) < sixty.ops * 0.05, `${sixty.ops} -> ${more.ops}`);
      assert.match(texts(more.el).join("\n"), /Show \d+ more/);
    } finally { LIMITS.ms = ms; }
  });
}

test("a hover card is built only for the row under the pointer", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 5, false);
  let el = draw();
  assert.equal(cards(el).length, 0);
  const hovers = () => walk(el).filter((e) => e.$tag === "hovercard").length;
  assert.equal(hovers(), 5);
  fire(byId(el, "side-bot2"), "on_hover", true, cx);
  el = draw();
  assert.equal(cards(el).length, 1);
  assert.ok(byId(el, "card-home-bot2"));
  assert.equal(hovers(), 5, "the tree keeps its shape");
  fire(byId(el, "side-bot2"), "on_hover", false, cx);
  assert.equal(cards(draw()).length, 1, "the card stays while the pointer may be moving into it");
});

test("past the time budget the rest are plain rows, never nothing", async () => {
  const { v, draw } = await view("sidebar");
  crowd(v, 10, false);
  const real = Date.now;
  let at = real();
  Date.now = () => (at += 8);
  let el;
  try { el = draw(); } finally { Date.now = real; }
  const shown = texts(el);
  for (const b of v.bots) assert.ok(shown.includes(b.name), b.name);
  const pictured = walk(el).filter((e) => e.$tag === "hovercard").length;
  assert.ok(pictured > 0 && pictured < 10, `${pictured} full rows`);
});

test("a row that can't be drawn leaves the others", async () => {
  const { v, draw } = await view("sidebar");
  crowd(v, 3, false);
  Object.defineProperty(v.bots[1], "paused", { get() { throw new Error("broken bot"); } });
  const el = draw();
  const shown = texts(el);
  assert.ok(shown.includes("Bot0") && shown.includes("Bot1") && shown.includes("Bot2"), shown.join("|"));
  assert.ok(shown.includes("error"));
});

test("Esc drops a rename; Enter and the blur after it save it once", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 2, false);
  let saved = 0;
  v.act = () => { saved++; };
  v.startRename("bot0", "Bot0");
  v.renameInput.set_value("Other");
  fire(byId(draw(), "side-rename-bot0"), "on_key_down", { key: "escape" }, cx);
  v.renameInput.fire("blur", {}, cx);
  assert.equal(saved, 0);
  v.startRename("bot0", "Bot0");
  v.renameInput.set_value("Other");
  v.renameInput.fire("submit", {}, cx);
  v.renameInput.fire("blur", {}, cx);
  assert.equal(saved, 1);
});

test("a drag survives leaving the list at its edge", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 3, false);
  const first = v.entries()[0].key;
  v.dragDown(first, { position: { y: 0 } });
  v.dragMove({ position: { y: 100 } }, cx);
  fire(byId(draw(), "bots-list"), "on_hover", false, cx);
  assert.ok(v.drag?.active);
  fire(byId(draw(), "bots-side"), "on_mouse_up", {}, cx);
  assert.equal(v.drag, null);
  assert.ok(fake.shared.get("bots.order"));
  v.dragDown("bot0", { position: { y: 0 } });
  fire(byId(draw(), "bots-list"), "on_hover", false, cx);
  assert.equal(v.drag, null, "a press that only slid off is no drag");
});

const missingGit = () => ({ missing: ["git"], signedIn: true, tools: {
  git: { key: "git", name: "git", ok: false, required: true, why: "Needed here.", fix: { label: "Install Git", command: "apt install git" } },
  gh: { key: "gh", name: "GitHub CLI", ok: false, required: false, why: "Optional." } } });

test("what is missing is a card, which installs and goes away", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 2, false);
  const side = await mod("bots/side.js");
  const height = side.heightOf(v);
  env.state = missingGit();
  let el = draw();
  assert.match(texts(el).join("\n"), /git is missing/);
  assert.doesNotMatch(texts(el).join("\n"), /GitHub/);
  assert.ok(side.heightOf(v) > height);
  fire(byId(el, "setup-install-git"), "on_click", {}, cx);
  await idle();
  assert.deepEqual(fake.log.run.filter((r) => r.name === "terminal.peek").map((r) => r.args), [{ terminal: "t-install" }]);
  env.state = { missing: [], signedIn: true, tools: {} };
  el = draw();
  assert.doesNotMatch(texts(el).join("\n"), /missing/);
  assert.equal(side.heightOf(v), height);
});

test("a failed install is said on the card and once as a notification", async () => {
  const { v, cx, draw } = await view("view");
  env.state = missingGit();
  env.install = async () => { throw new Error("no official command"); };
  v.installSetup("git", cx);
  await idle();
  assert.match(texts(draw()).join("\n"), /no official command/);
  assert.equal(fake.log.notify.length, 1);
});

test("the New bot dialog shows what is missing; signed out offers to sign in", async () => {
  const { draw } = await view("new");
  env.state = { missing: [], signedIn: false, tools: {} };
  const shown = texts(draw()).join("\n");
  assert.match(shown, /Claude Code isn't signed in/);
  assert.match(shown, /Sign in to Claude Code/);
});

test("setup is looked at again while something is missing", async () => {
  const { v, cx } = await view("view");
  env.state = missingGit();
  const before = env.detects.length;
  v.setupAt = Date.now() - 11000;
  cx.tick(2000);
  await idle();
  assert.equal(env.detects.length, before + 1);
  assert.equal(env.detects.at(-1).force, true);
});

test("bot folders that can't be read are said", async () => {
  const { v, draw } = await view("sidebar");
  v.problems = [{ slug: "odd", error: "bot.json is not JSON" }];
  assert.match(texts(draw()).join("\n"), /odd.*not JSON/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod, texts, walk, byId, fire, renderOps, resetOps } from "./support/harness.mjs";
import { command } from "./support/herdr.mjs";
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
  v.dragMove(held(100), cx);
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
  const card = byId(draw(), "setup-unread");
  assert.equal(texts(card)[0], "Can't read “odd”");
  assert.match(card.$calls.find(([n]) => n === "tooltip")[1][0], /odd.*not JSON/);
});

// Every action is a control with a name, so the keyboard and a screen reader reach it.
const control = (el, id) => {
  const found = byId(el, id);
  assert.ok(found, `no ${id}`);
  assert.equal(found.$tag, "button", id);
  assert.ok(found.$calls.find(([n]) => n === "accessibility_label")?.[1][0], `${id} has no name`);
  return found;
};

test("the sidebar's actions are all named buttons", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 3, false);
  fake.shared.set("bots.unfolded", { bot0: true });
  v.groups = [{ id: "g1", name: "Team", members: ["bot0", "bot1"] }];
  v.suggBy = { bot1: 2 };
  v.folders = [{ id: "f1", name: "Work", keys: [], folded: false }];
  fake.shared.set("bots.folderlist", v.folders);
  const el = draw();
  for (const id of ["side-fold", "side-search", "side-sort", "side-collapse", "side-new",
    "side-bot0", "side-chat-bot0-c1", "side-worker-bot0-0", "side-more-bot0", "side-tips-bot1",
    "side-group-g1", "side-folder-f1", "side-fadd-f1"]) control(el, id);
  fire(byId(el, "side-fold"), "on_click", { stop_propagation() {} }, cx);
  assert.equal(fake.shared.get("bots.folded"), true);
  const shut = draw();
  for (const id of ["side-fold", "side-new", "side-face-bot0"]) control(shut, id);
  fake.shared.set("bots.folded", false);
  v.width = 100;
  const rail = draw();
  for (const id of ["side-bot0", "side-bot1", "side-bot2"]) control(rail, id);
});

test("a row keeps its id when rows come above it", async () => {
  const { v, draw } = await view("sidebar");
  crowd(v, 3, false);
  const wrapper = (el, id) => walk(el).flatMap((e) => e.$calls.filter(([n]) => n === "id").map(([, a]) => String(a[0]))).find((x) => x.startsWith(`side-at-${id}~`));
  const before = wrapper(draw(), "side-bot2");
  assert.ok(before);
  fake.shared.set("bots.unfolded", { bot0: true });
  assert.equal(wrapper(draw(), "side-bot2"), before);
});

test("a press opens a bot, a second renames it, and none lands right after a drag", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 2, false);
  const press = (e = {}) => fire(byId(draw(), "side-bot0"), "on_click", { stop_propagation() {}, ...e }, cx);
  v.dragged = Date.now();
  press({ click_count: 2 });
  assert.equal(v.renaming ?? null, null);
  v.dragged = 0;
  press({ click_count: 2 });
  assert.equal(v.renaming, "bot0");
  assert.ok(byId(draw(), "side-rename-bot0"));
  assert.equal(byId(draw(), "side-bot0").$tag, "h_flex", "no press on a row that holds a field");
});

test("search lists the field, a clear button and a way out of no match", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 3, false);
  v.toggleSearch(cx);
  v.query.set_value("zzz");
  const el = draw();
  assert.ok(byId(el, "side-searchbox"));
  control(el, "side-search-clear");
  fire(control(el, "side-nomatch-clear"), "on_click", { stop_propagation() {} }, cx);
  assert.equal(v.query.value(), "");
});

test("a bot folds from its strip, from its row's arrow keys and from its menu", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 2, false);
  const open = () => Boolean(fake.shared.get("bots.unfolded")?.bot0);
  fire(byId(draw(), "side-fold-bot0"), "on_click", { stop_propagation() {} }, cx);
  assert.equal(open(), true);
  const key = (name) => fire(byId(draw(), "side-bot0"), "on_key_down", { key: name, modifiers: {}, stop_propagation() {} }, { ...cx, stop_propagation() {} });
  key("left");
  assert.equal(open(), false);
  key("right");
  assert.equal(open(), true);
  assert.match(byId(draw(), "side-bot0").$calls.find(([n]) => n === "accessibility_label")[1][0], /unfolded$/);
});

const held = (y) => ({ position: { y }, pressed_button: "left" });
const nothing = { stop_propagation() {} };

test("a drag starts only when the pointer moves with the button down", async () => {
  const { v, cx } = await view("sidebar");
  crowd(v, 3, false);
  v.dragDown("bot0", { position: { y: 0 } });
  v.dragMove({ position: { y: 100 } }, cx); // the release was never heard
  assert.equal(v.drag, null);
  v.dragDown("bot0", { position: { y: 0 } });
  v.dragMove(held(2), cx);
  assert.equal(v.drag.active, false);
  v.dragMove(held(100), cx);
  assert.equal(v.drag.active, true);
});

test("a release no row hears ends the drag, wherever it is", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 3, false);
  v.dragDown("bot0", { position: { y: 0 } });
  v.dragMove(held(100), cx);
  fire(byId(draw(), "bots-side"), "on_window_mouse_up:left", {}, cx);
  cx.tick(0);
  assert.equal(v.drag, null);
  assert.ok(!fake.shared.get("bots.order"), "let go outside the section, nothing moves");
});

test("a drag ends when the pointer leaves the window", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 3, false);
  const before = window.mouse_position;
  try {
    for (const leave of [() => fire(byId(draw(), "bots-list"), "on_hover", false, cx), () => fire(byId(draw(), "bots-side"), "on_window_mouse_move", held(10), cx)]) {
      window.mouse_position = () => ({ x: 100, y: 100 });
      v.dragDown("bot0", { position: { y: 0 } });
      v.dragMove(held(100), cx);
      window.mouse_position = () => ({ x: -4, y: 100 });
      leave();
      assert.equal(v.drag, null);
    }
  } finally { window.mouse_position = before; }
});

test("a press on the fold arrow arms no drag", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 3, false);
  const stopped = cx.stopped;
  fire(byId(draw(), "side-fold-bot0"), "on_mouse_down:left", nothing, cx);
  assert.equal(cx.stopped, stopped + 1);
});

test("renaming from a row's menu keeps the keyboard in the name field", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 2, false);
  fire(byId(draw(), "side-bot0"), "on_mouse_down:right", {}, cx);
  cx.tick(30);
  const item = walk(byId(draw(), "bots-menu")).find((e) => e.$calls.some(([n, a]) => n === "accessibility_label" && a[0] === "Rename"));
  fire(item, "on_click", nothing, cx);
  v.startRename("bot0", "Bot0"); // what the pick's command does
  v.sideFocus.focused = false;
  draw();
  cx.tick(200);
  cx.tick(200);
  assert.ok(!v.sideFocus.focused, "nothing takes the keyboard from the field");
  assert.equal(v.renaming, "bot0");
});

test("a menu a command opens hangs in the view that hears it, whichever drew last", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 2, false);
  draw();
  const K = await mod("bots/kit.js");
  const other = K.hangState(cx, cx.focus_handle());
  v.hung.chain = "side-bot0";
  K.hangIn(other);
  command("tofolder-bot0");
  await idle();
  assert.deepEqual([v.hung.open, other.open], [true, false]);
});

test("the suggestions mark takes no height from the row's line, and keeps its size to press", async () => {
  const { v, draw } = await view("sidebar");
  crowd(v, 2, false);
  v.suggBy = { bot1: 2 };
  const tips = byId(draw(), "side-tips-bot1");
  assert.ok(tips.$calls.some(([n, a]) => n === "my" && a[0] < 0));
});

test("a double press draws the name field and gives it the keyboard once it is drawn", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 2, false);
  let focused = 0;
  v.renameInput.focus = () => focused++;
  const drawn = cx.notified;
  fire(byId(draw(), "side-bot1"), "on_click", { stop_propagation() {}, click_count: 2 }, cx);
  assert.ok(cx.notified > drawn, "the row is drawn again");
  const at = focused;
  cx.tick(60);
  assert.equal(focused, at + 1, "asked again when the field is there");
  v.cancelRename(cx);
  cx.tick(60);
  assert.equal(focused, at + 1);
});

test("Enter or Escape in the name field gives the keyboard back to the row; a press elsewhere does not", async () => {
  const { v, cx, draw } = await view("sidebar");
  crowd(v, 2, false);
  v.act = () => {};
  const tracked = (el) => byId(el, "side-bot1").$calls.some(([n, a]) => n === "track_focus" && a[0] === v.hung.back);
  for (const end of ["blur", "submit", "escape"]) {
    v.hung.owner = null; v.hung.back.focused = false;
    draw();
    v.startRename("bot1", "Bot1", cx);
    const field = byId(draw(), "side-rename-bot1");
    if (end === "escape") fire(field, "on_key_down", { key: "escape" }, cx);
    else v.renameInput.fire(end, {}, cx);
    const after = draw();
    cx.tick(30); cx.tick(60);
    assert.equal(tracked(after), end !== "blur", end);
    assert.equal(v.hung.back.is_focused(), end !== "blur", end);
  }
});

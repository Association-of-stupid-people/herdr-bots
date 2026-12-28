// The harness and model picker (harnessview.js): its dialog, its page of the New bot form, and a switch.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, mount, idle, makeBot, command } from "./support/harness.mjs";
import { byId, fire, texts, walk } from "./support/gpui.mjs";
import { view, LAYOUT, env } from "./ui-helpers.mjs";
import { ok, programs } from "./support/programs.mjs";

const versioned = (version, more) => (args) => (args[0] === "--version" ? ok(version) : more(args));
// Claude signed out, Codex and omp ready, Aider as Herdr itself finds it; the rest is not installed.
function machine() {
  programs("codex", "omp", "aider");
  fake.commands.claude = versioned("2.1.0", () => ok(JSON.stringify({ loggedIn: false })));
  fake.commands.codex = versioned("codex-cli 0.133.0", (a) => (a[0] === "login" ? ok("Logged in") : ok(JSON.stringify({ models: [{ slug: "gpt-x", display_name: "GPT X" }] }))));
  fake.commands.omp = versioned("omp/19.8.12", () => ok(JSON.stringify({ models: Array.from({ length: 30 }, (_, i) => ({ provider: "zen", id: `m${i}`, selector: `zen/m${i}`, name: `Model ${i}` })) })));
  fake.knownAgents = [{ key: "claude", name: "Claude Code", installed: true, run: ["claude"] }, { key: "aider", name: "Aider", installed: true, run: ["aider"] }];
  fake.commands["powershell.exe"] = () => ok(); // nothing reaches the real clipboard
}
const until = async (draw, has) => {
  for (let i = 0; i < 40; i++) { await idle(); const el = draw(); if (has(el)) return el; }
  return draw();
};
const looked = (el) => byId(el, "harness-command-code") && !texts(el).includes("Looking…");
async function opened(role, props = {}) {
  reset({ layout: LAYOUT });
  machine();
  (await mod("bots/harness.js")).reset();
  await makeBot("scout", { first: false, name: "Scout" });
  const { default: Bots } = await mod("bots/main.js");
  return mount(Bots, { role, ...props });
}
const press = (m, el, id) => { const hit = byId(el, id); assert.ok(hit, `${id} is drawn`); fire(hit, "on_click", {}, m.cx); };

const ids = (el) => walk(el).map((e) => e.$calls.find(([n]) => n === "id")?.[1][0]).filter(Boolean);
const picks = (el, key) => ids(el).filter((id) => id.startsWith(`pick-${key}-`)).map((id) => id.slice(`pick-${key}-`.length));

test("the harnesses are folded rows with their counts, the one in use first and open; search opens what matches", async () => {
  const m = await opened("harness", { slug: "scout", id: "a1" });
  let el = await until(m.draw, looked);
  let shown = texts(el).join("\n");
  for (const words of ["Needs sign-in", "claude auth login", "Not installed", "Ready · 1 model", "Ready · 30 models", "starts new conversations"]) assert.ok(shown.includes(words), words);
  assert.ok(!shown.includes("npm i -g @opencode/cli") && !byId(el, "pick-codex-gpt-x"), "the others are folded");
  assert.ok(ids(el).indexOf("harness-claude") < ids(el).indexOf("harness-codex"), "the one in use is first");
  assert.ok(ids(el).indexOf("harness-codex") < ids(el).indexOf("harness-aider") && ids(el).indexOf("harness-aider") < ids(el).indexOf("harness-opencode"), "other agents after those Bots knows");
  for (const key of ["codex", "omp", "aider", "opencode"]) press(m, m.draw(), `harness-${key}`);
  el = m.draw(); shown = texts(el).join("\n");
  for (const words of ["npm i -g @opencode/cli", "19 more: search to find one.", "goes by its own settings"]) assert.ok(shown.includes(words), words);
  press(m, el, "harness-omp");
  assert.deepEqual(picks(m.draw(), "omp"), [], "and folds again");
  m.view.hq.set_value("Model 29");
  el = m.draw();
  assert.ok(byId(el, "pick-omp-zen/m29"));
  assert.ok(!byId(el, "pick-codex-gpt-x") && !texts(el).includes("claude auth login"));
  press(m, el, "pick-omp-zen/m29");
  await idle();
  assert.deepEqual(fake.shared.get("bots.answer").value, { agent: "omp", model: "zen/m29" });
  assert.equal(fake.log.closeOverlay.length, 1);
});

test("it opens on the choice in use, its model marked, with the provider beside and the icon Herdr has", async () => {
  await opened("harness", { slug: "nobody", id: "a0" });
  await makeBot("kit", { first: false, name: "Kit", agent: "omp", model: "zen/m20" });
  fake.knownAgents = fake.knownAgents.map((a) => (a.key === "claude" ? { ...a, icon: "icons/claude.svg", tint: true } : a));
  const m = await mount((await mod("bots/main.js")).default, { role: "harness", slug: "kit", id: "a2" });
  const el = await until(m.draw, (el) => looked(el) && byId(el, "pick-omp-zen/m20"));
  assert.ok(ids(el).indexOf("harness-omp") < ids(el).indexOf("harness-claude"), "in view: the one in use comes first");
  assert.ok(byId(el, "pick-omp-zen/m20").$calls.some(([n, a]) => n === "selected" && a[0] === true));
  // more than 12: the one in use first, then as the harness lists them
  assert.deepEqual(picks(el, "omp").slice(0, 4), ["default", "zen/m20", "zen/m0", "zen/m1"]);
  assert.equal(picks(el, "omp").length, 12);
  assert.ok(walk(el).some((e) => e.$tag === "svg" && e.$args[0] === "icons/claude.svg"), "the icon Herdr has for it");
  assert.ok(texts(el).includes("zen"), "the provider beside the name");
});

test("models chosen lately come first where there are many", async () => {
  await opened("harness", { slug: "nobody", id: "a0" });
  const S = await mod("bots/store.js"), H = await mod("bots/harness.js");
  await H.remember("omp", "zen/m25", S.put);
  await H.remember("omp", "zen/m17", S.put);
  const m = await mount((await mod("bots/main.js")).default, { role: "harness", slug: "scout", id: "a2" });
  await until(m.draw, looked);
  press(m, m.draw(), "harness-omp");
  assert.deepEqual(picks(m.draw(), "omp").slice(0, 4), ["default", "zen/m17", "zen/m25", "zen/m0"]);
});

test("New bot: the harness is picked on its own page, and what the form showed is written down", async () => {
  const m = await opened("new");
  await idle();
  env.state = { missing: [], signedIn: false, tools: {} };
  assert.ok(texts(m.draw()).join("\n").includes("Claude Code isn't signed in"));
  press(m, m.draw(), "new-harness");
  assert.ok(m.view.hq.focused, "the page takes the keyboard: the control that opened it is gone");
  let el = await until(m.draw, looked);
  m.view.hq.focused = m.view.fName.focused = false;
  press(m, el, "harness-picker-close");
  assert.ok(m.view.fName.focused, "back on the form, the keyboard is in it");
  press(m, m.draw(), "new-harness");
  el = m.draw();
  press(m, el, "harness-codex");
  m.view.fName.focused = false;
  press(m, m.draw(), "pick-codex-gpt-x");
  assert.ok(m.view.fName.focused, "and after a pick too");
  el = m.draw();
  assert.ok(texts(el).join("\n").includes("Codex · GPT X"));
  assert.ok(texts(el).join("\n").includes("Codex asks in its own terminal"));
  assert.ok(!texts(el).join("\n").includes("Claude Code isn't signed in"), "a Codex bot needs no Claude sign-in");
  // The permission is a list of the form's own; only what Codex can be held to is in it.
  m.view.menus.perm.open = true;
  const modes = texts(byId(m.draw(), "new-perm-menu")).join("\n");
  assert.ok(modes.includes("Ask") && modes.includes("Full access") && !modes.includes("Accept edits"), modes);
  m.view.menus.perm.open = false;
  press(m, el, "new-harness");
  press(m, m.draw(), "harness-aider");
  press(m, m.draw(), "pick-aider-default");
  el = m.draw();
  assert.ok(!byId(el, "new-perm"), "no choice where nothing enforces one");
  assert.ok(texts(el).join("\n").includes("Herdr can’t set how much Aider may do"));
  press(m, el, "new-harness");
  press(m, m.draw(), "pick-codex-default");
  m.view.fName.set_value("Kit");
  m.view.fName.fire("submit", {}, m.cx);
  for (let i = 0; i < 40 && fake.log.closeOverlay.length === 0; i++) await idle();
  const meta = JSON.parse(readFileSync(join(fake.home, ".herdr", "bots", "kit", "bot.json"), "utf8"));
  assert.deepEqual([meta.agent, meta.permission], ["codex", "ask"]);
});

test("another harness is asked about first, and keeps the model picked", async () => {
  const { v, cx } = await view("view");
  machine();
  await makeBot("scout", { first: false, name: "Scout" });
  const S = await mod("bots/store.js");
  v.bots = await S.listBots(); v.sel = "scout"; v.chat = "home"; v.itemsBy.scout = []; v.workersBy.scout = []; v.purpose.scout = "";
  v.pickHarness(v.bots[0], cx);
  assert.equal(fake.log.openOverlay.at(-1).props?.role ?? fake.log.openOverlay.at(-1)[0]?.props?.role, "harness");
  fake.shared.set("bots.answer", { id: v.asked.id, value: { agent: "codex", model: "gpt-x" }, n: 1 });
  v.takeAnswer(cx);
  const asked = fake.log.openOverlay.at(-1).props;
  assert.match(`${asked.title} ${asked.detail}`, /Switch Scout to Codex\?.*current conversations, which stay with the agent that had them/);
  command(asked.command.name.replace(/^bots\./, ""));
  const meta = () => JSON.parse(readFileSync(join(fake.home, ".herdr", "bots", "scout", "bot.json"), "utf8"));
  for (let i = 0; i < 40 && meta().agent !== "codex"; i++) await idle();
  assert.deepEqual([meta().agent, meta().model], ["codex", "gpt-x"]);
});

test("the dialog keeps its bot when another copy's props are the current ones after a wait", async () => {
  reset({ layout: LAYOUT });
  machine();
  await makeBot("scout", { first: false, name: "Scout" });
  const { default: Bots } = await mod("bots/main.js"), { createContext } = await import("./support/gpui.mjs");
  fake.props = { role: "harness", slug: "scout", id: "a1" };
  const cx = createContext(), view = new Bots();
  view.init(fake.props, cx);
  fake.props = { role: "view" };
  for (let i = 0; i < 40 && !view.picks; i++) await idle();
  assert.equal(view.picks?.slug, "scout");
});

test("an agent Bots knows nothing about is only installed, and a model that is gone is said", async () => {
  await opened("harness", { slug: "nobody", id: "a0" });
  await makeBot("kit", { first: false, name: "Kit", agent: "omp", model: "zen/gone" });
  const m = await mount((await mod("bots/main.js")).default, { role: "harness", slug: "kit", id: "a2" });
  const el = await until(m.draw, (el) => looked(el) && byId(el, "harness-omp-gone"));
  const shown = texts(el).join("\n");
  assert.ok(shown.includes("Installed") && shown.includes("zen/gone, is no longer offered"), shown);
  assert.ok(texts(byId(el, "harness-aider")).join(" ").includes("Installed"), "not “Ready”: nothing about it is known");
});

test("rows stay where they were at opening while the look goes on", async () => {
  await opened("harness", { slug: "scout", id: "a1" });
  const view = await mod("bots/harnessview.js"), H = await mod("bots/harness.js");
  const before = [["codex", "signin"], ["claude", "ready"]].map(([key, state]) => ({ key, name: key, state, models: [] }));
  const v = { hrows: before, hothers: [], hq: { value: () => "" }, hfolds: new Map(), hicons: new Map(), hlooking: true, hplace: view.placesOf(before) };
  const order = () => view.harnessRows(v, {}, { agent: "nobody", model: "", onPick() {} }).map((e) => e.$calls.find(([n]) => n === "id")?.[1][0]).filter((id) => /^harness-(claude|codex)$/.test(id));
  assert.deepEqual(order(), ["harness-claude", "harness-codex"]);
  v.hrows = [{ ...before[0], state: "ready" }, { ...before[1], state: "signin" }];
  assert.deepEqual(order(), ["harness-claude", "harness-codex"]);
});

test("the dialog is no taller than the window", async () => {
  await opened("harness", { slug: "scout", id: "a1" });
  const N = await mod("bots/nav.js");
  const was = globalThis.window;
  globalThis.window = { viewport_size: () => ({ width: 760, height: 500 }) };
  try { N.harnessDialog({ id: "x", slug: "scout" }); } finally { globalThis.window = was; }
  assert.equal(fake.log.openOverlay.at(-1).height, 476);
});

test("opened from the chip above the composer, the dialog gives the keyboard back to the message box", async () => {
  const { v, cx, draw } = await view("view");
  machine();
  await makeBot("scout", { first: false, name: "Scout" });
  const S = await mod("bots/store.js");
  v.bots = await S.listBots(); v.sel = "scout"; v.chat = "home"; v.itemsBy.scout = []; v.workersBy.scout = []; v.purpose.scout = "";
  draw();
  v.modelMenu.open = true;
  const item = walk(draw()).find((e) => e.$on.on_click && texts(e).join("") === "Harness and model…");
  assert.ok(item, "the menu's item");
  fire(item, "on_click", { stop_propagation() {} }, cx);
  assert.equal(fake.log.openOverlay.at(-1).props.role, "harness");
  v.msg.focused = false;
  for (const wake of fake.waiting.splice(0)) wake("back"); // the dialog is gone
  await idle();
  draw(); cx.tick(30);
  assert.ok(v.msg.focused);
});

// The Find palette, a bot's automations and its chats, joined to the app: what opens them, what they
// read, where a press in them leads, and Home's own Delete of an automation with its Undo.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, idle, walk, byId, fire, texts, command, theme } from "./support/harness.mjs";
import { view, bot, LAYOUT } from "./ui-helpers.mjs";

const DAILY = { name: "Daily", prompt: "Read the news.", cron: "0 9 * * *", enabled: true, runsIn: "new", react: false };
const botDir = (slug) => join(fake.home, ".herdr", "bots", slug);
const automations = async (slug) => (await readdir(join(botDir(slug), "automations"))).sort();
async function automate(slug, file = "daily.json", data = DAILY) {
  await mkdir(join(botDir(slug), "automations"), { recursive: true });
  await writeFile(join(botDir(slug), "automations", file), JSON.stringify(data));
}
const idOf = (e) => String(e.$calls.find(([n]) => n === "id")?.[1][0] ?? "");
const get = (el, id) => { const found = byId(el, id) ?? walk(el).find((e) => idOf(e).startsWith(`${id}~`)); assert.ok(found, `no ${id} in ${walk(el).map(idOf).filter(Boolean).join(" ")}`); return found; };
const press = (el, id, cx) => fire(get(el, id), "on_click", {}, cx);
const said = (el) => texts(el).join("\n");
// As the host does it: the context of a press is dead once the press has been answered.
function spent(el, id, cx) {
  let live = true;
  press(el, id, new Proxy(cx, { get: (t, k) => { const v = t[k]; return typeof v !== "function" ? v : (...a) => { if (!live) throw new Error("cx is no longer valid"); return v.apply(t, a); }; } }));
  live = false;
}
// (A view's command loop never ends, so there is nothing to await but the work to go quiet.)
const settle = async (cx) => { for (let i = 0; i < 12; i++) await idle(); if (cx.failures.length) throw cx.failures[0]; };
const ran = () => fake.log.run.map((r) => r.name);
const opened = () => fake.log.openOverlay.map((o) => o.props);
const pick = () => fake.shared.get("bots.pick");
// What Escape does from a control of the dialog: the kit's own binding, on the frame.
const escape = (el, cx) => {
  const frame = walk(el).find((e) => e.$calls.some(([n, a]) => n === "key_context" && a[0] === "BotsDialog"));
  frame.$calls.find(([n, a]) => n === "on_action" && a[0] === "bots-kit::close")[1][1]({}, cx);
};

/** The overlay of a screen, with bot "scout". */
async function screen(props, { bots = { scout: {} }, automation = false } = {}) {
  reset({ layout: LAYOUT });
  fake.shared.set("bots.view", true);
  for (const [slug, meta] of Object.entries(bots)) await makeBot(slug, meta);
  if (automation) await automate("scout");
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, { overlay: "o1", ...props });
  await settle(m.cx);
  return { ...m, shows: () => m.view.render(m.cx) };
}

test("the commands for the screens open them, in the sidebar's copy and, without one, in the view's", async () => {
  for (const role of ["sidebar", "view"]) {
    const { v, cx } = await view(role);
    if (role === "sidebar") fake.shared.set("bots.sidebar", "root");
    else fake.shared.set("bots.sidebar", "another layout");
    v.bots = [bot("ann")];
    for (const c of ["find", "automations-ann", "chats-ann", "templates-pr"]) { command(c); await idle(); }
    assert.deepEqual(opened().map((p) => [p.role, p.slug ?? p.at ?? null]), [["find", null], ["automations", "ann"], ["chats", "ann"], ["templates", "pr"]], role);
    assert.deepEqual(fake.log.openOverlay.slice(1, 3).map((o) => [o.width > 0, o.height]), [[true, undefined], [true, undefined]], "sized by their content");
    command("itemopen-ann~3"); await idle();
    assert.deepEqual([pick().slug, pick().item], ["ann", 3], role);
    await settle(cx);
  }
});

test("Ctrl+K in the sidebar and in the view opens Find, and only there", async () => {
  for (const [role, context] of [["sidebar", "BotsSide"], ["view", "BotsPanel"]]) {
    const { v, cx } = await view(role);
    const root = walk(v.render(cx)).find((e) => e.$calls.some(([n, a]) => n === "key_context" && a[0] === context));
    assert.ok(root, `${context} is a key context`);
    root.$calls.find(([n, a]) => n === "on_action" && a[0] === "bots-screens::find")[1][1]({}, cx);
    assert.deepEqual(opened().map((p) => p.role), ["find"], role);
  }
});

test("the automations screen reads the bot's, and Escape from a control goes back one step before it closes", async () => {
  const s = await screen({ role: "automations", slug: "scout" }, { automation: true });
  press(s.shows(), "auto-row-daily.json", s.cx);
  assert.ok(get(s.shows(), "auto-save"));
  escape(s.shows(), s.cx);
  assert.deepEqual(fake.log.closeOverlay, [], "from the editor it goes back to the list");
  assert.ok(byId(s.shows(), "auto-row-daily.json"));
  escape(s.shows(), s.cx);
  assert.deepEqual(fake.log.closeOverlay, ["o1"]);
  assert.deepEqual(ran(), ["bots.back"]);
});

test("an automation deleted on the screen is marked, undone, and words typed are kept when it closes", async () => {
  const s = await screen({ role: "automations", slug: "scout" }, { automation: true });
  press(s.shows(), "auto-row-daily.json", s.cx);
  spent(s.shows(), "auto-delete-daily.json", s.cx);
  await settle(s.cx);
  assert.doesNotMatch(said(s.shows()), /wasn't deleted/);
  assert.match((await automations("scout"))[0], /^\.deleted-\d+-daily\.json$/);
  press(s.shows(), walk(get(s.shows(), "auto-foot")).map(idOf).find((id) => id.startsWith("auto-undo-daily.json")), s.cx);
  await settle(s.cx);
  assert.deepEqual(await automations("scout"), ["daily.json"]);
  press(s.shows(), "auto-new", s.cx);
  s.view.screen.state.name.set_value("Half a name");
  s.view.screen.state.name.fire("change", {}, s.cx);
  await s.view.close(s.cx);
  assert.equal(fake.shared.get("bots.unsaved")["auto:scout:"].value.form.name, "Half a name");
});

test("asked for a new one, or for one of them, the screen opens in its editor", async () => {
  const fresh = await screen({ role: "automations", slug: "scout", fresh: true }, { automation: true });
  assert.ok(byId(fresh.shows(), "auto-name"));
  assert.equal(fresh.view.screen.state.form.file, "");
  const one = await screen({ role: "automations", slug: "scout", file: "daily.json" }, { automation: true });
  assert.equal(one.view.screen.state.form?.name, "Daily");
});

test("a chat picked on the chats screen is shown; a closed one is reopened first", async () => {
  const meta = { chats: [{ id: "c1", title: "Plans", created: "2026-01-02T00:00:00" }], closed: [{ id: "c2", title: "Old", agent: "claude", created: "2026-01-03T00:00:00" }] };
  const s = await screen({ role: "chats", slug: "scout" }, { bots: { scout: meta } });
  press(s.shows(), "chat-row-c1-Plans", s.cx);
  await settle(s.cx);
  assert.deepEqual(fake.log.closeOverlay, ["o1"]);
  assert.deepEqual([pick().slug, pick().chat], ["scout", "c1"]);
  const again = await screen({ role: "chats", slug: "scout" }, { bots: { scout: meta } });
  press(again.shows(), "chat-row-c2-Old", again.cx);
  await settle(again.cx);
  assert.equal(pick().chat, "c2");
  assert.ok(JSON.parse(await readFile(join(botDir("scout"), "bot.json"), "utf8")).chats.some((c) => c.id === "c2"), "reopened");
});

test("a fork's draft is in its box when the chat is shown", async () => {
  const { v, cx } = await view("view");
  v.bots = [bot("ann", { chats: [{ id: "c9", title: "Fork" }] })];
  fake.shared.set("bots.pick", { slug: "ann", chat: "c9", draft: "try it the other way", n: Date.now() });
  v.quick(cx);
  await idle();
  assert.equal(v.msg.value(), "try it the other way");
});

test("Find runs what is picked and closes; what leads nowhere gives the keyboard back", async () => {
  const s = await screen({ role: "find" });
  const rows = () => walk(s.shows()).filter((e) => idOf(e).startsWith("find-") && e.$calls.some(([n]) => n === "on_click"));
  s.view.screen.state.input.set_value("scout");
  s.view.screen.state.input.fire("change", {}, s.cx);
  fire(rows().find((e) => idOf(e).startsWith("find-bot:scout")), "on_click", {}, s.cx);
  await settle(s.cx);
  assert.deepEqual(ran(), ["bots.open-scout"]);
  assert.deepEqual(fake.log.closeOverlay, ["o1"]);
  const again = await screen({ role: "find" });
  again.view.screen.state.input.set_value("pause");
  again.view.screen.state.input.fire("change", {}, again.cx);
  fire(walk(again.shows()).find((e) => idOf(e).startsWith("find-action:pause/scout")), "on_click", {}, again.cx);
  await settle(again.cx);
  assert.deepEqual(ran(), ["bots.pause-scout", "bots.back"]);
});

test("the menus of a bot lead to its chats and automations, and to Find", async () => {
  const { v, cx } = await view("view");
  const b = bot("ann");
  v.bots = [b];
  const items = () => opened().at(-1).items.map((x) => x[1]);
  v.botMenu(b);
  assert.ok(items().includes("chats-ann") && items().includes("automations-ann"), String(items()));
  v.headMenu(b);
  for (const c of ["chats-ann", "automations-ann", "find"]) assert.ok(items().includes(c), c);
});

test("Home: an automation opens in its editor, a new one too, and Delete can be undone there", async () => {
  const { v, cx } = await view("view");
  await makeBot("ann");
  await automate("ann");
  const b = bot("ann");
  v.bots = [b]; v.sel = "ann"; v.side = "home";
  await v.reloadPanel(cx);
  const H = await mod("bots/home.js");
  const home = () => H.side(v, b, theme(), true);
  fire(byId(home(), "auto-daily.json"), "on_click", {}, cx);
  assert.deepEqual(opened().at(-1), { role: "automations", slug: "ann", file: "daily.json" });
  press(home(), "auto-add", cx);
  assert.deepEqual(opened().at(-1), { role: "automations", slug: "ann", fresh: true });
  spent(home(), "auto-del-daily.json", cx);
  assert.ok(!byId(home(), "auto-daily.json"), "gone from the list at the press");
  assert.match(said(home()), /Deleted “Daily”/);
  await settle(cx);
  assert.match((await automations("ann"))[0], /^\.deleted-\d+-daily\.json$/);
  assert.match(said(home()), /Deleted “Daily”/);
  assert.ok(!byId(home(), "auto-daily.json"), "and it stays gone");
  assert.equal(v.note, null, "nothing went wrong");
  press(home(), walk(home()).map(idOf).find((id) => id.startsWith("home-auto-undo-daily.json")), cx);
  await settle(cx);
  await v.reloadPanel(cx);
  assert.deepEqual(await automations("ann"), ["daily.json"]);
  assert.ok(byId(home(), "auto-daily.json"));
  assert.doesNotMatch(said(home()), /Deleted “Daily”/);
});

test("a chat deleted on the chats screen is gone and can be undone, with the press's context spent", async () => {
  const s = await screen({ role: "chats", slug: "scout" }, { bots: { scout: { chats: [{ id: "c1", title: "Plans", created: "2026-01-02T00:00:00" }] } } });
  press(s.shows(), "chat-more-c1", s.cx);
  const del = walk(s.shows()).map(idOf).find((id) => id.startsWith("chat-delete-c1"));
  spent(s.shows(), del, s.cx);
  await settle(s.cx);
  assert.doesNotMatch(said(s.shows()), /wasn't deleted/);
  assert.match(said(s.shows()), /Deleted “Plans”/);
});

// What the review of the dialogs found on the screens themselves.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync, utimesSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, idle, walk, byId, fire, texts, command, theme } from "./support/harness.mjs";
import { view, bot, LAYOUT } from "./ui-helpers.mjs";

const S = await mod("bots/store.js"), G = await mod("bots/groups.js"), T = await mod("bots/trash.js");
const botDir = (slug) => join(fake.home, ".herdr", "bots", slug);
const put = (slug, file, data) => { mkdirSync(join(botDir(slug), "automations"), { recursive: true }); writeFileSync(join(botDir(slug), "automations", file), JSON.stringify(data)); };
const auto = (slug, file) => JSON.parse(readFileSync(join(botDir(slug), "automations", file), "utf8"));
const meta = (slug) => JSON.parse(readFileSync(join(botDir(slug), "bot.json"), "utf8"));
const DAILY = { name: "Daily", prompt: "Read the news.", cron: "0 9 * * *", enabled: true };
const idOf = (e) => String(e.$calls.find(([n]) => n === "id")?.[1][0] ?? "");
const ids = (el) => walk(el).map(idOf).filter(Boolean);
const get = (el, id) => { const found = byId(el, id) ?? walk(el).find((e) => idOf(e).startsWith(`${id}~`)); assert.ok(found, `no ${id} in ${ids(el).join(" ")}`); return found; };
const press = (el, id, cx) => fire(get(el, id), "on_click", {}, cx);
const said = (el) => texts(el).join("\n");
const settle = async () => { for (let i = 0; i < 12; i++) await idle(); };
const send = async (c) => { assert.ok(fake.waiting.length, `no copy waits for ${c}`); for (const wake of fake.waiting.splice(0)) wake(c); await settle(); };
const type = (field, value, cx) => { field.set_value(value); field.fire("change", {}, cx); };

/** The overlay of a screen, with bot "scout". */
async function screen(props, setup = () => makeBot("scout")) {
  reset({ layout: LAYOUT });
  fake.shared.set("bots.view", true);
  await setup();
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, { overlay: "o1", ...props });
  await settle();
  return { ...m, Bots, shows: () => m.view.render(m.cx), state: () => m.view.screen.state };
}
const withDaily = async () => { await makeBot("scout"); put("scout", "d.json", DAILY); };

/** The sidebar and a view, over bots ann and bob. */
async function app() {
  const side = await view("sidebar");
  await makeBot("ann"); await makeBot("bob");
  const { default: Bots } = await mod("bots/main.js");
  const main = await mount(Bots, { role: "view" });
  const bots = await S.listBots();
  for (const v of [side.v, main.view]) v.bots = bots;
  await settle();
  return { side: side.v, sideCx: side.cx, view: main.view, cx: main.cx, bots, Bots, of: (slug) => bots.find((b) => b.slug === slug) };
}

// ---- M1 ----

test("a reply mode picked from one view's menu changes only that view's group", async () => {
  const a = await app();
  const b2 = await mount(a.Bots, { role: "view" });
  b2.view.bots = a.bots;
  const one = await G.createGroup("One", [a.of("ann"), a.of("bob")]), two = await G.createGroup("Two", [a.of("ann"), a.of("bob")]);
  const list = await G.listGroups();
  for (const [v, g] of [[a.view, one], [b2.view, two]]) { v.groups = list; v.group = list.find((x) => x.id === g.id); v.room = g.id; }
  const before = list.find((x) => x.id === two.id).reply.kind;
  a.view.repliesMenu();
  await send("reply-all");
  const kinds = Object.fromEntries((await G.listGroups()).map((g) => [g.id, g.reply?.kind]));
  assert.deepEqual([kinds[one.id], kinds[two.id]], ["all", before]);
});

test("Pause and Resume say which: a menu read before the bot was paused elsewhere does not resume it", async () => {
  const a = await app();
  a.view.headMenu(a.of("ann"));
  const item = fake.log.openOverlay.at(-1).props.items.find((x) => x[0] === "Pause bot")[1];
  await S.saveMeta(a.of("ann"), { paused: true });
  for (const v of [a.side, a.view]) v.bots = await S.listBots();
  await send(item);
  assert.equal(meta("ann").paused, true);
  a.view.headMenu((await S.listBots()).find((b) => b.slug === "ann"));
  await send(fake.log.openOverlay.at(-1).props.items.find((x) => x[0] === "Resume bot")[1]);
  assert.equal(meta("ann").paused, false);
});

// ---- M3 ----

test("an automation paused elsewhere stays paused when the words kept for it are saved", async () => {
  const s = await screen({ role: "automations", slug: "scout" }, withDaily);
  press(s.shows(), "auto-row-d.json", s.cx);
  type(s.state().prompt, "Read more", s.cx);
  await s.view.close(s.cx);
  put("scout", "d.json", { ...DAILY, enabled: false }); // Pause on Home, or by the bot
  const again = await mount(s.Bots, { overlay: "o2", role: "automations", slug: "scout" });
  await settle();
  const shows = () => again.view.render(again.cx);
  press(shows(), "auto-row-d.json", again.cx);
  assert.ok(ids(shows()).some((id) => id.startsWith("auto-enabled-d.json-false")), "the switch is as the file is");
  press(shows(), "auto-save", again.cx);
  await settle();
  assert.deepEqual([auto("scout", "d.json").enabled, auto("scout", "d.json").prompt], [false, "Read more"]);
});

test("the open editor's switch follows a pause made elsewhere", async () => {
  const s = await screen({ role: "automations", slug: "scout" }, withDaily);
  press(s.shows(), "auto-row-d.json", s.cx);
  put("scout", "d.json", { ...DAILY, enabled: false });
  s.cx.tick(2000);
  await settle();
  assert.ok(ids(s.shows()).some((id) => id.startsWith("auto-enabled-d.json-false")));
});

// ---- M4 ----

const ctrlK = (v, cx, context) => {
  const root = walk(v.render(cx)).find((e) => e.$calls.some(([n, a]) => n === "key_context" && a[0] === context));
  root.$calls.find(([n, a]) => n === "on_action" && a[0] === "bots-screens::find")[1][1]({}, cx);
};
// The dialog takes the keyboard from a field, and gives it back with Esc.
async function findAndBack(v, cx, context, field) {
  if (field) field.fire("focus", {}, cx);
  ctrlK(v, cx, context);
  assert.equal(fake.log.openOverlay.at(-1).props.role, "find");
  if (field) { field.fire("blur", {}, cx); field.focused = false; }
  await send("back");
  cx.tick(30);
  await settle();
}

test("after Ctrl+K and Esc the keyboard is back in the field that had it", async () => {
  for (const name of ["msg", "reply", "roomMsg", "editor", "sName", "itemQuery", "memAdd"]) {
    const a = await app();
    await findAndBack(a.view, a.cx, "BotsPanel", a.view[name]);
    assert.equal(a.view[name].focused, true, name);
    assert.equal(a.side.query.focused, false, name);
  }
  const a = await app();
  await findAndBack(a.side, a.sideCx, "BotsSide", a.side.query);
  assert.equal(a.side.query.focused, true, "the sidebar's search");
});

test("Ctrl+K with the keyboard in no field gives it back to the view it was pressed in", async () => {
  const a = await app();
  a.side.sideFocus.focused = false;
  await findAndBack(a.side, a.sideCx, "BotsSide", null);
  assert.equal(a.side.sideFocus.focused, true);
});

// ---- the minor ones ----

test("typing in the chats screen before it has read says nothing is wrong", async () => {
  reset({ layout: LAYOUT }); await makeBot("scout", { chats: [{ id: "c1", title: "Plans", created: "2026-01-02T00:00:00" }] });
  const { createContext } = await import("./support/gpui.mjs");
  const { default: Bots } = await mod("bots/main.js");
  fake.props = { overlay: "o1", role: "chats", slug: "scout" };
  const cx = createContext(), v = new Bots();
  v.init(fake.props, cx); v.render(cx);
  type(v.screen.state.search, "plan", cx);
  cx.tick(200);
  await settle();
  assert.doesNotMatch(said(v.render(cx)), /Cannot read/);
  assert.equal(v.screen.state.found?.error, undefined);
});

test("Open the chat pressed twice makes one chat", async () => {
  const session = "11111111-2222-4333-8444-555555555555";
  const s = await screen({ role: "automations", slug: "scout" }, async () => {
    await withDaily();
    const [b] = await S.listBots();
    mkdirSync(S.stateDir(b), { recursive: true });
    writeFileSync(`${S.stateDir(b)}/run-history.jsonl`, `${JSON.stringify({ at: Date.now() - 1000, name: "Daily", file: "d.json", outcome: "completed", note: "ok", session, took: 500 })}\n`);
  });
  press(s.shows(), "auto-row-d.json", s.cx);
  press(s.shows(), ids(s.shows()).find((x) => x.startsWith("auto-run-")), s.cx);
  const open = ids(s.shows()).find((x) => x.startsWith("auto-open-"));
  press(s.shows(), open, s.cx); press(s.shows(), open, s.cx);
  await settle(); await settle();
  assert.equal(meta("scout").chats.length, 1);
});

test("saving an automation of a bot that is gone writes nothing", async () => {
  const s = await screen({ role: "automations", slug: "scout" }, withDaily);
  press(s.shows(), "auto-row-d.json", s.cx);
  type(s.state().prompt, "Read more", s.cx);
  await S.removeBot((await S.listBots())[0]);
  s.cx.tick(2000);
  await settle();
  press(s.shows(), "auto-save", s.cx);
  await settle();
  assert.match(s.state().error, /gone/);
  assert.equal(existsSync(botDir("scout")), false);
  assert.equal(s.state().form.prompt, "Read more");
});

test("Home's Delete takes the words kept for the automation, and Undo brings them back", async () => {
  const s = await screen({ role: "automations", slug: "scout" }, withDaily);
  press(s.shows(), "auto-row-d.json", s.cx);
  type(s.state().prompt, "Read more", s.cx);
  await s.view.close(s.cx);
  const kept = () => Object.keys(fake.shared.get("bots.unsaved") ?? {}).filter((k) => k.startsWith("auto:")).sort();
  assert.deepEqual(kept(), ["auto:scout:d.json"]);
  const main = await mount(s.Bots, { role: "view" });
  await settle();
  const v = main.view, b = (await S.listBots())[0], H = await mod("bots/home.js");
  v.bots = [b]; v.sel = "scout"; v.side = "home";
  await v.reloadPanel(main.cx);
  const home = () => H.side(v, b, theme(), true);
  press(home(), "auto-del-d.json", main.cx);
  await settle();
  assert.equal(kept().includes("auto:scout:d.json"), false, "a new one of that name would not show them");
  press(home(), ids(home()).find((id) => id.startsWith("home-auto-undo-d.json")), main.cx);
  await settle();
  assert.deepEqual(kept(), ["auto:scout:d.json"]);
});

test("after a rename the chats that had their last words keep them, and a title found far down gets its own", async () => {
  const sid = (n) => `7e57c0de-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const chats = Array.from({ length: 40 }, (_, i) => ({ id: `c${i + 1}`, title: i === 39 ? "Needle" : `Chat ${i + 1}`, session: sid(i + 1), created: "2026-01-01T00:00:00" }));
  const s = await screen({ role: "chats", slug: "scout" }, async () => {
    await makeBot("scout", { chats });
    const project = join(fake.home, ".claude", "projects", "D--bots-scout");
    mkdirSync(project, { recursive: true });
    // Written oldest last: the Needle's is the oldest, past the first thirty rows.
    for (let i = 1; i <= 40; i++) {
      const path = join(project, `${sid(i)}.jsonl`);
      writeFileSync(path, `${JSON.stringify({ type: "user", sessionId: sid(i), uuid: sid(900 + i), message: { role: "user", content: i === 40 ? "found me at last" : `words ${i}` }, timestamp: "2026-01-01T00:00:00Z" })}\n`);
      utimesSync(path, 1700000000 - i * 60, 1700000000 - i * 60);
    }
  });
  const rows = () => s.view.screen.state.dialog && s.view.data.rows;
  assert.ok(rows().findIndex((r) => r.title === "Needle") >= 30, "it is past the first ones");
  assert.equal(s.view.data.previews.has("c40"), false);
  type(s.state().search, "Needle", s.cx);
  s.cx.tick();
  for (let i = 0; i < 40 && /Searching/.test(said(s.shows())); i++) await settle();
  await settle();
  assert.match(said(s.shows()), /found me at last/);
  // And after a change to one of them, what had its words keeps them.
  type(s.state().search, "", s.cx);
  await s.view.data && s.shows();
  s.state().on.rename("c40", "Haystack", s.cx);
  await settle(); await settle();
  assert.equal(s.view.data.previews.has("c40"), true);
});

test("Find shows its list once, when everything it ranks has been read", async () => {
  const F = await mod("bots/findview.js"), Find = await mod("bots/find.js");
  reset();
  const { createContext } = await import("./support/gpui.mjs");
  const cx = createContext(), state = F.findState(cx);
  const indexed = Find.index(Find.entries({ bots: [bot("ann")], groups: [], templates: [], items: {}, times: {} }));
  const rows = (data) => ids(F.findView(theme(), state, data, { run: () => {}, close: () => {} })).filter((id) => id.startsWith("find-bot:"));
  assert.deepEqual(rows({ indexed, recent: {}, loading: true }), []);
  assert.equal(rows({ indexed, recent: {} }).length, 1);
  state.text = "ann";
  assert.equal(rows({ indexed, recent: {}, loading: true }).length, 1, "what is typed is looked for at once");
});

// ---- unsaved Soul and Memory words ----

async function editorOn(v, cx, side) {
  v.sel = "scout"; v.side = side;
  await v.show(false);
}

test("unsaved Soul words are kept word for word, out of the bot's folder, and offered again after the app stopped", async () => {
  const first = await view("view");
  await makeBot("scout");
  const disk = "# Soul\ntoken: aaaaaaaaaaaaaaaa\ntoken: cccccccccccccccc\n-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----\n";
  const typed = `${disk}Be brief.\nPassword: Tr0ub4dor&3\n`;
  writeFileSync(join(botDir("scout"), "SOUL.md"), disk);
  first.v.bots = await S.listBots();
  await editorOn(first.v, first.cx, "soul");
  type(first.v.editor, typed, first.cx);
  first.cx.tick(400);
  const words = join(fake.home, ".herdr", "bots-state", "scout", "unsaved", "soul.json");
  for (let i = 0; i < 40 && !existsSync(words); i++) await settle();
  assert.deepEqual([JSON.parse(readFileSync(words, "utf8")).text, JSON.parse(readFileSync(words, "utf8")).disk], [typed, disk]);
  if (process.platform !== "win32") assert.equal(statSync(join(words, "..")).mode & 0o77, 0, "only this user's");
  assert.doesNotMatch(JSON.stringify(fake.shared.get("bots.unsaved")), /Tr0ub4dor|Be brief|PRIVATE KEY/, "shared.json only notes that there are some");
  assert.doesNotMatch(readdirSync(botDir("scout"), { recursive: true }).join(), /unsaved/);

  const { default: Bots } = await mod("bots/main.js");
  const again = await mount(Bots, { role: "view" });
  again.view.bots = await S.listBots();
  await editorOn(again.view, again.cx, "soul");
  assert.equal(again.view.editor.value(), typed);
  assert.equal(again.view.dirty, true);
  assert.equal(again.view.theirs, null, "the file did not change");

  // Reverted, or saved: nothing is offered a third time.
  const files = await mod("bots/files.js");
  again.view.soulEdit = true;
  press(files.soulTab(again.view, again.view.bot, theme()), "file-revert", again.cx);
  again.cx.tick(400);
  for (let i = 0; i < 40 && existsSync(words); i++) await settle();
  assert.equal(existsSync(words), false);
  assert.equal(Object.keys(fake.shared.get("bots.unsaved") ?? {}).some((k) => k.startsWith("file:")), false);
});

// ---- a deleted bot ----

test("deleting a bot can be undone in the sidebar", async () => {
  const a = await app();
  await send("delete-ann");
  const yes = fake.log.openOverlay.at(-1).props.command.name.replace(/^bots\./, "");
  await send(yes);
  assert.equal(existsSync(botDir("ann")), true, "kept until the time to undo is over");
  assert.equal(meta("ann").deletedAt > 0, true);
  a.side.bots = await S.listBots();
  assert.deepEqual(a.side.bots.map((b) => b.slug), ["bob"]);
  const shows = () => a.side.render(a.sideCx);
  assert.match(said(shows()), /Deleted “Ann”/);
  // The section is as tall as it shows: the line gets room of its own, folded too.
  const side = await mod("bots/side.js"), marks = a.side.deletedBots;
  for (const folded of [false, true]) {
    fake.shared.set("bots.folded", folded);
    const tall = side.heightOf(a.side);
    a.side.deletedBots = [];
    assert.ok(tall - side.heightOf(a.side) >= 34, `room for the line, folded ${folded}`);
    a.side.deletedBots = marks;
    assert.match(said(shows()), /Deleted “Ann”/);
  }
  fake.shared.set("bots.folded", false);
  press(shows(), ids(shows()).find((id) => id.startsWith("side-bot-undo-ann")), a.sideCx);
  await settle();
  assert.equal(meta("ann").deletedAt, undefined);
  assert.deepEqual((await S.listBots()).map((b) => b.slug).sort(), ["ann", "bob"]);
  assert.doesNotMatch(said(shows()), /Deleted “Ann”/);
});

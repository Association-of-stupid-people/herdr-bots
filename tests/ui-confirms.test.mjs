// A confirmation acts on what it was asked about, in the copy that asked, once. A cancelled one is nothing:
// no later Confirm, anywhere, does what it asked.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fake, mod, mount, makeBot, idle, command } from "./support/harness.mjs";
import { view } from "./ui-helpers.mjs";

const S = await mod("bots/store.js"), G = await mod("bots/groups.js"), F = await mod("bots/folders.js");
const settle = async () => { for (let i = 0; i < 8; i++) await idle(); };
// The host gives a command to every copy that waits for one.
const send = async (c) => { assert.ok(fake.waiting.length, `no copy waits for ${c}`); for (const wake of fake.waiting.splice(0)) wake(c); await settle(); };
const confirms = () => fake.log.openOverlay.filter((o) => o.props.role === "confirm").map((o) => o.props.command.name.replace(/^bots\./, ""));
const last = () => confirms().at(-1);
// Confirm runs the command, then says the dialog is gone; Cancel only says it is gone.
const confirm = async (c = last()) => { await send(c); await send("back"); };
const cancel = () => send("back");

// Listed: a deleted bot's folder stays until the time to undo it is over (trash.js).
const there = (slug) => { const file = `${fake.home}/.herdr/bots/${slug}/bot.json`; return existsSync(file) && !JSON.parse(readFileSync(file, "utf8")).deletedAt; };
const folders = () => (existsSync(F.foldersPath()) ? JSON.parse(readFileSync(F.foldersPath(), "utf8")).folders.map((f) => f.name) : []);
const groups = async () => (await G.listGroups()).map((g) => g.name);
const chat = (id) => ({ id, title: `Chat ${id}`, session: `00000000-0000-4000-8000-00000000000${id.slice(1)}`, created: "2026-11-01T00:00:00" });

/** A sidebar and a bot view for each window, over the bots ann, bob and carl. `did`: what the views were led to do. */
async function app({ windows = 1 } = {}) {
  const first = await view("sidebar");
  await makeBot("ann", { chats: [chat("c1"), chat("c2")] });
  await makeBot("bob", { chats: [chat("c3")] });
  await makeBot("carl");
  const { default: Bots } = await mod("bots/main.js");
  const sides = [first.v], views = [], did = [];
  for (let n = 0; n < windows; n++) {
    if (n) sides.push((await mount(Bots, { role: "sidebar", block: "bots" })).view);
    const m = await mount(Bots, { role: "view" });
    views.push(Object.assign(m.view, { cx0: m.cx }));
  }
  const bots = await S.listBots();
  for (const v of [...sides, ...views]) { v.bots = bots; v.groups = await G.listGroups(); }
  views.forEach((v, n) => {
    v.remove = (b) => did.push([n, "delete", b.slug]);
    v.freshChat = (b, _cx, id) => did.push([n, "fresh", b.slug, id]);
    v.configure = (b, patch) => did.push([n, "agent", b.slug, patch.agent]);
    v.deleteChat = (b, id) => did.push([n, "chat", b.slug, id]);
  });
  const of = (slug) => bots.find((b) => b.slug === slug);
  return { side: sides[0], view: views[0], sides, views, did, of };
}
// The Delete of a bot's Settings tab, which is the view's own.
const settingsDelete = (v, b) => v.confirm(b, `Delete ${b.name}?`, "", "deleteyes");

test("a bot's Delete that was cancelled is not done by the next one confirmed, from either copy", async () => {
  let a = await app();
  settingsDelete(a.view, a.of("ann"));
  await cancel();
  await send("delete-bob");
  await confirm();
  assert.deepEqual([there("ann"), there("bob"), a.did], [true, false, []]);

  a = await app();
  await send("delete-ann");
  await cancel();
  settingsDelete(a.view, a.of("bob"));
  await confirm();
  assert.deepEqual([there("ann"), there("bob"), a.did], [true, true, [[0, "delete", "bob"]]]);
});

test("a cancelled bot Delete is not done by confirming a group or a folder, nor theirs by confirming a bot", async () => {
  const a = await app();
  const again = async () => { await G.createGroup("Room", [a.of("ann"), a.of("bob")]); for (const v of [a.side, a.view]) v.groups = await G.listGroups(); return (await G.listGroups())[0].id; };
  let room = await again();

  settingsDelete(a.view, a.of("ann"));
  await cancel();
  await send(`gdelete-${room}`);
  await confirm();
  assert.deepEqual([there("ann"), await groups(), a.did], [true, [], []]);

  room = await again();
  await send(`gdelete-${room}`);
  await cancel();
  await send("delete-carl");
  await confirm();
  assert.deepEqual([there("carl"), await groups()], [false, ["Room"]]);

  await send("fnew-ann");
  const [f] = a.side.folderList();
  settingsDelete(a.view, a.of("ann"));
  await cancel();
  await send(`fdelete-${f.id}`);
  await confirm();
  assert.deepEqual([there("ann"), folders(), a.did], [true, [], []]);

  await send("fnew-ann");
  await send(`fdelete-${a.side.folderList()[0].id}`);
  await cancel();
  await send(`gdelete-${room}`);
  await confirm();
  assert.equal(folders().length, 1, "the cancelled folder stays");
  assert.deepEqual(await groups(), []);
});

test("a new chat is started only where it was confirmed, for the chat that was asked about", async () => {
  const a = await app();
  a.view.chat = "c1";
  a.view.confirm(a.of("ann"), "Start this chat over?", "", "newchatyes");
  await cancel();
  settingsDelete(a.view, a.of("bob"));
  await confirm();
  assert.deepEqual(a.did, [[0, "delete", "bob"]]);

  a.did.length = 0;
  a.view.chat = "c1";
  a.view.confirm(a.of("ann"), "Start this chat over?", "", "newchatyes");
  a.view.chat = "c2";
  await confirm();
  assert.deepEqual(a.did, [[0, "fresh", "ann", "c1"]]);
});

test("an agent is switched only for the bot that was confirmed, to the agent that was asked about", async () => {
  const a = await app();
  a.view.switchAgent(a.of("ann"), "codex", a.view.cx0);
  await cancel();
  a.view.switchAgent(a.of("bob"), "opencode", a.view.cx0);
  await confirm();
  assert.deepEqual(a.did, [[0, "agent", "bob", "opencode"]]);

  a.did.length = 0;
  a.view.switchAgent(a.of("ann"), "codex", a.view.cx0);
  await cancel();
  await send("delete-carl");
  await confirm();
  assert.deepEqual(a.did, []);
});

test("a chat's Delete that was cancelled stays cancelled", async () => {
  const a = await app();
  const gone = [];
  a.side.deleteChat = (b, id) => gone.push([b.slug, id]);
  await send("chatdel-ann~c1");
  await cancel();
  await send("chatdel-bob~c3");
  await confirm();
  assert.deepEqual([gone, a.did], [[["bob", "c3"]], []]);
});

test("in two windows a Confirm is done once, by the copy that asked, and only what it asked", async () => {
  const a = await app({ windows: 2 });
  settingsDelete(a.views[0], a.of("ann"));
  await cancel();
  settingsDelete(a.views[1], a.of("bob"));
  const bobs = last();
  await confirm(bobs);
  assert.deepEqual(a.did, [[1, "delete", "bob"]]);
  await confirm(bobs); // once
  assert.equal(a.did.length, 1);

  // A menu's command reaches both sidebars, and both ask: one is cancelled, the other confirmed.
  await send("delete-ann");
  const [one, two] = confirms().slice(-2);
  assert.notEqual(one, two);
  await cancel();
  await send("delete-carl");
  await confirm(confirms().at(-1));
  assert.deepEqual([there("ann"), there("carl")], [true, false]);
  assert.equal(a.did.length, 1);
});

test("a command that names no confirmation of this copy does nothing", async () => {
  const a = await app();
  for (const c of ["deleteyes", "newchatyes", "switchyes", "stalecancel", "chatdelyes-ann~c1", "yes-zzzz-bot-ann", "yes-zzzz-folder-x"]) await send(c);
  assert.deepEqual([there("ann"), there("bob"), a.did], [true, true, []]);
  command("back");
});

test("a choice from an item's menu moves the items of that menu only, not those another copy remembers", async () => {
  const a = await app({ windows: 2 });
  const moved = [];
  const item = (n) => ({ n, title: `Item ${n}`, status: "working", activity: [] });
  a.views.forEach((v, n) => {
    v.itemsBy = { ann: [item(1)], bob: [item(2)] };
    v.moveItems = (b, items, status) => moved.push([n, b.slug, items.map((i) => i.n), status]);
  });
  a.views[0].itemMenu(a.of("ann"), [item(1)], "row"); // closed without a choice
  a.views[1].itemMenu(a.of("bob"), [item(2)], "row");
  await send("move-done");
  assert.deepEqual(moved, [[1, "bob", [2], "done"]]);
});

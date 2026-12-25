import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { fake, mod, texts, walk, byId, fire, renderOps, resetOps, command, makeBot } from "./support/harness.mjs";
import { view, bot, term, idle } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

const F = await mod("bots/folders.js");
const keys = (rows) => rows.map((r) => (r.kind === "folder" ? r.folder.id : r.in ? `${r.in}/${r.key}` : r.key));
const entry = (key, at = 0) => ({ kind: "bot", key, name: key, at });

test("folders and the rest share one order; a folded one hides its members", () => {
  const folders = [{ id: "f1", name: "One", folded: false, keys: ["c", "gone"] }];
  const all = [entry("a"), entry("b"), entry("c")];
  const tree = F.arrange(all, folders, true, ["a", "folder:f1", "c", "b"]);
  assert.deepEqual(keys(F.visible(tree)), ["a", "f1", "f1/c", "b"]);
  assert.deepEqual(keys(F.visible(F.arrange(all, [{ ...folders[0], folded: true }], true, ["a", "folder:f1", "c", "b"]))), ["a", "f1", "b"]);
  assert.deepEqual(keys(F.visible(F.arrange(all, folders, false, []))), ["f1", "f1/c", "a", "b"], "sorted otherwise, folders come first");
});

test("moving into, within and out of a folder; a folder stays among the loose rows", () => {
  const folders = [{ id: "f1", name: "One", folded: false, keys: ["c"] }, { id: "f2", name: "Two", folded: false, keys: [] }];
  const tree = F.arrange([entry("a"), entry("b"), entry("c")], folders, true, ["a", "folder:f1", "c", "folder:f2", "b"]);
  let r = F.moveEntry(tree, folders, "a", { folder: "f1" });
  assert.deepEqual(r.folders[0].keys, ["c", "a"]);
  assert.deepEqual(r.order, ["folder:f1", "c", "a", "folder:f2", "b"]);
  r = F.moveEntry(tree, folders, "c", { folder: null, relativeTo: "b", after: true });
  assert.deepEqual(r.folders[0].keys, []);
  assert.deepEqual(r.order, ["a", "folder:f1", "folder:f2", "b", "c"]);
  r = F.moveEntry(tree, folders, "folder:f1", { folder: null, relativeTo: "b", after: true });
  assert.deepEqual(r.order, ["a", "folder:f2", "b", "folder:f1", "c"], "it takes its members along");
  assert.equal(r.folders, folders);
  assert.equal(F.moveEntry(tree, folders, "a", { folder: null, relativeTo: "folder:f1", after: false }), null, "nothing changes");
});

test("where a dragged row lands", () => {
  const folders = [{ id: "f1", name: "One", folded: false, keys: ["c"] }];
  const rows = F.visible(F.arrange([entry("a"), entry("b"), entry("c")], folders, true, ["a", "folder:f1", "c", "b"]));
  const h = rows.map(() => 40); // a, folder, c, b
  assert.equal(F.dropAt(rows, h, "a", 60).into, "f1", "the middle of a folder is into it");
  assert.equal(F.dropAt(rows, h, "a", 115).folder, "f1", "after a member is inside");
  assert.equal(F.dropAt(rows, h, "a", 125).folder, null, "before the next loose row is outside");
  assert.equal(F.dropAt(rows, h, "a", 10), null, "over itself");
  assert.equal(F.dropAt(rows, h, "folder:f1", 90), null, "a folder over its own member");
});

const path = () => F.foldersPath();
const saved = async () => JSON.parse(await readFile(path(), "utf8")).folders;

async function sidebar(n = 3) {
  const s = await view("sidebar");
  s.v.bots = Array.from({ length: n }, (_, i) => bot(`bot${i}`, { created: `2026-01-01T00:00:0${i % 10}` }));
  for (const b of s.v.bots) { s.v.itemsBy[b.slug] = []; s.v.workersBy[b.slug] = []; }
  return s;
}
const send = async (c) => { command(c); await idle(); };

test("a folder is made from a bot's menu, named in place, folded, and deleted without its bots", async () => {
  const { v, cx, draw } = await sidebar();
  await send("fnew-bot1");
  let [f] = await saved();
  assert.deepEqual(f.keys, ["bot1"]);
  assert.equal(v.renaming, `folder:${f.id}`);
  v.renameInput.set_value("Work");
  v.renameInput.fire("submit", {}, cx);
  await idle();
  assert.equal((await saved())[0].name, "Work");
  let shown = texts(draw());
  assert.ok(shown.includes("Work") && shown.includes("1 bot") && shown.includes("Bot1"), shown.join("|"));
  fire(byId(draw(), `side-folder-${f.id}`), "on_click", {}, cx);
  await idle();
  assert.equal((await saved())[0].folded, true);
  assert.ok(!texts(draw()).includes("Bot1"));
  // Folded, it says what waits inside; a search looks inside it.
  v.itemsBy.bot1 = [{ n: 1, status: "needs_you" }];
  assert.ok(texts(draw()).includes("1 needs you"));
  v.searching = true; v.query.set_value("bot1");
  assert.ok(texts(draw()).join("").includes("Bot1"));
  v.searching = false; v.query.set_value("");
  await send(`fdelete-${f.id}`);
  assert.match(fake.log.openOverlay.at(-1).props.title, /Delete Work\?/);
  await send(fake.log.openOverlay.at(-1).props.command.name.replace(/^bots\./, ""));
  assert.deepEqual(await saved(), []);
  assert.ok(texts(draw()).includes("Bot1"));
});

test("a bot is moved in and out by menu and by drag", async () => {
  const { v, cx } = await sidebar();
  await send("newfolder");
  const [f] = await saved();
  v.cancelRename(cx);
  await send(`fto-${f.id}~bot0`);
  assert.deepEqual((await saved())[0].keys, ["bot0"]);
  await send("fout-bot0");
  assert.deepEqual((await saved())[0].keys, []);
  const at = v.rows().findIndex((r) => r.key === "bot2");
  const y = v.rows().slice(0, at).reduce((n, r) => n + v.rowHeight(r), 0);
  v.dragDown("bot2", { position: { y: y + 23 } });
  v.dragMove({ position: { y: 30 }, pressed_button: "left" }, cx); // the middle of the folder, on top
  assert.equal(v.drag.drop.into, f.id);
  v.dragUp(cx);
  await idle();
  assert.deepEqual((await saved())[0].keys, ["bot2"]);
});

test("a file that can't be read is kept aside and said; a missing bot is kept", async () => {
  const { v, draw } = await sidebar();
  const dir = path().replace(/\/[^/]+$/, "");
  await mkdir(dir, { recursive: true });
  await writeFile(path(), "{ nonsense");
  await send("newfolder");
  const bak = (await readdir(dir)).filter((f) => f.endsWith(".bak"));
  assert.equal(await readFile(`${dir}/${bak[0]}`, "utf8"), "{ nonsense");
  assert.ok(fake.log.notify.some((n) => /kept as/.test(n.title)));
  assert.equal((await saved()).length, 1, "and the new one is saved");
  assert.ok(!(await readdir(dir)).some((f) => f.endsWith(".tmp")));
  v.cancelRename({ notify() {} });
  await writeFile(path(), JSON.stringify({ folders: [{ id: "f1", name: "Kept", keys: ["nobody", "bot0"] }] }));
  v.folders = await F.readFolders();
  fake.shared.set("bots.folderlist", v.folders);
  assert.ok(texts(draw()).includes("1 bot"));
  await send("fout-bot0");
  assert.deepEqual((await saved())[0].keys, ["nobody"]);
});

test("folders are read with the bots, and many bots in them cost no more to draw", async () => {
  const { v, cx, draw } = await view("sidebar");
  await makeBot("ann");
  await mkdir(path().replace(/\/[^/]+$/, ""), { recursive: true });
  await writeFile(path(), JSON.stringify({ folders: [{ id: "f1", name: "Read", keys: ["ann"] }] }));
  await v.reload(cx);
  assert.ok(texts(draw()).includes("Read"));
  const LIMITS = (await mod("bots/side.js")).LIMITS, ms = LIMITS.ms;
  LIMITS.ms = 1e9;
  try {
    const crowd = (count) => {
      v.bots = Array.from({ length: count }, (_, i) => bot(`bot${i}`));
      fake.terminals = v.bots.map((b) => term(b.slug, "working"));
      fake.shared.set("bots.folderlist", [{ id: "f1", name: "All", folded: true, keys: v.bots.map((b) => b.slug) }]);
      resetOps(); fake.count = {};
      draw();
      assert.equal(fake.count.terminals, 1);
      return renderOps();
    };
    const sixty = crowd(60), more = crowd(240);
    assert.ok(Math.abs(more - sixty) < sixty * 0.05, `${sixty} -> ${more}`);
  } finally { LIMITS.ms = ms; }
});

test("Move up works in another sort and keeps what was shown; filing into a folder leaves the sort", async () => {
  const { v } = await sidebar();
  fake.shared.set("bots.sort", "name");
  await send("newfolder");
  const [f] = await saved();
  await send(`fto-${f.id}~bot0`);
  assert.equal(fake.shared.get("bots.sort"), "name");
  await send("up-bot2");
  assert.equal(fake.shared.get("bots.sort"), "manual");
  assert.deepEqual(v.rows().map((r) => r.key), [`folder:${f.id}`, "bot0", "bot2", "bot1"]);
});

test("a new folder is never named in a row that isn't drawn; another window's change shows", async () => {
  const { v, cx, draw } = await sidebar();
  fake.shared.set("bots.folded", true);
  await send("newfolder");
  assert.equal(fake.shared.get("bots.folded"), false);
  v.cancelRename(cx);
  v.width = 60;
  await send("newfolder");
  assert.equal(v.renaming, null);
  const dialog = fake.log.openOverlay.at(-1).props;
  fake.shared.set("bots.answer", { id: dialog.id, value: "Rail" });
  v.fit(cx);
  await idle();
  assert.ok((await saved()).some((f) => f.name === "Rail"));
  await writeFile(path(), JSON.stringify({ folders: [{ id: "my-old.id:1", name: "Elsewhere", keys: [] }] }));
  await v.refreshFolders(cx);
  v.width = 300;
  assert.ok(texts(draw()).includes("Elsewhere"));
});

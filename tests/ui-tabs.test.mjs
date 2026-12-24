// The Soul, Memory and Settings tabs on the kit: named controls in rows the keyboard can rely on, the
// keyboard kept when a control takes itself away, and typed words that stay.

import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, mod, texts, walk, byId, fire, makeBot } from "./support/harness.mjs";
import { view, bot, idle } from "./ui-helpers.mjs";

async function shown(meta = {}) {
  const s = await view("view");
  const dir = await makeBot("ann", meta);
  const b = bot("ann", { home: dir, ...meta });
  s.v.bots = [b]; s.v.sel = "ann"; s.v.side = "settings"; s.v.settingsFields(b);
  const F = await mod("bots/files.js");
  const t = (await import("./support/harness.mjs")).theme();
  s.v.bodyFocus.focused = false;
  return { ...s, b, dir, settings: () => F.settingsTab(s.v, b, t), memory: () => F.memoryTab(s.v, b, t), soul: () => F.soulTab(s.v, b, t) };
}
const read = (v, side, text) => { v.side = side; v.shownFile = `ann/${side}`; v.disk = text; v.editor.set_value(text); };
const buttons = (el, ids) => { for (const id of ids) assert.equal(byId(el, id)?.$tag, "button", id); };
// The kit adds the rows' heights up to know what is in view: anything else in the area, and no key runs in it.
const rows = (el, area) => {
  const kids = byId(el, area).$kids;
  assert.ok(kids.length > 1, area);
  for (const kid of kids) assert.ok(kid.$calls.some(([n, a]) => n === "id" && String(a[0]).includes("-at-")), `${area}: a child that is not a row`);
};

test("Settings is grouped, the delete last, every choice a named control in a row of its own", async () => {
  const { v, settings } = await shown({ tidy: "nightly" });
  v.tools = [{ name: "search", what: "npx search" }]; v.skills = [{ name: "notes", about: "Writes notes." }];
  const el = settings();
  rows(el, "set-rows");
  buttons(el, ["set-face", "set-pic", "set-agent", "set-model", "set-effort", "set-perm", "set-n-needs", "set-n-done", "set-n-failed",
    "set-active", "set-tidy", "set-tidy-now", "set-stale", "tool-del-search", "skill-notes", "set-asknew", "set-folder", "set-export", "set-delete"]);
  const said = texts(el);
  const order = ["Agent and model", "Permissions", "Notifications", "Automations", "Tools and skills", "Chats", "Folder", "Danger zone"].map((x) => said.indexOf(x));
  assert.ok(order.every((at, n) => at >= 0 && (!n || at > order[n - 1])), String(order));
});

test("a switch saves what it says", async () => {
  const { v, b, cx, settings } = await shown();
  const did = [];
  v.act = (_cx, work) => did.push(work());
  fire(byId(settings(), "set-n-done"), "on_click", { stop_propagation() {} }, cx);
  await Promise.all(did);
  assert.equal(JSON.parse(await readFile(join(b.home, "bot.json"), "utf8")).notify.done, false);
});

test("what takes its own control away in Settings and Memory leaves the keyboard somewhere", async () => {
  const { v, cx, settings, memory } = await shown();
  v.act = () => {};
  const press = (el, id) => { v.bodyFocus.focused = false; fire(byId(el, id), "on_click", { stop_propagation() {} }, cx); assert.ok(v.bodyFocus.focused, id); };
  v.sName.set_value("Bea");
  press(settings(), "name-save");
  v.tools = [{ name: "search", what: "npx search" }];
  press(settings(), "tool-del-search");
  read(v, "memory", "# Memory\n- likes rivers\n- likes herons\n");
  press(memory(), "fact-forget-0");
  v.factEdit = "likes herons";
  press(memory(), "fact-save-1");
});

test("Memory's facts and history are rows, and each fact's controls are named buttons", async () => {
  const { v, memory } = await shown();
  read(v, "memory", "# Memory\n- likes rivers\n- likes rivers\n");
  v.topics = [{ name: "a.md", lines: 3 }];
  const el = memory();
  rows(el, "mem-facts");
  buttons(el, ["fact-edit-0", "fact-forget-0", "fact-edit-1", "fact-forget-1", "topic-a.md"]);
  const ids = byId(el, "mem-facts").$kids.map((k) => k.$calls.find(([n]) => n === "id")[1][0]);
  assert.equal(new Set(ids).size, ids.length, "two lines with the same words keep two rows");
  v.memTab = "history";
  v.history = Array.from({ length: 70 }, (_, n) => ({ id: `h${n}`, at: Date.now() - n * 1000, by: "owner", source: "", added: [`fact ${n}`], removed: [] }));
  const past = memory();
  rows(past, "mem-history");
  buttons(past, ["undo-h0", "hist-more"]);
});

test("unsaved words in Soul stay through the other tabs", async () => {
  const { v, cx, dir, soul } = await shown();
  await writeFile(join(dir, "SOUL.md"), "# ann\n");
  v.tab("soul", cx); await idle();
  v.soulEdit = true;
  v.editor.set_value("# ann\nnot saved yet\n");
  for (const side of ["memory", "settings", "home", "soul"]) { v.tab(side, cx); await idle(); }
  assert.equal(v.editor.value(), "# ann\nnot saved yet\n");
  buttons(soul(), ["soul-mode", "file-revert", "file-save"]);
  assert.equal(await readFile(join(dir, "SOUL.md"), "utf8"), "# ann\n", "and are not written by themselves");
});

test("a click under the editor's text puts the keyboard at its end", async () => {
  const { v, cx, soul } = await shown();
  read(v, "soul", "# ann\n");
  v.soulEdit = true;
  let focused = 0;
  v.editor.focus = () => focused++;
  const carets = [];
  v.editor.set_selected_range = (range) => carets.push(range);
  fire(byId(soul(), "file-room"), "on_click", {}, cx);
  assert.equal(focused, 1);
  assert.deepEqual(carets, [{ start: 6, end: 6 }], "and at the end of it");
});

const changedUnder = async (side, file, base, mine, theirs) => {
  const s = await shown(), path = join(s.dir, file);
  await writeFile(path, base);
  s.v.side = side; await s.v.show(true);
  s.v.editor.set_value(mine);
  await writeFile(path, theirs);
  return { ...s, path };
};
const click = (el, id, cx) => fire(byId(el, id), "on_click", { stop_propagation() {} }, cx);

test("the fact list reads the file as it is, while words in the file tab are unsaved", async () => {
  const { v, memory } = await changedUnder("memory", "MEMORY.md", "- likes rivers\n", "- likes rivers\nnot saved\n", "- likes herons\n");
  await v.show(false);
  v.memTab = "knows";
  const said = texts(memory()).join(" ");
  assert.ok(said.includes("likes herons") && !said.includes("likes rivers"), said);
});

test("Save over a file that changed underneath writes nothing until a choice is made", async () => {
  const { v, cx, soul, path } = await changedUnder("soul", "SOUL.md", "one\n", "mine\n", "theirs\n");
  v.soulEdit = true;
  click(soul(), "soul-mode", cx); await idle(); // Done saves
  assert.equal(await readFile(path, "utf8"), "theirs\n");
  assert.equal(v.editor.value(), "mine\n");
  assert.ok(v.soulEdit, "still editing: there is a choice to make");
  const el = soul();
  buttons(el, ["keep-both", "keep-mine", "use-theirs"]);
  click(el, "keep-both", cx);
  assert.match(v.editor.value(), /mine[\s\S]*theirs/);
  click(soul(), "file-save", cx); await idle();
  assert.match(await readFile(path, "utf8"), /mine[\s\S]*theirs/);
});

test("keeping both memories keeps what was added and forgotten meanwhile", async () => {
  const { v, cx, memory, path } = await changedUnder("memory", "MEMORY.md", "- likes rivers\n- likes boats\n",
    "- likes rivers\n- likes boats\n- likes tea\n", "- likes rivers\n- likes herons\n");
  v.memTab = "file";
  v.save(cx); await idle();
  assert.equal(await readFile(path, "utf8"), "- likes rivers\n- likes herons\n");
  click(memory(), "keep-both", cx);
  click(memory(), "file-save", cx); await idle();
  const facts = (await mod("bots/memory.js")).parseFacts(await readFile(path, "utf8")).map((f) => f.text);
  assert.deepEqual([...facts].sort(), ["likes herons", "likes rivers", "likes tea"]);
});

test("a switch flips what was last pressed, shows it at once, and two presses are two", async () => {
  const { v, b, cx, settings } = await shown();
  const meta = async () => JSON.parse(await readFile(join(b.home, "bot.json"), "utf8"));
  const on = (el, id) => byId(el, id).$calls.find(([n]) => n === "selected")[1][0];
  const work = [];
  v.act = (_cx, fn) => work.push(fn);
  const stale = settings();
  click(stale, "set-active", cx);
  assert.equal(on(settings(), "set-active"), false, "before anything is written");
  click(stale, "set-n-done", cx); click(stale, "set-n-failed", cx);
  click(stale, "set-active", cx); // the same drawing again: a second flip, not the same value
  assert.equal(on(settings(), "set-active"), true);
  await Promise.all(work.map((fn) => fn()));
  const saved = await meta();
  assert.deepEqual([Boolean(saved.paused), saved.notify.done, saved.notify.failed], [false, false, false]);
  assert.deepEqual(Object.keys(v.switched), [], "what is saved speaks for itself again");
});

test("a paused bot's switch is named for what it is, and says it is paused under it", async () => {
  const { settings } = await shown({ paused: true });
  const said = texts(settings());
  assert.ok(said.includes("Active") && !said.includes("Paused"));
  assert.ok(said.some((x) => x.startsWith("Paused.")));
});

test("many facts are drawn 60 at a time, and a new one is shown", async () => {
  const { v, cx, memory } = await shown();
  read(v, "memory", Array.from({ length: 150 }, (_, n) => `- fact number ${n}`).join("\n") + "\n");
  v.act = () => {};
  const facts = () => walk(memory()).filter((e) => e.$calls.some(([n, a]) => n === "id" && /^fact-\d+$/.test(a[0]))).map((e) => e.$calls.find(([n]) => n === "id")[1][0]);
  assert.deepEqual([facts().length, facts()[0]], [60, "fact-0"]);
  assert.ok(texts(memory()).includes("1–60 of 150"));
  click(memory(), "fact-next", cx); click(memory(), "fact-next", cx);
  assert.deepEqual([facts().length, facts()[0]], [30, "fact-120"]);
  click(memory(), "fact-prev", cx);
  assert.equal(facts()[0], "fact-60");
  v.memAdd.set_value("one more");
  click(memory(), "mem-add", cx);
  assert.equal(facts()[0], "fact-120", "the end, where it lands");
});

test("the next bot's Soul opens to be read, unless words of its own are unsaved", async () => {
  const { v } = await shown();
  v.soulEdit = true;
  v.panelFor = "ann"; v.sel = "bea"; v.showPanel();
  assert.ok(!v.soulEdit);
  v.fileDrafts["ann/soul"] = { text: "draft", disk: "" };
  v.sel = "ann"; v.showPanel();
  assert.ok(v.soulEdit);
});

test("a switch stays beside its name, so it doesn't move when the words under it change", async () => {
  const { settings } = await shown();
  const row = walk(settings()).find((e) => e.$kids?.some((k) => walk(k).some((x) => x.$calls.some(([n, a]) => n === "id" && a[0] === "set-active"))) && e.$calls.some(([n]) => n === "items_start"));
  assert.ok(row, "the row of set-active is aligned to its top");
});

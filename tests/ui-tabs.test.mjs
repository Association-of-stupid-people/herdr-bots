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

test("a click anywhere in the editor's box puts the keyboard in the text", async () => {
  const { v, cx, soul } = await shown();
  read(v, "soul", "# ann\n");
  v.soulEdit = true;
  let focused = 0;
  v.editor.focus = () => focused++;
  fire(byId(soul(), "file-box"), "on_click", {}, cx);
  assert.equal(focused, 1);
});

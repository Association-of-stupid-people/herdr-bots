// The mod's dialogs and popup menu: what each one offers, and what a press does.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, reset, mod, mount, makeBot, idle, walk, byId, fire, texts, command } from "./support/harness.mjs";

const layout = { id: "root", children: [{ id: "sidebar", size: { px: 268 } }, { id: "work-stack", children: [{ id: "work-app" }, { id: "bot-view" }] }] };
const TEMPLATE = { id: "pr", name: "Pull request review", line: "Reviews.", firstChat: "Asks.", category: "coding", mascot: "A1",
  watches: "w", does: "d", reports: "r", schedules: [], events: [], skills: ["check"], connectors: ["github"], example: ["#1"] };

const called = (el, name) => el.$calls.some(([n]) => n === name);
const calls = (el, name) => el.$calls.filter(([n]) => n === name).map(([, a]) => a);
const press = (el, id, cx) => {
  const control = byId(el, id);
  assert.ok(control, `no ${id}`);
  fire(control, "on_click", {}, cx);
};
const off = (el, id) => called(byId(el, id), "disabled");
const ran = () => fake.log.run.map((r) => r.name);

async function dialog(props, { templates = [TEMPLATE], bots = [] } = {}) {
  reset({ layout });
  fake.shared.set("bots.view", true);
  for (const slug of bots) await makeBot(slug);
  const { default: Bots } = await mod("bots/main.js");
  const read = Bots.prototype.templates;
  Bots.prototype.templates = async () => ({ templates, skills: {} });
  try {
    const m = await mount(Bots, { overlay: "o1", ...props });
    await idle();
    assert.deepEqual(m.cx.failures, []);
    return m;
  } finally { Bots.prototype.templates = read; }
}

test("a menu's lines: a first one without a command heads it, a tick marks the choice, danger goes last", async () => {
  const { menuRows } = await mod("bots/nav.js");
  assert.deepEqual(menuRows([["Move to", null], ["✓ Working", "move-working"], ["   Done", "move-done"], ["Delete…", "delete-a", true], ["Move up", null]]).map((x) => x.header ?? [x.label, x.key, x.checked, x.disabled, x.danger]),
    ["Move to", ["Working", "move-working", true, false, false], ["Done", "move-done", false, false, false], ["Delete…", "delete-a", undefined, false, true], ["Move up", "", undefined, true, false]]);
});

test("a menu opens as high as its rows, and a press runs its command", async () => {
  reset({ layout });
  const { menu } = await mod("bots/nav.js");
  menu([["Sort", null], ["✓ Manual", "sort-manual", false, "Drag bots to arrange them."], ["Name", "sort-name"]]);
  assert.deepEqual([fake.log.openOverlay[0].width, fake.log.openOverlay[0].height], [336, 24 + 44 + 28 + 10]);

  const { draw, cx } = await dialog({ role: "menu", items: [["Open", "open-scout"], ["Nothing", null], ["Delete", "delete-scout", true]] });
  const el = draw();
  assert.ok(!byId(el, "bots-menu-1").$on.on_click, "a greyed item takes no press");
  press(el, "bots-menu-0", cx);
  assert.deepEqual([ran(), fake.log.closeOverlay], [["bots.open-scout"], ["o1"]]);
});

test("every dialog closes from its button in the corner and takes the keyboard", async () => {
  for (const [id, props] of [["new-bot", { role: "new" }], ["templates", { role: "templates" }], ["bots-ask", { role: "ask", title: "T" }], ["bots-snooze", { role: "snooze" }],
    ["bots-group", { role: "group" }], ["bots-review", { role: "review", slug: "none" }], ["bots-hand", { role: "hand" }], ["bots-import", { role: "importapp" }]]) {
    const { view, draw, cx } = await dialog(props);
    assert.ok(view.dlg, `${props.role} has its own keyboard state`);
    press(draw(), `${id}-close`, cx);
    assert.deepEqual(fake.log.closeOverlay, ["o1"], props.role);
  }
});

test("New bot: every choice is a control, and Template hands over to the lasting copy", async () => {
  const { view, draw, cx } = await dialog({ role: "new", template: "pr" });
  let el = draw();
  assert.equal(view.fName.value(), "Pull request review");
  for (const id of ["new-pic", "new-agent", "new-model", "new-effort", "new-perm", "skill-check", "to-templates", "cancel", "create"]) assert.ok(byId(el, id), id);
  press(el, "skill-check", cx);
  assert.ok(view.skillsOff.has("check"));
  press(el, "new-pic", cx);
  el = draw();
  for (const id of ["new-prev", "new-next", "new-upload", "new-paste", "new-outfit-default", "new-outfit-tie", "new-tile-Sky"]) assert.ok(byId(el, id), id);
  press(el, "new-outfit-tie", cx);
  assert.equal(view.form.outfit, "tie");
  press(el, "new-tile-Pink", cx);
  assert.equal(view.form.color, "#f4c4cf");
  press(el, "to-templates", cx);
  assert.deepEqual([ran(), fake.log.openOverlay], [["bots.templates"], []]);
});

test("Templates: a row picks, and using one or a blank bot is asked of the lasting copy", async () => {
  const two = [TEMPLATE, { ...TEMPLATE, id: "bug", name: "Bug investigation" }];
  const { view, draw, cx } = await dialog({ role: "templates" }, { templates: two });
  press(draw(), "tpl-bug", cx);
  assert.equal(view.tplAt, "bug");
  press(draw(), "tpl-use", cx);
  press(draw(), "tpl-blank", cx);
  assert.deepEqual([ran(), fake.log.openOverlay], [["bots.newfrom-bug", "bots.new"], []]);
  view.search.set_value("nothing like it");
  press(draw(), "tpl-clear", cx);
  assert.equal(view.search.value(), "");
});

test("the lasting copy opens what a dialog asked for", async () => {
  reset({ layout });
  const { default: Bots } = await mod("bots/main.js");
  await mount(Bots, { role: "sidebar", block: "bots" });
  await idle();
  command("newfrom-bug");
  await idle();
  command("templates");
  await idle();
  assert.deepEqual(fake.log.openOverlay.map((o) => [o.props.role, o.props.template]), [["new", "bug"], ["templates", undefined]]);
});

test("a question that must be answered can't be sent empty", async () => {
  const { view, draw, cx } = await dialog({ role: "ask", id: "a1", title: "Reason?", required: true, danger: true, ok: "Cancel item", cancel: "Keep", max: 5 });
  assert.ok(off(draw(), "ask-yes"));
  view.text.set_value("too long");
  assert.ok(off(draw(), "ask-yes"));
  view.text.set_value(" ok ");
  press(draw(), "ask-yes", cx);
  assert.equal(fake.shared.get("bots.answer").value, "ok");
});

test("Snooze: a preset answers with its time; a time that can't be read can't be sent", async () => {
  const { view, draw, cx } = await dialog({ role: "snooze", id: "s1" });
  press(draw(), "snooze-tomorrow", cx);
  const at = new Date(fake.shared.get("bots.answer").value);
  assert.deepEqual([at.getHours(), at.getMinutes()], [9, 0]);
  view.date.set_value("soon");
  assert.ok(off(draw(), "snooze-yes"));
});

test("a group: rows pick bots, Tab takes the suggested name, and Create waits for both", async () => {
  const { view, draw, cx } = await dialog({ role: "group" }, { bots: ["clerk", "scout"] });
  assert.ok(off(draw(), "group-yes"));
  press(draw(), "group-clerk", cx);
  press(draw(), "group-scout", cx);
  assert.equal(calls(byId(draw(), "group-clerk"), "accessibility_label")[0][0], "Clerk, picked");
  const frame = walk(draw()).find((e) => e.$on["on_action:bots-kit::tab"]);
  globalThis.window.focus_next = () => {};
  fire(frame, "on_action:bots-kit::tab", {}, cx);
  assert.match(view.gName.value(), /Clerk|Scout/);
  assert.ok(!off(draw(), "group-yes"));
  assert.ok(texts(draw()).includes("2 picked"));
});

test("an indented list is headed by the line over it, wherever that line is", async () => {
  const { menuRows } = await mod("bots/nav.js");
  assert.deepEqual(menuRows([["Select", "pickitem"], ["Move to", null], ["   Planned", "move-planned"], ["Later", null]]).map((x) => x.header ?? [x.label, x.disabled]),
    [["Select", false], "Move to", ["Planned", false], ["Later", true]]);
});

test("a group: the suggested name has its place before it has its words, so the members don't move", async () => {
  const { draw, cx } = await dialog({ role: "group" }, { bots: ["clerk", "scout"] });
  press(draw(), "group-clerk", cx);
  const slot = () => byId(draw(), "group-suggest-slot");
  assert.ok(slot() && !byId(slot(), "group-suggest"));
  press(draw(), "group-scout", cx);
  assert.ok(byId(slot(), "group-suggest"));
});

test("a popup menu leaves no timer running behind it when it closes", async () => {
  const { cx } = await dialog({ role: "menu", items: [["Rename", "rename-x"]] });
  assert.deepEqual(cx.timers.filter((x) => x.every), []);
});

test("a dialog closed by Cancel or its answer says so, one that leads elsewhere does not", async () => {
  const asked = await dialog({ role: "ask", id: "x", title: "Name it", value: "a" });
  press(asked.draw(), "ask-no", asked.cx);
  assert.deepEqual(ran(), ["bots.back"]);
  const again = await dialog({ role: "ask", id: "x", title: "Name it", value: "a" });
  press(again.draw(), "ask-yes", again.cx);
  assert.deepEqual(ran(), ["bots.back"]);
});

test("a confirmation is the mod's own: it runs on Confirm or Enter, and says when it closes", async () => {
  const props = { role: "confirm", title: "Delete Ann?", detail: "Nothing is erased.", command: { name: "bots.deleteyes", args: {} } };
  const one = await dialog(props);
  const shown = texts(one.draw()).join(" ");
  for (const words of ["Delete Ann?", "Nothing is erased.", "Cancel", "Confirm"]) assert.ok(shown.includes(words), words);
  press(one.draw(), "confirm-no", one.cx);
  assert.deepEqual(ran(), ["bots.back"]);
  const two = await dialog(props);
  press(two.draw(), "confirm-ok", two.cx);
  assert.deepEqual(ran(), ["bots.deleteyes", "bots.back"]);
  const three = await dialog(props);
  // The keyboard is the frame's own, inside its key context: from anywhere else Escape would pass the dialog by.
  const frame = walk(three.draw()).find((e) => e.$calls.some(([n, a]) => n === "key_context" && a[0] === "BotsDialog"));
  assert.ok(frame.$calls.some(([n, a]) => n === "track_focus" && a[0] === three.view.dlg.self));
  fire(frame, "on_key_down", { key: "enter" }, three.cx);
  assert.deepEqual(ran(), ["bots.deleteyes", "bots.back"]);
});

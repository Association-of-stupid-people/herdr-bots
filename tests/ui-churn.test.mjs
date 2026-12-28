// What a change on disk, and an idle room or chat, cost: a bot writing its own work reloads nothing,
// a change to one bot reads that bot, and nothing is drawn or told to the rest of the app unless it
// is another value.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { fake, reset, mod, mount, makeBot, idle } from "./support/harness.mjs";
import { env, LAYOUT, term } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

/** A view of the mod over bots that are really on disk. */
async function mounted(role, bots = ["ada", "bea"]) {
  reset({ layout: LAYOUT });
  env.state = null;
  fake.shared.set("bots.view", true);
  for (const slug of bots) await makeBot(slug, { first: false });
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, role === "sidebar" ? { role, block: "bots" } : { role });
  await idle();
  return { ...m, v: m.view };
}
const at = (slug, rest = "") => `${fake.home}/.herdr/bots/${slug}${rest ? `/${rest}` : ""}`;
/** What the folder watch says changed. */
async function changed(...paths) {
  const watch = fake.watchers.find((w) => /[\\/]bots$/.test(w.path));
  assert.ok(watch, "the folder is watched");
  fake.watchers = fake.watchers.filter((w) => w !== watch);
  watch.done(paths);
  await idle();
}
const counts = (m) => ({ programs: fake.log.exec.length, drawn: m.cx.notified, told: fake.count.setShared ?? 0 });
const since = (m, was) => { const now = counts(m); return { programs: now.programs - was.programs, drawn: now.drawn - was.drawn, told: now.told - was.told }; };
const programs = (from) => fake.log.exec.slice(from).map((x) => `${x.command} ${x.args.join(" ")}`);
const item = (slug, n, title) => writeFile(at(slug, `items/${n}.json`), JSON.stringify({ n, title, status: "planned" }));

test("what Herdr writes for a bot reloads nothing", async () => {
  const m = await mounted("view");
  const was = counts(m);
  await changed(at("ada", "CLAUDE.md"), at("ada", "AGENTS.md"), at("ada", "bots.md"), at("ada", "projects.md"), at("ada", "items.md"));
  await changed(at("ada", "uploads/a.png"), at("ada", ".claude/settings.local.json"), at("ada", ".claude"), at("ada"));
  assert.deepEqual(since(m, was), { programs: 0, drawn: 0, told: 0 });
  assert.ok(fake.watchers.length, "still watched");
});

test("a path it doesn't know reads everything, and draws only if something changed", async () => {
  const m = await mounted("view");
  const was = counts(m);
  await changed(at("ada", "work/out.txt"));
  assert.ok(since(m, was).programs >= 1);
  assert.ok(programs(was.programs).some((x) => x.includes("basename")), "every bot looked for");
  assert.equal(since(m, was).drawn, 0);
});

test("an item written reads its bot's folders and no more", async () => {
  const m = await mounted("view");
  const shown = m.v.sel, other = shown === "ada" ? "bea" : "ada";
  for (const slug of [shown, other]) {
    await item(slug, 1, `for ${slug}`);
    const was = counts(m);
    await changed(at(slug, "items/1.json"), at(slug, "items"));
    const ran = programs(was.programs);
    assert.equal(ran.length, 1, ran.join("\n"));
    assert.match(ran[0], new RegExp(`bots/${slug}/items`));
    assert.doesNotMatch(ran[0], new RegExp(`bots/${slug === shown ? other : shown}/`));
    assert.equal(m.v.itemsBy[slug][0].title, `for ${slug}`);
    assert.ok(since(m, was).drawn >= 1);
  }
  // Written again as it was: read, and nothing to draw.
  const was = counts(m);
  await changed(at(shown, "items/1.json"));
  assert.deepEqual([since(m, was).drawn, since(m, was).told], [0, 0]);
});

test("a run that finished, kept outside the watched folder, is read for its bot", async () => {
  const m = await mounted("view");
  const was = counts(m);
  fake.shared.set("bots.ran", { slug: m.v.sel, at: Date.now() });
  m.v.quick(m.cx); await idle();
  assert.ok(since(m, was).programs >= 1);
  assert.ok(programs(was.programs).every((x) => !x.includes("basename")), "one bot, not all of them");
  const next = counts(m);
  m.v.quick(m.cx); await idle();
  assert.equal(since(m, next).programs, 0, "once");
});

test("a change of bot.json or the soul is read without looking for every bot again", async () => {
  const m = await mounted("view");
  await writeFile(at("ada", "bot.json"), JSON.stringify({ name: "Ada Two", agent: "claude", created: "2026-01-01T00:00:00", first: false }));
  const was = counts(m);
  await changed(at("ada", "bot.json"));
  assert.equal(m.v.bots.find((b) => b.slug === "ada").name, "Ada Two");
  assert.ok(programs(was.programs).every((x) => !x.includes("basename")), programs(was.programs).join("\n"));
  assert.ok(since(m, was).drawn >= 1);
});

test("a bot that comes or goes is found", async () => {
  const m = await mounted("view");
  await makeBot("cid", { first: false });
  await changed(at("cid"), at("cid", "bot.json"));
  assert.deepEqual(m.v.bots.map((b) => b.slug).sort(), ["ada", "bea", "cid"]);
  await mkdir(`${fake.home}/.herdr/bots-removed`, { recursive: true });
  await rename(at("cid"), `${fake.home}/.herdr/bots-removed/cid`);
  await changed(at("cid"));
  assert.deepEqual(m.v.bots.map((b) => b.slug).sort(), ["ada", "bea"]);
});

test("what the rest of the app is told of, it is told only when it changes", async () => {
  const m = await mounted("sidebar");
  const was = fake.count.setShared ?? 0;
  for (let i = 0; i < 3; i++) { await m.v.reload(m.cx); await idle(); }
  assert.equal((fake.count.setShared ?? 0) - was, 0);
});

test("an idle room starts no program and draws nothing until a message is added", async () => {
  const m = await mounted("view");
  const { v, cx } = m;
  const G = await mod("bots/groups.js");
  const group = await G.createGroup("Crew", v.bots);
  await G.post(group, "nobody in particular", v.bots); // some history
  const over = () => writeFile(`${G.groupsRoot()}/${group.id}/turns.json`, "[]"); // nobody is at work in it
  await over();
  await v.reload(cx); await idle();
  v.openGroup(group.id, cx); await idle();
  const tick = async () => { cx.tick(1500); await idle(); };
  await tick();
  let was = counts(m);
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(since(m, was), { programs: 0, drawn: 0, told: 0 });
  was = counts(m);
  await G.post(group, "one more", v.bots);
  await over();
  const ran = fake.log.exec.length;
  await tick();
  assert.ok(fake.log.exec.length > ran, "read");
  assert.equal(v.roomItems.at(-1).text, "one more");
  assert.equal(since(m, was).drawn, 1);
  // A bot at work there: how long it has been moves on.
  fake.terminals = [term("ada", "working", { chat: G.roomChat(group) })];
  was = counts(m);
  await tick(); await tick();
  assert.equal(since(m, was).drawn, 2);
});

test("a chat read again with nothing new is not drawn again, unless its agent works", async () => {
  const m = await mounted("view");
  const { v, cx } = m;
  v.loadChat(cx); await idle();
  let was = cx.notified;
  v.loadChat(cx); await idle();
  assert.equal(cx.notified - was, 0);
  fake.terminals = [term(v.sel, "working", { chat: "home" })];
  was = cx.notified;
  v.loadChat(cx); await idle();
  assert.equal(cx.notified - was, 1); // "Working for Xs" moves on
});

test("typing draws again only when something drawn from the text changes", async () => {
  const m = await mounted("view");
  const { v, cx, draw } = m;
  const type = (input, value) => { input.set_value(value); input.fire("change", {}, cx); };
  /** How often the view is told to draw for these, drawing when told, as the host does. */
  const told = (input, ...values) => {
    draw();
    return values.map((value) => { const was = cx.notified; type(input, value); if (cx.notified > was) draw(); return cx.notified - was; });
  };
  assert.deepEqual(told(v.msg, "h", "he", "hello", "hello\nthere", "", " "), [1, 0, 0, 0, 1, 0]);
  assert.deepEqual(told(v.reply, "a", "ab", ""), [1, 0, 1]);
  assert.deepEqual(told(v.memAdd, "x", "xy"), [1, 0]);
  assert.deepEqual(told(v.toolIn, "x", "xy"), [1, 0]);
  // Cleared by the mod itself and drawn: the next letter typed lights the button again.
  v.msg.set_value(""); draw();
  assert.deepEqual(told(v.msg, "n"), [1]);
});

test("typing in a room draws again when the mention or the Replies choice changes", async () => {
  const m = await mounted("view");
  const { v, cx, draw } = m;
  const G = await mod("bots/groups.js");
  const group = await G.createGroup("Crew", v.bots);
  await v.reload(cx); await idle();
  v.openGroup(group.id, cx); await idle();
  draw();
  const type = (value) => { const was = cx.notified; v.roomMsg.set_value(value); v.roomMsg.fire("change", {}, cx); if (cx.notified > was) draw(); return cx.notified - was; };
  assert.deepEqual([type("h"), type("hi"), type("hi all")], [1, 0, 0]);
  assert.equal(type("hi all @Bea"), 1, "another bot than the one that answers");
  assert.equal(type("hi all @Bea "), 1, "the mention menu closes");
  assert.equal(type("hi all @Bea please"), 0);
  assert.equal(type("@Nobody hi"), 1, "a mention of no one");
});

test("in Settings, typing draws again when a Save button comes or goes", async () => {
  const m = await mounted("view");
  const { v, cx, draw } = m;
  v.tab("settings", cx); await idle();
  draw();
  const type = (input, value) => { const was = cx.notified; input.set_value(value); input.fire("change", {}, cx); if (cx.notified > was) draw(); return cx.notified - was; };
  const name = v.sName.value();
  assert.deepEqual([type(v.sName, `${name}x`), type(v.sName, `${name}xy`), type(v.sName, "Bea"), type(v.sName, name)], [1, 0, v.sel === "ada" ? 1 : 0, 1]);
  assert.deepEqual([type(v.sFocus, "a"), type(v.sFocus, "ab"), type(v.sFocus, "")], [1, 0, 1]);
});

// A bot whose bot.json can't be read: a calm page of its own, and no word of it over other bots' chats.

import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, idle, byId, fire, texts } from "./support/harness.mjs";
import { LAYOUT } from "./ui-helpers.mjs";

const settle = async () => { for (let i = 0; i < 12; i++) await idle(); };
async function shown(role = "view") {
  reset({ layout: LAYOUT });
  await makeBot("ann", { first: false });
  const dir = await makeBot("hong", { first: false });
  await writeFile(join(dir, "bot.json"), '{ "name": "Hong", broken');
  fake.shared.set("bots.view", true);
  fake.shared.set("bots.sidebar", fake.shared.get("layout"));
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, role === "view" ? { role } : { role, block: "bots" });
  await settle();
  return { ...m, v: m.view, draw: () => m.view.render(m.cx) };
}

test("the broken bot's page says which, where its file is, and what to do", async () => {
  const { v, cx, draw } = await shown();
  v.pick("hong", cx); await settle();
  await v.reload(cx); await settle(); // a later read doesn't move on to another bot
  const el = draw();
  assert.equal(v.sel, "hong");
  assert.ok(byId(el, "broken-bot"));
  assert.equal(byId(el, "reading"), undefined, "no spinner");
  const said = texts(el).join("\n");
  assert.match(said, /Couldn’t read the bot “hong”/);
  assert.match(said, /\.herdr\/bots\/hong\/bot\.json$/m, "the path in full");
  assert.ok(byId(el, "broken-open") && byId(el, "broken-retry"));
});

test("Try again reads it anew, and a mended file opens the bot", async () => {
  const { v, cx, draw } = await shown();
  v.pick("hong", cx); await settle();
  await writeFile(join(fake.home, ".herdr", "bots", "hong", "bot.json"), JSON.stringify({ name: "Hong", agent: "claude" }));
  fire(byId(draw(), "broken-retry"), "on_click", { stop_propagation() {} }, cx); await settle();
  const el = draw();
  assert.equal(byId(el, "broken-bot"), undefined);
  assert.equal(v.bot?.name, "Hong");
});

test("another bot's chat carries no word of it", async () => {
  const { v, cx, draw } = await shown();
  v.pick("ann", cx); await settle();
  assert.equal(byId(draw(), "setup-unread"), undefined);
});

test("the sidebar keeps the word, and a press opens the page", async () => {
  const { cx, draw } = await shown("sidebar");
  const card = byId(draw(), "setup-unread");
  assert.ok(card);
  fire(card, "on_click", {}, cx);
  assert.equal(fake.shared.get("bots.pick")?.slug, "hong");
});

test("Try again shows that it is trying, and says when it fails again", async () => {
  const { v, cx, draw } = await shown();
  v.pick("hong", cx); await settle();
  assert.ok(!texts(draw()).join("\n").includes("Still"));
  fire(byId(draw(), "broken-retry"), "on_click", { stop_propagation() {} }, cx);
  assert.ok(texts(byId(draw(), "broken-retry")).includes("Trying…"));
  await settle();
  const said = texts(draw()).join("\n");
  assert.match(said, /Still can’t be read \(tried \d{1,2}:\d\d [AP]M\)/);
  assert.ok(texts(byId(draw(), "broken-retry")).includes("Try again"));
});

test("the sidebar's card says it in words that fit", async () => {
  const { draw } = await shown("sidebar");
  const card = byId(draw(), "setup-unread");
  assert.equal(texts(card)[0], "Can't read “hong”");
  assert.match(card.$calls.find(([n]) => n === "tooltip")[1][0], /hong\/bot\.json/);
});

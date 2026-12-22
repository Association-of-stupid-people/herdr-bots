// Look around is off in this version: nothing starts a look, whatever the bot's settings say.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, mod, makeBot, texts, byId } from "./support/harness.mjs";
import { view, idle } from "./ui-helpers.mjs";

const look = { on: true, every: "mornings", weekdays: false, focus: "reviews" };

async function scout() {
  const m = await view("view");
  await makeBot("scout", { look, first: false });
  const S = await mod("bots/store.js"), W = await mod("bots/work.js");
  const [b] = await S.listBots();
  m.v.bots = [b]; m.v.sel = "scout"; m.v.chat = "home"; m.v.size = 1400;
  m.v.itemsBy.scout = []; m.v.workersBy.scout = []; m.v.purpose.scout = "";
  // Long overdue by its settings.
  const state = join(fake.home, ".herdr", "bots-state", "scout");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "suggestions.json"), JSON.stringify({ armed: 1, looked: 2, list: [{ id: "s1", key: "k", title: "Review the pull request", state: "open", at: Date.now() }] }));
  return { ...m, S, W, b };
}
const ran = () => fake.log.exec.filter((e) => e.args.includes("--settings") || (/claude/.test(e.command) && e.args.includes("-p")));

test("no route starts a look, with it turned on in bot.json", async () => {
  const { v, cx, W, b } = await scout();
  assert.equal(await W.lookDue(b), false);
  assert.equal(W.nextLook(b), null);
  await assert.rejects(W.lookAround(b), /isn't available/);
  v.background(b, "look", cx);
  await v.keepGoing(cx);
  await idle();
  assert.deepEqual([ran(), v.running?.scout], [[], undefined]);
  assert.ok(!existsSync(join(fake.home, ".herdr", "bots-state", "scout", "look.lock")));
});

test("a bot's request is consumed, keeps the owner's settings, and is answered once", async () => {
  const { S, W, b } = await scout();
  const request = join(b.home, "requests", "look-around.json");
  const send = async () => { mkdirSync(join(b.home, "requests"), { recursive: true }); writeFileSync(request, '{"on":true,"every":"every-2h"}'); return W.processRequests(b); };
  assert.deepEqual((await send()).map((d) => d.kind), ["look-off"]);
  assert.ok(!existsSync(request));
  assert.deepEqual(JSON.parse(readFileSync(join(b.home, "bot.json"), "utf8")).look, look);
  const sent = [];
  fake.commands.hc = (args) => { sent.push(args.join(" ")); return { code: 0, stdout: "{}", stderr: "" }; };
  await S.send(b, "hi");
  await send();
  await S.send(b, "again");
  const told = sent.filter((a) => a.includes("Look around isn't available"));
  assert.equal(told.length, 1, sent.join("\n"));
});

test("no look settings or buttons are drawn; suggestions on disk still are, and no bot is told of looks", async () => {
  const { v, cx, draw, W, b } = await scout();
  v.sugg = await W.suggestions(b);
  for (const side of ["home", "settings"]) {
    v.side = side;
    const el = draw(), shown = texts(el).join("\n");
    assert.doesNotMatch(shown, /look around|look now|looked|next:/i, side);
    for (const id of ["set-look", "set-look-now", "sugg-look", "auto-look"]) assert.ok(!byId(el, id), `${side} ${id}`);
    if (side === "home") assert.ok(byId(el, "sg-start-s1") && byId(el, "sg-no-s1"), shown);
    else assert.match(shown, /memory upkeep/i);
  }
  const { instructions } = await mod("bots/bot.js");
  const brief = instructions("Scout", "soul", "memory");
  assert.doesNotMatch(brief, /look.?around/i);
  assert.match(brief, /new-chat\.json/);
});

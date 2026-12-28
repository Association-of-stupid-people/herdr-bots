// bot.json is the bot's own to write. Whatever it puts there, Stop, Restart, lowering and deleting must
// not fail, must end its own turns, and must never end another bot's.
import { split } from "./support/parts.mjs";
import assert from "node:assert/strict";
import { fake, mod, makeBot } from "./support/harness.mjs";
import { view } from "./ui-helpers.mjs";
import { ok, programs } from "./support/programs.mjs";

const test = split(3); // in parts side by side: a runner starts programs slowly

const D = "2026-12-01T00:00:00";
const OWN = { home: "ses_home", c1: "ses_side", "g-r1": "ses_room" };
const WHERE = { session: "home", chats: "c1", rooms: "g-r1" };

async function world(meta = {}, rights = "opencode:ask", permission = "ask") {
  await view("view");
  await makeBot("clerk", { first: false, agent: "opencode", session: "ses_other" });
  await makeBot("scout", { first: false, name: "Scout", agent: "opencode", session: "ses_home", permission,
    chats: [{ id: "c1", title: "Side", session: "ses_side", created: D }], rooms: [{ id: "g-r1", title: "Room", session: "ses_room" }], ...meta });
  const S = await mod("bots/store.js"), T = await mod("bots/trash.js");
  programs("opencode", "node");
  const w = { S, T, ended: [], calls: 0, active: { ses_home: {}, ses_side: {}, ses_room: {}, ses_other: {} } };
  const homes = {};
  fake.commands.opencode = (args) => {
    if (args[0] === "service") return ok("http://127.0.0.1:1");
    if (args[0] !== "api") return ok("2.0.16");
    w.calls++;
    const path = args[2], stopped = /session\/(\w+)\/interrupt/.exec(path), asked = /^\/api\/session\/(ses_\w+)$/.exec(path);
    if (stopped) { w.ended.push(stopped[1]); delete w.active[stopped[1]]; return ok("{}"); }
    if (asked && args[1] === "get") return ok(JSON.stringify({ data: { id: asked[1], location: { directory: homes[asked[1] === "ses_other" ? "clerk" : "scout"] } } }));
    return ok(JSON.stringify({ data: path === "/api/session/active" ? w.active : /shell|permission|form/.test(path) ? [] : {} }));
  };
  fake.commands.hc = (args) => { if (args[0] === "kill") fake.terminals = fake.terminals.filter((t) => t.address !== args.at(-1)); return ok("{}"); };
  fake.terminals = Object.keys(OWN).map((chat) => ({ address: `t-${chat}`, state: "live", labels: { bot: "scout", chat, turn: "1", rights } }));
  for (const b of await S.listBots()) homes[b.slug] = b.home;
  w.read = () => S.readBot("scout");
  return w;
}

const ACTS = {
  Stop: [async (w) => w.S.stop(await w.read(), "home"), "opencode:ask", ["home"]],
  "the stop key": [async (w) => w.S.interrupt(await w.read(), "home"), "opencode:ask", ["home"]],
  Restart: [async (w) => w.S.restartStale(await w.read()), "opencode:full", Object.keys(OWN)],
  lowering: [async (w) => w.S.configure(await w.read(), { permission: "ask" }), "opencode:full", Object.keys(OWN), "full"],
  "deleting the bot": [async (w) => w.T.deleteBot(await w.read(), Date.now()), "opencode:ask", Object.keys(OWN)],
};

// A lowering that cut a running turn says so; anything else is a failure.
const said = (act) => (e) => { if (!/^Saved\. It stopped what Scout was doing in [^()]*\. If a message got no reply, send it again\.$/.test(e.message)) assert.fail(`${act}: ${e.message}`); };

const HUGE = Array.from({ length: 2000 }, (_, i) => ({ id: `x${i}`, title: "x", session: `ses_x${i}` }));
const HOSTILE = [["missing", undefined], ["null", null], ["a number", 5], ["true", true], ["a word", "x"], ["an object", {}], ["[null]", [null]],
  ["entries with nothing usable", [5, "x", [], { id: 7 }, { id: "y", session: { toString: 1 }, title: { toString: 1 } }]], ["a huge list", HUGE]];

for (const field of ["session", "chats", "rooms", "closed", "deleted"]) for (const [what, value] of HOSTILE) {
  test(`bot.json's ${field} is ${what}: every way of stopping still ends the bot's turns`, async () => {
    for (const [act, [run, rights, chats, permission]] of Object.entries(ACTS)) {
      // (A lowering with a follower shown is refused while it works, so it gets none.)
      const w = await world({ [field]: value }, rights, permission);
      if (act === "lowering") fake.terminals = [];
      await run(w).catch(said(act));
      for (const chat of chats) if (WHERE[field] !== chat) assert.ok(w.ended.includes(OWN[chat]), `${act} left ${OWN[chat]}: ${w.ended.join()}`);
      assert.ok(!w.ended.includes("ses_other"), act);
      assert.ok(w.calls < 200, `${act} asked ${w.calls} times`);
    }
  });
}

for (const [field, value] of [["session", "ses_other"], ["chats", [{ id: "c1", session: "ses_other" }]], ["rooms", [{ id: "g-r1", session: "ses_other" }]],
  ["closed", [{ id: "c1", session: "ses_other" }]], ["deleted", [{ id: "z", session: "ses_other" }]]]) {
  test(`another bot's session id in ${field}: its turn is never ended`, async () => {
    for (const [act, [run, rights, , permission]] of Object.entries(ACTS)) {
      const w = await world(field === "closed" ? { closed: value, chats: [] } : { [field]: value }, rights, permission);
      if (act === "lowering") fake.terminals = [];
      await run(w).catch(said(act));
      if (field === "closed") await w.S.stop(await w.read(), "c1");
      assert.ok(!w.ended.includes("ses_other"), act);
    }
  });
}

test("odd names and dates neither hide the bot nor break the list", async () => {
  await world({ name: { toString: 1 }, created: { toString: 1 } });
  const S = await mod("bots/store.js");
  assert.deepEqual((await S.listBots()).map((b) => b.slug).sort(), ["clerk", "scout"]);
  assert.equal((await S.readBot("scout")).name, "scout");
});

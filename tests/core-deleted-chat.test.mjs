// A chat of an OpenCode bot that is deleted (with Undo), removed or gone: which turns are ended at the
// service. An id that names no chat never means the Home Chat.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod, makeBot } from "./support/harness.mjs";
import { view } from "./ui-helpers.mjs";
import { ok, programs } from "./support/programs.mjs";

const follower = (chat, address, rights = "opencode:ask") => ({ address, state: "live", labels: { bot: "scout", chat, turn: "1", rights } });

async function world() {
  await view("view");
  await makeBot("scout", { first: false, agent: "opencode", session: "ses_home", permission: "ask", chats: [{ id: "c1", title: "Side", session: "ses_side", created: "2026-12-01T00:00:00" }] });
  const S = await mod("bots/store.js"), T = await mod("bots/trash.js");
  const [b] = await S.listBots();
  programs("opencode", "node");
  const ended = [], active = { ses_home: {}, ses_side: {} };
  fake.commands.opencode = (args) => {
    if (args[0] === "service") return ok("http://127.0.0.1:1");
    if (args[0] !== "api") return ok("2.0.16");
    const path = args[2], stopped = /session\/(\w+)\/interrupt/.exec(path);
    if (stopped) { ended.push(stopped[1]); delete active[stopped[1]]; return ok("{}"); }
    return ok(JSON.stringify({ data: path === "/api/session/active" ? active : /shell|permission|form/.test(path) ? [] : {} }));
  };
  fake.commands.hc = (args) => { if (args[0] === "kill") fake.terminals = fake.terminals.filter((t) => t.address !== args.at(-1)); return ok("{}"); };
  fake.terminals = [follower("home", "th"), follower("c1", "ts")];
  return { S, T, b, ended, read: () => S.readBot("scout") };
}
const addresses = () => fake.terminals.map((t) => t.address).sort();

test("a deleted side chat's time to undo is over: its own turn is ended, Home's goes on", async () => {
  const w = await world();
  await w.T.deleteChat(w.b, "c1", Date.now() - 10 * 60000);
  await w.T.sweep([await w.read()]);
  assert.deepEqual(w.ended, ["ses_side"]);
  assert.deepEqual(addresses(), ["th"]);
});

test("Undo pressed in time leaves both turns alone", async () => {
  const w = await world(), at = Date.now();
  await w.T.deleteChat(w.b, "c1", at);
  await w.T.restoreChat(await w.read(), { key: "c1", at });
  await w.T.sweep([await w.read()]);
  assert.deepEqual(w.ended, []);
  assert.deepEqual(addresses(), ["th", "ts"]);
});

test("a chat removed at once ends its own turn only", async () => {
  const w = await world();
  await w.S.removeChat(w.b, "c1");
  assert.deepEqual(w.ended, ["ses_side"]);
});

test("a bot deleted: every turn of it is ended; Undo leaves it idle, not working for ever", async () => {
  const w = await world(), at = Date.now();
  await w.T.deleteBot(w.b, at);
  assert.deepEqual(w.ended.sort(), ["ses_home", "ses_side"]);
  await w.T.restoreBot({ key: "scout", at });
  const b = await w.read();
  assert.deepEqual([w.S.statusOf(b, "home"), w.S.statusOf(b, "c1"), b.permission], [null, null, "ask"]);
});

test("a bot deleted while a deleted chat still waits for Undo: that turn is ended too", async () => {
  const w = await world();
  await w.T.deleteChat(w.b, "c1", Date.now());
  w.ended.length = 0;
  await w.T.deleteBot(await w.read(), Date.now());
  assert.deepEqual(w.ended.sort(), ["ses_home", "ses_side"]);
});

for (const act of ["stop", "interrupt"]) test(`${act} on a chat id that names nothing ends no turn`, async () => {
  const w = await world();
  await w.S[act](w.b, "c-gone");
  await w.S[act](w.b, "g-left");
  assert.deepEqual(w.ended, []);
});

test("Restart ends a stale follower of a chat that is gone without touching Home's turn", async () => {
  const w = await world();
  fake.terminals = [follower("c-gone", "tg", "opencode:full")];
  await w.S.restartStale(w.b);
  assert.deepEqual(w.ended, []);
  assert.deepEqual(addresses(), []);
});

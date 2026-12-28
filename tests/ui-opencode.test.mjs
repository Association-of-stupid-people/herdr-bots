// An OpenCode chat on screen: its turn runs in the service, so what it writes and what it asks come
// from the reader's files and the service's lists, not from its terminal.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fake, reset, mod, mount, walk, texts, fire, makeBot, idle } from "./support/harness.mjs";
import { ok, programs } from "./support/programs.mjs";
import { LAYOUT } from "./ui-helpers.mjs";

const SESSION = "ses_bot1";
const textOf = (el) => texts(el).join("\n");
const find = (el, start) => walk(el).find((e) => e.$calls.some(([n, a]) => n === "id" && String(a[0]).startsWith(start)));

/** An OpenCode bot with a turn under way, shown in the app. */
async function shown({ permissions = [] } = {}) {
  reset({ layout: LAYOUT });
  await makeBot("scout", { first: false, agent: "opencode", session: SESSION, permission: "ask" });
  const S = await mod("bots/store.js"), O = await mod("bots/opencode.js");
  const [b] = await S.listBots();
  programs("opencode", "node");
  let pending = permissions;
  const sent = [], exports = [];
  fake.commands.opencode = (args) => {
    if (args[0] === "session") { exports.push(args); return ok(JSON.stringify({ messages: [{ id: "msg_0", type: "user", text: "do it", time: { created: 1 } }] })); }
    if (args[0] !== "api") return ok("2.0.16");
    const [, method, path] = args;
    sent.push({ method, path });
    if (path.endsWith("/reply")) pending = [];
    return ok(JSON.stringify({ data: path.endsWith("/permission") ? pending : path.endsWith("/form") ? [] : { [SESSION]: {} } }));
  };
  fake.commands.hc = (args) => (args[0] === "kill" ? ok("{}") : ok("{}"));
  fake.terminals = [{ address: "t1", state: "live", labels: { bot: "scout", chat: "home", turn: "1", rights: "opencode:ask" } }];
  const dir = O.turnDir(b, "home");
  const put = (name, text) => { mkdirSync(dirname(`${dir}/${name}`), { recursive: true }); writeFileSync(`${dir}/${name}`, text); };
  let written = "";
  const wrote = (events) => {
    written += events.map(([type, data]) => `${JSON.stringify({ at: 1, type, data: { sessionID: SESSION, ...data } })}\n`).join("");
    put("events-1.jsonl", written);
    put("state.json", JSON.stringify({ status: "up", pid: 7, file: 1, beat: Date.now() }));
  };
  wrote([["session.execution.started", {}]]);
  fake.shared.set("bots.view", true); fake.shared.set("bots.shown", "scout"); fake.shared.set("bots.sidebar", "x");
  const { default: Bots } = await mod("bots/main.js");
  const { view: v, ...m } = await mount(Bots, { role: "view" });
  v.size = 1400;
  // The short timers of the view: quick, the stream (200 ms), the slow look, the bots' watch.
  const ticks = async (n = 4) => { for (let i = 0; i < n; i++) { for (const ms of [100, 200, 1500, 2000]) m.cx.tick(ms); await idle(); } };
  await ticks();
  return { ...m, v, S, b, sent, exports, wrote, ticks };
}

test("the reply is on screen while it is written", async () => {
  const w = await shown();
  w.wrote([["session.text.started", { assistantMessageID: "msg_1", ordinal: 0 }], ["session.text.delta", { assistantMessageID: "msg_1", ordinal: 0, delta: "Reading the notes now." }]]);
  await w.ticks();
  assert.match(textOf(w.draw()), /Reading the notes now\./);
});

test("with the stream open the conversation is read only when there is more of it", async () => {
  const w = await shown();
  await w.ticks(8);
  // (A read asked for is held back until a second after the last one: let it happen first.)
  await new Promise((r) => setTimeout(r, 1100));
  await w.ticks(4);
  const before = w.exports.length, asked = w.sent.length;
  await w.ticks(10);
  assert.equal(w.exports.length, before, "no export while nothing happens");
  assert.equal(w.sent.length, asked, "no program while nothing happens");
});

test("what it asks is a card above the box, answered there", async () => {
  const w = await shown({ permissions: [{ id: "per_1", sessionID: SESSION, action: "edit", resources: ["a.txt"], metadata: { files: [{ patch: "+hi" }] } }] });
  w.wrote([["permission.asked", { id: "per_1" }]]);
  await w.ticks();
  const el = w.draw(), card = find(el, "ask-card");
  assert.ok(card, textOf(el));
  assert.match(textOf(card), /Scout/);
  assert.ok(find(card, "ask-allow") && find(card, "ask-deny"));
  assert.equal(find(card, "ask-terminal"), undefined, "nothing to answer in a terminal");
  // (Deny: Allow waits until the card has been seen whole on screen.)
  fire(find(card, "ask-deny"), "on_click", { click_count: 1 }, w.cx);
  await w.ticks();
  assert.ok(w.sent.some((x) => x.path === `/api/session/${SESSION}/permission/per_1/reply`), JSON.stringify(w.sent.slice(-4)));
  assert.equal(find(w.draw(), "ask-card"), undefined);
});

test("its settings say that going back to the Default model takes a new chat", async () => {
  const w = await shown();
  w.v.tab("settings", w.cx);
  await w.ticks();
  assert.match(textOf(w.draw()), /Default takes effect in a new chat/);
});

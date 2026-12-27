// The bar that says terminals run with rights other than the bot's, and its Restart: what is at work
// is cut off by it, so that is asked about first, by name.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod, makeBot, idle, command } from "./support/harness.mjs";
import { byId, fire, texts } from "./support/gpui.mjs";
import { view } from "./ui-helpers.mjs";
import { ok } from "./support/programs.mjs";

const settle = async () => { for (let i = 0; i < 8; i++) await idle(); };
const send = async (c) => { assert.ok(fake.waiting.length, `no copy waits for ${c}`); for (const wake of fake.waiting.splice(0)) wake(c); await settle(); };
const asked = () => fake.log.openOverlay.filter((o) => o.props.role === "confirm").map((o) => o.props);
// Confirm runs the command, then says the dialog is gone; Cancel only says it is gone.
const yes = async () => { await send(asked().at(-1).command.name.replace(/^bots\./, "")); await send("back"); };
const chat = (status, rights) => ({ address: "t-chat", state: "live", status, labels: { bot: "scout", chat: "home", ...(rights ? { rights } : {}) } });
const worker = (status, rights) => ({ address: "t-work", state: "live", status, labels: { bot: "scout", worker: "1", ...(rights ? { rights } : {}) } });

async function shown(terminals) {
  const m = await view("view");
  await makeBot("scout", { first: false, permission: "edits" });
  const killed = [];
  fake.commands.hc = (a) => { if (a[0] === "kill") { killed.push(a.at(-1)); fake.terminals = fake.terminals.filter((t) => t.address !== a.at(-1)); } return ok("{}"); };
  fake.terminals = terminals;
  const S = await mod("bots/store.js");
  m.v.bots = await S.listBots(); m.v.sel = "scout"; m.v.chat = "home"; m.v.itemsBy.scout = []; m.v.workersBy.scout = []; m.v.purpose.scout = "";
  const press = async () => { fire(byId(m.draw(), "rights-restart"), "on_click", { stop_propagation() {} }, m.cx); await settle(); };
  const words = () => texts(m.draw()).join("\n");
  return { ...m, S, killed, press, words };
}

test("a chat at work is asked about first, by name; confirmed, it ends", async () => {
  const m = await shown([chat("working")]);
  await m.press();
  assert.deepEqual([m.killed, asked().length], [[], 1]);
  assert.equal(asked()[0].title, "Restart Scout’s terminals?");
  assert.match(asked()[0].detail, /^This ends Home Chat \(at work\)\./);
  await yes();
  assert.deepEqual(m.killed, ["t-chat"]);
});

test("a worker at work is asked about, and all that ends is named", async () => {
  const m = await shown([chat("idle", "claude:full"), worker("working", "claude:full")]);
  await m.press();
  assert.deepEqual([m.killed, asked().length], [[], 1]);
  assert.match(asked()[0].detail, /This ends Home Chat, worker 1 \(at work\)\./);
  await yes();
  assert.deepEqual(m.killed, ["t-chat", "t-work"]);
});

test("one that waits for an answer is at work too", async () => {
  const m = await shown([chat("blocked")]);
  await m.press();
  assert.deepEqual([m.killed, asked().length], [[], 1]);
});

test("nothing at work: restarted at once, nothing asked", async () => {
  const m = await shown([chat("idle"), worker("done")]);
  await m.press();
  assert.deepEqual([m.killed, asked()], [["t-chat", "t-work"], []]);
});

test("cancelled: nothing ends, and it is asked again the next time", async () => {
  const m = await shown([chat("working")]);
  await m.press();
  await send("back");
  assert.deepEqual(m.killed, []);
  await m.press();
  assert.deepEqual([m.killed, asked().length], [[], 2]);
});

test("something else got to work while the question was open: asked again, naming it", async () => {
  const m = await shown([chat("working"), worker("idle")]);
  await m.press();
  fake.terminals = [chat("working"), worker("working")];
  await yes();
  assert.deepEqual([m.killed, asked().length], [[], 2]);
  assert.match(asked()[1].detail, /worker 1 \(at work\)/);
  await yes();
  assert.deepEqual(m.killed, ["t-chat", "t-work"]);
});

test("the work ended while the question was open: confirmed, the terminals restart", async () => {
  const m = await shown([chat("working")]);
  await m.press();
  fake.terminals = [chat("idle")];
  await yes();
  assert.deepEqual([m.killed, asked().length], [["t-chat"], 1]);
});

test("a terminal that says no rights was started before the update; one with other rights runs with them", async () => {
  const before = /A terminal of Scout was started before the update\./, other = /A terminal of Scout still runs with other rights than it has now\./;
  let m = await shown([chat("idle")]);
  assert.match(m.words(), before);
  assert.doesNotMatch(m.words(), /other rights/);
  m = await shown([chat("idle", "claude:full")]);
  assert.match(m.words(), other);
  assert.doesNotMatch(m.words(), /before the update/);
  m = await shown([chat("idle"), worker("idle", "claude:full")]);
  assert.match(m.words(), before);
  assert.match(m.words(), other);
  m = await shown([chat("idle"), worker("idle")]);
  assert.match(m.words(), /2 terminals of Scout were started before the update\./);
});

test("the notice over the chat has a ground and a line of its own, so nothing slides by under its button", async () => {
  const { draw } = await shown([chat("idle")]);
  const bar = byId(draw(), "rights-old");
  for (const name of ["bg", "border_b", "border_color"]) assert.ok(bar.$calls.some(([n]) => n === name), name);
});

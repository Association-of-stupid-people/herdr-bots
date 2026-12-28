// A turn's steps in the chat are cards (chatsteps.js): one line each while the turn runs, runs of
// finished ones once it is over, and each opens to its command and output.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, fire, byId, walk } from "./support/harness.mjs";
import { term, idle } from "./ui-helpers.mjs";
import { said, line, shown, textOf, times, live, sessionReads } from "./ui-stream-helpers.mjs";

const at = "2026-01-01T10:00:01Z";
const call = (n, command = `echo step ${n}`) => JSON.stringify({ type: "assistant", uuid: `u${n}`, timestamp: at, message: { content: [{ type: "tool_use", id: `call${n}`, name: "Bash", input: { command } }] } });
const result = (n, out) => JSON.stringify({ type: "user", uuid: `r${n}`, timestamp: at, message: { content: [{ type: "tool_result", tool_use_id: `call${n}`, content: out }] } });
const cards = (el) => walk(el).filter((e) => e.$calls.some(([name, args]) => name === "id" && /^step-/.test(args[0])));

async function working(t, slug) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const m = await shown(slug);
  const lines = said.get(`s-${slug}`);
  for (let n = 1; n <= 3; n++) lines.push(call(n), result(n, `OUT-${n}`));
  await live(t, m, 3000);
  return { ...m, lines };
}
const press = async (m, id) => { fire(byId(m.draw(), id), "on_click", {}, m.cx); await idle(); };

test("each step of a running turn is a card of its own, and opens to its output", async (t) => {
  const m = await working(t, "cara");
  assert.equal(cards(m.draw()).length, 3, textOf(m.draw()));
  assert.equal(times(m.draw(), "OUT-2"), 0);
  m.v.at.checking = false;
  await press(m, "step-u2-0");
  assert.equal(times(m.draw(), "OUT-2"), 1);
  assert.equal(m.v.at.checking, true, "the view's height changed under its reader: it looks again where they are");
});

test("the cards of its steps start no program of their own", async (t) => {
  const m = await working(t, "nell");
  const own = () => fake.log.exec.filter((x) => x.args.some((a) => String(a).includes("s-nell.jsonl"))).length;
  const before = own(), reads = sessionReads();
  m.lines.push(call(4), result(4, "OUT-4"));
  await live(t, m, 3000);
  assert.equal(cards(m.draw()).length, 4, textOf(m.draw()));
  assert.equal(own() - before, sessionReads() - reads, "each program that reads the session is the conversation's read");
});

test("a finished turn that is opened says what succeeded in one run, which opens to the steps", async (t) => {
  const m = await working(t, "rita");
  m.lines.push(line("rita-end", "assistant", "ALL-DONE"));
  fake.terminals = [term("rita", "idle", { chat: "home" })];
  await live(t, m, 4000);
  assert.equal(cards(m.draw()).length, 0, "folded");
  await press(m, "turn-rita-1");
  assert.equal(cards(m.draw()).length, 1, textOf(m.draw()));
  assert.match(textOf(m.draw()), /[Rr]an 3 commands/);
  await press(m, cards(m.draw())[0].$calls.find(([n]) => n === "id")[1][0]);
  assert.equal(cards(m.draw()).length, 4);
});

test("what only the session's cards know, a failure and an edit, is on its step", async (t) => {
  const m = await working(t, "fern");
  m.lines.push(call(4, "false"), JSON.stringify({ type: "user", uuid: "r4", timestamp: at, message: { content: [{ type: "tool_result", tool_use_id: "call4", is_error: true, content: "Exit code 1" }] } }));
  await live(t, m, 3000);
  assert.match(textOf(m.draw()), /exit 1|Failed/);
});

test("a step read while the agent seemed idle runs again when its status says it works", async (t) => {
  const m = await working(t, "olga");
  fake.terminals = [term("olga", "idle", { chat: "home" })];
  m.lines.push(call(4));
  await live(t, m, 4000);
  await press(m, "turn-olga-1");
  assert.match(textOf(m.draw()), /Stopped: /);
  // Nothing more is written: only the status changes.
  fake.terminals = [term("olga", "working", { chat: "home" })];
  await live(t, m, 4000);
  assert.doesNotMatch(textOf(m.draw()), /Stopped: /);
  assert.match(textOf(m.draw()), /Running /);
});

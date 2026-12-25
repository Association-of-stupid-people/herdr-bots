// What a bot asks, as the card docked above the message box: in its chat and in a room, answered
// through Claude Code's own hook (run for real), and gone once nothing waits.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod, mount, walk, texts, fire } from "./support/harness.mjs";
import { world, asked, bash, within } from "./support/asks.mjs";

import { idle } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();
const textOf = (el) => texts(el).join("\n");
const card = (el) => walk(el).find((e) => e.$calls.some(([n, a]) => n === "id" && a[0] === "ask-card"));
const button = (el, start) => walk(el).find((e) => e.$calls.some(([n, a]) => n === "id" && String(a[0]).startsWith(start)));

async function opened() {
  fake.shared.set("bots.view", true); fake.shared.set("bots.shown", "scout"); fake.shared.set("bots.sidebar", "x");
  const { default: Bots } = await mod("bots/main.js");
  const { view: v, ...rest } = await mount(Bots, { role: "view" });
  const m = { v, ...rest };
  m.v.size = 1400;
  return m;
}
const ticks = async (m, n = 3) => { for (let i = 0; i < n; i++) { m.cx.tick(1500); await idle(); } };

test("a permission is asked above the message box and answered there; then the card goes", async () => {
  const w = await world();
  const t = w.add("t1", { msg: "approve Bash: touch a" });
  const h = await asked(w, "Bash", bash("touch a", "Make a file"));
  const m = await opened();
  await ticks(m);
  let el = m.draw();
  assert.match(textOf(card(el) ?? {}), /Scout asks for permission · Bash/);
  assert.match(textOf(card(el)), /touch a/);
  assert.ok(button(el, "ask-allow") && button(el, "ask-deny"));
  fire(button(el, "ask-deny"), "on_click", { click_count: 1 }, m.cx);
  assert.equal(await within(h), true);
  assert.equal((await h.done).behavior, "deny");
  t.status = "working"; fake.terminals = fake.terminals.map((x) => ({ ...x, status: "working" }));
  await ticks(m);
  assert.equal(card(m.draw()), undefined);
  assert.deepEqual(w.pressed, [], "no key is typed into the terminal");
});

test("a blocked terminal that says nothing hc knows still gets a card with its terminal", async () => {
  const w = await world();
  w.add("t1", { kind: "", msg: "" });
  const m = await opened();
  await ticks(m);
  const el = m.draw();
  assert.match(textOf(card(el) ?? {}), /Scout/);
  assert.ok(button(el, "ask-terminal"));
});

test("a member of a room asks above the room's message box", async () => {
  const w = await world();
  const { makeBot } = await import("./support/harness.mjs");
  await makeBot("clerk", { first: false });
  const S = await mod("bots/store.js"), G = await mod("bots/groups.js");
  const bots = await S.listBots();
  const g = await G.createGroup("Crew", bots);
  const chat = G.roomChat(g);
  await S.joinRoom(bots.find((b) => b.slug === "scout"), chat, g.name);
  w.add("t9", { chat, msg: "approve Bash: ls" });
  const P = await mod("bots/permits.js");
  const settings = await P.withPermits({ hooks: {} }, "sh", w.b, chat);
  const h = await asked({ ...w, hook: settings.hooks.PermissionRequest[0].hooks[0] }, "Bash", bash("ls"));
  const m = await opened();
  m.v.openGroup(g.id, m.cx);
  await idle();
  await ticks(m, 4);
  let el = m.draw();
  assert.match(textOf(card(el) ?? {}), /Scout asks for permission · Bash/, textOf(el));
  fire(button(el, "ask-deny"), "on_click", { click_count: 1 }, m.cx);
  assert.equal(await within(h), true);
  assert.equal((await h.done).behavior, "deny");
});

test("the sidebar says a question is a question, not that it wants an approval", async () => {
  const w = await world();
  const t = w.add("t1", { kind: "question", msg: "Which port?" });
  const { default: Bots } = await mod("bots/main.js");
  const { view: v, cx } = await mount(Bots, { role: "sidebar", block: "bots" });
  await idle();
  const side = await mod("bots/side.js"), b = v.bots.find((x) => x.slug === "scout");
  let looked = 0;
  const hc = fake.commands.hc;
  fake.commands.hc = (args, options) => { if (args[0] === "get") looked++; return hc(args, options); };
  const look = async () => { cx.tick(500); await idle(); };
  await look();
  assert.equal(side.lineOf(v, b)[0], "Has a question");
  // Asked once as it blocks, not on every look.
  const asked = looked, drawn = cx.notified;
  await look(); await look();
  assert.deepEqual([looked - asked, cx.notified - drawn], [0, 0]);
  // Answered, then blocked on something else.
  fake.terminals = fake.terminals.map((x) => ({ ...x, status: "working" }));
  await look();
  t.kind = "permission";
  fake.terminals = fake.terminals.map((x) => ({ ...x, status: "blocked" }));
  await look();
  assert.equal(side.lineOf(v, b)[0], "Wants your approval");
});

test("a room says the same of a member that asks a question", async () => {
  const w = await world();
  const { makeBot } = await import("./support/harness.mjs");
  await makeBot("clerk", { first: false });
  const S = await mod("bots/store.js"), G = await mod("bots/groups.js");
  const bots = await S.listBots();
  const g = await G.createGroup("Crew", bots);
  const chat = G.roomChat(g);
  await S.joinRoom(bots.find((b) => b.slug === "scout"), chat, g.name);
  await G.post(g, "@Scout go", bots);
  w.add("t9", { chat, kind: "question", msg: "Which port?" });
  const m = await opened();
  m.v.openGroup(g.id, m.cx);
  await idle();
  await ticks(m, 4);
  assert.match(textOf(m.draw()), /Needs you: it has a question/);
  assert.doesNotMatch(textOf(m.draw()), /waits for your approval/);
});

const PORT = { questions: [{ question: "Which port?", header: "Port", multiSelect: false, options: [{ label: "80", description: "" }, { label: "8080", description: "" }] },
  { question: "Which host?", header: "Host", multiSelect: false, options: [{ label: "local", description: "" }, { label: "public", description: "" }] }] };

for (const to of ["another chat of the bot", "a room", "another bot"]) test(`a half given answer stays with its question across a look at ${to}`, async () => {
  const w = await world();
  const { makeBot } = await import("./support/harness.mjs");
  await makeBot("clerk", { first: false });
  const S = await mod("bots/store.js"), G = await mod("bots/groups.js");
  const side = await S.addChat((await S.listBots()).find((b) => b.slug === "scout"), "Side");
  const g = await G.createGroup("Crew", await S.listBots());
  w.add("t1", { kind: "question", msg: "answer: Which port?" });
  await asked(w, "AskUserQuestion", PORT);
  const m = await opened();
  await ticks(m);
  const sent = () => textOf(button(m.draw(), "ask-send"));
  fire(button(m.draw(), "ask-opt-1"), "on_click", {}, m.cx);
  const field = m.v.asking.words[1];
  field.set_value("use 9090 on staging"); field.fire("change", {}, m.cx);
  const before = sent();
  if (to === "a room") m.v.openGroup(g.id, m.cx);
  else if (to === "another bot") m.v.pick("clerk", m.cx);
  else m.v.selectChat(side, m.cx);
  await idle(); m.draw(); await ticks(m); m.draw();
  m.v.pick("scout", m.cx, "home"); await idle(); await ticks(m);
  assert.match(textOf(card(m.draw())), /Which port/);
  assert.deepEqual([m.v.asking.words[1].value(), sent(), m.v.msg.value()], ["use 9090 on staging", before, ""]);
  // Answered in its terminal while another chat is looked at: the card keeps the words and says so.
  m.v.selectChat(side, m.cx); await idle();
  fake.terminals = fake.terminals.map((x) => ({ ...x, status: "working" }));
  await ticks(m);
  m.v.selectChat("home", m.cx); await idle(); await ticks(m);
  const gone = textOf(card(m.draw()));
  assert.match(gone, /answered|no longer|not waiting/i);
  assert.equal(m.v.asking.words[1].value(), "use 9090 on staging");
  assert.equal(button(m.draw(), "ask-send"), undefined);
});

test("No, exit to a folder gives back only what was on its way to that terminal's chat", async () => {
  const w = await world();
  const { makeBot } = await import("./support/harness.mjs");
  await makeBot("clerk", { first: false });
  const S = await mod("bots/store.js"), G = await mod("bots/groups.js");
  const g = await G.createGroup("Crew", await S.listBots());
  w.add("t1", { status: "starting" });
  w.add("t9", { chat: G.roomChat(g), status: "starting" });
  const m = await opened();
  await ticks(m);
  const onItsWay = () => [{ text: "on its way to Home", at: Date.now(), sent: Date.now(), seen: new Set() }];
  // From a room, about the member's terminal there.
  m.v.pending = onItsWay();
  m.v.openGroup(g.id, m.cx); await idle();
  m.v.answerTrust("t9", false, m.cx); await idle(); await idle();
  m.v.pick("scout", m.cx, "home"); await idle();
  assert.deepEqual([m.v.msg.value(), m.v.pending.length], ["", 1]);
  // About the chat's own terminal: its words come back to its box.
  m.v.answerTrust("t1", false, m.cx); await idle(); await idle();
  assert.deepEqual([m.v.msg.value(), m.v.pending.length], ["on its way to Home", 0]);
});

test("the Home panel says a question is a question and a plan a plan", async () => {
  const w = await world();
  w.add("t1", { kind: "question", msg: "answer: Which port? (80 · 8080)" });
  w.add("t2", { labels: { worker: "1" }, msg: "approve plan" });
  w.add("t3", { labels: { run: "r1" }, msg: "approve Bash: ls" });
  const m = await opened();
  await ticks(m, 6);
  const said = textOf(m.draw());
  for (const line of ["Scout has a question (see the chat)", "Worker #1 has a plan (see the chat)", "An automation run asks for permission (see the chat)"]) {
    assert.equal(said.split(line).length, 2, `${line}\n${said}`);
  }
});

// A confirmation and the card of what a bot asks are both of the bot view, and each keeps its own
// state; and one step of a look that breaks leaves the others to run, and says so in the log.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod, mount, walk, command, makeBot } from "./support/harness.mjs";
import { world, asked, bash } from "./support/asks.mjs";
import { idle } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();
const card = (el) => walk(el).find((e) => e.$calls.some(([n, a]) => n === "id" && a[0] === "ask-card"));

async function opened() {
  fake.shared.set("bots.view", true); fake.shared.set("bots.shown", "scout"); fake.shared.set("bots.sidebar", "x");
  const { default: Bots } = await mod("bots/main.js");
  const { view: v, ...rest } = await mount(Bots, { role: "view" });
  const m = { v, ...rest };
  m.v.size = 1400;
  return m;
}
const ticks = async (m, n = 3) => { for (let i = 0; i < n; i++) { m.cx.tick(1500); await idle(); } };
const askOne = async (w) => { w.add("t1", { msg: "approve Bash: touch a" }); await asked(w, "Bash", bash("touch a", "Make a file")); };
const counted = (v, name) => { const n = { n: 0 }, was = v[name]; v[name] = function (...a) { n.n++; return was.apply(this, a); }; return n; };
/** What `run` logs, one string a line. */
async function logged(run) {
  const lines = [], was = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try { await run(); } finally { console.log = was; }
  return lines;
}
const bot = (m) => m.v.bots.find((x) => x.slug === "scout");

for (const end of ["cancelled", "confirmed"]) test(`a question is still asked, and the chat still read, after a confirmation was ${end}`, async () => {
  const w = await world(), m = await opened(); await ticks(m); m.draw();
  m.v.confirm(bot(m), "Lower the mode?", "Its workers end.", "loweryes", "ask"); // Settings > Permission > a stricter mode
  if (end === "confirmed") { command(fake.log.openOverlay.at(-1).props.command.name.replace(/^bots\./, "")); await idle(); }
  const reads = counted(m.v, "loadChat");
  await askOne(w);
  await ticks(m, 4);
  assert.ok(card(m.draw()));
  assert.ok(reads.n > 0);
});

test("the same with no confirmation before it (control)", async () => {
  const w = await world(), m = await opened(); await ticks(m); m.draw();
  await askOne(w);
  await ticks(m, 4);
  assert.ok(card(m.draw()));
});

test("the 1.5 s look goes on while a turn runs, after a cancelled confirmation", async () => {
  const w = await world(), m = await opened(); await ticks(m); m.draw();
  m.v.confirm(bot(m), "Lower the mode?", "Its workers end.", "loweryes", "ask");
  w.add("t1", { msg: "" }); fake.terminals = fake.terminals.map((x) => ({ ...x, status: "working" }));
  const reads = counted(m.v, "loadChat"), settled = counted(m.v, "settleSent");
  await ticks(m, 4);
  assert.ok(reads.n > 0 && settled.n > 0, `${reads.n} reads, ${settled.n} looks at what was sent`);
});

// ---- a step that breaks ----

for (const broken of ["readQueue", "readMeter", "readDock", "askKinds", "settleSent"]) test(`a look whose ${broken} throws still does the rest, and logs it once`, async () => {
  const w = await world(), m = await opened(); await ticks(m); m.draw();
  w.add("t1", { msg: "" }); fake.terminals = fake.terminals.map((x) => ({ ...x, status: "working" }));
  m.v.followed = false;
  const rest = ["readQueue", "readMeter", "readDock", "askKinds", "settleSent", "loadChat"].filter((x) => x !== broken).map((x) => [x, counted(m.v, x)]);
  const was = m.v[broken];
  m.v[broken] = () => { throw new TypeError(`no ${broken} today`); };
  const lines = await logged(() => ticks(m, 3));
  for (const [name, n] of rest) assert.ok(n.n > 0, `${name} still runs`);
  assert.equal(lines.filter((l) => l.includes(`no ${broken} today`)).length, 1, lines.join("\n"));
  m.v[broken] = was; await ticks(m, 1);
  m.v[broken] = () => { throw new TypeError(`no ${broken} today`); };
  assert.equal((await logged(() => ticks(m, 1))).length, 1, "broken again after it worked: said again");
});

test("the mark beside a bot stays while its screens can't be told", async () => {
  const w = await world(), m = await opened(); await ticks(m); m.draw();
  w.add("t1", { msg: "" }); fake.terminals = fake.terminals.map((x) => ({ ...x, status: "starting" }));
  fake.shared.set("bots.ask", { slug: "scout", n: 1 }); m.v.asks = {};
  m.v.readScreens = () => { throw new TypeError("no terminals today"); };
  await logged(() => ticks(m, 1));
  assert.deepEqual(fake.shared.get("bots.ask"), { slug: "scout", n: 1 });
});

test("a room's look whose card throws still moves the room's turns, and logs it", async () => {
  const w = await world();
  await makeBot("clerk", { name: "Clerk", first: false });
  const m = await opened(); await ticks(m); m.draw();
  const G = await mod("bots/groups.js");
  const g = await G.createGroup("Pair", m.v.bots);
  await m.v.reload(m.cx); m.v.openGroup(g.id, m.cx); await idle();
  const loads = counted(m.v, "loadRoom");
  m.v.readDock = () => { throw new TypeError("no card today"); };
  const lines = await logged(() => ticks(m, 2));
  assert.ok(loads.n > 0);
  assert.equal(lines.filter((l) => l.includes("no card today")).length, 1, lines.join("\n"));
});

test("the quick look: a broken answer of a dialog keeps no pick from the sidebar waiting", async () => {
  const w = await world(), m = await opened(); await ticks(m); m.draw();
  m.v.takeAnswer = () => { throw new TypeError("no answer today"); };
  const follows = counted(m.v, "followFile");
  const lines = await logged(async () => { m.cx.tick(100); m.cx.tick(100); await idle(); });
  assert.ok(follows.n > 0);
  assert.equal(lines.filter((l) => l.includes("no answer today")).length, 1, lines.join("\n"));
});

// ---- the other field two things wrote ----

test("an error is still said after a line that told what was done", async () => {
  await world(); const m = await opened(); await ticks(m);
  m.v.tell("Exported to ~/scout.zip", m.cx);
  m.v.failed("That didn't work: ", new Error("disk full"), m.cx);
  assert.equal(m.v.note, "That didn't work: disk full");
  m.v.say("one"); m.v.say("one");
  assert.equal(m.v.said, "Exported to ~/scout.zip");
});

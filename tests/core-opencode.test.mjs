// opencode.js: an OpenCode turn runs in its service. A message is posted to it, one program follows the
// turn (reader.cjs, or "opencode api …/wait" without Node.js), and its asks are answered once each.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fake, mod, makeBot } from "./support/harness.mjs";
import { view } from "./ui-helpers.mjs";
import { ok, no, programs } from "./support/programs.mjs";

const SESSION = "ses_bot1";

/** A bot on OpenCode. `answers(method, path, data)` is what its api says; `sent` what was asked of it. */
async function world({ node = true, model = "", answers = () => undefined } = {}) {
  await view("view");
  await makeBot("scout", { first: false, agent: "opencode", session: SESSION, permission: "ask" });
  const S = await mod("bots/store.js"), O = await mod("bots/opencode.js");
  const [b] = await S.listBots();
  if (model) b.model = model;
  const sent = [], runs = [];
  programs("opencode", ...(node ? ["node"] : []));
  if (!node) fake.commands["where.exe"] = ((was) => (args) => (args[0] === "node" ? no() : was(args)))(fake.commands["where.exe"]);
  fake.commands.opencode = (args) => {
    if (args[0] !== "api") return ok("2.0.16");
    const [, method, path] = args, data = args.includes("--data") ? JSON.parse(args[args.indexOf("--data") + 1]) : undefined;
    sent.push({ method, path, data });
    return answers(method, path, data) ?? ok(JSON.stringify({ data: path.endsWith("/permission") || path.endsWith("/form") ? [] : {} }));
  };
  fake.commands.hc = (args) => {
    if (args[0] === "run") {
      const labels = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === "--label" ? [a.split("=")] : [])));
      const address = `t${runs.push({ argv: args.slice(args.indexOf("--") + 1), labels })}`;
      fake.terminals = [...fake.terminals, { address, state: "live", status: "working", labels }];
      return ok(JSON.stringify({ address }));
    }
    return ok("{}");
  };
  const dir = O.turnDir(b, "home");
  const put = (name, text) => { mkdirSync(dirname(`${dir}/${name}`), { recursive: true }); writeFileSync(`${dir}/${name}`, text); };
  const state = () => JSON.parse(readFileSync(`${dir}/state.json`, "utf8"));
  const lines = [];
  /** As the reader writes: its state, and events added to file `n`. */
  const wrote = (events, { n = 1, status = "up", pid = 100, ...more } = {}) => {
    lines[n] = (lines[n] ?? "") + events.map(([type, data]) => `${JSON.stringify({ at: 1, type, data: { sessionID: SESSION, ...data } })}\n`).join("");
    put(`events-${n}.jsonl`, lines[n]);
    put("state.json", JSON.stringify({ status, pid, file: n, beat: Date.now(), ...more }));
  };
  return { S, O, b, sent, runs, dir, put, state, wrote };
}
const did = (sent) => sent.map((x) => `${x.method} ${x.path}`);
const text = (delta, ordinal = 0) => ["session.text.delta", { assistantMessageID: "msg_1", ordinal, delta }];
const started = (ordinal = 0) => ["session.text.started", { assistantMessageID: "msg_1", ordinal }];

test("a message is posted to the service, the bot's model first", async () => {
  const { O, b, sent } = await world({ model: "openrouter/qwen/qwen3#high" });
  await O.post(b, "home", "hello");
  assert.deepEqual(sent, [
    { method: "post", path: `/api/session/${SESSION}/model`, data: { model: { providerID: "openrouter", id: "qwen/qwen3", variant: "high" } } },
    { method: "post", path: `/api/session/${SESSION}/prompt`, data: { text: "hello" } },
  ]);
});

test("when the model isn't taken, the message isn't sent", async () => {
  const { O, b, sent } = await world({ model: "a/b", answers: (m, path) => (path.endsWith("/model") ? no("model not found") : undefined) });
  await assert.rejects(O.post(b, "home", "hello"), /model.*not sent|not sent.*model/is);
  assert.ok(!did(sent).some((x) => x.endsWith("/prompt")));
});

test("one program follows the turn: the reader, started with no secret and labelled with the chat and its rights", async () => {
  const { O, b, runs, dir } = await world();
  await O.follow(b, "home");
  assert.equal(runs.length, 1);
  const argv = runs[0].argv.join(" ");
  assert.match(argv, /mods[\\/]bots[\\/]reader\.cjs/);
  assert.ok(argv.includes(dir), argv);
  assert.deepEqual([runs[0].labels.bot, runs[0].labels.chat, runs[0].labels.rights, runs[0].labels.turn], ["scout", "home", "opencode:ask", "1"]);
  const config = JSON.parse(readFileSync(`${dir}/config.json`, "utf8"));
  assert.deepEqual([config.session, config.cwd, config.opencode.length], [SESSION, b.home, 1]);
  assert.ok(existsSync(`${dir}/alive`));
});

test("without Node.js the turn is waited for by OpenCode's own command", async () => {
  const { O, b, runs } = await world({ node: false });
  await O.follow(b, "home");
  assert.ok(runs[0].argv.join(" ").includes(`api post /api/experimental/session/${SESSION}/wait`), runs[0].argv.join(" "));
});

test("text is shown as it arrives; one whose beginning was missed says so, and is whole at its end", async () => {
  const { O, b, wrote } = await world();
  wrote([text("tail", 0), started(1), text("Hel", 1)]);
  let now = await O.read(b, "home");
  assert.deepEqual(O.partial(b, "home").map((x) => [x.id, x.text, x.done]), [["msg_1-0", "…tail", false], ["msg_1-1", "Hel", false]]);
  assert.equal(now.streaming, true);
  const items = now.items;
  wrote([text("lo", 1)]);
  now = await O.read(b, "home");
  assert.equal(O.partial(b, "home")[1].text, "Hello");
  assert.equal(now.items, items, "a delta asks for no read of the conversation");
  wrote([["session.text.ended", { assistantMessageID: "msg_1", ordinal: 1, text: "Hello there" }]]);
  now = await O.read(b, "home");
  assert.ok(now.items > items);
  assert.equal(O.partial(b, "home", [])[1].text, "Hello there");
  wrote([["session.text.ended", { assistantMessageID: "msg_1", ordinal: 0, text: "a whole tail" }]]);
  await O.read(b, "home");
  assert.equal(O.partial(b, "home", [])[0].text, "a whole tail");
  // once the conversation has it, it is not drawn twice
  assert.deepEqual(O.partial(b, "home", [{ id: "msg_1-0", kind: "text", text: "lost part" }, { id: "msg_1-1", kind: "text", text: "Hello there" }]), []);
});

test("tools, asks and the end each say what to read again; a gap and a new reader read it all", async () => {
  const { O, b, wrote } = await world();
  wrote([["session.execution.started", {}]]);
  const a = await O.read(b, "home");
  wrote([["session.tool.called", {}], ["permission.asked", { id: "per_1" }]]);
  const c = await O.read(b, "home");
  assert.ok(c.items > a.items && c.asks > a.asks);
  wrote([started(), text("half")]);
  await O.read(b, "home");
  wrote([["reader.gap", {}]]);
  const d = await O.read(b, "home");
  assert.ok(d.items > c.items && d.asks > c.asks);
  assert.deepEqual(O.partial(b, "home"), []);
  wrote([started(), text("new")], { n: 2, pid: 101 });
  await O.read(b, "home");
  assert.equal(O.partial(b, "home")[0].text, "new");
  wrote([], { n: 2, pid: 101, status: "ended", reason: "turn" });
  const e = await O.read(b, "home");
  assert.equal(e.over, true);
  assert.equal((await O.read(b, "home")).items, e.items, "said once");
});

const EDIT = { id: "per_1", sessionID: SESSION, action: "edit", resources: ["notes.md"], save: ["*"], metadata: { files: [{ file: "notes.md", patch: "@@ -1 +1 @@\n-old\n+new\n" }] } };
const asking = (permissions, forms = []) => (method, path) => (path.endsWith("/permission") ? ok(JSON.stringify({ data: permissions })) : path.endsWith("/form") ? ok(JSON.stringify({ data: forms })) : undefined);

test("a permission is a card with the change in it: once or not at all, never always", async () => {
  const { O, b, sent } = await world({ answers: asking([EDIT]) });
  const [ask] = await O.asks(b, "home");
  assert.deepEqual([ask.kind, ask.how, ask.title, ask.chat, ask.bot, ask.cut], ["permission", "opencode", "Edit a file", "home", "scout", false]);
  const shown = ask.blocks.map((x) => x.text).join("\n");
  assert.match(shown, /notes\.md[\s\S]*-old[\s\S]*\+new/);
  assert.deepEqual(ask.options.map((o) => [o.label, o.does, o.scope]), [["Allow once", "allow", "once"], ["Deny", "deny", "no"]]);
  sent.length = 0;
  const A = await mod("bots/asks.js");
  assert.deepEqual(await O.answer(b, ask, { option: ask.options[0].key, on: A.requestKey(ask) }), { ok: true });
  assert.deepEqual(sent, [{ method: "post", path: `/api/session/${SESSION}/permission/per_1/reply`, data: { decision: "once" } }]);
  sent.length = 0;
  await O.answer(b, ask, { option: ask.options[1].key, text: "not that file" });
  assert.deepEqual(sent[0].data, { decision: "reject", message: "not that file" });
});

test("an answer does what its button says, or nothing", async () => {
  const { O, b, sent } = await world({ answers: (m, path) => (path.endsWith("/reply") ? no('{"_tag":"PermissionNotFoundError"} HTTP 404') : asking([EDIT])(m, path)) });
  const [ask] = await O.asks(b, "home");
  sent.length = 0;
  assert.deepEqual(await O.answer(b, ask, { option: ask.options[0].key, on: "another@ask" }), { ok: false, stale: true });
  assert.deepEqual(await O.answer(b, ask, { option: "allow" }), { ok: false, stale: true });
  assert.equal(sent.length, 0);
  assert.deepEqual(await O.answer(b, ask, { option: ask.options[0].key }), { ok: false, stale: true }, "it no longer waits");
});

test("what is cut on the card is allowed only by someone given the whole of it", async () => {
  const long = { ...EDIT, metadata: { files: [{ file: "notes.md", patch: Array.from({ length: 900 }, (_, i) => `+line ${i}`).join("\n") }] } };
  const { O, b, sent } = await world({ answers: asking([long]) });
  const [ask] = await O.asks(b, "home");
  assert.equal(ask.cut, true);
  sent.length = 0;
  assert.deepEqual(await O.answer(b, ask, { option: ask.options[0].key }), { ok: false, unread: true });
  assert.equal(sent.length, 0);
  const whole = O.fullOf(ask);
  assert.match(whole.blocks.map((x) => x.text).join("\n"), /\+line 450/);
  assert.deepEqual(await O.answer(b, ask, { option: ask.options[0].key, read: whole.read }), { ok: true });
});

test("any other permission shows everything it names", async () => {
  const fetch = { id: "per_2", sessionID: SESSION, action: "webfetch", resources: ["https://example.com/a"], metadata: { url: "https://example.com/a", format: "text" } };
  const { O, b } = await world({ answers: asking([fetch]) });
  const [ask] = await O.asks(b, "home");
  assert.equal(ask.title, "Fetch a web page");
  assert.match(ask.blocks.map((x) => x.text).join("\n"), /https:\/\/example\.com\/a[\s\S]*format: text/);
});

const FORM = { id: "frm_1", sessionID: SESSION, title: "Questions", fields: [{ key: "q0", title: "Pick", description: "Which one?", type: "string", custom: true,
  options: [{ value: "A", label: "A", description: "the first" }, { value: "B", label: "B" }] }] };

test("a question is a card, answered with an option, own words, or dismissed", async () => {
  const { O, b, sent } = await world({ answers: asking([], [FORM]) });
  const [ask] = await O.asks(b, "home");
  assert.deepEqual([ask.kind, ask.title, ask.question, ask.multi], ["question", "Pick", "Which one?", false]);
  assert.deepEqual(ask.options.map((o) => o.label), ["A", "B"]);
  sent.length = 0;
  await O.answer(b, ask, { option: ask.options[1].key });
  await O.answer(b, ask, { text: "neither" });
  await O.answer(b, ask, { dismiss: true });
  assert.deepEqual(sent, [
    { method: "post", path: `/api/session/${SESSION}/form/frm_1/reply`, data: { answer: { q0: "B" } } },
    { method: "post", path: `/api/session/${SESSION}/form/frm_1/reply`, data: { answer: { q0: "neither" } } },
    { method: "delete", path: `/api/session/${SESSION}/form/frm_1`, data: undefined },
  ]);
});

test("what OpenCode asks that can't be read is said, not shown as nothing", async () => {
  const { O, b } = await world({ answers: (m, path) => (path.endsWith("/permission") ? no("connection refused") : undefined) });
  await assert.rejects(O.asks(b, "home"), /asking/);
});

test("a turn that lost its follower gets one again while it runs, and is let go when it doesn't", async () => {
  let running = { [SESSION]: { type: "running" } };
  const { O, b, runs, state, wrote, sent } = await world({ answers: (m, path) => (path === "/api/session/active" ? ok(JSON.stringify({ data: running })) : undefined) });
  await O.tend(b, "home");
  assert.equal(sent.length, 0, "no turn, no look");
  wrote([], { status: "ended", reason: "app" });
  await O.tend(b, "home");
  assert.equal(runs.length, 1);
  await O.tend(b, "home");
  assert.equal(runs.length, 1, "it has one");
  fake.terminals = [];
  running = {};
  wrote([], { status: "up" });
  await O.tend(b, "home");
  assert.equal(runs.length, 1);
  assert.deepEqual([state().status, state().reason], ["ended", "turn"]);
  sent.length = 0;
  await O.tend(b, "home");
  assert.equal(sent.length, 0);
});

test("without a stream the chat is read every 1.5 s, slower while nothing changes", async (t) => {
  const { O, b } = await world();
  t.mock.timers.enable({ apis: ["Date"], now: 1000000 });
  assert.equal(O.due(b, "home"), true);
  O.looked(b, "home", true);
  t.mock.timers.tick(1400);
  assert.equal(O.due(b, "home"), false);
  t.mock.timers.tick(200);
  assert.equal(O.due(b, "home"), true);
  for (let i = 0; i < 4; i++) O.looked(b, "home", false);
  t.mock.timers.tick(5900);
  assert.equal(O.due(b, "home"), false);
  t.mock.timers.tick(200);
  assert.equal(O.due(b, "home"), true, "never longer than 6 s");
  O.looked(b, "home", true);
  t.mock.timers.tick(1600);
  assert.equal(O.due(b, "home"), true);
});

test("what was said before the stream was open is read when it opens, once", async () => {
  const { O, b, wrote } = await world();
  wrote([], { status: "connecting" });
  const a = await O.read(b, "home");
  assert.equal((await O.read(b, "home")).asks, a.asks);
  wrote([], { status: "up" });
  const c = await O.read(b, "home");
  assert.ok(c.asks > a.asks && c.items > a.items, JSON.stringify([a, c]));
  assert.equal((await O.read(b, "home")).asks, c.asks);
});

test("the last turn's follower, still there, is ended before the next one starts", async () => {
  const { O, b, runs } = await world();
  const killed = [], was = fake.commands.hc;
  fake.commands.hc = (args) => {
    if (args[0] !== "kill") return was(args);
    killed.push([args[1], runs.length]);
    fake.terminals = fake.terminals.filter((t) => t.address !== args[1]);
    return ok("{}");
  };
  await O.follow(b, "home");
  await O.follow(b, "home");
  assert.deepEqual(killed, [["t1", 1]]);
  assert.equal(runs.length, 2);
});

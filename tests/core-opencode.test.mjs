// opencode.js: an OpenCode turn runs in its service. A message is posted to it, one program follows the
// turn (reader.cjs, or "opencode api …/wait" without Node.js), and its asks are answered once each.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
    return answers(method, path, data) ?? ok(JSON.stringify({ data: path.endsWith("/permission") || path.endsWith("/form") || path.startsWith("/api/shell") ? [] : {} }));
  };
  fake.commands.hc = (args) => {
    if (args[0] === "run") {
      const labels = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === "--label" ? [a.split("=")] : [])));
      const address = `t${runs.push({ argv: args.slice(args.indexOf("--") + 1), labels })}`;
      fake.terminals = [...fake.terminals, { address, state: "live", status: "working", labels }];
      return ok(JSON.stringify({ address }));
    }
    if (args[0] === "kill") fake.terminals = fake.terminals.filter((t) => t.address !== args[1]);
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

test("a service the owner stopped is not asked: asking would start it", async () => {
  const { O, b, sent, wrote } = await world();
  const was = fake.commands.opencode;
  fake.commands.opencode = (args) => (args[0] === "service" ? ok("stopped\n") : was(args));
  wrote([], { status: "ended", reason: "service" });
  await O.tend(b, "home");
  assert.equal(sent.length, 0);
});

test("what a killed follower left of the chat goes when its turn is found over, and with the chat", async () => {
  const { O, b, dir, wrote } = await world({ answers: (m, path) => (path === "/api/session/active" ? ok('{"data":{}}') : undefined) });
  wrote([text("the chat's words")]);
  await O.tend(b, "home");
  assert.ok(!existsSync(`${dir}/events-1.jsonl`), "found over");
  wrote([text("more of them")]);
  await (await mod("bots/stream.js")).clear(b, "home");
  assert.ok(!existsSync(`${dir}/events-1.jsonl`), "cleared");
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

// ---- the chat runs on the service ----

/** What a send asks of the service before the message: where the folder is, and the person's own rules. */
const serving = (theirs = [], more = () => undefined) => {
  let home = null;
  return {
    at: (b) => { home = b.home; },
    answers: (method, path, data) => more(method, path, data)
      ?? (path.startsWith("/api/location") ? ok(JSON.stringify({ directory: home, project: { directory: home } }))
        : path.startsWith("/api/agent") ? ok(JSON.stringify({ data: [{ id: "build", permissions: theirs }] })) : undefined),
  };
};
async function chatting(options = {}, theirs, more) {
  const sv = serving(theirs, more), w = await world({ ...options, answers: sv.answers });
  sv.at(w.b);
  return w;
}
const prompts = (sent) => sent.filter((x) => x.path.endsWith("/prompt"));
const over = (w, chat = "home") => w.wrote([["session.execution.succeeded", {}]], { status: "ended", reason: "turn" });

test("a message goes to the service: the session's rules, then the prompt, then one follower", async () => {
  const w = await chatting();
  await w.S.send(w.b, "hello");
  const asked = did(w.sent);
  const rules = asked.indexOf(`patch /api/session/${SESSION}`), prompt = asked.indexOf(`post /api/session/${SESSION}/prompt`);
  assert.ok(rules >= 0 && prompt > rules, asked.join("\n"));
  assert.match(prompts(w.sent)[0].data.text, /hello/);
  assert.equal(w.runs.length, 1);
  assert.match(w.runs[0].argv.join(" "), /reader\.cjs/);
  assert.deepEqual(w.runs[0].labels, { bot: "scout", chat: "home", rights: "opencode:ask", turn: "1" });
  assert.equal(w.S.statusOf(w.b, "home"), "working");
});

test("while a turn runs the next message is refused; once it has ended it goes, and the old follower ends", async () => {
  const w = await chatting();
  await w.S.send(w.b, "one");
  w.wrote([["session.execution.started", {}]]);
  await assert.rejects(w.S.send(w.b, "two"), /still working/);
  over(w);
  await w.S.send(w.b, "two");
  assert.equal(prompts(w.sent).length, 2);
  assert.equal(fake.terminals.filter((t) => t.labels?.turn).length, 1);
});

test("a message that may have arrived is followed all the same", async () => {
  const w = await chatting({}, [], (m, path) => (path.endsWith("/prompt") ? { code: 124, stdout: "", stderr: "timed out" } : undefined));
  await assert.rejects(w.S.send(w.b, "hello"), (e) => e.unsure === true);
  assert.equal(w.runs.length, 1);
});

test("a message the service refuses is said, and nothing is left running", async () => {
  const w = await chatting({}, [], (m, path) => (path.endsWith("/prompt") ? no("no such session") : undefined));
  await assert.rejects(w.S.send(w.b, "hello"), /didn't take your message/);
  assert.equal(w.runs.length, 0);
});

const UNANSWERED_EDIT = { id: "per_1", sessionID: SESSION, action: "edit", resources: ["a.txt"], metadata: { files: [{ patch: "+hi" }] } };
const waiting = () => {
  let pending = [UNANSWERED_EDIT];
  const w = chatting({}, [], (method, path) => {
    if (path.endsWith("/permission")) return ok(JSON.stringify({ data: pending }));
    if (path.endsWith("/reply")) { pending = []; return ok("{}"); }
  });
  return w;
};

test("a chat that asks is blocked, with its card; answered, it works on", async () => {
  const w = await waiting(), A = await mod("bots/asks.js");
  await w.S.send(w.b, "hello");
  w.wrote([["permission.asked", { id: "per_1" }]]);
  await w.O.watch(w.b, "home");
  assert.equal(w.S.statusOf(w.b, "home"), "blocked");
  assert.equal(w.S.overall(w.b), "blocked");
  const cards = await A.readAsks(w.b);
  assert.deepEqual(cards.map((c) => [c.how, c.kind, c.chat, c.terminal]), [["opencode", "permission", "home", "t1"]]);
  assert.equal((await A.fullOfAsk(cards[0])).blocks.length > 0, true);
  const allow = cards[0].options.find((o) => o.does === "allow");
  assert.deepEqual(await A.answer(w.b, cards[0], { option: allow.key, on: A.requestKey(cards[0]) }), { ok: true });
  assert.deepEqual(w.sent.find((x) => x.path.endsWith("/reply")).data, { decision: "once" });
  assert.equal(w.S.statusOf(w.b, "home"), "working");
  assert.deepEqual(await A.readAsks(w.b), []);
});

test("a chat that has ended asks nothing, and costs no program to look at", async () => {
  const w = await waiting();
  await w.S.send(w.b, "hello");
  w.wrote([["permission.asked", { id: "per_1" }]]);
  await w.O.watch(w.b, "home");
  over(w);
  fake.terminals = [];
  const before = w.sent.length;
  await w.O.watch(w.b, "home");
  await w.O.watch(w.b, "home");
  assert.equal(w.sent.length, before);
  assert.equal(w.S.statusOf(w.b, "home"), null);
});

test("a chat with no turn ever is looked at without a program", async () => {
  const w = await chatting();
  await w.O.watch(w.b, "home");
  await w.O.watch(w.b, "home");
  assert.deepEqual(w.sent, []);
});

test("without Full it may ask a question; with Full it asks nothing and keeps the person's refusals", async () => {
  const H = await mod("bots/harness.js");
  const theirs = [{ action: "shell", resource: "rm *", effect: "deny" }, { action: "edit", resource: "*", effect: "ask" }];
  assert.deepEqual(H.opencodeRules("full", theirs), [{ action: "*", resource: "*", effect: "allow" }, theirs[0]]);
  for (const mode of ["ask", "edits"]) {
    const rules = H.opencodeRules(mode, []), of = (a) => rules.filter((r) => r.action === a).at(-1)?.effect;
    assert.deepEqual([of("question"), of("shell"), of("subagent"), of("execute")], ["allow", "deny", "deny", "deny"], mode);
    assert.ok(!/can’t ask/.test(H.modeWords("opencode", mode, "OpenCode")), mode);
  }
});

test("while OpenCode can't be asked about a turn that lost its follower, it is asked only now and then", async (t) => {
  const w = await chatting({}, [], (m, path) => (path === "/api/session/active" ? no("service unreachable") : undefined));
  await w.S.send(w.b, "hello");
  w.wrote([["session.execution.started", {}]]);
  fake.terminals = [];
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const before = w.sent.length;
  for (let i = 0; i < 15; i++, now += 2000) await w.O.watch(w.b, "home");
  assert.ok(w.sent.length - before <= 3, `${w.sent.length - before} programs in 30 s`);
});

// ---- what review12 found: the service says whether a turn runs, not its follower ----

test("a turn whose follower is gone is still working until the service says it isn't", async () => {
  let running = { [SESSION]: { type: "running" } };
  const w = await chatting({}, [], (m, path) => (path === "/api/session/active" ? ok(JSON.stringify({ data: running })) : undefined));
  await w.S.send(w.b, "one");
  w.wrote([["session.execution.started", {}]]);
  fake.terminals = [];
  assert.equal(w.S.statusOf(w.b, "home"), "working", "before anything looks again");
  await assert.rejects(w.S.send(w.b, "two"), /still working/);
  assert.equal(prompts(w.sent).length, 1);
  assert.equal(fake.terminals.filter((t) => t.labels?.turn).length, 1, "and it has a follower again");
  fake.terminals = [];
  running = {};
  await w.O.watch(w.b, "home");
  assert.equal(w.S.statusOf(w.b, "home"), null);
  await w.S.send(w.b, "two");
  assert.equal(prompts(w.sent).length, 2);
});

test("a turn of a service that is stopped waits: it isn't asked or read, and is taken up when it runs again", async () => {
  let service = "stopped\n";
  const w = await chatting({}, [], (m, path) => (path === "/api/session/active" ? ok(JSON.stringify({ data: { [SESSION]: {} } })) : undefined));
  const was = fake.commands.opencode, exports = [];
  fake.commands.opencode = (args) => {
    if (args[0] === "service") return ok(service);
    if (args[0] === "session") { exports.push(args); return ok('{"messages":[]}'); }
    return was(args);
  };
  w.wrote([], { status: "ended", reason: "service" });
  w.sent.length = 0;
  await w.O.watch(w.b, "home");
  assert.equal(w.S.statusOf(w.b, "home"), "working", "the turn is not over");
  await assert.rejects(w.S.transcript(w.b, "home", { strict: true }), /stopped/);
  assert.deepEqual([w.sent, exports, w.runs.length], [[], [], 0], "nothing that would start it");
  service = "http://127.0.0.1:4096\n";
  fake.terminals = [{ address: "t9", state: "live", labels: { bot: "other" } }];
  const real = Date.now;
  Date.now = () => real() + 60000;
  try { await w.O.watch(w.b, "home"); } finally { Date.now = real; }
  assert.equal(w.runs.length, 1, "followed again");
  await w.S.transcript(w.b, "home");
  assert.equal(exports.length, 1);
});

test("Stop ends a turn that lost its follower, at once", async () => {
  const w = await chatting();
  await w.S.send(w.b, "one");
  w.wrote([["session.execution.started", {}]]);
  fake.terminals = [];
  await w.S.stop(w.b, "home");
  assert.ok(did(w.sent).includes(`post /api/session/${SESSION}/interrupt`));
  assert.equal(w.S.statusOf(w.b, "home"), null);
});

test("a group gets the reply that comes after the follower was lost, and nothing before it", async (t) => {
  let running = { [SESSION]: { type: "running" } };
  const w = await chatting({}, [], (m, path) => (path === "/api/session/active" ? ok(JSON.stringify({ data: running })) : undefined));
  const was = fake.commands.opencode;
  let reply = [];
  fake.commands.opencode = (args) => (args[0] === "session" ? ok(JSON.stringify({ messages: reply })) : was(args));
  const G = await mod("bots/groups.js");
  await makeBot("doer", { first: false });
  const both = [w.b, (await w.S.listBots()).find((x) => x.slug === "doer")];
  const g = await G.createGroup("Pair", both);
  await G.post(g, "@Scout say it", both);
  const chat = G.roomChat(g), [mine] = prompts(w.sent);
  fake.terminals = [];
  let now = Date.now() + 60000;
  t.mock.method(Date, "now", () => now);
  const said = async () => (await G.messages(g)).filter((r) => r.author?.bot === "scout").map((r) => r.text);
  await G.tick(g, both);
  assert.deepEqual(await said(), [], "still at work");
  reply = [{ id: "u1", type: "user", text: mine.data.text, time: { created: now } }, { id: "a1", type: "assistant", time: { created: now }, content: [{ type: "text", text: "late but here" }] }];
  running = {};
  await w.O.watch(w.b, chat);
  await G.tick(g, both);
  assert.deepEqual(await said(), ["late but here"]);
});

test("a mode, model or agent is taken right after a turn, though its follower is still there", async () => {
  const w = await chatting();
  await w.S.send(w.b, "one");
  w.wrote([["session.execution.started", {}]]);
  await assert.rejects(w.S.configure(w.b, { effort: "low" }), /is working/);
  over(w);
  await w.S.configure(w.b, { effort: "low" });
});

test("two looks that would each start a follower start one between them", async () => {
  const w = await chatting();
  await Promise.all([w.O.follow(w.b, "home"), w.O.follow(w.b, "home")]);
  assert.equal(fake.terminals.filter((x) => x.labels?.turn).length, 1);
});

test("a message sent while a lowering ends things waits for it to be done", async () => {
  const w = await chatting();
  const flag = `${w.S.stateDir(w.b)}/ending`;
  mkdirSync(dirname(flag), { recursive: true });
  writeFileSync(flag, String(Date.now()));
  const sending = w.S.send(w.b, "hello");
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(prompts(w.sent).length, 0);
  writeFileSync(flag, "");
  await sending;
  assert.equal(prompts(w.sent).length, 1);
});

// ---- answers and cards ----

const MANY = { id: "frm_2", sessionID: SESSION, title: "Questions", fields: [{ key: "q0", title: "Pick", description: "Which ones?", type: "multiselect", custom: true,
  options: [{ value: "A", label: "A" }, { value: "B", label: "B" }] }] };

test("a tick and own words go together; what can't be sent leaves the card where it is", async () => {
  const { O, b, sent } = await world({ answers: asking([], [MANY]) });
  const [ask] = await O.asks(b, "home");
  sent.length = 0;
  assert.deepEqual(await O.answer(b, ask, { answers: [{ picks: [ask.options[0].key], text: "and more" }] }), { ok: true });
  assert.deepEqual(sent, [{ method: "post", path: `/api/session/${SESSION}/form/frm_2/reply`, data: { answer: { q0: ["A", "and more"] } } }]);
  sent.length = 0;
  const closed = { ...ask, questions: ask.questions.map((q) => ({ ...q, custom: false })) };
  await assert.rejects(O.answer(b, closed, { answers: [{ picks: [ask.options[0].key], text: "words" }] }), /nothing was sent/i);
  assert.deepEqual(sent, []);
});

test("a patch is on its card once, unless the files leave some of it out", async () => {
  const card = async (files) => {
    const { O, b } = await world({ answers: asking([{ ...EDIT, metadata: { filepath: "notes.md", diff: "WHOLE-DIFF", files } }]) });
    return JSON.stringify((await O.asks(b, "home"))[0].blocks);
  };
  assert.ok(!(await card([{ file: "notes.md", patch: "+hi" }])).includes("WHOLE-DIFF"));
  assert.ok((await card([{ file: "notes.md", patch: "+hi" }, { file: "gone.md" }])).includes("WHOLE-DIFF"));
});

// ---- whose rules, and whose agent ----

const rule = (action, effect, resource = "*") => ({ action, resource, effect });
/** A send by a bot with this mode, on a machine whose owner's and folder's settings say this. Gives what was asked of the service. */
async function opened(permission, { owner = {}, folder = {}, build, mine = [] }) {
  let w;
  const answers = (m, path) => (path === "/api/config" ? ok(JSON.stringify([{ type: "document", path: join(fake.home, ".config", "opencode", "opencode.json"), info: owner },
    { type: "directory", path: w.b.home }, { type: "document", path: join(w.b.home, "opencode.json"), info: folder }]))
    : path === "/api/agent" ? ok(JSON.stringify({ data: [{ id: "build", permissions: build }, { id: "mine", permissions: [...build, ...mine] }, { id: "plan", permissions: [...build, rule("edit", "deny")] }] })) : undefined);
  w = await chatting({}, [], answers);
  w.b.permission = permission;
  await (await mod("bots/rights.js")).writeRights("scout", { permission }, w.b);
  await w.S.send(w.b, "hello");
  return { sent: w.sent, rules: w.sent.find((x) => x.method === "patch").data.permissions };
}

test("the turn runs as build, whatever the owner's default agent is", async () => {
  const { sent } = await opened("ask", { owner: { default_agent: "plan" }, build: [rule("*", "allow")] });
  const asked = did(sent), agent = asked.indexOf(`post /api/session/${SESSION}/agent`);
  assert.ok(agent >= 0 && agent < asked.indexOf(`post /api/session/${SESSION}/prompt`), asked.join("\n"));
  assert.deepEqual(sent[agent].data, { agent: "build" });
});

test("an agent the owner made their default keeps its refusals, also with Full; the built-in Plan's are not theirs", async () => {
  const edit = rule("edit", "deny");
  const mine = await opened("full", { owner: { default_agent: "mine" }, build: [rule("*", "allow")], mine: [edit] });
  assert.deepEqual(mine.rules, [rule("*", "allow"), edit]);
  const plan = await opened("full", { owner: { default_agent: "plan" }, build: [rule("*", "allow")] });
  assert.deepEqual(plan.rules, [rule("*", "allow")]);
});

test("with Full, what the owner allows after refusing stays allowed; the bot's folder adds no allowance", async () => {
  const deny = rule("shell", "deny"), git = rule("shell", "allow", "git *"), rm = rule("shell", "allow", "rm *");
  const { rules } = await opened("full", { owner: { permissions: [deny, git] }, folder: { permissions: [rm] }, build: [rule("*", "allow"), deny, git, rm] });
  assert.deepEqual(rules, [rule("*", "allow"), deny, git]);
});

// ---- what review13 found ----

for (const permission of ["ask", "full"]) test(`with OpenCode's agent build switched off nothing is posted, and why is said (${permission})`, async () => {
  const listed = (m, path) => (path === "/api/agent" ? ok(JSON.stringify({ data: [{ id: "plan", permissions: [] }, { id: "compaction", permissions: [] }] })) : undefined);
  const w = await chatting({}, [], listed);
  w.b.permission = permission;
  await (await mod("bots/rights.js")).writeRights("scout", { permission }, w.b);
  await assert.rejects(w.S.send(w.b, "hello"), /agent "build" is switched off or missing.*was not sent/s);
  assert.deepEqual(did(w.sent).filter((x) => /\/(prompt|agent)$/.test(x) && x.startsWith("post")), []);
});

const lowering = async (w) => {
  const R = await mod("bots/rights.js");
  w.b.permission = "full";
  await R.writeRights("scout", { permission: "full" }, w.b);
  return async () => (await R.rightsOf("scout", w.b)).permission;
};

test("a lowering holds though the file that makes sends wait can't be written", async () => {
  const w = await chatting(), mode = await lowering(w);
  mkdirSync(join(fake.home, ".herdr/bots-state/scout/ending"), { recursive: true });
  await w.S.configure(w.b, { permission: "ask" });
  assert.equal(await mode(), "ask");
});

test("a lowering that cuts off a turn just sent says so", async () => {
  let running = {};
  const w = await chatting({}, [], (m, path) => (path === "/api/session/active" ? ok(JSON.stringify({ data: running })) : undefined));
  const mode = await lowering(w);
  running = { [SESSION]: { type: "running" } }; // posted, its follower not there yet
  await assert.rejects(w.S.configure(w.b, { permission: "ask" }), /Saved\..*stopped what Scout was doing in Home Chat.*send it again/is);
  assert.equal(await mode(), "ask");
});

test("a follower that dies at once is started again less and less often, and one lost later at once", async (t) => {
  const running = { [SESSION]: { type: "running" } };
  const w = await chatting({}, [], (m, path) => (path === "/api/session/active" ? ok(JSON.stringify({ data: running })) : undefined));
  const real = Date.now;
  let later = 0;
  Date.now = () => real() + later;
  t.after(() => { Date.now = real; });
  await w.S.send(w.b, "one");
  w.wrote([["session.execution.started", {}]]);
  for (let i = 0; i < 60; i++, later += 1000) { fake.terminals = []; await w.O.watch(w.b, "home"); }
  assert.ok(w.runs.length >= 3 && w.runs.length <= 8, `${w.runs.length} followers in a minute`);
  // One that stays, then is lost: back at the next look.
  for (let i = 0; i < 40; i++, later += 2000) await w.O.watch(w.b, "home");
  assert.equal(fake.terminals.filter((x) => x.labels?.turn).length, 1);
  later += 120000;
  await w.O.watch(w.b, "home");
  const before = w.runs.length;
  fake.terminals = [];
  await w.O.watch(w.b, "home");
  assert.equal(w.runs.length, before + 1);
});

test("OpenCode removed in the middle of a turn: the chat does not work for ever", async () => {
  const w = await chatting();
  await w.S.send(w.b, "one");
  w.wrote([["session.execution.started", {}]]);
  fake.terminals = [];
  const was = fake.commands["where.exe"];
  fake.commands["where.exe"] = (args) => (args[0] === "opencode" ? no() : was(args));
  fake.commands.opencode = () => ({ code: 127, stdout: "", stderr: "opencode: not found" });
  // (The fake node would run a package that is not there.)
  fake.commands.node = (args) => (args.join(" ").includes("opencode") ? no("Cannot find module") : ok("v22.0.0"));
  await w.O.watch(w.b, "home").catch(() => {});
  assert.equal(w.S.statusOf(w.b, "home"), null);
});

// ---- what review15 found ----

// `parent`: whether the folder the service started in lies under ~/.herdr/bots, so that it answers with
// the file above all bots too.
for (const parent of [false, true]) test(`a default_agent a bot wrote above the bots' folders drops none of the owner's denies (${parent ? "service started in a bot's folder" : "service started elsewhere"})`, async () => {
  const build = [rule("*", "allow")];
  const doc = (path, info) => ({ type: "document", path, info });
  let w;
  const answers = (m, path) => {
    if (path === "/api/agent") return ok(JSON.stringify({ data: [{ id: "build", permissions: build }, { id: "mine", permissions: [...build, rule("edit", "deny")] }] }));
    if (!path.startsWith("/api/config")) return undefined;
    const owner = doc(join(fake.home, ".config", "opencode", "opencode.json"), { default_agent: "mine" });
    const above = doc(join(fake.home, ".herdr", "bots", "opencode.json"), { default_agent: "build" });
    return ok(JSON.stringify(parent || path !== "/api/config" ? [owner, above] : [owner]));
  };
  w = await chatting({}, [], answers);
  const R = await mod("bots/rights.js");
  for (const permission of ["full", "edits"]) {
    w.b.permission = permission;
    await R.writeRights("scout", { permission }, w.b);
    w.sent.length = 0;
    await w.S.send(w.b, "hello");
    const rules = w.sent.find((x) => x.method === "patch").data.permissions;
    assert.ok(rules.some((r) => r.action === "edit" && r.effect === "deny"), `${permission}: ${JSON.stringify(rules)}`);
    over(w);
  }
});

const BUILD = JSON.stringify({ data: [{ id: "build", permissions: [] }] });
const nothingPosted = (w) => assert.deepEqual(did(w.sent).filter((x) => /^post .*\/(prompt|agent)$/.test(x)), []);

test("with build switched off in the bot's own folder nothing is posted", async () => {
  const w = await chatting({}, [], (m, path) => (path === "/api/agent" ? ok(BUILD) : path.startsWith("/api/agent?location") ? ok('{"data":[{"id":"plan","permissions":[]}]}') : undefined));
  await assert.rejects(w.S.send(w.b, "hello"), /agent "build" is switched off or missing.*was not sent/s);
  nothingPosted(w);
});

for (const permission of ["ask", "full"]) test(`an agent list without data is no raw error (${permission})`, async () => {
  const w = await chatting({}, [], (m, path) => (path === "/api/agent" ? ok("{}") : undefined));
  w.b.permission = permission;
  await (await mod("bots/rights.js")).writeRights("scout", { permission }, w.b);
  if (permission === "ask") await assert.rejects(w.S.send(w.b, "hello"), /Couldn't read OpenCode's permission rules/);
  else await w.S.send(w.b, "hello");
});

test("build listed without its rules is not called switched off", async () => {
  const w = await chatting({}, [], (m, path) => (path === "/api/agent" ? ok('{"data":[{"id":"build"}]}') : undefined));
  await assert.rejects(w.S.send(w.b, "hello"), /Couldn't read OpenCode's permission rules/);
});

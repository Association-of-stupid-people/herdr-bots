// A new bot's first start goes on by itself: after setup is mended, after a sign-in, and on "Try again".
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, utimes, writeFile, rm } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot, idle } from "./support/harness.mjs";
import { view, bot, term, env } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick({ real: ["lock"] }); // the locks are what this file is about: theirs run for real

const ok = (stdout = "{}") => ({ code: 0, stdout, stderr: "" });
/** A mounted copy whose sends are only recorded. */
async function shown(role, more = {}) {
  const m = await view(role);
  const { v } = m;
  const b = bot("scout", { first: true, kick: "Watch the CI.", ...more });
  v.bots = [b]; v.itemsBy.scout = []; v.workersBy.scout = []; v.purpose.scout = ""; v.sel = "scout"; v.chat = "home";
  const sent = [];
  v.sendTo = async (_b, text, chat = "home") => { sent.push({ text, chat }); };
  await idle();
  return { ...m, b, sent };
}
const setup = (signedIn) => ({ missing: [], signedIn, tools: { claude: { required: true, ok: true } } });

test("a bot made while signed out is greeted once setup is fine, with what it was made for", async () => {
  const { v, cx, sent } = await shown("view");
  env.state = setup(false);
  v.afterSetup(cx);
  await v.greet(v.bot, cx);
  assert.equal(sent.length, 0, "it would only reach the login screen");
  env.state = setup(true);
  v.afterSetup(cx);
  v.afterSetup(cx);
  await idle();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Watch the CI\./);
});

test("after a sign-in the chat left at the login screen is started again, once; the sign-in terminal ends", async () => {
  const { v, cx, sent } = await shown("sidebar", { first: false });
  const killed = [];
  fake.commands.hc = (args) => {
    if (args[0] === "kill") { killed.push(args[1]); fake.terminals = fake.terminals.filter((t) => t.address !== args[1]); }
    return ok(args[0] === "get" ? JSON.stringify({ status: { kind: "auth", msg: "Not logged in · Please run /login" } }) : "{}");
  };
  fake.terminals = [{ ...term("scout", "blocked", { chat: "home" }), address: "t1" }, { address: "t9", state: "live", labels: { "bots-signin": "1" } }];
  env.state = setup(false);
  v.afterSetup(cx);
  await idle();
  assert.deepEqual(killed, []);
  env.state = setup(true);
  v.afterSetup(cx);
  await idle();
  v.afterSetup(cx);
  await idle();
  assert.deepEqual(killed.sort(), ["t1", "t9"]);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Watch the CI\./);
});

test("Try again carries what the bot was made for", async () => {
  const { v, cx, b, sent } = await shown("view");
  v.retryKickoff(b, cx);
  await idle();
  v.sel = "scout"; // the reload after the first one found no bot files
  v.retryStart(b, cx);
  await idle();
  assert.equal(v.note, null);
  assert.equal(sent.length, 2);
  for (const s of sent) assert.match(s.text, /Watch the CI\./);
});

test("a start given up on keeps the chat's session", async () => {
  reset();
  await makeBot("scout");
  const S = await mod("bots/store.js");
  const [b] = await S.listBots();
  fake.commands.hc = () => ({ code: 124, stdout: "", stderr: "" });
  await assert.rejects(S.send(b, "hi"), (e) => e.unsure);
  const meta = JSON.parse(await readFile(join(b.home, "bot.json"), "utf8"));
  assert.match(meta.session, /^[0-9a-f-]{36}$/);
  assert.notEqual(meta.first, false);
});

test("a run whose start was given up on gets minutes before it is called ended", async () => {
  reset();
  await makeBot("scout");
  const S = await mod("bots/store.js"), R = await mod("bots/runs.js");
  const [b] = await S.listBots();
  fake.commands.hc = (args) => (args[0] === "run" ? { code: 124, stdout: "", stderr: "" } : ok());
  await assert.rejects(R.runAutomation(b, { name: "digest", prompt: "x" }), (e) => e.unsure);
  const real = Date.now;
  try {
    Date.now = () => real() + 60000;
    assert.deepEqual(await R.tickRuns(b), []);
    Date.now = () => real() + 6 * 60000;
    assert.equal((await R.tickRuns(b))[0]?.outcome, "failed");
  } finally { Date.now = real; }
});

const state = () => join(fake.home, ".herdr", "bots-state");
const at = (address, status = "blocked") => ({ ...term("scout", status, { chat: "home" }), address });
/** hc for a chat stuck at the login screen: kill removes the terminal. */
function loginStuck() {
  const killed = [];
  fake.commands.hc = (args) => {
    if (args[0] === "kill") { killed.push(args[1]); fake.terminals = fake.terminals.filter((t) => t.address !== args[1]); }
    return ok(args[0] === "get" ? JSON.stringify({ status: { kind: "auth" } }) : "{}");
  };
  return killed;
}

for (const [session, name, message, shows] of [
  ["11111111-1111-1111-1111-111111111111", "a worker's report", "[Herdr worker #2 done] The fix is in.", /\[Herdr worker #2 done\] The fix is in\./],
  ["22222222-2222-2222-2222-222222222222", "an item's answer", "[Herdr item #3 answered] Yes, ship it\n\nUpdate the item.", /^\[Herdr item #3 answered\] Yes, ship it\n\nUpdate the item\.$/],
]) {
  test(`the unanswered turn goes again after a sign-in, also ${name}`, async () => {
    const { v, cx, b, sent } = await shown("sidebar", { first: false, session });
    const dir = join(fake.home, ".claude", "projects", "p");
    mkdirSync(dir, { recursive: true });
    const line = (type, content, more = {}) => JSON.stringify({ type, uuid: Math.random().toString(16), message: { content }, ...more });
    await writeFile(join(dir, `${b.session}.jsonl`), [line("user", "[Herdr time: 2026-01-01 10:00 Thu]\nhello"), line("assistant", [{ type: "text", text: "Hi." }]),
      line("user", `[Herdr time: 2026-01-01 11:00 Thu]\n${message}`), line("assistant", [{ type: "text", text: "Not logged in" }], { isApiErrorMessage: true })].join("\n") + "\n");
    loginStuck();
    fake.terminals = [at("t1")];
    env.state = setup(false); v.afterSetup(cx);
    env.state = setup(true); v.afterSetup(cx);
    await idle();
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, shows);
  });
}

test("one copy at a time starts a chat, and the terminal judged is the one ended", async () => {
  const { v, cx, b, sent } = await shown("view", { first: true });
  const S = await mod("bots/store.js");
  const killed = loginStuck(), lock = join(state(), "start-scout-home.lock");
  mkdirSync(lock, { recursive: true });
  await v.greet(b, cx);
  fake.terminals = [at("t1")];
  v.retryStart(b, cx, "t1");
  await idle();
  await v.restart(b, "home", at("t0")); // judged one that is gone: the one there now is left alone
  assert.deepEqual([sent.length, killed], [0, []]);
  // A lock left behind expires.
  await utimes(lock, new Date(0), new Date(0));
  assert.equal(await S.locked("start-scout-home", () => "ran"), "ran");
  // Inside the lock the terminal is looked at again.
  v.retryStart(b, cx, null);
  await S.locked("start-scout-home", async () => {});
  await idle();
  assert.deepEqual(killed, []);
});

test("a greeting another copy already gave is not given again", async () => {
  const { v, cx, b, sent } = await shown("view", { first: true });
  mkdirSync(b.home, { recursive: true });
  await writeFile(join(b.home, "bot.json"), JSON.stringify({ first: false }));
  await v.greet(b, cx);
  assert.equal(sent.length, 0);
});

test("a lock folder that can't be written is said once", async () => {
  const { v, cx, b } = await shown("sidebar", { first: false });
  fake.commands.hc = (args) => ok(args[0] === "read" ? `${"─".repeat(40)}\n Trust this folder?\n\n ${b.home}\n\n Files here can run code without asking. Learn more\n\n ❯ No, exit\n   Yes, I trust this folder\n\n enter to confirm · esc to cancel` : "{}");
  mkdirSync(join(fake.home, ".herdr"), { recursive: true });
  await rm(state(), { recursive: true, force: true }); // the keeper has made it by now
  await writeFile(state(), "a file where the folder should be");
  fake.terminals = [{ ...at("t1"), cwd: b.home }];
  for (let i = 0; i < 3; i++) { v.trustNext = {}; v.autoTrust(cx); await idle(); }
  const said = fake.log.notify.filter((n) => /trust question/.test(JSON.stringify(n)));
  assert.equal(said.length, 1, JSON.stringify(fake.log.notify));
  assert.match(v.note, /can't write in/);
  assert.deepEqual(v.trustTries, {});
});

// Lines of a real 2.1.355 transcript: a follow-up sent while a tool ran is logged as a queued_command.
const logged = async (session, lines) => {
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  await writeFile(join(dir, `${session}.jsonl`), lines.join("\n") + "\n");
};

test("a message sent mid-turn is in the conversation, once, and is not handed back", async () => {
  const { v, cx, b } = await shown("view", { first: false, session: "33333333-3333-3333-3333-333333333333" });
  const S = await mod("bots/store.js");
  const real = (await readFile(new URL("./fixtures/queued-command.jsonl", import.meta.url), "utf8")).trim().split("\n");
  const q = JSON.parse(real.find((l) => l.includes("queued_command")));
  const extra = [
    { ...q, uuid: "b1", timestamp: "2026-12-22T17:00:00.000Z", attachment: { ...q.attachment, source_uuid: "u1", delivery_id: "d1", prompt: [{ type: "text", text: "in blocks" }] } },
    // the same one again as a user line, and a queued thing that is no message
    { type: "user", uuid: "u1", timestamp: "2026-12-22T17:00:01.000Z", message: { role: "user", content: "in blocks" } },
    { ...q, uuid: "t1", attachment: { ...q.attachment, commandMode: "task-notification", prompt: "a task ended" } },
  ].map((x) => JSON.stringify(x));
  await logged(b.session, [...real, ...extra]);
  const items = await S.claudeTranscript(b.session);
  const said = items.filter((i) => i.kind === "user").map((i) => i.text);
  assert.equal(said.filter((t) => t.includes("follow-up while you work")).length, 1, said.join(" | "));
  assert.equal(said.filter((t) => t === "in blocks").length, 1);
  assert.ok(!said.join().includes("task ended"));
  v.pending = [{ text: "in blocks", at: Date.parse("2026-12-22T17:00:00.000Z"), sent: 1, seen: new Set() }];
  v.seeSent(items);
  assert.equal(v.pending.length, 0);
});

test("a slash command is not handed back; a path that starts a message still is", async () => {
  const { v, cx } = await shown("view", { first: false });
  const long = Date.now() - 3600000;
  v.pending = ["/compact", "/model opus", "/etc/hosts is wrong"].map((text) => ({ text, at: long, sent: long, seen: new Set() }));
  v.settleSent(v.bot, "idle", cx);
  await idle();
  assert.equal(v.msg.value(), "/etc/hosts is wrong");
});

test("a greeting held back by a left-over lock is said, and given once the lock expires", async () => {
  const { v, cx, b, sent } = await shown("view");
  const lock = join(fake.home, ".herdr", "bots-state", "start-scout-home.lock");
  mkdirSync(lock, { recursive: true });
  await v.greet(b, cx);
  assert.equal(sent.length, 0);
  assert.match(v.note, /already being started/);
  await utimes(lock, new Date(0), new Date(0));
  v.greetAgain.at = 0;
  v.slow(cx);
  await idle();
  assert.equal(sent.length, 1);
});

test("the line about a missing program goes as soon as setup finds it", async () => {
  const { v, cx } = await shown("view", { first: false });
  env.state = { missing: ["claude"], signedIn: true, tools: { claude: { required: true, ok: false } } };
  v.failed("Couldn't send: ", Object.assign(new Error("Claude Code isn't installed."), { tool: "claude" }));
  v.afterSetup(cx);
  assert.match(v.note, /isn't installed/);
  env.state = setup(true);
  v.afterSetup(cx);
  assert.equal(v.note, null);
});

// A new bot's first start goes on by itself: after setup is mended, after a sign-in, and on "Try again".
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, reset, mod, makeBot, idle } from "./support/harness.mjs";
import { view, bot, term, env } from "./ui-helpers.mjs";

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
  fake.commands.sh = () => ok("");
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

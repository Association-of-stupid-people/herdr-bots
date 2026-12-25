// Claude Code's first-run questions: what the mod reads on the screen, what it answers by itself and
// what stays the owner's.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, idle, texts } from "./support/harness.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

const RULE = "─".repeat(100);
// As Claude Code 2.1.355 draws it.
const asks = (folder, chosen = "no") => `${RULE}
 Trust this folder?

 ${folder}

 Files here can run code without asking. Learn more

 ${chosen === "no" ? "❯" : " "} No, exit
 ${chosen === "yes" ? "❯" : " "} Yes, I trust this folder

 enter to confirm · esc to cancel`;
// As 2.0.76 draws it.
const older = (folder) => `${RULE}
 Do you trust the files in this folder?

 ${folder}

 Claude Code may read, write, or execute files contained in this directory. This can pose security risks, so only use files from trusted sources.

 Learn more

 ❯ 1. Yes, proceed
   2. No, exit

 Enter to confirm · Esc to cancel`;
const bypass = `${RULE}
  WARNING: Claude Code running in Bypass Permissions mode

  In Bypass Permissions mode, Claude Code will not ask for your approval.

  ❯ No, exit
    Yes, I accept

  enter to confirm · esc to cancel`;
const idleScreen = `${RULE}\n❯ \n${RULE}\n  auto mode on`;

const layout = { id: "root", children: [{ id: "sidebar", size: { px: 268 } }, { id: "work-stack", children: [{ id: "work-app" }, { id: "bot-view" }] }] };
const reply = (stdout = "") => ({ code: 0, stdout, stderr: "" });
let screens, keys;
/** hc with these screens: keys move the marker and enter takes the chosen answer. `info`: what `hc get` says. */
function claude(map) {
  screens = new Map(Object.entries(map)); keys = [];
  fake.commands.hc = (args) => {
    if (args[0] === "read") return reply(screens.get(args[1])?.text ?? idleScreen);
    if (args[0] === "get") return reply(JSON.stringify(screens.get(args[1])?.info ?? {}));
    if (args[0] === "keys") {
      keys.push(args.slice(1).join(" "));
      const s = screens.get(args[1]);
      if (args[2] === "down" && s.folder) s.text = asks(s.folder, "yes");
      if (args[2] === "enter" && !s.stuck) s.text = idleScreen;
    }
    return reply("{}");
  };
}
const screen = (folder, more) => ({ folder, text: asks(folder), ...more });
const term = (address, cwd, labels, status = "blocked") => ({ address, cwd, state: "live", status, labels });
const enters = (a) => keys.filter((k) => k === `${a} enter`).length;

test("both wordings are read, also wrapped; a quoted question is not one", async () => {
  reset();
  const S = await mod("bots/store.js");
  assert.deepEqual(S.trustPrompt(asks("/w/a b")), { folder: ["/w/a b"], yes: false, below: true });
  assert.deepEqual(S.trustPrompt(older("~/w")), { folder: ["~/w"], yes: true, below: false });
  assert.ok(S.trustPrompt(asks("/w").replace("run code without asking.", "run code\n without asking.") + "\n[hc] only its screen"));
  assert.equal(S.trustPrompt(`${asks("/w")}\n${idleScreen}`), null);
  assert.equal(S.trustPrompt(bypass), null);
  assert.ok(S.asksBypass(bypass));
  assert.ok(!S.asksBypass(asks("/w")));
});

test("the answer is given only when the screen names the terminal's folder", async () => {
  reset();
  const S = await mod("bots/store.js");
  claude({ t1: screen("/elsewhere") });
  assert.equal(await S.trustAt("t1", "/w/project"), null);
  assert.deepEqual(keys, []);
  claude({ t1: { folder: "/w/a-very-long-pro\n ject", text: asks("/w/a-very-long-pro\n ject") } });
  assert.equal(await S.trustAt("t1", "/w/a-very-long-project/"), true);
  claude({ t1: screen(`~/.herdr/bots/scout`) });
  assert.equal(await S.trustAt("t1", `${fake.home}/.herdr/bots/scout`), true);
  assert.deepEqual(keys, ["t1 down", "t1 enter"]);
});

async function sidebar(slugs = ["scout"]) {
  reset({ layout });
  for (const slug of slugs) await makeBot(slug);
  claude({});
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, { role: "sidebar", block: "bots" });
  const S = await mod("bots/store.js");
  return { ...m, v: m.view, S, bot: m.view.bots.find((b) => b.slug === slugs[0]) };
}
// A copy that has not looked for the job in 8 s (SILENT, keeper.js) leaves a round out and has it on the
// next, 2 s on. On a busy machine that long can pass between the mount and here: it looks first.
const round = async (v, cx) => { await v.keeper.elect(); v.trustNext = {}; cx.tick(2000); await idle(); };

test("with its view closed, every bot's own chats, side chats, rooms and runs are answered", async () => {
  const { v, cx } = await sidebar(["scout", "clerk"]);
  const [a, c] = ["scout", "clerk"].map((s) => v.bots.find((b) => b.slug === s).home);
  claude({ t1: screen(a), t2: screen(a), t3: screen(c), t4: screen(c) });
  fake.terminals = [term("t1", a, { bot: "scout", chat: "home" }), term("t2", a, { bot: "scout", chat: "c1" }, "starting"), term("t3", c, { bot: "clerk", chat: "g-1" }), term("t4", c, { bot: "clerk", run: "r1" })];
  await round(v, cx);
  for (const t of ["t1", "t2", "t3", "t4"]) assert.equal(enters(t), 1, t);
});

test("a worker is answered only in an open space of the owner's, or a worktree the mod made of one", async () => {
  const { v, cx, S, bot } = await sidebar();
  const project = join(fake.home, "project"), tree = join(fake.home, "trees", "scout-1"), named = join(fake.home, "named");
  for (const d of [project, tree, named]) mkdirSync(d, { recursive: true });
  mkdirSync(S.stateDir(bot), { recursive: true });
  await writeFile(join(S.stateDir(bot), "workers.json"), JSON.stringify({ 1: { folder: tree, project, own: true }, 2: { folder: named, project: named, own: true } }));
  fake.spaces = [{ name: "Project", folder: project, tabs: [] }];
  const worker = (n, cwd) => term(`w${n}`, cwd, { bot: "scout", worker: String(n) });
  claude({ w1: screen(tree), w2: screen(named), w3: screen(named) });
  // w3: nothing says the mod started it there.
  fake.terminals = [worker(1, tree), worker(2, named), worker(3, named)];
  await round(v, cx);
  assert.equal(enters("w1"), 1);
  assert.equal(enters("w2") + enters("w3"), 0);
  // The bot can write its worker file; that moves nothing.
  claude({ w1: screen(named) });
  fake.terminals = [worker(1, named)];
  await round(v, cx);
  assert.deepEqual(keys, []);
});

test("it tries twice, then leaves the card", async () => {
  const { v, cx, bot } = await sidebar();
  claude({ t1: screen(bot.home, { stuck: true }) });
  fake.terminals = [term("t1", bot.home, { bot: "scout", chat: "home" })];
  for (let i = 0; i < 4; i++) await round(v, cx);
  assert.equal(enters("t1"), 2);
});

test("the Bypass Permissions warning is never accepted: a card says what it is", async () => {
  reset({ layout });
  await makeBot("scout", { permission: "full" });
  const home = join(fake.home, ".herdr", "bots", "scout");
  claude({ t1: { text: bypass } });
  fake.terminals = [term("t1", home, { bot: "scout", chat: "home" }, "starting")];
  fake.shared.set("bots.view", true); fake.shared.set("bots.shown", "scout"); fake.shared.set("bots.sidebar", "x");
  const { default: Bots } = await mod("bots/main.js");
  const { view: v, cx, draw } = await mount(Bots, { role: "view" });
  v.firstSeen.t1 = 0; // a "starting" one is read once it has had a moment
  for (let i = 0; i < 2; i++) { cx.tick(1500); cx.tick(2000); await idle(); }
  assert.deepEqual(keys, []);
  assert.equal(v.asks.t1, "bypass");
  const shown = texts(draw()).join("\n");
  assert.match(shown, /Bypass Permissions warning/);
  assert.match(shown, /Open terminal/);
  assert.doesNotMatch(shown, /Yes, I trust/);
});

test("a blocked trust question left to the owner gets the card with its two buttons", async () => {
  reset({ layout });
  await makeBot("scout");
  const named = join(fake.home, "named");
  claude({ w1: screen(named) });
  fake.terminals = [term("w1", named, { bot: "scout", worker: "1" })];
  fake.shared.set("bots.view", true); fake.shared.set("bots.shown", "scout"); fake.shared.set("bots.sidebar", "x");
  const { default: Bots } = await mod("bots/main.js");
  const { cx, draw } = await mount(Bots, { role: "view" });
  for (let i = 0; i < 2; i++) { cx.tick(1500); cx.tick(2000); await idle(); }
  assert.deepEqual(keys, []);
  const shown = texts(draw()).join("\n");
  assert.match(shown, /Yes, I trust this folder/); // the dialog's own answers
  assert.match(shown, /No, exit/);
});

// A real permission box (2.1.355) whose command draws the whole trust question, rule and all.
const box = () => readFileSync(new URL("./fixtures/permission-draws-trust.txt", import.meta.url), "utf8").replaceAll("/home/u", fake.home);

test("a permission box that draws the trust question is not it, and nothing is pressed", async () => {
  const { v, cx, bot } = await sidebar();
  const S = await mod("bots/store.js");
  assert.equal(S.trustPrompt(box()), null);
  // Scrolled so that only the box's own transcript copy shows, taller than the screen.
  assert.equal(S.trustPrompt(box().split("\n").slice(0, 16).join("\n")), null);
  const lines = asks(bot.home, "yes").split("\n");
  for (const hostile of [
    box(),
    `${asks(bot.home, "yes")}\n\n Do you want to proceed?\n ❯ 1. Yes`, // something after it
    lines.map((l, i) => (i ? `   ${l}` : `  ${l}`)).join("\n"), // drawn indented, rule and all
    lines.map((l) => `│ ${l}`).join("\n"),
    [...lines.slice(0, 5), " and run this", "", ...lines.slice(5)].join("\n"),
    asks(bot.home, "yes").replace(" ❯ Yes, I trust", "   Allow everything\n ❯ Yes, I trust"),
  ]) assert.equal(S.trustPrompt(hostile), null, hostile.slice(-200));
  claude({ t1: { text: box() } });
  fake.terminals = [term("t1", bot.home, { bot: "scout", chat: "home" })];
  await round(v, cx);
  assert.deepEqual(keys, []);
});

test("even a perfect copy of the question is left alone once hc names something else or a turn has passed", async () => {
  const { v, cx, bot } = await sidebar();
  const quoting = { status: { state: "blocked", kind: "permission", msg: 'approve Bash: echo "trust this folder"' }, turn: 0 };
  for (const info of [quoting, { status: null, turn: 1 }, { status: { msg: "trust this folder" }, turn: 2 }]) {
    claude({ t1: screen(bot.home, { info }) });
    fake.terminals = [term("t1", bot.home, { bot: "scout", chat: "home" })];
    v.trustTries = {};
    await round(v, cx);
    assert.deepEqual(keys, [], JSON.stringify(info));
  }
  claude({ t1: screen(bot.home, { info: { status: { state: "blocked", msg: "trust this folder" }, turn: 0 } }) });
  await round(v, cx);
  assert.equal(enters("t1"), 1);
});

test("the sidebar's success counts no failed try, and one copy at a time presses the keys", async () => {
  const { v, cx, S, bot } = await sidebar();
  claude({ t1: screen(bot.home) });
  fake.terminals = [term("t1", bot.home, { bot: "scout", chat: "home" })];
  await round(v, cx);
  assert.equal(enters("t1"), 1);
  assert.deepEqual(v.trustTries, {});
  claude({ t2: screen(bot.home) });
  const lock = join(fake.home, ".herdr", "bots-state", "keys-t2.lock");
  mkdirSync(lock, { recursive: true });
  assert.equal(await S.trustAt("t2", bot.home), null);
  assert.deepEqual(keys, []);
  rmdirSync(lock);
  assert.equal(await S.trustAt("t2", bot.home), true);
  assert.ok(!existsSync(lock));
});

// Real screens (2.1.355) with a 95-character path, at these widths; "no-links": a terminal without hyperlinks.
const WRAPPED = "/tmp/claude-1000/s/759529979533/scratchpad/probe.wTsb/wrap/abcdefgh-abcdefgh-abcdefgh-abcdefgh-";
for (const name of ["80", "80-no-links", "40", "30", "200-no-links"]) {
  test(`the real question is read and its folder matched: trust-${name}`, async () => {
    reset();
    const S = await mod("bots/store.js");
    const real = readFileSync(new URL(`./fixtures/trust-${name}.txt`, import.meta.url), "utf8");
    assert.ok(S.trustPrompt(real), name);
    claude({ t1: { text: real } });
    assert.equal(await S.trustAt("t1", `${WRAPPED}x`), null);
    assert.deepEqual(keys, []);
    assert.equal(await S.trustAt("t1", WRAPPED), false); // pressed: this fake screen does not move
    assert.equal(keys[0], "t1 down");
  });
}

test("an hc that can't say answers nothing", async () => {
  const { v, cx, bot, S } = await sidebar();
  claude({ t1: screen(bot.home) });
  const hc = fake.commands.hc;
  fake.commands.hc = (args) => (args[0] === "get" ? { code: 1, stdout: "", stderr: "no" } : hc(args));
  fake.terminals = [term("t1", bot.home, { bot: "scout", chat: "home" })];
  assert.equal(await S.mayAskTrust("t1"), false);
  await round(v, cx);
  assert.deepEqual(keys, []);
});

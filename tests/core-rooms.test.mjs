// Which words of a member's conversation are its answer to which of the group's messages.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, reset, mod, makeBot, exec, idle } from "./support/harness.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

const ASKED = "Got another message while working. Before that it had said:", STOPPED = "Stopped. Before that it had said:";
/** What the group shows of a turn that was cut short: under its post, and not as its reply. */
const soFar = (head, ...said) => `${head}\n\n${said.join("\n\n").replace(/^/gm, "> ")}`;

let prompts;
/** A group of one bot that is at its prompt, so each post is typed to it. */
async function room(posts = ["alpha question", "bravo question"]) {
  reset();
  const S = await mod("bots/store.js"), G = await mod("bots/groups.js");
  await makeBot("scout"); await makeBot("clerk"); // a group is two or more
  prompts = [];
  fake.commands.hc = (args) => { if (args[0] === "send") prompts.push(args.at(-1)); return { code: 0, stdout: "{}", stderr: "" }; };
  const both = await S.listBots();
  let b = both.find((x) => x.slug === "scout");
  const g = await G.createGroup("Room", both);
  await S.joinRoom(b, G.roomChat(g), g.name);
  fake.terminals = [{ address: "t1", state: "live", status: "idle", labels: { bot: "scout", chat: G.roomChat(g) } }];
  b = (await S.listBots()).find((x) => x.slug === "scout");
  const file = join(fake.home, ".claude", "projects", "p", `${b.rooms[0].session}.jsonl`);
  mkdirSync(join(file, ".."), { recursive: true });
  const post = async (text) => { await G.post(await reload(), `@Scout ${text}`, [b]); };
  const reload = async () => (await G.listGroups()).find((x) => x.id === g.id);
  /** The conversation: ["asked", n] the nth prompt typed, ["queued", n] the same while it was at work, ["said", words], ["tool"]. */
  const log = (...lines) => writeFile(file, lines.map(([kind, v], i) => {
    const at = { uuid: `l${i}`, timestamp: new Date().toISOString() };
    return JSON.stringify(kind === "tool" ? { type: "assistant", ...at, message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } }
      : kind === "said" ? { type: "assistant", ...at, message: { content: [{ type: "text", text: v }] } }
      : kind === "queued" ? { type: "attachment", ...at, attachment: { type: "queued_command", commandMode: "prompt", prompt: prompts[v] } }
      : { type: "user", ...at, message: { content: kind === "asked" ? prompts[v] : v } });
  }).join("\n") + "\n");
  /** Moves the turns on, as if the first `n` of them had begun a minute ago. */
  const settle = async (n = Infinity) => {
    const path = join(G.groupsRoot(), g.id, "turns.json");
    const turns = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify(turns.map((t, i) => (i < n ? { ...t, at: t.at - 60000 } : t))));
    await G.tick(await reload(), [b]);
  };
  const answers = async () => {
    const all = await G.messages(g);
    const asked = new Map(all.filter((m) => m.author === "owner").map((m) => [m.seq, m.text]));
    return all.filter((m) => m.author !== "owner").map((m) => [asked.get(m.root)?.replace("@Scout ", ""), m.text]);
  };
  /** Stop, pressed while its terminal says `status`; `read`: and what it was on noted. */
  const stop = async (status = "working", read = true) => {
    fake.terminals = [{ ...fake.terminals[0], status }];
    await soon(G.stop(await reload(), [b]), "Stop");
    fake.terminals = [{ ...fake.terminals[0], status: "idle" }];
    if (read) await idle();
  };
  /** The replies proper: what is shown as something a bot answered. */
  const replies = async () => (await G.messages(g)).filter((m) => m.author !== "owner" && !m.line && !m.partial).map((m) => m.text);
  for (const text of posts) await post(text);
  return { log, settle, answers, stop, replies, post };
}

test("two quick posts each get their own answer", async () => {
  const r = await room();
  await r.log(["asked", 0], ["said", "alpha answer"], ["asked", 1], ["said", "bravo answer"]);
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", "alpha answer"], ["bravo question", "bravo answer"]]);
});

test("the first turn is settled while the second is still young", async () => {
  const r = await room();
  await r.log(["asked", 0], ["said", "alpha answer"], ["asked", 1], ["said", "bravo answer"]);
  await r.settle(1);
  assert.deepEqual(await r.answers(), [["alpha question", "alpha answer"]]);
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", "alpha answer"], ["bravo question", "bravo answer"]]);
});

test("asked again while at work, after it had answered: each keeps its own", async () => {
  const r = await room();
  await r.log(["asked", 0], ["said", "alpha answer"], ["queued", 1], ["said", "bravo answer"]);
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", "alpha answer"], ["bravo question", "bravo answer"]]);
});

test("asked again before it said a word: one answer, once, under the later post", async () => {
  const r = await room();
  await r.log(["asked", 0], ["queued", 1], ["said", "both answered"]);
  await r.settle();
  assert.deepEqual(await r.answers(), [["bravo question", "both answered"]]);
});

test("words said to someone else after a turn are not its answer", async () => {
  const r = await room();
  await r.log(["asked", 0], ["said", "alpha answer"], ["asked", 1], ["said", "bravo answer"], ["typed", "and in its own chat?"], ["said", "not for the group"]);
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", "alpha answer"], ["bravo question", "bravo answer"]]);
});

/** Scout and Clerk at their prompts in one group, and what each has been typed. */
async function pair() {
  reset();
  const S = await mod("bots/store.js"), G = await mod("bots/groups.js");
  await makeBot("scout"); await makeBot("clerk");
  const sent = { t1: [], t2: [] };
  fake.commands.hc = (args) => { if (args[0] === "send") sent[args.at(-2)].push(args.at(-1)); return { code: 0, stdout: "{}", stderr: "" }; };
  const g = await G.createGroup("Room", await S.listBots()), chat = G.roomChat(g);
  for (const b of await S.listBots()) await S.joinRoom(b, chat, g.name);
  const bots = await S.listBots();
  const terminals = { scout: "t1", clerk: "t2" };
  fake.terminals = Object.entries(terminals).map(([bot, address]) => ({ address, state: "live", status: "idle", labels: { bot, chat } }));
  const log = async (slug, ...replies) => {
    const file = join(fake.home, ".claude", "projects", "p", `${bots.find((b) => b.slug === slug).rooms[0].session}.jsonl`);
    mkdirSync(join(file, ".."), { recursive: true });
    await writeFile(file, replies.flatMap((said, n) => [
      { type: "user", uuid: `${slug}-u${n}`, timestamp: new Date().toISOString(), message: { content: sent[terminals[slug]][n] } },
      { type: "assistant", uuid: `${slug}-a${n}`, timestamp: new Date().toISOString(), message: { content: [{ type: "text", text: said }] } },
    ]).map((l) => JSON.stringify(l)).join("\n") + "\n");
  };
  const path = join(G.groupsRoot(), g.id, "turns.json");
  const settle = async (slug) => {
    const turns = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify(turns.map((t) => (slug && t.bot !== slug ? t : { ...t, at: t.at - 60000 }))));
    await G.tick((await G.listGroups())[0], bots);
  };
  const post = async (text) => G.post((await G.listGroups())[0], text, bots);
  const byClerk = async (line) => (await G.messages(g)).filter((m) => m.author.name === "Clerk" && Boolean(m.line) === line).map((m) => m.text);
  const stop = async () => G.stop((await G.listGroups())[0], bots);
  /** Both at work; returns the terminals sent an interrupt. `hang`: those whose interrupt lasts the test out. */
  const atWork = (t, hang = []) => {
    let end;
    const hung = new Promise((done) => (end = done));
    t.after(() => end({ code: 0, stdout: "", stderr: "" }));
    const interrupted = [], typed = fake.commands.hc;
    fake.terminals = fake.terminals.map((t) => ({ ...t, status: "working" }));
    fake.commands.hc = (args, options) => {
      if (args[0] !== "interrupt") return typed(args, options);
      interrupted.push(args[1]);
      return hang.includes(args[1]) ? hung : { code: 0, stdout: "", stderr: "" };
    };
    return interrupted;
  };
  return { sent, log, settle, post, byClerk, stop, atWork };
}

/**
 * The reads of a conversation wait until let go, at the latest when the test ends (`count`: only the
 * first so many). `.held()`: how many wait or have waited; a test that holds none tests nothing.
 */
function holdReads(t, count = Infinity) {
  let letGo, held = 0;
  const gate = new Promise((done) => (letGo = done)), real = fake.commands;
  t.after(() => letGo()); // never left hanging: what waits on it would count as busy in the tests after
  fake.commands = new Proxy(real, { get: (all, name) => (!/(^|[\\/])sh(\.exe)?$/.test(String(name)) ? all[name] : (args, options) => {
    const run = () => { const held = fake.commands; fake.commands = real; const p = exec(name, args, options); fake.commands = held; return p; };
    // (Finding the session's file, or reading a big one: a small one is read without a program.)
    return /api-request|ls "\$HOME"\/\.claude\/projects/.test(String(args[1])) && count-- > 0 ? (held++, gate.then(run)) : run();
  }) });
  return Object.assign(letGo, { held: () => held });
}
const soon = (promise, what, ms = 60000) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: still waiting after ${ms} ms`)), ms).unref())]);
const until = async (check, ms = 60000) => { for (const end = Date.now() + ms; !check() && Date.now() < end;) await new Promise((r) => setTimeout(r, 10)); };

test("Stop interrupts every bot at once: none waits for another's interrupt, or for what was said to be read", async (t) => {
  const r = await pair();
  await r.post("@Scout @Clerk look at it");
  await r.log("scout", "on it"); await r.log("clerk", "on it");
  const interrupted = r.atWork(t, ["t1"]);
  const reads = holdReads(t); // one bot's interrupt does not end, and no conversation can be read
  r.stop();
  await until(() => interrupted.length === 2 && reads.held() > 0);
  assert.deepEqual(interrupted.sort(), ["t1", "t2"]);
  assert.ok(reads.held() > 0, "a read was held");
});

test("Stop is done while the conversations are still being read", async (t) => {
  const r = await pair();
  await r.post("@Scout @Clerk look at it");
  await r.log("scout", "on it"); await r.log("clerk", "on it");
  const interrupted = r.atWork(t);
  const reads = holdReads(t);
  await soon(r.stop(), "Stop");
  assert.deepEqual(interrupted.sort(), ["t1", "t2"]);
  await until(() => reads.held() > 0);
  assert.ok(reads.held() > 0, "a read was held");
});

// Both asked; Scout's answer hands the same post to Clerk, who is still on its first turn for it.
test("a member asked twice about one post answers each time", async () => {
  const r = await pair();
  await r.post("@Scout @Clerk look at it");
  await r.log("scout", "done, and @Clerk please check too");
  await r.settle("scout");
  assert.equal(r.sent.t2.length, 2, "handed on to Clerk");
  await r.log("clerk", "my own look", "checked too");
  await r.settle();
  assert.deepEqual(await r.byClerk(false), ["my own look", "checked too"]);
});

test("asked again about one post, and that never reached it: the old answer is not posted again", async () => {
  const r = await pair();
  await r.post("@Scout @Clerk look at it");
  await r.log("clerk", "my own look");
  await r.settle("clerk");
  await r.log("scout", "done, and @Clerk please check too");
  await r.settle("scout");
  assert.equal(r.sent.t2.length, 2, "handed on to Clerk");
  await r.settle(); // its conversation never got the second prompt
  assert.deepEqual(await r.byClerk(false), ["my own look"]);
  assert.match((await r.byClerk(true)).at(-1), /without a reply|Didn't start/);
});

// A question that cuts in while it works: what it said on the way is not the answer to the one before.
test("a progress note is not posted as the answer to the post before the one that cut in", async () => {
  const r = await room();
  await r.log(["asked", 0], ["said", "Let me check the files."], ["tool"], ["queued", 1], ["said", "both answered"]);
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", soFar(ASKED, "Let me check the files.")], ["bravo question", "both answered"]]);
  assert.deepEqual(await r.replies(), ["both answered"]);
});

test("an answer with a tool call after it, then a question cutting in: it stays under its own post, once", async () => {
  const r = await room();
  await r.log(["asked", 0], ["said", "THE PORT IS 8080"], ["tool"], ["said", "Saved to memory."], ["tool"], ["queued", 1], ["said", "THE HOST IS example"]);
  await r.settle();
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", soFar(ASKED, "THE PORT IS 8080", "Saved to memory.")], ["bravo question", "THE HOST IS example"]]);
});

test("stopped in the middle of a turn: the room says so, and no progress note is its reply", async () => {
  const r = await room(["alpha question"]);
  await r.log(["asked", 0], ["said", "Let me check the files."], ["tool"]);
  await r.stop();
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", soFar(STOPPED, "Let me check the files.")]]);
  assert.deepEqual(await r.replies(), []);
});

test("Claude saying it was interrupted counts as stopped, with the room's Stop or without it", async () => {
  const r = await room(["alpha question"]);
  await r.log(["asked", 0], ["said", "Let me ch"], ["typed", "[Request interrupted by user]"]);
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", soFar(STOPPED, "Let me ch")]]);
});

test("stopped before it said anything", async () => {
  const r = await room(["alpha question"]);
  await r.log(["asked", 0], ["tool"], ["typed", "[Request interrupted by user for tool use]"]);
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", "Stopped"]]);
});

test("stopped where Claude records no interrupt, then asked again before the room read it", async () => {
  const r = await room(["alpha question"]);
  const cutShort = [["asked", 0], ["said", "Let me check the files."], ["tool"]];
  await r.log(...cutShort);
  await r.stop();
  await r.post("bravo question");
  await r.log(...cutShort, ["asked", 1], ["said", "bravo answer"]);
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", soFar(STOPPED, "Let me check the files.")], ["bravo question", "bravo answer"]]);
});

test("the room read while Stop is still noting what a bot was on: nothing is shown from half of it", async (t) => {
  const r = await room(["alpha question"]);
  await r.log(["asked", 0], ["said", "Let me check the files."], ["tool"]);
  const letGo = holdReads(t, 1); // Stop's own read hangs; the room's go through
  await r.stop("working", false);
  await until(() => letGo.held() > 0);
  assert.equal(letGo.held(), 1, "Stop's note is waiting for its read");
  await r.settle();
  assert.deepEqual(await r.answers(), []);
  letGo();
  await idle();
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", soFar(STOPPED, "Let me check the files.")]]);
});

test("Stop after it was done, with the room not read yet: its answer is its reply", async () => {
  const r = await room(["alpha question"]);
  await r.log(["asked", 0], ["said", "alpha answer"], ["tool"]);
  await r.stop("idle");
  await r.settle();
  assert.deepEqual(await r.replies(), ["alpha answer"]);
});

test("words with a tool call after them when the turn ran to its end are still its answer", async () => {
  const r = await room();
  await r.log(["asked", 0], ["said", "alpha answer"], ["tool"], ["asked", 1], ["said", "bravo answer"], ["tool"]);
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", "alpha answer"], ["bravo question", "bravo answer"]]);
});

// A second window, or a sidebar with its own copy of the mod, moves the room on too.
test("Stop's hold on a turn is seen by another copy of the mod, and each bot is noted when its own interrupt ends", async (t) => {
  const r = await pair();
  const S = await mod("bots/store.js"), G = await mod("bots/groups.js");
  const other = await import(new URL("../mods/bots/groups.js?second-copy", import.meta.url).href);
  await r.post("@Scout @Clerk look at it");
  // Both said a note on the way and called a tool; Claude logs no interrupt.
  for (const b of await S.listBots()) {
    const file = join(fake.home, ".claude", "projects", "p", `${b.rooms[0].session}.jsonl`);
    mkdirSync(join(file, ".."), { recursive: true });
    const at = (uuid) => ({ uuid, timestamp: new Date().toISOString() });
    await writeFile(file, [
      { type: "user", ...at("u1"), message: { content: r.sent[b.slug === "scout" ? "t1" : "t2"][0] } },
      { type: "assistant", ...at("u2"), message: { content: [{ type: "text", text: "Let me check the files." }] } },
      { type: "assistant", ...at("u3"), message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } },
    ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  }
  const g = (await G.listGroups())[0];
  const file = join(G.groupsRoot(), g.id, "group.json");
  const room = () => JSON.parse(readFileSync(file, "utf8"));
  r.atWork(t, ["t2"]); // Clerk's interrupt lasts the test out
  const typed = fake.commands.hc, heldThen = [];
  fake.commands.hc = (args, options) => { if (args[0] === "interrupt") heldThen.push(Object.keys(room().noting ?? {}).sort()); return typed(args, options); };
  r.stop().catch(() => {});
  // A look that meets the file half written looks again: the fake host writes in place (the real one
  // replaces a file whole).
  let now = null;
  const look = () => { try { return room(); } catch (e) { if (e instanceof SyntaxError) return null; throw e; } };
  await until(() => (now = look())?.cut?.length && !now.noting?.scout);
  assert.deepEqual(heldThen, [["clerk", "scout"], ["clerk", "scout"]], "held in the room's file before any interrupt");
  assert.equal(now?.cut?.length, 1, "Scout is noted with its own interrupt ended");
  const until60 = now.noting.clerk - Date.now();
  assert.ok(until60 > 50000 && until60 <= 60000, `Clerk is still held, for a minute at most: ${until60}`);
  // Both idle to whoever looks, and the second copy moves the turns on.
  fake.terminals = fake.terminals.map((x) => ({ ...x, status: "idle" }));
  const settle = async () => {
    const path = join(G.groupsRoot(), g.id, "turns.json");
    const turns = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify(turns.map((x) => ({ ...x, at: x.at - 60000 }))));
    await other.tick((await other.listGroups())[0], await S.listBots());
  };
  const posts = async (name) => (await G.messages(g)).filter((m) => m.author !== "owner" && m.author.name === name && !m.line);
  await settle();
  assert.deepEqual((await posts("Scout")).map((m) => [m.text, m.partial]), [[soFar(STOPPED, "Let me check the files."), true]]);
  assert.deepEqual(await posts("Clerk"), [], "nothing while its interrupt is still on its way");
  // Should it never end, the hold is over when its time is.
  await writeFile(file, JSON.stringify({ ...room(), noting: { clerk: Date.now() - 1 } }));
  await settle();
  assert.equal((await posts("Clerk")).length, 1);
});

test("a quoted line mentions nobody, also past a U+2028 or U+2029 in it", async () => {
  const G = await mod("bots/groups.js");
  const members = [{ slug: "clerk", name: "Clerk" }];
  for (const sep of ["\u2028", "\u2029"]) {
    assert.deepEqual(G.mentionsOf(`> someone wrote${sep}@Clerk look`, members).bots, []);
    assert.deepEqual(G.mentionsOf(`as asked:\n  > someone wrote${sep}@Clerk look\n@Clerk`, members).bots, ["clerk"]);
  }
});

// (A program's argument is cut short at about 8,000 characters on Windows: a row is not passed as one.)
test("a long reply is kept in the room whole, quotes, backslashes and accents and all", async () => {
  const r = await room(["alpha question"]);
  const long = `ALPHA ${'a "word" \\ and ’ tiếng Việt\n'.repeat(500)}END`;
  await r.log(["asked", 0], ["said", long]);
  await r.settle();
  assert.deepEqual(await r.replies(), [long]);
  await r.post("bravo question");
  await r.log(["asked", 0], ["said", long], ["asked", 1], ["said", "bravo answer"]);
  await r.settle();
  assert.deepEqual(await r.replies(), [long, "bravo answer"], "and the file goes on");
});

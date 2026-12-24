// Which words of a member's conversation are its answer to which of the group's messages.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";

let prompts;
/** A group of one bot that is at its prompt, so each post is typed to it. */
async function room() {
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
  await post("alpha question");
  await post("bravo question");
  return { log, settle, answers };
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
  return { sent, log, settle, post, byClerk };
}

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
  assert.deepEqual(await r.answers(), [["bravo question", "both answered"]]);
});

test("words with a tool call after them when the turn ran to its end are still its answer", async () => {
  const r = await room();
  await r.log(["asked", 0], ["said", "alpha answer"], ["tool"], ["asked", 1], ["said", "bravo answer"], ["tool"]);
  await r.settle();
  assert.deepEqual(await r.answers(), [["alpha question", "alpha answer"], ["bravo question", "bravo answer"]]);
});

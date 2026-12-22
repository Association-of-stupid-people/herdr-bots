// Stuck states, lost updates and failures that must be said.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";

const json = async (p) => JSON.parse(await readFile(p, "utf8"));
const put = async (p, v) => { mkdirSync(join(p, ".."), { recursive: true }); await writeFile(p, typeof v === "string" ? v : JSON.stringify(v)); };
const hcOk = () => ({ code: 0, stdout: "{}", stderr: "" });
const state = (b) => join(fake.home, ".herdr", "bots-state", b.slug);
const old = (p) => execFileSync("touch", ["-d", "1 hour ago", p]);
async function bots(...slugs) {
  reset();
  const S = await mod("bots/store.js");
  for (const s of slugs) await makeBot(s);
  fake.commands.hc = hcOk;
  const all = await S.listBots();
  return [S, ...slugs.map((s) => all.find((b) => b.slug === s))];
}
const live = (b, more = {}) => ({ address: "t1", state: "live", status: "working", labels: { bot: b.slug, chat: "home", ...more } });

test("a worker takes a Windows path, %USERPROFILE% and $HOME", async () => {
  const [S, b] = await bots("scout");
  const W = await mod("bots/work.js");
  const file = join(b.home, "workers", "1.json");
  for (const [project, said] of [["C:\\nowhere", /no folder C:\\nowhere/], ["%USERPROFILE%/nowhere", new RegExp(`no folder ${fake.home}/nowhere`)], ["$HOME/nowhere", new RegExp(`no folder ${fake.home}/nowhere`)]]) {
    await put(file, { n: 1, project, spec: "x", status: "requested" });
    await W.tickWorkers(b, []);
    assert.match((await json(file)).error, said);
  }
});

test("a failed hc send, kill or interrupt is told", async () => {
  const [S, b] = await bots("scout");
  fake.terminals = [live(b)];
  fake.commands.hc = () => ({ code: 1, stdout: "", stderr: "daemon gone" });
  await assert.rejects(S.send(b, "hi"), /daemon gone/);
  await assert.rejects(S.interrupt(b), /daemon gone/);
  await assert.rejects(S.stop(b), /daemon gone/);
});

test("a message isn't dropped silently when no terminal appears", async () => {
  const [S, b] = await bots("scout");
  S.registerAgents([{ key: "sleep", installed: true, run: ["sleep"] }]);
  fake.commands.sleep = () => ({ code: 0, stdout: "", stderr: "" });
  b.agent = "sleep";
  await assert.rejects(S.send(b, "hi"), /not sent/);
});

test("a worker's follow-up that couldn't be sent stays", async () => {
  const [, b] = await bots("scout");
  const W = await mod("bots/work.js");
  const file = join(b.home, "workers", "1.json");
  await put(file, { n: 1, status: "asked", session: "s", folder: fake.home, message: "yes" });
  fake.terminals = [{ ...live(b, { worker: "1" }), status: "idle" }];
  fake.commands.hc = () => ({ code: 1, stdout: "", stderr: "daemon gone" });
  await W.tickWorkers(b, []);
  const d = await json(file);
  assert.equal(d.message, "yes");
  assert.match(d.error, /daemon gone/);
});

test("settling keeps a request that arrives meanwhile, and saves before it mails", async () => {
  const [, a, b] = await bots("asker", "doer");
  const M = await mod("bots/mail.js");
  const path = join(state(b), "requests.json");
  const first = { from: a.slug, fromName: a.name, type: "question", subject: "one", chat: "home", at: Date.now() - 600000 };
  await put(path, [first]);
  let atMail;
  fake.commands.hc = async (args) => {
    if (args[0] === "run") atMail ??= await json(path);
    return hcOk();
  };
  // The second request lands while the first is being looked at.
  const real = fake.terminals;
  let added = false;
  Object.defineProperty(fake, "terminals", { configurable: true, get: () => {
    if (!added) { added = true; const { writeFileSync } = process.getBuiltinModule("node:fs"); writeFileSync(path, JSON.stringify([first, { ...first, subject: "two", at: Date.now() }])); }
    return real;
  } });
  await M.settleRequests(b, [a, b]);
  assert.deepEqual((await json(path)).map((r) => r.subject), ["two"]);
  assert.deepEqual(atMail.map((r) => r.subject), ["two"]);
});

test("a one-time automation that didn't start is kept", async () => {
  const [, b] = await bots("scout");
  const R = await mod("bots/runs.js");
  const file = join(b.home, "automations", "call.json");
  await put(file, { name: "Call", at: "2020-01-01T09:00", prompt: "call" });
  b.paused = false;
  // Nothing can be sent or kept.
  fake.commands.hc = () => ({ code: 1, stdout: "", stderr: "daemon gone" });
  mkdirSync(join(state(b), "mail-queue.jsonl"), { recursive: true });
  const failed = await R.runDue(b);
  assert.match(failed[0].text, /couldn't start/);
  assert.ok(existsSync(file));
});

test("claimed files left behind are recovered", async () => {
  const [, a, b] = await bots("asker", "doer");
  const W = await mod("bots/work.js"), M = await mod("bots/mail.js"), R = await mod("bots/runs.js");
  const sending = join(a.home, "outbox", ".sending-1.json"), doing = join(a.home, "requests", ".doing-look-around.json"), ran = join(a.home, "automations", ".ran-r.json");
  await put(sending, { to: "Doer", body: "hello" });
  await put(doing, { on: true });
  await put(ran, { name: "R", at: "2020-01-01T09:00", prompt: "do" });
  for (const p of [sending, doing, ran]) old(p);
  await M.deliverOutbox(a, [a, b]);
  const did = await W.processRequests(a);
  await R.runDue(a);
  assert.equal(did[0].kind, "look");
  for (const p of [sending, doing, ran]) assert.ok(!existsSync(p), p);
  // One just claimed by another copy is left alone.
  await put(sending, { to: "Doer", body: "again" });
  await M.deliverOutbox(a, [a, b]);
  assert.ok(existsSync(sending));
});

test("a worker left starting is picked up", async () => {
  const [, b] = await bots("scout");
  const W = await mod("bots/work.js");
  const file = join(b.home, "workers", "1.json");
  await put(file, { n: 1, status: "starting", starting: Date.now() - 3600000, spec: "x" });
  await W.tickWorkers(b, []);
  assert.equal((await json(file)).status, "failed");
  await put(file, { n: 1, status: "starting", starting: Date.now() - 180000, spec: "x" });
  fake.terminals = [live(b, { worker: "1" })];
  await W.tickWorkers(b, []);
  assert.equal((await json(file)).status, "running");
});

test("a group turn that never started says so; hand-off bookkeeping that fails is said", async () => {
  const [, a, b] = await bots("asker", "doer");
  const G = await mod("bots/groups.js");
  const g = await G.createGroup("Room", [a, b]);
  const dir = join(G.groupsRoot(), g.id);
  await put(join(dir, "turns.json"), [{ bot: a.slug, root: 1, at: Date.now() - 60000 }]);
  await G.tick(g, [a, b]);
  assert.match((await G.messages(g)).at(-1).text, /Didn't start/);
  // turns.json can't be written
  const { rm } = await import("node:fs/promises");
  await rm(join(dir, "turns.json")); mkdirSync(join(dir, "turns.json"));
  await G.post(g, "@Asker hi", [a, b]).catch(() => {});
  assert.ok((await G.messages(g)).some((m) => /won't show here/.test(m.text)));
});

test("a broken bot.json is named, and the other bots stay", async () => {
  const [S] = await bots("scout");
  await put(join(fake.home, ".herdr", "bots", "broken", "bot.json"), "{oops");
  const all = await S.listBots();
  assert.deepEqual(all.map((b) => b.slug), ["scout"]);
  assert.equal(S.listBots.problems[0].slug, "broken");
});

test("saving a bot doesn't undo what another copy wrote", async () => {
  const [S, b] = await bots("scout");
  await put(join(b.home, "bot.json"), { ...(await json(join(b.home, "bot.json"))), color: "#000000" });
  await S.addChat(b, "Side");
  await S.saveMeta(b, { paused: true });
  const d = await json(join(b.home, "bot.json"));
  assert.deepEqual([d.color, d.chats.length, d.paused], ["#000000", 1, true]);
});

// A deleted bot against the new chat's drafts, queue, pictures and held mail, and what the last review
// of the dialogs left.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot, createContext, idle } from "./support/harness.mjs";

const S = await mod("bots/store.js"), T = await mod("bots/trash.js"), K = await mod("bots/keeper.js");
const M = await mod("bots/mail.js"), Q = await mod("bots/queue.js"), D = await mod("bots/drafts.js"), N = await mod("bots/create.js");

const botDir = (slug) => join(fake.home, ".herdr", "bots", slug);
const stateOf = (slug, name) => join(fake.home, ".herdr", "bots-state", slug, name);
const thumbs = () => join(fake.appHome, "bot-thumbs");
const write = (path, data) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data)); };
const old = (path, days = 1) => { const at = new Date(Date.now() - days * 86400000); utimesSync(path, at, at); };

/** Scout, with a draft that has a picture, its thumbnail made long ago, and a queued message. */
async function scout() {
  reset();
  await makeBot("scout", { first: false });
  const [b] = await S.listBots();
  const picture = { id: "01234567-89ab-4cde-8f01-23456789abcd", kind: "image", path: `${b.home}/attachments/a.png`, name: "a.png", stored: true };
  write(D.draftPath(b, "home"), { text: "not sent", attachments: [picture] });
  const thumb = join(fake.appHome, D.thumbName(b, picture));
  write(thumb, "x");
  old(thumb);
  await Q.createQueue({ seen: async () => 0 }).add(b, "home", "queued");
  return { b, thumb };
}
async function look(bots) {
  // (A new copy each time: it takes the job at once.)
  const state = join(fake.home, ".herdr", "bots-state");
  for (const f of existsSync(state) ? readdirSync(state) : []) if (f.startsWith("keeper-")) rmSync(join(state, f));
  const keeper = K.createKeeper({ me: `k${Math.random()}`, rank: 2, bots: () => bots }), cx = createContext();
  keeper.tick(cx);
  for (let i = 0; i < 8; i++) { await idle(); await Promise.all(cx.spawned); }
}

test("a deleted bot's drafts, queue and pictures wait for the Undo, and go only with the bot", async () => {
  const { b, thumb } = await scout();
  await makeBot("ann");
  const at = Date.now();
  await T.deleteBot(b, at);
  await look(await S.listBots());
  assert.ok(existsSync(thumb), "the picture of its draft is kept while Undo can be pressed");
  assert.ok(existsSync(D.draftPath(b, "home")) && existsSync(stateOf("scout", "queue-home.json")));
  // Undo is over.
  write(S.deletionPath("scout"), { at: at - T.KEEP });
  await S.saveMeta(b, { deletedAt: at - T.KEEP });
  await look(await S.listBots());
  assert.ok(!existsSync(botDir("scout")), "put away");
  for (const gone of [thumb, D.draftPath(b, "home"), stateOf("scout", "queue-home.json")]) assert.ok(!existsSync(gone), gone);
});

test("held mail of a bot deleted as it is being sent is not counted as a failed try", async () => {
  reset();
  await makeBot("scout", { first: false });
  const [b] = await S.listBots();
  const queue = stateOf("scout", "mail-queue.jsonl");
  write(queue, `${JSON.stringify({ at: 1, chat: "home", text: "held", tries: 4, triedAt: 1 })}\n`);
  // Deleted right after the row is taken off the queue, before the send looks.
  let deleted = false;
  fake.log.notify.length = 0;
  const read = () => readFileSync(queue, "utf8");
  const mark = () => {
    if (deleted || read().includes("held")) return;
    deleted = true;
    write(S.deletionPath("scout"), { at: 5 });
    writeFileSync(join(botDir("scout"), "bot.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(botDir("scout"), "bot.json"), "utf8")), deletedAt: 5 }));
  };
  fake.afterWrite = mark;
  await M.flush(b);
  fake.afterWrite = null;
  assert.ok(deleted, "the delete came in between");
  assert.equal(fake.log.notify.length, 0, "not given up");
  const [row] = read().split("\n").filter(Boolean).map(JSON.parse);
  assert.deepEqual([row.text, row.tries], ["held", 4]);
});

test("mail too long to type, for a deleted bot, is held whole and no file is written into its folder", async () => {
  reset();
  await makeBot("scout", { first: false });
  const [b] = await S.listBots();
  await T.deleteBot(b, Date.now());
  const long = `[Herdr from Ann · status] ${"word ".repeat(8000)}`;
  assert.equal(await M.mail(b, long), "held");
  assert.ok(!existsSync(join(botDir("scout"), "inbox")), "nothing written into the folder");
  const [row] = readFileSync(stateOf("scout", "mail-queue.jsonl"), "utf8").split("\n").filter(Boolean).map(JSON.parse);
  assert.equal(row.text, long);
});

// ---- what the last review of the dialogs left ----

test("Undo of one bot pressed in two windows at once keeps its name", async () => {
  for (let wait = 0; wait < 12; wait++) {
    reset();
    await makeBot("ann");
    const [b] = await S.listBots(), at = Date.now();
    await T.deleteBot(b, at);
    const undo = () => T.restoreBot({ key: "ann", at }).catch(() => null);
    await Promise.all([undo(), new Promise((r) => setTimeout(r, wait * 25)).then(undo)]);
    assert.equal((await S.listBots())[0].name, "Ann", `${wait * 25} ms apart`);
  }
});

test("a bot that couldn't be made leaves no folder behind", async () => {
  reset();
  await assert.rejects(N.createBot({ name: "Fail", mascot: "a", color: "#fff", copy: { from: `${fake.home}/nowhere`, to: "old" } }, []), /copy/i);
  assert.ok(!existsSync(botDir("fail")), "nothing left");
  assert.equal(await N.createBot({ name: "Fail", mascot: "a", color: "#fff" }, []), "fail");
});

test("kept words that were never saved are dropped after thirty days, as their flag is", async () => {
  reset();
  await makeBot("scout");
  const file = stateOf("scout", "unsaved/soul.json"), fresh = stateOf("scout", "unsaved/memory.json");
  write(file, { born: null, text: "a", disk: "b" });
  write(fresh, { born: null, text: "a", disk: "b" });
  old(file, 31);
  old(fresh, 2);
  await look(await S.listBots());
  assert.deepEqual(readdirSync(stateOf("scout", "unsaved")), ["memory.json"]);
});

test("mail to a name two bots carry goes to neither: the sender is told their folders", async () => {
  reset();
  await makeBot("ann", { name: "Ann", first: false }); await makeBot("ann-2", { name: "Ann", first: false }); await makeBot("bob", { first: false });
  const bots = await S.listBots(), of = (slug) => bots.find((x) => x.slug === slug);
  const sent = [];
  fake.commands.hc = (args) => { if (args[0] === "send") sent.push([args[2], args[3]]); return { code: 0, stdout: "{}", stderr: "" }; };
  fake.terminals = bots.map((b) => ({ address: `t-${b.slug}`, state: "live", status: "idle", labels: { bot: b.slug, chat: "home" } }));
  write(join(botDir("bob"), "outbox", "1.json"), { to: "Ann", subject: "s", body: "which one" });
  await M.deliverOutbox(of("bob"), bots);
  assert.deepEqual(sent.map(([to]) => to), ["t-bob"]);
  for (const slug of ["ann-2", "ann"]) assert.match(sent[0][1], new RegExp(`[(, ]${slug}[,)]`));
  // By folder, each is still reached.
  write(join(botDir("bob"), "outbox", "2.json"), { to: "ann-2", subject: "s", body: "you" });
  await M.deliverOutbox(of("bob"), bots);
  assert.equal(sent.at(-1)[0], "t-ann-2");
});

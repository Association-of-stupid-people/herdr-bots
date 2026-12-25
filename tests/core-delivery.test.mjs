// Delivery: store.js send() owns it, so nothing is lost, doubled or said to have failed when it hasn't.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, mod, makeBot, idle , createContext } from "./support/harness.mjs";
import { view } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

const state = () => join(fake.home, ".herdr", "bots-state", "scout");
const queued = () => { try { return readFileSync(join(state(), "mail-queue.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse); } catch { return []; } };
const live = (chat = "home", address = `t-${chat}`, status = "working") => ({ address, state: "live", status, labels: { bot: "scout", chat } });
const logged = (session, lines) => {
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${session}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
};
const said = (text, at = new Date().toISOString(), uuid = `u${Math.random()}`) => ({ type: "user", uuid, timestamp: at, message: { role: "user", content: text } });
let n = 0;
const sid = () => `44444444-4444-4444-4444-${String(++n).padStart(12, "0")}`;

/** A bot on a machine whose hc records what it is told; `run` makes its terminal appear, as hc's does. */
async function scout(meta = {}) {
  const m = await view("view");
  await makeBot("scout", { first: false, session: sid(), ...meta });
  const S = await mod("bots/store.js"), Mail = await mod("bots/mail.js"), W = await mod("bots/work.js");
  const [b] = await S.listBots();
  m.v.bots = [b]; m.v.sel = "scout"; m.v.chat = "home"; m.v.itemsBy.scout = []; m.v.workersBy.scout = []; m.v.purpose.scout = "";
  const hc = { runs: [], sends: [], fail: () => null };
  fake.commands.hc = (args) => {
    const bad = hc.fail(args);
    if (bad) return bad;
    if (args[0] === "run") {
      const chat = args.find((a) => a.startsWith("chat="))?.slice(5) ?? "home", address = `t${hc.runs.push(args)}`;
      fake.terminals = [...fake.terminals, live(chat, address)];
      return { code: 0, stdout: JSON.stringify({ address }), stderr: "" };
    }
    if (args[0] === "send") hc.sends.push({ to: args[2], text: args[3] });
    if (args[0] === "kill") fake.terminals = fake.terminals.filter((t) => t.address !== args[1]);
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const prompt = (run) => run[run.indexOf("--", run.indexOf("--") + 1) + 1];
  return { ...m, S, Mail, W, b, hc, prompt };
}
const late = { code: 124, stdout: "", stderr: "" };

test("A: a message sent again keeps one context block and one time, and stays in the conversation", async () => {
  const { S, b, hc } = await scout();
  fake.terminals = [live()];
  await S.send(b, "[Herdr time: 2026-01-01 09:00 Thu]\n<herdr_context>\n[Herdr mark: results 1]\nold news\n</herdr_context>\n[Herdr from Clerk · question] help");
  const { text } = hc.sends[0];
  assert.equal(text.match(/\[Herdr time:/g).length, 1, text);
  assert.equal(text.match(/<herdr_context>/g).length, 1, text);
  assert.match(text, /old news/);
  logged(b.session, [said(text)]);
  const [item] = await S.claudeTranscript(b.session);
  assert.deepEqual([item?.kind, item?.from], ["mail", "Clerk"]);
});

test("B: two messages to a stopped chat start one agent", async () => {
  const { S, b, hc, prompt } = await scout();
  await Promise.all([S.send(b, "from the owner", "home", { owner: true }), S.send(b, "[Herdr worker #1 finished] done")]);
  assert.equal(hc.runs.length, 1);
  assert.match(prompt(hc.runs[0]), /from the owner/);
  assert.match(hc.sends[0]?.text ?? "", /worker #1/);
});

test("B: another window starting it means held, not lost or unsure, and an old lock expires", async () => {
  const { Mail, b, hc } = await scout();
  const lock = join(fake.home, ".herdr", "bots-state", "send-scout-home.lock");
  mkdirSync(lock, { recursive: true });
  assert.equal(await Mail.mail(b, "hello"), "held");
  assert.equal(hc.runs.length, 0);
  assert.deepEqual(queued().map((r) => r.text), ["hello"]);
  const { utimesSync } = await import("node:fs");
  utimesSync(lock, new Date(0), new Date(0));
  await Mail.flush(b);
  assert.equal(hc.runs.length, 1);
});

test("C: Try again resends what a chat was started with, until a turn has logged it", async () => {
  const { v, cx, S, b, hc, prompt } = await scout();
  await S.send(b, "[Herdr schedule: digest]\nsummarise");
  v.retryStart(b, cx, "t1");
  await idle();
  assert.equal(hc.runs.length, 2);
  assert.match(prompt(hc.runs[1]), /\[Herdr schedule: digest\]\nsummarise/);
  logged(b.session, [said(prompt(hc.runs[1]))]);
  assert.equal(await S.unanswered(b, "home"), null);
});

test("D: a question still held is not reported as never started", async () => {
  const { Mail, b } = await scout();
  await makeBot("clerk");
  const S = await mod("bots/store.js"), bots = await S.listBots();
  const clerk = bots.find((x) => x.slug === "clerk");
  b.paused = true;
  await Mail.mail(b, "[Herdr from Clerk · question] help");
  b.paused = false;
  mkdirSync(state(), { recursive: true });
  writeFileSync(join(state(), "requests.json"), JSON.stringify([{ from: "clerk", fromName: "Clerk", type: "question", subject: "s", chat: "home", at: Date.now() - 600000 }]));
  await Mail.settleRequests(b, [b, clerk]);
  assert.equal(JSON.parse(readFileSync(join(state(), "requests.json"), "utf8")).length, 1);
});

test("E: mail for a removed side chat goes to the Home Chat, label and session alike", async () => {
  const { S, b, hc } = await scout();
  await S.send(b, "for the old chat", "cgone");
  assert.ok(hc.runs[0].includes("chat=home"), hc.runs[0].join(" "));
  assert.ok(hc.runs[0].includes(b.session));
});

test("F: one chat that can't be told about items doesn't lose the others", async () => {
  const { S, b, hc } = await scout({ chats: [{ id: "c1", title: "Side", session: sid() }] });
  fake.terminals = [live(), live("c1")];
  hc.fail = (args) => (args[0] === "send" && args[2] === "t-home" ? late : null);
  mkdirSync(join(b.home, "items"), { recursive: true });
  for (const [i, chat] of [[1, "home"], [2, "c1"]]) writeFileSync(join(b.home, "items", `${i}.json`), JSON.stringify({ n: i, title: `T${i}`, status: "working", chat }));
  const items = await S.listItems(b, []);
  await assert.rejects(S.setItemStatus(b, items.sort((x, y) => x.n - y.n), "done"));
  assert.deepEqual(hc.sends.map((s) => s.to), ["t-c1"]);
});

test("G: a slash command the owner typed goes bare; the same words from a worker don't", async () => {
  const { S, b, hc } = await scout();
  fake.terminals = [live()];
  await S.send(b, "/compact", "home", { owner: true });
  await S.send(b, "/compact");
  await S.send(b, "/etc/hosts is wrong", "home", { owner: true });
  assert.equal(hc.sends[0].text, "/compact");
  assert.match(hc.sends[1].text, /^\[Herdr time:/);
  assert.match(hc.sends[2].text, /^\[Herdr time:/);
});

test("a paused bot's stuck chat is ended and its message held", async () => {
  const { v, S, b, hc } = await scout();
  logged(b.session, [said("do it")]);
  fake.terminals = [live()];
  b.paused = true;
  await v.restart(b, "home", fake.terminals[0]);
  assert.deepEqual([hc.runs.length, fake.terminals.length, queued().map((r) => r.text)], [0, 0, ["do it"]]);
});

test("after a usage limit, a send that failed is tried again", async () => {
  const { v, b, hc } = await scout();
  fake.terminals = [live()];
  const { setShared, shared } = await import("./support/herdr.mjs");
  setShared("bots.limit", { scout: { chat: "home", reset: Date.now() - 1000 } });
  hc.fail = (args) => (args[0] === "send" ? { code: 1, stdout: "", stderr: "gone" } : null);
  await assert.rejects(v.continueLimited(b));
  assert.ok(!shared("bots.limit").scout.continued);
  hc.fail = () => null;
  await v.continueLimited(b);
  assert.equal(hc.sends.length, 1);
});

test("a greeting that took too long is not given again on the next pick", async () => {
  const { v, cx, b, hc } = await scout({ first: true });
  let runs = 0;
  hc.fail = (args) => (args[0] === "run" ? (runs++, late) : null);
  await v.greet(b, cx);
  await v.greet(b, cx);
  assert.equal(runs, 1);
});

test("a comment that took too long is not said to be unsent, nor handed back", async () => {
  const { v, cx, b, hc } = await scout();
  fake.terminals = [live()];
  writeFileSync(join(b.home, "items", "1.json"), JSON.stringify({ n: 1, title: "T", status: "working" }));
  const S = await mod("bots/store.js");
  const [item] = await S.listItems(b, []);
  v.item = 1;
  hc.fail = (args) => (args[0] === "send" ? late : null);
  v.comment(b, item, "my words", cx);
  await idle();
  assert.doesNotMatch(v.note ?? "", /Not sent/);
  assert.match(v.note ?? "", /may still go through/);
  assert.notEqual(v.reply.value(), "my words");
});

test("new mail doesn't overtake held mail, and one failing chat doesn't block the others", async () => {
  const { Mail, b, hc } = await scout({ chats: [{ id: "c1", title: "Side", session: sid() }] });
  fake.terminals = [live(), live("c1")];
  await Mail.hold(b, "first", "home");
  await Mail.mail(b, "second");
  assert.deepEqual(hc.sends.map((s) => s.text.split("\n").pop()), ["first", "second"]);
  hc.sends.length = 0;
  await Mail.hold(b, "stuck", "home");
  await Mail.hold(b, "free", "c1");
  hc.fail = (args) => (args[0] === "send" && args[2] === "t-home" ? { code: 1, stdout: "", stderr: "no" } : null);
  await Mail.flush(b);
  assert.deepEqual(hc.sends.map((s) => s.to), ["t-c1"]);
  assert.deepEqual(queued().map((r) => r.text), ["stuck"]);
});

test("the same words sent twice are shown twice", async () => {
  const { S, b } = await scout();
  const at = new Date().toISOString();
  logged(b.session, [said("go on", at, "a"), { type: "attachment", uuid: "b", timestamp: at, attachment: { type: "queued_command", commandMode: "prompt", prompt: "go on", source_uuid: "c" } }]);
  assert.equal((await S.claudeTranscript(b.session)).length, 2);
});

// A chat started by a worker's report, stuck starting.
const stuck = async () => {
  const m = await scout();
  await m.S.send(m.b, "[Herdr worker #1 finished] the report");
  return m;
};
const typed = (v) => { v.pending = [{ text: "and hurry", at: Date.now(), sent: Date.now(), seen: new Set() }]; };

test("Try again sends the report the chat was started with, then what the owner typed", async () => {
  const { v, cx, b, hc, prompt } = await stuck();
  typed(v);
  v.retryStart(b, cx, "t1");
  await idle();
  assert.equal(hc.runs.length, 2);
  assert.match(prompt(hc.runs[1]), /the report/);
  assert.match(hc.sends.map((s) => s.text).join(), /and hurry/);
});

test("Try again that can't start holds the report", async () => {
  const { v, cx, b, hc } = await stuck();
  hc.fail = (args) => (args[0] === "run" ? { code: 1, stdout: "", stderr: "no" } : null);
  v.retryStart(b, cx, "t1");
  await idle();
  assert.deepEqual(queued().map((r) => r.text), ["[Herdr worker #1 finished] the report"]);
});

test("a Continue that can't be sent is told once, and given up after the reset", async () => {
  const { v, b, hc } = await scout();
  fake.terminals = [live()];
  const { setShared, shared } = await import("./support/herdr.mjs");
  let tries = 0;
  hc.fail = (args) => (args[0] === "send" ? (tries++, { code: 1, stdout: "", stderr: "gone" }) : null);
  setShared("bots.limit", { scout: { chat: "home", reset: Date.now() - 1000 } });
  await assert.rejects(v.continueLimited(b));
  await v.continueLimited(b); // tried again, not said again
  assert.equal(tries, 2);
  setShared("bots.limit", { scout: { ...shared("bots.limit").scout, reset: Date.now() - 11 * 60000 } });
  await v.continueLimited(b);
  assert.deepEqual([tries, shared("bots.limit").scout], [2, undefined]);
});

test("two copies that both think they lead send one Continue", async () => {
  const { v, b, hc } = await scout();
  fake.terminals = [live()];
  const { setShared, shared } = await import("./support/herdr.mjs");
  const reset = (Math.floor(Date.now() / 1000) - 5) * 1000;
  setShared("bots.limit", { scout: { chat: "home", reset } });
  await Promise.all([v.continueLimited(b), v.continueLimited(b)]);
  await v.continueLimited(b);
  assert.equal(hc.sends.length, 1);
  // The second one's look at the turn that hit the limit does not arm it again.
  logged(b.session, [said("do it"), { type: "assistant", uuid: "lim", timestamp: new Date().toISOString(), isApiErrorMessage: true, message: { content: [{ type: "text", text: `Claude AI usage limit reached|${reset / 1000}` }] } }]);
  const cx = createContext();
  v.turnEnded(b, S_HOME(v, b), cx);
  await idle();
  await Promise.all(cx.spawned);
  assert.equal(shared("bots.limit").scout.continued, true);
  await v.continueLimited(b);
  assert.equal(hc.sends.length, 1);
});
const S_HOME = () => ({ id: "home", title: "Home Chat" });

test("a Continue whose sender died with it goes later, once", async () => {
  const { v, b, hc } = await scout();
  fake.terminals = [live("home", "t-home", "idle")];
  const { setShared, shared } = await import("./support/herdr.mjs");
  setShared("bots.limit", { scout: { chat: "home", reset: Date.now() - 1000 } });
  const real = v.sendTo;
  v.sendTo = () => new Promise(() => {}); // the app dies while it is on its way
  v.goOnAfterLimit(b);
  await idle();
  assert.ok(!shared("bots.limit").scout.continued, "nothing says it went");
  v.sendTo = real;
  setShared("bots.limit", { scout: { ...shared("bots.limit").scout, sending: Date.now() - 31000 } });
  await v.continueLimited(b);
  await v.continueLimited(b);
  assert.equal(hc.sends.length, 1);
  assert.equal(shared("bots.limit").scout.continued, true);
});

test("a folder at the top of the disk is not a slash command", async () => {
  const { S } = await scout();
  for (const text of ["/tmp is full", "/home", "/usr has no space", "/etc/hosts", "/Users is slow", "/var\nfills up"]) assert.ok(!S.isCommand(text), text);
  for (const text of ["/compact", "/model opus", "/run", "/tmp-clean now"]) assert.ok(S.isCommand(text), text);
});

test("a send that never ends is passed after a while, not for ever in the way", async () => {
  const { S, b, hc } = await scout();
  fake.terminals = [live()];
  S.addRider((_b, _chat, opts) => (opts.hang ? new Promise(() => {}) : ""));
  S.send(b, "stuck", "home", { hang: true });
  const next = S.send(b, "next");
  const { sweep } = await mod("bots/win.js");
  await idle();
  assert.equal(hc.sends.length, 0);
  sweep(Date.now() + 6 * 60000);
  sweep(Date.now() + 6 * 60000 + 6000);
  await idle();
  assert.equal(hc.sends.length, 1, "still waiting behind the one that hangs");
  await next;
  assert.match(hc.sends[0].text, /next$/);
});

test("a held command of the owner's stays the owner's", async () => {
  const { v, S, Mail, b, hc } = await scout();
  await S.send(b, "/compact", "home", { owner: true }); // the chat is started with it
  b.paused = true;
  await v.restart(b, "home", fake.terminals[0]);
  b.paused = false;
  fake.terminals = [live()];
  await Mail.flush(b);
  assert.equal(hc.sends[0]?.text, "/compact");
});

// Items, waits and side chats left behind, hand-overs, and what 0.3.0 took over from Orca's fixes.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, command, idle } from "./support/harness.mjs";
import { view } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

const json = async (p) => JSON.parse(await readFile(p, "utf8"));
const put = async (p, v) => { mkdirSync(join(p, ".."), { recursive: true }); await writeFile(p, typeof v === "string" ? v : JSON.stringify(v)); };
const state = (b, f = "") => join(fake.home, ".herdr", "bots-state", b.slug, f);
const hours = (n) => new Date(Date.now() - n * 3600000);
const age = (p, h) => utimesSync(p, hours(h), hours(h));
const iso = (ms) => new Date(ms - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19);
let sent;
async function bots(...slugs) {
  reset();
  const S = await mod("bots/store.js");
  for (const s of slugs) await makeBot(s);
  sent = [];
  fake.commands.hc = (args) => { sent.push(args); return { code: 0, stdout: "{}", stderr: "" }; };
  const all = await S.listBots();
  return [S, ...slugs.map((s) => all.find((b) => b.slug === s))];
}
const said = () => sent.filter((a) => a[0] === "run" || a[0] === "send").map((a) => a[a.length - 1]).join("\n---\n");
const item = (b, n, more) => put(join(b.home, "items", `${n}.json`), { n, title: `T${n}`, status: "working", activity: [], ...more });
const itemAt = (b, n) => json(join(b.home, "items", `${n}.json`));
async function session(id, rows) {
  const file = join(fake.home, ".claude", "projects", "p", `${id}.jsonl`);
  await put(file, rows.map(([type, text, at, more], i) => JSON.stringify({ type, uuid: `${id}-${i}`, timestamp: new Date(at ?? Date.now()).toISOString(),
    message: { content: type === "user" ? text : [{ type: "text", text }] }, ...more })).join("\n") + "\n");
  return file;
}

test("a bot can't close an item with a live worker, a wait or an open pull request; the owner can", async () => {
  const [S, b] = await bots("scout");
  const C = await mod("bots/care.js");
  for (const n of [1, 2, 3, 4]) await item(b, n, n === 3 ? { links: ["https://github.com/a/b/pull/7"] } : {});
  await put(join(b.home, "workers", "1.json"), { n: 1, item: 1, title: "W", status: "running" });
  await put(join(b.home, "workers", "2.json"), { n: 2, item: 3, title: "P", status: "finished", pr: { url: "https://github.com/a/b/pull/7", state: "open", at: Date.now() } });
  await put(join(b.home, "automations", "ci.json"), { name: "CI check", item: 2, at: iso(Date.now() + 3600000), prompt: "look" });
  assert.deepEqual(await C.guardCloses(b, await S.listItems(b)), []);
  for (const n of [1, 2, 3, 4]) await item(b, n, { status: "done", close_note: "x", ...(n === 3 ? { links: ["https://github.com/a/b/pull/7"] } : {}) });
  assert.deepEqual((await C.guardCloses(b, await S.listItems(b))).sort(), [1, 2, 3]);
  assert.equal((await itemAt(b, 1)).status, "working");
  assert.equal((await itemAt(b, 4)).status, "done");
  assert.match(said(), /can't be closed yet/);
  assert.match(said(), /worker 1 "W" is running/);
  await S.setItemStatus(b, (await S.listItems(b)).filter((i) => i.n === 1), "done");
  assert.deepEqual(await C.guardCloses(b, await S.listItems(b)), []);
  assert.equal((await itemAt(b, 1)).status, "done");
});

test("an item handed on is in one place, even when the app closed half way", async () => {
  const [S, a, b] = await bots("asker", "doer");
  await item(a, 1, { chat: "c1" });
  await item(b, 1, {});
  assert.deepEqual(await S.reassignItem(a, (await S.listItems(a))[0], b), { slug: "doer", n: 2 });
  assert.equal((await itemAt(a, 1)).moved_to, "doer");
  assert.equal((await itemAt(b, 2)).title, "T1");
  assert.match(said(), /Item 2 "T1" is yours now/);
  // Cut short: once before the copy was written, once after.
  await put(join(a.home, "items", ".moving-5.json"), { n: 5, title: "back", handoff: { id: "x", to: "doer" } });
  await put(join(a.home, "items", ".moving-6.json"), { n: 6, title: "gone", handoff: { id: "y", to: "doer" } });
  await item(b, 3, { handoff: { id: "y" } });
  for (const f of [".moving-5.json", ".moving-6.json"]) age(join(a.home, "items", f), 1);
  await S.recoverMoves(a, [a, b]);
  assert.deepEqual(readdirSync(join(a.home, "items")).sort(), ["1.json", "5.json", "6.json"]);
});

test("an item goes back to the owner, by a bot's request too; a live worker holds it", async () => {
  const [S, a, b] = await bots("asker", "doer");
  const W = await mod("bots/work.js");
  await item(a, 1, {});
  await item(a, 2, {});
  await put(join(a.home, "workers", "1.json"), { n: 1, item: 2, status: "running" });
  await assert.rejects(S.reassignItem(a, (await S.listItems(a)).find((i) => i.n === 2), b), /worker is still on #2/);
  await put(join(a.home, "requests", "reassign.json"), { item: 1, to: "owner", note: "yours" });
  await W.processRequests(a, [a, b]);
  const [, one] = await S.listItems(a);
  assert.deepEqual([one.n, one.assignee, one.status], [1, "owner", "needs_you"]);
  await S.commentItem(a, one, "do it");
  assert.equal((await S.listItems(a))[1].assignee, "");
});

test("a Waiting item with only a note is checked on once, after 3 days", async () => {
  const [S, b] = await bots("scout");
  const C = await mod("bots/care.js");
  await item(b, 1, { status: "waiting", waiting_on: "CI" });
  await item(b, 2, { status: "waiting", waiting_on: "a review" });
  await put(join(b.home, "automations", "w.json"), { name: "W", item: 2, at: iso(Date.now() + 999999), prompt: "x" });
  for (const n of [1, 2]) age(join(b.home, "items", `${n}.json`), 24 * 4);
  for (let i = 0; i < 2; i++) await C.checkBacks(b, await S.listItems(b), []);
  assert.equal((await itemAt(b, 1)).activity.length, 1);
  assert.equal((await itemAt(b, 2)).activity.length, 0);
  assert.equal(said().split("Waited 3 days").length - 1, 1);
});

test("side chats close when finished or quiet, never while they owe something, and open again", async () => {
  const [S, b] = await bots("scout");
  const C = await mod("bots/care.js");
  const chat = (id, days) => ({ id, title: id, session: `s-${id}`, created: iso(Date.now() - days * 86400000) });
  const list = ["done", "quiet", "fresh", "draft", "selected", "mail", "asked", "unheard", "queued"];
  await S.saveMeta(b, { chats: list.map((id) => chat(id, id === "done" || id === "fresh" ? 0 : 30)) });
  for (const id of list) {
    const file = await session(`s-${id}`, id === "unheard" ? [["user", "hi"]] : [["user", "hi"], ["assistant", "hello"]]);
    if (id !== "fresh" && id !== "done") age(file, 24 * 10);
  }
  await item(b, 1, { status: "done", chat: "done" });
  await item(b, 2, { status: "needs_you", chat: "asked" });
  await put(state(b, "mail-queue.jsonl"), `${JSON.stringify({ chat: "mail", text: "x" })}\n`);
  await put(state(b, "queue-queued.json"), JSON.stringify({ paused: false, sentAt: 0, items: [{ id: "1", text: "later", state: "waiting", at: 1 }] }));
  await put(state(b, "queue-quiet.json"), JSON.stringify({ paused: false, sentAt: 0, items: [] })); // nothing waits in it
  await put(join(fake.home, ".herdr", "bots-state", "chats-since"), String(Date.now() - 60 * 86400000));
  fake.shared.set("bots.views", { one: { at: Date.now(), chat: "scout/selected", drafts: ["scout/draft"] } });
  assert.deepEqual((await C.closeChats(b, await S.listItems(b))).sort(), ["done", "quiet"]);
  assert.deepEqual(S.closedChats(b).map((c) => c.session).sort(), ["s-done", "s-quiet"]);
  await S.reopenChat(b, "quiet");
  assert.equal(S.chatsOf(b).find((c) => c.id === "quiet").session, "s-quiet");
  assert.equal(S.closedChats(b).length, 1);
  // What is sent to a closed chat opens it, not the Home Chat.
  await S.send(b, "more", "done");
  assert.ok(S.chatsOf(b).some((c) => c.id === "done"));
  assert.ok(sent.some((a) => a[0] === "run" && a.includes("chat=done") && a.includes("s-done")));
});

test("a side chat's turn that failed for good is told in the Home Chat once", async () => {
  const [, b] = await bots("scout");
  const C = await mod("bots/care.js");
  const c = { id: "c1", title: "Release" }, asked = { id: "u", kind: "user" };
  assert.equal(await C.sideFailed(b, c, asked, [{ id: "l", kind: "limit" }]), false);
  assert.equal(await C.sideFailed(b, c, asked, [{ id: "a", kind: "text", text: "Not logged in · Please run /login", error: true }]), false);
  assert.equal(await C.sideFailed(b, c, asked, [{ id: "e", kind: "text", text: "API Error: 500", error: true }]), true);
  assert.equal(await C.sideFailed(b, c, asked, [{ id: "e", kind: "text", text: "API Error: 500", error: true }]), false);
  assert.equal(await C.sideFailed(b, c, { id: "u2", kind: "user" }, []), true);
  assert.match(said(), /side chat "Release"/);
});

test("group mentions: links, overlapping names, a path first, and /compact", async () => {
  const [, a, b] = await bots("code", "review");
  const G = await mod("bots/groups.js");
  const members = [{ slug: "code", name: "Code" }, { slug: "cr", name: "Code Review" }];
  assert.deepEqual(G.mentionsOf("see example.org/@Code and ?to=@everyone #@Code", members).bots, []);
  assert.deepEqual(G.mentionsOf("@Code/@Code Review go", members).bots.sort(), ["code", "cr"]);
  assert.equal(G.replyTo("Code", "review this", ["Code", "Code Review"]), "@Code, review this");
  assert.equal(G.replyTo("Code Review", "x", ["Code", "Code Review"]), "@Code Review x");
  const g = await G.createGroup("Pair", [a, b]);
  assert.deepEqual(G.addressed(g, "/tmp/x.log is broken", [a, b]), { bots: ["code"] });
  await assert.rejects(G.post(g, "/compact", [a, b]), /Name the bots/);
  const chat = G.roomChat(g);
  assert.deepEqual((await G.post(g, "@Code /compact keep the plan", [a, b])).bots, []); // nothing said there yet
  await session(a.rooms[0].session, [["user", "hi"], ["assistant", "yo"]]);
  fake.terminals = [{ address: "t9", state: "live", status: "idle", labels: { bot: "code", chat } }];
  sent.length = 0;
  assert.deepEqual((await G.post(g, "@Code /compact keep the plan", [a, b])).bots, ["code"]);
  assert.deepEqual(sent.find((x) => x[0] === "send"), ["send", "--", "t9", "/compact keep the plan"]);
  assert.deepEqual(await G.turns(g), []);
});

test("memory upkeep starts at the chosen time, once a day", async () => {
  const [, b] = await bots("scout");
  const W = await mod("bots/work.js");
  assert.equal(W.tidyAt(b), "03:00");
  assert.equal(W.tidyAtLabel({ tidy_at: "13:30" }), "1:30 PM");
  b.tidy = "daily";
  const now = new Date(), past = `${String(now.getHours()).padStart(2, "0")}:00`;
  b.tidy_at = past;
  assert.equal(await W.tidyDue(b), true);
  // It ran earlier today at the old time: moving the time later does not run it again.
  await put(state(b, "tidy.json"), { slot: new Date().setHours(0, 0, 0, 1), at: "00:00" });
  if (past !== "00:00") assert.equal(await W.tidyDue(b), false);
});

test("a tidy-up that files too many lines files the first 20 and keeps the rest", async () => {
  const [, b] = await bots("scout");
  const W = await mod("bots/work.js");
  const lines = Array.from({ length: 24 }, (_, i) => `- 2026-01-01 fact number ${i}`);
  await put(join(b.home, "MEMORY.md"), `# Memory\n\n${lines.join("\n")}\n`);
  await S_chat(b);
  const reply = ["BEGIN MEMORY.md", "# Memory", "END MEMORY.md", "BEGIN memory/old.md", "# Old", ...lines, "END memory/old.md"].join("\n");
  // Windows finds claude.exe (the harness's where.exe) and Git's sh runs it by its "#!" line.
  for (const name of ["claude", "claude.exe"]) {
    writeFileSync(join(fake.bin, name), `#!/bin/sh\ncat > "$HOME/stdin.txt"\ncat <<'END'\n${reply}\nEND\n`);
    chmodSync(join(fake.bin, name), 0o755);
  }
  await W.tidyUp(b);
  // The prompt is too long for a Windows command line: it goes in on stdin.
  assert.match(await readFile(join(fake.home, "stdin.txt"), "utf8"), /^Tidy-up:[\s\S]*fact number 23/);
  assert.ok(fake.log.exec.every((c) => c.args.every((a) => String(a).length < 8000)));
  const left = await readFile(join(b.home, "MEMORY.md"), "utf8"), filed = await readFile(join(b.home, "memory", "old.md"), "utf8");
  assert.equal(filed.split("fact number").length - 1, 20);
  assert.equal(left.split("fact number").length - 1, 4);
});
async function S_chat(b) {
  const S = await mod("bots/store.js");
  await S.saveMeta(b, { session: "home-s" });
  await session("home-s", [["user", "remember things"], ["assistant", "ok"]]);
}

test("answers: from the right turn, the sender told of a held chat, a late one after the notice", async () => {
  const [S, a, b] = await bots("asker", "doer");
  const M = await mod("bots/mail.js");
  const req = (more) => ({ from: a.slug, fromName: a.name, type: "question", subject: "one", chat: "home", at: Date.now() - 600000, ...more });
  const mailRow = ["user", `[Herdr from ${a.name} · question] one`, Date.now() - 500000];
  await S.saveMeta(b, { session: "s-b" });
  await session("s-b", [mailRow, ["assistant", "the answer"], ["user", "something else"], ["assistant", "unrelated"]]);
  await put(state(b, "requests.json"), [req()]);
  await M.settleRequests(b, [a, b]);
  assert.match(said(), /the answer/);
  assert.doesNotMatch(said(), /unrelated/);

  sent.length = 0;
  await put(state(b, "requests.json"), [req()]);
  fake.terminals = [{ address: "t1", state: "live", status: "blocked", labels: { bot: b.slug, chat: "home" } }];
  await M.settleRequests(b, [a, b]);
  await M.settleRequests(b, [a, b]);
  assert.equal(said().split("waiting for your owner").length - 1, 1);

  sent.length = 0;
  fake.terminals = [];
  await session("s-b", [["user", "hello"]]);
  await M.settleRequests(b, [a, b]);
  assert.match(said(), /did not start/);
  const late = await json(state(b, "requests-late.json"));
  await put(state(b, "requests-late.json"), late.map((r) => ({ ...r, looked: 0 })));
  await session("s-b", [mailRow, ["assistant", "here after all"]]);
  await M.settleRequests(b, [a, b]);
  assert.match(said(), /replaces Herdr's notice[\s\S]*here after all/);
  assert.deepEqual(await json(state(b, "requests-late.json")), []);
});

test("a request to a chat that can still be undone waits for it: it is not said to have failed", async () => {
  const [S, a, b] = await bots("asker", "doer");
  const M = await mod("bots/mail.js");
  await S.saveMeta(b, { deleted: [{ id: "c1", title: "One", session: "s-1", deletedAt: Date.now(), was: 0 }] });
  await put(state(b, "requests.json"), [{ from: a.slug, fromName: a.name, type: "question", subject: "one", chat: "c1", at: Date.now() - 600000 }]);
  await M.settleRequests(b, [a, b]);
  assert.equal(said(), "");
  assert.equal((await json(state(b, "requests.json"))).length, 1);
});

test("small fixes: glued quiet marker, a removed memory line, a run looked at late", async () => {
  const [, b] = await bots("scout");
  const { quiet } = await mod("bots/bot.js"), Mem = await mod("bots/memory.js"), R = await mod("bots/runs.js");
  assert.equal(quiet("NO_REPLYgm").quiet, true);
  assert.equal(quiet("set NO_REPLY_TOKEN").quiet, false);
  assert.equal(quiet("NO_REPLY means nothing to say").quiet, false);
  const path = join(b.home, "MEMORY.md"), old = "# Memory\n- 2026-01-01 likes tea\n";
  await put(path, old);
  await Mem.guard(b);
  await Mem.ownerWrite(b, "# Memory\n");
  await put(path, `${old}- 2026-01-02 new thing\n`);
  await Mem.guard(b);
  assert.equal(await readFile(path, "utf8"), "# Memory\n- 2026-01-02 new thing\n");

  await put(state(b, "runs.json"), [{ id: "r1", name: "Digest", session: "s-r", at: Date.now() - 3600000 }]);
  await session("s-r", [["user", "go"], ["assistant", "all good"]]);
  const [row] = await R.tickRuns(b);
  assert.deepEqual([row.outcome, row.text], ["finished", "all good"]);
});

test("the view remembers each bot's chat, marks drafts and offers closed chats", async () => {
  const [S, a, b] = await bots("asker", "doer");
  await S.saveMeta(a, { chats: [{ id: "c1", title: "Side", session: "s1", created: iso(Date.now()) }], closed: [{ id: "c2", title: "Old one", session: "s2", agent: "claude" }] });
  const { default: Bots } = await mod("bots/main.js");
  fake.shared.set("layout", "main"); // no sidebar section: the view answers menus itself
  const { view, cx } = await mount(Bots, {});
  view.pick("asker", cx, "c1"); await idle();
  view.msg.set_value("half typed");
  view.pick("doer", cx); await idle();
  assert.deepEqual(Object.values(fake.shared.get("bots.views"))[0].drafts, ["asker/c1"]);
  view.pick("asker", cx); await idle();
  assert.equal(view.chat, "c1");
  view.headMenu(view.bot);
  assert.ok(fake.log.openOverlay.at(-1).props.items.some((i) => i[1] === "closed-asker"));
  command("reopen-asker~c2"); await idle();
  assert.ok(view.bot.chats.some((c) => c.id === "c2"));
});

test("a fact with U+2028 in it is still a fact", async () => {
  const Mem = await mod("bots/memory.js");
  const facts = Mem.parseFacts("- the shop opens\u2028at nine · from: owner\u2028note\n- plain\n");
  assert.deepEqual(facts.map((f) => [f.text, f.from]), [["the shop opens\u2028at nine", "owner\u2028note"], ["plain", ""]]);
});

test("a tidy-up is not held up by a lock a killed run left, and leaves another copy's alone", async () => {
  const { v, cx } = await view("view");
  await makeBot("scout", { first: false });
  const [b] = await (await mod("bots/store.js")).listBots();
  v.bots = [b]; v.sel = "scout";
  const lock = join(fake.home, ".herdr", "bots-state", "scout", "tidy.lock");
  const run = async () => { v.said = null; v.background(b, "tidy", cx); await idle(); return v.said; };
  mkdirSync(lock, { recursive: true });
  assert.equal(await run(), null, "another copy is at it");
  assert.equal(await run(), null, "and still is");
  assert.ok(existsSync(lock), "its lock is left alone");
  const old = new Date(Date.now() - 21 * 60000);
  utimesSync(lock, old, old);
  assert.match(String(await run()), /No new chats/);
  assert.ok(!existsSync(lock), "its own lock is taken off");
});

// ---- two copies lead at once, or one dies with the job (keeper.js) ----

const waited = () => said().split("Waited 3 days").length - 1;
async function overdue() {
  const [S, b] = await bots("scout");
  const C = await mod("bots/care.js");
  await item(b, 1, { status: "waiting", waiting_on: "CI" });
  age(join(b.home, "items", "1.json"), 24 * 4);
  return { S, C, b, look: async () => C.checkBacks(b, await S.listItems(b), []) };
}

test("a wait is checked on once when two copies lead at once", async () => {
  const { b, look } = await overdue();
  await Promise.all([look(), look()]);
  await look();
  assert.equal(waited(), 1);
  assert.equal((await itemAt(b, 1)).activity.length, 1);
});

test("a check-back is not lost when the copy that had it died before sending it", async () => {
  const { b, look } = await overdue();
  // Another copy holds it, and dies there: its lock is all that is left of it.
  const lock = join(fake.home, ".herdr", "bots-state", "checkback-scout.lock");
  mkdirSync(lock, { recursive: true });
  mkdirSync(`${lock}.by-dead_1`);
  await look();
  assert.equal(waited(), 0);
  assert.equal((await json(state(b, "waiting.json")))["1"].told, false, "not marked before it is away");
  age(lock, 1);
  await look();
  assert.equal(waited(), 1);
  assert.equal((await json(state(b, "waiting.json")))["1"].told, true);
});

test("a late answer is passed on once when two copies lead at once", async () => {
  const [S, a, b] = await bots("asker", "doer");
  const M = await mod("bots/mail.js");
  await S.saveMeta(b, { session: "s-late" });
  await session("s-late", [["user", `[Herdr from ${a.name} · question] one`, Date.now() - 500000], ["assistant", "here after all"]]);
  await put(state(b, "requests-late.json"), [{ from: a.slug, fromName: a.name, type: "question", subject: "one", chat: "home", at: Date.now() - 600000, gaveUp: Date.now() - 100000, looked: 0 }]);
  fake.terminals = [{ address: "t-a", state: "live", status: "working", labels: { bot: a.slug, chat: "home" } }];
  await Promise.all([M.settleRequests(b, [a, b]), M.settleRequests(b, [a, b])]);
  assert.equal(said().split("here after all").length - 1, 1);
  assert.deepEqual(await json(state(b, "requests-late.json")), []);
});

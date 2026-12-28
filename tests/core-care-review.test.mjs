// What a review of 0.3.0's care of items and side chats found.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, utimesSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, idle } from "./support/harness.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

const json = async (p) => JSON.parse(await readFile(p, "utf8"));
const put = async (p, v) => { mkdirSync(join(p, ".."), { recursive: true }); await writeFile(p, typeof v === "string" ? v : JSON.stringify(v)); };
const stateRoot = (f = "") => join(fake.home, ".herdr", "bots-state", f);
const at = (p, ms) => utimesSync(p, new Date(ms), new Date(ms));
const days = (n) => Date.now() - n * 86400000;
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
const mails = () => sent.filter((a) => a[0] === "run" || a[0] === "send").map((a) => a[a.length - 1]);
const item = (b, n, more) => put(join(b.home, "items", `${n}.json`), { n, title: `T${n}`, status: "working", activity: [], ...more });
const itemAt = (b, n) => json(join(b.home, "items", `${n}.json`));
const edit = async (b, n, change) => { const d = await itemAt(b, n); change(d); await put(join(b.home, "items", `${n}.json`), d); };
const worker = (b, n, more) => put(join(b.home, "workers", `${n}.json`), { n, item: 1, title: "W", status: "running", ...more });
async function chats(S, b, ids, last = "hello", ago = 30) {
  await S.saveMeta(b, { chats: ids.map((id) => ({ id, title: id, session: `s-${b.slug}-${id}`, created: iso(days(ago)) })) });
  for (const id of ids) {
    const file = join(fake.home, ".claude", "projects", "p", `s-${b.slug}-${id}.jsonl`);
    await put(file, [["user", "hi"], ["assistant", last]].map(([type, text], i) => JSON.stringify({ type, uuid: `${b.slug}-${id}-${i}`, timestamp: new Date(days(ago)).toISOString(),
      message: { content: type === "user" ? text : [{ type: "text", text }] } })).join("\n") + "\n");
    at(file, days(ago));
  }
}
const oldRun = () => put(stateRoot("chats-since"), String(days(60)));

test("1: the owner's close stands, whatever activity follows it", async () => {
  const [S, b] = await bots("scout");
  const C = await mod("bots/care.js");
  await item(b, 1);
  await worker(b, 1);
  await C.guardCloses(b, await S.listItems(b));
  const stale = await S.listItems(b);
  await S.setItemStatus(b, await S.listItems(b), "done");
  await edit(b, 1, (d) => d.activity.push({ text: "Worker finished", by: "herdr" }));
  await C.guardCloses(b, stale); // a pass with what was read before the close
  assert.deepEqual(await C.guardCloses(b, await S.listItems(b)), []);
  assert.equal((await itemAt(b, 1)).status, "done");
  // Reopened and closed by the bot: refused again.
  await edit(b, 1, (d) => { d.status = "working"; });
  at(join(b.home, "items", "1.json"), Date.now() + 5000);
  await C.guardCloses(b, await S.listItems(b));
  await edit(b, 1, (d) => { d.status = "done"; });
  assert.deepEqual(await C.guardCloses(b, await S.listItems(b)), [1]);
});

test("2: a bot that keeps closing is told twice, then the item waits for the owner", async () => {
  const [S, b] = await bots("scout");
  const C = await mod("bots/care.js");
  await item(b, 1);
  await worker(b, 1);
  await C.guardCloses(b, await S.listItems(b));
  const seen = [];
  for (let i = 0; i < 6; i++) {
    await edit(b, 1, (d) => { d.status = "done"; });
    await C.guardCloses(b, await S.listItems(b));
    seen.push((await itemAt(b, 1)).status);
  }
  assert.equal(mails().filter((m) => m.includes("can't be closed")).length, 2);
  assert.deepEqual(seen, ["working", "working", "needs_you", "needs_you", "needs_you", "needs_you"]);
  assert.equal((await itemAt(b, 1)).activity.length, 3);
  // Another blocker later: told again.
  await worker(b, 1, { status: "finished" });
  await worker(b, 2);
  await edit(b, 1, (d) => { d.status = "done"; });
  await C.guardCloses(b, await S.listItems(b));
  assert.equal(mails().filter((m) => m.includes("can't be closed")).length, 3);
});

async function twoViews() {
  const [S, a, b] = await bots("asker", "doer");
  await oldRun();
  await chats(S, a, ["c1"]);
  fake.shared.set("layout", "main");
  const { default: Bots } = await mod("bots/main.js");
  const views = [await mount(Bots, {}), await mount(Bots, {})];
  const pick = async (i, slug, chat) => { views[i].view.pick(slug, views[i].cx, chat); await idle(); };
  // Looked at long ago, as far as the chat's own record goes.
  const forget = async () => { await S.saveMeta(a, (now) => ({ chats: now.chats.map(({ touchedAt: _t, ...c }) => c) })); };
  return { S, a, views, pick, forget };
}

test("3: a chat shown in one window is not closed because another shows something else", async () => {
  const { a, pick, forget } = await twoViews();
  const C = await mod("bots/care.js");
  await pick(0, "asker", "c1");
  await pick(1, "doer");
  await forget();
  assert.deepEqual(await C.closeChats(a), []);
});

test("4: one window's visit doesn't clear another's draft", async () => {
  const { a, views, pick, forget } = await twoViews();
  const C = await mod("bots/care.js");
  await pick(0, "asker", "c1");
  views[0].view.msg.set_value("half typed");
  await pick(0, "doer");
  await pick(1, "asker", "c1");
  await pick(1, "doer");
  await forget();
  assert.deepEqual(await C.closeChats(a), []);
});

test("5: old chats get 7 days from the first run, five close at a time, and a question keeps one open", async () => {
  const [S, a, b] = await bots("asker", "doer");
  const C = await mod("bots/care.js");
  await chats(S, a, ["c1", "c2", "c3", "c4"]);
  assert.deepEqual(await C.closeChats(a), []); // the first run of this version
  await oldRun();
  await chats(S, a, ["d1", "d2", "d3", "d4"]);
  await chats(S, b, ["e1", "e2", "e3"]);
  const budget = { left: 5 };
  const closed = [...(await C.closeChats(a, [], [], budget)), ...(await C.closeChats(b, [], [], budget))];
  assert.equal(closed.length, 5);
  await chats(S, b, ["q1"], "Which branch should I use?");
  await chats(S, b, ["q2"], "Which one?\n- main\n- dev");
  assert.deepEqual(await C.closeChats(b), []);
});

test("5: a reset or looked-at chat counts from then; an unreadable item closes nothing", async () => {
  const [S, a] = await bots("asker");
  const C = await mod("bots/care.js");
  await oldRun();
  await chats(S, a, ["n1", "n2"]);
  await item(a, 1, { chat: "n1", status: "done" });
  await S.newChat(a, "n1");
  await S.lookedAt(a, "n2");
  assert.deepEqual(await C.closeChats(a, await S.listItems(a)), []);
  await chats(S, a, ["u1"]);
  await put(join(a.home, "items", "9.json"), "{ half");
  assert.deepEqual(await C.closeChats(a, await S.listItems(a)), []);
});

test("5: the closings are told once, with how to reopen", async () => {
  const [S, a] = await bots("asker");
  await oldRun();
  await chats(S, a, ["f1", "f2", "f3", "f4", "f5", "f6"]);
  fake.layout = { id: "root", children: [{ id: "sidebar", size: { px: 268 } }] };
  const { default: Bots } = await mod("bots/main.js");
  const { cx, view } = await mount(Bots, { role: "sidebar", block: "bots" });
  // (A copy leads only if it was elected in the last 8 s, which a loaded machine lets pass here.)
  await view.keeper.elect();
  cx.tick(30000); await idle();
  const notes = fake.log.notify.filter((n) => /Closed/.test(n.title));
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /5/);
  assert.match(notes[0].body, /Reopen/);
});

test("6: only names and then /compact run a compact", async () => {
  const [, a, b] = await bots("scout", "doer");
  const G = await mod("bots/groups.js");
  const g = await G.createGroup("Pair", [a, b]);
  for (const text of ["@Scout what does /compact do", "@Scout please do not run /compact", "@Scout /compact\nand then tell me"]) {
    sent.length = 0;
    await G.post(g, text, [a, b]);
    assert.ok(mails().some((m) => m.startsWith("[Herdr time:") && m.includes(text)), text);
  }
  const rows = await G.messages(g);
  assert.ok(!rows.some((r) => /compact/i.test(r.text) && r.line));
  await G.post(g, "@Scout, @Doer: /compact keep the plan", [a, b]);
  assert.equal((await G.messages(g)).filter((r) => r.line && /compact/.test(r.text)).length, 2);
});

test("7: a turn that said nothing doesn't take the next turn's reply", async () => {
  const [S, a, b] = await bots("asker", "doer");
  const M = await mod("bots/mail.js");
  const file = join(fake.home, ".claude", "projects", "p", "s-b.jsonl");
  const user = (text, i) => ({ type: "user", uuid: `u${i}`, timestamp: new Date(days(0.01) + i).toISOString(), message: { content: text } });
  await S.saveMeta(b, { session: "s-b" });
  await put(file, [user(`[Herdr from ${a.name} · question] one`, 1), user("next thing", 2),
    { type: "assistant", uuid: "a", timestamp: new Date().toISOString(), message: { content: [{ type: "text", text: "about the next thing" }] } }].map((r) => JSON.stringify(r)).join("\n"));
  await put(join(stateRoot(b.slug), "requests.json"), [{ from: a.slug, fromName: a.name, type: "question", subject: "one", chat: "home", at: days(0.02) }]);
  await M.settleRequests(b, [a, b]);
  assert.match(mails().join(), /without answering/);
  assert.doesNotMatch(mails().join(), /about the next thing/);
});

test("7: a compaction between a question and its reply doesn't end the turn", async () => {
  const [S, a, b] = await bots("asker", "doer");
  const M = await mod("bots/mail.js");
  const row = (type, content, i, more) => JSON.stringify({ type, uuid: `c${i}`, timestamp: new Date(days(0.01) + i).toISOString(), message: { content }, ...more });
  await S.saveMeta(b, { session: "s-c" });
  await put(join(fake.home, ".claude", "projects", "p", "s-c.jsonl"), [row("user", `[Herdr from ${a.name} · question] one`, 1),
    row("user", "This session is being continued from a previous conversation.", 2, { isCompactSummary: true }),
    row("assistant", [{ type: "text", text: "the late answer" }], 3)].join("\n"));
  await put(join(stateRoot(b.slug), "requests.json"), [{ from: a.slug, fromName: a.name, type: "question", subject: "one", chat: "home", at: days(0.02) }]);
  await M.settleRequests(b, [a, b]);
  assert.match(mails().join(), /the late answer/);
  assert.doesNotMatch(mails().join(), /without answering/);
});

test("7: a handed item stays one, and its number is not used again", async () => {
  const [S, a, b] = await bots("asker", "doer");
  await item(a, 1);
  await S.reassignItem(a, (await S.listItems(a))[0], b);
  assert.deepEqual(await S.listItems(a), []);
  assert.equal((await itemAt(a, 1)).moved_to, "doer");
  // Cut short after the copy was written, which the other bot then rewrote.
  await put(join(a.home, "items", ".moving-2.json"), { n: 2, title: "T2", handoff: { id: "z", to: "doer", as: 4 } });
  await item(b, 4, { title: "T2" });
  at(join(a.home, "items", ".moving-2.json"), days(1));
  await S.recoverMoves(a, [a, b]);
  assert.deepEqual(await S.listItems(a), []);
});

test("7: a pull request that can't be checked is said so, and an old 'open' doesn't block without gh", async () => {
  const [S, b] = await bots("scout");
  const C = await mod("bots/care.js");
  const url = "https://github.com/a/b/pull/7";
  await item(b, 1, { links: [url] });
  await item(b, 2, { links: [url.replace("7", "8")] });
  // A gh of the machine's own, where installers put it, is found whatever PATH says: then only item 1 is tested.
  const hasGh = ["/usr/local/bin/gh", "/opt/homebrew/bin/gh", "/home/linuxbrew/.linuxbrew/bin/gh", "C:/Program Files/GitHub CLI/gh.exe"].some(existsSync);
  const ns = hasGh ? [1] : [1, 2];
  await worker(b, 1, { item: 2, status: "finished", pr: { url: url.replace("7", "8"), state: "open", at: days(3) } });
  await C.guardCloses(b, await S.listItems(b));
  for (const n of ns) await edit(b, n, (d) => { d.status = "done"; });
  assert.deepEqual(await C.guardCloses(b, await S.listItems(b)), []);
  for (const n of ns) assert.match((await itemAt(b, n)).activity.at(-1).text, /couldn't be checked/);
});

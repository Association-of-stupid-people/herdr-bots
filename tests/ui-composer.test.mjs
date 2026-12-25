// The message box in the chat on screen (chatcomposer.js wired into the view): what is dropped on
// it goes with the message, what is left in it stays with its chat, and what the view itself writes
// lands in the right chat.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, byId, fire, texts, walk, mod } from "./support/harness.mjs";
import { view, bot, term, idle, type } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

async function shown() {
  const m = await view("view");
  const { v, cx } = m;
  v.bots = [bot("scout"), bot("clerk")];
  for (const b of v.bots) { v.itemsBy[b.slug] = []; v.workersBy[b.slug] = []; v.purpose[b.slug] = ""; }
  v.sel = "scout"; v.chat = "home";
  v.showBox(cx);
  await idle();
  return m;
}
const sends = () => {
  const sent = [];
  fake.terminals = [term("scout", "idle")];
  fake.commands.hc = (args) => { if (args[0] === "send") sent.push(args.join(" ")); return { code: 0, stdout: "", stderr: "" }; };
  return sent;
};

test("a file dropped on the box is shown there, goes with the message, and is gone once sent", async () => {
  const { v, cx, draw } = await shown();
  const sent = sends(), file = join(fake.home, "notes.txt");
  writeFileSync(file, "x");
  fire(byId(draw(), "composer-box"), "on_drop", { paths: [file] }, cx);
  await idle();
  assert.match(texts(draw()).join("\n"), /notes\.txt/);
  assert.equal(v.msg.value(), "", "it is attached, not typed into the box");
  type(v, cx, "read this");
  v.sendMsg(cx);
  assert.equal(v.msg.value(), "");
  await idle();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /read this/);
  assert.match(sent[0], /notes\.txt/);
  assert.equal(v.box.draft.attachments.length, 0);
});

test("what is left in a box stays with its chat, across a switch and a restart of the view", async () => {
  const { v, cx } = await shown();
  type(v, cx, "half a thought");
  v.selectChat("side", cx);
  assert.equal(v.msg.value(), "");
  await idle();
  v.selectChat("home", cx);
  assert.equal(v.msg.value(), "half a thought");
  v.selectChat("side", cx);
  await idle();
  // Another view, over the same disk.
  const { default: Bots } = await import("./support/harness.mjs").then((h) => h.mod("bots/main.js"));
  const { mount } = await import("./support/harness.mjs");
  const next = await mount(Bots, { role: "view" });
  next.view.bots = v.bots;
  next.view.sel = "scout"; next.view.chat = "home";
  next.view.showBox(next.cx);
  await idle();
  assert.equal(next.view.msg.value(), "half a thought");
});

test("New automation writes its line into the Home box, whichever chat was open", async () => {
  const { v, cx } = await shown();
  v.selectChat("side", cx);
  type(v, cx, "for the side chat");
  v.addAutomation(v.bot, cx);
  await idle();
  assert.equal(v.chat, "home");
  assert.match(v.msg.value(), /^Set up an automation: every weekday at 9, $/);
  v.selectChat("side", cx);
  assert.equal(v.msg.value(), "for the side chat");
});

// (The queue takes nothing for a bot that isn't on disk.)
const onDisk = (b) => { mkdirSync(b.home, { recursive: true }); writeFileSync(join(b.home, "bot.json"), JSON.stringify({ name: b.name, agent: "claude" })); };
const later = (ms) => { const real = Date.now; Date.now = () => real() + ms; return () => { Date.now = real; }; };

test("typed while it works, a message waits above the box and goes once the bot is free", async () => {
  const { v, cx, draw } = await shown();
  const sent = sends();
  onDisk(v.bots[0]);
  fake.terminals = [term("scout", "working")];
  type(v, cx, "when you are done");
  v.sendMsg(cx);
  await idle();
  assert.equal(sent.length, 0, "nothing is typed into a working agent");
  assert.equal(v.msg.value(), "");
  assert.match(texts(draw()).join("\n"), /1 queued · sent one at a time/);
  assert.match(texts(draw()).join("\n"), /when you are done/);
  fake.terminals = [term("scout", "idle")];
  const tried = await v.queue.pumpAll(v.bots, { status: () => "idle" });
  assert.deepEqual(tried.map((t) => Boolean(t.sent)), [true], JSON.stringify(tried));
  assert.equal(sent.length, 1);
  v.slow(cx);
  await idle();
  assert.doesNotMatch(texts(draw()).join("\n"), /queued/);
});

test("Stop holds what waits until the owner says to go on", async () => {
  const { v, cx, draw } = await shown();
  const sent = sends();
  onDisk(v.bots[0]);
  fake.terminals = [term("scout", "working")];
  type(v, cx, "and then this");
  v.sendMsg(cx);
  await idle();
  fire(byId(draw(), "stop"), "on_click", {}, cx);
  await idle();
  assert.match(texts(draw()).join("\n"), /1 queued · paused/);
  fake.terminals = [term("scout", "idle")];
  const done = later(60000);
  try { assert.deepEqual(await v.queue.pumpAll(v.bots, { status: () => "idle" }), []); } finally { done(); }
  assert.equal(sent.length, 0);
  fire(byId(draw(), "queue-resume"), "on_click", { click_count: 1 }, cx);
  await idle();
  assert.doesNotMatch(texts(draw()).join("\n"), /paused/);
});

const called = (el, name) => el.$calls.some(([n]) => n === name);
const under = (draw, id) => { const el = byId(draw(), id); return el && walk(el).flatMap((x) => x.$calls.filter(([n]) => n === "id").map(([, a]) => a[0])).filter((x) => /^act-.*-(copy|reply)$/.test(x)); };
const slot = (draw, id) => walk(byId(draw(), id)).find((x) => called(x, "h") && x.$calls.some(([n, a]) => n === "h" && a[0] === 24));

test("Copy and Reply are mounted for the newest reply, the message under the pointer and the one Tab reached", async () => {
  const { v, cx, draw } = await shown();
  sends();
  v.items = [{ kind: "user", id: "u1", text: "first", at: 1 }, { kind: "text", id: "a1", text: "one", at: 2 },
    { kind: "user", id: "u2", text: "second", at: 3 }, { kind: "text", id: "a2", text: "two", at: 4 }];
  v.loadedKey = v.chatKey(v.bot);
  const out = () => ["u1", "a1", "u2", "a2"].filter((id) => under(draw, `msg-${id}`)?.length);
  assert.deepEqual(out(), ["a2"]);
  assert.deepEqual(under(draw, "msg-a2"), ["act-a2-copy", "act-a2-reply"]);
  // Their room is kept where they are not, so nothing moves when they come.
  assert.ok(["u1", "a1", "u2", "a2"].every((id) => slot(draw, `msg-${id}`)));

  // The pointer rests on a message: they come; it leaves: they go. One passing over draws nothing.
  const over = (id, inside) => fire(byId(draw(), `msg-${id}`), "on_hover", inside, cx);
  over("u1", true);
  over("u1", false);
  const drawn = cx.notified;
  cx.tick(100);
  assert.deepEqual([out(), cx.notified - drawn], [["a2"], 0]);
  over("u1", true);
  cx.tick(100);
  assert.deepEqual(out(), ["u1", "a2"]);
  over("a1", true); // (the new one may say so before the old one does)
  over("u1", false);
  cx.tick(100);
  assert.deepEqual(out(), ["a1", "a2"]);
  over("a1", false);
  cx.tick(100);
  assert.deepEqual(out(), ["a2"]);

  // The keyboard reaches every message, and finds them there.
  for (const id of ["u1", "a1", "u2", "a2"]) assert.ok(called(byId(draw(), `msg-${id}`), "tab_index"), id);
  fire(byId(draw(), "msg-u2"), "on_key_up", { key: "tab" }, cx);
  assert.deepEqual(out(), ["u2", "a2"]);
  fire(byId(draw(), "msg-a1"), "on_key_up", { key: "tab" }, cx);
  assert.deepEqual(out(), ["a1", "a2"]);
  // And shows where it is, in a ring that takes no room.
  const rings = () => ["u1", "a1", "u2", "a2"].filter((id) => byId(draw(), `msg-${id}`).$styles.focus);
  assert.deepEqual(rings(), ["a1"]);
  for (const id of ["a1", "a2"]) {
    const el = byId(draw(), `msg-${id}`), n = (name) => el.$calls.filter(([c]) => c === name).at(-1)?.[1][0] ?? 0;
    assert.ok(called(el, "border_1"), id);
    assert.deepEqual([n("mx") + n("px") + 1, n("my") + 1], [0, 0], id);
  }
});

test("a message can be copied and quoted for a reply; a turn that failed can be asked again", async () => {
  const { v, cx, draw } = await shown();
  const sent = sends();
  v.items = [{ kind: "user", id: "u1", text: "do the thing", at: 1 }, { kind: "error", id: "e1", text: "API Error: overloaded", at: 2 }];
  v.loadedKey = v.chatKey(v.bot);
  const press = (id) => fire(byId(draw(), id), "on_click", { click_count: 1 }, cx);
  fire(byId(draw(), "msg-u1"), "on_hover", true, cx);
  cx.tick(100);
  press("act-u1-copy");
  await idle();
  assert.equal(cx.clipboard, "do the thing");
  press("act-u1-reply");
  await idle();
  assert.match(v.msg.value(), /^> do the thing\n/);
  press("act-e1-retry");
  await idle();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /do the thing/);
});

async function inRoom() {
  const m = await shown();
  const { v, cx } = m;
  onDisk(v.bots[0]); onDisk(v.bots[1]);
  v.groups = [{ id: "g1", name: "Pair", members: ["scout", "clerk"], reply: { kind: "mentions" } }, { id: "g2", name: "Other", members: ["scout"], reply: { kind: "mentions" } }];
  v.reload = async () => {};
  const go = async (id) => { v.openGroup(id, cx); await idle(); };
  await go("g1");
  const write = (words) => { v.roomMsg.set_value(words); v.roomMsg.fire("change", {}, cx); };
  return { ...m, go, write };
}

test("a room's box keeps its own words and files, and a press on a name writes into it", async () => {
  const { v, cx, draw, go, write } = await inRoom();
  write("for the pair");
  await go("g2");
  assert.equal(v.roomMsg.value(), "");
  await go("g1");
  assert.equal(v.roomMsg.value(), "for the pair");
  fire(byId(draw(), "room-at-clerk"), "on_click", {}, cx);
  assert.equal(v.roomMsg.value(), "for the pair @Clerk ");
  v.pick("scout", cx); await idle();
  assert.equal(v.msg.value(), "", "not in a bot's box");
  await go("g1");
  assert.equal(v.roomMsg.value(), "for the pair @Clerk ");
  const file = join(fake.home, "plan.md");
  writeFileSync(file, "x");
  fire(byId(draw(), "composer-box"), "on_drop", { paths: [file] }, cx);
  await idle();
  assert.match(texts(draw()).join("\n"), /plan\.md/);
});

test("what can't be posted to a room stays in its box", async () => {
  const { v, cx, write } = await inRoom();
  write("this group is not on disk");
  v.postRoom(cx);
  assert.equal(v.roomMsg.value(), "");
  await idle();
  assert.equal(v.roomMsg.value(), "this group is not on disk");
  assert.match(v.note, /Couldn't post/);
});

// The key press's context is gone by the time the send gets there (the fake's expires as the host's does).
test("Enter in a box sends once and leaves the box empty, in a chat and in a room", async () => {
  const { v, cx, go, write } = await inRoom();
  v.pick("scout", cx); await idle();
  v.msg.set_value("said once");
  v.msg.fire("change", {}, cx);
  v.msg.fire("submit", {}, cx);
  await idle();
  assert.equal(v.msg.value(), "");
  assert.equal(v.note, null);
  await go("g1");
  write("@Clerk said once too");
  v.roomMsg.fire("submit", {}, cx);
  await idle();
  assert.deepEqual(cx.failures.map((e) => e.message), []);
});

// Narrowing a list must not leave the light on what happened to head the longer one: "/co" lit "/clear".
test("the lit command is the best match as more is typed, and stays where the arrows put it", async () => {
  const { v, cx } = await shown(), { menuKey } = await mod("bots/chatcomposer.js");
  const type = async (words) => { v.msg.set_value(words); v.msg.fire("change", {}, cx); await idle(); };
  const lit = () => v.box.menu.entries[v.box.menu.at].label, first = () => v.box.menu.entries[0].label;
  await type("/");
  await type("/co");
  assert.equal(lit(), first());
  while (lit() !== "/config") menuKey(v.box, "down", cx);
  await type("/con");
  assert.deepEqual([lit(), first() !== "/config"], ["/config", true]);
});

const picture = (name) => { const f = join(fake.home, name); writeFileSync(f, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(200000, 7)])); return f; };
const until = async (done) => { for (let i = 0; i < 600 && !done(); i++) await new Promise((r) => setTimeout(r, 100)); await idle(); };
const which = (s) => (/FIRST/.test(s) ? "FIRST" : /SECOND/.test(s) ? "SECOND" : "?");

test("a message sent after one whose files are still being copied goes after it, and both show they are on their way", async () => {
  const { v, cx, draw } = await shown();
  const sent = sends();
  onDisk(v.bots[0]);
  fire(byId(draw(), "composer-box"), "on_drop", { paths: [picture("p0.png"), picture("p1.png"), picture("p2.png")] }, cx);
  type(v, cx, "FIRST look at these");
  v.sendMsg(cx);
  type(v, cx, "SECOND now fix what they show");
  v.sendMsg(cx);
  assert.equal(v.msg.value(), "", "the box is free at once");
  assert.match(texts(draw()).join("\n"), /Sending 2 messages, in order…/);
  type(v, cx, "half a third");
  await until(() => sent.length >= 2);
  assert.deepEqual(sent.map(which), ["FIRST", "SECOND"]);
  assert.equal(v.msg.value(), "half a third");
  assert.doesNotMatch(texts(draw()).join("\n"), /Sending/);
});

test("when the earlier of two fails, its words come back and the later one still goes", async () => {
  const { v, cx, draw } = await shown();
  const sent = sends();
  onDisk(v.bots[0]);
  fire(byId(draw(), "composer-box"), "on_drop", { paths: [join(fake.home, "not-there.png")] }, cx);
  type(v, cx, "FIRST with a file that can't be read");
  v.sendMsg(cx);
  type(v, cx, "SECOND anyway");
  v.sendMsg(cx);
  await until(() => sent.length >= 1 && v.msg.value() !== "");
  assert.deepEqual(sent.map(which), ["SECOND"]);
  assert.match(v.msg.value(), /FIRST with a file/);
});

test("why the earlier one did not go stays said while the later one goes", async () => {
  const { v, cx, draw } = await shown();
  const sent = sends(), goes = fake.commands.hc;
  fake.commands.hc = (args) => (args.join(" ").includes("FIRST") ? { code: 1, stdout: "", stderr: "no such pane" } : goes(args));
  onDisk(v.bots[0]);
  type(v, cx, "FIRST one");
  v.sendMsg(cx);
  type(v, cx, "SECOND one");
  v.sendMsg(cx);
  await until(() => sent.length >= 1 && v.msg.value() !== "");
  await idle();
  assert.match(v.msg.value(), /FIRST one/);
  assert.match(texts(draw()).join("\n"), /Couldn't send/);
});

test("posts to a room keep their order too", async () => {
  const m = await view("view"), { v, cx, draw } = m;
  const { makeBot } = await import("./support/harness.mjs");
  const G = await mod("bots/groups.js"), S = await mod("bots/store.js");
  await makeBot("scout", { first: false }); await makeBot("clerk", { first: false });
  const g = await G.createGroup("Crew", await S.listBots());
  await G.setReply(g, { kind: "mentions" });
  await v.reload(cx); await idle(); v.openGroup(g.id, cx); await idle();
  const say = (words) => { v.roomMsg.set_value(words); v.roomMsg.fire("change", {}, cx); v.postRoom(cx); };
  fire(byId(draw(), "composer-box"), "on_drop", { paths: [picture("r0.png"), picture("r1.png"), picture("r2.png")] }, cx);
  say("FIRST see these"); say("SECOND do it");
  let posted = [];
  for (let i = 0; i < 600 && posted.length < 2; i++) { await new Promise((r) => setTimeout(r, 100)); posted = (await G.messages(g)).filter((x) => x.author === "owner"); }
  assert.deepEqual(posted.map((x) => which(x.text)), ["FIRST", "SECOND"]);
});

test("Stop also holds what still waits for its files: it comes back to the box and is never sent", async () => {
  const { v, cx, draw } = await shown();
  const sent = sends();
  onDisk(v.bots[0]);
  fake.terminals = [term("scout", "working")];
  fire(byId(draw(), "composer-box"), "on_drop", { paths: [picture("s0.png"), picture("s1.png"), picture("s2.png")] }, cx);
  type(v, cx, "FIRST look at these");
  v.sendMsg(cx);
  type(v, cx, "SECOND now fix what they show");
  v.sendMsg(cx);
  fire(byId(draw(), "stop"), "on_click", {}, cx);
  fake.terminals = [term("scout", "idle")]; // it ended its turn: nothing keeps what waits from being typed
  await until(() => sent.length > 0 || v.msg.value() !== "");
  await idle();
  assert.deepEqual(sent.map(which), []);
  assert.deepEqual((await v.queue.list(v.bots[0], "home")).items, []);
  assert.match(v.msg.value(), /^FIRST look at these\nSECOND now fix/);
  assert.equal(v.box.draft.attachments.length, 3);
  assert.match(texts(draw()).join("\n"), /you pressed Stop/);
  // What is sent afterwards goes as ever.
  v.sendMsg(cx);
  await until(() => sent.length > 0);
  assert.equal(sent.length, 1);
});

test("Stop in a room holds the posts that still wait for their files", async () => {
  const m = await view("view"), { v, cx, draw } = m;
  const { makeBot } = await import("./support/harness.mjs");
  const G = await mod("bots/groups.js"), S = await mod("bots/store.js");
  await makeBot("scout", { first: false }); await makeBot("clerk", { first: false });
  const g = await G.createGroup("Crew", await S.listBots());
  await G.setReply(g, { kind: "mentions" });
  await v.reload(cx); await idle(); v.openGroup(g.id, cx); await idle();
  const say = (words) => { v.roomMsg.set_value(words); v.roomMsg.fire("change", {}, cx); v.postRoom(cx); };
  fire(byId(draw(), "composer-box"), "on_drop", { paths: [picture("t0.png"), picture("t1.png"), picture("t2.png")] }, cx);
  say("FIRST see these"); say("SECOND do it");
  v.stopRoom(null, cx);
  await until(() => v.roomMsg.value() !== "");
  await idle();
  assert.deepEqual((await G.messages(g)).filter((x) => x.author === "owner"), []);
  assert.match(v.roomMsg.value(), /^FIRST see these\nSECOND do it/);
});

test("what is sent is on disk at once: a crash while it is on its way loses nothing", async () => {
  const { v, cx } = await shown();
  sends();
  onDisk(v.bots[0]);
  const DR = await mod("bots/drafts.js");
  const disk = () => { try { return JSON.parse(readFileSync(DR.draftPath(v.bots[0], "home"), "utf8")); } catch { return null; } };
  const goes = fake.commands.hc;
  let gone;
  fake.commands.hc = (args) => (args[0] === "send" ? new Promise((r) => { gone = () => r(goes(args)); }) : goes(args));
  for (const words of ["FIRST one", "SECOND one"]) { type(v, cx, words); v.sendMsg(cx); }
  const soon = async (done) => { for (let i = 0; i < 600 && !done(); i++) await new Promise((r) => setTimeout(r, 100)); };
  await soon(() => disk()?.text === "FIRST one\nSECOND one"); // no timer of the box's has run: they wait for a tick
  assert.deepEqual([disk()?.text, disk()?.unsure], ["FIRST one\nSECOND one", true]);
  for (let i = 0; i < 2; i++) { await soon(() => gone); const go = gone; gone = null; go(); await new Promise((r) => setTimeout(r, 300)); }
  await soon(() => disk() === null);
  assert.equal(disk(), null, "and it is off the disk once it has gone");
});

test("a message Tab lands on is brought into view, once, and no pointer ever moves the reader", async () => {
  const { v, cx, draw } = await shown();
  v.items = Array.from({ length: 20 }, (_, i) => ({ id: `u${i}`, kind: "user", text: `message ${i}`, at: 1000 * i }));
  v.loadedKey = v.chatKey(v.bots[0]);
  draw();
  const { handle } = v.at;
  const asked = () => handle.scrolled.length;
  const rowOf = () => byId(draw(), "chat-rows-scout-home").$kids.findIndex((k) => byId(k, "msg-u3"));
  const before = asked();
  fire(byId(draw(), "msg-u3"), "on_hover", true, cx);
  cx.tick(200);
  draw();
  assert.equal(asked(), before, "the pointer moves nothing");
  fire(byId(draw(), "msg-u3"), "on_key_up", { key: "tab" }, cx);
  const row = rowOf();
  assert.deepEqual([handle.scrolled.slice(before), v.at.following], [[row], false]);
  draw();
  fire(byId(draw(), "msg-u3"), "on_key_up", { key: "tab" }, cx); // from one of its buttons
  draw();
  assert.equal(asked(), before + 1, "once");
});

// A second window is another copy of the app: its modules and boxes are its own, and only the disk is shared.
async function otherWindow() {
  const { default: Bots } = await mod("bots/main.js", 2);
  const { mount } = await import("./support/harness.mjs");
  const m = await mount(Bots, { role: "view" });
  await idle();
  return { ...m, v: m.view };
}

test("Stop in another window holds what still waits for its files in this one", async () => {
  const { v, cx, draw } = await shown();
  const sent = sends();
  onDisk(v.bots[0]);
  fake.terminals = [term("scout", "working")];
  const other = await otherWindow();
  Object.assign(other.v, { bots: v.bots, sel: "scout", chat: "home" });
  fire(byId(draw(), "composer-box"), "on_drop", { paths: [picture("w0.png"), picture("w1.png"), picture("w2.png")] }, cx);
  type(v, cx, "FIRST look at these");
  v.sendMsg(cx);
  type(v, cx, "SECOND now fix what they show");
  v.sendMsg(cx);
  other.v.stopTurn(v.bots[0], other.cx);
  fake.terminals = [term("scout", "idle")];
  await until(() => sent.length > 0 || v.msg.value() !== "");
  await idle();
  assert.deepEqual(sent.map(which), []);
  assert.deepEqual((await v.queue.list(v.bots[0], "home")).items, []);
  assert.match(v.msg.value(), /^FIRST look at these\nSECOND now fix/);
  // What is sent afterwards goes as ever.
  v.sendMsg(cx);
  await until(() => sent.length > 0);
  assert.equal(sent.length, 1);
});

test("Stop in another window holds the posts of a room that still wait for their files", async () => {
  const m = await view("view"), { v, cx, draw } = m;
  const { makeBot } = await import("./support/harness.mjs");
  const G = await mod("bots/groups.js"), S = await mod("bots/store.js");
  await makeBot("scout", { first: false }); await makeBot("clerk", { first: false });
  const g = await G.createGroup("Crew", await S.listBots());
  await G.setReply(g, { kind: "mentions" });
  await v.reload(cx); await idle(); v.openGroup(g.id, cx); await idle();
  const other = await otherWindow();
  await other.v.reload(other.cx); await idle(); other.v.openGroup(g.id, other.cx); await idle();
  const say = (words) => { v.roomMsg.set_value(words); v.roomMsg.fire("change", {}, cx); v.postRoom(cx); };
  fire(byId(draw(), "composer-box"), "on_drop", { paths: [picture("x0.png"), picture("x1.png"), picture("x2.png")] }, cx);
  say("FIRST see these"); say("SECOND do it");
  other.v.stopRoom(null, other.cx);
  await until(() => v.roomMsg.value() !== "");
  await idle();
  assert.deepEqual((await G.messages(g)).filter((x) => x.author === "owner"), []);
  assert.match(v.roomMsg.value(), /^FIRST see these\nSECOND do it/);
});

// Sending is one transaction: bound to its bot, chat, words and files when Send is pressed. Whatever
// the person does next, each word ends up sent once or back in its own chat's box. Files are real.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fake, reset, mod, makeBot, idle, createContext, byId, TextareaState } from "./support/harness.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

globalThis.window = { viewport_size: () => ({ width: 1200, height: 900 }) };

const [Composer, D, S, Keeper] = await Promise.all(["chatcomposer", "drafts", "store", "keeper"].map((n) => mod(`bots/${n}.js`)));

const settle = async (cx) => { for (let i = 0; i < 6; i++) { await idle(); await Promise.all(cx.spawned); } if (cx.failures.length) throw cx.failures[0]; };
// Lets what can finish, finish: a send still being held does not.
const breathe = async (cx) => { for (let i = 0; i < 5; i++) { await idle(); await new Promise((r) => setTimeout(r, 10)); } if (cx.failures.length) throw cx.failures[0]; };
const gate = () => { let open, shut; const wait = new Promise((yes, no) => { open = yes; shut = no; }); wait.catch(() => {}); return { wait, open, fail: (why) => shut(new Error(why)) }; };

// The tools that make a picture smaller. (The harness's PATH has no PowerShell.)
const shrinks = process.platform === "win32" || process.platform === "darwin" || ["magick", "convert"].some((n) => spawnSync("sh", ["-c", `command -v ${n}`]).status === 0);
const powershell = () => {
  if (process.platform !== "win32") return;
  const exe = `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  fake.commands["powershell.exe"] = (args) => { const r = spawnSync(exe, args, { encoding: "utf8" }); return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" }; };
};

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), out.length - 4);
  return out;
};
function png(width, height) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + width * 3, 120);
  row[0] = 0;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array(height).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}

async function composer({ entries = [], search, keep = false } = {}) {
  if (!keep) {
    reset();
    powershell();
    await makeBot("scout", { first: false, chats: [{ id: "home" }, { id: "c1", title: "Side" }] });
  }
  const b = (await S.listBots())[0], cx = createContext();
  const area = TextareaState.new({ value: "" });
  let caret = null;
  area.selected_range = () => ({ start: caret ?? area.value().length, end: caret ?? area.value().length });
  area.set_selected_range = ({ start }) => { caret = start === area.value().length ? null : start; };
  const state = Composer.composerState(cx, { area, sources: () => ({ agent: "claude", bots: [{ slug: "clerk", name: "Clerk" }], items: [] }),
    index: { search: search ?? (async () => ({ entries, loading: false })) } });
  Composer.openDraft(state, b, "home", cx);
  await settle(cx);
  const type = async (value) => { caret = null; area.set_value(value); area.fire("change", {}, cx); await breathe(cx); };
  const open = async (chat) => { Composer.openDraft(state, b, chat, cx); await breathe(cx); };
  const file = (name, body = name) => { mkdirSync(join(fake.temp, "in"), { recursive: true }); const path = join(fake.temp, "in", name); writeFileSync(path, body); return path.replaceAll("\\", "/"); };
  return { b, cx, area, state, type, open, file, caret: (at) => { caret = at; }, draw: () => Composer.composerView({ foreground: "#111111", background: "#ffffff" }, state, {}) };
}
const names = (state) => state.draft.attachments.map((a) => a.name);
const saved = (b, chat) => D.createDrafts().load(b, chat);

test("Send pressed while files are still being added waits for them, and they go in the order given", async () => {
  const { cx, state, type, file } = await composer();
  await type("look at these");
  const first = file("one.ts"), second = file("two.ts"), third = file("three.ts"), sent = [];
  Composer.addFiles(state, [first, second], cx);
  Composer.addFiles(state, [third], cx);
  assert.ok(Composer.submit(state, cx, async (text) => { sent.push(text); }));
  await settle(cx);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].match(/one\.ts|two\.ts|three\.ts/g), ["one.ts", "two.ts", "three.ts"]);
  assert.deepEqual(state.draft.attachments, []);
});

test("a file that can't be added stops the send, which gives everything back", async () => {
  const { cx, area, state, type, file } = await composer();
  await type("with a missing one");
  const sent = [];
  Composer.addFiles(state, [file("here.ts"), `${fake.temp.replaceAll("\\", "/")}/gone.ts`], cx);
  Composer.submit(state, cx, async (text) => { sent.push(text); });
  await settle(cx);
  assert.deepEqual(sent, []);
  assert.equal(area.value(), "with a missing one");
  assert.deepEqual(names(state), ["here.ts"]);
  assert.match(state.note, /gone\.ts isn't there.*Nothing was sent/s);
});

test("after A, B, A during a slow send there is nothing to send a second time", async () => {
  const { cx, area, state, type, open } = await composer();
  await type("only once");
  const slow = gate(), sent = [];
  const deliver = async (text, to) => { sent.push([to.chat, text]); await slow.wait; };
  Composer.submit(state, cx, deliver);
  Composer.openDraft(state, state.key.b, "c1", cx);
  Composer.openDraft(state, state.key.b, "home", cx);
  await idle();
  assert.equal(area.value(), "", "it is on its way, not in the box");
  assert.equal(Composer.submit(state, cx, deliver), false);
  slow.open();
  await settle(cx);
  assert.deepEqual(sent, [["home", "only once"]]);
  await open("c1");
  await open("home");
  assert.equal(area.value(), "");
});

test("a send that fails gives back to its own chat: said there, on disk, with what was typed since", async () => {
  const { b, cx, area, state, type, open, file } = await composer();
  await type("first words");
  Composer.addFiles(state, [file("a.ts")], cx);
  await settle(cx);
  const slow = gate();
  Composer.submit(state, cx, () => slow.wait);
  await open("c1");
  await type("the other chat");
  await open("home");
  await type("typed since");
  await open("c1");
  slow.fail("The agent is not there.");
  await settle(cx);
  assert.equal(area.value(), "the other chat");
  assert.equal(state.note, "");
  assert.equal((await saved(b, "home")).text, "first words\ntyped since");
  assert.equal((await saved(b, "home")).attachments.length, 1);
  await open("home");
  assert.equal(area.value(), "first words\ntyped since");
  assert.deepEqual(names(state), ["a.ts"]);
  assert.equal(state.note, "The agent is not there.");
});

test("what is on its way stays on disk until it is known to have gone", async () => {
  const { b, cx, state, type } = await composer();
  await type("on its way");
  const slow = gate();
  Composer.submit(state, cx, () => slow.wait);
  await idle();
  await state.drafts.flush({ all: true });
  assert.equal((await saved(b, "home")).text, "on its way", "a reload now would not lose it");
  slow.open();
  await settle(cx);
  assert.equal((await saved(b, "home")).text, "");
});

test("two that fail come back in the order they were sent, whichever fails first", async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const { cx, area, state, type } = await composer();
    const slow = [gate(), gate()];
    await type("one");
    Composer.submit(state, cx, () => slow[0].wait);
    await type("two");
    Composer.submit(state, cx, () => slow[1].wait);
    await type("three");
    for (const n of order) { slow[n].fail("No."); await idle(); await idle(); }
    await settle(cx);
    assert.equal(area.value(), "one\ntwo\nthree", `failed in the order ${order}`);
  }
});

test("a chat opened again as its send finishes doesn't get the sent words back", async () => {
  const { b, cx, area, state, type, file } = await composer();
  await type("said once");
  Composer.addFiles(state, [file("shot.png", png(40, 40))], cx);
  await settle(cx);
  Composer.openDraft(state, b, "c1", cx);
  await breathe(cx);
  Composer.openDraft(state, b, "home", cx);
  await breathe(cx);
  const slow = gate();
  Composer.submit(state, cx, () => slow.wait);
  await breathe(cx);
  Composer.openDraft(state, b, "c1", cx);
  slow.open();
  // The send has finished its delivery, not yet what it does after.
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  Composer.openDraft(state, b, "home", cx);
  await settle(cx);
  assert.equal(area.value(), "");
  assert.deepEqual(state.draft.attachments, []);
});

test("Enter's new line is not kept in a message that comes back", async () => {
  const { cx, area, state, type } = await composer();
  await type("done\n");
  Composer.submit(state, cx, async () => { throw new Error("No."); });
  await settle(cx);
  assert.equal(area.value(), "done");
});

test("a paste from the clipboard goes to the chat it was pasted in, and a Send waits for it", async () => {
  const { cx, area, state, open, file } = await composer();
  const clip = gate(), path = file("clip.txt");
  Composer.addFiles(state, () => clip.wait.then(() => [path]), cx);
  await idle();
  Composer.openDraft(state, state.key.b, "c1", cx);
  await idle();
  clip.open();
  await settle(cx);
  assert.deepEqual(names(state), []);
  assert.equal(area.value(), "");
  await open("home");
  assert.deepEqual(names(state), ["clip.txt"]);
});

test("giving words and files back names its chat, shown or not", async () => {
  const { b, cx, area, state, type, open } = await composer();
  await type("mine");
  await open("c1");
  Composer.giveBack(state, b, "home", "steer that was refused", cx);
  Composer.addText(state, b, "home", "Set up an automation: ", cx);
  await settle(cx);
  assert.equal(area.value(), "");
  assert.equal((await saved(b, "home")).text, "steer that was refused\nmine\nSet up an automation: ");
  await open("home");
  assert.equal(area.value(), "steer that was refused\nmine\nSet up an automation: ");
});

test("the @ menu replaces nothing when the caret has left the word it is for", async () => {
  const { cx, area, state, type, caret, draw } = await composer();
  await type("hello @cl");
  assert.ok(state.menu.entries.length);
  caret(0); // Home: nothing is typed, so the menu has not heard of it
  Composer.menuKey(state, "enter", cx);
  assert.equal(area.value(), "hello @cl");
  assert.equal(state.menu, null);
});

test("Enter while the menu is still looking does not send the half-typed message", async () => {
  const slow = gate();
  const { cx, area, state, type, draw } = await composer({ search: () => slow.wait });
  await type("see @zz");
  assert.ok(state.menu?.loading);
  const box = byId({ $tag: "root", $kids: [draw()].flat(), $calls: [], $args: [] }, "composer-box");
  assert.ok(box.$calls.some(([n]) => n === "key_context"), "the menu's keys are bound while it looks");
  Composer.menuKey(state, "enter", cx);
  assert.equal(area.value(), "see @zz");
  slow.open({ entries: [], loading: false });
  await settle(cx);
});

test("a picture's small copy is small, is per bot, and goes with the chip, the message and the chat", { skip: !shrinks }, async () => {
  const { b, cx, area, state, type, file, draw } = await composer();
  // The mac's own shrinker: kept off the tests' PATH otherwise.
  if (process.platform === "darwin") symlinkSync("/usr/bin/sips", join(fake.bin, "sips"));
  const thumbs = () => (existsSync(join(fake.appHome, "bot-thumbs")) ? readdirSync(join(fake.appHome, "bot-thumbs")) : []);
  const add = async (name) => { Composer.addFiles(state, [file(name, png(900, 600))], cx); await settle(cx); await state.thumbing; return state.draft.attachments.at(-1); };
  const one = await add("shot.png");
  assert.equal(state.thumbs.get(one.id), `bot-thumbs/thumb-scout-${one.id}.png`);
  const small = join(fake.appHome, state.thumbs.get(one.id));
  const { readFileSync } = await import("node:fs");
  assert.equal(readFileSync(small).readUInt32BE(16), 320, "made to fit, not a copy");
  byId({ $tag: "root", $kids: [draw()].flat(), $calls: [], $args: [] }, `att-${one.id}-off`).$on.on_click({}, cx);
  await settle(cx);
  assert.deepEqual(thumbs(), [], "removed with its chip");
  await add("two.png");
  await type("go");
  Composer.submit(state, cx, async () => {});
  await settle(cx);
  assert.equal(thumbs().length, 1, "it stays for the message that was sent");
  const three = await add("three.png");
  assert.equal(thumbs().length, 2);
  await Composer.forget(state, b, "home");
  assert.deepEqual(thumbs(), [], "removed with the chat");
  assert.ok(!existsSync(three.path));
  assert.deepEqual(await saved(b, "home"), { text: "", attachments: [] });
});

test("a picture that is no picture gets no small copy, and nothing is left behind", async () => {
  const { cx, state, file } = await composer();
  Composer.addFiles(state, [file("broken.png", Buffer.from("89504e470d0a1a0a0000", "hex"))], cx);
  await settle(cx);
  await state.thumbing;
  assert.equal(state.thumbs.get(state.draft.attachments[0].id), null);
  assert.ok(!existsSync(join(fake.appHome, "bot-thumbs")) || !readdirSync(join(fake.appHome, "bot-thumbs")).length);
});

test("a message to a bot not listed yet goes to that bot, never to the one shown before", async () => {
  const { b, cx, state, type } = await composer();
  Composer.openDraft(state, null, "home", cx);
  await type("hello newbie");
  assert.equal(Composer.submit(state, cx, async () => assert.fail("sent")), false);
  await makeBot("newbie", { first: false, chats: [{ id: "home" }] });
  const newbie = (await S.listBots()).find((x) => x.slug === "newbie");
  Composer.openDraft(state, newbie, "home", cx);
  await settle(cx);
  assert.equal(state.area.value(), "hello newbie");
  const sent = [];
  Composer.submit(state, cx, async (text, to) => { sent.push([to.b.slug, text]); });
  await settle(cx);
  assert.deepEqual(sent, [["newbie", "hello newbie"]]);
  assert.equal((await saved(b, "home")).text, "");
});

test("closed in the middle of a send, the words come back saying they may have gone", async () => {
  const one = await composer(), going = gate();
  await one.type("deploy it");
  Composer.submit(one.state, one.cx, () => going.wait);
  await breathe(one.cx);
  await one.state.drafts.flush({ all: true });
  const two = await composer({ keep: true });
  assert.equal(two.area.value(), "deploy it");
  assert.match(two.state.note, /may already have been sent/);
  going.open();
  await settle(one.cx);
  // One that went, or that failed here and came back, says nothing of the kind.
  const three = await composer();
  await three.type("fine");
  Composer.submit(three.state, three.cx, async () => {});
  await settle(three.cx);
  await three.type("again");
  await three.state.drafts.flush({ all: true });
  assert.equal((await composer({ keep: true })).state.note, "");
});

test("a chat deleted by another copy is not written back, and a picture on its way leaves no copy", async () => {
  const { b, cx, state, type, open, file } = await composer();
  await open("c1");
  await type("secret plan");
  const picture = file("shot.png", png(8, 8)), there = gate();
  Composer.addFiles(state, async () => { await there.wait; return [picture]; }, cx);
  await Keeper.forget(b, ["c1"], { end: async () => {} });
  there.open();
  await settle(cx);
  await type("secret plan, more");
  await state.drafts.flush({ all: true });
  assert.equal((await saved(b, "c1")).text, "");
  const kept = join(b.home, "attachments");
  assert.deepEqual(existsSync(kept) ? readdirSync(kept) : [], []);
});

test("leaving the box writes what was typed at once: no close hook is there to do it", async () => {
  const { b, cx, area, type } = await composer();
  await type("half a thought");
  area.fire("blur", {}, cx);
  await breathe(cx);
  assert.ok(existsSync(D.draftPath(b, "home")));
});

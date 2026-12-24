// drafts.js: what is typed and attached in each chat, kept until it is sent or the chat goes.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";

const D = await mod("bots/drafts.js");
const none = () => ({ attachments: [] });
const S = await mod("bots/store.js");

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(20)]);
async function scout() {
  reset();
  await makeBot("scout", { first: false, chats: [{ id: "home" }, { id: "c1", title: "Side" }], closed: [{ id: "c2", agent: "claude" }] });
  return (await S.listBots())[0];
}
const file = (name, content = "x") => {
  const path = join(fake.temp, name);
  writeFileSync(path, content);
  return path.replaceAll("\\", "/");
};

test("a draft is written after a pause, is there after a reload, and goes when emptied", async () => {
  const b = await scout();
  let at = 0;
  const drafts = D.createDrafts({ now: () => at });
  const path = D.draftPath(b, "c1");
  drafts.set(b, "c1", { text: "half a th" });
  at = 100;
  drafts.set(b, "c1", { text: "half a thought" });
  at = 100 + D.PAUSE - 1;
  assert.equal(await drafts.flush(), true); // still typing
  assert.equal(existsSync(path), false);
  assert.equal((await drafts.load(b, "c1")).text, "half a thought");
  at = 100 + D.PAUSE;
  assert.equal(await drafts.flush(), false);
  assert.deepEqual(await D.createDrafts().load(b, "c1"), { text: "half a thought", attachments: [] });
  drafts.set(b, "home", { text: "now" });
  await drafts.flush({ all: true }); // switching away
  assert.equal((await D.createDrafts().load(b, "home")).text, "now");
  drafts.set(b, "c1", { text: "   " });
  await drafts.flush({ all: true });
  assert.equal(existsSync(path), false);
});

test("a draft is bounded, a broken file is an empty draft, and one chat's write leaves another's", async () => {
  const b = await scout(), one = D.createDrafts(), two = D.createDrafts();
  one.set(b, "home", { text: "x".repeat(D.LIMITS.text + 5), attachments: [null, ...Array(20).fill({ path: "/a" })] });
  two.set(b, "c1", { text: "from the other window" });
  await one.flush({ all: true });
  await two.flush({ all: true });
  const kept = await D.createDrafts().load(b, "home");
  // (Twice one message's attachments: a failed send put back with newer ones loses none.)
  assert.deepEqual([kept.text.length, kept.attachments.length], [D.LIMITS.text, 2 * D.LIMITS.attachments]);
  assert.equal((await one.load(b, "c1")).text, "from the other window");
  writeFileSync(D.draftPath(b, "home"), "{half");
  assert.deepEqual(await D.createDrafts().load(b, "home"), { text: "", attachments: [] });
});

test("drafts of chats that are gone are removed; an open or closed chat keeps its own", async () => {
  const b = await scout(), drafts = D.createDrafts();
  for (const chat of ["home", "c1", "c2", "gone"]) drafts.set(b, chat, { text: chat });
  await drafts.flush({ all: true });
  await drafts.sweep(b);
  assert.deepEqual((await drafts.chats(b)).sort(), ["c1", "c2", "home"]);
  drafts.set(b, "c1", { text: "typed again" });
  await drafts.drop(b, "c1");
  await drafts.flush({ all: true });
  assert.equal(existsSync(D.draftPath(b, "c1")), false);
});

test("attachments: an image is checked and kept, anything else is referred to where it is", async () => {
  const b = await scout();
  const shot = await D.attach(b, file("My Shot.PNG", PNG), { draft: none() });
  assert.deepEqual([shot.kind, shot.stored, shot.size, shot.name], ["image", true, PNG.length, "My Shot.PNG"]);
  assert.ok(shot.path.startsWith(`${b.home.replaceAll("\\", "/")}/attachments/image-`) && shot.path.endsWith(".png"));
  assert.deepEqual(readFileSync(shot.path), PNG);
  const same = await D.attach(b, shot.path, { draft: none() }); // one already kept isn't copied again, and has its owner
  assert.deepEqual([same.path, same.stored], [shot.path, false]);
  const note = await D.attach(b, file("note.txt", "hello"), { draft: none() });
  assert.deepEqual([note.kind, note.stored, note.size], ["file", false, 5]);
  const dir = join(fake.temp, "a folder");
  mkdirSync(dir);
  assert.equal((await D.attach(b, dir, { draft: none() })).kind, "folder");
  await assert.rejects(D.attach(b, `${fake.temp}/nowhere`, { draft: none() }), /isn't there/);
  await assert.rejects(D.attach(b, "a\nb", { draft: none() }), /can't be attached/);
  const big = file("big.png", PNG);
  truncateSync(big, D.LIMITS.image + 1);
  await assert.rejects(D.attach(b, big, { draft: none() }), /over 10 MB/);
  const huge = file("huge.bin");
  truncateSync(huge, D.LIMITS.file + 1);
  await assert.rejects(D.attach(b, huge, { draft: none() }), /over 100 MB/);
  await assert.rejects(D.attach(b, note.path, { draft: { attachments: Array(10).fill(note) } }), /At most 10/);
});

test("a long paste is kept as a file; taking off removes only the copies made; the message names them", async () => {
  const b = await scout();
  const paste = await D.keepPaste(b, "line\n".repeat(10000), { draft: none() });
  assert.deepEqual([paste.kind, paste.size], ["paste", 50000]);
  assert.equal(readFileSync(paste.path, "utf8").length, 50000);
  const image = await D.attach(b, file("a.png", PNG), { draft: none() }), doc = await D.attach(b, file("doc.md"), { draft: none() });
  assert.equal(D.compose({ text: " look at these \n", attachments: [image, paste, doc] }),
    `look at these\n[Image: ${image.path}]\n[Pasted text: ${paste.path}]\n[File: ${doc.path}]`);
  assert.equal(D.compose({ text: "", attachments: [doc] }), `[File: ${doc.path}]`);
  await D.discard(b, image);
  await D.discard(b, doc);
  assert.deepEqual([existsSync(image.path), existsSync(doc.path), existsSync(paste.path)], [false, true, true]);
});

// ---- review 3a ----

const link = (target, path, type) => { try { symlinkSync(target, path, type); return true; } catch { return false; } };

test("F4: discard removes only a copy this module made, in its own folder", async () => {
  const b = await scout();
  const home = b.home.replaceAll("\\", "/"), own = `${home}/attachments`;
  mkdirSync(join(b.home, "uploads"), { recursive: true });
  const sent = join(b.home, "uploads", "image-1-1-0000abcd.png");
  writeFileSync(sent, PNG);
  writeFileSync(join(b.home, "keep.png"), PNG);
  for (const from of [sent.replaceAll("\\", "/"), `${home}/uploads/../keep.png`, `${home}/keep.png`]) {
    const a = await D.attach(b, from, { draft: none() });
    await D.discard(b, { ...a });
    await D.discard(b, { ...a, stored: true });
  }
  assert.deepEqual([existsSync(sent), existsSync(join(b.home, "keep.png"))], [true, true]);
  const made = await D.attach(b, file("shot.png", PNG), { draft: none() });
  assert.ok(made.stored && made.path.startsWith(`${own}/`), made.path);
  const again = await D.attach(b, made.path, { draft: none() }); // referring to it again makes it no second owner
  await D.discard(b, again);
  assert.ok(existsSync(made.path));
  const name = made.path.split("/").pop();
  for (const path of [`${own}/../attachments/${name}`, `${own.toUpperCase()}/${name}`, `${own}/${name.toUpperCase()}`, `${own}/sub/../${name}`]) await D.discard(b, { ...made, path });
  assert.ok(existsSync(made.path));
  writeFileSync(join(own, "report.txt"), "not ours by name");
  await D.discard(b, { ...made, path: `${own}/report.txt` });
  assert.ok(existsSync(join(own, "report.txt")));
  if (link(sent, join(own, "image-2-2-0000abcd.png"), "file")) {
    await D.discard(b, { ...made, path: `${own}/image-2-2-0000abcd.png` });
    assert.ok(existsSync(sent));
  }
  await D.discard(b, made);
  assert.equal(existsSync(made.path), false);
  // Its folder turned into a link elsewhere: nothing there is deleted.
  rmSync(join(b.home, "attachments"), { recursive: true });
  assert.ok(link(join(b.home, "uploads"), join(b.home, "attachments"), "junction"));
  await D.discard(b, { ...made, path: `${own}/image-1-1-0000abcd.png` });
  assert.ok(existsSync(sent));
});

test("F8: ordinary files are not refused: brackets in the name, an image named as another kind", async () => {
  const b = await scout();
  assert.equal((await D.attach(b, file("report [final].pdf"), { draft: none() })).kind, "file");
  const jpg = await D.attach(b, file("photo.jpg", PNG), { draft: none() });
  assert.deepEqual([jpg.kind, jpg.path.endsWith(".png")], ["image", true]);
  assert.equal((await D.attach(b, file("odd.png", "not an image"), { draft: none() })).kind, "file");
});

test("F9: what was never sent goes with its draft, and a stale bot sweeps no newer chat", async () => {
  const b = await scout(), drafts = D.createDrafts();
  const shot = await D.attach(b, file("shot.png", PNG), { draft: none() }), paste = await D.keepPaste(b, "x".repeat(40000), { draft: none() }), doc = await D.attach(b, file("doc.md"), { draft: none() });
  drafts.set(b, "c1", { text: "hi", attachments: [shot, paste, doc] });
  await drafts.flush({ all: true });
  await drafts.drop(b, "c1");
  assert.deepEqual([existsSync(shot.path), existsSync(paste.path), existsSync(doc.path)], [false, false, true]);
  // Sent: the view empties the draft, and the files the message names stay.
  const kept = await D.keepPaste(b, "y".repeat(40000), { draft: none() });
  drafts.set(b, "c1", { text: "see", attachments: [kept] });
  await drafts.flush({ all: true });
  drafts.set(b, "c1", { text: "" });
  await drafts.drop(b, "c1");
  assert.ok(existsSync(kept.path));
  const late = await D.keepPaste(b, "z".repeat(40000), { draft: none() }), before = [...b.chats];
  drafts.set(b, "c3", { text: "in a new chat", attachments: [late] });
  await drafts.flush({ all: true });
  await S.saveMeta(b, { chats: [...b.chats, { id: "c3", title: "New" }] });
  await drafts.sweep(b); // b was read before c3 was made
  assert.equal((await drafts.load(b, "c3")).text, "in a new chat");
  assert.ok(existsSync(late.path));
  await S.saveMeta(b, { chats: before });
  await drafts.sweep(b);
  assert.deepEqual([(await drafts.load(b, "c3")).text, existsSync(late.path)], ["", false]);
});

test("what was sent leaves the draft on disk, so a reload can't bring it back and take its files", async () => {
  const b = await scout(), drafts = D.createDrafts();
  const paste = await D.keepPaste(b, "x".repeat(30000), { draft: none() });
  drafts.set(b, "c1", { text: "look", attachments: [paste] });
  await drafts.flush({ all: true });
  const send = drafts.sending(b, "c1", { text: "look", attachments: [paste] });
  assert.equal(await send.sent(), false);
  const after = D.createDrafts(); // the window reloads
  assert.deepEqual(await after.load(b, "c1"), { text: "", attachments: [] });
  await after.drop(b, "c1");
  assert.ok(existsSync(paste.path), "the message that was sent still names it");
});

test("a slow send clears what was sent and nothing typed since; a failed one gives it back", async () => {
  const b = await scout(), drafts = D.createDrafts();
  const one = await D.keepPaste(b, "1".repeat(30000), { draft: none() }), two = await D.keepPaste(b, "2".repeat(30000), { draft: none() });
  const first = { text: "look", attachments: [one] };
  const shown = async () => { const d = await drafts.load(b, "c1"); return [d.text, d.attachments.map((a) => a.id)]; };
  // Typed while it went: the box was emptied and written in again.
  drafts.set(b, "c1", first);
  let send = drafts.sending(b, "c1", first);
  drafts.set(b, "c1", { text: "" });
  drafts.set(b, "c1", { text: "and another thing", attachments: [two] });
  await send.sent();
  assert.deepEqual(await shown(), ["and another thing", [two.id]]);
  // A box that kept its chips: the sent one leaves, the new one stays.
  drafts.set(b, "c1", first);
  send = drafts.sending(b, "c1", first);
  drafts.set(b, "c1", { text: "more", attachments: [one, two] });
  await send.sent();
  assert.deepEqual(await shown(), ["more", [two.id]]);
  // The same words typed again are new words.
  drafts.set(b, "c1", { text: "continue" });
  send = drafts.sending(b, "c1", { text: "continue" });
  drafts.set(b, "c1", { text: "continue" });
  await send.sent();
  assert.deepEqual(await shown(), ["continue", []]);
  // It failed: what was sent is back, before what was typed since, with its chips.
  drafts.set(b, "c1", first);
  send = drafts.sending(b, "c1", first);
  drafts.set(b, "c1", { text: "" });
  drafts.set(b, "c1", { text: "later words", attachments: [two] });
  const back = await send.failed();
  assert.deepEqual([back.text, back.attachments.map((a) => a.id)], ["look\nlater words", [one.id, two.id]]);
  assert.deepEqual(await shown(), ["look\nlater words", [one.id, two.id]]);
  assert.equal((await D.createDrafts().load(b, "c1")).text, "look\nlater words"); // on disk
  // Nothing typed: it is simply still there.
  drafts.set(b, "c1", first);
  send = drafts.sending(b, "c1", first);
  assert.deepEqual([(await send.failed()).text, (await shown())[1]], ["look", [one.id]]);
  assert.throws(() => drafts.sending(b, "c1"), /draft/);
});

test("a draft that could not be removed is not taken for removed", async () => {
  const b = await scout(), drafts = D.createDrafts();
  const paste = await D.keepPaste(b, "x".repeat(30000), { draft: none() });
  drafts.set(b, "c1", { text: "look", attachments: [paste] });
  await drafts.flush({ all: true });
  const real = fake.commands;
  fake.commands = new Proxy(real, { get: (all, name) => (/(^|[\\/])rm(\.exe)?$/.test(String(name)) ? () => ({ code: 1, stdout: "", stderr: "rm: Permission denied" }) : all[name]) });
  assert.equal(await drafts.sending(b, "c1", { text: "look", attachments: [paste] }).sent(), true); // still to be written
  await assert.rejects(drafts.drop(b, "c1"), /Permission denied/);
  assert.ok(existsSync(paste.path), "its chip is still on disk");
  fake.commands = real;
  assert.equal(await drafts.flush({ all: true }), false);
});

test("files dropped together keep the limit, and none is left over", async () => {
  const b = await scout(), draft = none();
  const files = Array.from({ length: 12 }, (_, i) => file(`p${i}.png`, PNG));
  const done = await Promise.allSettled(files.map((path) => D.attach(b, path, { draft })));
  assert.deepEqual([done.filter((r) => r.status === "fulfilled").length, draft.attachments.length], [D.LIMITS.attachments, D.LIMITS.attachments]);
  assert.match(String(done.find((r) => r.status === "rejected").reason), /At most 10/);
  assert.equal(readdirSync(join(b.home, "attachments")).length, D.LIMITS.attachments);
  await assert.rejects(D.keepPaste(b, "x", { draft }), /At most 10/);
  // One that fails gives its place back.
  const other = none();
  await assert.rejects(D.attach(b, `${fake.temp}/nowhere`, { draft: other }), /isn't there/);
  for (let i = 0; i < 10; i++) await D.attach(b, files[i], { draft: other });
  assert.equal(other.attachments.length, 10);
});

test("attaching needs the draft it goes on, and a long paste becomes a file before it is too long to type", async () => {
  const b = await scout();
  await assert.rejects(D.attach(b, file("n.txt", "x")), /draft/);
  await assert.rejects(D.keepPaste(b, "x"), /draft/);
  assert.ok(D.LIMITS.paste <= 24000);
});

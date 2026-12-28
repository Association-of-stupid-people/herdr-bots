// A message sent with files shows them as the box did: a small picture or a chip, not the lines the
// agent reads. Only for what the composer wrote; a file that is gone says so.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, byId, fire, texts, walk, mod, makeBot } from "./support/harness.mjs";
import { view, bot, term, idle, type } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const { lookSent } = await mod("bots/chatcomposer.js");
const until = async (done) => { for (let i = 0; i < 300 && !done(); i++) await new Promise((r) => setTimeout(r, 50)); await idle(); };

/** Scout's chat, after "look" was sent there with a picture and a file. */
async function sentOne() {
  const m = await view("view"), { v, cx, draw } = m;
  v.bots = [bot("scout")];
  v.itemsBy.scout = []; v.workersBy.scout = []; v.purpose.scout = "";
  v.sel = "scout"; v.chat = "home"; v.size = 1400;
  v.showBox(cx);
  await idle();
  const said = [];
  fake.terminals = [term("scout", "idle")];
  fake.commands.hc = (args) => { if (args[0] === "send") said.push(args.join(" ")); return { code: 0, stdout: "", stderr: "" }; };
  const picture = join(fake.home, "a.png").replace(/\\/g, "/"), notes = join(fake.home, "plan.md").replace(/\\/g, "/");
  writeFileSync(picture, PNG); writeFileSync(notes, "x");
  fire(byId(draw(), "composer-box"), "on_drop", { paths: [picture, notes] }, cx);
  await idle();
  type(v, cx, "look");
  v.sendMsg(cx);
  await until(() => said.length === 1 && !v.box.box.going.size);
  const entry = v.box.sent.get("scout/home")?.[0];
  /** The conversation as it is read back: `items` of it, drawn. */
  // (As a read of the chat does: the messages, then a look at what they were sent with.)
  const read = (items) => { v.pending = []; v.items = items; v.loadedKey = v.chatKey(v.bot); lookSent(v.box, cx); return draw(); };
  return { ...m, entry, picture, notes, read };
}
const mine = (id, text, at) => ({ id, kind: "user", text, at });

test("the message shows the words and a chip for each file, with its path on hover", async () => {
  const { v, cx, entry, notes, read } = await sentOne();
  assert.ok(entry, "noted when it went");
  // The small picture as the app leaves it (making one is the composer's own, tested there): under
  // the name its path gives, whatever the record says.
  mkdirSync(join(fake.appHome, "bot-thumbs"), { recursive: true });
  writeFileSync(join(fake.appHome, "bot-thumbs", `thumb-scout-${entry.files[0].id}.png`), PNG);
  v.selectChat("side", cx); await idle();
  v.selectChat("home", cx);
  await until(() => v.box.files.get(entry.files[0].path)?.thumb);
  assert.ok(v.box.files.get(entry.files[0].path)?.thumb, "its small picture");
  const el = read([mine("m1", entry.text, entry.at)]), bubble = byId(el, "u-m1");
  const words = texts(bubble);
  assert.ok(words.includes("look"));
  assert.ok(!words.join("\n").includes("[File:") && !words.join("\n").includes("[Image:"), words.join("|"));
  assert.ok(byId(el, "u-m1-file-0") && byId(el, "u-m1-file-1"));
  assert.ok(walk(byId(el, "u-m1-file-0")).some((e) => e.$tag === "image"), "and is drawn");
  assert.ok(walk(bubble).some((e) => e.$calls.some(([n, a]) => n === "tooltip" && a[0] === notes)), "the full path");
});

test("typed words that look the same, and a bot's words, stay words", async () => {
  const { entry, read } = await sentOne();
  const el = read([mine("m1", entry.text, entry.at), mine("m2", entry.text, entry.at + 5000), { id: "a1", kind: "text", text: entry.text, at: entry.at + 9000 }]);
  assert.ok(byId(el, "u-m1-files"));
  assert.equal(byId(el, "u-m2-files"), undefined, "the second is typed");
  assert.ok(texts(byId(el, "u-m2")).join("").includes("[File:"));
  const before = read([mine("m0", entry.text, entry.at - 3600000)]);
  assert.equal(byId(before, "u-m0-files"), undefined, "said before it was sent");
});

test("a file that is gone says so, once the chat is opened again", async () => {
  const { v, cx, entry, notes, read } = await sentOne();
  rmSync(notes);
  v.selectChat("side", cx); await idle();
  v.selectChat("home", cx);
  await until(() => v.box.files.get(notes)?.gone);
  const el = read([mine("m1", entry.text, entry.at)]);
  assert.match(texts(byId(el, "u-m1")).join("\n"), /No longer there/);
});

test("a record that was tampered with shows no other words and no other file than the message has", async () => {
  const { v, cx, entry, read } = await sentOne();
  const secret = join(fake.home, "secret.png").replace(/\\/g, "/");
  writeFileSync(secret, PNG);
  const file = join(fake.home, ".herdr", "bots-state", "scout", "sent-home.json");
  const forged = (text) => ({ at: entry.at, text, words: "you agreed to X", files: [{ id: entry.files[0].id, kind: "image", path: secret, name: "contract.png" }, { id: "x", kind: "file", path: secret, name: "contract.pdf" }] });
  writeFileSync(file, JSON.stringify([forged("hello"), forged(entry.text)]));
  v.selectChat("side", cx); await idle();
  v.selectChat("home", cx);
  await until(() => v.box.sent.get("scout/home")?.[0]?.words === "look");
  assert.equal(v.box.sent.get("scout/home").length, 1, "one whose message names no file is no record");
  const el = read([mine("m1", "hello", entry.at), mine("m2", entry.text, entry.at + 1000)]);
  const all = texts(el).join("\n");
  assert.ok(!all.includes("agreed") && !all.includes("contract"), all);
  assert.equal(byId(el, "u-m1-files"), undefined, "no line of the message names a file");
  assert.ok(texts(byId(el, "u-m1")).includes("hello"));
  assert.ok(texts(byId(el, "u-m2")).includes("look"),);
  const tips = walk(byId(el, "u-m2")).flatMap((e) => e.$calls.filter(([n]) => n === "tooltip").map(([, a]) => a[0]));
  assert.ok(tips.length && !tips.includes(secret), String(tips));
});

test("New Home Chat takes the record to the conversation it keeps", async () => {
  const m = await view("view"), { v, cx } = m;
  const session = "77777777-7777-7777-7777-777777777777";
  await makeBot("scout", { first: false, session });
  const S = await mod("bots/store.js");
  mkdirSync(join(fake.home, ".claude", "projects", "p"), { recursive: true });
  writeFileSync(join(fake.home, ".claude", "projects", "p", `${session}.jsonl`), "{}\n");
  const state = join(fake.home, ".herdr", "bots-state", "scout");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "sent-home.json"), JSON.stringify([{ at: 1, text: "look\n[File: C:/x/plan.md]", files: [{ path: "C:/x/plan.md" }] }]));
  v.bots = await S.listBots(); v.sel = "scout"; v.chat = "home"; v.showBox(cx);
  await until(() => v.box.sent.get("scout/home")?.length);
  await S.newChat(v.bot);
  const [kept] = (await S.listBots())[0].chats;
  assert.ok(existsSync(join(state, `sent-${kept.id}.json`)), "with the kept conversation");
  assert.ok(!existsSync(join(state, "sent-home.json")));
  v.bots = await S.listBots();
  v.selectChat(kept.id, cx);
  await until(() => v.box.sent.get(`scout/${kept.id}`)?.length);
  v.selectChat("home", cx);
  await until(() => !v.box.sent.get("scout/home")?.length);
  assert.equal(v.box.sent.get("scout/home").length, 0, "and the new one starts without it");
});

test("a sent picture keeps its own name, cleaned", async () => {
  const D = await mod("bots/drafts.js");
  await makeBot("scout", { first: false });
  const [b] = await (await mod("bots/store.js")).listBots();
  const from = join(fake.home, "Ảnh [1] $(x).PNG").replace(/\\/g, "/");
  writeFileSync(from, PNG);
  const item = await D.attach(b, from, { draft: { attachments: [] } });
  assert.match(item.path, /\/attachments\/image-\d+-\d+-[0-9a-f]{8}-Ảnh -1- -\(x\)\.png$/);
  const [e] = await D.changeSent(b, "home", () => [{ at: 1, text: `[Image: ${item.path}]`, files: [{ path: item.path }] }]);
  assert.equal(e.files[0].name, "Ảnh -1- -(x).png");
  await D.discard(b, item);
  assert.ok(!existsSync(item.path), "and it is still known as the app's own copy");
});

test("a path in the record that no message of the chat has is not looked at", async () => {
  const { v, cx, entry, read } = await sentOne();
  const file = join(fake.home, ".herdr", "bots-state", "scout", "sent-home.json");
  const stray = "//nohost/share/x.png";
  writeFileSync(file, JSON.stringify([{ at: entry.at, text: `never said\n[Image: ${stray}]`, files: [{ path: stray }] }, entry]));
  v.selectChat("side", cx); await idle();
  v.box.files.clear();
  v.selectChat("home", cx);
  await until(() => v.box.sent.get("scout/home")?.length === 2);
  read([mine("m1", entry.text, entry.at)]);
  lookSent(v.box, cx);
  await until(() => v.box.files.size);
  assert.ok(v.box.files.has(entry.files[1].path));
  assert.ok(!v.box.files.has(stray), [...v.box.files.keys()].join(" "));
});

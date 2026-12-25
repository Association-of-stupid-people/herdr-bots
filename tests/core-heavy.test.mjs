// A chat whose last lines weigh megabytes. Herdr ends a script at about 50 ms, so what reaches the
// script is kept small and what is left is worked through a stretch at a time. Held here by the work
// done, not by a clock: what JSON.parse is given between two pauses, and what a pattern is run on.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, idle } from "./support/harness.mjs";
import { LAYOUT } from "./ui-helpers.mjs";

const S = await mod("bots/store.js"), C = await mod("bots/cards.js");
const MOST = 1 << 20; // the most one stretch is given, plus the line that goes over it
let n = 0;

/** A session file of these lines, more than the app reads by itself. */
function written(lines) {
  const session = `88888888-8888-8888-8888-${String(++n).padStart(12, "0")}`, dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${session}.jsonl`);
  writeFileSync(path, lines.map((l) => `${l}\n`).join(""));
  return { session, path: path.replaceAll("\\", "/") };
}
const at = "2026-01-01T10:00:00Z";
const call = (i) => JSON.stringify({ type: "assistant", uuid: `a${i}`, timestamp: at, message: { role: "assistant", content: [{ type: "tool_use", id: `t${i}`, name: "Read", input: { file_path: `D:/shots/${i}.png` } }] } });
const answer = (i, content, more = {}) => JSON.stringify({ type: "user", uuid: `r${i}`, timestamp: at, message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${i}`, content }] }, ...more });
/** 400 lines, half of them a screenshot as Claude Code writes one (twice over): 6 MB. */
const screenshots = () => Array.from({ length: 200 }, (_, i) => {
  const data = "A".repeat(15000);
  return [call(i), answer(i, [{ type: "image", source: { type: "base64", media_type: "image/png", data } }], { toolUseResult: { type: "image", file: { base64: data, type: "image/png" } } })];
}).flat();
/** 400 lines of long answers: 6 MB of words. */
const words = () => Array.from({ length: 400 }, (_, i) => JSON.stringify({ type: "assistant", uuid: `a${i}`, timestamp: at, message: { role: "assistant", content: [{ type: "text", text: `${i} ${"word ".repeat(3200)}` }] } }));

/**
 * Counts, while `run` goes: what was parsed of the session's lines, in all and in one stretch of script.
 * A stretch ends at a pause, and as in the app wherever a program or file call comes back.
 */
async function watched(run) {
  const seen = { all: 0, stretch: 0, most: 0, pauses: 0, wholeLines: 0 };
  const parse = JSON.parse, exec = RegExp.prototype.exec;
  const line = (s) => typeof s === "string" && s.startsWith('{"') && s.includes('"uuid":');
  JSON.parse = function (text, ...more) {
    if (line(text)) {
      if (!seen.stretch) setImmediate(() => { seen.stretch = 0; }); // (a pause of the test's comes back before this)
      seen.all += text.length; seen.stretch += text.length; seen.most = Math.max(seen.most, seen.stretch);
    }
    return parse.call(this, text, ...more);
  };
  RegExp.prototype.exec = function (text) { if (line(text)) seen.wholeLines++; return exec.call(this, text); };
  const pause = async () => { seen.pauses++; seen.stretch = 0; };
  try { await run(pause, seen); } finally { JSON.parse = parse; RegExp.prototype.exec = exec; }
  return seen;
}

test("screenshots are left in the file, and no pattern is run over a line", async () => {
  reset();
  const { session, path } = written(screenshots());
  let items, deck;
  const seen = await watched(async () => {
    const found = await S.sessionFile(session);
    items = await S.claudeTranscript(session, 400, true);
    C.feedTail((deck = new C.Deck()), found, S.tailOf(found));
  });
  assert.ok(path);
  assert.equal(items.filter((i) => i.kind === "step").length, 200);
  assert.equal(deck.cards.length, 200);
  assert.ok(seen.all < 500000, `${seen.all} characters parsed of a 6 MB tail`);
  assert.equal(seen.wholeLines, 0);
});

test("a heavy chat's items and step cards are made a stretch at a time", async () => {
  reset();
  const { session } = written(words());
  let items, deck, calls = 0;
  const seen = await watched(async (pause) => {
    const found = await S.sessionFile(session);
    items = await S.claudeTranscript(session, 400, true, null, pause);
    await pause(); // (between the two, as the view does)
    deck = new C.Deck();
    do { C.feedTail(deck, found, S.tailOf(found), { most: S.STRETCH.chars }); calls++; await pause(); } while (deck.more);
  });
  assert.equal(items.length, 400);
  assert.equal(deck.cards.length, 400);
  assert.ok(calls > 3, `${calls} feeds`);
  assert.ok(seen.most <= MOST + 20000, `${seen.most} characters in one stretch`);
});

test("the view reads a heavy chat a stretch at a time, and nothing starts a second read meanwhile", async () => {
  reset({ layout: LAYOUT });
  fake.shared.set("bots.view", true);
  const { session } = written(words());
  await makeBot("scout");
  const m = await mount((await mod("bots/main.js")).default, { role: "view" });
  await idle();
  await S.saveMeta((await S.listBots())[0], { session }); // after the start's own reads
  m.view.bots = await S.listBots();
  const waits = [];
  const seen = await watched(async (pause) => {
    // (A read the newest one took over may still go on after that one is done: it guards nothing.)
    m.cx.sleep = () => { waits.push(!m.view.loading || m.view.reads()); return pause(); };
    m.view.pick("scout", m.cx);
    for (let i = 0; i < 40; i++) await idle();
  });
  assert.equal(m.view.items.length, 400);
  assert.equal(m.view.at.deck.cards.length, 400);
  assert.ok(seen.most <= MOST + 20000, `${seen.most} characters in one stretch`);
  assert.ok(waits.length > 5 && waits.every(Boolean), `${waits.length} pauses, reading: ${waits}`);
});

// ---- export ----

const H = await mod("bots/history.js"), { hide } = await mod("bots/secrets.js");
const HIDING = 16384; // what one stretch looks through for secrets: a few ms a KB in the app's engine
async function chatOfLines(lines) {
  reset();
  const { session } = written(lines);
  await makeBot("scout");
  await S.saveMeta((await S.listBots())[0], { session });
  return (await S.listBots())[0];
}
const say = (i, text) => JSON.stringify({ type: "assistant", uuid: `a${i}`, timestamp: at, message: { role: "assistant", content: [{ type: "text", text }] } });
const ask = (i, text) => JSON.stringify({ type: "user", uuid: `u${i}`, timestamp: at, message: { role: "user", content: text } });
const tool = (i, name, input, output) => [JSON.stringify({ type: "assistant", uuid: `a${i}`, timestamp: at, message: { role: "assistant", content: [{ type: "tool_use", id: `t${i}`, name, input }] } }), answer(i, output)];

/** What the slowest of the patterns for secrets was run over, between two pauses. */
async function looked(run) {
  const seen = { stretch: 0, most: 0, pauses: 0 };
  const replace = String.prototype.replace;
  String.prototype.replace = function (pattern, ...more) {
    if (pattern instanceof RegExp && pattern.source.startsWith("(?<![\\w-])([\\w-]{0,60}")) { seen.stretch += this.length; seen.most = Math.max(seen.most, seen.stretch); }
    return replace.call(this, pattern, ...more);
  };
  try { await run(async () => { seen.pauses++; seen.stretch = 0; }); } finally { String.prototype.replace = replace; }
  return seen;
}

for (const [what, lines, commands] of [
  ["long answers", () => Array.from({ length: 100 }, (_, i) => say(i, "line of words\n".repeat(700))), false],
  ["one very long line", () => [ask(0, "a go"), say(1, "word ".repeat(60000))], false],
  ["steps with their commands and output", () => Array.from({ length: 40 }, (_, i) => tool(i, "Bash", { command: `run ${i} `.repeat(900) }, "line of output\n".repeat(600))).flat(), true],
  ["a file written by a step", () => tool(1, "Write", { file_path: "D:/a.txt", content: "one line of it\n".repeat(8000) }, "done"), true],
])
  test(`an export with ${what} looks for secrets a little at a time`, async () => {
    const b = await chatOfLines(lines());
    let made;
    const seen = await looked(async (pause) => { made = await H.markdown(b, "home", { commands, pause }); });
    assert.ok(made.markdown.length > 1000);
    assert.ok(seen.most <= HIDING, `${seen.most} characters in one stretch`);
  });

test("looked through in pieces, the same is hidden", async () => {
  const secrets = ["password: Abc123!x9", "sk-abcd1234efgh5678", "https://user1234x:pa55w0rd@host.example/x", "Mật khẩu là Xy9#kk22", "curl -s -u admin:Sup3rSecret! https://h", 'api_key="s3cr3t v4lue"', "Authorization: Bearer abcDEF123456789"];
  // Secrets all through lines and through a line far longer than a piece, at every offset from its cuts.
  const lined = Array.from({ length: 900 }, (_, i) => (i % 11 ? `plain words of line ${i}` : secrets[i % secrets.length])).join("\n");
  const long = Array.from({ length: 1800 }, (_, i) => (i % 13 ? `word${i % 7}` : secrets[i % secrets.length])).join(" ");
  const key = `-----BEGIN PRIVATE KEY-----\n${"QUJD\n".repeat(3000)}-----END PRIVATE KEY-----`;
  const texts = [lined, long, `before\n${key}\nafter`];
  const b = await chatOfLines(texts.map((text, i) => say(i, text)));
  const { markdown } = await H.markdown(b, "home", { pause: async () => {} });
  for (const text of texts) assert.ok(markdown.includes(hide(text)), `as when hidden in one go: ${text.slice(0, 40)}`);
  assert.doesNotMatch(markdown, /Abc123|sk-abcd|pa55w0rd|Xy9#kk22|Sup3rSecret|s3cr3t|abcDEF123|QUJD/);
});

test("no pattern that begins with ^ is run over a whole message: its first characters say enough", async () => {
  const words = "plain words of a long message\n".repeat(400);
  const b = await chatOfLines([ask(0, words), say(1, words), ask(2, `[Herdr time: now] ${words}`), ...tool(3, "Bash", { command: "ls" }, words)]);
  const found = new Set(), exec = RegExp.prototype.exec;
  RegExp.prototype.exec = function (text) {
    if (this.source.startsWith("^") && !this.multiline && !this.sticky && String(text).length > 2000) found.add(this.source.slice(0, 50));
    return exec.call(this, text);
  };
  try {
    const session = b.chats?.find((c) => c.id === "home")?.session ?? b.session, path = await S.sessionFile(session);
    await S.claudeTranscript(session, 400, true);
    C.feedTail(new C.Deck(), path, S.tailOf(path));
    await H.markdown(b, "home");
  } finally { RegExp.prototype.exec = exec; }
  assert.deepEqual([...found], []);
});

test("an export that fails while it is written leaves no file", async () => {
  const b = await chatOfLines([ask(0, "a go"), say(1, "an answer")]), out = join(fake.home, "out");
  mkdirSync(out, { recursive: true });
  fake.afterWrite = (path) => { writeFileSync(path, "# half"); throw new Error("no space left on device"); };
  await assert.rejects(H.exportTo(b, "home", out), /no space left/);
  fake.afterWrite = null;
  assert.deepEqual(readdirSync(out), []);
  const made = await H.exportTo(b, "home", out);
  assert.deepEqual(readdirSync(out), [made.path.split("/").pop()]);
});

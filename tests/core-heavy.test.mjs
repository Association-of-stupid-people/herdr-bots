// A chat whose last lines weigh megabytes. Herdr ends a script at about 50 ms, so what reaches the
// script is kept small and what is left is worked through a stretch at a time. Held here by the work
// done, not by a clock: what JSON.parse is given between two pauses, and what a pattern is run on.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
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
    m.cx.sleep = () => { waits.push(m.view.reads()); return pause(); };
    m.view.pick("scout", m.cx);
    for (let i = 0; i < 40; i++) await idle();
  });
  assert.equal(m.view.items.length, 400);
  assert.equal(m.view.at.deck.cards.length, 400);
  assert.ok(seen.most <= MOST + 20000, `${seen.most} characters in one stretch`);
  assert.ok(waits.length > 5 && waits.every(Boolean), `${waits.length} pauses, reading: ${waits}`);
});

test("an export of a heavy chat is made a stretch at a time", async () => {
  reset();
  const { session } = written(words());
  await makeBot("scout");
  await S.saveMeta((await S.listBots())[0], { session });
  const H = await mod("bots/history.js");
  let made;
  const seen = await watched(async (pause) => { made = await H.markdown((await S.listBots())[0], "home", { pause }); });
  assert.ok(made.cut && made.markdown.includes("399 word word"), "the newest of it");
  assert.ok(seen.most <= MOST + 20000, `${seen.most} characters in one stretch`);
});

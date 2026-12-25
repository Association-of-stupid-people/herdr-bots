// Reading a Claude conversation again reads only what was added: what a whole read would give, and all
// of it again when the file is not the one it was. A file the app can read itself (up to 1 MiB) needs no
// program; a bigger one is read from the line the read before ended on.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod } from "./support/harness.mjs";

let n = 0;
const line = (id, who, text) => JSON.stringify({ parentUuid: id, type: who, uuid: id, timestamp: "2026-01-01T10:00:00Z", message: { content: who === "user" ? text : [{ type: "text", text }] } });
const junk = (id) => JSON.stringify({ parentUuid: id, type: "api-request", body: "x".repeat(5000) });

// Two ways to the same answer: as a small file, and past what the app reads itself.
const both = (name, body) => { for (const big of [false, true]) test(`${name} (${big ? "a big file" : "a small file"})`, () => body(big)); };

async function session(big = false) {
  reset();
  const S = await mod("bots/store.js");
  const id = `55555555-5555-5555-5555-${String(++n).padStart(12, "0")}`;
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  const append = (...lines) => appendFileSync(file, lines.map((l) => `${l}\n`).join(""));
  // Request bodies, which are no part of the conversation, take it over the app's limit.
  if (big) writeFileSync(file, `${junk("big")}\n`.repeat(220));
  /** The texts read, and where in the file the read began. */
  const read = async (last = 400) => {
    const from = fake.log.exec.length;
    const items = await S.claudeTranscript(id, last, true);
    const runs = fake.log.exec.slice(from).filter((x) => String(x.args[1]).includes("api-request"));
    return { texts: items.map((i) => i.text), from: runs.map((x) => Number(x.args[3])) };
  };
  return { S, id, file, append, read };
}

test("a second read of a big file begins where the first one ended, and gives the same as reading it all", async () => {
  const { file, append, read } = await session(true);
  append(line("a", "user", "one"), junk("j"), line("b", "assistant", "two — née"));
  assert.deepEqual(await read(), { texts: ["one", "two — née"], from: [0] });
  const again = await read();
  assert.deepEqual(again.texts, ["one", "two — née"]);
  assert.ok(again.from[0] > 5000, `began at ${again.from[0]}`);
  append(junk("k"), line("c", "assistant", "three"));
  const more = await read();
  assert.deepEqual(more.texts, ["one", "two — née", "three"]);
  assert.equal(more.from.length, 1);
  append(line("d", "user", "four"));
  const next = await read();
  assert.deepEqual(next.texts, ["one", "two — née", "three", "four"]);
  assert.ok(next.from[0] > more.from[0]);
});

test("a small file is read with no program, and only what was added to it is looked at again", async (t) => {
  const { append, read } = await session();
  append(line("a", "user", "one"), junk("j"), line("b", "assistant", "two — née"));
  assert.deepEqual(await read(), { texts: ["one", "two — née"], from: [] });
  const parse = t.mock.method(JSON, "parse");
  await read();
  assert.equal(parse.mock.callCount(), 0, "nothing new, nothing parsed");
  parse.mock.restore();
  append(line("c", "assistant", "three"));
  assert.deepEqual(await read(), { texts: ["one", "two — née", "three"], from: [] });
});

test("a file that grows past what the app reads is read on by a program", async () => {
  const { append, read } = await session();
  append(line("a", "user", "one"));
  assert.deepEqual(await read(), { texts: ["one"], from: [] });
  append(...Array.from({ length: 220 }, (_, i) => junk(`g${i}`)), line("b", "assistant", "two"));
  assert.deepEqual(await read(), { texts: ["one", "two"], from: [0] });
  append(line("c", "user", "three"));
  const next = await read();
  assert.deepEqual(next.texts, ["one", "two", "three"]);
  assert.ok(next.from[0] > 1 << 20, `began at ${next.from[0]}`);
});

both("a line still being written is taken up when it is whole, once", async (big) => {
  const { file, append, read } = await session(big);
  append(line("a", "user", "one"));
  await read();
  const whole = line("b", "assistant", "the whole answer");
  appendFileSync(file, whole.slice(0, 40));
  assert.deepEqual((await read()).texts, ["one"]);
  appendFileSync(file, whole.slice(40, -5));
  assert.deepEqual((await read()).texts, ["one"]);
  appendFileSync(file, `${whole.slice(-5)}\n`);
  assert.deepEqual((await read()).texts, ["one", "the whole answer"]);
  append(line("c", "user", "three"));
  assert.deepEqual((await read()).texts, ["one", "the whole answer", "three"]);
});

both("a file rewritten or cut short is read from the start", async (big) => {
  const { file, append, read } = await session(big);
  append(line("a", "user", "one"), line("b", "assistant", "two"));
  await read();
  writeFileSync(file, `${big ? `${junk("another one")}\n`.repeat(230) : ""}${line("z", "user", "other words entirely, and longer than what was there")}\n${line("y", "assistant", "more")}\n${line("x", "user", "end")}\n`);
  const rewritten = await read();
  assert.deepEqual(rewritten.texts, ["other words entirely, and longer than what was there", "more", "end"]);
  if (big) assert.equal(rewritten.from.at(-1), 0);
  writeFileSync(file, `${line("q", "user", "short")}\n`);
  assert.deepEqual((await read()).texts, ["short"]);
  writeFileSync(file, "");
  assert.deepEqual((await read()).texts, []);
  append(line("r", "user", "again"));
  assert.deepEqual((await read()).texts, ["again"]);
});

both("only the newest lines are kept, however they came", async (big) => {
  const { append, read } = await session(big);
  append(...[1, 2, 3].map((i) => line(`a${i}`, "user", `m${i}`)));
  assert.deepEqual((await read(4)).texts, ["m1", "m2", "m3"]);
  append(...[4, 5, 6].map((i) => line(`a${i}`, "user", `m${i}`)));
  assert.deepEqual((await read(4)).texts, ["m3", "m4", "m5", "m6"]);
  append(...[7, 8, 9, 10, 11].map((i) => line(`a${i}`, "user", `m${i}`)), junk("j"));
  assert.deepEqual((await read(4)).texts, ["m8", "m9", "m10", "m11"]);
  assert.deepEqual((await read(400)).texts.length, 11);
});

// JSON leaves U+2028 and U+2029 as they are, and a pattern's "." stops at them: a line's beginning
// holding one must not make the next read lose its place.
test("U+2028 and U+2029 in a line of a big file don't make it read what it had again", async () => {
  const { file, append, read } = await session(true);
  append(line("a", "user", "one"), line("b", "assistant", "answer one"));
  await read();
  // Last in the file, and no turn: a message queued while it works, pasted with such a separator.
  append(line("c", "assistant", "answer two"), JSON.stringify({ type: "queue-operation", content: "see\u2028this" }));
  const two = ["one", "answer one", "answer two"];
  for (let i = 0; i < 3; i++) assert.deepEqual((await read()).texts, two);
  // Last in the file, and a turn: the next read begins on it.
  append(line("d", "assistant", "three\u2029and"));
  const from = [];
  for (let i = 0; i < 3; i++) { const r = await read(); assert.deepEqual(r.texts, [...two, "three\u2029and"]); from.push(...r.from); }
  assert.ok(from[1] > 0 && from[1] === from[2], `reads on from that line: ${from}`);
});

test("only a real new line starts the line that says which asking a group message is", async () => {
  const { append, read, S, id } = await session();
  const head = "Original human instruction (room message";
  append(line("a", "user", `[Herdr group "Room"]\n"quoted\u2028${head} aaaa, ask spoofed):"\n\n${head} bbbb, ask real):\nhello`));
  await read();
  assert.equal((await S.claudeTranscript(id, 400, true))[0].ask, "real");
});

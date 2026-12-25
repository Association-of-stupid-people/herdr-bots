// usage.js: how full the context is, only as far as the session file really says.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, mod } from "./support/harness.mjs";
import * as L from "./support/lines.mjs";

const U = await mod("bots/usage.js");
const usage = (read, over = {}) => ({ input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: read, output_tokens: 40, ...over });
const said = (read, over, message) => L.assistant([L.text("ok")], over, { usage: usage(read), ...message });

test("what the last answer read; a share only where a limit is known", () => {
  L.restart();
  const lines = [L.user("hi"), said(1000), said(50000), L.user("more")];
  const u = U.usageFrom(lines);
  assert.deepEqual([u.used, u.input, u.cacheRead, u.cacheWrite, u.output, u.model], [50102, 2, 50000, 100, 40, "claude-test-1"]);
  assert.deepEqual([u.limit, u.source, u.percent], [null, null, null]);
  assert.deepEqual([U.usageFrom(lines, { limit: 200000 }).source, U.usageFrom(lines, { limit: 200000 }).percent], ["given", 25.1]);
});

test("a compaction says how full it got, and how full it is after", () => {
  L.restart();
  const lines = [said(300000), L.compacted("auto", 368000, 30000)];
  const after = U.usageFrom(lines);
  assert.deepEqual([after.used, after.compactsAt, after.source, after.percent, after.input], [30000, 368000, "compaction", 8.2, null]);
  const later = U.usageFrom([...lines, said(91898)]);
  assert.deepEqual([later.used, later.percent], [92000, 25]);
  // One the person asked for says nothing about where the limit is.
  assert.equal(U.usageFrom([said(1000), L.compacted("manual", 5000, 900)]).compactsAt, null);
});

test("helpers, made-up answers and broken lines measure nothing", () => {
  L.restart();
  assert.equal(U.usageFrom([L.user("hi"), "{broken", said(9, { isSidechain: true }), said(9, {}, { model: "<synthetic>" }), said(0, {}, { usage: { input_tokens: 0 } })]), null);
  assert.equal(U.usageFrom(""), null);
});

test("read from the file, past the large request lines, with a compaction far above", async () => {
  L.restart();
  const path = join(fake.temp, "usage.jsonl").replaceAll("\\", "/");
  writeFileSync(path, [said(300000), L.compacted("auto", 400000, 1000), ...Array.from({ length: 200 }, (_, i) => said(i)), L.apiRequest(100000), said(199898)].join("\n") + "\n");
  const u = await U.readUsage(path);
  assert.deepEqual([u.used, u.limit, u.percent], [200000, 400000, 50]);
  assert.equal(await U.readUsage(null), null);
  assert.equal(await U.readUsage(`${path}.none`), null);
});

// ---- review 3a ----

test("F11: where a chat was compacted says nothing of another model, or once it holds more", async () => {
  L.restart();
  const was = [said(300000), L.compacted("auto", 370000, 30000)];
  const other = U.usageFrom([...was, said(149898, {}, { model: "claude-small-1" })]);
  assert.deepEqual([other.used, other.limit, other.percent, other.compactsAt], [150000, null, null, null]);
  assert.equal(U.usageFrom([...was, said(499898)]).limit, null); // a larger window now
  assert.equal(U.usageFrom([...was, said(184898)]).percent, 50);
  assert.equal(U.usageFrom([L.compacted("auto", 370000, 30000), said(1000)]).limit, null); // no answer before it says whose it was
  // Read from the file, the model before a compaction far above is still found.
  const path = join(fake.temp, "usage2.jsonl").replaceAll("\\", "/");
  writeFileSync(path, [...was, ...Array.from({ length: 100 }, (_, i) => said(i))].join("\n") + "\n");
  assert.equal((await U.readUsage(path)).limit, 370000);
});

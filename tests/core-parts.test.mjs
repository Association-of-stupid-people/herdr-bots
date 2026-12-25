// Every part of a split test file is there to run (support/parts.mjs): one missing would leave tests
// out and say nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

test("each split test file has all its parts, and no more", () => {
  const dir = new URL("./", import.meta.url), files = readdirSync(dir).filter((f) => f.endsWith(".test.mjs"));
  const source = (f) => readFileSync(new URL(f, dir), "utf8");
  const parts = new Map(); // a file's name -> how many parts it says it has
  for (const f of files) {
    const of = /^const (?:test = split|\{ mine, of \} = part)\((\d+)\)/m.exec(source(f))?.[1];
    if (of) parts.set(f.replace(/\.test\.mjs$/, ""), Number(of));
  }
  assert.ok(parts.size >= 5, [...parts.keys()].join(" "));
  const wanted = [...parts].flatMap(([name, of]) => Array.from({ length: of - 1 }, (_, i) => `${name}.part${i + 2}.test.mjs`));
  assert.deepEqual(files.filter((f) => /\.part\d+\.test\.mjs$/.test(f)).sort(), wanted.sort());
  for (const f of wanted) {
    const [, name, n] = /^(.*)\.part(\d+)\.test\.mjs$/.exec(f);
    assert.ok(source(f).includes(`globalThis.PART = ${n};\nawait import("./${name}.test.mjs");`.replaceAll("\n", source(f).includes("\r\n") ? "\r\n" : "\n")), `${f} runs another part`);
  }
});

// probe.js against real processes: a look around never leaves one behind.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fake, reset, mod } from "./support/harness.mjs";

// Leaves a detached child behind (as `opencode models` leaves its service), then exits or hangs.
const TREE = `
const { spawn } = require("child_process"), fs = require("fs");
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "inherit" });
child.unref(); fs.writeFileSync(__dirname + "/child.pid", String(child.pid));
process.stdout.write("said " + process.argv.slice(3).join("|")); process.stderr.write("warned");
if (process.argv[2] === "hang") setInterval(() => {}, 1000); else process.exit(3);
`;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function gone(pid) {
  for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  return !alive(pid);
}

async function tree() {
  reset({ real: true, stubs: false });
  if (process.platform === "win32") fake.env = { PATH: `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0;${process.env.PATH}` };
  const dir = mkdtempSync(join(tmpdir(), "probe-")), file = join(dir, "tree.js");
  writeFileSync(file, TREE);
  return { file, child: () => Number(readFileSync(join(dir, "child.pid"), "utf8")), probe: (await mod("bots/probe.js")).probe };
}
const node = process.execPath.replaceAll("\\", "/");

test("a program that ends leaves nothing running, and its words and exit code come back", async () => {
  const t = await tree();
  const r = await t.probe(node, [t.file, "exit", "a b", "--json", 'say "x"'], 30000);
  assert.deepEqual([r.code, r.stdout, r.stderr], [3, 'said a b|--json|say "x"', "warned"]);
  assert.ok(await gone(t.child()), "the detached child is ended");
});

test("a program that hangs is ended at its limit, with everything it started", async () => {
  const t = await tree();
  const began = Date.now();
  const r = await t.probe(node, [t.file, "hang"], 3000);
  assert.equal(r.code, 124);
  assert.ok(Date.now() - began < 20000, "at its limit, not the host's");
  assert.ok(await gone(t.child()), "the detached child is ended");
});

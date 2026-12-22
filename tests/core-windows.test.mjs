// As on Windows, with no Git for Windows: only what touches no files.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, reset, mod } from "./support/harness.mjs";

reset({ home: "C:/Users/x" });

test("detection works without sh and calls none", async () => {
  fake.commands["where.exe"] = () => ({ code: 1, stdout: "", stderr: "" });
  const E = await mod("bots/env.js");
  const state = await E.detect();
  assert.equal(state.platform, "windows");
  assert.equal(state.ready, false);
  assert.ok(state.missing.includes("sh") && state.missing.includes("hc"));
  assert.equal(state.tools.sh.name, "Git for Windows");
  assert.deepEqual(fake.log.exec.filter((c) => /(^|\/)sh(\.exe)?$/.test(c.command) && c.args[0] !== "--version"), []);
  await assert.rejects(E.need("claude"), (e) => e.tool === "hc");
});

test("programs are found where their installers put them", async () => {
  const at = "C:/Users/x/AppData/Local/Programs/herdr-core/hc.exe";
  fake.commands[at] = () => ({ code: 0, stdout: "hc 1.0.0", stderr: "" });
  const { find, isAbsolute } = await mod("bots/win.js");
  assert.equal(await find("hc"), at);
  fake.commands["where.exe"] = () => ({ code: 0, stdout: "C:\\n\\claude\r\nC:\\n\\claude.cmd\r\n", stderr: "" });
  assert.equal(await find("claude"), "C:/n/claude.cmd");
  assert.ok(isAbsolute("C:\\x") && isAbsolute("/x") && !isAbsolute("x"));
});

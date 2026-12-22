// As on Windows, with no Git for Windows: only what touches no files.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  // A .cmd with nothing behind it that can be started is not Claude Code.
  assert.equal(await find("claude"), null);
  assert.ok(isAbsolute("C:\\x") && isAbsolute("/x") && !isAbsolute("x"));
});

const PREFIX = "C:/n/node_modules/";
const ok = (stdout = "") => () => ({ code: 0, stdout, stderr: "" });
const npmOnly = async (name, extra = {}) => {
  const win = await mod("bots/win.js");
  win.forget();
  fake.commands = { "where.exe": (args) => (args[0] === name ? { code: 0, stdout: `C:\\n\\${name}\r\nC:\\n\\${name}.cmd\r\n`, stderr: "" } : args[0] === "node" ? { code: 0, stdout: "C:\\n\\node.exe\r\n", stderr: "" } : { code: 1, stdout: "", stderr: "" }), ...extra };
  return win;
};

for (const [name, at] of [
  ["claude", "@anthropic-ai/claude-code/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe"],
  ["claude", "@anthropic-ai/claude-code/bin/claude.exe"],
  ["opencode", "opencode-ai/bin/opencode.exe"],
  ["opencode", "opencode-ai/node_modules/opencode-windows-x64/bin/opencode.exe"],
]) {
  test(`an npm ${name}.cmd leads to ${at}`, async () => {
    const { find } = await npmOnly(name, { [PREFIX + at]: ok("1.0.0") });
    assert.equal(await find(name), PREFIX + at);
  });
}

test("a shim that runs cli.js is started with node, never through cmd.exe", async () => {
  const cli = `${PREFIX}@anthropic-ai/claude-code/cli.js`;
  let argv;
  const { find, exec, argvOf } = await npmOnly("claude", { "C:/n/node.exe": (args) => { argv = args; return { code: 0, stdout: "1.0.0", stderr: "" }; } });
  assert.equal(await find("claude"), cli);
  assert.deepEqual(argvOf(cli), ["C:/n/node.exe", cli]);
  await exec(cli, ["-p", "two\nlines & calc"]);
  assert.deepEqual(argv, [cli, "-p", "two\nlines & calc"]);
});

test("a shim with nothing behind it offers the native program, and no message goes through a .cmd", async () => {
  const { find, exec } = await npmOnly("claude", { "C:/n/claude.cmd": ok("1.0.0") });
  const E = await mod("bots/env.js"), S = await mod("bots/store.js");
  assert.equal(await find("claude"), null);
  fake.commands["C:/Users/x/AppData/Local/Programs/herdr-core/hc.exe"] = ok("hc 1.0.0");
  fake.commands["C:/Users/x/AppData/Local/Programs/Git/usr/bin/sh.exe"] = ok();
  await assert.rejects(E.need("claude"), (e) => e.tool === "claude" && /\.cmd/.test(e.message) && /native Claude Code from Setup/.test(e.message));
  const before = fake.log.exec.length;
  assert.equal((await exec("C:/n/claude.cmd", ["a\nb"])).code, 126);
  assert.equal(fake.log.exec.length, before);
  await assert.rejects(S.start([], "C:/x", ["claude", "a\nb"]), /\.cmd/);
});

test("a native .exe wins over a .cmd on PATH, and a where.exe hit that isn't there is passed over", async () => {
  const native = "C:/Users/x/.local/bin/claude.exe";
  const { find } = await npmOnly("claude", { [native]: ok("1.0.0"), [PREFIX + "@anthropic-ai/claude-code/bin/claude.exe"]: ok("1.0.0") });
  fake.commands["where.exe"] = ok("C:\\gone\\claude.exe\r\nC:\\n\\claude.cmd\r\n");
  assert.equal(await find("claude"), native);
});

test("installTool gets the PortableGit install.ps1 pins, and checks it", async () => {
  const { forget } = await mod("bots/win.js");
  forget();
  let argv;
  fake.commands = { "where.exe": () => ({ code: 1, stdout: "", stderr: "" }), "C:/Users/x/AppData/Local/Programs/herdr-core/hc.exe": (args) => { if (args[0] === "run") argv = args; return { code: 0, stdout: '{"address":"t1"}', stderr: "" }; } };
  const E = await mod("bots/env.js");
  await E.installTool("git");
  const script = argv.at(-1), ps1 = readFileSync(new URL("../install.ps1", import.meta.url), "utf8");
  const pins = [/\$GitTag = '([^']+)'/.exec(ps1)[1], ...[...ps1.matchAll(/File = '([^']+)'; Sha256 = '([0-9a-f]{64})'/g)].flatMap((m) => [m[1], m[2]])];
  assert.equal(pins.length, 5);
  for (const pin of pins) assert.ok(script.includes(pin), pin);
  assert.deepEqual(script.match(/[0-9a-f]{64}/g).sort(), ps1.match(/[0-9a-f]{64}/g).sort());
  assert.match(script, /Get-FileHash[^\n]*-ne \$b\[1\][^\n]*throw/);
  assert.doesNotMatch(script, /releases\/latest/);
});

test("forgetting what was found keeps a script with what runs it", async () => {
  const cli = `${PREFIX}@anthropic-ai/claude-code/cli.js`;
  const win = await npmOnly("claude", { "C:/n/node.exe": ok("1.0.0") });
  const path = await win.find("claude");
  assert.equal(path, cli);
  win.forget();
  assert.deepEqual(win.argvOf(path), ["C:/n/node.exe", cli]);
});

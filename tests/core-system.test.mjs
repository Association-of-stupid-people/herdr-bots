// Running and finding programs, and what a machine is missing.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";

const windows = process.platform === "win32";
const fwd = (p) => p.replaceAll("\\", "/");
const tool = (name, script) => { const p = join(fake.bin, name); writeFileSync(p, `#!/bin/sh\n${script}\n`); chmodSync(p, 0o755); return p; };
// The harness's hc and claude, by the path the mod must find: Windows finds programs as .exe.
const seeded = (name) => (windows ? `${fwd(fake.bin)}/${name}.exe` : join(fake.bin, name));
// A program off PATH, in a folder under the home where installers put them, and the path it is found by.
// (A .exe cannot be a script, so on Windows the test answers for it.)
function installed(dir, name, says = "") {
  const folder = join(fake.home, ...dir.split("/"));
  mkdirSync(folder, { recursive: true });
  const path = join(folder, windows ? `${name}.exe` : name);
  writeFileSync(path, `#!/bin/sh\n${says ? `echo ${says}\n` : ""}`); chmodSync(path, 0o755);
  if (!windows) return path;
  fake.commands[fwd(path)] = () => ({ code: 0, stdout: says ? `${says}\n` : "", stderr: "" });
  return fwd(path);
}
// stat as GNU (`-c`) or BSD (macOS, `-f`) has it, whichever this machine's own is: written in node.
const statAs = (flag, size) => () => {
  const script = join(fake.temp, "stat.cjs");
  writeFileSync(script, `const [flag, format, ...files] = process.argv.slice(2);
if (flag !== "${flag}") { console.error("stat: illegal option"); process.exit(1); }
for (const f of files) {
  const s = require("node:fs").statSync(f);
  console.log(format.replace("${size}", s.size).replace(/%[Ym]/, Math.floor(s.mtimeMs / 1000)).replace(/%[nN]/, f));
}
`);
  tool("stat", `exec '${process.execPath}' '${script}' "$@"`);
};

async function item(slug = "scout") {
  const dir = await makeBot(slug);
  await writeFile(join(dir, "items", "1.json"), JSON.stringify({ n: 1, title: "First", status: "working" }));
  return dir;
}

for (const [name, setup] of [["GNU stat", statAs("-c", "%s")], ["BSD stat", statAs("-f", "%z")]]) {
  test(`JSON folders are read with ${name}`, async () => {
    reset(); setup();
    const S = await mod("bots/store.js");
    const dir = join(await item(), "items");
    await writeFile(join(dir, "2 b.json"), JSON.stringify({ n: 2, title: "Second" }));
    await writeFile(join(dir, ".hidden.json"), "{}");
    await writeFile(join(dir, "bad.json"), "not json");
    const found = await S.readJsonDir(dir);
    assert.deepEqual(found.map((f) => f.file), ["1.json", "2 b.json"]);
    assert.equal(found[0].data.title, "First");
    assert.ok(Math.abs(found[0].mtime - Date.now()) < 60000, `mtime ${found[0].mtime}`);
  });
}

for (const missing of ["reject", "127"]) {
  for (const timedOut of ["reject", "resolve"]) {
    test(`exec always settles (missing: ${missing}, timed out: ${timedOut})`, async () => {
      reset({ missing, timedOut });
      const { exec } = await mod("bots/win.js");
      const gone = await exec("no-such-program", []);
      assert.equal(gone.code, 127);
      assert.equal(typeof gone.stderr, "string");
      assert.equal((await exec("sleep", ["5"], { timeout: 100 })).code, 124);
    });
  }
}

test("every call has a time limit, and one the runtime never ends is given up on", async () => {
  reset();
  const { exec, sweep } = await mod("bots/win.js");
  await exec("true", []);
  assert.equal(fake.log.exec.at(-1).options.timeout, 30000);
  fake.commands.stuck = () => new Promise(() => {});
  const stuck = exec("stuck", [], { timeout: 10 });
  sweep(Date.now() + 10000);
  sweep(Date.now() + 16000);
  assert.equal((await stuck).code, 124);
});

test("programs are found by full path, misses are not remembered", async () => {
  reset();
  const { resolve } = await mod("bots/store.js");
  assert.equal(await resolve("claude"), seeded("claude"));
  assert.equal(await resolve("later-tool"), "later-tool");
  const later = windows ? installed(".local/bin", "later-tool") : tool("later-tool", "true");
  assert.equal(await resolve("later-tool"), later);
});

test("a tool outside PATH is found where installers put it", async () => {
  reset();
  const { find } = await mod("bots/win.js");
  const at = installed(".local/bin", "mytool");
  assert.equal(await find("mytool"), at);
});

test("a tool a profile puts on PATH is found by a login shell that falls back to sh", { skip: windows && "Windows has no login shell to ask: where.exe reads PATH" }, async () => {
  reset({ env: { SHELL: "" } });
  const { find } = await mod("bots/win.js");
  mkdirSync(join(fake.home, "odd"));
  writeFileSync(join(fake.home, "odd", "profiled"), "#!/bin/sh\n"); chmodSync(join(fake.home, "odd", "profiled"), 0o755);
  writeFileSync(join(fake.home, ".profile"), 'PATH="$HOME/odd:$PATH"\n');
  assert.equal(await find("profiled"), join(fake.home, "odd", "profiled"));
});

test("hc off PATH is run by its full path", async () => {
  reset();
  rmSync(join(fake.bin, "hc"));
  installed(windows ? "AppData/Local/Programs/herdr-core" : ".local/bin", "hc", "ran");
  const { exec } = await mod("bots/win.js");
  assert.equal((await exec("hc", ["ls"])).stdout, "ran\n");
});

test("an OpenCode model list that failed is asked for again", async () => {
  reset();
  const S = await mod("bots/store.js");
  fake.commands.opencode = () => ({ code: 1, stdout: "", stderr: "offline" });
  assert.deepEqual(await S.modelsOf("opencode"), [["", "Default"]]);
  fake.commands.opencode = () => ({ code: 0, stdout: "openai/gpt\n", stderr: "" });
  assert.deepEqual(await S.modelsOf("opencode"), [["", "Default"], ["openai/gpt", "gpt"]]);
});

test("a chat starts Claude Code by its full path", async () => {
  reset();
  const S = await mod("bots/store.js");
  await makeBot("scout");
  let argv;
  fake.commands.hc = (args) => { argv = args; return { code: 0, stdout: "{}", stderr: "" }; };
  const [bot] = await S.listBots();
  await S.send(bot, "hi");
  assert.equal(argv[argv.indexOf("--") + 1], seeded("claude"));
});

test("without claude nothing is started and the error says what to do", async () => {
  reset();
  rmSync(join(fake.bin, "claude"));
  const S = await mod("bots/store.js"), E = await mod("bots/env.js");
  await makeBot("scout");
  const [bot] = await S.listBots();
  let ran = 0;
  fake.commands.hc = () => { ran++; return { code: 0, stdout: "{}", stderr: "" }; };
  await assert.rejects(S.send(bot, "hi"), (e) => e instanceof E.NotReady && e.tool === "claude" && /Install it/.test(e.message));
  assert.equal(ran, 0);
  await assert.rejects(readFile(join(bot.home, "CLAUDE.md")), { code: "ENOENT" });
});

test("detect says what is there and what is missing", async () => {
  reset();
  rmSync(join(fake.bin, "claude"));
  const E = await mod("bots/env.js"), S = await mod("bots/store.js");
  assert.equal(E.envNow(), null);
  const [a, b] = await Promise.all([E.detect({ force: true }), E.detect()]);
  assert.equal(a, b);
  assert.equal(E.envNow(), a);
  assert.equal(a.platform, windows ? "windows" : "linux");
  assert.deepEqual([a.tools.hc.ok, a.tools.sh.ok, a.tools.claude.ok], [true, true, false]);
  assert.equal(a.signedIn, null);
  assert.equal(a.tools.claude.required, !a.tools.opencode.ok);
  S.registerAgents([{ key: "other", installed: true, run: ["other"] }]);
  assert.equal(a.tools.claude.required, false);
  assert.ok(a.ready);
  S.registerAgents([]);
  assert.doesNotMatch(JSON.stringify(a), /\bnpm\b|\bnode\b/i);
});

test("signedIn comes from claude auth status, even when it exits 1", async () => {
  reset();
  if (windows) fake.commands.claude = (args) => (args[0] === "auth" ? { code: 1, stdout: '{"loggedIn": false}', stderr: "" } : { code: 0, stdout: "2.1.0 (Claude Code)", stderr: "" });
  else tool("claude", `case "$1" in auth) echo '{"loggedIn": false}'; exit 1;; *) echo "2.1.0 (Claude Code)";; esac`);
  const E = await mod("bots/env.js");
  const state = await E.detect({ force: true });
  assert.equal(state.signedIn, false);
  assert.equal(state.tools.claude.version, "2.1.0");
});

test("installTool runs the official installer in an hc terminal", async () => {
  reset();
  let argv;
  fake.commands.hc = (args) => { argv = args; return { code: 0, stdout: '{"address":"t9"}', stderr: "" }; };
  const E = await mod("bots/env.js");
  assert.deepEqual(await E.installTool("claude"), { terminal: "t9" });
  assert.match(argv.at(-1), windows ? /claude\.ai\/install\.ps1/ : /claude\.ai\/install\.sh/);
  await assert.rejects(E.installTool("hc"), /comes with Herdr/);
});

test("a claim is marked before it is moved, and never writes over another", async () => {
  reset();
  const S = await mod("bots/store.js");
  const from = join(fake.home, "a.json"), to = join(fake.home, ".doing-a.json");
  const fresh = (path) => Date.now() - statSync(path).mtimeMs < 60000;
  await writeFile(from, "new");
  utimesSync(from, new Date(0), new Date(0));
  // A move that fails (no such folder) leaves the file where it was, already marked: so the mark came first.
  assert.equal(await S.claim(from, join(fake.home, "no", "folder.json")), false);
  assert.ok(fresh(from), "marked before the move");
  utimesSync(from, new Date(0), new Date(0));
  assert.ok(await S.claim(from, to));
  assert.ok(fresh(to), "the claimed file is not old");
  await writeFile(from, "newer");
  assert.equal(await S.claim(from, to), false);
  assert.equal(await readFile(to, "utf8"), "new");
  assert.equal(await S.claim(join(fake.home, "gone.json"), join(fake.home, ".doing-gone.json")), false);
});

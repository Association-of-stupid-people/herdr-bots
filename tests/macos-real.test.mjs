// macOS only: the mod against the machine's own tools (BSD userland, /bin/sh, pbcopy, sips, zip).
// The only stand-ins are hc and claude. Nothing here opens a window or a dialog.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, cpSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";
import { ALLOWED, REFUSED } from "./support/look-lists.mjs";
import { png } from "./support/png.mjs";

const it = (name, fn) => test(name, { skip: process.platform !== "darwin" && "needs macOS", timeout: 60000 }, fn);
const show = (value) => JSON.stringify(value);

/** A new machine whose home has a space and Vietnamese letters, seeing the real tools. */
async function fresh() {
  reset({ real: true });
  fake.home = join(fake.temp, "Người dùng");
  mkdirSync(fake.home);
  const win = await mod("bots/win.js");
  win.forget();
  return win;
}
const at = (...parts) => {
  const path = join(fake.home, ...parts);
  mkdirSync(dirname(path), { recursive: true });
  return path;
};
const program = (path, body = 'echo "2.1.0 (Claude Code)"') => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); return path; };

it("readJsonDir reads real files with their times, through BSD stat", async () => {
  await fresh();
  const S = await mod("bots/store.js");
  const then = 1600000000;
  for (const [file, title] of [["1.json", "Việc đầu tiên"], ["2 b.json", "Second"]]) {
    const path = at("các mục", file);
    writeFileSync(path, JSON.stringify({ title }));
    utimesSync(path, then, then);
  }
  const found = await S.readJsonDir(`${fake.home}/các mục`);
  assert.deepEqual(found.map((f) => [f.file, f.data.title, f.mtime]), [["1.json", "Việc đầu tiên", then * 1000], ["2 b.json", "Second", then * 1000]], show(found));
});

it("copyText puts Vietnamese text with new lines on the clipboard, with no locale set", async () => {
  const { copyText } = await fresh();
  fake.env = { LANG: "" }; // as an app started from the Dock
  const text = 'Tiếng Việt: "đã xong" & 100% $HOME\ndòng hai với \'nháy đơn\'\ndòng ba';
  await copyText(text);
  const read = spawnSync("/usr/bin/pbpaste", [], { env: { LC_CTYPE: "UTF-8" }, encoding: "utf8", timeout: 10000 });
  assert.equal(read.status, 0, read.stderr);
  assert.equal(read.stdout, text);
});

it("makePicture squares a 300x200 PNG to 512x512 with sips", async () => {
  await fresh();
  const C = await mod("bots/create.js");
  const file = at("ảnh của tôi", "hình vuông.png");
  writeFileSync(file, png(300, 200));
  const made = await C.makePicture(file, "me");
  const out = readFileSync(join(fake.appHome, made));
  assert.deepEqual([out.readUInt32BE(16), out.readUInt32BE(20)], [512, 512], `${made}: ${out.length} bytes`);
});

it("a bot is exported and imported again", async () => {
  await fresh();
  const S = await mod("bots/store.js"), W = await mod("bots/work.js"), C = await mod("bots/create.js");
  const dir = await makeBot("scout");
  writeFileSync(join(dir, "SOUL.md"), "# Scout\n\nTìm việc đang chờ.\n");
  writeFileSync(join(dir, "memory", "notes.md"), "ghi nhớ\n");
  writeFileSync(at(".herdr", "bots", "scout", ".claude", "skills", "look", "SKILL.md"), "---\ndescription: look\n---\n");
  writeFileSync(at(".herdr", "bots", "scout", "automations", "daily.json"), JSON.stringify({ name: "Daily", cron: "0 9 * * *", prompt: "báo cáo", enabled: true }));
  writeFileSync(join(dir, "avatar.png"), png(300, 200));
  const [b] = await S.listBots();
  const zip = await W.exportBot(b);
  const slug = await C.importPackage(zip, [b]);
  assert.equal(slug, "scout-2");
  const got = (...parts) => readFileSync(join(fake.home, ".herdr", "bots", slug, ...parts), "utf8");
  assert.equal(got("SOUL.md"), "# Scout\n\nTìm việc đang chờ.\n");
  assert.equal(got("memory", "notes.md"), "ghi nhớ\n");
  assert.match(got(".claude", "skills", "look", "SKILL.md"), /description: look/);
  assert.equal(JSON.parse(got("automations", "daily.json")).enabled, false);
  assert.equal(JSON.parse(got("bot.json")).avatar, "image");
});

it("the guard's own hook command allows reads and refuses the rest", async () => {
  await fresh();
  const S = await mod("bots/store.js"), W = await mod("bots/work.js");
  await makeBot("scout");
  // A quote, a space and Vietnamese letters where the hook script lives.
  fake.appHome = join(fake.temp, "ứng dụng's");
  mkdirSync(join(fake.appHome, "mods", "bots"), { recursive: true });
  cpSync(new URL("../mods/bots/look-hook.sh", import.meta.url), join(fake.appHome, "mods", "bots", "look-hook.sh"));
  let settings;
  fake.commands[join(fake.bin, "claude")] = (args) => {
    if (args[0] !== "--version") settings = JSON.parse(args[args.indexOf("--settings") + 1]);
    return { code: 0, stdout: "[]", stderr: "" };
  };
  const [bot] = await S.listBots();
  await W.lookAround(bot);
  const command = settings?.hooks.PreToolUse[0].hooks[0].command;
  assert.ok(command, `no hook command; settings: ${show(settings)}`);
  const run = (line) => spawnSync("/bin/sh", ["-c", command], { input: JSON.stringify({ tool_input: { command: line } }), env: { PATH: "/bin" }, encoding: "utf8", timeout: 10000 });
  for (const line of ALLOWED) {
    const r = run(line);
    assert.equal(r.status, 0, `should be allowed: ${line} (status ${r.status}, ${show(r.stderr)})`);
  }
  for (const line of REFUSED) {
    const r = run(line);
    assert.equal(r.status, 2, `should be refused: ${line} (status ${r.status}, ${show(r.stderr)})`);
  }
});

it("detect finds git on this Mac", async () => {
  await fresh();
  const E = await mod("bots/env.js");
  const state = await E.detect({ force: true });
  assert.equal(state.platform, "macos");
  assert.ok(state.tools.git.ok, show(state.tools.git));
  assert.ok(state.tools.sh.ok, show(state.tools.sh));
});

it("claude is found where installers put it, off PATH", async () => {
  const win = await fresh();
  rmSync(join(fake.bin, "claude"));
  for (const place of [[".local", "bin"], [".claude", "local"], [".npm-global", "bin"]]) {
    const claude = program(at(...place, "claude"));
    win.forget();
    assert.equal(await win.find("claude"), claude);
    rmSync(claude);
  }
});

it("a program in Homebrew's folder is found, off PATH", async (t) => {
  const { find } = await fresh();
  try { accessSync("/opt/homebrew/bin", constants.W_OK); } catch { return t.skip("/opt/homebrew/bin is not writable here"); }
  // A name of its own: nothing of the machine's is written over.
  const name = `herdr-bots-test-${process.pid}`;
  const path = program(`/opt/homebrew/bin/${name}`);
  try { assert.equal(await find(name), path); } finally { rmSync(path, { force: true }); }
});

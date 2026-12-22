// Pictures, clipboard, zips and the Look around guard, on Linux.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";

const tool = (name, script) => { writeFileSync(join(fake.bin, name), `#!/bin/sh\n${script}\n`); chmodSync(join(fake.bin, name), 0o755); };

test("the clipboard is written with xclip, by copyText and by the UI's pbcopy lines", async () => {
  reset();
  tool("xclip", 'cat > "$HOME/clip"');
  const { copyText, exec } = await mod("bots/win.js");
  await copyText("it's $HOME");
  assert.equal(await readFile(join(fake.home, "clip"), "utf8"), "it's $HOME");
  await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", "from the ui"]);
  assert.equal(await readFile(join(fake.home, "clip"), "utf8"), "from the ui");
});

test("a file is chosen with zenity, and a machine without a chooser is told", async () => {
  reset();
  tool("zenity", 'echo "/pictures/a b.png"');
  const C = await mod("bots/create.js");
  assert.equal(await C.chooseImage(), "/pictures/a b.png");
  tool("zenity", "exit 1");
  assert.equal(await C.chooseZip(), null);
  fake.commands.sh = () => ({ code: 127, stdout: "", stderr: "" });
  await assert.rejects(C.chooseImage(), /zenity or kdialog/);
});

test("pasting a picture reads the clipboard", async () => {
  reset();
  tool("xclip", "printf png");
  const C = await mod("bots/create.js");
  assert.equal(await readFile(await C.clipboardImage(), "utf8"), "png");
});

test("a picture is squared with ImageMagick", async () => {
  reset();
  tool("magick", `if [ "$1" = identify ]; then echo "600 400"; else eval out=\\\${$#}; echo "$*" > "$out"; fi`);
  writeFileSync(join(fake.home, "p.png"), "x");
  const C = await mod("bots/create.js");
  const made = await C.makePicture(join(fake.home, "p.png"), "me");
  assert.match(await readFile(join(fake.appHome, made), "utf8"), /-crop 400x400\+0\+0 .*-resize 512x512/);
});

test("a package is exported, and imported without unzip", async () => {
  reset();
  await makeBot("scout");
  const S = await mod("bots/store.js"), W = await mod("bots/work.js"), C = await mod("bots/create.js");
  const [b] = await S.listBots();
  const zip = await W.exportBot(b);
  fake.commands.unzip = () => ({ code: 127, stdout: "", stderr: "" });
  assert.equal(await C.importPackage(zip, [b]), "scout-2");
});

test("the look guard reads only", () => {
  const hook = fileURLToPath(new URL("../mods/bots/look-hook.sh", import.meta.url));
  const run = (command) => spawnSync("sh", [hook], { input: JSON.stringify({ tool_input: { command } }), env: { PATH: "/nowhere" }, encoding: "utf8" }).status;
  const shell = (command) => spawnSync("/bin/sh", [hook], { input: JSON.stringify({ tool_input: { command } }), env: { PATH: "/nowhere" } }).status;
  for (const ok of ["git status", "git log -5 --oneline", "git branch -a", "gh pr view 12 --repo a/b", "git diff HEAD@{1}", "git diff -w",
    "gh pr view 1 -R github.com/a/b", "gh pr view https://github.com/a/b/pull/1", "gh pr list --repo=a/b"]) assert.equal(shell(ok), 0, ok);
  for (const bad of ["gh pr view 1 -R evil.com/o/r # --hostname github.com", "gh pr list -R a/b -R evil.com/a/b", "gh pr list -dR evil.com/a/b",
    "gh pr view https://evil.com/o/r/pull/1", "gh pr view 1 -cw", "gh pr view https://github.com.evil.com/o/r/pull/1", "gh pr list --repo a/b --repo=evil.com/a/b",
    "gh pr list -R", "gh pr list -Revil.com/a/b",
    // JSON escapes that stand for a space or a letter, and ways to read any file on disk.
    "git diff --no-index\t--output=/tmp/x a b", "git diff\r--output=x", "git diff\f--stat", "git diff\u0009--output=x", "git log \u002d-output=x",
    "git diff --no-index a b", "git diff --no-ind a b", "git diff /etc/passwd /dev/null", "git diff ~/.ssh/id_rsa x", "git diff ../../x y", "git diff a/../../x y",
    "git diff .?/x .*/y", "git diff C:/Users/x/secret a"]) assert.equal(shell(bad), 2, bad);
  for (const ok of ["git diff HEAD..main", "git log main...HEAD --oneline", "git show HEAD~1", "git log --author='Nguyễn Văn A'", "git diff -- src/a.js", "git log -- '*.js'"]) assert.equal(shell(ok), 0, ok);
  for (const bad of ["git branch new", "git branch -fD x", "git diff '--output=/tmp/x'", 'git log "--outpu=x"', "git diff --ext-di", "gh pr view -w", "git log {--output=x,-p}", "git log; rm x", 'gh pr view "-R" evil.com/a/b']) assert.equal(shell(bad), 2, bad);
});

test("the guard's hook command survives a quote in the path and refuses when it can't run", async () => {
  reset();
  await makeBot("scout");
  const S = await mod("bots/store.js"), W = await mod("bots/work.js");
  const [b] = await S.listBots();
  let settings;
  fake.commands[join(fake.bin, "claude")] = (args) => { settings = JSON.parse(args[args.indexOf("--settings") + 1]); return { code: 0, stdout: "[]", stderr: "" }; };
  fake.appHome = join(fake.temp, "it's here");
  await W.lookAround(b);
  const { command } = settings.hooks.PreToolUse[0].hooks[0];
  const { cpSync } = process.getBuiltinModule("node:fs");
  const status = (input) => spawnSync("sh", ["-c", command], { input }).status;
  assert.equal(status("{}"), 2); // no script there: refused, not waved through
  cpSync(new URL("../mods/", import.meta.url), join(fake.appHome, "mods"), { recursive: true });
  assert.equal(status(JSON.stringify({ tool_input: { command: "git status" } })), 0);
});

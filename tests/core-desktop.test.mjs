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

test("a program that would open a dialog is not there unless a test fakes it", async () => {
  reset();
  const { exec, platform } = await mod("bots/win.js");
  assert.equal(await platform(), "linux");
  for (const name of ["osascript", "pbpaste", "sips", "open", "zenity", "xclip"]) assert.equal((await exec("sh", ["-c", 'command -v "$1"', "sh", name])).code, 127, name);
});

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
  for (const ok of ["gh pr view 12 --repo a/b", "gh pr view 1 -R github.com/a/b", "gh pr view https://github.com/a/b/pull/1", "gh pr list --repo=a/b",
    'gh pr list --search "is:open review-requested:@me"', "gh pr diff 3 --exclude '*.js'", "gh issue list --label=bug -L 5 --json number,title",
    "gh pr list --search 'author:@me (draft) ~1 !x *'", 'gh issue list --search "Nguyễn Văn A"', "gh run view 7 --log-failed", "gh pr list --author=@me"]) assert.equal(shell(ok), 0, ok);
  // git has no place in a look, in any form.
  for (const bad of ["git status", "git log -5 --oneline", "git diff HEAD", "git branch -a", "git -C x log", "git ls-files", "git show HEAD~1", "git diff *=/x/run.sh p1 p2"]) assert.equal(shell(bad), 2, bad);
  // What the shell would expand after the check.
  for (const bad of ["gh pr list *.com/a/b", "gh pr list -R a/b *", "gh pr view ?", "gh pr view [ab]", "gh pr view a]", "gh pr view ~/x", "gh pr view a~1", "gh pr view (a)", "gh pr view !x",
    "gh pr view ^x", "gh pr view =ls", "gh pr list {a,b}", "gh pr list --search 'x' *", "gh pr list --search 'x'*", "gh pr list 'x", 'gh pr list "x', `gh pr list "a'" * "'b"`,
    "gh pr view Nguyễn"]) assert.equal(shell(bad), 2, bad);
  for (const bad of ["gh pr view 1 -R evil.com/o/r # --hostname github.com", "gh pr list -R a/b -R evil.com/a/b", "gh pr list -dR evil.com/a/b",
    "gh pr view https://evil.com/o/r/pull/1", "gh pr view 1 -cw", "gh pr view https://github.com.evil.com/o/r/pull/1", "gh pr list --repo a/b --repo=evil.com/a/b",
    "gh pr list -R", "gh pr list -Revil.com/a/b", "gh pr view -w", "gh pr view --web=true", "gh pr view -w=true", "gh pr checks 1 --watch", "gh pr checks 1 --watch=true",
    "gh pr checks 1 -i 5", "gh pr checks 1 --interval=5", "gh pr checks 1 --fail-fast", "gh pr diff 1 --allow-escape-sequences", "gh pr merge 1", "gh alias list",
    "gh pr view 1\t--web", "gh pr view\r-w", "gh pr view \u002dw", "gh pr list; rm x", 'gh pr view "-R" evil.com/a/b']) assert.equal(shell(bad), 2, bad);
});

test("the guard's hook command survives a quote in the path and refuses when it can't run", async () => {
  reset();
  await makeBot("scout");
  const S = await mod("bots/store.js"), W = await mod("bots/work.js");
  const [b] = await S.listBots();
  let settings, allowed;
  fake.commands[join(fake.bin, "claude")] = (args) => { allowed = args; settings = JSON.parse(args[args.indexOf("--settings") + 1]); return { code: 0, stdout: "[]", stderr: "" }; };
  fake.appHome = join(fake.temp, "it's here");
  await W.lookAround(b);
  const { command } = settings.hooks.PreToolUse[0].hooks[0];
  const { cpSync } = process.getBuiltinModule("node:fs");
  const status = (input) => spawnSync("sh", ["-c", command], { input }).status;
  assert.equal(status("{}"), 2); // no script there: refused, not waved through
  cpSync(new URL("../mods/", import.meta.url), join(fake.appHome, "mods"), { recursive: true });
  assert.equal(status(JSON.stringify({ tool_input: { command: "gh pr list" } })), 0);
  assert.ok(!allowed.some((a) => a.startsWith("Bash(git")), String(allowed));
});

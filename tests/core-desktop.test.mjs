// Pictures, clipboard, zips and the Look around guard: Linux's tools, or on Windows what stands for them.
// (PowerShell is not on the test machine's PATH: a test stands in for it, or nothing runs.)
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";

const windows = process.platform === "win32";
const pwsh = (answer) => { fake.commands["powershell.exe"] = (args) => ({ code: 0, stdout: "", stderr: "", ...answer(args) }); };
const tool = (name, script) => { writeFileSync(join(fake.bin, name), `#!/bin/sh\n${script}\n`); chmodSync(join(fake.bin, name), 0o755); };

test("a program that would open a dialog is not there unless a test fakes it", async () => {
  reset();
  const { exec, platform } = await mod("bots/win.js");
  assert.equal(await platform(), windows ? "windows" : "linux");
  for (const name of ["osascript", "pbpaste", "sips", "open", "zenity", "xclip", ...(windows ? ["powershell.exe", "explorer"] : [])]) {
    // (1 in macOS sh, 127 in dash.)
    const r = await exec("sh", ["-c", 'command -v "$1"', "sh", name]);
    assert.ok(r.code !== 0 && !r.stdout, `${name}: ${r.code} ${r.stdout}`);
  }
});

test("the clipboard is written by copyText and by the UI's pbcopy lines", async () => {
  reset();
  // Linux: xclip for both. Windows: PowerShell for copyText, clip.exe (the harness's own) for the lines.
  if (windows) pwsh((args) => { writeFileSync(join(fake.home, "clipboard"), args.at(-1)); return {}; });
  else tool("xclip", 'cat > "$HOME/clipboard"');
  const { copyText, exec } = await mod("bots/win.js");
  const held = () => readFile(join(fake.home, "clipboard"), "utf8");
  await copyText("it's $HOME");
  assert.equal(await held(), "it's $HOME");
  await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", "from the ui"]);
  assert.equal(await held(), "from the ui");
});

test("a file is chosen with Windows' own window, and one that cannot open is told", { skip: !windows && "Windows' chooser" }, async () => {
  reset();
  const C = await mod("bots/create.js");
  pwsh(() => ({ stdout: "C:\\pictures\\a b.png\r\n" }));
  assert.equal(await C.chooseImage(), "C:/pictures/a b.png");
  pwsh(() => ({ code: 1 }));
  assert.equal(await C.chooseZip(), null);
  pwsh(() => ({ code: 2, stderr: "no window here" }));
  await assert.rejects(C.chooseImage(), /no window here/);
});

test("a file is chosen with zenity, and a machine without a chooser is told", { skip: windows && "zenity is Linux's chooser; Windows' own is tested above" }, async () => {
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
  if (windows) pwsh((args) => { writeFileSync(args.at(-1), "png"); return {}; });
  else tool("xclip", "printf png");
  const C = await mod("bots/create.js");
  assert.equal(await readFile(await C.clipboardImage(), "utf8"), "png");
});

test("a picture is squared with ImageMagick", { skip: windows && "Windows squares with System.Drawing: windows-real runs that for real" }, async () => {
  reset();
  tool("magick", `if [ "$1" = identify ]; then echo "600 400"; else eval out=\\\${$#}; echo "$*" > "$out"; fi`);
  writeFileSync(join(fake.home, "p.png"), "x");
  const C = await mod("bots/create.js");
  const made = await C.makePicture(join(fake.home, "p.png"), "me");
  assert.match(await readFile(join(fake.appHome, made), "utf8"), /-crop 400x400\+0\+0 .*-resize 512x512/);
});

test("a package is exported, and imported without unzip", { skip: windows && "PowerShell stands in for unzip there: windows-real runs that for real" }, async () => {
  reset();
  await makeBot("scout");
  const S = await mod("bots/store.js"), W = await mod("bots/work.js"), C = await mod("bots/create.js");
  const [b] = await S.listBots();
  const zip = await W.exportBot(b);
  fake.commands.unzip = () => ({ code: 127, stdout: "", stderr: "" });
  assert.equal(await C.importPackage(zip, [b]), "scout-2");
});

test("the look guard reads only", async () => {
  const hook = fileURLToPath(new URL("../mods/bots/look-hook.sh", import.meta.url));
  reset();
  // As Claude Code runs a hook on Windows: by Git's sh, with nothing of Git on PATH.
  const sh = windows ? await (await mod("bots/win.js")).find("sh") : "/bin/sh";
  const env = windows ? { SystemRoot: process.env.SystemRoot, PATH: join(process.env.SystemRoot, "System32") } : { PATH: "/nowhere" };
  const shell = (command) => new Promise((done, failed) => {
    const child = spawn(sh, [hook], { env, stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", failed).on("close", done);
    child.stdin.end(JSON.stringify({ tool_input: { command } }));
  });
  // Eight at a time: each is a program to start.
  const answers = async (list, status) => { for (let i = 0; i < list.length; i += 8) await Promise.all(list.slice(i, i + 8).map(async (c) => assert.equal(await shell(c), status, c))); };
  await answers(["gh pr view 12 --repo a/b", "gh pr view 1 -R github.com/a/b", "gh pr view https://github.com/a/b/pull/1", "gh pr list --repo=a/b",
    'gh pr list --search "is:open review-requested:@me"', "gh pr diff 3 --exclude '*.js'", "gh issue list --label=bug -L 5 --json number,title",
    "gh pr list --search 'author:@me (draft) ~1 !x *'", 'gh issue list --search "Nguyễn Văn A"', "gh run view 7 --log-failed", "gh pr list --author=@me"], 0);
  // git has no place in a look, in any form.
  await answers(["git status", "git log -5 --oneline", "git diff HEAD", "git branch -a", "git -C x log", "git ls-files", "git show HEAD~1", "git diff *=/x/run.sh p1 p2"], 2);
  // What the shell would expand after the check.
  await answers(["gh pr list *.com/a/b", "gh pr list -R a/b *", "gh pr view ?", "gh pr view [ab]", "gh pr view a]", "gh pr view ~/x", "gh pr view a~1", "gh pr view (a)", "gh pr view !x",
    "gh pr view ^x", "gh pr view =ls", "gh pr list {a,b}", "gh pr list --search 'x' *", "gh pr list --search 'x'*", "gh pr list 'x", 'gh pr list "x', `gh pr list "a'" * "'b"`,
    "gh pr view Nguyễn"], 2);
  await answers(["gh pr view 1 -R evil.com/o/r # --hostname github.com", "gh pr list -R a/b -R evil.com/a/b", "gh pr list -dR evil.com/a/b",
    "gh pr view https://evil.com/o/r/pull/1", "gh pr view 1 -cw", "gh pr view https://github.com.evil.com/o/r/pull/1", "gh pr list --repo a/b --repo=evil.com/a/b",
    "gh pr list -R", "gh pr list -Revil.com/a/b", "gh pr view -w", "gh pr view --web=true", "gh pr view -w=true", "gh pr checks 1 --watch", "gh pr checks 1 --watch=true",
    "gh pr checks 1 -i 5", "gh pr checks 1 --interval=5", "gh pr checks 1 --fail-fast", "gh pr diff 1 --allow-escape-sequences", "gh pr merge 1", "gh alias list",
    "gh pr view 1\t--web", "gh pr view\r-w", "gh pr view \u002dw", "gh pr list; rm x", 'gh pr view "-R" evil.com/a/b'], 2);
});

test("the guard's hook command survives a quote in the path and refuses when it can't run", async () => {
  reset();
  await makeBot("scout");
  const W = await mod("bots/work.js");
  fake.appHome = join(fake.temp, "it's here");
  // The look itself is off in this version: its command is asked for directly.
  const command = await W.guardCommand();
  const { cpSync } = process.getBuiltinModule("node:fs");
  const sh = windows ? await (await mod("bots/win.js")).find("sh") : "sh";
  const status = (input) => spawnSync(sh, ["-c", command], { input }).status;
  assert.equal(status("{}"), 2); // no script there: refused, not waved through
  cpSync(new URL("../mods/", import.meta.url), join(fake.appHome, "mods"), { recursive: true });
  assert.equal(status(JSON.stringify({ tool_input: { command: "gh pr list" } })), 0);
  assert.ok(!W.lookAllow(true).some((a) => a.startsWith("Bash(git")), String(W.lookAllow(true)));
});

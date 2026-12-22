// Windows only: the mod against the real tools of the machine (Git for Windows, PowerShell, cmd's
// where.exe, node). The only stand-ins are hc and claude: hc is answered by the test, and "claude.exe"
// is a copy of node.exe, a real program on a native path. Programs are started by Node, which quotes
// arguments as the C runtime does; how Herdr's own runtime quotes them is not covered here.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, linkSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";

const windows = process.platform === "win32";
const realPath = Object.entries(process.env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
const it = (name, fn) => test(name, { skip: !windows && "needs Windows", timeout: 20000 }, fn);
const show = (value) => JSON.stringify(value);
const fwd = (path) => path.replaceAll("\\", "/");

/** A new machine whose home has a space and Vietnamese letters, seeing the real PATH. */
async function fresh() {
  reset({ stubs: false });
  fake.home = join(fake.temp, "Người dùng");
  mkdirSync(fake.home);
  fake.env = { PATH: `${fake.bin}${delimiter}${realPath}` };
  const win = await mod("bots/win.js");
  win.forget();
  return win;
}
const at = (...parts) => {
  const path = join(fake.home, ...parts);
  mkdirSync(dirname(path), { recursive: true });
  return path;
};
/** A real program at `path`: node under another name. */
function program(path) {
  try { linkSync(process.execPath, path); } catch { copyFileSync(process.execPath, path); }
  return path;
}
const hcHere = () => program(at("AppData", "Local", "Programs", "herdr-core", "hc.exe"));
const claudeHere = () => program(at(".local", "bin", "claude.exe"));
/** npm's claude.cmd under the home; with `target`, the cli.js it runs is there too. */
function npmClaude(target) {
  const shim = at("AppData", "Roaming", "npm", "claude.cmd");
  writeFileSync(shim, '@ECHO off\r\nSET "dp0=%~dp0"\r\nnode "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
  if (target) {
    writeFileSync(at("AppData", "Roaming", "npm", "node_modules", "@anthropic-ai", "claude-code", "cli.js"),
      'process.stdout.write(process.argv[2] === "--version" ? "2.0.0 (Claude Code)" : JSON.stringify(process.argv.slice(2)));\n');
  }
  return shim;
}

// ---- running ----

it("cp, stat, tail and sh from Git work on a path with spaces and Vietnamese letters", async () => {
  const { exec } = await fresh();
  const from = at("thư mục có dấu", "nguồn gốc.txt"), to = at("thư mục có dấu", "bản sao.txt");
  const text = "dòng một\nxin chào thế giới\n";
  writeFileSync(from, text);
  const cp = await exec("cp", [from, to]);
  assert.equal(cp.code, 0, `cp: ${show(cp)}`);
  assert.equal(readFileSync(to, "utf8"), text);
  const stat = await exec("stat", ["-c", "%s", to]);
  assert.equal(stat.stdout.trim(), String(Buffer.byteLength(text)), `stat: ${show(stat)}`);
  const tail = await exec("tail", ["-n", "1", to]);
  assert.equal(tail.stdout, "xin chào thế giới\n", `tail: ${show(tail)}`);
  const sh = await exec("sh", ["-c", 'cat "$1"; printf %s "$2"', "sh", to, "đã xong & 100%"]);
  assert.equal(sh.stdout, `${text}đã xong & 100%`, `sh: ${show(sh)}`);
});

it("readJsonDir reads real files", async () => {
  await fresh();
  const S = await mod("bots/store.js");
  writeFileSync(at("các mục", "1.json"), JSON.stringify({ n: 1, title: "Việc đầu tiên" }));
  writeFileSync(at("các mục", "2.json"), JSON.stringify({ n: 2, title: "Second" }));
  const found = await S.readJsonDir(`${fake.home}/các mục`);
  assert.deepEqual(found.map((f) => [f.file, f.data.title]), [["1.json", "Việc đầu tiên"], ["2.json", "Second"]], show(found));
  for (const f of found) assert.ok(Math.abs(f.mtime - Date.now()) < 60000, `mtime ${f.mtime}, now ${Date.now()}`);
});

it("a program that runs too long is stopped with 124", async () => {
  const { exec } = await fresh();
  const started = Date.now();
  const r = await exec("sleep", ["15"], { timeout: 500 });
  assert.equal(r.code, 124, show(r));
  assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`);
});

// ---- the look around guard ----

it("the guard's own hook command allows reads and refuses the rest", async () => {
  const { find } = await fresh();
  hcHere();
  claudeHere();
  const S = await mod("bots/store.js"), W = await mod("bots/work.js");
  await makeBot("scout");
  // A quote, a space and Vietnamese letters where the hook script lives.
  fake.appHome = join(fake.temp, "ứng dụng's");
  mkdirSync(join(fake.appHome, "mods", "bots"), { recursive: true });
  cpSync(new URL("../mods/bots/look-hook.sh", import.meta.url), join(fake.appHome, "mods", "bots", "look-hook.sh"));
  const claude = await find("claude");
  let settings;
  fake.commands[claude] = (args) => {
    if (args[0] !== "--version") settings = JSON.parse(args[args.indexOf("--settings") + 1]);
    return { code: 0, stdout: "[]", stderr: "" };
  };
  const [bot] = await S.listBots();
  assert.ok(bot, "the bot made on disk was not listed");
  await W.lookAround(bot);
  const command = settings?.hooks.PreToolUse[0].hooks[0].command;
  assert.ok(command, `no hook command; settings: ${show(settings)}`);
  // As Claude Code runs a hook: by Git's sh, here with nothing of Git on PATH.
  const sh = await find("sh");
  const env = { SystemRoot: process.env.SystemRoot, PATH: join(process.env.SystemRoot, "System32") };
  const run = (line) => spawnSync(sh, ["-c", command], { input: JSON.stringify({ tool_input: { command: line } }), env, encoding: "utf8" });
  for (const line of ["gh pr view 12 --repo a/b", "gh pr view 12 -R github.com/a/b",
    "gh issue list --repo=a/b", "gh pr view https://github.com/a/b/pull/1", "gh run list --hostname github.com"]) {
    const r = run(line);
    assert.equal(r.status, 0, `should be allowed: ${line} (status ${r.status}, ${show(r.stderr)}, hook ${command})`);
  }
  for (const line of ["git status", "git log -5 --oneline", "git branch -a", "git branch new", "git diff --output=x", "gh pr list; rm x", "gh pr list # x", "gh pr view -w", "gh pr view -R evil.com/a/b",
    "gh pr view --repo=evil.com/a/b", "gh pr view --hostname evil.com 1", "gh pr view -Revil.com/a/b", "gh pr view -cRevil.com/a/b",
    "gh pr view https://evil.com/a/b/pull/1", "gh issue view //evil.com/a/b"]) {
    const r = run(line);
    assert.equal(r.status, 2, `should be refused: ${line} (status ${r.status}, ${show(r.stderr)})`);
  }
});

// ---- clipboard, pictures, packages ----

it("copyText puts Vietnamese text with new lines and quotes on the clipboard", async () => {
  const { copyText } = await fresh();
  const text = 'Tiếng Việt: "đã xong" & 100% %PATH%\ndòng hai với \'nháy đơn\' $env:x\ndòng ba';
  await copyText(text);
  const read = spawnSync("powershell.exe", ["-NoProfile", "-STA", "-Command", "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::Out.Write((Get-Clipboard -Raw))"], { encoding: "utf8" });
  assert.equal(read.status, 0, read.stderr);
  assert.equal(read.stdout.replaceAll("\r\n", "\n"), text, `clipboard holds ${show(read.stdout)}`);
});

// A plain 8-bit RGB PNG.
function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x80);
  for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

it("makePicture squares a 300x200 PNG to 512x512", async () => {
  await fresh();
  const C = await mod("bots/create.js");
  const file = at("ảnh của tôi", "hình vuông.png");
  writeFileSync(file, png(300, 200));
  const made = await C.makePicture(file, "me");
  const out = readFileSync(join(fake.appHome, made));
  assert.deepEqual([out.readUInt32BE(16), out.readUInt32BE(20)], [512, 512], `${made}: ${out.length} bytes`);
});

it("a bot is exported and imported again with no unzip", async () => {
  const { exec, find } = await fresh();
  const S = await mod("bots/store.js"), W = await mod("bots/work.js"), C = await mod("bots/create.js");
  const dir = await makeBot("scout");
  const soul = "# Trinh sát\n\nXem việc đang chờ: \"gấp\" & 100%.\n";
  writeFileSync(join(dir, "SOUL.md"), soul);
  writeFileSync(join(dir, "memory", "ghi chú.md"), "một điều cần nhớ\n");
  const [bot] = await S.listBots();
  const zip = await W.exportBot(bot);
  assert.ok(existsSync(zip), `no zip at ${zip}`);
  assert.equal(readFileSync(zip).subarray(0, 2).toString(), "PK");
  // Git has an unzip; without it PowerShell has to do.
  const bin = (await find("sh")).replace(/\/sh\.exe$/i, "").replace(/(?<!\/usr)\/bin$/i, "/usr/bin");
  fake.commands[`${bin}/unzip.exe`] = () => ({ code: 127, stdout: "", stderr: "" });
  const slug = await C.importPackage(zip, [bot]);
  assert.equal(slug, "scout-2");
  const copy = join(dirname(dir), slug);
  assert.equal(readFileSync(join(copy, "SOUL.md"), "utf8"), soul);
  const list = await exec("ls", [join(copy, "memory")]);
  assert.equal(readFileSync(join(copy, "memory", "ghi chú.md"), "utf8"), "một điều cần nhớ\n", `memory/ holds ${show(list.stdout)}`);
});

// ---- what is installed ----

it("detect finds the real sh and git, and says claude is missing", async () => {
  await fresh();
  hcHere();
  const E = await mod("bots/env.js");
  const state = await E.detect({ force: true });
  for (const key of ["sh", "git"]) {
    const tool = state.tools[key];
    assert.ok(tool.ok && existsSync(tool.path), `${key}: ${show(tool)}`);
  }
  assert.equal(state.platform, "windows");
  assert.equal(state.tools.claude.ok, false, `claude: ${show(state.tools.claude)}`);
});

it("detect finds claude.exe on a native path", async () => {
  await fresh();
  hcHere();
  const exe = claudeHere();
  const E = await mod("bots/env.js");
  const state = await E.detect({ force: true });
  assert.equal(state.tools.claude.path, fwd(exe), show(state.tools.claude));
});

// What a chat's first message may hold.
const PROMPT = 'Đọc "báo cáo" và trả lời:\n  100% xong & không %PATH% %USERPROFILE%\n^ | < > ( ) ! \'đơn\' \\" \\\\ cuối\\';

it("a multi-line prompt reaches claude.exe unchanged", async () => {
  const { exec, find } = await fresh();
  claudeHere();
  const script = at("in lại.js");
  writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
  const r = await exec(await find("claude"), [script, PROMPT]);
  assert.equal(r.code, 0, show(r));
  assert.deepEqual(JSON.parse(r.stdout), [PROMPT], show(r.stdout));
});

it("an npm claude.cmd is started as node and its script, with the prompt unchanged", async () => {
  const { exec, find, argvOf } = await fresh();
  hcHere();
  npmClaude(true);
  const path = await find("claude");
  assert.match(String(path), /claude-code\/cli\.js$/, `claude was found as ${show(path)}`);
  const argv = argvOf(path);
  assert.match(argv[0], /node\.exe$/i, show(argv));
  const direct = await exec(path, [PROMPT]);
  assert.deepEqual(JSON.parse(direct.stdout || "null"), [PROMPT], show(direct));
  // What a new chat hands to hc, run as hc would.
  const S = await mod("bots/store.js");
  await makeBot("scout");
  let given;
  fake.commands.hc = (args) => {
    if (args[0] === "run") given = args.slice(args.indexOf("--") + 1);
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const [bot] = await S.listBots();
  await S.send(bot, PROMPT);
  assert.ok(given, "hc run was not called");
  assert.ok(!/\.(cmd|bat)$/i.test(given[0]), `starts through ${given[0]}`);
  const run = spawnSync(given[0], given.slice(1), { encoding: "utf8" });
  // A chat's first message carries the time in front.
  assert.equal(String(JSON.parse(run.stdout || "[]").at(-1)).replace(/^\[Herdr time: [^\]\n]*\]\n/, ""), PROMPT, `status ${run.status}: ${show(run.stdout)} ${show(run.stderr)}`);
});

it("an npm claude.cmd with nothing behind it is not used, and the error says so", async () => {
  const { find, shimOf } = await fresh();
  hcHere();
  const shim = npmClaude(false);
  const E = await mod("bots/env.js");
  assert.equal(await find("claude"), null);
  assert.equal(shimOf("claude"), fwd(shim));
  await assert.rejects(E.need("claude"), (e) => e.tool === "claude" && /\.cmd/.test(e.message) && /native/.test(e.message));
});

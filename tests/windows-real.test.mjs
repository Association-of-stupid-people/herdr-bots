// Windows only: the mod against the real tools of the machine (Git for Windows, PowerShell, cmd's
// where.exe, node). The only stand-ins are hc and claude: hc is answered by the test, and "claude.exe"
// is a copy of node.exe, a real program on a native path. Programs are started by Node, which quotes
// arguments as the C runtime does; how Herdr's own runtime quotes them is not covered here.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, linkSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";
import { exec as runAsHerdr } from "./support/herdr.mjs";
import { ALLOWED, REFUSED } from "./support/look-lists.mjs";
import { png } from "./support/png.mjs";

const windows = process.platform === "win32";
const realPath = Object.entries(process.env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
const it = (name, fn) => test(name, { skip: !windows && "needs Windows", timeout: 60000 }, fn);
const show = (value) => JSON.stringify(value);
const fwd = (path) => path.replaceAll("\\", "/");

// The PATH without the folders that hold an agent of this machine's own: a test's machine has the
// agents the test puts there, and none of the real ones is ever started.
const AGENTS = ["claude", "opencode"].flatMap((n) => ["exe", "cmd", "bat", "com"].map((e) => `${n}.${e}`));
const toolPath = realPath.split(delimiter).filter((d) => d && !AGENTS.some((f) => existsSync(join(d.replaceAll('"', ""), f)))).join(delimiter);

/** A new machine whose home has a space and Vietnamese letters, seeing the real tools on PATH. */
async function fresh() {
  reset({ stubs: false });
  fake.home = join(fake.temp, "Người dùng");
  mkdirSync(fake.home);
  // (node may have shared a folder with an npm shim left out above)
  program(join(fake.bin, "node.exe"));
  fake.env = { PATH: `${fake.bin}${delimiter}${toolPath}` };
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
  const r = await exec("sleep", ["60"], { timeout: 500 });
  assert.equal(r.code, 124, show(r));
  assert.ok(Date.now() - started < 40000, `took ${Date.now() - started} ms`);
});

// ---- the look around guard ----

it("the guard's own hook command allows reads and refuses the rest", async () => {
  const { find } = await fresh();
  hcHere();
  claudeHere();
  const W = await mod("bots/work.js");
  // A quote, a space and Vietnamese letters where the hook script lives.
  fake.appHome = join(fake.temp, "ứng dụng's");
  mkdirSync(join(fake.appHome, "mods", "bots"), { recursive: true });
  cpSync(new URL("../mods/bots/look-hook.sh", import.meta.url), join(fake.appHome, "mods", "bots", "look-hook.sh"));
  // The look itself is off in this version: its command is asked for directly.
  const command = await W.guardCommand();
  assert.ok(command, "no hook command");
  // As Claude Code runs a hook: by Git's sh, here with nothing of Git on PATH.
  const sh = await find("sh");
  const env = { SystemRoot: process.env.SystemRoot, PATH: join(process.env.SystemRoot, "System32") };
  const run = (line) => spawnSync(sh, ["-c", command], { input: JSON.stringify({ tool_input: { command: line } }), env, encoding: "utf8" });
  for (const line of ALLOWED) {
    const r = run(line);
    assert.equal(r.status, 0, `should be allowed: ${line} (status ${r.status}, ${show(r.stderr)}, hook ${command})`);
  }
  for (const line of REFUSED) {
    const r = run(line);
    assert.equal(r.status, 2, `should be refused: ${line} (status ${r.status}, ${show(r.stderr)})`);
  }
});

// ---- clipboard, pictures, packages ----

// The clipboard is the user's: the real PowerShell runs the mod's own script, with one word of it
// changed so that what would be copied is written to a file instead.
it("copyText hands Vietnamese text with new lines and quotes, short or very long, to Set-Clipboard", async () => {
  const { copyText } = await fresh();
  const out = at("chép.txt");
  const stand = async (args, options) => {
    const script = args[args.indexOf("-File") + 1], code = readFileSync(script, "utf8");
    const changed = code.replaceAll("Set-Clipboard", "Keep-Copy");
    assert.ok(changed !== code && !/Clipboard/i.test(changed), `nothing of the script may reach the clipboard: ${code}`);
    // (With a mark of its encoding: Windows PowerShell reads a file without one as ANSI.)
    writeFileSync(script, `\ufefffunction Keep-Copy([string]$Value) { [IO.File]::WriteAllText('${out.replaceAll("'", "''")}', $Value) }\n${changed}`);
    delete fake.commands["powershell.exe"]; // run as Herdr would
    try { return await runAsHerdr("powershell.exe", args, options); } finally { fake.commands["powershell.exe"] = stand; }
  };
  fake.commands["powershell.exe"] = stand;
  const words = 'Tiếng Việt: "đã xong" & 100% %PATH%\ndòng hai với \'nháy đơn\' $env:x\ndòng ba';
  for (const text of [words, `${words}\n`.repeat(600)]) {
    await copyText(text);
    assert.equal(readFileSync(out, "utf8"), text, `Set-Clipboard was given ${show(readFileSync(out, "utf8").slice(0, 200))}`);
  }
});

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
  const exe = claudeHere();
  const script = at("in lại.js");
  writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
  const claude = await find("claude");
  assert.equal(claude, fwd(exe), "the machine's own claude must never be started");
  const r = await exec(claude, [script, PROMPT]);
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

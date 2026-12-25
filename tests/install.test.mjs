import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { own } from "./support/temps.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const script = join(repo, "install.sh");
const unix = process.platform !== "win32";
const MODS = ["bots", "bots-agents", "bots-spaces"];

const stub = (path, body) => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); };

// A machine with nothing but the basic file tools: no git, node, npm, claude, hc or herdr-app.
function machine({ appHome = true } = {}) {
  const root = mkdtempSync(join(own(), "install-"));
  const home = join(root, "home"), app = join(home, ".config", "herdr-app"), bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, ".herdr", "bots", "scout"), { recursive: true });
  writeFileSync(join(home, ".herdr", "bots", "scout", "bot.json"), "{}");
  if (appHome) mkdirSync(app, { recursive: true });
  for (const tool of "sh uname dirname date cp mv rm mkdir rmdir cmp grep cat ls find test sleep stat tail id mktemp chmod ln".split(" ")) {
    const real = ["/usr/bin", "/bin"].map((d) => join(d, tool)).find((p) => existsSync(p));
    if (real) symlinkSync(real, join(bin, tool));
  }
  const run = (args = [], options = {}) => {
    const r = spawnSync(join(bin, "sh"), [options.script ?? script, ...args], { encoding: "utf8", env: { PATH: bin, HOME: home, ...options.env }, input: "" });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  return { root, home, app, bin, run };
}
const installed = (app) => MODS.filter((m) => existsSync(join(app, "mods", m, "mod.json")));
const names = (dir) => readdirSync(dir).sort();
const layout = (app) => join(app, "layouts", "main-bots.json");
const botsKept = (m) => assert.deepEqual(names(join(m.home, ".herdr", "bots", "scout")), ["bot.json"]);

test("install, update and uninstall with nothing preinstalled", { skip: !unix }, () => {
  const m = machine();
  for (let i = 0; i < 2; i++) {
    const r = m.run();
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(installed(m.app), MODS);
    assert.ok(existsSync(layout(m.app)));
    assert.deepEqual(names(join(m.app, "mods")), MODS, "no backups or staging folders left");
    assert.deepEqual(names(m.app), ["layouts", "mods"]);
  }
  const r = m.run(["--uninstall"]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(names(join(m.app, "mods")), []);
  assert.deepEqual(names(join(m.app, "layouts")), []);
  botsKept(m);
});

test("--link makes links, and uninstall removes only the links", { skip: !unix }, () => {
  const m = machine();
  assert.equal(m.run(["--link"]).code, 0);
  assert.ok(lstatSync(join(m.app, "mods", "bots")).isSymbolicLink());
  assert.equal(m.run(["--link"]).code, 0);
  assert.equal(m.run(["--uninstall"]).code, 0);
  assert.deepEqual(names(join(m.app, "mods")), []);
  assert.ok(existsSync(join(repo, "mods", "bots", "main.js")));
});

test("a folder or layout that is not ours is kept as .bak, on install and on uninstall", { skip: !unix }, () => {
  const m = machine();
  const theirs = () => { mkdirSync(join(m.app, "mods", "bots"), { recursive: true }); writeFileSync(join(m.app, "mods", "bots", "own.js"), "mine"); };
  const backups = () => names(join(m.app, "mods")).filter((n) => n.startsWith("bots.bak-"));
  theirs();
  mkdirSync(join(m.app, "layouts"));
  writeFileSync(layout(m.app), "{}");
  assert.equal(m.run().code, 0);
  assert.equal(backups().length, 1);
  assert.equal(names(join(m.app, "layouts")).filter((n) => n.includes(".bak-")).length, 1);
  rmSync(join(m.app, "mods", "bots"), { recursive: true });
  theirs();
  writeFileSync(layout(m.app), "{ }");
  const r = m.run(["--uninstall"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(backups().length, 2);
  for (const b of backups()) assert.equal(readFileSync(join(m.app, "mods", b, "own.js"), "utf8"), "mine");
  assert.equal(names(join(m.app, "layouts")).filter((n) => n.includes(".bak-")).length, 2);
});

for (const [what, tool, when] of [["copying", "cp", 3], ["swapping in", "mv", 4]]) {
  test(`a failure while ${what} leaves the earlier install as it was`, { skip: !unix }, () => {
    const m = machine();
    assert.equal(m.run().code, 0);
    writeFileSync(join(m.app, "mods", "bots", "old-version"), "1");
    // The tool fails once, the nth time it is used.
    const real = join(m.root, `real-${tool}`), count = join(m.root, "count");
    symlinkSync(["/usr/bin", "/bin"].map((d) => join(d, tool)).find((p) => existsSync(p)), real);
    rmSync(join(m.bin, tool));
    stub(join(m.bin, tool), `n=0; [ -f "${count}" ] && n=$(cat "${count}"); n=$((n+1)); echo $n > "${count}"\n[ $n != ${when} ] || exit 1\nexec "${real}" "$@"`);
    const r = m.run();
    assert.notEqual(r.code, 0);
    assert.match(r.out, /nothing was changed/);
    assert.ok(existsSync(join(m.app, "mods", "bots", "old-version")));
    assert.deepEqual(names(join(m.app, "mods")), MODS);
    assert.deepEqual(names(m.app), ["layouts", "mods"]);
    assert.ok(existsSync(layout(m.app)));
  });
}

test("a layout the owner changed is kept, though it still names our sidebar mods", { skip: !unix }, () => {
  const m = machine();
  assert.equal(m.run().code, 0);
  const edited = readFileSync(layout(m.app), "utf8") + "\n";
  assert.match(edited, /bots-spaces/);
  writeFileSync(layout(m.app), edited);
  const r = m.run();
  assert.equal(r.code, 0, r.out);
  const kept = names(join(m.app, "layouts")).filter((n) => n.includes(".bak-"));
  assert.equal(kept.length, 1, r.out);
  assert.equal(readFileSync(join(m.app, "layouts", kept[0]), "utf8"), edited);
});

test("a failed rollback keeps the staging folder with what was there, and says where", { skip: !unix }, () => {
  const m = machine();
  assert.equal(m.run().code, 0);
  writeFileSync(join(m.app, "mods", "bots", "old-version"), "1");
  const real = join(m.root, "real-mv"), count = join(m.root, "count");
  symlinkSync(["/usr/bin", "/bin"].map((d) => join(d, "mv")).find((p) => existsSync(p)), real);
  rmSync(join(m.bin, "mv"));
  // Every mv from the fourth on fails: the one that swaps in, and those that would put back.
  stub(join(m.bin, "mv"), `n=0; [ -f "${count}" ] && n=$(cat "${count}"); n=$((n+1)); echo $n > "${count}"\n[ $n -lt 4 ] || exit 1\nexec "${real}" "$@"`);
  const r = m.run();
  assert.notEqual(r.code, 0);
  assert.doesNotMatch(r.out, /nothing was changed/);
  const stage = names(m.app).find((n) => n.startsWith(".herdr-bots-new."));
  assert.ok(stage, r.out);
  assert.ok(r.out.includes(join(m.app, stage)), r.out);
  assert.ok(existsSync(join(m.app, stage, "old.bots", "old-version")));
});

test("no app home: says what to do and creates nothing", { skip: !unix }, () => {
  const m = machine({ appHome: false });
  const r = m.run();
  assert.equal(r.code, 1);
  assert.match(r.out, /Start Herdr once first/);
  assert.ok(!existsSync(m.app));
});

test("--check exits 1 while something required is missing, 0 when all is there", { skip: !unix }, () => {
  const m = machine();
  const before = m.run(["--check"]);
  assert.equal(before.code, 1, before.out);
  assert.match(before.out, /MISSING\s+claude/);
  assert.match(before.out, /MISSING\s+hc/);
  // hc and claude are found in their usual folder, without being on PATH.
  mkdirSync(join(m.home, ".local", "bin"), { recursive: true });
  for (const p of ["hc", "claude"]) stub(join(m.home, ".local", "bin", p), "true");
  const after = m.run(["--check"]);
  assert.equal(after.code, 0, after.out);
  assert.match(after.out, /ok\s+claude\s+.*\.local\/bin\/claude/);
  assert.deepEqual(names(m.app), [], "--check changes nothing");
});

test("Claude Code is installed only with consent", { skip: !unix }, () => {
  const m = machine();
  const got = join(m.root, "fetched");
  // A curl that "downloads" an installer putting claude in ~/.local/bin.
  stub(join(m.bin, "curl"), `echo "$2" >> "${got}"; printf 'mkdir -p "$HOME/.local/bin"; : > "$HOME/.local/bin/claude"; chmod +x "$HOME/.local/bin/claude"\\n' > "$4"`);
  symlinkSync(["/usr/bin", "/bin"].map((d) => join(d, "bash")).find((p) => existsSync(p)), join(m.bin, "bash"));
  for (const args of [[], ["--with-deps"], ["--no-deps", "--yes"]]) {
    const r = m.run(args);
    assert.equal(r.code, 0, r.out);
    assert.ok(!existsSync(got), `${args}: nothing fetched without consent`);
  }
  const r = m.run(["--with-deps", "--yes"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(readFileSync(got, "utf8").trim(), "https://claude.ai/install.sh");
  assert.ok(existsSync(join(m.home, ".local", "bin", "claude")));
});

// Building the package takes git; installing it does not.
const git = spawnSync("git", ["--version"]).status === 0;
test("the package unpacks and installs without git", { skip: !unix || !git }, () => {
  const m = machine();
  const dist = join(m.root, "dist");
  const built = spawnSync("sh", [join(repo, "scripts", "package.sh"), dist], { encoding: "utf8" });
  if (/git tracks no files|not a git repository/.test(built.stderr)) return; // run from a package: nothing to package
  assert.equal(built.status, 0, built.stderr);
  const version = readFileSync(join(repo, "VERSION"), "utf8").trim(), name = `herdr-bots-${version}`;
  assert.deepEqual(names(dist), ["SHA256SUMS", `${name}.tar.gz`, `${name}.zip`]);
  assert.equal(spawnSync("tar", ["-xzf", join(dist, `${name}.tar.gz`), "-C", m.root]).status, 0);
  assert.ok(!existsSync(join(m.root, name, "tests")));
  const r = m.run([], { script: join(m.root, name, "install.sh") });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(installed(m.app), MODS);
});

const pwsh = unix && spawnSync("pwsh", ["-v"]).status === 0;
// Runs a copy of install.ps1 (or the repo's) against a fake home.
const ps = (m, args, { file = join(repo, "install.ps1"), app = m.app, cwd } = {}) => {
  const r = spawnSync("pwsh", ["-NoProfile", "-File", file, ...args], { cwd, encoding: "utf8", input: "", env: { ...process.env, HOME: m.home, HERDR_APP_HOME: app } });
  return { code: r.status, out: r.stdout + r.stderr };
};
// What install.ps1 needs, in a folder of its own.
function unpacked(m, name) {
  const dir = join(m.root, name);
  for (const f of ["install.ps1", "mods", "layouts"]) cpSync(join(repo, f), join(dir, f), { recursive: true });
  return dir;
}

test("install.ps1: install, check, link, uninstall", { skip: !pwsh }, () => {
  const m = machine();
  for (const args of [["-NoDeps"], ["-NoDeps"], ["-Uninstall"], ["-Link", "-NoDeps"], ["-Link", "-NoDeps"], ["-Uninstall"], ["-NoDeps"]]) {
    const r = ps(m, args);
    assert.equal(r.code, 0, `${args}: ${r.out}`);
  }
  assert.deepEqual(installed(m.app), MODS);
  assert.deepEqual(names(m.app), ["layouts", "mods"]);
  assert.ok(existsSync(join(repo, "mods", "bots", "main.js")));
  botsKept(m);
});

test("install.ps1: brackets in the paths and a relative app home", { skip: !pwsh }, () => {
  const m = machine();
  const dir = unpacked(m, "src [1]"), app = join(m.root, "app [2]");
  mkdirSync(app);
  for (const args of [["-Link", "-NoDeps"], ["-Uninstall"], ["-NoDeps"]]) {
    const r = ps(m, args, { file: join(dir, "install.ps1"), app: "app [2]", cwd: m.root });
    assert.equal(r.code, 0, `${args}: ${r.out}`);
    if (args[0] === "-Link") assert.ok(existsSync(join(app, "mods", "bots", "main.js")), r.out);
  }
  assert.deepEqual(installed(app), MODS);
});

test("install.ps1: an edited layout is kept as .bak", { skip: !pwsh }, () => {
  const m = machine();
  assert.equal(ps(m, ["-NoDeps"]).code, 0);
  writeFileSync(layout(m.app), readFileSync(layout(m.app), "utf8") + "\n");
  const r = ps(m, ["-NoDeps"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(names(join(m.app, "layouts")).filter((n) => n.includes(".bak-")).length, 1, r.out);
});

test("install.ps1: a failed rollback keeps the staging folder with what was there", { skip: !pwsh }, () => {
  const m = machine();
  assert.equal(ps(m, ["-NoDeps"]).code, 0);
  writeFileSync(join(m.app, "mods", "bots", "old-version"), "1");
  const dir = unpacked(m, "held"), file = join(dir, "install.ps1");
  // Moving the new layout in fails, and so does moving anything back.
  const head = "function Move-There([string]$from, [string]$to) {", text = readFileSync(file, "utf8");
  assert.ok(text.includes(head));
  writeFileSync(file, text.replace(head, () => `${head}\n  if ($from -like '*layout' -or $from -like '*old.*') { throw 'held' }`));
  const r = ps(m, ["-NoDeps"], { file });
  assert.equal(r.code, 1, r.out);
  const stage = names(m.app).find((n) => n.startsWith(".herdr-bots-new."));
  assert.ok(stage, r.out);
  assert.ok(r.out.includes(stage), r.out);
  assert.ok(existsSync(join(m.app, stage, "old.bots", "old-version")));
});

test("install.ps1: a PATH keeps its %VAR% entries and gets a folder once", { skip: !pwsh }, () => {
  const script = `$ast = [Management.Automation.Language.Parser]::ParseFile($env:SCRIPT, [ref]$null, [ref]$null)
    Invoke-Expression $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Add-PathEntry' }, $true).Extent.Text
    $env:HBHOME = '/h'
    "1=" + (Add-PathEntry '%HBHOME%/tools;/x' '/y'); "2=" + ($null -eq (Add-PathEntry '%HBHOME%/tools;/x' '/h/tools')); "3=" + (Add-PathEntry '' '/y')`;
  const r = spawnSync("pwsh", ["-NoProfile", "-Command", script], { encoding: "utf8", env: { ...process.env, SCRIPT: join(repo, "install.ps1") } });
  assert.deepEqual(r.stdout.trim().split(/\r?\n/), ["1=%HBHOME%/tools;/x;/y", "2=True", "3=/y"], r.stderr);
});

// herdr-app.exe is a window program: PowerShell does not wait for one that is run bare, and keeps the
// exit code of the program before it. A console or .cmd stand-in would hide that, so one is compiled.
const csc = join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
test("install.ps1: a window-program herdr-app is waited for, and its check is reported", { skip: unix || !existsSync(csc) }, () => {
  const root = mkdtempSync(join(own(), "install-"));
  const bin = join(root, "bin"), app = join(root, "app"), home = join(root, "home");
  for (const dir of [bin, app, home]) mkdirSync(dir);
  writeFileSync(join(root, "stub.cs"), `class P { static int Main(string[] a) {
  if (a.Length == 0 || a[0] != "check") return 0;
  System.Threading.Thread.Sleep(500);
  System.Console.WriteLine("bots/main.js: a problem");
  System.Console.Error.WriteLine("on stderr too");
  return int.Parse(System.Environment.GetEnvironmentVariable("STUB_CHECK"));
} }`);
  const built = spawnSync(csc, ["/nologo", "/target:winexe", `/out:${join(bin, "herdr-app.exe")}`, join(root, "stub.cs")], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stdout);
  // Nothing of this PC's own: the stand-in is the only herdr-app there is to find.
  const system = join(process.env.SystemRoot || "C:\\Windows", "System32");
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|psmodulepath)$/i.test(k)));
  Object.assign(env, { Path: [bin, system, join(system, "WindowsPowerShell", "v1.0")].join(";"), HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "local"), HERDR_APP_HOME: app });
  for (const code of [1, 0]) {
    const r = spawnSync(join(system, "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(repo, "install.ps1"), "-NoDeps"], { encoding: "utf8", input: "", env: { ...env, STUB_CHECK: String(code) } });
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 0, out);
    assert.match(out, /a problem[\s\S]*Switched Herdr/, out);
    assert.match(out, /on stderr too/, out);
    assert.equal(out.includes("herdr-app check reported a problem"), code === 1, `check exits ${code}: ${out}`);
  }
  assert.ok(existsSync(join(app, "mods", "bots", "main.js")));
});

// The answers of support/inprocess.mjs, each held against the script it stands for: the same files in
// two folders, one for the real one and one for ours; the same words, exit code and files left.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fake, reset, mod, PASS } from "./support/harness.mjs";
import { inProcess, SCRIPTS, ANSWERS } from "./support/inprocess.mjs";

const W = await mod("bots/win.js");

const put = (root, files, minutes = 0) => {
  for (const [name, body] of Object.entries(files)) {
    const path = join(root, name);
    if (name.endsWith("/")) mkdirSync(path, { recursive: true });
    else { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); }
    if (minutes) utimesSync(path, new Date(Date.now() - minutes * 60000), new Date(Date.now() - minutes * 60000));
  }
};
const tree = (root) => (!existsSync(root) ? [] : readdirSync(root, { recursive: true }).map((n) => n.replaceAll("\\", "/")).sort()
  .map((n) => (statSync(join(root, n)).isDirectory() ? `${n}/` : `${n}=${readFileSync(join(root, n), "utf8")}`)));
let n = 0;
/** `make(root)` lays the files out; `args(root)` is what the script is given. */
async function same(name, make, args, shape = (out) => out) {
  const both = [];
  for (const ours of [false, true]) {
    const root = `${fake.home.replace(/\\/g, "/")}/c${++n}`;
    mkdirSync(root, { recursive: true });
    make(root);
    const given = args(root);
    const r = ours ? inProcess(fake).sh(["-c", SCRIPTS[name], "sh", ...given], {}, "sh") : await W.exec("sh", ["-c", SCRIPTS[name], "sh", ...given]);
    assert.notEqual(r, PASS, `${name}: not answered here`);
    both.push({ code: r.code, out: shape(r.stdout.replaceAll(root, "<root>")), left: shape(tree(root).join("\n")) });
  }
  assert.deepEqual(both[1], both[0], name);
  return both[0];
}
const BOT = "bot.json", home = (root) => [root];

test("the listings say what the scripts say", async () => {
  reset();
  const bots = (r) => put(r, { [`a b/${BOT}`]: "{}", [`Zed/${BOT}`]: "{}", [`.hidden/${BOT}`]: "{}", [`O'Brien [1]/${BOT}`]: "{}", "none/x": "", [`dir/${BOT}/`]: "", "file.txt": "" });
  assert.ok((await same("bots", bots, home)).out.includes("Zed"));
  for (const make of [() => {}, (r) => put(r, { "x": "" })]) { await same("bots", make, home); await same("bots", make, (r) => [`${r}/x`]); await same("bots", make, (r) => [`${r}/gone`]); }
  const stamps = (r) => put(r, { "d/2.json": "{}", "d/1.json": "{}", "d/.moving-3.json": "{}", "d/n.txt": "", "e e/é.json": "{}", "d/sub.json/": "", "f/": "" }, 5);
  const listed = await same("stamps", stamps, (r) => [`${r}/d`, `${r}/e e`, `${r}/f`, `${r}/gone`], (s) => s.replace(/\d{9,}/g, "T"));
  assert.ok(listed.out.includes("é.json"));
  await same("stamps", () => {}, (r) => [`${r}/gone`]);
  await same("groups", (r) => put(r, { "g1/group.json": "{\"a\":1}", "g2/group.json": "{}\n", "g3/x": "" }), home);
  await same("lsTrue", (r) => put(r, { "b": "", "A": "", ".c": "", "d/e": "" }), home);
  await same("lsTrue", (r) => put(r, { "b": "" }), (r) => [`${r}/b`]);
  await same("lsTrue", () => {}, (r) => [`${r}/gone`]);
  const memory = (r) => put(r, { "memory/a.md": "1\n2\n3", "memory/archive.md": "old\n", "memory/b c.md": "x\n", "memory/.h.md": "", "memory/n.txt": "", "memory/d.md/": "" });
  await same("memoryLines", memory, home);
  await same("topics", memory, home);
  await same("memoryLines", () => {}, home);
  await same("topics", () => {}, home);
  await same("mails", (r) => put(r, { "mail-1.md": "", "mail-b.md": "", "x.md": "", "mail-2.txt": "" }), home);
  await same("mails", () => {}, (r) => [`${r}/gone`]);
  await same("moving", (r) => { put(r, { ".moving-1.json": "{}", ".moving-2.json": "{}" }, 30); put(r, { ".moving-3.json": "{}" }); }, home);
});

test("the reads of a session say what the scripts say", async () => {
  reset();
  const line = (o) => JSON.stringify(o);
  const talk = [{ type: "user", promptId: "p0" }, { type: "assistant", uuid: "a-1", message: {} }, { type: "system", uuid: "s-1" }, { type: "assistant", message: {}, uuid: "a-2" },
    { type: "user", promptId: "p-1", uuid: "u" }, { type: "assistant", uuid: "a-3" }].map(line).join("\n");
  const session = (r) => put(r, { "s.jsonl": `${talk}\n` });
  for (const prompt of ["p-1", "p0", "p9"]) await same("above", session, (r) => [`${r}/s.jsonl `, prompt]);
  await same("above", () => {}, (r) => [`${r}/gone.jsonl `, "p"]);
  const long = Array.from({ length: 500 }, (_, i) => `line ${i} é`);
  for (const name of ["tail45", "tail400"]) for (const body of ["", "one", "one\ntwo\n", long.join("\n"), `${long.join("\n")}\n`]) await same(name, (r) => put(r, { "f": body }), (r) => [`${r}/f`]);
  await same("tail45", () => {}, (r) => [`${r}/gone`]);
  // The session's file, looked for under the programs' HOME.
  put(fake.home, { ".claude/projects/b b/s1.jsonl": "", ".claude/projects/a/s2.jsonl": "", ".claude/projects/z/s2.jsonl": "", ".claude/projects/.h/s3.jsonl": "" });
  for (const id of ["s1", "s2", "s3", "none"]) {
    const real = await W.exec("sh", ["-c", SCRIPTS.session, "sh", id]);
    assert.deepEqual(inProcess(fake).sh(["-c", SCRIPTS.session, "sh", id], {}, "sh"), { code: real.code, stdout: real.stdout, stderr: "" }, id);
  }
});

test("what writes leaves the files the scripts leave", async (t) => {
  reset();
  const stamped = (s) => s.replace(/\d{9,}/g, "T");
  await same("beat", () => {}, (r) => [`${r}/new/asks `], stamped);
  await same("beat", (r) => put(r, { "asks/.alive": "1\n" }), (r) => [`${r}/asks `], stamped);
  await same("mkdirChmod", () => {}, (r) => [`${r}/a b/c `]);
  await same("append", (r) => put(r, { "from": "new\n", "to": "old\n" }), (r) => [`${r}/from`, `${r}/to`]);
  await same("append", (r) => put(r, { "from": "new\n" }), (r) => [`${r}/from`, `${r}/to`]);
  await same("append", (r) => put(r, { "to": "old\n" }), (r) => [`${r}/gone`, `${r}/to`]);
  const lock = (r) => [`${r}/state`, `${r}/state/l.lock`, `${r}/state/l.lock.by-me_1`];
  await same("lock", () => {}, lock);
  await same("lock", (r) => put(r, { "state/l.lock.by-gone_1/": "" }), lock); // a mark left without its lock
  const old = (r, minutes, paths) => { for (const p of paths) utimesSync(join(r, p), new Date(Date.now() - minutes * 60000), new Date(Date.now() - minutes * 60000)); };
  // The holder's mark beside the lock, or inside it as an earlier build left it.
  for (const mark of ["state/l.lock.by-them_7", "state/l.lock/by-them"]) for (const minutes of [1, 4, 16]) for (const alive of [false, true]) {
    const held = (r) => {
      put(r, { [`${mark}/`]: "", "state/l.lock/": "" });
      if (alive) put(r, { "state/alive-them": "1" });
      old(r, minutes, [mark, "state/l.lock"]);
    };
    const r = await same("lock", held, lock);
    assert.equal(r.code, minutes > (alive ? 15 : 3) ? 0 : 1, `${mark}, ${minutes} min, alive ${alive}`);
    await same("holder", held, (root) => [`${root}/state/l.lock`]);
  }
  await same("holder", () => {}, (r) => [`${r}/state/l.lock`]);
  await same("holder", (r) => put(r, { "state/l.lock/": "", "state/l.lock.by-b_2/": "", "state/l.lock.by-a_1/": "", "state/l.lock.by-file": "" }), (r) => [`${r}/state/l.lock`]);
  const let_ = (r) => [`${r}/state/l.lock.by-me_1`, `${r}/state/l.lock`];
  await same("unlock", (r) => put(r, { "state/l.lock/": "", "state/l.lock.by-me_1/": "" }), let_);
  await same("unlock", (r) => put(r, { "state/l.lock/": "" }), let_); // somebody else's by now: it stays
  await same("unlock", (r) => put(r, { "state/l.lock.by-me_1/": "" }), let_);
  for (const body of ["", "one\n", "é".repeat(5000)]) await same("size", (r) => put(r, { "f": body }), (r) => [`${r}/f`], (s) => s.trim());
  assert.equal(inProcess(fake).sh(["-c", SCRIPTS.size, "sh", `${fake.home}/gone`], {}, "sh"), PASS);
  const none = await W.exec("sleep", ["0"]);
  assert.deepEqual(inProcess(fake, { nowait: true }).sleep(["0"]), { code: none.code, stdout: none.stdout, stderr: "" });
  assert.equal(inProcess(fake).sleep, undefined, "a wait is a wait unless a file asks otherwise");
  // A test's clock moved on is not the programs': a lock just taken stays taken.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 3600000 });
  await same("lock", (r) => put(r, { "state/l.lock/": "" }), lock);
  assert.ok(Number(inProcess(fake).sh(["-c", SCRIPTS.beat, "sh", `${fake.home}/b `], {}, "sh").code === 0 && readFileSync(`${fake.home}/b/.alive`, "utf8")) < Date.now() / 1000 - 3000);
  t.mock.timers.reset();
  const asks = ".herdr/bots-asks/scout";
  await same("asks", (r) => put(r, { [`${asks}/home/`]: "" }), (r) => [`${r}/${asks} `, "100", "10"]);
  await same("asks", () => {}, (r) => [`${r}/${asks} `, "100", "10"]);
  assert.equal(inProcess(fake).sh(["-c", SCRIPTS.asks, "sh", `${fake.home}/${asks} `, "1", "1"], {}, "sh").code, 0);
  put(fake.home, { [`${asks}/home/1.2.req`]: "{}" });
  assert.equal(inProcess(fake).sh(["-c", SCRIPTS.asks, "sh", `${fake.home.replace(/\\/g, "/")}/${asks} `, "1", "1"], {}, "sh"), PASS, "there is something to read: the real one reads it");
  const waiting = { [`${asks}/1.2.req`]: "", [`${asks}/home/1.2.ans`]: "", [`${asks}/home/1.2.claim`]: "", [`${asks}/home/1.2.took`]: "", [`${asks}/home/x.tmp`]: "", [`${asks}/home/keep.txt`]: "", [`${asks}/c2/1.req`]: "" };
  await same("dropAsks", (r) => put(r, waiting), (r) => [`${r}/${asks} `]);
  await same("dropAsks", (r) => put(r, { "other/1.req": "" }), (r) => [`${r}/other `]);
  const chat = ".herdr/bots-stream/scout/home";
  const stream = { [`${chat}/p-1.0`]: "{\"a\":1}\n", [`${chat}/p-1.1`]: "x\n", [`${chat}/p-2.0`]: "{}\n", [`${chat}/head`]: "p-2\n", [`${chat}/settings.json`]: "{}", [`${chat}/notes.txt`]: "", [`${chat}/p.x`]: "{", [`${chat}/deeper/p.0`]: "{" };
  await same("clearChat", (r) => put(r, stream), (r) => [`${r}/${chat} `]);
  await same("clearChat", (r) => put(r, { [`${chat}/head`]: "p\n" }), (r) => [`${r}/${chat} `]);
  await same("clearChat", (r) => put(r, stream), (r) => [`${r}/${chat}/deeper `]);
  await same("emptyTurns", (r) => put(r, stream), (r) => [`${r}/${chat} `, "p-1", "p-2", "p-9"]);
});

test("through the mod's way past quoting, the program's own answer", async () => {
  reset();
  assert.deepEqual(Object.keys(SCRIPTS).filter((n) => n !== "wrapper" && !ANSWERS[n]), [], "a script with no answer");
  const r = inProcess(fake).sh(["-c", SCRIPTS.wrapper, "sh", " gh", " --version"], {}, "sh");
  assert.equal(r.code, 0);
  assert.equal(inProcess(fake).sh(["-c", SCRIPTS.wrapper, "sh", " tail", " -f"], {}, "sh"), PASS);
  assert.equal(inProcess(fake).sh(["-c", `${SCRIPTS.bots} `, "sh", fake.home], {}, "sh"), PASS, "a script that changed runs for real");
  assert.equal(inProcess(fake, { real: ["lock"] }).sh(["-c", SCRIPTS.lock, "sh", "a", "b", "c"], {}, "sh"), PASS);
});

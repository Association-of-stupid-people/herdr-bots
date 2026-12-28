// Long text reaches its file whole. Git's tools on Windows cut an argument that needs quotes at 8,186
// characters and report success, and Windows takes no command line over 32,767.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";

const W = await mod("bots/win.js");
const SIZES = [8184, 8185, 8186, 16000, 40000];
// Quotes, backslashes and Vietnamese on both sides of where the cut was.
const MIDDLE = 'ề"\\\\ \'đ\' \\" \\\\\\\\ {a,b}*\r\n\tĐề 😀';
const text = (n) => { const head = "Đề_cương: ".padEnd(8176, "a ề"); return (head + MIDDLE + " tail".repeat(n)).slice(0, n - 4) + "END."; };
const SHOW = 'printf "%s\\0" "$0" "$@"';
const folder = () => { reset(); const dir = join(fake.home, "work").replaceAll("\\", "/"); mkdirSync(dir, { recursive: true }); return dir; };
const run = async (args, zero = "sh", script = SHOW) => {
  const r = await W.exec("sh", ["-c", script, zero, ...args]);
  assert.equal(r.code, 0, r.stderr);
  return r.stdout.split("\0").slice(0, -1);
};
const nothingLeft = () => { const dir = join(fake.home, ".herdr", "bots-state", "long-args"); assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], []); };
const same = (got, want, what) => {
  assert.equal(got?.length, want.length, `${what}: length`);
  if (got === want) return;
  let at = 0;
  while (got[at] === want[at]) at++;
  assert.fail(`${what}: differs at ${at}: ${JSON.stringify(got.slice(at, at + 20))} for ${JSON.stringify(want.slice(at, at + 20))}`);
};

test("a long argument arrives whole", async () => {
  folder();
  for (const n of SIZES) {
    const [zero, got] = await run([text(n)]);
    assert.equal(zero, "sh");
    same(got, text(n), `${n}`);
    same((await run(["x".repeat(n), "é"]))[1], "x".repeat(n), `plain ${n} beside é`);
    same((await run([`*${"x".repeat(n)}`]))[1], `*${"x".repeat(n)}`, `one word ${n}`);
  }
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) same((await run([`${"a".repeat(8180 + n)}\\\\"${"b".repeat(20)} ề`]))[1], `${"a".repeat(8180 + n)}\\\\"${"b".repeat(20)} ề`, `shift ${n}`);
  nothingLeft();
});

test("several long arguments, a long $0 and a long script", async () => {
  folder();
  const args = [text(9000), "", text(16000), "  x ", "a b", "{a,b}", text(40000)];
  const got = await run(args, "zero [1]");
  assert.deepEqual(got.map((a) => a.length), ["zero [1]", ...args].map((a) => a.length));
  assert.deepEqual(got, ["zero [1]", ...args]);
  same((await run([], text(9000)))[0], text(9000), "$0");
  const long = `# ${"z".repeat(12000)}\nprintf "%s\\0" "$0" "$1" END`;
  assert.deepEqual(await run(["one two"], "sh", long), ["sh", "one two", "END"]);
  nothingLeft();
});

test("a tool other than sh gets a long argument whole", async () => {
  const dir = folder();
  const long = text(20000);
  assert.equal((await W.exec("test", [long, "=", long])).code, 0);
  assert.equal((await W.exec("test", [long, "=", `${long.slice(0, -1)}!`])).code, 1);
  writeFileSync(join(dir, "f"), "x\n");
  // (Elsewhere a path may not be that long.)
  if (W.IS_WINDOWS) assert.equal((await W.exec("cat", [`${"./".repeat(6000)}f`], { cwd: dir })).stdout, "x\n");
  nothingLeft();
});

test("long lines appended at once stay whole lines", async () => {
  const dir = folder();
  const texts = Array.from({ length: 6 }, (_, n) => `${n} ${text(40000)}`);
  const done = await Promise.all(texts.map((t) => W.exec("sh", ["-c", 'printf "%s\\n" "$1" >> "$2"', "sh", JSON.stringify({ t }), `${dir}/q.jsonl`])));
  assert.deepEqual(done.map((r) => r.code), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(readFileSync(join(dir, "q.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).t).sort(), texts);
});

// (Windows: they take turns inside the app, see win.js.) Each append here is a program of its own, as
// those of two windows are.
test("an append waits for its turn, and one killed in its turn holds up nobody", { skip: W.IS_WINDOWS }, async () => {
  const dir = folder(), file = `${dir}/q.jsonl`, held = `${dir}/pid`;
  const append = (first, line) => W.exec("sh", ["-c", `${first}printf "%s\\n" "$1" >> "$2"`, "sh", line, file, held]);
  const holder = append('echo $$ > "$3"; while :; do sleep 0.1; done; ', "never");
  const pid = () => (existsSync(held) ? readFileSync(held, "utf8") : "");
  for (let n = 0; !pid().endsWith("\n"); n++) {
    assert.ok(n < 1000, "the holder did not start");
    await new Promise((later) => setTimeout(later, 10));
  }
  let done = false;
  const next = append("", "next").then((r) => { done = true; return r; });
  await new Promise((later) => setTimeout(later, 500));
  assert.equal(done, false, "it did not wait for its turn");
  process.kill(Number(pid()), "SIGKILL");
  assert.equal((await next).code, 0);
  assert.notEqual((await holder).code, 0);
  assert.equal(readFileSync(file, "utf8"), "next\n");
});

test("what can't be sent says so", async () => {
  folder();
  const r = await W.exec("git", ["log", `--grep=${"x y ".repeat(9000)}`]);
  assert.notEqual(r.code, 0);
  if (W.IS_WINDOWS) assert.match(r.stderr, /too long/);
});

test("a long reply can be copied", { skip: !W.IS_WINDOWS }, async () => {
  folder();
  let got;
  fake.commands["powershell.exe"] = (args) => {
    const last = args.at(-1);
    got = { line: args.join(" ").length, text: existsSync(last) ? readFileSync(last, "utf8") : last, file: existsSync(last) ? last : null };
    return { code: 0, stdout: "", stderr: "" };
  };
  for (const n of [100, ...SIZES]) {
    await W.copyText(text(n));
    same(got.text, text(n), `copy ${n}`);
    assert.ok(got.line < 32000, `line of ${got.line}`);
    if (got.file) assert.ok(!existsSync(got.file), "the file is removed");
  }
});

// ---- who sends free text ----

const bot = async () => {
  folder();
  const S = await mod("bots/store.js");
  await makeBot("scout");
  const b = (await S.listBots())[0];
  mkdirSync(join(fake.home, ".claude", "projects", "p"), { recursive: true });
  return [S, b];
};
const lines = (file, rows) => writeFileSync(file, rows.map((r, i) => JSON.stringify({ uuid: `u${i}`, timestamp: new Date().toISOString(), ...r })).join("\n") + "\n");
const reply = (said) => ({ type: "assistant", message: { content: [{ type: "text", text: said }] } });

test("held mail of any length is kept", async () => {
  const [S, b] = await bot();
  const M = await mod("bots/mail.js");
  for (const n of SIZES) await M.hold(b, text(n), "home", true);
  assert.equal(await M.held(b), SIZES.length);
  const rows = readFileSync(`${S.stateDir(b)}/mail-queue.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.text.length), SIZES);
  assert.deepEqual(rows.map((r) => r.text), SIZES.map(text));
});

test("an owner's post in a room and a bot's reply to it are kept whole", async () => {
  const [S, b] = await bot();
  await makeBot("clerk");
  const G = await mod("bots/groups.js"), g = await G.createGroup("Room", await S.listBots()), chat = G.roomChat(g);
  await S.joinRoom(b, chat, g.name);
  const all = await S.listBots(), now = all.find((x) => x.slug === "scout");
  let prompt = "";
  fake.commands.hc = (args) => { if (args[0] === "send") prompt = args.at(-1); return { code: 0, stdout: "{}", stderr: "" }; };
  const status = (s) => { fake.terminals = [{ address: "t0", state: "live", status: s, labels: { bot: b.slug, chat } }]; };
  status("idle");
  const posted = async () => (await G.messages(g)).filter((m) => m.author === "owner").at(-1).text;
  await G.post(g, "@Scout tell me everything", all);
  const said = text(16000); // as long as a reply is kept
  lines(join(fake.home, ".claude", "projects", "p", `${now.rooms[0].session}.jsonl`), [{ type: "user", message: { content: prompt } }, reply(said)]);
  // A turn is looked at once it is a few seconds old.
  const turns = `${G.groupsRoot()}/${g.id}/turns.json`;
  writeFileSync(turns, JSON.stringify(JSON.parse(readFileSync(turns, "utf8")).map((t) => ({ ...t, at: t.at - 20000 }))));
  await G.tick((await G.listGroups())[0], all);
  same((await G.messages(g)).filter((m) => m.author !== "owner" && !m.line).at(-1)?.text, said, "reply");
  for (const n of SIZES) {
    await G.post(g, `@Scout ${text(n)}`, all);
    same(await posted(), `@Scout ${text(n)}`, `post ${n}`);
  }
  // Past what Windows takes on one command line, hc can't be given it: the room says so. Linux and
  // macOS take a line this long, so there it reaches the member.
  if (W.IS_WINDOWS) assert.match((await G.messages(g)).at(-1).text, /too long to send/);
  else assert.ok(prompt.includes(text(SIZES.at(-1))), "the member got the whole post");
});

test("a routine's result of any length is kept", async () => {
  const [S, b] = await bot();
  const R = await mod("bots/runs.js");
  mkdirSync(S.stateDir(b), { recursive: true });
  for (const n of SIZES) {
    writeFileSync(`${S.stateDir(b)}/runs.json`, JSON.stringify([{ id: `r${n}`, name: "Digest", session: `run-${n}`, at: Date.now() - 60000 }]));
    lines(join(fake.home, ".claude", "projects", "p", `run-${n}.jsonl`), [reply(text(n))]);
    const [row] = await R.tickRuns(b);
    same(row?.text, text(n).trim(), `result ${n}`);
  }
  assert.deepEqual((await R.results(b)).map((r) => r.text.length), SIZES);
});

// Home reads results.jsonl with a call that takes no file over 1 MiB.
let asked = 0; // (where a session's file is, is remembered: a new name each time)
const runAll = async (b, sizes) => {
  const R = await mod("bots/runs.js"), S = await mod("bots/store.js"), out = [];
  mkdirSync(S.stateDir(b), { recursive: true });
  for (const [i, n] of sizes.entries()) {
    const session = `kept-${++asked}`;
    writeFileSync(`${S.stateDir(b)}/runs.json`, JSON.stringify([{ id: `r${i}`, name: "Digest", session, at: Date.now() - 60000 }]));
    lines(join(fake.home, ".claude", "projects", "p", `${session}.jsonl`), [reply(text(n))]);
    out.push(...(await R.tickRuns(b)));
  }
  return [R, out, `${S.stateDir(b)}/results.jsonl`];
};

test("many long results all stay on Home: the file never grows past what can be read", async () => {
  const [, b] = await bot();
  const [R, , path] = await runAll(b, Array.from({ length: 30 }, () => 40000));
  assert.ok(readFileSync(path).length < 1000000, `${readFileSync(path).length} bytes`);
  const rows = await R.results(b);
  assert.equal(rows.length, 30);
  assert.equal(rows.at(-1).text, text(40000).trim());
  assert.match(rows[0].text, /no longer kept here/);
});

test("a result too long to keep whole says that it was cut", async () => {
  const [, b] = await bot();
  const [R] = await runAll(b, [300000]);
  const [row] = await R.results(b);
  assert.ok(row.text.startsWith(text(300000).slice(0, 50000)) && row.text.length < 61000, `${row.text.length}`);
  assert.match(row.text, /Cut here: too long to keep/);
});

test("a result that cannot be written is said on Home, and kept once it can be", async () => {
  const [S, b] = await bot();
  const path = `${S.stateDir(b)}/results.jsonl`;
  mkdirSync(path, { recursive: true }); // nothing can be appended to a folder
  const [R, told] = await runAll(b, [500]);
  assert.match(told[0].text, /couldn't be recorded/);
  const readable = async () => { try { return await R.results(b); } catch (e) { return e.message; } };
  rmdirSync(path);
  let rows = await readable();
  assert.deepEqual(rows.map((r) => [r.name, r.outcome, /couldn't be kept here/.test(r.text), r.seen]), [["Digest", "failed", true, true]]);
  // Tried again a minute later, and said once.
  assert.deepEqual(await R.tickRuns(b), []);
  const list = `${S.stateDir(b)}/runs.json`;
  writeFileSync(list, JSON.stringify(JSON.parse(readFileSync(list, "utf8")).map((r) => ({ ...r, triedAt: Date.now() - 61000 }))));
  assert.equal((await R.tickRuns(b)).length, 1);
  rows = await R.results(b);
  assert.deepEqual(rows.map((r) => [r.outcome, r.text]), [["finished", text(500).trim()]]);
});

test("the manifest of an export is whole, however long the schedules are", { skip: !W.IS_WINDOWS }, async () => {
  const [S, b] = await bot();
  const Work = await mod("bots/work.js");
  mkdirSync(join(b.home, "automations"), { recursive: true });
  writeFileSync(join(b.home, "automations", "digest.json"), JSON.stringify({ name: "Digest", cron: "30 9 * * *", prompt: text(40000) }));
  // Git for Windows has no zip: PowerShell is left the folder. Failing here keeps it to be read.
  fake.commands["powershell.exe"] = () => ({ code: 1, stdout: "", stderr: "not today" });
  await assert.rejects(Work.exportBot(b), /not today/);
  const manifest = JSON.parse(readFileSync(`${S.stateDir(b)}/package/manifest.json`, "utf8"));
  same(manifest.schedules[0].prompt, text(40000), "prompt");
  nothingLeft();
});

// ---- time limits ----

const running = (mark) => String(spawnSync("powershell.exe", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "Name='tail.exe'" | Where-Object { $_.CommandLine -like '*${mark}*' }).ProcessId`], { encoding: "utf8" }).stdout).split(/\s+/).filter(Boolean).map(Number);

test("a tool over its time limit is ended, however it was started", { skip: !W.IS_WINDOWS }, async () => {
  const dir = folder();
  const mark = `limit${process.pid}`;
  const names = [`${mark}-plain.txt`, `${mark}'quoted[1].txt`];
  for (const name of names) writeFileSync(join(dir, name), "x\n");
  try {
    const done = Promise.all(names.map((name) => W.exec("tail", ["-f", name], { cwd: dir, timeout: 2000 })));
    await new Promise((later) => setTimeout(later, 7000));
    assert.deepEqual(running(mark), []); // one left running also holds the call open
    for (const r of await done) assert.notEqual(r.code, 0, r.stdout);
  } finally { for (const pid of running(mark)) process.kill(pid); }
});

test("a program ended at its limit is known as timed out, in Herdr's own words", async () => {
  folder();
  // As the app words it: callers go by 124 ("may still have arrived": never sent again by itself).
  fake.commands.hc = () => { throw new Error("`herdr.exec`: hc took longer than 30 s and was stopped"); };
  const r = await W.exec("hc", ["send", "--", "t1", "hello"]);
  assert.equal(r.code, 124, r.stderr);
  const S = await mod("bots/store.js");
  assert.equal(S.failed(r, "hc send failed").unsure, true);
});

test("a name in any script goes to its tool directly; a tool that cannot wait is not timed", { skip: !W.IS_WINDOWS }, async () => {
  const dir = folder();
  const named = `${dir}/Nguyễn-Đỗ-日本.txt`, odd = `${dir}/O'Brien[1].txt`;
  writeFileSync(named, "a");
  writeFileSync(odd, "bb");
  const started = () => fake.log.exec.at(-1);
  assert.equal((await W.exec("cat", [named])).stdout, "a");
  assert.match(started().command, /\/cat\.exe$/);
  assert.equal((await W.exec("stat", ["-c", "%s", named])).stdout.trim(), "1");
  assert.match(started().command, /\/stat\.exe$/);
  // A quoted name goes by sh; only what can be left waiting is put under timeout.
  assert.equal((await W.exec("stat", ["-c", "%s", odd])).stdout.trim(), "2");
  assert.doesNotMatch(started().args.join(" "), /timeout/);
  assert.equal((await W.exec("cat", [odd])).stdout, "bb");
  assert.match(started().args.join(" "), /timeout/);
});

test("$0 is handed over as it is when it needs no quoting", { skip: !W.IS_WINDOWS }, async () => {
  folder();
  // A bash before 5 cannot take the added space off $0.
  for (const zero of ["55", "C:\\Users\\a\\in.txt", "C:/Users/a b/in.txt"]) {
    assert.deepEqual(await run(["x'y"], zero), [zero, "x'y"]);
    assert.ok(fake.log.exec.at(-1).args.includes(zero), `${zero}: ${JSON.stringify(fake.log.exec.at(-1).args.slice(2))}`);
  }
});

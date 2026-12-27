// reader.cjs: one program a running OpenCode turn, which reads the service's event stream into a file.
// The real script, against a service on loopback and an "opencode" that answers its two commands.
// The service's password is planted, and looked for everywhere afterwards.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const READER = join(dirname(fileURLToPath(import.meta.url)), "..", "mods", "bots", "reader.cjs");
const SECRET = "PLANTED-pw-7f3a9c", LINK = "PLANTED-link-token-55d1", ME = "ses_botmine";
const nap = (ms) => new Promise((d) => setTimeout(d, ms));
const until = async (what, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await nap(25)) if (what()) return true; return false; };

const made = [];
// Every one of them, also when one fails: a server left open keeps the test process for ever.
test.afterEach(async () => {
  const failed = [];
  for (const end of made.splice(0).reverse()) {
    try { await end(); } catch (e) { failed.push(e); }
  }
  if (failed.length) throw failed[0];
});

/** A service: `seen` are its requests; send() writes an event to whoever listens. */
async function service({ status = 200, headers = {}, active = [ME], flap = false, endless = false } = {}) {
  const seen = [], open = new Set();
  const server = http.createServer((q, r) => {
    seen.push({ method: q.method, url: q.url, auth: q.headers.authorization });
    const ok = q.headers.authorization === "Basic " + Buffer.from(`opencode:${SECRET}`).toString("base64");
    if (!ok || status !== 200) { r.writeHead(ok ? status : 401, headers); return r.end(); }
    if (q.url === "/api/session/active") {
      r.writeHead(200, { "content-type": "application/json" });
      if (!endless) return r.end(JSON.stringify({ data: Object.fromEntries(active.map((id) => [id, { type: "running" }])) }));
      const more = () => { while (!r.destroyed && r.write("x".repeat(65536))); };
      r.on("drain", more);
      r.on("close", () => seen.push({ method: "CUT", url: q.url }));
      return more();
    }
    r.writeHead(200, { "content-type": "text/event-stream" });
    r.write(`data: ${JSON.stringify({ type: "server.connected", data: {} })}\n\n`);
    if (flap) return r.end();
    open.add(r); r.on("close", () => open.delete(r));
  });
  await new Promise((d) => server.listen(0, "127.0.0.1", d));
  made.push(() => new Promise((d) => { server.closeAllConnections(); server.close(d); }));
  const send = (type, data) => { for (const r of open) r.write(`data: ${JSON.stringify({ type, data })}\n\n`); };
  return { seen, open, send, port: server.address().port, raw: (s) => { for (const r of open) r.write(s); }, drop: () => { for (const r of open) r.destroy(); } };
}

/** A reader started on a service. `url`: what "service status" says. `wait`: how long "api …/wait" lasts. */
async function start(sv, { url = `http://127.0.0.1:${sv.port}`, wait = 300, code = 0, password = SECRET, env = {}, ...config } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "reader-")), log = join(dir, "..", `${dir.split(/[\\/]/).pop()}.calls`);
  const fake = `${log}.cjs`, at = `${log}.url`, runs = `${log}.runs`;
  writeFileSync(at, url);
  writeFileSync(runs, JSON.stringify({ data: { [ME]: { type: "running" } } }));
  writeFileSync(fake, `const fs = require("fs"); const a = process.argv.slice(2); const url = fs.readFileSync(${JSON.stringify(at)}, "utf8");
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: a, env: process.env, pid: process.pid }) + "\\n");
// (One whose reader was killed goes too: it would keep the folder, its working one, from being removed.)
setInterval(() => { try { process.kill(process.ppid, 0); } catch { process.exit(); } }, 100).unref();
if (a[0] === "service") console.log(url);
else if (a[0] === "pair") console.log("\\n  URLs      " + url + "\\n  Username  opencode\\n  Password  " + ${JSON.stringify(password)} + "\\n  Link      http://127.0.0.1/connect#${LINK}\\n");
else if (a[0] === "api" && a[1] === "get") process.stdout.write(fs.readFileSync(${JSON.stringify(runs)}, "utf8"));
else if (a[0] === "api") setTimeout(() => process.exit(${code}), ${wait});`);
  writeFileSync(join(dir, "config.json"), JSON.stringify({ opencode: [process.execPath, fake], session: ME, cwd: dir, aliveMs: 60000, silenceMs: 5000, quietMs: 30000, graceMs: 200, rotate: 400 * 1024, ...config }));
  writeFileSync(join(dir, "alive"), "");
  const r = { dir, out: "", code: null };
  const child = spawn(process.execPath, [READER, dir], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
  r.moved = (to) => writeFileSync(at, to);
  r.says = (running) => writeFileSync(runs, running); // what "api get …/active" prints
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (r.out += d));
  r.ended = new Promise((d) => child.on("close", (code) => { r.code = code; d(code); }));
  r.child = child;
  r.state = () => { try { return JSON.parse(readFileSync(join(dir, "state.json"), "utf8")); } catch { return {}; } };
  r.files = () => readdirSync(dir).filter((f) => /^events-\d+\.jsonl$/.test(f)).sort((a, b) => Number(a.match(/\d+/)) - Number(b.match(/\d+/)));
  const got = new Map();
  r.most = 0;
  r.biggest = 0;
  const tail = () => {
    try {
      r.most = Math.max(r.most, r.files().length);
      for (const f of r.files()) { r.biggest = Math.max(r.biggest, statSync(join(dir, f)).size); got.set(f, readFileSync(join(dir, f), "utf8").split("\n").slice(0, -1)); }
    } catch {}
  };
  const timer = setInterval(tail, 10);
  r.events = () => { tail(); return [...got.keys()].sort((a, b) => Number(a.match(/\d+/)) - Number(b.match(/\d+/))).flatMap((f) => got.get(f).map((l) => JSON.parse(l))); };
  r.calls = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  r.up = () => until(() => r.state().status === "up");
  made.push(async () => {
    clearInterval(timer);
    // (One started again without the loud variables is a process of its own.)
    if (r.code === null && r.state().pid) try { process.kill(r.state().pid, "SIGKILL"); } catch {}
    child.kill("SIGKILL"); await r.ended;
    // A command of a reader killed like that lives out its wait, and Windows holds the folder it runs in
    // till then (rmSync's own retries don't wait for that).
    for (const x of [dir, log, fake, at, runs]) for (const end = Date.now() + wait + 15000; ; await nap(100)) {
      try { rmSync(x, { recursive: true, force: true }); break; } catch (e) { if (Date.now() > end) throw e; }
    }
  });
  return r;
}

/** The planted password and link token are in nothing the reader left, said or started. */
function secretFree(r) {
  const enc = Buffer.from(`opencode:${SECRET}`).toString("base64");
  const texts = [r.out, ...readdirSync(r.dir).filter((f) => statSync(join(r.dir, f)).isFile()).map((f) => readFileSync(join(r.dir, f), "utf8")),
    ...r.calls().flatMap((c) => [c.argv.join(" "), JSON.stringify(c.env)])];
  for (const t of texts) for (const s of [SECRET, LINK, enc]) assert.ok(!t.includes(s), `${s} in: ${t.slice(0, 300)}`);
}

test("it writes this chat's events in order, nobody else's, and ends with the turn", async () => {
  const sv = await service(), r = await start(sv);
  assert.ok(await r.up(), r.out);
  sv.send("session.execution.started", { sessionID: ME });
  sv.send("session.text.delta", { sessionID: "ses_other", delta: "not mine" });
  sv.send("permission.asked", { id: "per_1", sessionID: "ses_theirs", action: "edit" });
  sv.send("session.text.delta", { sessionID: ME, assistantMessageID: "msg_1", ordinal: 0, delta: "Hel" });
  sv.send("form.created", { form: { id: "frm_1", sessionID: ME } });
  sv.send("form.created", { form: { id: "frm_2", sessionID: "ses_other" } });
  sv.send("session.execution.succeeded", { sessionID: ME });
  assert.equal(await r.ended, 0, r.out);
  assert.deepEqual(r.events().map((e) => e.type), ["session.execution.started", "session.text.delta", "form.created", "session.execution.succeeded"]);
  assert.equal(r.events()[1].data.delta, "Hel");
  assert.ok(!/not mine|ses_other|ses_theirs/.test(JSON.stringify(r.events())));
  assert.deepEqual(r.files(), [], "removed with the turn");
  assert.deepEqual([r.state().status, r.state().reason], ["ended", "turn"]);
  assert.deepEqual(r.calls().map((c) => c.argv.join(" ")), ["service status", "pair"]);
  assert.deepEqual(sv.seen.map((q) => `${q.method} ${q.url}`), ["GET /api/event", "GET /api/session/active"]); // it reads, and nothing else
  secretFree(r);
});

test("the password stays in its memory, also when a bot prints it", async () => {
  const sv = await service(), r = await start(sv);
  assert.ok(await r.up(), r.out);
  sv.send("session.text.delta", { sessionID: ME, delta: `it is ${SECRET} and Basic ${Buffer.from(`opencode:${SECRET}`).toString("base64")}` });
  sv.send("session.execution.succeeded", { sessionID: ME });
  await r.ended;
  assert.match(r.events()[0].data.delta, /^it is \(hidden\) and Basic \(hidden\)$/);
  secretFree(r);
});

test("only a service on this machine is talked to; the password isn't even asked for otherwise", async () => {
  for (const url of ["http://192.168.1.20:4096", "http://example.com:4096", "http://127.0.0.1.example.com:4096", "https://127.0.0.1:4096"]) {
    const sv = await service(), r = await start(sv, { url });
    assert.equal(await r.ended, 0, url);
    assert.deepEqual([r.state().status, sv.seen.length], ["ended", 0], url);
    assert.ok(!r.calls().some((c) => c.argv[0] === "pair"), url);
    assert.ok(r.calls().some((c) => c.argv[0] === "api" && c.argv.join(" ").includes(`/api/experimental/session/${ME}/wait`)), `${url}: waits for the turn instead`);
  }
});

test("a service listening on every address is reached over loopback", async () => {
  const sv = await service(), r = await start(sv, { url: `http://0.0.0.0:${sv.port}` });
  assert.ok(await r.up(), r.out);
});

test("a redirect isn't followed, and a refused sign-in turns into waiting for the turn", async () => {
  const other = await service();
  for (const how of [{ status: 302, headers: { location: `http://127.0.0.1:${other.port}/api/event` } }, {}]) {
    const sv = await service(how), r = await start(sv, { wait: 700, password: how.status ? SECRET : "wrong-one" });
    assert.ok(await until(() => r.state().status === "polling"), `${r.out} ${JSON.stringify(r.state())}`);
    assert.equal(r.code, null, "it lasts as long as the turn does");
    assert.equal(await r.ended, 0);
    assert.equal(r.state().status, "ended");
    assert.equal(other.seen.length, 0);
    assert.deepEqual(r.events(), []);
    secretFree(r);
  }
});

test("a dropped stream is taken up again, and says so for one full read", async () => {
  const sv = await service(), r = await start(sv);
  assert.ok(await r.up());
  sv.send("session.execution.started", { sessionID: ME });
  assert.ok(await until(() => r.events().length === 1));
  sv.drop();
  assert.ok(await until(() => sv.seen.filter((q) => q.url === "/api/event").length === 2 && sv.open.size === 1));
  sv.send("session.execution.succeeded", { sessionID: ME });
  await r.ended;
  assert.deepEqual(r.events().map((e) => e.type), ["session.execution.started", "reader.gap", "session.execution.succeeded"]);
});

test("a stream that goes silent is taken up again", async () => {
  const sv = await service(), r = await start(sv, { silenceMs: 400 });
  assert.ok(await r.up());
  for (let i = 0; i < 4; i++) { sv.raw(": heartbeat\n\n"); await nap(200); }
  const streams = () => sv.seen.filter((q) => q.url === "/api/event").length;
  assert.equal(streams(), 1, "heartbeats keep it");
  assert.ok(await until(() => streams() >= 2), "silence does not");
});

test("it ends when the app is gone", async () => {
  const sv = await service(), r = await start(sv, { aliveMs: 5000 });
  assert.ok(await r.up());
  sv.send("session.text.delta", { sessionID: ME, delta: "the chat's words" });
  assert.ok(await until(() => r.files().length === 1));
  const old = new Date(Date.now() - 60000);
  utimesSync(join(r.dir, "alive"), old, old);
  assert.equal(await r.ended, 0);
  assert.equal(r.state().reason, "app");
  assert.deepEqual(r.files(), [], "what was said is not left behind");
});

test("after a long quiet it asks what runs: it ends only when the turn no longer does", async () => {
  const running = [ME], sv = await service({ active: running }), r = await start(sv, { quietMs: 1500 });
  assert.ok(await r.up());
  sv.send("permission.asked", { id: "per_1", sessionID: ME, action: "edit" });
  await nap(2500);
  assert.equal(r.code, null, "it waits with the question");
  sv.send("permission.replied", { sessionID: ME, requestID: "per_1", reply: "once" });
  const asks = () => sv.seen.filter((q) => q.url === "/api/session/active").length, before = asks();
  assert.ok(await until(() => asks() >= before + 2), "asked what runs, again and again");
  assert.equal(r.code, null, "a command may take that long");
  running.length = 0;
  assert.equal(await r.ended, 0);
  assert.equal(r.state().reason, "turn");
});

test("one reader a chat", async () => {
  const sv = await service(), r = await start(sv);
  assert.ok(await r.up());
  const second = spawn(process.execPath, [READER, r.dir], { stdio: "ignore" });
  assert.equal(await new Promise((d) => second.on("close", d)), 0);
  assert.equal(sv.seen.filter((q) => q.url === "/api/event").length, 1);
  assert.equal(r.state().status, "up");
});

// The prompt goes first, so a short turn may be over before the stream is open.
test("a turn already over when it connects, or ended while the stream was down, ends it", async () => {
  const sv = await service({ active: [] }), r = await start(sv);
  assert.equal(await r.ended, 0);
  assert.deepEqual([r.state().status, r.state().reason], ["ended", "turn"]);
  const running = ["ses_botmine"], two = await service({ active: running }), s = await start(two);
  assert.ok(await s.up());
  running.length = 0;
  two.drop();
  assert.equal(await s.ended, 0);
  assert.equal(s.state().reason, "turn");
});

test("files are rotated, two are kept, and a huge value is cut", async () => {
  const sv = await service(), r = await start(sv, { rotate: 2000 });
  assert.ok(await r.up());
  sv.send("session.tool.called", { sessionID: ME, input: { content: "x".repeat(300000) } });
  for (let i = 0; i < 60; i++) { sv.send("session.text.delta", { sessionID: ME, delta: `${i} ${"y".repeat(100)}` }); if (i % 5 === 4) await nap(40); }
  sv.send("session.execution.succeeded", { sessionID: ME });
  await r.ended;
  assert.ok(r.most <= 2 && r.state().file > 2, `${r.most} ${r.state().file}`);
  assert.ok(r.biggest < 300000, String(r.biggest));
  assert.equal(r.events().at(-1).type, "session.execution.succeeded");
});

test("events of an earlier turn are gone when the next starts", async () => {
  const sv = await service(), r = await start(sv);
  assert.ok(await r.up());
  sv.send("session.execution.succeeded", { sessionID: ME });
  await r.ended;
  writeFileSync(join(r.dir, "events-7.jsonl"), '{"type":"old"}\n');
  const again = spawn(process.execPath, [READER, r.dir], { stdio: "ignore" });
  made.push(() => { again.kill("SIGKILL"); });
  assert.ok(await until(() => sv.open.size === 1 && r.state().status === "up"));
  assert.ok(!r.files().includes("events-7.jsonl"), r.files().join());
});

// ---- what a hostile or broken server, or a second reader, could do ----

test("a server that takes the stream and drops it at once is given up on, not asked forever", async () => {
  const sv = await service({ flap: true }), r = await start(sv, { wait: 4000 });
  assert.ok(await until(() => r.state().status === "polling", 20000), `${JSON.stringify(r.state())} ${sv.seen.length}`);
  const streams = sv.seen.filter((q) => q.url === "/api/event").length;
  assert.ok(streams <= 6, String(streams));
  assert.ok(r.events().filter((e) => e.type === "reader.gap").length <= 5);
});

test("a line with no end is thrown away, said as a gap, and the stream goes on", async () => {
  const sv = await service(), r = await start(sv, { maxLine: 100000 });
  assert.ok(await r.up());
  sv.raw(`data: ${JSON.stringify({ type: "permission.asked", data: { sessionID: ME, id: "per_big" } }).slice(0, -2)},"patch":"`);
  for (let i = 0; i < 5; i++) { sv.raw("x".repeat(60000)); await nap(30); }
  sv.raw(`"}}\n\ndata: ${JSON.stringify({ type: "session.text.delta", data: { sessionID: ME, delta: "after" } })}\n\n`);
  assert.ok(await until(() => r.events().length === 2), JSON.stringify(r.events()).slice(0, 300));
  assert.deepEqual(r.events().map((e) => e.type), ["reader.gap", "session.text.delta"]);
});

test("an endless answer to what is running is cut off", async () => {
  const sv = await service({ endless: true }), r = await start(sv);
  assert.ok(await until(() => sv.seen.some((q) => q.method === "CUT")), r.out);
  assert.equal(r.state().status, "up", "cut off, not died of it");
  sv.send("session.execution.succeeded", { sessionID: ME });
  assert.equal(await r.ended, 0);
  assert.equal(r.state().reason, "turn");
});

test("one that finds its lock taken over leaves at once, and touches nothing", async () => {
  const sv = await service(), r = await start(sv);
  assert.ok(await r.up());
  sv.send("session.execution.started", { sessionID: ME });
  assert.ok(await until(() => r.events().length === 1));
  writeFileSync(join(r.dir, "lock"), "999999");
  const before = readFileSync(join(r.dir, "state.json"), "utf8");
  sv.send("session.text.delta", { sessionID: ME, delta: "the other one's to write" });
  assert.equal(await r.ended, 0);
  assert.equal(readFileSync(join(r.dir, "lock"), "utf8"), "999999");
  assert.equal(readFileSync(join(r.dir, "state.json"), "utf8"), before);
  assert.deepEqual(readFileSync(join(r.dir, r.files()[0]), "utf8").split("\n").filter(Boolean).length, 1);
});

test("the sign-in link's token is hidden like the password", async () => {
  const sv = await service(), r = await start(sv);
  assert.ok(await r.up());
  sv.send("session.text.delta", { sessionID: ME, delta: `open ${LINK}` });
  sv.send("session.execution.succeeded", { sessionID: ME });
  await r.ended;
  assert.equal(r.events()[0].data.delta, "open (hidden)");
});

test("an error says nothing: not the password, not anything", async () => {
  const sv = await service(), r = await start(sv);
  assert.ok(await r.up());
  mkdirSync(join(r.dir, "events-1.jsonl")); // it can't be written
  sv.send("session.text.delta", { sessionID: ME, delta: "x" });
  assert.equal(await r.ended, 0);
  assert.deepEqual([r.state().reason, r.out], ["error", ""]);
  rmSync(join(r.dir, "events-1.jsonl"), { recursive: true });
});

test("the app gone while it only waits for the turn: it ends, and its waiting command with it", async () => {
  const sv = await service({ status: 403 }), r = await start(sv, { wait: 60000, aliveMs: 5000 });
  // (And its command has said it runs: on a busy machine the state is written first.)
  const waiting = () => r.calls().find((c) => c.argv[0] === "api");
  assert.ok(await until(() => r.state().status === "polling" && waiting(), 15000), JSON.stringify(r.state()));
  const old = new Date(Date.now() - 60000);
  utimesSync(join(r.dir, "alive"), old, old);
  assert.equal(await r.ended, 0);
  assert.equal(r.state().reason, "app");
  const command = waiting().pid;
  assert.ok(await until(() => { try { process.kill(command, 0); return false; } catch { return true; } }), "its waiting command is still running");
});

// ---- what review11 found ----

test("a wait that fails says nothing of the turn: it stays while the turn runs", async () => {
  const sv = await service({ status: 403 }), r = await start(sv, { wait: 100, code: 1, askMs: 200 });
  const asked = () => r.calls().filter((c) => c.argv[1] === "get").length;
  assert.ok(await until(() => asked() >= 2), `${r.out} ${JSON.stringify(r.state())}`);
  assert.deepEqual([r.code, r.state().status], [null, "polling"]);
  r.says(JSON.stringify({ data: {} }));
  assert.equal(await r.ended, 0);
  assert.equal(r.state().reason, "turn");
});

test("when nothing says whether the turn runs, it is not said to be over", async () => {
  const sv = await service({ status: 403 }), r = await start(sv, { wait: 100, code: 1, askMs: 200 });
  r.says("Error: not found");
  assert.equal(await r.ended, 0, r.out);
  assert.deepEqual([r.state().status, r.state().reason], ["ended", "error"]);
});

test("after a drop the service is asked anew, and the old port is not sent the password again", async () => {
  const sv = await service(), two = await service(), r = await start(sv);
  assert.ok(await r.up(), r.out);
  r.moved(`http://127.0.0.1:${two.port}`);
  sv.drop();
  assert.ok(await until(() => two.open.size === 1), `${sv.seen.length} ${two.seen.length}`);
  assert.equal(sv.seen.filter((q) => q.url === "/api/event").length, 1);
  two.send("session.execution.succeeded", { sessionID: ME });
  assert.equal(await r.ended, 0);
  secretFree(r);
});

test("a service the owner stopped is left stopped: nothing is asked of it that would start it", async () => {
  const off = await service(), s = await start(off, { url: "stopped" });
  assert.equal(await s.ended, 0, s.out);
  assert.deepEqual([s.state().reason, s.calls().map((c) => c.argv[0])], ["service", ["service"]]);
  const sv = await service(), r = await start(sv);
  assert.ok(await r.up(), r.out);
  r.moved("stopped");
  sv.drop();
  assert.equal(await r.ended, 0);
  assert.equal(r.state().reason, "service");
  assert.ok(!r.calls().some((c) => c.argv[0] === "api"), JSON.stringify(r.calls().map((c) => c.argv)));
});

test("variables that make Node print what it sends don't reach the reader or its programs", async () => {
  const sv = await service(), r = await start(sv, { env: { NODE_DEBUG: "http,net", NODE_DEBUG_NATIVE: "http2", NODE_OPTIONS: "--no-warnings" } });
  assert.ok(await r.up(), r.out);
  sv.send("session.execution.succeeded", { sessionID: ME });
  assert.equal(await r.ended, 0);
  secretFree(r);
  assert.ok(r.calls().length && !r.calls().some((c) => c.env.NODE_DEBUG || c.env.NODE_DEBUG_NATIVE || c.env.NODE_OPTIONS));
});

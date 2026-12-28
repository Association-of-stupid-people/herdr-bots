// trash.js: a delete is written down at the press, hidden from every list, undone by taking the mark
// away, and made final later by whoever is still running.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync, rmSync, rmdirSync, renameSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { fake, reset, mod, makeBot, createContext, idle } from "./support/harness.mjs";

const Trash = await mod("bots/trash.js");
const R = await mod("bots/runs.js");
const S = await mod("bots/store.js");
const D = await mod("bots/drafts.js");

const AT = () => Date.now();
let dir;
beforeEach(() => reset());

async function scout(meta = {}) {
  dir = await makeBot("scout", meta);
  mkdirSync(join(dir, "automations"), { recursive: true });
  return bot();
}
const bot = async () => (await S.listBots())[0];
const auto = (file, data) => writeFileSync(join(dir, "automations", file), JSON.stringify({ name: file.replace(".json", ""), cron: "30 9 * * *", prompt: "Do it", enabled: true, ...data }));
const names = async (b) => (await R.listAutomations(b)).map((a) => a.file);
const stateFile = () => join(fake.home, ".herdr", "bots-state", "scout", "schedule.json");
const schedule = () => JSON.parse(readFileSync(stateFile(), "utf8"));
const writeSchedule = (s) => { mkdirSync(join(fake.home, ".herdr", "bots-state", "scout"), { recursive: true }); writeFileSync(stateFile(), JSON.stringify(s)); };

test("a deleted automation is gone from the list at once, and Undo brings the same file back", async () => {
  const b = await scout();
  auto("digest.json", { note: "mine" });
  const before = readFileSync(join(dir, "automations", "digest.json"), "utf8"), at = AT();
  await Trash.deleteAutomation(b, { file: "digest.json" }, at);
  assert.deepEqual(await names(b), []);
  assert.deepEqual((await Trash.deletedAutomations(b)).map((d) => [d.key, d.at, d.name]), [["digest.json", at, "digest"]]);
  await Trash.restoreAutomation(b, { key: "digest.json", at });
  assert.equal(readFileSync(join(dir, "automations", "digest.json"), "utf8"), before);
  assert.deepEqual(await Trash.deletedAutomations(b), []);
});

test("a re-created name is a new automation: it shows, and Undo does not go over it", async () => {
  const b = await scout();
  auto("digest.json", { prompt: "old" });
  const at = AT();
  await Trash.deleteAutomation(b, { file: "digest.json" }, at);
  auto("digest.json", { prompt: "new" });
  assert.deepEqual(await names(b), ["digest.json"]);
  await Trash.restoreAutomation(b, { key: "digest.json", at });
  assert.deepEqual((await R.listAutomations(b)).map((a) => [a.file, a.prompt]).sort(), [["digest-2.json", "old"], ["digest.json", "new"]]);
});

test("a restored automation starts counting from now: what fell due while it was deleted is not run", async () => {
  const b = await scout();
  auto("digest.json", { cron: "* * * * *" });
  const hourAgo = AT() - 3600000, at = AT();
  writeSchedule({ "digest.json": hourAgo, "other.json": hourAgo });
  await Trash.deleteAutomation(b, { file: "digest.json" }, at);
  await Trash.restoreAutomation(b, { key: "digest.json", at });
  assert.deepEqual(schedule(), { "other.json": hourAgo });
});

test("a one-time reminder whose time passed while deleted comes back switched off", async () => {
  const b = await scout();
  const at = AT() - 50000, due = new Date(AT() - 20000);
  const local = new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  auto("call.json", { cron: undefined, at: local });
  await Trash.deleteAutomation(b, { file: "call.json" }, at);
  await Trash.restoreAutomation(b, { key: "call.json", at });
  assert.equal((await R.listAutomations(b))[0].enabled, false);
});

test("a deleted automation does not run", async () => {
  const b = await scout();
  auto("digest.json", { cron: "* * * * *" });
  writeSchedule({ "digest.json": AT() - 120000 });
  await Trash.deleteAutomation(b, { file: "digest.json" }, AT());
  assert.deepEqual(await R.runDue(b), []);
  assert.equal(existsSync(join(fake.home, ".herdr", "bots-state", "scout", "run-history.jsonl")), false);
});

test("the sweep makes final only what was deleted long enough ago", async () => {
  const b = await scout();
  auto("old.json");
  auto("new.json");
  const now = AT();
  await Trash.deleteAutomation(b, { file: "old.json" }, now - Trash.KEEP - 1);
  await Trash.deleteAutomation(b, { file: "new.json" }, now - 1000);
  await Trash.sweep([b], { now });
  assert.deepEqual(readdirSync(join(dir, "automations")), [`.deleted-${now - 1000}-new.json`]);
  await assert.rejects(Trash.restoreAutomation(b, { key: "old.json", at: now - Trash.KEEP - 1 }), /time to undo it is over/);
});

const CHATS = [{ id: "c1", title: "One", session: null }, { id: "c2", title: "Two", session: null }, { id: "c3", title: "Three", session: null }];
const ids = (b) => S.chatsOf(b).map((c) => c.id);

test("a deleted chat leaves every list at once and comes back where it was", async () => {
  let b = await scout({ chats: CHATS });
  const at = AT();
  await Trash.deleteChat(b, "c2", at);
  b = await bot();
  assert.deepEqual(ids(b), ["home", "c1", "c3"]);
  assert.deepEqual(Trash.deletedChats(b).map((d) => [d.key, d.name, d.at]), [["c2", "Two", at]]);
  await Trash.restoreChat(b, { key: "c2", at });
  b = await bot();
  assert.deepEqual(ids(b), ["home", "c1", "c2", "c3"]);
  assert.deepEqual(Trash.deletedChats(b), []);
});

test("a deleted chat keeps its draft until the delete is final", async () => {
  let b = await scout({ chats: CHATS });
  const drafts = D.createDrafts({ pause: 0 });
  mkdirSync(S.stateDir(b), { recursive: true });
  writeFileSync(D.draftPath(b, "c2"), JSON.stringify({ text: "half a message", attachments: [] }));
  await Trash.deleteChat(b, "c2", AT());
  b = await bot();
  await drafts.sweep(b);
  assert.equal(existsSync(D.draftPath(b, "c2")), true);
});

test("the sweep removes a chat for good, once it is old enough", async () => {
  let b = await scout({ chats: CHATS });
  const now = AT(), gone = [];
  await Trash.deleteChat(b, "c1", now - Trash.KEEP - 1);
  await Trash.deleteChat(await bot(), "c2", now - 1000);
  await Trash.sweep([await bot()], { now, forget: async (x, chat, end) => { await end(); gone.push(chat); } });
  b = await bot();
  assert.deepEqual(gone, ["c1"]);
  assert.deepEqual(Trash.deletedChats(b).map((d) => d.key), ["c2"]);
  assert.deepEqual(ids(b), ["home", "c3"]);
});

test("a chat that can't be removed yet stays marked and is tried again", async () => {
  await scout({ chats: CHATS });
  const now = AT();
  await Trash.deleteChat(await bot(), "c1", now - Trash.KEEP - 1);
  await Trash.sweep([await bot()], { now, forget: async () => { throw Object.assign(new Error("on its way"), { busy: true }); } });
  // No Undo takes it any more, and it is still there to be finished.
  assert.deepEqual([Trash.deletedChats(await bot()), onDisk().deleted, Trash.pending()], [[], ["c1"], true]);
  await Trash.sweep([await bot()], { now });
  assert.deepEqual(onDisk(), { chats: ["c2", "c3"], deleted: [] });
});

test("the keeper sweeps for every bot, with nothing open", async () => {
  const K = await mod("bots/keeper.js");
  let b = await scout({ chats: CHATS });
  const now = AT();
  auto("old.json");
  await Trash.deleteAutomation(b, { file: "old.json" }, now - Trash.KEEP - 1);
  await Trash.deleteChat(b, "c1", now - Trash.KEEP - 1);
  b = await bot();
  const keeper = K.createKeeper({ bots: () => [b] }), cx = createContext();
  keeper.tick(cx);
  for (let i = 0; i < 6; i++) { await idle(); await Promise.all(cx.spawned); }
  assert.deepEqual(readdirSync(join(dir, "automations")), []);
  assert.deepEqual(Trash.deletedChats(await bot()), []);
});

test("saving an automation keeps the fields it does not know", async () => {
  const b = await scout();
  auto("digest.json", { note: "mine" });
  const [a] = await R.listAutomations(b);
  await R.saveAutomation(b, { ...a, enabled: false });
  const data = JSON.parse(readFileSync(join(dir, "automations", "digest.json"), "utf8"));
  assert.deepEqual([data.note, data.enabled, data.cron], ["mine", false, "30 9 * * *"]);
});

test("a run's record names its file", async () => {
  const Sched = await mod("bots/schedule.js");
  const b = await scout({ paused: true });
  auto("digest.json", { cron: "* * * * *", name: "Digest" });
  writeSchedule({ "digest.json": AT() - 120000 });
  await R.runDue(b);
  assert.deepEqual((await Sched.history(b)).map((r) => [r.name, r.file, r.outcome]), [["Digest", "digest.json", "skipped"]]);
});

test("the keeper looks again only while a delete is waiting", async () => {
  const K = await mod("bots/keeper.js");
  let b = await scout();
  auto("old.json");
  fake.terminals = [];
  let clock = AT();
  const keeper = K.createKeeper({ bots: () => [b], now: () => clock }), cx = createContext();
  const tick = async (after) => { clock += after; keeper.tick(cx); for (let i = 0; i < 6; i++) { await idle(); await Promise.all(cx.spawned); } };
  await tick(0);
  fake.log.exec.length = 0;
  await tick(60000);
  await tick(60000);
  assert.equal(fake.log.exec.length, 0, "nothing was deleted: nothing is started");
  await Trash.deleteAutomation(b, { file: "old.json" }, clock);
  await tick(30000);
  assert.equal(readdirSync(join(dir, "automations")).length, 1, "still within the time to undo it");
  await tick(Trash.KEEP);
  assert.deepEqual(readdirSync(join(dir, "automations")), []);
  fake.log.exec.length = 0;
  await tick(60000);
  assert.equal(fake.log.exec.length, 0, "and then nothing again");
});

// ---- one owner: Undo or the sweep, never both ----

const Q = await mod("bots/queue.js");
const K = await mod("bots/keeper.js");
const onDisk = () => { const m = JSON.parse(readFileSync(join(dir, "bot.json"), "utf8")); return { chats: (m.chats ?? []).map((c) => c.id), deleted: (m.deleted ?? []).map((c) => c.id) }; };
const late = /time to undo it is over|gone for good/i;

// Two copies of the mod, moved one program or file call at a time; one stopped is stopped for good.
const who = new AsyncLocalStorage();
// A stopped one does nothing more, ever: also what it starts after its round, so this stays in place.
const stopped = (work) => (who.getStore()?.dead ? new Promise(() => {}) : work());
function copies() {
  const waiting = [];
  fake.gate = (work) => {
    const it = who.getStore();
    if (!it || it.dead) return stopped(work);
    return new Promise((ok, no) => waiting.push({ it, go: () => work().then(ok, no) }));
  };
  const breathe = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };
  const start = async (fn) => {
    const it = { done: false, dead: false, ok: false, error: null };
    who.run(it, () => fn().then(() => { it.ok = true; }, (e) => { it.error = e; }).finally(() => { it.done = true; }));
    await breathe();
    return it;
  };
  const step = async (of) => {
    const at = waiting.findIndex((w) => !of || w.it === of);
    if (at < 0) return false;
    await waiting.splice(at, 1)[0].go();
    await breathe();
    return true;
  };
  const kill = (it) => { it.dead = true; for (let i = waiting.length - 1; i >= 0; i--) if (waiting[i].it === it) waiting.splice(i, 1); };
  return { waiting, start, step, kill, end: async (it) => { while (await step(it)) {} } };
}

// The programs these paths use, without starting any (Windows names them by their full paths).
function quick() {
  const named = {};
  fake.commands = new Proxy(named, { get: (all, name) => all[String(name).split("/").pop().replace(/\.exe$/, "")] });
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  const attempt = (fn) => { try { fn(); return ok(); } catch (e) { return { code: 1, stdout: "", stderr: String(e.code ?? e) }; } };
  fake.commands.mkdir = (a) => attempt(() => mkdirSync(a.at(-1), { recursive: a[0] === "-p" }));
  fake.commands.rmdir = (a) => attempt(() => rmdirSync(a.at(-1)));
  fake.commands.test = (a) => (existsSync(a.at(-1)) ? ok() : { code: 1, stdout: "", stderr: "" });
  fake.commands.rm = (a) => attempt(() => rmSync(a.at(-1), { force: true }));
  fake.commands.mv = (a) => attempt(() => renameSync(a.at(-2), a.at(-1)));
  fake.commands.sleep = fake.commands.hc = () => ok();
  const marks = (lock) => readdirSync(join(lock, "..")).filter((f) => f.startsWith(`${lock.split("/").pop()}.by-`));
  fake.commands.sh = ([, script, , ...rest]) => {
    if (script.includes('mkdir -p "$1"; find')) { mkdirSync(rest[0], { recursive: true }); return ok(); }
    // store.js `locked`: taking a lock, asking who holds one, giving one back. (None runs out here: see `unlock`.)
    if (script.includes('mkdir "$2" &&')) {
      const [locks, lock, mine] = rest;
      mkdirSync(locks, { recursive: true });
      const r = attempt(() => mkdirSync(lock));
      if (!r.code) { for (const f of marks(lock)) rmdirSync(join(locks, f)); mkdirSync(mine); }
      return r;
    }
    if (script.includes('"$1".by-*')) return existsSync(rest[0]) ? ok(marks(rest[0]).map((f) => f.split(".by-").pop()).join("\n")) : { code: 1, stdout: "", stderr: "" };
    if (script.includes('rmdir "$1" 2>/dev/null && rmdir "$2"')) return attempt(() => { rmdirSync(rest[0]); rmdirSync(rest[1]); });
    if (script.includes("stat -c")) return ok(rest.filter((d) => existsSync(d)).flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".json")).map((f) => `1 ${d}/${f}`)).join("\n"));
    if (script.includes("n=1; to=")) {
      const [mark, folder, key] = rest;
      let n = 1, name = key;
      while (existsSync(`${folder}/${name}`)) name = `${key.slice(0, -5)}-${++n}.json`;
      const r = attempt(() => renameSync(mark, `${folder}/${name}`));
      return r.code ? r : ok(name);
    }
    if (script.includes("bots-asks")) return ok();
    throw new Error(`not stood in for: ${script}`);
  };
}
// Every lock of a copy that was stopped has run out (three minutes, on the real clock).
const unlock = () => { const state = join(fake.home, ".herdr", "bots-state"); if (existsSync(state)) for (const f of readdirSync(state, { recursive: true })) if (String(f).endsWith(".lock")) rmSync(join(state, String(f)), { recursive: true, force: true }); };

async function withChat(then) {
  let b = await scout({ chats: CHATS });
  then?.();
  const drafts = D.createDrafts({ pause: 0 }), queue = Q.createQueue({ send: async () => {} });
  drafts.set(b, "c1", { text: "a long draft", attachments: [] });
  await drafts.flush({ all: true });
  await queue.add(b, "c1", "a queued message");
  return b;
}
const forgets = () => ({ forget: (b, chat, end) => K.forget(b, chat, { end, queue: Q.createQueue({ send: async () => {} }), drafts: D.createDrafts({ pause: 0 }) }) });
const kept = async (b) => ({ draft: (await D.createDrafts().load(b, "c1")).text, queued: (await Q.createQueue().list(b, "c1")).items.map((i) => i.text), gone: D.goneAt("scout/c1") > 0 });
const WHOLE = { draft: "a long draft", queued: ["a queued message"], gone: false };

test("Undo is refused, with words, once the time to undo is over", async () => {
  const b = await scout({ chats: CHATS });
  auto("old.json");
  const at = AT() - Trash.KEEP - 1;
  await Trash.deleteChat(b, "c1", at);
  await Trash.deleteAutomation(b, { file: "old.json" }, at);
  await assert.rejects(Trash.restoreChat(await bot(), { key: "c1", at }), /time to undo it is over/i);
  await assert.rejects(Trash.restoreAutomation(await bot(), { key: "old.json", at }), /time to undo it is over/i);
  assert.deepEqual(onDisk().deleted, ["c1"]);
});

test("a sweep with a list read before the Undo removes nothing: the draft and the queue stay", async () => {
  const b = await withChat();
  const at = AT();
  await Trash.deleteChat(b, "c1", at);
  const stale = await bot();
  await Trash.restoreChat(await bot(), { key: "c1", at });
  await Trash.sweep([stale], { now: at + Trash.KEEP + 1, ...forgets() });
  assert.deepEqual(onDisk(), { chats: ["c1", "c2", "c3"], deleted: [] });
  assert.deepEqual(await kept(await bot()), WHOLE);
});

test("Undo pressed while the sweep is ending the chat's agent is refused, and the chat is not half there", async () => {
  const b = await withChat();
  const at = AT();
  await Trash.deleteChat(b, "c1", at);
  fake.terminals = [{ address: "local:1", state: "live", status: "done", labels: { bot: "scout", chat: "c1" } }];
  let pressed = null;
  fake.commands.hc = async () => {
    if (!pressed) {
      pressed = Trash.restoreChat(await bot(), { key: "c1", at }).then(() => "accepted", (e) => e.message);
      await pressed;
      fake.terminals = [];
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  await Trash.sweep([await bot()], { now: at + Trash.KEEP + 1, ...forgets() });
  assert.match(await pressed, late);
  assert.deepEqual(onDisk(), { chats: ["c2", "c3"], deleted: [] });
});

test("a sweep that began before a delete neither misses it nor forgets that it waits", async () => {
  await scout({ chats: CHATS });
  const before = await bot();
  const at = AT();
  await Trash.deleteChat(await bot(), "c1", at);
  await Trash.sweep([before], { now: at + 1000 });
  assert.equal(Trash.pending(), true);
  await Trash.sweep([before], { now: at + Trash.KEEP + 1 });
  assert.deepEqual(onDisk(), { chats: ["c2", "c3"], deleted: [] });
  assert.equal(Trash.pending(), false);
  // A sweep between the press and the write.
  const run = copies(), snapshot = await bot();
  const press = await run.start(() => Trash.deleteChat(snapshot, "c2", at + 5));
  await Trash.sweep([await bot()], { now: at + 10 });
  await run.end(press);
  assert.equal(press.ok, true);
  assert.equal(Trash.pending(), true);
});

test("random: Undo and two sweeps step by step, the clock stepping, any of them stopped anywhere", async () => {
  let seed = Number(process.env.HB_SEED) || 20261225;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const seen = { restored: 0, removed: 0, refused: 0, stopped: 0 };
  for (let round = 0; round < Number(process.env.HB_ROUNDS || 100); round++) {
    reset();
    fake.gate = stopped;
    const what = rand(3) ? "chat" : "automation";
    if (what === "chat") await withChat(quick);
    else { await scout(); auto("old.json", { note: `round ${round}` }); quick(); }
    const at = AT() + round * 10 * Trash.KEEP;
    if (what === "chat") await Trash.deleteChat(await bot(), "c1", at);
    else await Trash.deleteAutomation(await bot(), { file: "old.json" }, at);
    const stale = await bot();
    let clock = at + Trash.KEEP - 3000 + rand(5000);
    const run = copies(), undos = [], all = [];
    const undo = async () => { const now = clock, it = await run.start(async () => (what === "chat" ? Trash.restoreChat(await bot(), { key: "c1", at }, now) : Trash.restoreAutomation(await bot(), { key: "old.json", at }, now))); undos.push(it); all.push(it); };
    const sweeps = async () => { const now = clock; all.push(await run.start(() => Trash.sweep([{ ...stale }], { now, ...forgets() }))); };
    let toStart = rand(2) ? [undo, sweeps, sweeps] : [sweeps, undo, sweeps];
    if (!rand(3)) toStart.push(undo);
    for (let guard = 0; guard < 2000 && (toStart.length || run.waiting.length); guard++) {
      const r = rand(100);
      if (toStart.length && (r < 8 || !run.waiting.length)) await toStart.shift()();
      else if (r < 10) { const live = all.filter((x) => !x.done && !x.dead); if (live.length) { run.kill(live[rand(live.length)]); seen.stopped++; } }
      else if (r < 16) clock += rand(2) ? rand(2500) : -rand(2500);
      else if (run.waiting.length) { const w = run.waiting[rand(run.waiting.length)]; await run.step(w.it); }
    }
    fake.gate = stopped;
    for (const it of all) if (!it.dead) assert.ok(it.done, `round ${round}: something never ended`);
    unlock();
    for (let i = 0; i < 2; i++) await Trash.sweep([await bot()], { now: at + 5 * Trash.KEEP, ...forgets() });
    const say = `round ${round} (${what}), seed ${process.env.HB_SEED ?? 20261225}`;
    const accepted = undos.some((u) => u.ok), maybe = undos.some((u) => u.ok || u.dead);
    for (const u of undos) if (u.error) { assert.match(u.error.message, late, say); seen.refused++; }
    if (what === "chat") {
      const m = onDisk(), there = m.chats.includes("c1");
      assert.deepEqual(m.deleted, [], `${say}: ${JSON.stringify(m)}`);
      if (accepted) assert.ok(there, `${say}: an accepted Undo, and the chat is gone`);
      if (there) {
        assert.ok(maybe, `${say}: back without an Undo`);
        assert.deepEqual(await kept(await bot()), WHOLE, say);
        assert.deepEqual(JSON.parse(readFileSync(join(dir, "bot.json"), "utf8")).chats[0], CHATS[0], say);
      } else assert.deepEqual({ ...(await kept(await bot())), gone: true }, { draft: "", queued: [], gone: true }, say);
      there ? seen.restored++ : seen.removed++;
    } else {
      const files = readdirSync(join(dir, "automations")), there = files.includes("old.json");
      assert.deepEqual(files.filter((f) => f.startsWith(".")), [], say);
      if (accepted) assert.ok(there, `${say}: an accepted Undo, and the file is gone`);
      if (there) assert.ok(maybe, `${say}: back without an Undo`);
      there ? seen.restored++ : seen.removed++;
    }
  }
  assert.ok(seen.restored > 10 && seen.removed > 10 && seen.refused > 10 && seen.stopped > 10, JSON.stringify(seen));
});

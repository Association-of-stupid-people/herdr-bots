// What the review of the dialogs found beneath them: a changed schedule, a paused automation saved
// again, a reminder rewritten as it starts, passwords, the wording of a schedule, a bot's Undo.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot, createContext, idle } from "./support/harness.mjs";

const C = await mod("bots/schedule.js"), R = await mod("bots/runs.js"), S = await mod("bots/store.js"), G = await mod("bots/groups.js");
const F = await mod("bots/folders.js"), T = await mod("bots/trash.js"), X = await mod("bots/secrets.js");
const K = await mod("bots/keeper.js"), N = await mod("bots/create.js");
const M = await mod("bots/mail.js"), Care = await mod("bots/care.js"), W = await mod("bots/work.js"), Q = await mod("bots/queue.js");
const Files = await mod("bots/files.js"), U = await mod("bots/unsaved.js");

const HOUR = 3600000;
const botDir = (slug) => join(fake.home, ".herdr", "bots", slug);
const stateFile = () => join(fake.home, ".herdr", "bots-state", "scout", "schedule.json");
const state = () => JSON.parse(readFileSync(stateFile(), "utf8"));
const put = (file, data) => { mkdirSync(join(botDir("scout"), "automations"), { recursive: true }); writeFileSync(join(botDir("scout"), "automations", file), JSON.stringify(data)); };
const auto = (file) => JSON.parse(readFileSync(join(botDir("scout"), "automations", file), "utf8"));
const two = (n) => String(n).padStart(2, "0");
const daily = (ms) => { const d = new Date(ms); return `${d.getMinutes()} ${d.getHours()} * * *`; };
const hm = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const ran = async (b) => (await R.runHistory(b)).filter((r) => r.outcome !== "skipped").length + JSON.parse((() => { try { return readFileSync(`${S.stateDir(b)}/runs.json`, "utf8"); } catch { return "[]"; } })()).length;
async function scout() {
  reset();
  await makeBot("scout");
  const [b] = await S.listBots();
  return b;
}
// As after a look `ago` before now: the schedule's own time is turned back.
const lookedAt = (file, ago) => { mkdirSync(join(fake.home, ".herdr", "bots-state", "scout"), { recursive: true }); writeFileSync(stateFile(), JSON.stringify({ ...(existsSync(stateFile()) ? state() : {}), [file]: Date.now() - ago })); };

test("a schedule changed in the editor never counts the time before as missed", async () => {
  const b = await scout(), now = Date.now();
  put("digest.json", { name: "Digest", prompt: "go", cron: daily(now + 3 * HOUR), enabled: true });
  lookedAt("digest.json", 20 * HOUR); // (an app of before this: nothing but the time was noted)
  const [a] = await R.listAutomations(b), form = C.formOf(a);
  form.when = { ...form.when, time: hm(now - HOUR) };
  await C.save(b, form);
  await R.runDue(b);
  assert.equal(await ran(b), 0, "the new time, already past today, is not a missed run");
  const next = C.preview(form)[0].at;
  assert.ok(next > now + 22 * HOUR, "and the editor's next run is tomorrow's");
});

test("a schedule the bot rewrites never counts the time before as missed", async () => {
  const b = await scout(), now = Date.now();
  put("digest.json", { name: "Digest", prompt: "go", cron: daily(now + 3 * HOUR), enabled: true });
  await R.runDue(b);
  lookedAt("digest.json", 20 * HOUR);
  put("digest.json", { name: "Digest", prompt: "go", cron: daily(now - HOUR), enabled: true });
  await R.runDue(b);
  assert.equal(await ran(b), 0);
});

test("a missed run of a schedule that did not change still runs, also when its words were saved again", async () => {
  const b = await scout(), now = Date.now();
  put("digest.json", { name: "Digest", prompt: "go", cron: daily(now - HOUR), enabled: true });
  await R.runDue(b);
  lookedAt("digest.json", 2 * HOUR);
  const [a] = await R.listAutomations(b), form = C.formOf(a);
  await C.save(b, { ...form, prompt: "go now" });
  await R.runDue(b);
  assert.equal(await ran(b), 1);
});

test("saving an automation keeps it paused when it was paused after the form was read", async () => {
  const b = await scout();
  put("d.json", { name: "Daily", prompt: "Read", cron: "0 9 * * *", enabled: true });
  const [a] = await R.listAutomations(b), form = C.formOf(a);
  put("d.json", { name: "Daily", prompt: "Read", cron: "0 9 * * *", enabled: false });
  await C.save(b, { ...form, prompt: "Read more" });
  assert.deepEqual([auto("d.json").enabled, auto("d.json").prompt], [false, "Read more"]);
  await C.save(b, { ...C.blank(), name: "New", prompt: "x", enabled: false });
  assert.equal(auto("new.json").enabled, false, "a new one is as the form says");
});

test("a reminder rewritten while its start fails keeps the new words", async () => {
  const b = await scout();
  put("o.json", { name: "Once", prompt: "OLD", at: "2026-01-01T09:00", enabled: true });
  let step = 0;
  fake.gate = async (run) => {
    if (step === 0 && existsSync(join(botDir("scout"), "automations", ".ran-o.json"))) {
      step = 1;
      put("o.json", { name: "Once", prompt: "NEW", at: "2030-05-01T09:00", enabled: true });
      throw new Error("boom");
    }
    return run();
  };
  try { await R.runDue(b); } finally { fake.gate = null; }
  assert.equal(step, 1, "the start did fail");
  assert.equal(auto("o.json").prompt, "NEW");
  assert.deepEqual(readdirSync(join(botDir("scout"), "automations")), ["o.json"]);
});

test("a paused bot's one-time run is said to wait, not to be skipped", () => {
  const said = (kind) => C.check({ ...C.blank(), name: "x", prompt: "y", when: { ...C.blank().when, kind, date: "2030-03-01" } }, { paused: true }).warnings.map((w) => w.text).join(" ");
  assert.match(said("once"), /waits until you resume/);
  assert.doesNotMatch(said("once"), /skipped/);
  assert.match(said("daily"), /skipped/);
});

test("passwords are hidden whole, in Vietnamese and as 'pass' too", () => {
  for (const [text, secret] of [
    ["Password: Tr0ub4dor&3", "Tr0ub4dor&3"], ["DB_PASSWORD=Tr0ub4dor&3;x", "Tr0ub4dor&3"], ["password: hunter22, then log in", "hunter22"],
    ["Mật khẩu: hunter22", "hunter22"], ["mật khẩu là Tr0ub4dor&3", "Tr0ub4dor&3"], ["mat khau: s3cr3t!x", "s3cr3t!x"], ["MẬT KHẨU = abc12345", "abc12345"],
    ["pass: Tr0ub4dor&3", "Tr0ub4dor&3"], ["pass=hunter22", "hunter22"],
  ]) {
    const out = X.hide(text);
    assert.ok(!out.includes(secret) && !out.includes(secret.slice(-3)), `${text} -> ${out}`);
    assert.match(out, /\[hidden\]/, text);
  }
  assert.equal(X.hide("password: hunter22, then log in"), "password: [hidden], then log in");
  for (const plain of ["Password: see below", "mật khẩu: xem bên dưới", "the tests pass: 12 of 12", "first pass: reading", "compass: north"]) assert.equal(X.hide(plain), plain);
});

test("one wording for a schedule, without the cron line where words will do", () => {
  const words = (cron) => C.summary(C.whenOf(cron));
  assert.equal(words("0 23 * * *"), "Every day at 11:00 PM");
  assert.equal(words("0 9 29 2 *"), "Every year on Feb 29 at 9:00 AM");
});

test("a deleted bot is gone from the list, can be undone, and is put away only afterwards", async () => {
  reset(); await makeBot("scout"); await makeBot("ann");
  let bots = await S.listBots();
  const b = bots.find((x) => x.slug === "scout");
  const made = await G.createGroup("Pair", [b, bots.find((x) => x.slug === "ann")]);
  await F.changeFolders((list) => F.fileInto([...list, { id: "f1", name: "Work", keys: [] }], "scout", "f1"));
  put("d.json", { name: "Daily", prompt: "Read", cron: daily(Date.now() - HOUR), enabled: true });
  put("o.json", { name: "Once", prompt: "Call", at: "2026-01-01T09:00", enabled: true });
  lookedAt("d.json", 2 * HOUR);

  const at = Date.now();
  await T.deleteBot(b, at);
  assert.deepEqual((await S.listBots()).map((x) => x.slug), ["ann"]);
  assert.ok(T.pending(), "the sweep will look");
  assert.deepEqual((await T.deletedBots()).map((x) => [x.key, x.at, x.name]), [["scout", at, b.name]]);
  assert.ok(existsSync(join(botDir("scout"), "bot.json")), "nothing is moved while it can be undone");

  await T.sweep(await S.listBots());
  assert.ok(existsSync(join(botDir("scout"), "bot.json")), "nor by a sweep before the time is over");

  await T.restoreBot({ key: "scout", at });
  assert.deepEqual((await S.listBots()).map((x) => x.slug).sort(), ["ann", "scout"]);
  assert.deepEqual((await G.listGroups()).map((g) => [g.id, g.members]), [[made.id, ["scout", "ann"]]]);
  assert.deepEqual((await F.readFolders())[0].keys, ["scout"]);
  assert.equal(auto("o.json").enabled, true, "a reminder that was due before the delete is as it was");
  bots = await S.listBots();
  await R.runDue(bots.find((x) => x.slug === "scout"));
  assert.equal(state()["d.json"] > at, true, "its schedules count from now");

  await T.deleteBot(bots.find((x) => x.slug === "scout"), at);
  await assert.rejects(T.restoreBot({ key: "scout", at }, at + T.KEEP), /time to undo/);
  await T.sweep(await S.listBots(), { now: at + T.KEEP });
  assert.ok(!existsSync(botDir("scout")), "then the folder is moved away");
  assert.equal(readdirSync(join(fake.home, ".herdr", "bots-removed")).filter((n) => n.startsWith("scout-")).length, 1);
  assert.deepEqual((await G.listGroups()).map((g) => g.members), [["ann"]], "and it leaves its groups");
  assert.deepEqual((await F.readFolders())[0].keys, []);
  await assert.rejects(T.restoreBot({ key: "scout", at }, at + 1), /already gone/);
});

test("the last bot deleted is still put away, and what a closed app left is once the bots are read", async () => {
  const b = await scout(), old = Date.now() - T.KEEP - 1000;
  let listed = [];
  const keeper = K.createKeeper({ me: "one", rank: 2, bots: () => listed }), cx = createContext();
  const look = async () => { keeper.tick(cx); for (let i = 0; i < 4; i++) { await idle(); await Promise.all(cx.spawned); } };
  // Left by a closed app: nothing says that a delete is waiting, and the first look has no bots yet.
  put(`.deleted-${old}-gone.json`, { name: "Gone", prompt: "go", cron: "0 8 * * *" });
  await look();
  listed = [b];
  await look();
  assert.ok(!existsSync(join(botDir("scout"), "automations", `.deleted-${old}-gone.json`)), "made final once the bots are there");
  await T.deleteBot(b, old);
  listed = []; // the only one: there is no bot left to show
  const state = join(fake.home, ".herdr", "bots-state"); // (the first copy's job is let go)
  for (const f of readdirSync(state)) if (f.startsWith("keeper-")) rmSync(join(state, f));
  const later = K.createKeeper({ me: "two", rank: 2, bots: () => listed });
  later.tick(cx);
  for (let i = 0; i < 4; i++) { await idle(); await Promise.all(cx.spawned); }
  assert.ok(!existsSync(botDir("scout")), "its folder is moved away");
});

// ---- a new bot never gets a folder that was anyone's ----

const NEW = { name: "Ann", about: "the new one", agent: "claude", mascot: "A1", color: "#b3dbf4" };
const file = (slug, name) => readFileSync(join(botDir(slug), name), "utf8");
async function ann() {
  reset();
  await N.createBot({ ...NEW, about: "the first one" }, []);
  writeFileSync(join(botDir("ann"), "MEMORY.md"), "# Memory\n\nAnn remembers.\n");
  const [b] = await S.listBots();
  return b;
}
const kept = () => ["SOUL.md", "MEMORY.md", "bot.json"].map((n) => file("ann", n));
function pack() {
  const dir = join(fake.home, "Downloads", "Ann-bot");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SOUL.md"), "# Ann\n\nfrom the package\n");
  return dir.replace(/\\/g, "/");
}

test("a new or imported bot leaves the folder of a deleted one alone, and Undo still brings it back", async () => {
  const b = await ann(), at = Date.now();
  await T.deleteBot(b, at);
  const was = kept();
  assert.equal(await N.createBot(NEW, await S.listBots()), "ann-2");
  assert.equal(await N.importPackage(pack(), await S.listBots()), "ann-2-2", "named Ann 2, after its folder");
  assert.deepEqual(kept(), was, "the deleted bot's soul, memory and bot.json are as they were, but for the mark");
  const back = await T.restoreBot({ key: "ann", at });
  assert.equal(back, "Ann 3", "its name was taken meanwhile, twice");
  assert.deepEqual((await S.listBots()).map((x) => [x.slug, x.name]).sort(), [["ann", "Ann 3"], ["ann-2", "Ann"], ["ann-2-2", "Ann 2"]]);
  assert.match(file("ann", "SOUL.md"), /the first one/);
});

test("two windows making a bot of one name get two folders", async () => {
  reset();
  const made = await Promise.all([N.createBot({ ...NEW, about: "left" }, []), N.createBot({ ...NEW, about: "right" }, [])]);
  assert.deepEqual([...made].sort(), ["ann", "ann-2"]);
  assert.deepEqual(made.map((slug) => file(slug, "SOUL.md").includes(slug === made[0] ? "left" : "right")), [true, true]);
});

test("a folder that is there for any reason, or was a bot's before, is never a new bot's", async () => {
  reset();
  mkdirSync(botDir("ann"), { recursive: true });
  writeFileSync(join(botDir("ann"), "SOUL.md"), "half made\n"); // no bot.json
  assert.equal(await N.createBot(NEW, []), "ann-2");
  assert.equal(file("ann", "SOUL.md"), "half made\n");
  assert.ok(!existsSync(join(botDir("ann"), "bot.json")));
  // Put away for good: its run state and its old chats go by the folder's name.
  const gone = (await S.listBots())[0];
  await S.removeBot(gone);
  assert.ok(!existsSync(botDir("ann-2")));
  mkdirSync(join(fake.home, ".herdr", "bots-state", "ann-3"), { recursive: true });
  assert.equal(await N.createBot(NEW, []), "ann-4", "ann-2 is in bots-removed, ann-3 has state left");
  assert.ok(!existsSync(botDir("ann-2")) && !existsSync(botDir("ann-3")), "and nothing is left of the tries");
});

// ---- nothing goes out for a deleted bot ----

const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const stateOf = (slug, name) => join(fake.home, ".herdr", "bots-state", slug, name);
const lines = (path) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []);
const write = (path, data) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data)); };
/** What hc was asked to start or type into, for the bot `slug`. */
function hcFor(slug) {
  const asked = [];
  fake.commands.hc = (args) => { asked.push(args); return { code: 0, stdout: '{"address":"t9"}', stderr: "" }; };
  return () => asked.filter((a) => (a[0] === "run" && a.includes(`bot=${slug}`)) || (a[0] === "send" && a.includes("t1")));
}

test("nothing goes out for a deleted bot, and after Undo its one-time automation is still to run", async () => {
  await scout();
  await makeBot("ann");
  const [first] = await G.createGroup("Room", (await S.listBots()).sort((a) => (a.slug === "scout" ? -1 : 1))).then(async (g) => [g]);
  const was = (await S.listBots()).find((x) => x.slug === "scout"), ann = (await S.listBots()).find((x) => x.slug === "ann");
  const once = { name: "Once", prompt: "Call", at: "2026-01-01T09:00", enabled: true };
  put("o.json", once);
  put("d.json", { name: "Daily", prompt: "go", cron: daily(Date.now() - 60000), enabled: true });
  lookedAt("d.json", 3 * 60000);
  const q = Q.createQueue({ seen: async () => 0 });
  await q.add(was, "home", "queued before");
  fake.terminals = [{ address: "t1", state: "live", status: "idle", labels: { bot: "scout", chat: "home" } }];
  const out = hcFor("scout"), at = Date.now();
  await T.deleteBot(was, at);
  // Every caller below holds the bot as it was listed before the delete.
  await R.runDue(was);
  assert.deepEqual(auto("o.json"), once, "the reminder is as it was");
  await assert.rejects(S.send(was, "hello"), /deleted/);
  await assert.rejects(R.runAutomation(was, (await R.listAutomations(was)).find((a) => a.file === "d.json")), /deleted/);
  assert.equal(await M.mail(was, "for later"), "held");
  await M.flush(was);
  await q.pump(was, "home", { status: null });
  assert.deepEqual(json(stateOf("scout", "queue-home.json")).items.map((i) => [i.text, i.state]), [["queued before", "waiting"]]);
  write(join(botDir("scout"), "outbox", "1.json"), { to: "Ann", subject: "s", body: "from the deleted one" });
  await M.deliverOutbox(was, [was, ann]);
  assert.ok(existsSync(join(botDir("scout"), "outbox", "1.json")), "its outbox waits");
  write(join(fake.home, ".herdr", "bots", "ann", "outbox", "2.json"), { to: "Scout", body: "to the deleted one" });
  await M.deliverOutbox(ann, [was, ann]);
  assert.match(lines(stateOf("ann", "mail-queue.jsonl")).join() + fake.log.exec.filter((e) => e.args[0] === "run").map((e) => e.args.join(" ")).join(), /no bot named/i, "it comes back to the sender");
  await Care.checkBacks(was, [{ n: 1, title: "Old", status: "waiting", waiting_on: "x", mtime: Date.now() - 5 * 86400000 }], []);
  assert.ok(!existsSync(stateOf("scout", "waiting.json")), "no check-back");
  write(join(botDir("scout"), "workers", "1.json"), { n: 1, title: "W", task: "t", status: "requested" });
  await W.tickWorkers(was, []);
  assert.equal(json(join(botDir("scout"), "workers", "1.json")).status, "requested");
  await G.post(first, "@Scout hello", [was, ann]);
  assert.deepEqual(out(), [], "nothing was started or typed for it");
  // Undone: what waited goes.
  await T.restoreBot({ key: "scout", at });
  const back = (await S.listBots()).find((x) => x.slug === "scout");
  assert.deepEqual(auto("o.json"), once);
  fake.terminals = [];
  await R.runDue(back);
  assert.ok(out().length > 0, "the reminder runs");
  assert.ok(!existsSync(join(botDir("scout"), "automations", "o.json")));
});

test("a folder brought back by hand is a living bot, also one that still has the mark in it", async () => {
  const b = await scout(), at = Date.now(), removed = join(fake.home, ".herdr", "bots-removed");
  await T.deleteBot(b, at);
  await T.sweep(await S.listBots(), { now: at + T.KEEP });
  const kept = join(removed, readdirSync(removed).find((n) => n.startsWith("scout-")));
  assert.equal(json(join(kept, "bot.json")).deletedAt, undefined, "the mark is taken out of the kept folder");
  renameSync(kept, botDir("scout"));
  assert.deepEqual((await S.listBots()).map((x) => x.slug), ["scout"]);
  // One moved before that was so.
  writeFileSync(join(botDir("scout"), "bot.json"), JSON.stringify({ ...json(join(botDir("scout"), "bot.json")), deletedAt: at }));
  assert.deepEqual((await S.listBots()).map((x) => x.slug), ["scout"]);
  assert.equal(await S.isDeleted((await S.listBots())[0]), false);
  await T.sweep(await S.listBots(), { now: at + 10 * T.KEEP });
  assert.ok(existsSync(join(botDir("scout"), "bot.json")), "and no sweep takes it away again");
});

test("an Undo while the sweep has begun brings everything back or nothing", async () => {
  for (const wait of [0, 50, 100, 150, 250, 350, 500, 700]) {
    const b = await scout();
    await makeBot("ann");
    await G.createGroup("Pair", await S.listBots());
    const at = Date.now();
    await T.deleteBot((await S.listBots()).find((x) => x.slug === "scout") ?? b, at);
    const swept = T.sweep(await S.listBots(), { now: at + T.KEEP });
    await new Promise((r) => setTimeout(r, wait));
    const undone = await T.restoreBot({ key: "scout", at }, at + 1).then(() => true, () => false);
    await swept;
    const there = existsSync(join(botDir("scout"), "bot.json")), members = (await G.listGroups())[0].members.slice().sort();
    assert.deepEqual([there, members], undone ? [true, ["ann", "scout"]] : [false, ["ann"]], `after ${wait} ms`);
  }
});

// ---- words kept for a bot that is put away ----

test("words kept for a bot go with it, and are never another bot's of the same name", async () => {
  const b = await scout();
  await Files.keepFile(b, "soul", "mine", "disk");
  U.keepWords("auto:scout:d.json", { form: 1 }, null, b.created);
  assert.deepEqual(await Files.keptFile(b, "soul", "disk"), { text: "mine", disk: "disk" });
  const other = { ...b, created: "2027-01-01T00:00:00" }; // a folder of that name, made by hand since
  assert.equal(await Files.keptFile(other, "soul", "disk"), null);
  assert.equal(U.kept("auto:scout:d.json", other.created), null);
  assert.deepEqual(U.kept("auto:scout:d.json", b.created), { form: 1 });
  await S.removeBot(b);
  assert.ok(!existsSync(stateOf("scout", "unsaved")), "nothing of the words is left");
  assert.equal(U.kept("auto:scout:d.json", b.created), null);
  assert.ok(!Object.keys(fake.shared.get("bots.unsaved") ?? {}).some((k) => k.includes("scout")));
});

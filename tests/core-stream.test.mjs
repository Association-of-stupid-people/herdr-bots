// A reply while it is being written (stream.js): how Claude is started, what its hooks leave on disk
// and for how long, and when the saved message takes the partial's place. The hooks are run from the
// settings the mod writes, as Claude Code runs them.
import { split } from "./support/parts.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fake, idle, mod, makeBot } from "./support/harness.mjs";

const test = split(4); // in parts side by side

const T = await mod("bots/stream.js"), S = await mod("bots/store.js"), W = await mod("bots/win.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
const say = (path, version) => { fake.commands[path] = () => ({ code: 0, stdout: `${version} (Claude Code)\n`, stderr: "" }); return path; };
let count = 0;
const claude = (version = "2.1.358") => say(`/c/claude-${++count}`, version);
const bot = async (slug, meta = {}) => { const home = await makeBot(slug, { first: false, ...meta }); return { slug, home: home.replace(/\\/g, "/"), name: slug, ...meta }; };

/** Starts a chat as the mod does, and gives the hooks Claude Code would run for it. */
async function started(b, chat = "home") {
  const argv = await T.launchArgs(b, chat, [claude(), "--", "hi"]);
  assert.ok(argv.includes("--settings"), `${b.slug}/${chat} was not started with the hooks`);
  const file = argv[argv.indexOf("--settings") + 1];
  const settings = JSON.parse(readFileSync(file, "utf8"));
  return { argv, file, settings, show: settings.hooks.MessageDisplay.at(-1).hooks[0], stop: settings.hooks.Stop.at(-1).hooks[0] };
}

// The hooks have no PATH that has their tools, as Claude Code on Windows may run them.
const env = { ...process.env, PATH: W.IS_WINDOWS ? "C:\\Windows\\System32" : "/nowhere" };
delete env.Path;
/** Runs a hook. */
function run(hook, input) {
  const r = spawnSync(hook.command, hook.args, { input, env, encoding: "utf8" });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""], String(r.error));
}
/** The same, while others run. */
const running = (hook, input) => new Promise((done, failed) => {
  const child = spawn(hook.command, hook.args, { env });
  let said = "";
  child.stdout.on("data", (d) => { said += d; });
  child.stderr.on("data", (d) => { said += d; });
  child.on("error", failed);
  child.on("close", (code) => (code === 0 && !said ? done() : failed(new Error(`hook said ${code} ${said}`))));
  child.stdin.end(input);
});

// A session file. `talk`: [prompt, ...uuids of the replies to it].
let sessions = 0;
function session(...talk) {
  const path = join(fake.home, `session-${++sessions}.jsonl`);
  const lines = talk.flatMap(([prompt, ...replies]) => [{ parentUuid: null, type: "user", uuid: `u-${prompt}`, promptId: prompt },
    ...replies.map((uuid) => ({ parentUuid: `u-${prompt}`, type: "assistant", message: { content: [] }, uuid }))]);
  writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  return path;
}
// What Claude Code gives its hooks.
const shown = (path, prompt, message, index, delta, final = false, more = {}) => JSON.stringify({ session_id: "s", transcript_path: path, cwd: "/c", prompt_id: prompt, ...more, hook_event_name: "MessageDisplay", turn_id: `t-${prompt}`, message_id: message, index, final, delta });
const stopped = (path, prompt) => JSON.stringify({ session_id: "s", transcript_path: path, cwd: "/c", prompt_id: prompt, hook_event_name: "Stop", stop_hook_active: false });

const saved = (uuid, text, kind = "text") => ({ id: `${uuid}-0`, kind, text, at: 1 });
const busy = { busy: true };
/** A poll as the view makes it, and what it then draws after `items`. */
const drawn = async (b, chat, items, how = busy) => { await T.poll(b, chat, items, how); return T.partial(b, chat, items).map((m) => m.text); };
/** The folder a bot's replies are written under, and the text of every batch file in it. */
const streams = (b) => dirname(T.filesOf(b, "home").dir);
const batches = (b) => (!existsSync(streams(b)) ? [] : readdirSync(streams(b), { recursive: true }).filter((f) => /\.\d+$/.test(f)).map((f) => join(streams(b), f)));
const onDisk = (b) => batches(b).map(read).join("");
const aged = (path, minutes = 60) => utimesSync(path, new Date(Date.now() - minutes * 60000), new Date(Date.now() - minutes * 60000));
/** Lets Date.now be moved on. */
const clock = (t) => { const real = Date.now; let on = 0; t.mock.method(Date, "now", () => real() + on); return (ms) => { on += ms; }; };
/** A look at an idle chat, and another once it has been idle a while. */
const rested = async (b, chat, items, pass) => { await T.poll(b, chat, items, {}); pass(6000); return drawn(b, chat, items, {}); };

// ---- first: nothing has swept yet ----

test("at the app's start, and every ten minutes after, the text of a chat gone quiet goes; a running turn's stays", async (t) => {
  const quiet = await bot("abe"), live = await bot("amy");
  const one = await started(quiet), two = await started(live);
  run(one.show, shown("/s.jsonl", "p", "m", 0, "quiet words\n"));
  run(two.show, shown("/s.jsonl", "p", "m", 0, "early words\n"));
  run(two.show, shown("/s.jsonl", "p", "m", 1, "late words\n"));
  // The quiet chat's last batch was an hour ago; the other's first was, and its last is just now.
  const first = join(T.filesOf(live, "home").dir, "p.0"), head = join(T.filesOf(quiet, "home").dir, "head");
  for (const f of [...batches(quiet), head, first]) aged(f);
  const other = join(S.stateDir(quiet), "mail-queue.jsonl");
  mkdirSync(dirname(other), { recursive: true });
  writeFileSync(other, "private words\n");
  aged(other);
  const pass = clock(t);
  const swept = async () => { pass(11 * 60000); await S.listBots(); await idle(); };
  await swept();
  assert.equal(/quiet words/.test(onDisk(quiet)), false);
  assert.match(onDisk(live), /early words[\s\S]*late words/);
  assert.equal(read(other), "private words\n");
  // Left while the app runs: a later sweep takes it.
  run(one.show, shown("/s.jsonl", "q", "m2", 0, "quiet words\n"));
  for (const f of [...batches(quiet), head]) aged(f);
  await S.listBots();
  await idle();
  assert.match(onDisk(quiet), /quiet words/); // not yet ten minutes since the last one
  await swept();
  assert.equal(/quiet words/.test(onDisk(quiet)), false);
  // A clock set back a day does not put the next sweep off until it has caught up.
  run(one.show, shown("/s.jsonl", "r", "m3", 0, "quiet words\n"));
  for (const f of [...batches(quiet), head]) aged(f);
  pass(-86400000);
  await S.listBots();
  await idle();
  assert.equal(/quiet words/.test(onDisk(quiet)), false);
});

// ---- starting ----

test("a new enough Claude is started with the hooks, in the mod's own file, before the prompt", async () => {
  const b = await bot("ada"), path = claude();
  const argv = await T.launchArgs(b, "home", [path, "--model", "haiku", "--", "--settings is a word of the message"]);
  assert.deepEqual(argv.slice(0, 4), [path, "--model", "haiku", "--settings"]);
  assert.deepEqual(argv.slice(5), ["--", "--settings is a word of the message"]);
  const settings = JSON.parse(readFileSync(argv[4], "utf8"));
  assert.deepEqual(Object.keys(settings), ["hooks"]);
  const show = settings.hooks.MessageDisplay[0].hooks[0], stop = settings.hooks.Stop[0].hooks[0];
  assert.match(show.command, /\/(da)?sh(\.exe)?$/);
  assert.deepEqual([show.async, stop.async], [undefined, true]); // else the spinner names the Stop hook
  assert.deepEqual(readdirSync(T.filesOf(b, "home").dir), ["settings.json"]);
});

test("an older Claude, an unknown one and a broken settings file leave the command as it was", async () => {
  const b = await bot("bea");
  for (const version of ["2.1.151", "nothing"]) {
    const argv = [claude(version), "--model", "haiku", "--", "hi"];
    assert.deepEqual(await T.launchArgs(b, "home", argv), argv);
  }
  const argv = [claude("2.1.152"), "--settings", "{not json", "--", "hi"];
  assert.deepEqual(await T.launchArgs(b, "home", argv), argv);
});

test("a --settings already there is joined with ours: only one is read", async () => {
  const b = await bot("cid"), path = claude();
  const theirs = { model: "haiku", permissions: { deny: ["Bash(rm:*)"] }, hooks: { MessageDisplay: [{ hooks: [{ type: "command", command: "theirs" }] }], PreToolUse: [] } };
  writeFileSync(join(b.home, "own.json"), JSON.stringify(theirs));
  for (const given of [["--settings", JSON.stringify(theirs)], ["--settings", "own.json"], [`--settings=${b.home}/own.json`]]) {
    const argv = await T.launchArgs(b, "home", [path, ...given, "--model", "x"]);
    assert.equal(argv.filter((a) => a.startsWith("--settings")).length, 1, argv.join(" "));
    assert.deepEqual(argv.slice(1, 3), ["--model", "x"]);
    const settings = JSON.parse(readFileSync(argv[4], "utf8"));
    assert.deepEqual([settings.model, settings.permissions, settings.hooks.PreToolUse], ["haiku", theirs.permissions, []]);
    assert.equal(settings.hooks.MessageDisplay[0].hooks[0].command, "theirs");
    assert.equal(settings.hooks.MessageDisplay.length, 2);
  }
  assert.equal(read(join(b.home, "own.json")), JSON.stringify(theirs)); // theirs is never written
});

test("a chat started by a message is started with the hooks", async () => {
  const b = await bot("sol"), path = await S.resolve("claude"), runs = [];
  say(path, "2.1.358");
  fake.commands.hc = (args) => {
    if (args[0] === "run") { runs.push(args); fake.terminals = [{ address: "t1", state: "live", status: "working", labels: { bot: "sol", chat: "home" } }]; }
    return { code: 0, stdout: JSON.stringify({ address: "t1" }), stderr: "" };
  };
  const made = (await S.listBots()).find((x) => x.slug === "sol");
  await S.send(made, "hello");
  assert.equal(runs.length, 1);
  assert.equal(runs[0][runs[0].indexOf("--settings") + 1], T.filesOf(made, "home").settings);
  delete fake.commands.hc;
  fake.terminals = [];
});

// ---- the hooks ----

test("each batch is a file of its own, byte for byte, and the hook says nothing", async () => {
  const b = await bot("dot"), { show } = await started(b), dir = T.filesOf(b, "home").dir;
  const odd = 'é "q" \\ % $HOME `x` "agent_id":"no" "prompt_id":"no" "turn_id":"no"\n';
  await T.poll(b, "home", [], busy);
  run(show, shown("/s.jsonl", "p-1", "m", 0, odd));
  run(show, `${shown("/s.jsonl", "p-1", "m", 1, "two\n", true)}\n`);
  run(show, shown("/s.jsonl", "p-1", "sub", 0, "a helper's words\n", false, { agent_id: "x1" }));
  run(show, shown("/s.jsonl", "../../up", "m", 0, "not a name\n"));
  assert.deepEqual(readdirSync(dir).sort(), ["head", "p-1.0", "p-1.1", "settings.json"]);
  assert.equal(JSON.parse(read(join(dir, "p-1.0"))).delta, odd);
  assert.equal(JSON.parse(read(join(dir, "p-1.1"))).final, true);
  if (!W.IS_WINDOWS) assert.equal(statSync(join(dir, "p-1.0")).mode & 0o077, 0);
  assert.deepEqual(await drawn(b, "home", []), [`${odd}two`]);
  // A chat that was removed gets nothing back.
  await T.clear(b, "home");
  run(show, shown("/s.jsonl", "p-1", "m", 2, "late\n"));
  assert.equal(existsSync(dir), false);
});

test("hooks run at once, as Claude Code runs them: no batch is lost or broken", async () => {
  const b = await bot("eli"), { show } = await started(b);
  for (let round = 0; round < 20; round++) {
    const many = round % 5 === 4 ? 8 : 3, prompt = `p-${round}`;
    const parts = Array.from({ length: many }, (_, i) => `${`${round}.${i} `.repeat(round % 2 ? 4000 : 20)}end\n`);
    await Promise.all(parts.map((delta, i) => running(show, shown("/s.jsonl", prompt, `m-${round}`, i, delta))));
    await T.poll(b, "home", [], busy);
    const mine = T.partial(b, "home", []).find((m) => m.id === `m-${round}`);
    assert.equal(mine?.text, parts.join("").trimEnd(), `round ${round}, ${many} at once`);
  }
});

test("a Stop hook leaves the next turn, begun meanwhile, its batches", async () => {
  const b = await bot("fin"), { show, stop } = await started(b), at = session(["p-1", "a1"], ["p-2"]);
  run(show, shown(at, "p-1", "m1", 0, "The first answer.\n", true));
  // It may start long after its turn: the queued one has written by the time it looks at anything.
  const ending = running({ ...stop, args: [stop.args[0], `PATH=/usr/bin:/bin:$PATH sleep 4\n${stop.args[1]}`, ...stop.args.slice(2)] }, stopped(at, "p-1"));
  run(show, shown(at, "p-2", "m2", 0, "The queued one.\n"));
  run(show, shown(at, "p-2", "m2", 1, "It goes on.\n"));
  await ending;
  assert.equal(onDisk(b).includes("first answer"), false);
  assert.deepEqual(await drawn(b, "home", [saved("a1", "The first answer.")]), ["The queued one.\nIt goes on."]);
  await running(stop, stopped(at, "p-2"));
  assert.equal(/answer|queued|goes on/.test(onDisk(b)), false);
  run(show, shown(at, "p-3", "m3", 0, "Third.\n"));
  await running(stop, stopped(at, "p-3"));
  assert.deepEqual(readdirSync(T.filesOf(b, "home").dir).sort(), ["head", "p-3.0", "settings.json"]); // older turns' files are gone
});

test("Stop hooks that run late, with follow-ups queued, take only their own turns' text", async () => {
  const b = await bot("gus"), { show, stop } = await started(b), at = session(["p-1", "a1"], ["p-2", "a2"], ["p-3"]);
  const before = [saved("a1", "The first answer."), saved("a2", "The second answer.")];
  run(show, shown(at, "p-1", "m1", 0, "The first answer.\n", true));
  run(show, shown(at, "p-2", "m2", 0, "The second answer.\n", true));
  run(show, shown(at, "p-3", "m3", 0, "The third, on its way.\n"));
  for (const prompt of ["p-2", "p-1"]) {
    await running(stop, stopped(at, prompt));
    assert.deepEqual(await drawn(b, "home", before), ["The third, on its way."], `after the Stop of ${prompt}`);
    assert.equal(/first|second/.test(onDisk(b)), false);
  }
});

// ---- what is left on disk ----

test("a hook leaves nothing running behind it", async () => {
  // Nothing is put in the background (a lone command there takes the shell's place, under its own name).
  for (const script of [T.HOOK, T.STOP]) assert.doesNotMatch(script, /(?<![&>])&(?![&0-9])/);
  const b = await bot(`zed-${process.pid}-left`), { show } = await started(b);
  run(show, shown("/s.jsonl", "p-1", "m", 0, "words\n"));
  run(show, shown("/s.jsonl", "p-2", "m", 0, "words\n"));
  await sleep(500);
  const listed = W.IS_WINDOWS
    ? spawnSync("powershell.exe", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process | Where-Object { $_.Name -ne 'powershell.exe' -and $_.CommandLine -like '*${b.slug}*' } | ForEach-Object { $_.Name }`], { encoding: "utf8" })
    : spawnSync("ps", ["-eo", "args"], { encoding: "utf8" });
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(listed.stdout.split("\n").map((l) => l.trim()).filter((l) => l && (W.IS_WINDOWS || l.includes(b.slug))), []);
});

test("a chat's next start, and a look at a chat idle for a while, leave no text", async (t) => {
  const b = await bot("hew"), { show } = await started(b), at = session(["p-1", "a1"]), pass = clock(t);
  run(show, shown(at, "p-1", "m", 0, "words cut off\n"));
  await T.launchArgs(b, "home", [claude()]);
  assert.equal(onDisk(b), "");
  run(show, shown(at, "p-1", "m", 0, "words cut off\n"));
  assert.deepEqual(await drawn(b, "home", []), ["words cut off"]);
  await rested(b, "home", [saved("a1", "words cut off, and more")], pass);
  assert.equal(/words/.test(onDisk(b)), false);
});

test("one look that finds the chat idle drops nothing for good", async (t) => {
  const b = await bot("ida"), { show } = await started(b), at = session(["p-1", "a1"]), pass = clock(t);
  run(show, shown(at, "p-1", "m", 0, "one\n"));
  assert.deepEqual(await drawn(b, "home", []), ["one"]);
  pass(6000); // a long pause between batches, and the status flickers
  assert.deepEqual(await drawn(b, "home", [], {}), ["one"]);
  run(show, shown(at, "p-1", "m", 1, "two\n"));
  assert.deepEqual(await drawn(b, "home", []), ["one\ntwo"]);
  // Also one that may be saved already: a repeat of what the turn said before.
  const items = [saved("a1", "Checking.")];
  run(show, shown(at, "p-1", "m2", 0, "Checking.\n"));
  await T.poll(b, "home", items, busy);
  pass(6000);
  await T.poll(b, "home", items, {});
  assert.match(onDisk(b), /Checking/);
  run(show, shown(at, "p-1", "m2", 1, "All good.\n"));
  assert.deepEqual((await drawn(b, "home", items)).filter((x) => x.startsWith("Checking")), ["Checking.\nAll good."]);
});

test("a write that fails leaves one file at most, not one for every number", async () => {
  const b = await bot("jed"), { show } = await started(b);
  const broken = { command: show.command, args: [show.args[0], `printf() { return 1; }\n${show.args[1]}`, ...show.args.slice(2)] };
  run(broken, shown("/s.jsonl", "p-1", "m", 0, "words\n"));
  assert.ok(batches(b).length <= 1, `${batches(b).length} files`);
});

test("the hooks do the same under dash", async (t) => {
  const b = await bot("kay"), { show, stop } = await started(b);
  const dash = W.IS_WINDOWS ? show.command.replace(/sh\.exe$/i, "dash.exe") : "/bin/dash";
  if (!existsSync(dash)) return t.skip("no dash here");
  await T.poll(b, "home", [], busy);
  run({ ...show, command: dash }, shown("/s.jsonl", "p-1", "m", 0, "é \"q\"\n"));
  run({ ...show, command: dash }, shown("/s.jsonl", "p-1", "m", 1, "two\n", true));
  assert.deepEqual(await drawn(b, "home", []), ['é "q"\ntwo']);
  await running({ ...stop, command: dash }, stopped("/s.jsonl", "p-1"));
  assert.equal(onDisk(b), "x\nx\n");
});

test("closing, removing and beginning a chat again, leaving a room and removing the bot remove its text", async () => {
  await bot("ivo", { session: "s0", chats: [{ id: "c1", title: "one", session: "s1" }, { id: "c2", title: "two", session: "s2" }], rooms: [{ id: "g-1", title: "room", session: "s3" }] });
  const b = (await S.listBots()).find((x) => x.slug === "ivo");
  for (const chat of ["home", "c1", "c2", "g-1", "c9"]) {
    const { show } = await started(b, chat);
    run(show, shown("/s.jsonl", "p-1", "m", 0, `words of ${chat}\n`));
  }
  const left = () => ["home", "c1", "c2", "g-1", "c9"].filter((chat) => { const f = T.filesOf(b, chat); return existsSync(f.dir) || existsSync(f.settings); });
  await S.closeChat(b, "c1");
  assert.deepEqual(left(), ["home", "c2", "g-1", "c9"]);
  await S.removeChat(b, "c2");
  assert.deepEqual(left(), ["home", "g-1", "c9"]);
  await S.leaveRoom(b, "g-1");
  assert.deepEqual(left(), ["home", "c9"]);
  await S.newChat(b, "home");
  assert.deepEqual(left(), ["c9"]);
  await S.removeBot(b);
  assert.deepEqual(left(), []);
});

test("a home with a quote or brackets in it works like any other", async () => {
  const was = fake.home;
  fake.home = join(was, "O'Brien[1]{a}");
  try {
    mkdirSync(fake.home, { recursive: true });
    const b = await bot("jo"), { show, stop } = await started(b), at = session(["p-1", "a1"], ["p-2", "a2"]);
    run(show, shown(at, "p-2", "m", 0, "Hello.\n"));
    assert.deepEqual(await drawn(b, "home", [saved("a1", "Hello. Again.")]), ["Hello."]); // the session file was read
    await running(stop, stopped(at, "p-2"));
    assert.equal(onDisk(b).includes("Hello"), false);
    await T.clear(b, "home");
    assert.equal(existsSync(T.filesOf(b, "home").dir), false);
  } finally { fake.home = was; }
});

test("a reply cut short leaves no text once the next one is written, or the next turn ends", async () => {
  const b = await bot("lea"), { show, stop } = await started(b);
  // Esc: no Stop runs. The next turn begins to write.
  run(show, shown("/s.jsonl", "p-1", "m1", 0, "cut words\n"));
  run(show, shown("/s.jsonl", "p-2", "m2", 0, "next words\n"));
  assert.equal(onDisk(b).includes("cut words"), false);
  run(show, shown("/s.jsonl", "p-2", "m2", 1, "more words\n"));
  assert.match(onDisk(b), /next words[\s\S]*more words/); // its own stay
  // Cut too, and the turn after it says nothing: its end can't tell that these words are older than
  // its own, and takes none. They are not drawn once that turn has answered, and the next one's first
  // batch takes them.
  await running(stop, stopped("/s.jsonl", "p-3"));
  assert.match(onDisk(b), /next words/);
  const at = session(["p-2"], ["p-3", "a3"]);
  const after = [{ id: "u2", kind: "user", text: "two", prompt: "p-2", at: 1 }, { id: "i", kind: "note", text: "Interrupted", at: 2 }, { id: "u3", kind: "user", text: "three", prompt: "p-3", at: 3 }, saved("a3", "Done.")];
  run(show, shown(at, "p-2", "m2", 2, "even more\n"));
  assert.deepEqual(await drawn(b, "home", after), []);
  run(show, shown(at, "p-4", "m4", 0, "fourth\n"));
  assert.equal(/words|more/.test(onDisk(b)), false);
});

// ---- what is drawn ----

test("the partial grows by whole batches in order and the saved message takes its place, never both", async () => {
  const b = await bot("eve"), { show } = await started(b), at = session(["p1", "a1"]);
  const empty = await T.poll(b, "home", [], busy);
  run(show, shown(at, "p1", "m", 0, "one\n"));
  const first = await T.poll(b, "home", [], busy);
  assert.notEqual(first, empty);
  assert.deepEqual(T.partial(b, "home", []).map(({ id, text, done, asked, before }) => ({ id, text, done, asked, before })), [{ id: "m", text: "one", done: false, asked: false, before: null }]);
  assert.equal(await T.poll(b, "home", [], busy), first);
  // A batch still being written is waited for, and what follows it is read meanwhile.
  const second = join(T.filesOf(b, "home").dir, "p1.1");
  writeFileSync(second, "");
  run(show, shown(at, "p1", "m", 2, "three", true));
  assert.deepEqual(await drawn(b, "home", []), ["one"]);
  writeFileSync(second, `${shown(at, "p1", "m", 1, "two\n")}\n`);
  assert.deepEqual(await drawn(b, "home", []), ["one\ntwo\nthree"]);
  const items = [saved("a1", "one\ntwo\nthree")];
  const gone = await T.poll(b, "home", items, busy);
  assert.notEqual(gone, first);
  assert.deepEqual(T.partial(b, "home", items), []);
  assert.equal(await T.poll(b, "home", items), gone);
});

test("items drawn with the saved reply show no partial, poll or no poll", async () => {
  const b = await bot("mia"), { show } = await started(b), at = session(["p1", "a1"]);
  run(show, shown(at, "p1", "m", 0, "Here it is.\n"));
  assert.deepEqual(await drawn(b, "home", []), ["Here it is."]);
  assert.deepEqual(T.partial(b, "home", [saved("a1", "Here it is.")]), []);
});

test("a hook that writes after the reply was saved and read never doubles it", async () => {
  const b = await bot("ned"), { show } = await started(b), at = session(["p1", "a1"]), items = [saved("a1", "Sure.")];
  await T.poll(b, "home", items, busy);
  run(show, shown(at, "p1", "m", 0, "Sure.", true));
  assert.deepEqual(await drawn(b, "home", items), []);
});

test("a reply that repeats an older turn's words is still shown", async () => {
  const b = await bot("ola"), { show } = await started(b), at = session(["p1", "a1"], ["p2", "a2"]);
  const old = [saved("a1", "Done. The tests pass.")];
  run(show, shown(at, "p2", "m", 0, "Done.\n"));
  assert.deepEqual(await drawn(b, "home", []), ["Done."]); // the chat just opened: nothing read yet
  assert.deepEqual(await drawn(b, "home", old), ["Done."]);
  run(show, shown(at, "p2", "m", 1, "Now the docs.", true));
  assert.deepEqual(await drawn(b, "home", old), ["Done.\nNow the docs."]);
  assert.deepEqual(await drawn(b, "home", [...old, saved("a2", "Done.\nNow the docs.")]), []);
  // Looked at once, then away while a turn went by: its reply starts like the one being written.
  const c = await bot("oto"), other = await started(c), at2 = session(["p1", "b1"], ["p2", "b2"]);
  await T.poll(c, "home", [], busy);
  run(other.show, shown(at2, "p2", "m", 0, "Let me check.\n"));
  assert.deepEqual(await drawn(c, "home", [saved("b1", "Let me check.\nIt is fine.")]), ["Let me check."]);
});

test("what may be saved already is not shown: a repeat within the turn, several blocks, a limit line, no session file", async () => {
  const b = await bot("pia"), { show } = await started(b), at = session(["p1", "a1", "a2", "a3", "a4", "a5"]);
  run(show, shown(at, "p1", "m1", 0, "Checking.", true));
  run(show, shown(at, "p1", "m2", 0, "Checking.\n"));
  const items = [saved("a1", "Checking.")];
  assert.deepEqual(await drawn(b, "home", items), []);
  items.push(saved("a2", "Checking.\nAll good."));
  assert.deepEqual(await drawn(b, "home", items), []);
  run(show, shown(at, "p1", "m3", 0, "First block.\nSecond block.", true));
  items.push(saved("a3", "First block."), saved("a4", "Second block."));
  assert.deepEqual(await drawn(b, "home", items), []);
  run(show, shown(at, "p1", "m4", 0, "You've hit your session limit", true));
  items.push(saved("a5", "You've hit your session limit", "limit"));
  assert.deepEqual(await drawn(b, "home", items), []);
  const c = await bot("pat"), other = await started(c);
  run(other.show, shown("/no/such.jsonl", "p1", "m", 0, "Hello.\n"));
  assert.deepEqual(await drawn(c, "home", [saved("zz", "Hello. From before.")]), []);
});

test("a chat looked at late shows no reply older than the newest steps", async (t) => {
  const b = await bot("vic"), { show } = await started(b), at = session(["p1", "a1"]), pass = clock(t);
  run(show, shown(at, "p1", "m1", 0, "I will start by reading.\n", true));
  // Saved further back than the items reach: only newer steps are in them.
  const items = [{ id: "t-1", kind: "tool", text: "Read" }];
  assert.deepEqual(await drawn(b, "home", items), []);
  // Looked away, and back: what finished meanwhile is not shown, what is being written is.
  run(show, shown(at, "p1", "m2", 0, "Half way.\n", true));
  run(show, shown(at, "p1", "m3", 0, "Almost there.\n"));
  pass(6000);
  assert.deepEqual(await drawn(b, "home", items), ["Almost there."]);
});

test("stopped with Stop: the saved reply holds more than was shown, and replaces it", async () => {
  const b = await bot("gus"), { show } = await started(b), at = session(["p0", "o0"], ["p1", "n0"]);
  const before = [saved("o0", "First line, of an older reply.")];
  run(show, shown(at, "p1", "m", 0, "First line, of\n"));
  assert.deepEqual(await drawn(b, "home", before), ["First line, of"]);
  assert.deepEqual(await drawn(b, "home", [...before, saved("n0", "First line, of\nthe new one, cut he"), { id: "i", kind: "note", text: "Interrupted" }], {}), []);
});

test("what was cut off and never saved goes after a while, and only once the chat is idle for a while", async (t) => {
  const b = await bot("hal"), { show } = await started(b), at = session(["p1"]), pass = clock(t);
  run(show, shown(at, "p1", "m", 0, "words lost\n"));
  const asked = { id: "q-0", kind: "user", text: "q", at: 1, prompt: "p1" };
  const cut = [asked, { id: "i-0", kind: "note", text: "Interrupted", at: 2 }];
  await T.poll(b, "home", [asked], busy);
  pass(60000);
  assert.deepEqual(await drawn(b, "home", cut), ["words lost"]);
  assert.deepEqual(await drawn(b, "home", cut, {}), ["words lost"]);
  pass(6000);
  assert.deepEqual(await drawn(b, "home", cut, {}), []);
  assert.equal(/words/.test(onDisk(b)), false);
});

// The session file can be written after the chat turns idle, by how much is not known.
test("what may yet be saved stays: finished, or with nothing that says it was cut off; not for ever", async (t) => {
  const b = await bot("ian"), { show } = await started(b), at = session(["p1"]), pass = clock(t);
  const asked = [{ id: "q-0", kind: "user", text: "q", at: 1, prompt: "p1" }];
  await T.poll(b, "home", asked, busy);
  run(show, shown(at, "p1", "m", 0, "words coming\n", true));
  run(show, shown(at, "p1", "n", 0, "half a li"));
  await T.poll(b, "home", asked, busy);
  // Looked at all the while, as the chat on screen is.
  const shownFor = async (ms) => { for (let n = 0; n < ms; n += 4000) { pass(4000); await T.poll(b, "home", asked, {}); } };
  await shownFor(120000);
  assert.deepEqual(await drawn(b, "home", asked, {}), ["words coming", "half a li"]);
  await shownFor(4 * 60000);
  assert.deepEqual(await drawn(b, "home", asked, {}), []);
});

test("quiet endings are not shown, and match what is saved without them", async () => {
  const b = await bot("jan"), { show } = await started(b), at = session(["p1", "a0"]);
  await T.poll(b, "home", [], busy);
  run(show, shown(at, "p1", "m1", 0, "NO_REPLY", true));
  run(show, shown(at, "p1", "m2", 0, "Noted.\nNO_REPLY", true));
  assert.deepEqual(await drawn(b, "home", []), ["Noted."]);
  assert.deepEqual(await drawn(b, "home", [saved("a0", "Noted.")]), []);
});

test("every reader of a chat is told of a change, not only the first to look", async () => {
  const b = await bot("uma"), { show } = await started(b), at = session(["p1"]);
  const look = () => T.poll(b, "home", [], busy);
  const before = await look();
  assert.equal(await look(), before); // nothing new: the same number
  run(show, shown(at, "p1", "m", 0, "news\n"));
  const after = await look();
  assert.notEqual(after, before);
  assert.equal(await look(), after); // the second reader sees that it changed, too
  // Cleared, and looked at again: not a number a reader has had.
  await T.clear(b, "home");
  assert.ok(![before, after].includes(await look()));
});

test("two chats keep their own, and clearing one leaves the other", async () => {
  const b = await bot("kit"), at = session(["p1"]);
  const home = await started(b, "home"), side = await started(b, "c1a2b3");
  run(home.show, shown(at, "p1", "m1", 0, "for home\n"));
  run(side.show, shown(at, "p1", "m2", 0, "for the side\n"));
  assert.deepEqual([await drawn(b, "home", []), await drawn(b, "c1a2b3", [])], [["for home"], ["for the side"]]);
  await T.clear(b, "home");
  assert.deepEqual(T.partial(b, "home", []), []);
  assert.deepEqual([existsSync(T.filesOf(b, "home").dir), existsSync(home.file)], [false, false]);
  assert.equal(T.partial(b, "c1a2b3", []).length, 1);
  const reading = T.poll(b, "c1a2b3", [], busy); // still in flight when the chat is cleared
  await T.clear(b, "c1a2b3");
  await reading;
  assert.deepEqual(T.partial(b, "c1a2b3", []), []);
  assert.equal(dirname(T.filesOf(b, "home").dir), `${fake.home.replace(/\\/g, "/")}/.herdr/bots-stream/kit`); // apart from all other state
});

test("no cleanup touches a file this module did not make, whatever bots and chats are called", async (t) => {
  const pass = clock(t);
  // Names that look like the module's own, and names that are patterns or paths to a shell.
  let seed = 7;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed; };
  const letters = ["a", "p", "0", ".", "-", "_", "~", " ", "'", "[", "]", "{", "$", ";", "&", "é", "stream-", "head", "bots-stream"];
  const made = () => `r${Array.from({ length: 2 + (random() % 4) }, () => letters[random() % letters.length]).join("")}`.replace(/[ .]+$/, "x");
  const slugs = ["stream-reporter", "stream-", "stream-home", "bots-stream", "a.b", "p.0", "x y", "O'Brien", "br[a]ck{e}t", "..x", "head", "settings.json", made(), made(), made()];
  const chatIds = ["home", "stream-x", "a.b", "p.0", "../up", "..", "", "x y", "q'uote", "[b]", "*", "head", "settings.json", "g-1", made()];

  const theirs = new Map();
  const put = (path) => { mkdirSync(dirname(path), { recursive: true }); const text = `keep ${path}\n`; writeFileSync(path, text); aged(path); theirs.set(path, text); };
  const herdr = join(fake.home, ".herdr");
  const bots = [];
  for (const [n, slug] of slugs.entries()) {
    const b = await bot(slug, { session: "s0" }), chats = [...new Set(["home", chatIds[n % chatIds.length], chatIds[(n + 7) % chatIds.length]])];
    for (const name of ["mail-queue.jsonl", "memory-history.jsonl", "schedule.json", "results.jsonl", "requests.json", "workers.json", "p.0", "head", "settings.json", "stream-home/p.0", "stream-home/head", "stream-home.jsonl", "x.1"]) put(join(S.stateDir(b), name));
    put(join(herdr, "bots", slug, "items", "p.1"));
    bots.push({ b, chats });
  }
  for (const name of ["p.0", "p.1", "notes.txt"]) put(join(herdr, "bots-stream", name));
  const unchanged = (after, moved = null) => {
    const changed = [...theirs].filter(([path, text]) => !(moved && path.startsWith(moved)) && read(path) !== text).map(([path]) => path);
    assert.deepEqual(changed, [], `after ${after}`);
  };

  const all = bots.flatMap(({ b, chats }) => chats.map((chat) => ({ b, chat })));
  // Eight at a time: each is a program to start, and no chat's hooks touch another's files.
  const each = async (list, fn) => { for (let i = 0; i < list.length; i += 8) await Promise.all(list.slice(i, i + 8).map(fn)); };
  // Files of others, in the module's own folders too: beside, inside and below a chat's.
  for (const { b, chat } of all) {
    const { dir } = T.filesOf(b, chat);
    for (const name of ["notes.txt", "p.0.bak", "p.x", "deeper/p.0", "deeper/head"]) put(join(dir, name));
    put(join(dirname(dir), "p.0"));
  }
  /** The module's own batch files that still hold a reply's words. */
  const words = () => all.flatMap(({ b }) => batches(b)).filter((f) => !theirs.has(f) && read(f).startsWith("{")).length;
  const write = async (prompt) => {
    await each(all, async (one) => {
      one.hooks ??= await started(one.b, one.chat);
      if (!existsSync(T.filesOf(one.b, one.chat).settings)) one.hooks = await started(one.b, one.chat);
      await running(one.hooks.show, shown("/s.jsonl", prompt, `m-${prompt}`, 0, "words\n"));
    });
    assert.ok(words() >= all.length, "written");
  };
  /** A path of cleaning up has run: it took the module's text, and nothing of others'. */
  const cleaned = (after) => { assert.equal(words(), 0, `${after} left words`); unchanged(after); };

  await write("p");
  unchanged("the starts");
  await write("p2");
  assert.deepEqual(all.flatMap(({ b }) => batches(b)).filter((f) => !theirs.has(f) && read(f).startsWith("{") && !f.endsWith("p2.0")), [], "only the newer turn's words are left");
  assert.ok(words() >= all.length, "the newer turn's words are there");
  unchanged("a newer turn");
  await each(all, (one) => running(one.hooks.stop, stopped("/s.jsonl", "p2")));
  cleaned("Stop");
  await write("q");
  for (const { b, chat } of all) await T.poll(b, chat, [], {});
  pass(6 * 60000); // (nothing says the turn was cut off: it could still be saved for a while)
  for (const { b, chat } of all) await T.poll(b, chat, [], {});
  cleaned("an idle poll");
  await write("r");
  for (const { b, chat } of all) aged(join(T.filesOf(b, chat).dir, "head"));
  pass(86400000); // whenever the last sweep was, this is another
  await T.sweep();
  cleaned("a sweep");
  await write("s");
  await each(all, ({ b, chat }) => started(b, chat));
  cleaned("a chat's start");
  await write("t");
  await each(all, ({ b, chat }) => T.clear(b, chat));
  cleaned("clear of each chat");
  await write("u");
  for (const { b } of bots) await T.clear(b);
  cleaned("clear of each bot");
  // The store's own ways of removing.
  const found = (await S.listBots()).find((x) => x.slug === "stream-reporter");
  for (const chat of ["home", "c1", "g-1"]) run((await started(found, chat)).show, shown("/s.jsonl", "v", "m", 0, "words\n"));
  await S.newChat(found, "home");
  await S.removeChat({ ...found }, "c1");
  await S.closeChat({ ...found }, "c1");
  await S.leaveRoom({ ...found, rooms: [{ id: "g-1" }] }, "g-1");
  unchanged("the store's removals");
  await S.removeBot(found);
  unchanged("removing a bot", join(herdr, "bots", "stream-reporter"));
});

test("in a room a finished reply that was on screen stays after a look away, until its post takes its place", async (t) => {
  const b = await bot("rae"), { show } = await started(b, "g-1"), at = session(["p1"]), pass = clock(t);
  const since = Date.now() - 20000, room = { since }, open = () => T.poll(b, "g-1", [], { busy: true, room });
  run(show, shown(at, "p1", "m1", 0, "the first line\n"));
  await open();
  assert.deepEqual(T.partial(b, "g-1", [], room).map((p) => p.text), ["the first line"]);
  run(show, shown(at, "p1", "m1", 1, "the last line\n", true));
  // The room isn't looked at for a while: the post is not written yet when it is again.
  pass(8000);
  await T.poll(b, "g-1", [], { room: { since: null } });
  assert.deepEqual(T.partial(b, "g-1", [], { since: null }).map((p) => p.text), ["the first line\nthe last line"]);
  const post = [{ text: "the first line\nthe last line\n", at: Date.now() }];
  await T.poll(b, "g-1", post, { room: { since: null } });
  assert.deepEqual(T.partial(b, "g-1", post, { since: null }), []);
  // One written and finished while nobody looked was never on screen: it comes as its post.
  run(show, shown(at, "p2", "m2", 0, "said while away\n", true));
  pass(8000);
  await T.poll(b, "g-1", post, { busy: true, room: { since: Date.now() - 9000 } });
  assert.deepEqual(T.partial(b, "g-1", post, { since: Date.now() - 9000 }), []);
});

test("in a room, what was on screen before a look away does not come back under the answer posted meanwhile", async (t) => {
  const b = await bot("sam"), { show } = await started(b, "g-1"), at = session(["p1"]), pass = clock(t);
  const room = { since: Date.now() - 20000 };
  await T.poll(b, "g-1", [], { busy: true, room }); // the room is looked at as it begins
  run(show, shown(at, "p1", "m1", 0, "Let me check.\n", true));
  await T.poll(b, "g-1", [], { busy: true, room });
  assert.deepEqual(T.partial(b, "g-1", [], room).map((p) => p.text), ["Let me check."]);
  run(show, shown(at, "p1", "m2", 0, "It is fine.\n", true));
  pass(8000);
  const post = [{ text: "It is fine.\n", at: Date.now() }];
  await T.poll(b, "g-1", post, { room: { since: null } });
  assert.deepEqual(T.partial(b, "g-1", post, { since: null }), []);
});

test("in a room a finished reply waits for its post however long the look away was", async (t) => {
  const b = await bot("tam"), { show } = await started(b, "g-1"), at = session(["p1"]), pass = clock(t);
  const look = () => T.poll(b, "g-1", [], { room: { since: null } }), texts = () => T.partial(b, "g-1", [], { since: null }).map((p) => p.text);
  await look();
  run(show, shown(at, "p1", "m1", 0, "All done.\n", true));
  await look(); // the turn is off the list, the post not read yet
  assert.deepEqual(texts(), ["All done."]);
  pass(40000);
  await look();
  assert.deepEqual(texts(), ["All done."]);
  // Looked at all along, and no post: given up.
  for (let n = 0; n < 9; n++) { pass(4000); await look(); }
  assert.deepEqual(texts(), []);
  // One cut short while nobody looked goes soon after all the same.
  run(show, shown(at, "p2", "m2", 0, "Half a li\n"));
  await T.poll(b, "g-1", [], { busy: true, room: { since: Date.now() } });
  pass(40000);
  await look();
  assert.deepEqual(texts(), ["Half a li"]);
  for (let n = 0; n < 2; n++) { pass(4000); await look(); }
  assert.deepEqual(texts(), []);
});

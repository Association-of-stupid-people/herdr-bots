// cards.js: a session's lines as typed cards.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, mod } from "./support/harness.mjs";
import * as L from "./support/lines.mjs";

const C = await mod("bots/cards.js");
const S = await mod("bots/store.js");
const deckOf = (lines) => { const deck = new C.Deck(); deck.feed(lines); return deck; };
const byCall = (deck, id) => deck.cards.find((c) => c.callId === id);
const sessionFile = (name, lines) => {
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.jsonl`);
  writeFileSync(path, lines.map((l) => `${l}\n`).join(""));
  return path.replaceAll("\\", "/");
};
// A read as the app makes it: the conversation's, and the cards fed from the lines it holds.
async function read(deck, path, opts) {
  const session = path.split("/").pop().replace(/\.jsonl$/, ""), at = await S.sessionFile(session);
  await S.claudeTranscript(session, 400, true);
  return C.feedTail(deck, at, S.tailOf(at), opts);
}

test("every kind of step is a card with a label, a status, its input and its output", () => {
  L.restart();
  const deck = deckOf([
    L.user("please fix it"),
    L.assistant([L.thinking("Look first."), L.text("On it."), L.use("t1", "Read", { file_path: "D:/w/src/app.js" })]),
    L.result("t1", "1\tconst a = 1;", { type: "text", file: {} }),
    L.assistant([L.use("t2", "Edit", { file_path: "D:/w/src/app.js", old_string: "a = 1", new_string: "a = 2" })]),
    L.result("t2", "The file has been updated", L.editMeta("D:/w/src/app.js", [" keep", "-const a = 1;", "+const a = 2;", "+const b = 3;"])),
    L.assistant([L.use("t3", "Bash", { command: "npm test", description: "Run the tests" })]),
    L.result("t3", "Exit code 1\nboom", "Error: Exit code 1\nboom", true),
    L.assistant([L.use("t4", "Write", { file_path: "D:/w/new.txt", content: "one\ntwo\n" })]),
    L.result("t4", "File created successfully", { type: "create", filePath: "D:/w/new.txt", content: "one\ntwo\n", originalFile: null, structuredPatch: [], userModified: false }),
    L.assistant([L.use("t5", "mcp__github__get_issue", { number: 4 })]),
    L.result("t5", [{ type: "text", text: "Issue 4" }]),
    L.assistant([L.use("t6", "TodoWrite", { todos: [{ content: "Fix", status: "completed" }, { content: "Test", status: "pending" }] })]),
    L.result("t6", "ok"),
    L.assistant([L.use("t7", "AskUserQuestion", { questions: [{ question: "Which colour?", header: "Colour", multiSelect: false, options: [{ label: "Red", description: "warm" }, { label: "Blue" }] }] })]),
    L.result("t7", "answered", { questions: [], answers: { "Which colour?": "Blue" }, annotations: {} }),
    L.assistant([L.use("t8", "ExitPlanMode", { plan: "1. Do it" })]),
    L.result("t8", "The user doesn't want to proceed with this tool use. The tool use was rejected.", "Error: rejected", true),
    L.assistant([L.use("t9", "Bash", { command: "sleep 99" })]),
  ]);
  const read = byCall(deck, "t1");
  assert.deepEqual([read.kind, read.status, read.label], ["tool", "done", "Read app.js"]);
  assert.match(read.output, /const a = 1/);
  const edit = byCall(deck, "t2");
  assert.deepEqual([edit.kind, edit.label, edit.diff.added, edit.diff.removed], ["diff", "Edited app.js", 2, 1]);
  assert.deepEqual(edit.diff.files[0].hunks, [{ oldStart: 3, newStart: 3, lines: [" keep", "-const a = 1;", "+const a = 2;", "+const b = 3;"] }]);
  const failed = byCall(deck, "t3");
  assert.deepEqual([failed.kind, failed.status, failed.exit, failed.label, failed.command], ["command", "failed", 1, "Failed: Run the tests", "npm test"]);
  const made = byCall(deck, "t4");
  assert.deepEqual([made.label, made.diff.added, made.diff.removed, made.diff.files[0].created], ["Wrote new.txt", 2, 0, true]);
  assert.equal(byCall(deck, "t5").label, "Used github · get issue");
  assert.equal(byCall(deck, "t5").input, '{"number":4}');
  assert.deepEqual(byCall(deck, "t6").todos.map((t) => t.status), ["completed", "pending"]);
  assert.deepEqual([byCall(deck, "t7").kind, byCall(deck, "t7").answers], ["ask", { "Which colour?": "Blue" }]);
  assert.equal(byCall(deck, "t7").questions[0].options[0].description, "warm");
  assert.deepEqual([byCall(deck, "t8").kind, byCall(deck, "t8").status, byCall(deck, "t8").plan], ["plan", "denied", "1. Do it"]);
  assert.deepEqual([byCall(deck, "t9").status, byCall(deck, "t9").label], ["running", "Running sleep 99"]);
  assert.deepEqual(deck.cards.slice(0, 3).map((c) => c.kind), ["user", "thinking", "text"]);
});

test("a call is running until its result, and stopped when the turn ends without one", () => {
  L.restart();
  const deck = new C.Deck();
  deck.feed([L.assistant([L.use("a", "Read", { file_path: "x.js" })])]);
  const card = byCall(deck, "a"), id = card.id;
  assert.deepEqual([card.status, card.label], ["running", "Reading x.js"]);
  const rev = deck.rev;
  deck.feed([L.result("a", "text")]);
  assert.deepEqual([deck.get(id).status, deck.get(id).label], ["done", "Read x.js"]);
  assert.ok(deck.rev > rev);
  deck.feed([L.assistant([L.use("b", "Bash", { command: "wait" })]), L.user([{ type: "text", text: "[Request interrupted by user]" }])]);
  assert.deepEqual([byCall(deck, "b").status, byCall(deck, "b").label], ["stopped", "Stopped: running wait"]);
  deck.feed([L.assistant([L.use("c", "Grep", { pattern: "foo" })]), L.system("turn_duration", { durationMs: 5 })]);
  assert.equal(byCall(deck, "c").status, "stopped");
  // A slash command's own lines end no turn.
  deck.feed([L.assistant([L.use("d", "Grep", { pattern: "foo" })]), L.user("<command-name>/cost</command-name>")]);
  assert.equal(byCall(deck, "d").status, "running");
});

test("background commands and helpers stay running until they report back", () => {
  L.restart();
  const deck = deckOf([
    L.assistant([L.use("bg", "Bash", { command: "serve", run_in_background: true }), L.use("h", "Agent", { description: "Scan the code", prompt: "Scan", subagent_type: "scout" })]),
    L.result("bg", "Command running in background", L.bashMeta("", { backgroundTaskId: "b1" })),
    L.result("h", "Async agent launched", { isAsync: true, status: "async_launched", agentId: "ag1", description: "Scan the code", prompt: "Scan" }),
    L.system("turn_duration", { durationMs: 5 }),
  ]);
  assert.deepEqual([byCall(deck, "bg").status, byCall(deck, "h").status], ["running", "running"]);
  assert.equal(byCall(deck, "h").label, "Helper working on Scan the code");
  deck.feed([L.queued(L.notification("h", "ag1", "completed", "Found two"), "task-notification"), L.user(L.notification("bg", "b1", "failed", "exit 2"))]);
  assert.deepEqual([byCall(deck, "h").status, byCall(deck, "h").summary, byCall(deck, "bg").status], ["done", "Found two", "failed"]);
  assert.equal(deck.cards.filter((c) => c.kind === "user").length, 0); // a report is no message of the person's
});

test("a background task ends when it is stopped, or when a later line says where it stands", () => {
  L.restart();
  const start = (id, task) => [L.assistant([L.use(id, "Bash", { command: "serve", run_in_background: true })]), L.result(id, "Running", L.bashMeta("", { backgroundTaskId: task }))];
  const deck = deckOf([...start("a", "b1"), ...start("b", "b2"), ...start("c", "b3"),
    L.assistant([L.use("s", "TaskStop", { task_id: "b1" })]), L.result("s", "stopped", { message: "stopped", task_id: "b1", task_type: "local_bash" }),
    L.assistant([L.use("f", "TaskStop", { task_id: "b3" })]), L.result("f", "no such task", "Error", true),
    L.taskStatus("b2", "completed"), L.taskStatus("b3", "running")]);
  assert.deepEqual(["a", "b", "c"].map((id) => byCall(deck, id).status), ["stopped", "done", "running"]);
});

test("a command's own file changes come with it, and writes to items are marked", () => {
  L.restart();
  const deck = deckOf([
    L.assistant([L.use("a", "Bash", { command: "sed -i s/a/b/ f" }), L.use("b", "Write", { file_path: "C:\\bot\\items\\7.json", content: "{}" })]),
    L.result("a", "", L.bashMeta("", { bashEditDiff: { files: [{ filePath: "D:/w/f", hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }] }], moreFiles: 0, screened: false } })),
  ]);
  assert.deepEqual([byCall(deck, "a").diff.added, byCall(deck, "a").diff.removed, byCall(deck, "a").diff.files[0].name], [1, 1, "f"]);
  assert.equal(byCall(deck, "b").item, 7);
});

test("finished steps in a row are one run that says what they did", () => {
  L.restart();
  const read = (id, file) => [L.assistant([L.use(id, "Read", { file_path: file })]), L.result(id, "x")];
  const deck = new C.Deck();
  deck.feed([...read("1", "a.js"), ...read("2", "b.js")]);
  const first = C.group(deck.cards);
  assert.deepEqual([first.length, first[0].kind, first[0].label], [1, "run", "Read 2 files"]);
  deck.feed([...read("3", "c.js"), ...read("4", "a.js"), L.assistant([L.thinking(""), L.use("5", "Bash", { command: "ls" })]), L.result("5", "y"),
    L.assistant([L.use("6", "Edit", { file_path: "a.js", old_string: "1", new_string: "2" })]), L.result("6", "ok")]);
  const grown = C.group(deck.cards);
  assert.deepEqual([grown.length, grown[0].id, grown[0].label], [1, first[0].id, "Read 3 files, ran 1 command, edited 1 file"]);
  assert.deepEqual([grown[0].steps, grown[0].added, grown[0].removed], [6, 1, 1]);
  // What runs, what failed and what was said stand alone, and end a run.
  deck.feed([L.assistant([L.use("7", "Bash", { command: "false" })]), L.result("7", "Exit code 1", "Error", true),
    L.assistant([L.text("Now these."), L.use("8", "Grep", { pattern: "q" })]), L.result("8", ""), L.assistant([L.use("9", "Glob", { pattern: "*.js" })])]);
  assert.deepEqual(C.group(deck.cards).map((c) => (c.kind === "run" ? "run" : `${c.kind}:${c.status ?? ""}`)), ["run", "command:failed", "text:", "tool:done", "tool:running"]);
});

test("ids are store.js's, so its items and these cards lie together", async () => {
  L.restart();
  const lines = [
    L.user("[Herdr time: 2026-12-01 10:00 Tue]\nlook around"),
    L.assistant([L.thinking("hm"), L.text("Looking."), L.use("t1", "Read", { file_path: "a.js" }), L.use("t2", "Write", { file_path: "/x/items/3.json", content: '{"status":"needs_you"}' })]),
    L.result("t1", "x"), L.result("t2", "ok"),
    L.queued("and b.js"),
    L.system("api_error", { error: { message: "overloaded" } }),
    L.assistant([L.text("Done.")]),
  ];
  sessionFile("aaaa0000-0000-0000-0000-000000000001", lines);
  const items = await S.claudeTranscript("aaaa0000-0000-0000-0000-000000000001"), deck = deckOf(lines);
  for (const i of items) assert.ok(deck.get(i.id), `no card for ${i.kind} ${i.id}`);
  const out = C.merge(items, deck);
  assert.deepEqual(out.map((i) => i.kind), ["user", "thinking", "text", "tool", "item", "user", "error", "text"]);
  assert.equal(out[3].label, "Read a.js");
  // Thinking whose words were not written down is no row.
  const silent = deckOf([L.user("q", { uuid: "q" }), L.assistant([L.thinking(""), L.text("a")], { uuid: "a" })]);
  assert.deepEqual([silent.cards.map((c) => c.kind), C.group(silent.cards).map((c) => c.kind)], [["user", "thinking", "text"], ["user", "text"]]);
  assert.deepEqual(C.merge([{ id: "q", kind: "user" }, { id: "a-1", kind: "text" }], silent).map((i) => i.kind), ["user", "text"]);
});

test("what a card holds is bounded, and unknown or broken lines are passed over", () => {
  L.restart();
  const big = "y".repeat(100000);
  const deck = deckOf([
    "{not json", '"a string"', JSON.stringify({ type: "made-up" }), L.assistant([{ type: "server_thing" }]), L.apiRequest(10),
    L.assistant([L.use("s", "Read", { file_path: "a" })], { isSidechain: true }),
    L.assistant([L.use("a", "Bash", { command: big })]), L.result("a", big, L.bashMeta(big)),
    L.assistant([L.use("b", "Write", { file_path: "f", content: `${"z".repeat(2000)}\n`.repeat(3000) })]),
    L.assistant([L.use("c", "SomethingNew", null)]), L.result("never-called", "x"),
  ]);
  assert.equal(deck.broken, 1);
  assert.equal(byCall(deck, "s"), undefined);
  const a = byCall(deck, "a");
  assert.ok(a.output.length < C.LIMITS.output + 100 && a.command.length < C.LIMITS.input + 100);
  assert.deepEqual([a.cut, a.outputSize], [true, 100000]);
  const b = byCall(deck, "b").diff.files[0];
  assert.deepEqual([b.added, b.truncated, b.hunks[0].lines.length], [3000, true, C.LIMITS.diffLines]);
  assert.ok(b.hunks[0].lines[0].length <= C.LIMITS.diffLine);
  assert.equal(byCall(deck, "c").label, "Using SomethingNew");
  // The same lines again add nothing, and the oldest cards go when there are too many.
  const count = deck.cards.length;
  L.restart();
  const again = L.assistant([L.text("hi")], { uuid: "same" });
  deck.feed([again, again]);
  assert.equal(deck.cards.length, count + 1);
  deck.feed(Array.from({ length: C.LIMITS.cards }, (_, i) => L.assistant([L.text(`m${i}`)], { uuid: `m${i}` })));
  assert.deepEqual([deck.cards.length, deck.dropped], [C.LIMITS.cards, count + 1]);
  assert.equal(byCall(deck, "a"), undefined);
});

test("the file is read from where it was left, whole lines only; a step's whole output on demand", async () => {
  L.restart();
  const long = "q".repeat(20000);
  const path = sessionFile("aaaa0000-0000-0000-0000-000000000002", [L.apiRequest(5000), L.user("go"), L.assistant([L.use("toolu_1", "Bash", { command: "cat big" })])]);
  const deck = new C.Deck();
  assert.equal(await read(deck, path), true);
  assert.deepEqual(deck.cards.map((c) => c.kind), ["user", "command"]);
  assert.equal(await read(deck, path), false);
  const answer = L.result("toolu_1", long, L.bashMeta(long));
  appendFileSync(path, answer.slice(0, 500)); // half written
  assert.equal(await read(deck, path), false);
  assert.equal(deck.cards[1].status, "running");
  appendFileSync(path, `${answer.slice(500)}\n`);
  assert.equal(await read(deck, path), true);
  assert.equal(deck.cards[1].status, "done");
  assert.equal(deck.broken, 0);
  const full = await C.fullOf(path, deck.cards[1]);
  assert.deepEqual([full.output.length, full.input.command, full.cut], [20000, "cat big", false]);
  assert.equal(await C.fullOf(path, { callId: "toolu_none" }), null);
  writeFileSync(path, `${L.user("anew")}\n`);
  await read(deck, path);
  assert.deepEqual(deck.cards.map((c) => c.text), ["anew"]);
});

test("timing: a 12 MB session is read once in a moment, and a new line costs little", async (t) => {
  L.restart();
  const lines = [];
  let size = 0;
  const push = (...more) => { for (const l of more) { lines.push(l); size += l.length + 1; } };
  for (let i = 0; size < 12 * 1024 * 1024; i++) {
    push(L.user(`turn ${i}`), L.apiRequest(20000), L.assistant([L.thinking(""), L.text(`Step ${i}. ${"word ".repeat(60)}`)]));
    push(L.assistant([L.use(`r${i}`, "Read", { file_path: `src/file-${i}.js` })]), L.result(`r${i}`, "const x = 1;\n".repeat(200)));
    push(L.assistant([L.use(`e${i}`, "Edit", { file_path: `src/file-${i}.js`, old_string: "1", new_string: "2" })]), L.result(`e${i}`, "ok", L.editMeta(`src/file-${i}.js`, ["-1", "+2"])));
    push(L.assistant([L.use(`b${i}`, "Bash", { command: "npm test" })]), L.result(`b${i}`, "ok\n".repeat(300), L.bashMeta("ok\n".repeat(300))));
  }
  const path = sessionFile("aaaa0000-0000-0000-0000-000000000003", lines);
  const deck = new C.Deck();
  let at = performance.now();
  await read(deck, path);
  const first = performance.now() - at;
  appendFileSync(path, `${L.assistant([L.text("one more")])}\n`);
  at = performance.now();
  await read(deck, path);
  const next = performance.now() - at;
  at = performance.now();
  const all = deckOf(lines);
  const parsed = performance.now() - at;
  at = performance.now();
  const drawn = C.group(deck.cards);
  const grouped = performance.now() - at;
  assert.equal(deck.cards.at(-1).text, "one more");
  t.diagnostic(`file ${(size / 1048576).toFixed(1)} MB, ${lines.length} lines: first read ${first.toFixed(0)} ms (${deck.cards.length} cards), next read ${next.toFixed(0)} ms, parsing every line ${parsed.toFixed(0)} ms (${all.cards.length} cards), grouping ${grouped.toFixed(1)} ms (${drawn.length} rows)`);
  assert.ok(first < 10000 && next < 5000, `${first} ${next}`);
});

// ---- review 3a ----

const steps = (from, to, name = "f.js", more = (i) => "x") => Array.from({ length: to - from }, (_, k) => k + from)
  .flatMap((i) => [L.assistant([L.use(`toolu_${name.replace(".", "_")}_${i}`, "Read", { file_path: name })]), L.result(`toolu_${name.replace(".", "_")}_${i}`, more(i))]);
const add = (path, lines) => appendFileSync(path, lines.map((l) => `${l}\n`).join(""));

test("F1: reads that overlap neither reset the deck nor mix it", async () => {
  L.restart();
  const path = sessionFile("f1", steps(0, 20));
  const deck = new C.Deck();
  await read(deck, path);
  add(path, steps(20, 21));
  await Promise.all([read(deck, path), read(deck, path), read(deck, path)]);
  assert.equal(deck.cards.length, 21);
  add(path, steps(21, 22));
  await read(deck, path);
  assert.equal(deck.cards.length, 22);
});

test("F2: another session file starts the deck anew, and its changes are still noticed", async () => {
  L.restart();
  const one = sessionFile("f2a", steps(0, 3, "old.js")), two = sessionFile("f2b", steps(0, 30, "new.js"));
  const deck = new C.Deck();
  await read(deck, one);
  const rev = deck.rev;
  assert.equal(await read(deck, two), true);
  assert.deepEqual([deck.cards.filter((c) => c.target === "old.js").length, deck.cards.length, deck.path], [0, 30, await S.sessionFile("f2b")]);
  assert.ok(deck.rev > rev); // a view that compares it sees the change
  // A switch while a read of the old one is under way. Which of the two is done last is not set: the deck
  // is one of them whole, never a mix, and the next read is of the new one.
  await Promise.all([read(deck, one), read(deck, two)]);
  const of = (name) => deck.cards.filter((c) => c.target === name).length;
  assert.ok([[3, 0], [0, 30]].some(([old, fresh]) => of("old.js") === old && of("new.js") === fresh), `${of("old.js")} old, ${of("new.js")} new`);
  await read(deck, two);
  assert.deepEqual([of("old.js"), deck.cards.length], [0, 30]);
});

const picture = (size) => [{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo".padEnd(size, "A") } }];
const whole = (deck, n) => {
  assert.equal(deck.cards.filter((c) => c.kind !== "user").length, n);
  assert.deepEqual(deck.cards.filter((c) => c.status === "running"), []);
};

test("F3: screenshots and whole old files in a session hide no step", async () => {
  L.restart();
  const shots = steps(0, 30, "shot.png", () => picture(600000));
  const edit = [L.assistant([L.use("toolu_big", "Edit", { file_path: "big.js", old_string: "a", new_string: "b" })]),
    L.result("toolu_big", "ok", L.editMeta("big.js", ["-a", "+b"], { originalFile: 'say "hi"\\n\n'.repeat(400000) }))];
  const path = sessionFile("f3", [...shots, ...edit]);
  const deck = new C.Deck();
  await read(deck, path);
  whole(deck, 31);
  assert.equal(deck.cards[0].output, "[image]");
  assert.equal(deck.cards.at(-1).diff.added, 1);
  assert.ok((await C.fullOf(path, deck.cards[0])).output.includes("[image]"));
});

test("F12: colour codes are not shown, and nothing runs in a chat whose agent is gone", async () => {
  L.restart();
  const color = "\u001b[32mok\u001b[0m \u001b]8;;http://x\u0007link\u001b]8;;\u0007";
  const path = sessionFile("f12", [
    L.assistant([L.use("toolu_c", "Bash", { command: "npm test" })]), L.result("toolu_c", color, L.bashMeta(color)),
    L.assistant([L.use("toolu_bg", "Bash", { command: "serve", run_in_background: true })]), L.result("toolu_bg", "on", L.bashMeta("", { backgroundTaskId: "b9" })),
  ]);
  const deck = new C.Deck();
  await read(deck, path);
  assert.equal(byCall(deck, "toolu_c").output, "ok link");
  assert.equal((await C.fullOf(path, byCall(deck, "toolu_c"))).output, "ok link");
  assert.equal(byCall(deck, "toolu_bg").status, "running");
  assert.equal(await read(deck, path, { live: false }), true);
  assert.equal(byCall(deck, "toolu_bg").status, "stopped");
});

test("a user card holds what was said, not what was added on the way, and Herdr's own say they are raw", () => {
  L.restart();
  const wrapped = (words) => `<pasted_content id="49d8">\n[Herdr time: 2026-12-01 10:00 Tue]\n<herdr_context>\nold news\n</herdr_context>\n${words}\n</pasted_content id="49d8">`;
  const deck = deckOf([
    L.user(wrapped("fix the tests")),
    L.queued(wrapped("and the docs")),
    L.user('<hc from="scout">[Herdr time: 2026-12-01 10:01 Tue]\nhello</hc>'),
    L.user("[Herdr time: 2026-12-01 10:02 Tue]\n[Herdr schedule: daily]\nreport"),
    L.user("<command-name>/cost</command-name>"),
  ]);
  assert.deepEqual(deck.cards.map((c) => [c.kind, c.text, c.raw ?? false]), [
    ["user", "fix the tests", false], ["user", "and the docs", false], ["user", "hello", false], ["user", "[Herdr schedule: daily]\nreport", true]]);
});

test("the conversation's read keeps what only the cards are made from, a long session's too", async () => {
  L.restart();
  const sys = (subtype, more) => JSON.stringify({ type: "system", subtype, uuid: `sys-${subtype}`, timestamp: "2026-01-01T10:00:00Z", ...more });
  const status = JSON.stringify({ type: "attachment", uuid: "st", timestamp: "2026-01-01T10:00:00Z", attachment: { type: "task_status", taskId: "b1", status: "completed" } });
  const lines = [L.user("go"), L.assistant([L.use("toolu_bg", "Bash", { command: "serve", run_in_background: true })]), L.result("toolu_bg", "on", L.bashMeta("", { backgroundTaskId: "b1" })),
    L.assistant([L.use("toolu_left", "Bash", { command: "sleep 9" })]), sys("api_error", { error: { message: "overloaded" } }), sys("compact_boundary", { compactMetadata: { trigger: "auto" } }), sys("turn_duration", {}), status];
  for (const [name, pad] of [["small", []], ["long", [L.apiRequest(1_200_000)]]]) {
    const path = sessionFile(`kept-${name}`, [...pad, ...lines]);
    const deck = new C.Deck();
    await read(deck, path);
    assert.deepEqual(deck.cards.map((c) => c.kind), ["user", "command", "command", "error", "compact"], name);
    assert.deepEqual([byCall(deck, "toolu_bg").status, byCall(deck, "toolu_left").status], ["done", "stopped"], name);
    assert.equal(await read(deck, path), false, "nothing new, nothing changed");
  }
});

test("a step read before the agent counted as working runs again once it does", async () => {
  L.restart();
  // The first is from before the agent was ever seen working.
  const path = sessionFile("late", [L.assistant([L.use("toolu_l", "Bash", { command: "sleep 9" })])]);
  const deck = new C.Deck();
  await read(deck, path, { live: false, agent: "t1" });
  assert.equal(byCall(deck, "toolu_l").status, "stopped");
  assert.equal(await read(deck, path, { agent: "t1" }), true, "a change, to be drawn");
  assert.equal(byCall(deck, "toolu_l").status, "running");
  assert.doesNotMatch(byCall(deck, "toolu_l").label, /Stopped/);
  // Its result still ends it.
  appendFileSync(path, `${L.result("toolu_l", "done", L.bashMeta("done"))}\n`);
  await read(deck, path, { agent: "t1" });
  assert.equal(byCall(deck, "toolu_l").status, "done");
});

test("a step of a turn that is over stays stopped when the agent works again", async () => {
  L.restart();
  const path = sessionFile("over", [L.assistant([L.use("toolu_o", "Bash", { command: "sleep 9" })])]);
  const deck = new C.Deck();
  await read(deck, path);
  await read(deck, path, { live: false }); // its agent is gone
  // The new one is asked something else.
  appendFileSync(path, `${L.user("and now this")}\n`);
  await read(deck, path, { live: false });
  await read(deck, path);
  assert.equal(byCall(deck, "toolu_o").status, "stopped");
});

test("a killed agent's step does not run again under the new one", async () => {
  L.restart();
  const path = sessionFile("killed", [L.assistant([L.use("toolu_k", "Bash", { command: "sleep 9" })])]);
  const deck = new C.Deck();
  await read(deck, path, { agent: "t1" });
  await read(deck, path, { live: false }); // killed: no terminal of the chat
  await read(deck, path, { agent: "t2" }); // the new one starts, its message not written yet
  assert.equal(byCall(deck, "toolu_k").status, "stopped");
});

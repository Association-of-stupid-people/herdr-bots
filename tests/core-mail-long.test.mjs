// Mail that can't be typed: too long for a command line, or failing the same way again and again.
// It is not lost or cut, and it doesn't hold up what comes after it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

const MINUTE = 60000;
/** Scout and Clerk, both at their prompts. `hc.fail(args)` answers in hc's place. */
async function pair() {
  reset();
  const S = await mod("bots/store.js"), Mail = await mod("bots/mail.js");
  await makeBot("scout", { first: false }); await makeBot("clerk", { first: false });
  const bots = await S.listBots(), of = (slug) => bots.find((x) => x.slug === slug);
  const hc = { sends: [], fail: () => null };
  fake.commands.hc = (args) => {
    const bad = hc.fail(args);
    if (bad) return bad;
    if (args[0] === "send") hc.sends.push({ to: args[2], text: args[3] });
    return { code: 0, stdout: "{}", stderr: "" };
  };
  fake.terminals = bots.map((b) => ({ address: `t-${b.slug}`, state: "live", status: "idle", labels: { bot: b.slug, chat: "home" } }));
  const queue = (slug = "scout") => join(fake.home, ".herdr", "bots-state", slug, "mail-queue.jsonl");
  const queued = (slug) => (existsSync(queue(slug)) ? readFileSync(queue(slug), "utf8").split("\n").filter(Boolean).map(JSON.parse) : []);
  const to = (slug) => hc.sends.filter((s) => s.to === `t-${slug}`).map((s) => s.text.replace(/^\[Herdr time: [^\]]*\]\n/, ""));
  return { S, Mail, hc, b: of("scout"), clerk: of("clerk"), bots, queue, queued, to };
}
// Quotes, spaces and new lines, as text others wrote has them.
const long = (n) => 'a "word" \\ and\n'.repeat(Math.ceil(n / 15)).slice(0, n).trimEnd() + " END";
const namedFile = (text) => /[^\s]+\/inbox\/[^\s]+\.md/.exec(text)?.[0];
// How a too long command line ends: as the system says it, and as win.js refuses it before starting.
const REFUSALS = {
  "the system's own error": { code: 127, stdout: "", stderr: "hc: The filename or extension is too long. (os error 206)" },
  "refused before starting": { code: 126, stdout: "", stderr: "hc.exe: this text is too long to send (Windows takes about 32,000 characters). Nothing was sent." },
};
const limit = (hc, refusal) => { hc.fail = (args) => (args.join(" ").length > 32000 ? refusal : null); };

for (const [how, refusal] of Object.entries(REFUSALS)) test(`a message too long to type goes as a file the bot reads, and later mail goes on (${how})`, async () => {
  const { Mail, hc, b, queued, to } = await pair();
  limit(hc, refusal);
  const back = "(The final message of this turn is mailed back to Clerk as your answer, so say it there; no outbox message is needed for it.)";
  const text = `[Herdr from Clerk · handoff] The big job\n${long(40000)}\n\n${back}`;
  b.paused = true;
  assert.equal(await Mail.mail(b, text), "held");
  await Mail.mail(b, "second");
  b.paused = false;
  await Mail.flush(b);
  assert.equal(to("scout").length, 2);
  const [note, second] = to("scout");
  assert.ok(note.startsWith("[Herdr from Clerk · handoff] The big job\n"), note.slice(0, 200));
  assert.ok(note.length < 1000 && note.endsWith(back), note);
  assert.equal(readFileSync(namedFile(note), "utf8"), text, "all of it, as it was");
  assert.equal(second, "second");
  assert.deepEqual(queued(), []);
  // Sent at once, with nothing held before it: the same.
  assert.equal(await Mail.mail(b, text), "sent");
  assert.equal(readFileSync(namedFile(to("scout")[2]), "utf8"), text);
});

test("a long row already in the queue no longer blocks its chat", async () => {
  const { Mail, hc, b, queue, queued, to } = await pair();
  limit(hc, REFUSALS["the system's own error"]);
  const text = `[Herdr worker #1 done] ${long(40000)}`;
  mkdirSync(join(queue(), ".."), { recursive: true });
  writeFileSync(queue(), [text, "second"].map((t) => `${JSON.stringify({ at: 1, chat: "home", text: t })}\n`).join(""));
  await Mail.flush(b);
  assert.equal(to("scout").length, 2);
  assert.ok(to("scout")[0].startsWith("[Herdr worker #1 done]"));
  assert.equal(readFileSync(namedFile(to("scout")[0]), "utf8"), text);
  assert.deepEqual(queued(), []);
});

test("a held message that can be typed arrives whole, however long a program argument may be", async () => {
  const { Mail, b, queued, to } = await pair();
  const text = long(15000); // past what Git's sh takes as one argument
  await Mail.hold(b, text, "home");
  assert.equal(queued()[0].text, text);
  await Mail.flush(b);
  assert.deepEqual(to("scout"), [text]);
});

test("a message that fails the same way every time is given up after some minutes, kept, and told about", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { Mail, hc, b, clerk, bots, queued, to } = await pair();
  hc.fail = (args) => (args[0] === "send" && /POISON/.test(args.at(-1)) ? { code: 1, stdout: "", stderr: "no such thing" } : null);
  const { put } = await mod("bots/store.js");
  await put(join(clerk.home, "outbox", "1.json"), JSON.stringify({ to: "Scout", type: "question", subject: "POISON", body: "What now?" }));
  await Mail.deliverOutbox(clerk, bots);
  assert.equal(queued().length, 1);
  await Mail.mail(b, "second");
  // Looked at again and again within a minute: that is one try, not many.
  for (let i = 0; i < 20; i++) await Mail.flush(b);
  assert.equal(queued().length, 2);
  for (let i = 0; i < 4; i++) { t.mock.timers.tick(6 * MINUTE); await Mail.flush(b); }
  assert.deepEqual(queued(), [], "given up, and the one behind it went");
  assert.deepEqual(to("scout"), ["second"]);
  const told = fake.log.notify.find((n) => /was not delivered/.test(n.title));
  assert.ok(told, JSON.stringify(fake.log.notify));
  const path = namedFile(told.body);
  assert.match(readFileSync(path, "utf8"), /^\[Herdr from Clerk · question\] POISON\nWhat now\?/);
  const [notice] = to("clerk").filter((x) => /was not delivered/.test(x));
  assert.ok(notice?.startsWith("[Herdr from Herdr · status]") && notice.includes("Scout") && notice.includes("no such thing") && notice.includes(path), notice);
  // Its question is not waited for any more, so the sender isn't told a second time.
  assert.deepEqual(JSON.parse(readFileSync(join(fake.home, ".herdr", "bots-state", "scout", "requests.json"), "utf8")), []);
});

test("what only has to be waited for is never given up", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { Mail, b, queued } = await pair();
  const many = async () => {
    for (let i = 0; i < 12; i++) { t.mock.timers.tick(6 * MINUTE); await Mail.flush(b); }
    assert.equal(queued().length, 1);
    assert.equal(fake.log.notify.filter((n) => /was not delivered/.test(n.title)).length, 0);
  };
  await Mail.hold(b, "wait", "home");
  fake.terminals = [];
  // Another window holds the start of the chat.
  const lock = join(fake.home, ".herdr", "bots-state", "send-scout-home.lock");
  mkdirSync(lock, { recursive: true });
  const real = fake.commands;
  fake.commands = new Proxy(real, { get: (all, name) => (/(^|[\\/])sleep(\.exe)?$/.test(String(name)) ? () => ({ code: 0, stdout: "", stderr: "" }) : all[name]) });
  await many();
  // The program it takes is not installed.
  b.agent = "opencode";
  await many();
});

test("a long status mail carries its beginning itself, for a bot that does not open the file", async () => {
  const { Mail, b, to } = await pair();
  const text = `[Herdr from Clerk · status] Nightly report\nTHE-BEGINNING ${long(40000)}`;
  assert.equal(await Mail.mail(b, text), "sent");
  const [note] = to("scout");
  assert.ok(note.startsWith("[Herdr from Clerk · status] Nightly report\nTHE-BEGINNING "), note.slice(0, 100));
  assert.ok(note.length > 1500 && note.length < 3000, `${note.length}`);
  assert.equal(readFileSync(namedFile(note), "utf8"), text);
  assert.match(note.slice(-400), /this same message/);
});

const HOUR = 3600000, DAY = 24 * HOUR;
/** A kept message `age` old. */
function kept(b, age, id) {
  const dir = join(b.home, "inbox"), name = `mail-${Date.now() - age}-${id}.md`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), "all of it");
  return { name, path: join(dir, name), there: () => existsSync(join(dir, name)) };
}
/**
 * The bot's session file: it was told of each of `files`, asked to read them, and what came back was
 * `gave(f)` (Claude Code's toolUseResult; a string: the read failed).
 */
function session(b, id, files, gave, named = []) {
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  const said = (f) => JSON.stringify({ type: "user", message: { content: `All of it is in ${b.home}/inbox/${f.name}` } });
  const asked = (f) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: f.name, name: "Read", input: { file_path: f.path } }] } });
  const came = (f) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: f.name, content: "...", is_error: typeof gave(f) === "string" }] }, toolUseResult: gave(f) });
  writeFileSync(join(dir, `${id}.jsonl`), [...named.map(said), ...files.flatMap((f) => [said(f), asked(f), came(f)])].join("\n") + "\n");
}
const whole = (f, content = "all of it") => ({ type: "text", file: { filePath: f.path, content, numLines: 1, startLine: 1, totalLines: 1 } });

// The file may be the only copy of the message: it goes once a session holds every word of it.
test("a kept message is removed once a session of the bot holds all of it, and by nothing else", async () => {
  const { Mail, b } = await pair();
  b.session = "sess-1";
  const read = kept(b, 2 * HOUR, "aaaaaaaa"), unread = kept(b, 2 * HOUR, "bbbbbbbb"), fresh = kept(b, 60000, "cccccccc");
  const failed = kept(b, 2 * HOUR, "dddddddd"), part = kept(b, 2 * HOUR, "eeeeeeee"), old = kept(b, 31 * DAY, "ffffffff");
  session(b, "sess-1", [read, fresh, failed, part], (f) => (f === failed ? "Error: File content (60000 tokens) exceeds maximum allowed tokens" : whole(f, f === part ? "all of" : "all of it")), [unread]);
  // At work, it may be reading still.
  fake.terminals = [{ address: "t-scout", state: "live", status: "working", labels: { bot: "scout", chat: "home" } }];
  await Mail.tidy(b);
  assert.deepEqual([read, unread, fresh, failed, part, old].map((f) => f.there()), [true, true, true, true, true, true]);
  fake.terminals = [{ ...fake.terminals[0], status: "idle" }];
  await Mail.tidy(b, Date.now() + 11 * 60000);
  assert.deepEqual([read, unread, fresh, failed, part, old].map((f) => f.there()), [false, true, true, true, true, true]);
  await Mail.tidy(b, Date.now() + 90 * DAY);
  assert.deepEqual([unread, failed, part, old].map((f) => f.there()), [true, true, true, true], "no age removes the only copy");
});

test("a message held past a month is still in its file after it is delivered", async () => {
  const { Mail, b } = await pair();
  b.paused = true;
  await Mail.mail(b, `[Herdr from Clerk · handoff] Big\n${long(40000)}`);
  const dir = join(b.home, "inbox"), [name] = readdirSync(dir);
  b.paused = false;
  fake.terminals = [{ address: "t-scout", state: "live", status: "idle", labels: { bot: "scout", chat: "home" } }];
  fake.commands.hc = () => ({ code: 0, stdout: "", stderr: "" });
  await Mail.flush(b);
  await Mail.tidy(b, Date.now() + 40 * DAY);
  assert.ok(existsSync(join(dir, name)));
});

test("a kept message still waiting to be delivered is not removed", async () => {
  const { Mail, b } = await pair();
  b.paused = true;
  await Mail.mail(b, `[Herdr from Clerk · handoff] Big\n${long(40000)}`);
  const dir = join(b.home, "inbox"), [name] = readdirSync(dir);
  await Mail.tidy(b, Date.now() + 40 * DAY);
  assert.ok(existsSync(join(dir, name)));
});

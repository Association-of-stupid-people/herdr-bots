// history.js: a bot's conversations, with the hard data: 500 chats, a 100 MB session, broken lines.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync, appendFileSync, utimesSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot, PASS } from "./support/harness.mjs";

const H = await mod("bots/history.js");
const S = await mod("bots/store.js");

// New ids for each test: store.js remembers where a session's file is.
let round = 0;
beforeEach(() => { round++; });
const id = (n) => `00000000-0000-4000-8000-${String(round * 1000 + n).padStart(12, "0")}`;
const uid = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const user = (session, n, text, more = {}) => JSON.stringify({ parentUuid: n > 1 ? uid(n - 1) : null, type: "user", uuid: uid(n), sessionId: session, timestamp: `2026-12-01T10:0${n % 10}:00.000Z`, message: { role: "user", content: text }, ...more });
const bot = (session, n, text, tools = []) => JSON.stringify({ parentUuid: uid(n - 1), type: "assistant", uuid: uid(n), sessionId: session, timestamp: `2026-12-01T10:0${n % 10}:00.000Z`, message: { role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...tools] } });
const result = (session, n, text) => JSON.stringify({ type: "user", uuid: uid(n), sessionId: session, message: { role: "user", content: [{ type: "tool_result", content: text }] } });

let dir;
const project = () => join(fake.home, ".claude", "projects", "D--bots-scout");
function write(n, lines, at) {
  const path = join(project(), `${id(n)}.jsonl`);
  writeFileSync(path, lines.join("\n") + "\n");
  if (at) utimesSync(path, at / 1000, at / 1000);
  return path;
}
async function scout(chats, meta = {}) {
  reset();
  dir = await makeBot("scout", { chats, ...meta });
  mkdirSync(project(), { recursive: true });
  return (await S.listBots())[0];
}
const chat = (n, title = `Chat ${n}`, more = {}) => ({ id: `c${n}`, title, session: id(n), created: "2026-11-01T00:00:00", ...more });

test("500 chats are listed with their times by two programs at most, and the shown ones' last words by one", async () => {
  const b = await scout(Array.from({ length: 500 }, (_, i) => chat(i + 1)), { closed: [{ ...chat(900, "Closed"), agent: "claude" }] });
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  for (let n = 1; n <= 500; n += 2) write(n, [user(id(n), 1, `question ${n}`), bot(id(n), 2, `answer ${n}`), "{ torn"], t0 + n * 60000);
  write(900, ["not json at all"], t0 + 1e8);
  fake.log.exec.length = 0;
  const rows = await H.list(b);
  assert.equal(fake.log.exec.length, 1);
  assert.equal(rows.length, 502); // the Home Chat too
  assert.deepEqual(rows.slice(0, 3).map((r) => [r.chat, r.closed, r.at]), [["c900", true, t0 + 1e8], ["c499", false, t0 + 499 * 60000], ["c497", false, t0 + 497 * 60000]]);
  assert.equal(rows.find((r) => r.chat === "c2").path, null);
  fake.log.exec.length = 0;
  const shown = await H.previews(rows.slice(0, 30));
  assert.equal(fake.log.exec.length, 1);
  assert.deepEqual([shown.get("c499").role, shown.get("c499").text], ["bot", "answer 499"]);
  assert.equal(shown.get("c900"), undefined);
  assert.equal((await H.previews([rows.find((r) => r.chat === "c497")])).get("c497").text, "answer 497", "one file alone too");
});

test("the last words are found behind what tools gave back", async () => {
  const b = await scout([chat(1)]);
  write(1, [user(id(1), 1, "run it"), bot(id(1), 2, "Đang chạy"), bot(id(1), 3, "", [{ type: "tool_use", name: "Bash", input: { command: "ls" } }]), result(id(1), 4, "x".repeat(3000))]);
  assert.equal((await H.previews(await H.list(b))).get("c1").text, "Đang chạy");
});

test("the last words are read from the end: a long tail costs no more than a short one", async () => {
  const rows = [];
  const b = await scout([chat(1), chat(2)]);
  for (const n of [1, 2]) write(n, Array.from({ length: 200 }, (_, i) => (i % 2 ? bot(id(n), i + 1, `answer ${i}`) : user(id(n), i + 1, `question ${i}`))));
  rows.push(...(await H.list(b)));
  const real = JSON.parse;
  let parsed = 0, shown;
  JSON.parse = (...a) => { parsed++; return real(...a); };
  try { shown = await H.previews(rows); } finally { JSON.parse = real; }
  assert.deepEqual([shown.get("c1").text, shown.get("c2").text], ["answer 199", "answer 199"]);
  assert.ok(parsed <= 10, `${parsed} lines parsed for two chats`);
});

test("titles and words said are found with or without accents; what tools printed and the file's own fields are not", async () => {
  const b = await scout([chat(1, "Hóa đơn điện"), chat(2), chat(3), chat(4)]);
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  write(1, [user(id(1), 1, "hello")], t0);
  write(2, [user(id(2), 1, "[Herdr time: 2026-12-01 10:00]\nGửi HÓA ĐƠN cho khách giúp tôi"), bot(id(2), 2, 'Đã gửi "hoá đơn" rồi.'), "{ broken \"type\":\"user\" hoa don"], t0 + 1000);
  write(3, [user(id(3), 1, "nothing"), result(id(3), 2, "hoa don in a tool's output"), bot(id(3), 3, "ok")], t0 + 2000);
  write(4, [bot(id(4), 2, `${"padding ".repeat(9000)}số hóa đơn là 42 ${"more ".repeat(100)}`)], t0 + 3000);
  const found = await H.search(b, "hoa don");
  assert.deepEqual(found.rows.map((r) => r.chat), ["c1", "c4", "c2"], "the title first, then the newest");
  assert.deepEqual([found.searched, found.total, found.partial], [4, 4, false]);
  const two = found.rows.find((r) => r.chat === "c2");
  assert.deepEqual(two.hits.map((h) => [h.role, h.id]), [["bot", `${uid(2)}-0`], ["user", uid(1)]]);
  assert.match(two.hits[1].snippet, /^Gửi HÓA ĐƠN cho khách/);
  assert.equal(two.hits[1].snippet.slice(...two.hits[1].ranges[0]), "HÓA");
  assert.match(found.rows.find((r) => r.chat === "c4").hits[0].snippet, /hóa đơn là 42/);
  assert.deepEqual((await H.search(b, "assistant")).rows, [], "a field of the file, not a word said");
  assert.equal((await H.search(b, '"hoá đơn" rồi')).rows[0].chat, "c2", "quotes are searched as they are");
  for (const odd of ["a.*b", "(", "[", "\\", "$1", "it's"]) assert.deepEqual((await H.search(b, odd)).rows, [], odd);
});

test("a 100 MB conversation is searched in time, cut and exported without being read into the mod", async () => {
  const b = await scout([chat(1), chat(2)]);
  const path = write(1, [user(id(1), 1, "first words"), bot(id(1), 2, "kim cương ở đầu")]);
  const block = [];
  for (let i = 0; i < 200; i++) block.push(result(id(1), 3, "z".repeat(5000)), bot(id(1), 4, `filler ${"lorem ipsum ".repeat(20)}`));
  const text = block.join("\n") + "\n";
  for (let size = 0; size < 100e6; size += text.length) appendFileSync(path, text);
  appendFileSync(path, [user(id(1), 5, "câu hỏi cuối"), bot(id(1), 6, "trả lời cuối")].join("\n") + "\n");
  write(2, [user(id(2), 1, "small")]);
  let t = Date.now();
  const found = await H.search(b, "kim cuong");
  assert.deepEqual([found.rows[0]?.chat, found.partial], ["c1", false]);
  assert.ok(Date.now() - t < 20000, `search took ${Date.now() - t} ms`);
  t = Date.now();
  const many = await H.search(b, "lorem ipsum kim");
  assert.deepEqual([many.rows.length, many.partial], [0, false]);
  assert.deepEqual((await H.search(b, "cau hoi cuoi")).rows.map((r) => r.chat), ["c1"]);
  assert.ok(Date.now() - t < 12000, `two searches of several words took ${Date.now() - t} ms`);
  t = Date.now();
  assert.equal((await H.previews(await H.list(b))).get("c1").text, "trả lời cuối");
  assert.ok(Date.now() - t < 5000, `previews took ${Date.now() - t} ms`);
  const made = await H.markdown(b, "c1");
  assert.equal(made.cut, true);
  assert.ok(made.markdown.length < 5e6 && made.markdown.includes("trả lời cuối") && !made.markdown.includes("kim cương"));
  assert.ok(!made.markdown.includes("zzzzzzzzzz"), "nothing a tool printed");
  const forked = await H.fork(b, "c1", `${uid(2)}-0`);
  const copy = join(project(), `${(await S.listBots())[0].chats.find((c) => c.id === forked.chat).session}.jsonl`);
  assert.ok(existsSync(copy));
});

test("a search whose file can't be read says it looked at part", async () => {
  const b = await scout([chat(1), chat(2)]);
  write(1, [user(id(1), 1, "kim")]);
  const gone = write(2, [user(id(2), 1, "kim")]);
  // There when the chats are listed, gone when they are read.
  fake.tools = { sh: (args) => { if (String(args[1]).includes("#grep failed")) rmSync(gone, { force: true }); return PASS; } };
  const found = await H.search(b, "kim");
  assert.deepEqual([found.partial, found.searched], [true, 0]);
});

test("a search can be left off between its steps, and says it looked at part", async () => {
  const b = await scout(Array.from({ length: 100 }, (_, i) => chat(i + 1)));
  for (let n = 1; n <= 100; n++) write(n, [user(id(n), 1, "kim")]);
  let steps = 0;
  const found = await H.search(b, "kim", { stop: () => steps >= 1, onRows: (rows) => { if (rows.length) steps++; } });
  assert.deepEqual([found.partial, found.total], [true, 100]);
  assert.ok(found.searched >= 40 && found.searched < 100, `${found.searched}`);
});

test("a chat is given a new name; the Home Chat keeps its own", async () => {
  const b = await scout([chat(1)], { closed: [{ ...chat(2), agent: "claude" }] });
  assert.equal(await H.rename(b, "c1", "  Báo cáo \n tuần "), "Báo cáo tuần");
  await H.rename(b, "c2", "Cũ");
  const now = (await S.listBots())[0];
  assert.deepEqual([now.chats[0].title, now.closed[0].title], ["Báo cáo tuần", "Cũ"]);
  await assert.rejects(H.rename(b, "home", "x"), /keeps its name/);
  await assert.rejects(H.rename(b, "c1", "  "), /Give it a name/);
});

test("a fork holds the conversation up to a message, and the original is not touched", async () => {
  const b = await scout([chat(1, "Gốc")]);
  const header = JSON.stringify({ type: "mode", sessionId: id(1) });
  const use = bot(id(1), 4, "", [{ type: "tool_use", name: "Bash", input: { command: "ls" } }]);
  const path = write(1, [header, user(id(1), 1, "một"), bot(id(1), 2, "ALPHA"), user(id(1), 3, "hai"), use, result(id(1), 5, "out"), bot(id(1), 6, "BETA"), user(id(1), 7, "ba"), bot(id(1), 8, "GAMMA")]);
  const before = readFileSync(path);
  const sessionOf = async (made) => (await S.listBots())[0].chats.find((c) => c.id === made.chat);
  const lines = (c) => readFileSync(join(project(), `${c.session}.jsonl`), "utf8").trim().split("\n").map(JSON.parse);

  // From the answer that used a tool: the whole of that turn.
  const a = await H.fork(b, "c1", `${uid(4)}-0`);
  const ca = await sessionOf(a);
  assert.deepEqual([ca.title, a.draft, ca.forkedFrom.chat], ["Gốc · fork", "", "c1"]);
  assert.notEqual(ca.session, id(1));
  assert.deepEqual(lines(ca).map((l) => l.uuid ?? l.type), ["mode", uid(1), uid(2), uid(3), uid(4), uid(5), uid(6)]);
  assert.ok(lines(ca).every((l) => l.sessionId === ca.session), "it is its own session");
  // From a message of the owner's: up to before it, to be written again.
  const m = await H.fork(b, "c1", uid(3), "Thử lại");
  assert.equal(m.draft, "hai");
  assert.deepEqual(lines(await sessionOf(m)).map((l) => l.uuid ?? l.type), ["mode", uid(1), uid(2)]);
  // Before the first message there is nothing to copy: a new, empty chat with the words.
  const first = await H.fork(b, "c1", uid(1));
  assert.equal(first.draft, "một");
  assert.ok(!existsSync(join(project(), `${(await sessionOf(first)).session}.jsonl`)));
  assert.deepEqual(readFileSync(path), before, "not a byte of the original");

  await assert.rejects(H.fork(b, "c1", uid(99)), /isn't in the conversation/);
  await assert.rejects(H.fork(b, "c1", "step-1"), /nothing to fork/);
  // While it works, the turn being written can't be forked; an earlier one can.
  fake.terminals.push({ address: "t1", state: "live", status: "working", labels: { bot: "scout", chat: "c1" } });
  await assert.rejects(H.fork(b, "c1", `${uid(8)}-0`), /still working/);
  assert.equal((await H.fork(b, "c1", `${uid(2)}-0`)).draft, "");
});

test("a chat becomes Markdown, and a copy never replaces one", async () => {
  const b = await scout([chat(1, "Kế hoạch: tuần/1")]);
  write(1, [user(id(1), 1, "[Herdr time: 2026-12-01 10:00]\n<herdr_context>\nsecret context\n</herdr_context>\nLên kế hoạch"), "{ torn", bot(id(1), 2, "Đây là kế hoạch:\n\n1. Một", [{ type: "tool_use", name: "Bash", input: { description: "List `files`" } }]), result(id(1), 3, "output"), bot(id(1), 4, "Xong."), bot(id(1), 5, "No response requested.")]);
  const { markdown, cut } = await H.markdown(b, "c1");
  assert.equal(cut, false);
  assert.match(markdown, /^# Kế hoạch: tuần\/1\n\nScout · exported /);
  assert.match(markdown, /## You · 2026-12-01 \d\d:01\n\nLên kế hoạch\n\n## Scout/);
  assert.match(markdown, /1\. Một\n\n- \*Bash\*: no result\n\nXong\.\n$/);
  assert.ok(!markdown.includes("secret context") && !/^output$/m.test(markdown));
  const out = join(fake.home, "out");
  mkdirSync(out);
  const one = await H.exportTo(b, "c1", out), two = await H.exportTo(b, "c1", out);
  assert.deepEqual([one.path.split("/").pop(), two.path.split("/").pop()], ["Scout - Kế hoạch tuần 1.md", "Scout - Kế hoạch tuần 1 (2).md"]);
  assert.equal(readFileSync(two.path, "utf8").split("\n")[0], "# Kế hoạch: tuần/1");
});

test("the last messages of a chat are given with what a fork takes", async () => {
  const b = await scout([chat(1, "a")]);
  write(1, [user(id(1), 1, "một"), bot(id(1), 2, "hai"), result(id(1), 3, "output"), user(id(1), 4, "ba   bốn\nnăm"), bot(id(1), 5, "", [{ type: "tool_use", name: "Bash", input: {} }]), bot(id(1), 6, "sáu")]);
  const all = await H.messages(b, "c1");
  assert.deepEqual(all.map((m) => [m.role, m.text, m.id]), [["user", "một", uid(1)], ["bot", "hai", `${uid(2)}-0`], ["user", "ba bốn năm", uid(4)], ["bot", "sáu", `${uid(6)}-0`]]);
  assert.ok(all.every((m) => m.at > 0));
  assert.deepEqual((await H.messages(b, "c1", 2)).map((m) => m.text), ["ba bốn năm", "sáu"]);
  // An id from here is one that fork takes.
  const made = await H.fork(b, "c1", all[1].id);
  assert.ok(made.chat);
  assert.deepEqual(await H.messages(await scout([chat(9, "empty")]), "c9"), []);
});

// ---- messages as they really arrive, and as Claude Code really writes them ----

// What a line of a real session carries beside the words.
const REAL = { userType: "external", cwd: "C:\\Users\\x\\.herdr\\bots\\scout", version: "2.1.358", gitBranch: "main" };
const usage = { input_tokens: 3, cache_creation_input_tokens: 120, cache_read_input_tokens: 9000, ephemeral_5m_input_tokens: 0, output_tokens: 40, service_tier: "standard" };
const realUser = (session, n, content, more = {}) => user(session, n, content, { ...REAL, ...more });
const realBot = (session, n, text, tools = []) => JSON.stringify({ parentUuid: uid(n - 1), ...REAL, type: "assistant", uuid: uid(n), sessionId: session, timestamp: `2026-12-01T10:0${n % 10}:00.000Z`, message: { model: "claude", role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...tools], usage } });
const CONTEXT = "<herdr_context>\nsecret rider walrusfree\n</herdr_context>\n";
const timed = (text) => `[Herdr time: 2026-12-01 10:00 Tue]\n${CONTEXT}${text}`;
const pasted = (text) => `<pasted_content id="f7c2">\n${timed(text)}\n</pasted_content id="f7c2">`;
const hc = (text) => `<hc from="atlas">${timed(text)}</hc>`;
const sessionOf = async (made) => (await S.listBots())[0].chats.find((c) => c.id === made.chat);

test("a message Herdr typed into a running chat is found, previewed, exported and given back by a fork", async () => {
  const b = await scout([chat(1), chat(2), chat(3)]);
  write(1, [realUser(id(1), 1, "start"), realBot(id(1), 2, "ok"), realUser(id(1), 3, pasted("Đặt lịch zeppelin ngày mai")), realBot(id(1), 4, "Xong")]);
  write(2, [realUser(id(2), 1, hc("narwhal báo cáo"))]);
  write(3, [JSON.stringify({ ...REAL, type: "attachment", uuid: uid(1), sessionId: id(3), timestamp: "2026-12-01T10:01:00.000Z", attachment: { type: "queued_command", commandMode: "prompt", prompt: hc("follow-up while it works: axolotl") } })]);
  for (const [word, c, text] of [["zeppelin", "c1", /^Đặt lịch zeppelin/], ["narwhal", "c2", /^narwhal báo cáo$/], ["axolotl", "c3", /^follow-up while/]]) {
    const found = await H.search(b, word);
    assert.deepEqual(found.rows.map((r) => r.chat), [c], word);
    assert.match(found.rows[0].hits[0].snippet, text, word);
  }
  // What rode along is not what was said.
  assert.deepEqual((await H.search(b, "walrusfree")).rows, []);
  assert.deepEqual((await H.search(b, "pasted content")).rows, []);
  const shown = await H.previews(await H.list(b));
  assert.equal(shown.get("c2").text, "narwhal báo cáo");
  const { markdown } = await H.markdown(b, "c1");
  assert.match(markdown, /## You · [^\n]*\n\nĐặt lịch zeppelin ngày mai\n/);
  assert.ok(!markdown.includes("pasted_content") && !markdown.includes("walrusfree"));
  assert.equal((await H.fork(b, "c1", uid(3))).draft, "Đặt lịch zeppelin ngày mai");
});

test("words that also stand in the file's own fields are found however long ago they were said", async () => {
  const b = await scout([chat(1)]);
  const lines = [realUser(id(1), 1, "cache token standard version em an scout main")];
  for (let n = 1; n <= 20; n++) lines.push(realBot(id(1), 2 * n, `reply ${n}`), realUser(id(1), 2 * n + 1, `question ${n}`));
  write(1, lines);
  for (const word of ["cache", "token", "standard", "version", "em", "an", "scout", "main", "cache version", "em token"]) {
    const found = await H.search(b, word);
    assert.deepEqual(found.rows.map((r) => [r.chat, r.hits.map((h) => h.id)]), [["c1", [uid(1)]]], word);
  }
});

test("letters of other languages, and accents stored apart from their letter, are found", async () => {
  const b = await scout([chat(1)]);
  write(1, [realUser(id(1), 1, "über señor façade"), realBot(id(1), 2, "안녕하세요 Ирина ỹ"), realUser(id(1), 3, "Hóa đơn tiền điện".normalize("NFD")), realBot(id(1), 4, "Київ, йогурт")]);
  for (const [query, word] of [["uber", "über"], ["über", "über"], ["senor facade", "señor"], ["안녕", "안녕"], ["ирина", "Ирина"], ["йогурт", "йогурт"], ["hoa don", "Hóa"], ["hóa đơn điện", "Hóa"]]) {
    const hit = (await H.search(b, query)).rows[0]?.hits[0];
    assert.ok(hit, query);
    assert.equal(hit.snippet.slice(...hit.ranges[0]), word, query);
  }
});

test("a chat that was closed is forked and exported as itself; one that isn't there is an error", async () => {
  const b = await scout([chat(1)], { session: id(9), closed: [{ ...chat(3, "Cũ"), agent: "claude" }] });
  write(9, [user(id(9), 1, "the home chat"), bot(id(9), 2, "HOME-ANSWER")]);
  write(3, [user(id(3), 1, "closed words"), bot(id(3), 2, "CLOSED-ANSWER"), user(id(3), 3, "again")]);
  const found = await H.search(b, "closed words");
  const made = await H.fork(b, "c3", found.rows[0].hits[0].id);
  assert.equal(made.draft, "closed words");
  const answered = await H.fork(b, "c3", `${uid(2)}-0`);
  const copy = readFileSync(join(project(), `${(await sessionOf(answered)).session}.jsonl`), "utf8");
  assert.ok(copy.includes("CLOSED-ANSWER") && !copy.includes("HOME-ANSWER"));
  assert.equal((await sessionOf(answered)).title, "Cũ · fork");
  assert.match((await H.markdown(b, "c3")).markdown, /CLOSED-ANSWER/);
  for (const what of [H.fork(b, "gone", uid(1)), H.markdown(b, "gone"), H.exportTo(b, "gone", fake.home)]) await assert.rejects(what, /isn't there/);
  assert.deepEqual(await H.messages(b, "gone"), []);
});

test("a session written in a way not known is said to be so: no whole copy, no empty one", async () => {
  const changes = {
    "another type for the owner": (l) => l.replace('"type":"user"', '"type":"human"'),
    "a space after the colon": (l) => l.replace('"type":"assistant"', '"type": "assistant"'),
    "another type for both": (l) => l.replace('"type":"user"', '"type":"human"').replace('"type":"assistant"', '"type":"model"'),
  };
  for (const [what, change] of Object.entries(changes)) {
    round++; // new ids: store.js remembers where a session is
    const b2 = await scout([chat(1)]);
    write(1, [user(id(1), 1, "một"), bot(id(1), 2, "ALPHA"), user(id(1), 3, "hai"), bot(id(1), 4, "BETA")].map(change));
    for (const from of [`${uid(2)}-0`, uid(3), `${uid(4)}-0`]) {
      await assert.rejects(H.fork(b2, "c1", from), /can't read|isn't in the conversation/, `${what}, from ${from}`);
    }
    assert.equal((await S.listBots())[0].chats.length, 1, `${what}: no chat was made`);
    await assert.rejects(H.markdown(b2, "c1"), /can't read/, what);
  }
});

// The forms review4c wrote into commands, and what only looks like them.
const SECRETS = [
  'curl -H "Authorization: Bearer SECRET01abcdef" https://x.test', 'curl -H "Authorization: token SECRET02abcdef" https://x.test',
  'curl -H "X-API-Key: SECRET03abcdef" https://x.test', "curl -u admin:SECRET04abcdef https://x.test",
  'export PASSWORD="SECRET05abcdef"', "export API_TOKEN='SECRET06abcdef'", "gh auth login --with-token <<< SECRET07abcdef",
  "tool --password SECRET08abcdef", "tool --token=SECRET09abcdef", "mysql -u root -pSECRET10abcdef db",
  "export AWS_SECRET_ACCESS_KEY=SECRET11abcdef", "export ANTHROPIC_API_KEY=sk-ant-api03-SECRET12abcdef",
  "git clone https://SECRET13abcdef@github.com/a/b.git", "export GITLAB=glpat-SECRET14abcdefgh", "aws configure set aws_access_key_id AKIASECRET15ABCDEFG",
  '{"password": "SECRET16abcdef"}', "curl 'https://x.test/?token=SECRET17abcdef'", "sshpass -p SECRET18abcdef ssh host",
];
const HARMLESS = [
  "grep -r monkey=banana .", "sort --key=2,3 data.txt", "xdotool key=Return", "The key= field names it, and token=value shows the shape.",
  "Basic authentication and a Bearer token are two ways in.", "Use --password to set it, or -u user:group for docker.", "max_tokens=4096 and PWD=/home/kim",
  "ssh://git@github.com/a/b.git, a risk-assessment-tool-2026 and task-runner-config-7", "Password: see the manager.", "export TOKEN=$GITHUB_TOKEN", "mkdir -p /tmp/x && ssh -p 2222 host",
];
const call = (callId, name, input) => ({ type: "tool_use", id: callId, name, input });
const answer = (session, n, callId, content, isError) => JSON.stringify({ type: "user", uuid: uid(n), sessionId: session, message: { role: "user", content: [{ type: "tool_result", tool_use_id: callId, content, ...(isError ? { is_error: true } : {}) }] } });
const NOTE = /Secrets may remain: read this file before you share it\./;

test("an export holds the conversation, and a tool step only by its name and how it ended", async () => {
  const b = await scout([chat(1)]);
  write(1, [user(id(1), 1, timed("[Herdr result: digest]\nthree things")),
    bot(id(1), 2, "Để tôi xem", [call("t1", "Bash", { command: "cat CMDWORD", description: "DESCWORD" })]), answer(id(1), 3, "t1", "OUTWORD"),
    bot(id(1), 4, "", [call("t2", "Read", { file_path: "/PATHWORD" })]), answer(id(1), 5, "t2", "no such file", true),
    bot(id(1), 6, "", [call("t3", "Edit", { file_path: "/x" })]), answer(id(1), 7, "t3", "The user doesn't want to proceed with this tool use.", true),
    bot(id(1), 8, "Đang tìm", [call("t4", "Grep", { pattern: "PATTERNWORD" })]),
    user(id(1), 9, timed("[Herdr item #2 answered]\nyes, go")), user(id(1), 1, timed("mine"), { uuid: uid(20) })]);
  const { markdown } = await H.markdown(b, "c1");
  assert.match(markdown, NOTE);
  assert.match(markdown, /commands and their output are left out/);
  assert.match(markdown, /## Herdr · [^\n]*\n\n\[Herdr result: digest\]/);
  assert.match(markdown, /## You · [^\n]*\n\n\[Herdr item #2 answered\]/);
  assert.match(markdown, /Để tôi xem\n\n- \*Bash\*: done\n- \*Read\*: failed\n- \*Edit\*: not allowed\n\nĐang tìm\n\n- \*Grep\*: no result\n/);
  assert.doesNotMatch(markdown, /CMDWORD|DESCWORD|OUTWORD|PATHWORD|PATTERNWORD|no such file/);

  const full = (await H.markdown(b, "c1", { commands: true })).markdown;
  assert.match(full, NOTE);
  assert.doesNotMatch(full, /left out/);
  assert.match(full, /- \*Bash\*: done\n\n```\ncat CMDWORD\n```\n\nOutput:\n\n```\nOUTWORD\n```/);
  assert.match(full, /PATHWORD[\s\S]*no such file[\s\S]*PATTERNWORD/);
});

test("known kinds of secrets are hidden with a mark, in the words and in commands and output; plain text is left", async () => {
  const b = await scout([chat(1)]);
  const long = "x".repeat(30000);
  write(1, [user(id(1), 1, [...SECRETS, ...HARMLESS].join("\n")),
    bot(id(1), 2, "OK, the key is sk-live-SECRET20abcdef", SECRETS.map((c, i) => call(`s${i}`, "Bash", { command: c }))),
    ...SECRETS.map((c, i) => answer(id(1), 3 + i, `s${i}`, [{ type: "text", text: `ran: ${c}\n\`\`\`` }])),
    bot(id(1), 30, "", [call("big", "Bash", { command: "yes" })]), answer(id(1), 31, "big", long),
    bot(id(1), 32, "", [call("key", "Bash", { command: "cat id_rsa" })]), answer(id(1), 33, "key", "-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET21abcdef\n-----END OPENSSH PRIVATE KEY-----")]);
  for (const commands of [false, true]) {
    const { markdown } = await H.markdown(b, "c1", { commands });
    assert.deepEqual([...new Set(markdown.match(/SECRET\d\d/g) ?? [])], [], String(commands));
    assert.match(markdown, /the key is \[hidden\]/);
    for (const line of HARMLESS) assert.ok(markdown.includes(line), `changed: ${line}`);
    assert.ok(!markdown.includes(long));
    if (commands) assert.match(markdown, /sshpass -p \[hidden\] ssh host[\s\S]*too long to include/);
  }
  const out = join(fake.home, "out");
  mkdirSync(out);
  assert.match(readFileSync((await H.exportTo(b, "c1", out, { commands: true })).path, "utf8"), /ran: /);
});

test("hiding secrets stays quick on a long line with no breaks", async () => {
  const { hide } = await mod("bots/secrets.js");
  const t = Date.now();
  for (const piece of ["x", "a.", "abc+", "keytoken", "authorization: ", "mysql curl login "]) hide(piece.repeat(200000 / piece.length));
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
});

test("what an API answered with an error is found, as it is shown", async () => {
  const b = await scout([chat(1)]);
  write(1, [user(id(1), 1, "go"), JSON.stringify({ type: "system", subtype: "api_error", uuid: uid(2), sessionId: id(1), timestamp: "2026-12-01T10:02:00.000Z", error: { message: "Overloaded: quokka" } })]);
  const found = await H.search(b, "quokka");
  assert.deepEqual(found.rows.map((r) => r.hits.map((h) => h.snippet)), [["Overloaded: quokka"]]);
});

test("the paths given can be read by the app itself", async () => {
  const b = await scout([chat(1)]);
  const path = write(1, [user(id(1), 1, "hello")]);
  const row = (await H.list(b)).find((r) => r.chat === "c1");
  assert.equal(readFileSync(row.path, "utf8"), readFileSync(path, "utf8"));
});

test("500 chats among 200 project folders are listed without looking into every folder for every chat", async () => {
  const b = await scout(Array.from({ length: 500 }, (_, i) => chat(i + 1)));
  for (let n = 1; n <= 500; n++) write(n, [user(id(n), 1, "q")]);
  for (let f = 0; f < 200; f++) mkdirSync(join(fake.home, ".claude", "projects", `D--other-${f}`), { recursive: true });
  const t = Date.now();
  const rows = await H.list(b);
  assert.equal(rows.filter((r) => r.path).length, 500);
  assert.ok(Date.now() - t < 5000, `listing took ${Date.now() - t} ms`);
});

// A plain reading of every message, as the check on the search: what was put in the files, folded here.
test("random conversations: the search finds what a plain full scan finds", async () => {
  let seed = Number(process.env.HB_SEED) || 20261225;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = (list) => list[rand(list.length)];
  const plainly = (text) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/đ/g, "d");
  const WORDS = ["an", "a", "em", "ở", "o", "đi", "di", "hóa", "hoá", "hoa", "đơn", "don", "báo", "cáo", "cache", "token", "scout", "main", "id", "pasted", "content", "herdr", "time", "tue", "text", "type", "user", "version", "n", "nn", "über", "x\\ny", "C:\\new", "\"quoted\"", "<b>", "tiền", "TIỀN", "Đã", "rồi", "안녕"];
  const sentence = () => Array.from({ length: 1 + rand(8) }, () => pick(WORDS)).join(pick([" ", " ", " ", "\n", "\t", ", ", ". "]));
  const b = await scout(Array.from({ length: 8 }, (_, i) => chat(i + 1, `T${i + 1}`)));
  const said = new Map(); // chat -> [[id, text]], oldest first
  for (let c = 1; c <= 8; c++) {
    const lines = [], mine = [];
    said.set(`c${c}`, mine);
    for (let n = 1, turns = 4 + rand(30); n <= turns; n++) {
      let words = sentence();
      if (rand(6) === 0) words = words.normalize("NFD");
      if (rand(2)) {
        const kind = rand(5);
        const content = kind === 0 ? pasted(words) : kind === 1 ? hc(words) : kind === 2 ? timed(words) : kind === 3 ? [{ type: "text", text: words }, { type: "text", text: (words = sentence()) && words }] : words;
        const text = kind === 3 ? content.map((p) => p.text).join("\n") : words;
        lines.push(realUser(id(c), n, content));
        if (!text.startsWith("<")) mine.push([uid(n), text]); // (the chat takes such a line for a program's: not shown, not found)
      } else {
        lines.push(realBot(id(c), n, words));
        mine.push([`${uid(n)}-0`, words]);
      }
      if (rand(4) === 0) lines.push(result(id(c), n, sentence()));
      if (rand(5) === 0) lines.push(realBot(id(c), n, "", [{ type: "tool_use", name: "Write", input: { file_path: "/x", content: sentence(), text: sentence() } }]));
      if (rand(6) === 0) lines.push(realUser(id(c), n, sentence(), { isMeta: true }));
      if (rand(8) === 0) lines.push(`{ torn "type":"user" ${sentence().replace(/\n/g, " ")}`);
    }
    write(c, lines);
  }
  let some = 0;
  for (let round_ = 0; round_ < 120; round_++) {
    const query = Array.from({ length: 1 + rand(3) }, () => (rand(3) ? pick(WORDS) : plainly(pick(WORDS)))).join(" ");
    const wanted = plainly(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const expected = {};
    for (const [c, mine] of said) {
      const hits = mine.filter(([, text]) => wanted.every((w) => plainly(text).includes(w))).map(([i]) => i);
      if (hits.length) expected[c] = hits.slice(-3).reverse();
    }
    const found = await H.search(b, query);
    const got = Object.fromEntries(found.rows.filter((r) => r.hits.length).map((r) => [r.chat, r.hits.map((h) => h.id)]));
    assert.deepEqual(got, expected, `seed ${process.env.HB_SEED ?? 20261225}, search ${JSON.stringify(query)}`);
    some += Object.keys(expected).length;
  }
  assert.ok(some > 100, `${some}`);
});

test("a word said once is found behind many lines that only seem to say it, and in a very long message", async () => {
  const b = await scout([chat(1), chat(2)]);
  const printed = Array.from({ length: 200 }, (_, n) => realUser(id(1), 10 + n, `<local-command-stdout>okapi ${n}</local-command-stdout>`));
  write(1, [realUser(id(1), 1, "where is the okapi"), ...printed]);
  write(2, [realBot(id(2), 1, `${"filler ".repeat(100000)} quokka`)]);
  assert.deepEqual((await H.search(b, "okapi")).rows.map((r) => r.hits.map((h) => h.id)), [[uid(1)]]);
  assert.deepEqual((await H.search(b, "quokka filler")).rows.map((r) => r.chat), ["c2"]);
});

test("a step whose program fails or times out is left out, said to be, and the search goes on; each step says how far it is", async () => {
  const b = await scout(Array.from({ length: 100 }, (_, i) => chat(i + 1)));
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  for (let n = 1; n <= 100; n++) write(n, [user(id(n), 1, `needle ${n}`)], t0 + n * 60000);
  const commands = fake.commands, newest = id(100);
  // The step that reads the newest files is cut off.
  fake.commands = new Proxy(commands, { get: (all, name) => (/(^|[\\/])sh(\.exe)?$/.test(String(name)) && fake.log.exec.at(-1)?.args.some((a) => String(a).includes(newest) && /\.jsonl$/.test(String(a))) && String(fake.log.exec.at(-1).args[1]).includes("#file")
    ? () => Promise.reject(new Error("sh: timed out after 20000 ms")) : all[name]) });
  const steps = [];
  const found = await H.search(b, "needle", { budget: Infinity, limit: Infinity, onRows: (rows, at) => steps.push([rows.length, at.searched, at.total]) });
  assert.deepEqual([found.searched, found.total, found.partial], [60, 100, true]);
  assert.equal(found.rows.length, 60);
  assert.deepEqual(steps, [[0, 0, 100], [0, 0, 100], [40, 40, 100], [60, 60, 100]]);
});

// 60 MB of messages: words on every line cost little more than words on none (only the newest are read
// through). Timed against each other, so a busy machine slows both.
test("words said on every line of a large conversation are found about as fast as words said nowhere", async () => {
  const b = await scout([chat(1)]);
  const path = write(1, [user(id(1), 1, "first words")]);
  const block = [];
  for (let i = 0; i < 300; i++) block.push(user(id(1), 2, `hóa đơn của khách ${"lorem ipsum ".repeat(15)}`), bot(id(1), 3, `đã gửi hóa đơn cho khách ${"dolor sit amet ".repeat(60)}`));
  const text = block.join("\n") + "\n";
  for (let size = 0; size < 60e6; size += text.length) appendFileSync(path, text);
  const timed = async (words) => { const t = Date.now(), found = await H.search(b, words, { budget: Infinity }); return { ms: Date.now() - t, found }; };
  const none = await timed("zzz khong co"), every = await timed("hoa don khach");
  assert.equal(none.found.rows.length, 0);
  assert.deepEqual([every.found.partial, every.found.rows[0].hits.length], [false, 3]);
  assert.ok(every.ms < none.ms * 3 + 1500, `${every.ms} ms against ${none.ms} ms`);
});

test("the last words and the fork list are plain text: no markdown marks, and what only looks like one stays", async () => {
  const b = await scout([chat(1)]);
  const said = ["### Result 2", "", "**Xong** rồi, xem [bản ghi](https://x.test/a_b) và `__init__.py`.", "", "- [x] một", "- _hai_", "", "> trích", "",
    "```sh", "# ghi a * b", "```", "", "| a | b |", "|---|---|", "| 1 | 2 |", "", "~~bỏ~~ snake_case_name 2*3*4 *.log and *.tmp"].join("\n");
  write(1, [user(id(1), 1, "**Làm** đi"), bot(id(1), 2, said)]);
  const want = "Result 2 Xong rồi, xem bản ghi và __init__.py. một hai trích # ghi a * b a b 1 2 bỏ snake_case_name 2*3*4 *.log and *.tmp";
  assert.equal((await H.previews(await H.list(b))).get("c1").text, want);
  assert.deepEqual((await H.messages(b, "c1")).map((m) => m.text), ["Làm đi", want]);
  // And what a search quotes, with the words marked where they now stand.
  const [hit] = (await H.search(b, "Xong")).rows[0].hits;
  assert.doesNotMatch(hit.snippet, /###|`|\]\(|\*\*/);
  assert.equal(hit.snippet.slice(...hit.ranges[0]), "Xong");
});

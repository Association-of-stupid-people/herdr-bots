// A group driven in random order: posts (some while a member is at work), progress notes, tool calls,
// answers, hand-offs that ask a member again about one post, and a prompt that never arrives. Each
// finished answer is in the group exactly once, under the message it was asked last about, and no
// progress note ever is. HB_ROOM_SEEDS=2000 runs more orders than the tests do by default.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";

const SEEDS = Number(process.env.HB_ROOM_SEEDS) || 60;
const random = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
const projects = () => join(fake.home, ".claude", "projects", "p");

/** `sh` done here: the five scripts a group needs, without starting a program for each. */
function sh(args) {
  const script = String(args[1]), ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  if (script.includes('printf "%s\\n"')) { appendFileSync(args[4], `${args[3]}\n`); return ok(); }
  if (script.includes("api-request")) return ok(read(args.at(-1)).split("\n").filter(Boolean).slice(-400).join("\n"));
  if (script.includes('ls "$HOME"/.claude')) { const file = join(projects(), `${args.at(-1)}.jsonl`); return ok(existsSync(file) ? `${file.replaceAll("\\", "/")}\n` : ""); }
  if (script.includes("@@GROUP")) return ok(readdirSync(args[3]).map((id) => `\n@@GROUP\n${read(join(args[3], id, "group.json"))}`).join(""));
  const tail = /tail -n (\d+) "\$1"$/.exec(script);
  if (tail) return ok(read(args[3]).split("\n").filter(Boolean).slice(-Number(tail[1])).join("\n"));
  throw new Error(`a script this test does not know: ${script}`);
}

/** The two bots, made once: each order gets a group of its own. */
let made = null;
async function twoBots() {
  reset();
  const S = await mod("bots/store.js");
  await makeBot("scout"); await makeBot("clerk");
  mkdirSync(projects(), { recursive: true });
  return S.listBots();
}

async function run(seed) {
  const bots = await (made ??= twoBots());
  const chance = random(seed), some = (p) => chance() < p, pick = (list) => list[Math.floor(chance() * list.length)];
  const S = await mod("bots/store.js"), G = await mod("bots/groups.js");
  const g = await G.createGroup(`Room ${seed}`, bots), chat = G.roomChat(g);
  for (const b of bots) await S.joinRoom(b, chat, g.name);
  const real = fake.commands; // from here on: what posting and reading a group run
  fake.commands = new Proxy(real, { get: (all, name) => (/(^|[\\/])sh(\.exe)?$/.test(String(name)) ? sh : all[name]) });
  // A member as its own agent sees it: the prompts typed to it wait in `queue`; `asked` are those
  // the answer it is working on is for.
  const members = bots.map((b, n) => ({ slug: b.slug, name: b.name, address: `t${n}`, file: join(projects(), `${b.rooms.find((r) => r.id === chat).session}.jsonl`), queue: [], asked: [], typed: 0, at: "idle" }));
  const expected = [], history = [];
  let lines = 0, answers = 0, notes = 0, lost = 0;
  fake.commands.hc = (args) => {
    if (args[0] === "send") {
      const m = members.find((x) => x.address === args.at(-2)), text = args.at(-1);
      const post = /^Original human instruction \(room message ([\w-]+)/m.exec(text)[1];
      // Drawn from the member and its count, not from `chance`: one post types to both at once, in either order.
      if (random(seed * 1000 + members.indexOf(m) * 100 + m.typed++)() < 0.1) { lost++; history.push(`lost a prompt to ${m.slug}`); } else m.queue.push({ text, post });
    }
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const statuses = () => { fake.terminals = members.map((m) => ({ address: m.address, state: "live", status: m.at === "idle" && !m.queue.length ? "idle" : "working", labels: { bot: m.slug, chat } })); };
  const write = (m, line) => appendFileSync(m.file, `${JSON.stringify({ uuid: `${m.slug}-${lines++}`, timestamp: new Date().toISOString(), ...line })}\n`);
  const says = (m, text) => write(m, { type: "assistant", message: { content: [{ type: "text", text }] } });
  const uses = (m) => write(m, { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } });
  const begin = (m) => { const p = m.queue.shift(); write(m, { type: "user", message: { content: p.text } }); m.asked = [p]; m.at = "asked"; history.push(`${m.slug} begins ${p.post}`); };
  const cutIn = (m) => { const p = m.queue.shift(); write(m, { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", prompt: p.text } }); m.asked.push(p); m.at = "asked"; history.push(`${p.post} cuts in on ${m.slug}`); };
  const done = (m) => { expected.push({ name: m.name, text: m.answer, post: m.asked.at(-1).post }); m.asked = []; };
  const answer = (m) => {
    const other = members.find((x) => x !== m);
    m.answer = `answer ${++answers}${some(0.3) ? `, @${other.name} your turn` : ""}`;
    says(m, m.answer); m.at = "answered"; history.push(`${m.slug} answers ${answers}`);
  };
  const end = (m) => { done(m); m.at = "idle"; };
  const work = (m) => {
    if (m.at === "idle") { if (m.queue.length) begin(m); return; }
    if (m.at === "answered") {
      const next = chance();
      if (next < 0.25 && m.queue.length) { done(m); cutIn(m); } // asked again at once, mid-turn
      else { if (next > 0.8) uses(m); end(m); }
      return;
    }
    const next = chance();
    if (m.at === "tool" && m.queue.length && next < 0.45) cutIn(m);
    else if (next < 0.65) { if (some(0.7)) says(m, `note ${++notes}, @${members.find((x) => x !== m).name}`); uses(m); m.at = "tool"; }
    else answer(m);
  };
  const group = async () => (await G.listGroups()).find((x) => x.id === g.id);
  const turnsFile = join(G.groupsRoot(), g.id, "turns.json");
  /** A tick at which the oldest `aged(slug, n)` of a member's `n` turns are old enough to settle. */
  const tick = async (aged) => {
    statuses();
    const turns = JSON.parse(read(turnsFile) || "[]");
    const left = new Map(members.map((m) => [m.slug, aged(m.slug, turns.filter((t) => t.bot === m.slug).length)]));
    writeFileSync(turnsFile, JSON.stringify(turns.map((t) => { const n = left.get(t.bot); left.set(t.bot, n - 1); return n > 0 ? { ...t, at: t.at - 60000 } : t; })));
    await G.tick(await group(), bots);
  };
  let posts = 0;
  for (let step = 0; step < 60; step++) {
    const next = chance();
    if (next < 0.2 && posts < 6) {
      statuses();
      const to = pick(["@Scout", "@Clerk", "@Scout @Clerk"]);
      history.push(`post ${posts} to ${to}`);
      await G.post(await group(), `${to} question ${posts++}`, bots);
    } else if (next < 0.85) work(pick(members));
    else { const share = [chance(), chance()]; await tick((slug, n) => Math.floor(share[slug === "scout" ? 0 : 1] * (n + 1))); }
  }
  // Everybody finishes what they have, hand-offs included, and the group is read to the end.
  for (let round = 0; round < 200; round++) {
    for (const m of members) if (m.at !== "idle" || m.queue.length) work(m);
    if (members.every((m) => m.at === "idle" && !m.queue.length)) {
      await tick((_, n) => n);
      if (!JSON.parse(read(turnsFile) || "[]").length && members.every((m) => !m.queue.length)) break;
    }
  }
  const all = await G.messages(await group(), 1000);
  const seqs = new Map(all.filter((m) => m.author === "owner").map((m) => [m.id, m.seq]));
  const got = all.filter((m) => m.author !== "owner" && !m.line).map((m) => `${m.author.name} | ${m.text} | ${m.root}`).sort();
  fake.commands = real;
  assert.deepEqual(got, expected.map((e) => `${e.name} | ${e.text} | ${seqs.get(e.post)}`).sort(), `seed ${seed}: ${history.join("; ")}`);
  // Gone again, or every order would be slower than the one before it.
  for (const b of bots) { await S.leaveRoom(b, chat); b.rooms = []; }
  rmSync(join(G.groupsRoot(), g.id), { recursive: true, force: true });
  return { answers: expected.length, lost, notes };
}

test(`${SEEDS} random orders: each finished answer is posted once, a progress note never`, async () => {
  const total = { answers: 0, lost: 0, notes: 0 };
  for (let seed = 1; seed <= SEEDS; seed++) for (const [k, v] of Object.entries(await run(seed))) total[k] += v;
  assert.ok(total.answers > SEEDS && total.lost > 0 && total.notes > SEEDS, `the orders reach what they are for: ${JSON.stringify(total)}`);
});

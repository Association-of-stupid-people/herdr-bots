// A group driven in random order: posts (some while a member is at work), progress notes, tool calls,
// answers, hand-offs that ask a member again about one post, a prompt that never arrives, and Stop.
// Each finished answer is in the group exactly once, under the message it was asked about, and no
// progress note ever is its reply: a turn cut short, by the next question or by Stop, shows what it
// had said as that, once, under its own post. HB_ROOM_SEEDS=2000 runs more orders than the default.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot, idle } from "./support/harness.mjs";
import { quick } from "./support/inprocess.mjs";
import { part } from "./support/parts.mjs";

const { mine, of } = part(3); // the seeds, shared out among processes side by side

quick();

const SEEDS = Number(process.env.HB_ROOM_SEEDS) || 60;
const random = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
const projects = () => join(fake.home, ".claude", "projects", "p");

/** `sh` done here: the scripts a group needs, without starting a program for each. */
function sh(args) {
  const script = String(args[1]), ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  if (script.includes('cat "$1" >> "$2"')) { appendFileSync(args[4], read(args[3])); rmSync(args[3]); return ok(); } // a message's row
  if (script.includes("api-request")) return ok(read(args.at(-1)).split("\n").filter(Boolean).slice(-400).join("\n"));
  if (script.includes('ls "$HOME"/.claude')) { const file = join(projects(), `${args.at(-1)}.jsonl`); return ok(existsSync(file) ? `${file.replaceAll("\\", "/")}\n` : ""); }
  if (script.includes("@@GROUP")) return ok(readdirSync(args[3]).map((id) => `\n@@GROUP\n${read(join(args[3], id, "group.json"))}`).join(""));
  if (script.includes('command -v "$s"')) return ok(`${join(fake.bin, args.at(-1))}\n`); // Linux and macOS: where a program is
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
  // A member as its own agent sees it: the prompts typed to it wait in `queue`; `post` is the one it
  // was asked last, `said` its words since then, `acted`: a tool call came after them.
  const members = bots.map((b, n) => ({ slug: b.slug, name: b.name, address: `t${n}`, file: join(projects(), `${b.rooms.find((r) => r.id === chat).session}.jsonl`), queue: [], post: null, said: [], acted: false, typed: 0, at: "idle" }));
  const expected = [], history = [];
  let lines = 0, answers = 0, notes = 0, lost = 0, stops = 0;
  fake.commands.hc = (args) => {
    if (args[0] === "send") {
      const m = members.find((x) => x.address === args.at(-2)), text = args.at(-1);
      const post = /^Original human instruction \(room message ([\w-]+)/m.exec(text)[1];
      // Drawn from the member and its count, not from `chance`: one post types to both at once, in either order.
      if (random(seed * 1000 + members.indexOf(m) * 100 + m.typed++)() < 0.1) { lost++; history.push(`lost a prompt to ${m.slug}`); } else m.queue.push({ text, post });
    }
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const statuses = (waiting = true) => { fake.terminals = members.map((m) => ({ address: m.address, state: "live", status: m.at === "idle" && !(waiting && m.queue.length) ? "idle" : "working", labels: { bot: m.slug, chat } })); };
  const write = (m, line) => appendFileSync(m.file, `${JSON.stringify({ uuid: `${m.slug}-${lines++}`, timestamp: new Date().toISOString(), ...line })}\n`);
  const says = (m, text) => { write(m, { type: "assistant", message: { content: [{ type: "text", text }] } }); m.said.push(text); m.acted = false; };
  const uses = (m) => { write(m, { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } }); m.acted = true; };
  const asked = (m, p) => { m.post = p.post; m.said = []; m.acted = false; m.at = "asked"; };
  /** What the group is to show of the question `m` was on. `short`: how it was cut off, if it was. */
  const done = (m, short) => {
    if (!m.said.length) return;
    const text = short ? `${short} Before that it had said:\n\n${m.said.join("\n\n").replace(/^/gm, "> ")}` : m.said.at(-1);
    expected.push({ name: m.name, text, post: m.post, partial: Boolean(short) });
    m.said = [];
  };
  const begin = (m) => { const p = m.queue.shift(); write(m, { type: "user", message: { content: p.text } }); asked(m, p); history.push(`${m.slug} begins ${p.post}`); };
  const cutIn = (m) => {
    done(m, m.acted && "Got another message while working.");
    const p = m.queue.shift();
    write(m, { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", prompt: p.text } });
    asked(m, p); history.push(`${p.post} cuts in on ${m.slug}`);
  };
  const answer = (m) => {
    const other = members.find((x) => x !== m);
    says(m, `answer ${++answers}${some(0.3) ? `, @${other.name} your turn` : ""}`); m.at = "answered"; history.push(`${m.slug} answers ${answers}`);
  };
  const end = (m) => { done(m, false); m.at = "idle"; };
  const work = (m) => {
    if (m.at === "idle") { if (m.queue.length) begin(m); return; }
    if (m.at === "answered") {
      const next = chance();
      // Asked again mid-turn: at once, or after it went on to a tool call.
      if (next < 0.45 && m.queue.length) { if (next > 0.25) { uses(m); history.push(`${m.slug} goes on to a tool`); } cutIn(m); }
      else { if (next > 0.8) uses(m); end(m); }
      return;
    }
    const next = chance();
    if (m.at === "tool" && m.queue.length && next < 0.45) cutIn(m);
    else if (next < 0.65) { if (some(0.7)) says(m, `note ${++notes}, @${members.find((x) => x !== m).name}`); uses(m); m.at = "tool"; }
    else answer(m);
  };
  /** Stop, for the room or one member. Claude mostly says it was interrupted; queued messages go back to its box. */
  const stop = async (only) => {
    statuses(false);
    await G.stop(await group(), bots, only);
    await idle(); // what each was on is noted after Stop is done
    for (const m of members.filter((x) => !only || x.slug === only)) {
      m.queue = [];
      if (m.at === "idle") continue;
      const told = some(0.7);
      if (told) write(m, { type: "user", message: { content: "[Request interrupted by user]" } });
      history.push(`${m.slug} stopped${told ? "" : " without saying so"}`);
      done(m, (told || m.acted) && "Stopped."); m.at = "idle"; stops++;
    }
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
    } else if (next < 0.83) work(pick(members));
    else if (next < 0.86) await stop(some(0.5) ? pick(members).slug : undefined);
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
  const row = (name, partial, text, root) => `${name} | ${partial ? "so far" : "reply"} | ${text} | ${root}`;
  const got = all.filter((m) => m.author !== "owner" && !m.line).map((m) => row(m.author.name, m.partial, m.text, m.root)).sort();
  fake.commands = real;
  assert.deepEqual(got, expected.map((e) => row(e.name, e.partial, e.text, seqs.get(e.post))).sort(), `seed ${seed}: ${history.join("; ")}`);
  // Gone again, or every order would be slower than the one before it.
  for (const b of bots) { await S.leaveRoom(b, chat); b.rooms = []; }
  rmSync(join(G.groupsRoot(), g.id), { recursive: true, force: true });
  return { answers: expected.length, lost, notes, stops, short: expected.filter((e) => e.partial).length };
}

test(`${SEEDS} random orders, part ${mine + 1} of ${of}: each finished answer is posted once, a progress note never`, async () => {
  const total = { answers: 0, lost: 0, notes: 0, stops: 0, short: 0 };
  let ran = 0;
  for (let seed = mine + 1; seed <= SEEDS; seed += of, ran++) for (const [k, v] of Object.entries(await run(seed))) total[k] += v;
  assert.ok(total.answers > ran && total.lost > 0 && total.notes > ran && total.stops > ran / 2 && total.short > ran / 2, `the orders reach what they are for: ${JSON.stringify(total)}`);
});

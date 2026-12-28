// What a message to a running chat carries with it, and what getting it ready costs.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot, PASS } from "./support/harness.mjs";

// (Sessions of their own for each test: where a session's file is stays known.)
let tests = 0;
const session = (n) => `${String(n).repeat(8)}-0000-0000-0000-${String(tests).padStart(12, "0")}`;
const logged = (session, text) => {
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, `${session}.jsonl`), `${JSON.stringify({ type: "assistant", uuid: `u-${session}`, timestamp: new Date().toISOString(), message: { content: [{ type: "text", text }] } })}\n`);
};

/** A bot with a running Home Chat and a second chat that said something lately; hc records sends and when they came. */
async function scout() {
  reset();
  tests++;
  const SIDE = session(2);
  const dir = await makeBot("scout", { first: false, session: session(1), chats: [{ id: "c1", title: "Rivers", session: SIDE }, { id: "c2", title: "Never used", session: session(3) }] });
  const S = await mod("bots/store.js");
  await mod("bots/context.js"); await mod("bots/runs.js"); await mod("bots/work.js"); // what rides along
  const [b] = await S.listBots();
  fake.terminals = [{ address: "t-home", state: "live", status: "waiting", labels: { bot: "scout", chat: "home" } }];
  const sends = [];
  fake.commands.hc = (args) => {
    if (args[0] === "send") sends.push({ text: args[3], after: fake.log.exec.length });
    return { code: 0, stdout: "{}", stderr: "" };
  };
  logged(SIDE, "The longest is the Nile.");
  const state = join(fake.home, ".herdr", "bots-state", "scout");
  mkdirSync(state, { recursive: true });
  return { S, b, dir, state, sends, SIDE };
}
const put = (path, text) => writeFileSync(path, text);
const item = (dir, n, status, title) => put(join(dir, "items", `${n}.json`), JSON.stringify({ n, title, status }));

test("what changed rides along once, in the same order, and nothing that did not change", async () => {
  const { S, b, dir, state, sends } = await scout();
  await S.send(b, "one", "home", { owner: true });
  assert.match(sends[0].text, /other chats[\s\S]*chat:c1 {2}"Rivers"[\s\S]*last reply: "The longest is the Nile\."/);
  assert.doesNotMatch(sends[0].text, /Never used|SOUL|MEMORY|topic files|live work/);
  put(join(dir, "SOUL.md"), "# scout\n\nAnswer in one line.\n");
  put(join(dir, "MEMORY.md"), "# Memory\n- the owner likes rivers\n");
  put(join(dir, "memory", "rivers.md"), "Nile first.\n");
  item(dir, 1, "working", "Map the rivers");
  put(join(state, "results.jsonl"), `${JSON.stringify({ id: "r1", name: "daily", at: Date.now(), outcome: "done", text: "all quiet" })}\n`);
  put(join(state, "look-off"), "tell\n");
  await S.send(b, "two", "home", { owner: true });
  const text = sends[1].text;
  const order = ["[Herdr mark: soul]", "[Herdr mark: memory]", "Answer in one line.", "the owner likes rivers", "New: memory/rivers.md", 'item 1 "Map the rivers"'];
  let at = -1;
  for (const part of order) { const next = text.indexOf(part, at + 1); assert.ok(next > at, `${part} in order:\n${text}`); at = next; }
  assert.match(text, /all quiet/);
  assert.match(text, /Look around isn't available/);
  assert.doesNotMatch(text, /other chats/, "said already, and no different");
  assert.ok(text.endsWith("\n</herdr_context>\ntwo"), text.slice(-80));
  await S.send(b, "three", "home", { owner: true });
  assert.doesNotMatch(sends[2].text, /herdr_context/);
});

/** `sh` and `mkdir` answered after a moment each, counting how many are under way. */
function slow() {
  const seen = { running: 0, most: 0, ran: [], changed: Math.floor(Date.now() / 1000) };
  const answer = (name, args) => {
    const script = String(args[1] ?? ""), ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (script.includes('ls "$HOME"/.claude')) return ok(`/t/${args.at(-1)}.jsonl\n`);
    if (script.includes("api-request")) return ok(JSON.stringify({ type: "assistant", uuid: "u", timestamp: new Date().toISOString(), message: { content: [{ type: "text", text: "hello" }] } }));
    if (script.includes('stat -c "%Y %s"')) return ok(args.slice(3).map(() => `${seen.changed} 10`).join("\n"));
    return ok();
  };
  fake.commands = new Proxy(fake.commands, {
    get: (all, name) => (/(^|[\\/])(sh|mkdir)(\.exe)?$/.test(String(name)) ? (args) => (/command -v "?\$1/.test(String(args[1])) ? PASS : slowly(name, args)) : all[name]),
  });
  async function slowly(name, args) {
      seen.ran.push(`${String(name).split("/").pop()} ${String(args[1] ?? args[0]).replace(/\s+/g, " ").slice(0, 60)}`);
      seen.most = Math.max(seen.most, ++seen.running);
      await new Promise((r) => setTimeout(r, 20));
      seen.running--;
      return answer(name, args);
  }
  return seen;
}

test("getting a message ready starts few programs, and independent ones run together", async () => {
  const { S, b, dir, sends } = await scout();
  item(dir, 1, "working", "Map the rivers");
  const seen = slow();
  await S.send(b, "one", "home", { owner: true });
  seen.ran.length = 0; seen.most = 0;
  await S.send(b, "two", "home", { owner: true });
  assert.equal(sends.length, 2);
  const told = seen.ran.join("\n");
  assert.ok(seen.ran.length <= 3, `${seen.ran.length} programs:\n${told}`);
  assert.ok(seen.most >= 3, `${seen.most} at once:\n${told}`);
  // A chat whose file changed is read again, and no other.
  seen.ran.length = 0; seen.changed += 5;
  await S.send(b, "three", "home", { owner: true });
  assert.equal(seen.ran.filter((x) => x.includes("tail -c")).length, 2, seen.ran.join("\n"));
});

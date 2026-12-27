// Whose session a chat's id names (bot.json is the bot's own to write, and a folder can be renamed by
// hand), and what is said when the service can't tell which chats are at work.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod, makeBot } from "./support/harness.mjs";
import { writeTextFile, readTextFile } from "./support/herdr.mjs";
import { view } from "./ui-helpers.mjs";
import { ok, no, programs } from "./support/programs.mjs";

async function world(meta = {}, { chats = 0 } = {}) {
  await view("view");
  await makeBot("clerk", { first: false, name: "Clerk", agent: "opencode", session: "ses_other", permission: "full" });
  await makeBot("scout", { first: false, name: "Scout", agent: "opencode", session: "ses_home", permission: "ask",
    chats: Array.from({ length: chats }, (_, i) => ({ id: `c${i}`, title: `T${i}`, session: `ses_c${i}`, created: "2026-12-01T00:00:00" })), ...meta });
  const S = await mod("bots/store.js");
  programs("opencode", "node");
  const w = { S, ended: [], prompts: [], rules: {}, active: {}, dirs: {}, parents: {}, answer: () => undefined };
  const homes = Object.fromEntries((await S.listBots()).map((b) => [b.slug, b.home]));
  w.homes = homes;
  w.dirs.ses_other = homes.clerk;
  w.read = () => S.readBot("scout");
  fake.commands.opencode = (args) => {
    if (args[0] === "service") return ok("http://127.0.0.1:1");
    if (args[0] !== "api") return ok("2.0.16");
    const [, method, path] = args, data = args.includes("--data") ? JSON.parse(args[args.indexOf("--data") + 1]) : null;
    const own = w.answer(method, path);
    if (own) return own;
    const [, id, act] = /^\/api\/session\/(ses_\w+)(?:\/(\w+))?$/.exec(path) ?? [];
    if (act === "interrupt") { w.ended.push(id); delete w.active[id]; return ok("{}"); }
    if (act === "prompt") { w.atPrompt = [...w.ended]; w.prompts.push(id); w.active[id] = {}; return ok("{}"); }
    if (id && method === "patch") { w.rules[id] = data.permissions; return ok("{}"); }
    if (id && method === "get" && !act) return ok(JSON.stringify({ data: { id, parentID: w.parents[id], location: { directory: w.dirs[id] ?? homes.scout } } }));
    if (path.startsWith("/api/location")) return ok(JSON.stringify({ directory: homes.scout, project: { directory: homes.scout } }));
    return ok(JSON.stringify({ data: path === "/api/session/active" ? w.active : path.startsWith("/api/agent") ? [{ id: "build", permissions: [] }] : /shell|permission$|form$/.test(path) ? [] : {} }));
  };
  fake.commands.hc = (args) => {
    if (args[0] === "kill") fake.terminals = fake.terminals.filter((t) => t.address !== args.at(-1));
    if (args[0] === "run") {
      const labels = Object.fromEntries(args.flatMap((v, i) => (args[i - 1] === "--label" ? [v.split("=")] : []))), address = `n${fake.terminals.length + 1}`;
      fake.terminals = [...fake.terminals, { address, state: "live", labels }];
      return ok(JSON.stringify({ address }));
    }
    return ok("{}");
  };
  return w;
}

for (const act of ["the stop key", "lowering"]) test(`a bot whose folder was renamed by hand: what it is sent then is ended by ${act}`, async () => {
  const w = await world(act === "lowering" ? { permission: "full" } : {});
  w.dirs.ses_home = `${w.homes.scout}-old`;
  const b = await w.read();
  await w.S.send(b, "hello");
  const [sent] = w.prompts;
  if (act === "lowering") {
    fake.terminals = [];
    await w.S.configure(b, { permission: "ask" }).catch((e) => assert.match(e.message, /^Saved\. It stopped/));
  } else await w.S.interrupt(b, "home");
  assert.notEqual(sent, "ses_home", "nothing goes into a folder that is gone");
  assert.ok(w.ended.includes(sent), w.ended.join());
});

test("after a rename, the turn under the old name is ended before the chat starts a new session", async () => {
  const w = await world();
  w.dirs.ses_home = `${w.homes.scout}-old`;
  w.active = { ses_home: {} };
  await w.S.send(await w.read(), "hello");
  assert.deepEqual(w.ended, ["ses_home"]);
  assert.equal(w.prompts.length, 1);
  assert.notEqual(w.prompts[0], "ses_home");
  assert.deepEqual(w.atPrompt, ["ses_home"], "ended first");
});

test("a bot whose bot.json can't be read is still spared when another's names its session", async () => {
  const w = await world({ session: "ses_other" });
  await writeTextFile(`${w.homes.clerk}/bot.json`, "{ not json");
  w.active = { ses_other: {} };
  await w.S.interrupt(await w.read(), "home");
  assert.deepEqual(w.ended, []);
});

const STOPS = {
  Stop: (w, b) => w.S.stop(b, "home"),
  "the stop key": (w, b) => w.S.interrupt(b, "home"),
  lowering: (w, b) => w.S.configure(b, { permission: "ask" }),
  deleting: async (w, b) => (await mod("bots/trash.js")).deleteBot(b, Date.now()),
};
for (const [act, run] of Object.entries(STOPS)) {
  const permission = act === "lowering" ? "full" : "ask";
  test(`a turn running when the folder is renamed by hand is ended by ${act}`, async () => {
    const w = await world({ permission });
    w.dirs.ses_home = `${w.homes.scout}-old`;
    w.active = { ses_home: {} };
    await run(w, await w.read()).catch((e) => assert.match(e.message, /^Saved\. It stopped/));
    assert.deepEqual(w.ended, ["ses_home"]);
  });
  test(`a listed bot's running turn is never ended by another's ${act}`, async () => {
    const w = await world({ permission, session: "ses_other" });
    w.active = { ses_other: {} };
    await run(w, await w.read()).catch((e) => assert.match(e.message, /^Saved\./));
    assert.deepEqual(w.ended, []);
  });
}

test("over 30 chats, and the service can't say whose a running sub-agent is: it is ended, or the owner is told", async () => {
  const w = await world({ permission: "full" }, { chats: 40 });
  w.active = { ses_kid: {} };
  w.parents = { ses_kid: "ses_c1" };
  w.answer = (method, path) => (method === "get" && path === "/api/session/ses_kid" ? no("busy") : undefined);
  const said = await w.S.configure(await w.read(), { permission: "ask" }).then(() => "", (e) => e.message);
  assert.ok(!w.active.ses_kid || said, "neither ended nor said");
});

test("another bot's session id in bot.json: nothing is sent into it and its rules are left alone", async () => {
  const w = await world({ session: "ses_other" }), full = [{ action: "*", resource: "*", effect: "allow" }];
  w.rules.ses_other = full;
  await w.S.send(await w.read(), "words for scout");
  assert.equal(w.prompts.length, 1);
  assert.notEqual(w.prompts[0], "ses_other");
  assert.deepEqual(w.rules.ses_other, full);
  assert.equal((await w.read()).session, w.prompts[0], "the chat goes on in its own");
});

test("the stand-in compares and writes in one step: of two writers from the same text one wins", async () => {
  await view("view");
  const path = `${fake.home}/one.txt`;
  await writeTextFile(path, "a");
  const done = await Promise.allSettled([writeTextFile(path, "b", "a"), writeTextFile(path, "c", "a")]);
  assert.deepEqual(done.map((d) => d.status), ["fulfilled", "rejected"]);
  assert.equal(await readTextFile(path), "b");
});

// The later list: an unloaded folder, its own refusals, a rename by hand, a stale bot, an unreadable one.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fake, mod, makeBot } from "./support/harness.mjs";
import { view } from "./ui-helpers.mjs";
import { ok, programs } from "./support/programs.mjs";

const rule = (action, effect, resource = "*") => ({ action, resource, effect });

async function world(meta = {}) {
  await view("view");
  await makeBot("scout", { first: false, name: "Scout", agent: "opencode", session: "ses_home", permission: "ask", ...meta });
  const S = await mod("bots/store.js");
  programs("opencode", "node");
  const w = { S, ended: [], prompts: [], rules: {}, active: {}, dirs: {}, shells: {}, deleted: [], settings: [], folderAgents: [{ id: "build", permissions: [] }] };
  w.b = await S.readBot("scout");
  fake.commands.opencode = (args) => {
    if (args[0] === "service") return ok("http://127.0.0.1:1");
    if (args[0] !== "api") return ok("2.0.16");
    const [, method, path] = args, data = args.includes("--data") ? JSON.parse(args[args.indexOf("--data") + 1]) : null;
    const [, id, act] = /^\/api\/session\/(ses_\w+)(?:\/(\w+))?$/.exec(path) ?? [];
    if (act === "interrupt") { w.ended.push(id); delete w.active[id]; return ok("{}"); }
    if (act === "prompt") { w.prompts.push(id); return ok("{}"); }
    if (id && method === "patch") { w.rules[id] = data.permissions; return ok("{}"); }
    if (id && method === "get" && !act) return ok(JSON.stringify({ data: { id, location: { directory: w.dirs[id] ?? w.b.home } } }));
    if (path.startsWith("/api/location")) return ok(JSON.stringify({ directory: w.b.home, project: { directory: w.b.home } }));
    if (path.startsWith("/api/config?")) return ok(JSON.stringify(w.settings));
    if (path.startsWith("/api/agent?")) return ok(JSON.stringify({ data: w.folderAgents }));
    if (path === "/api/agent") return ok(JSON.stringify({ data: [{ id: "build", permissions: [] }] }));
    if (path === "/api/session/active") return ok(JSON.stringify({ data: w.active }));
    const where = /^\/api\/shell(?:\/(sh_\w+))?\?location%5Bdirectory%5D=(.*)$/.exec(path);
    if (where && method === "delete") { w.deleted.push(where[1]); return ok("{}"); }
    if (where) return ok(JSON.stringify({ data: w.shells[decodeURIComponent(where[2])] ?? [] }));
    return ok(JSON.stringify({ data: /permission$|form$/.test(path) ? [] : {} }));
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

test("with Full, a folder whose agent list stays empty is not sent to: Try again", async () => {
  const w = await world({ permission: "full" });
  w.folderAgents = [];
  await assert.rejects(w.S.send(w.b, "hello"), /not sent.*Try again/s);
  assert.deepEqual(w.prompts, []);
});

// What OpenCode lists for the bot's folder: the files in it, and those of the folders above.
const file = (path, permissions, build) => ({ type: "document", path, info: { permissions, ...(build ? { agents: { build: { permissions: build } } } : {}) } });
function walled(w) {
  const mine = rule("edit", "deny", "secret*"), more = rule("read", "deny", "key*"), wall = rule("*", "deny");
  w.settings = [file(`${dirname(w.b.home)}/opencode.json`, [wall]), file(`${w.b.home}/opencode.json`, [mine, rule("edit", "allow", "secret-mine")]),
    file(`${w.b.home}/.opencode/opencode.json`, [], [more])];
  w.folderAgents = [{ id: "build", permissions: [wall, mine, more] }];
  return { mine, more, wall };
}

test("with Full, what the files in the bot's own folder refuse holds; nothing they allow, and nothing from above it", async () => {
  const w = await world({ permission: "full" }), { mine, more } = walled(w);
  await w.S.send(w.b, "hello");
  assert.deepEqual(w.rules.ses_home, [rule("*", "allow"), mine, more]);
});

test("with Ask, nothing is refused by a file above the bot's folder", async () => {
  const w = await world(), { wall } = walled(w);
  await w.S.send(w.b, "hello");
  assert.ok(!w.rules.ses_home.some((r) => r.action === wall.action && r.resource === wall.resource && r.effect === "deny"), JSON.stringify(w.rules.ses_home));
});

test("after a rename by hand the old conversation stays in the bot's history", async () => {
  const w = await world();
  w.dirs.ses_home = `${w.b.home}-old`;
  await w.S.send(w.b, "hello");
  const kept = (await w.S.readBot("scout")).chats ?? [];
  assert.deepEqual(kept.map((c) => [c.session, c.past]), [["ses_home", true]]);
});

test("a command the old turn left running under the old folder is ended by Stop", async () => {
  const w = await world(), old = `${w.b.home}-old`;
  w.dirs.ses_home = old;
  w.shells[old] = [{ id: "sh_1", status: "running", metadata: { sessionID: "ses_home" } }];
  await w.S.stop(w.b);
  assert.deepEqual(w.deleted, ["sh_1"]);
});

test("Stop with a bot read before the chat was made ends its turn", async () => {
  const w = await world();
  await w.S.saveMeta(await w.S.readBot("scout"), { chats: [{ id: "c9", title: "New", session: "ses_new" }] });
  await w.S.stop(w.b, "c9");
  assert.deepEqual(w.ended, ["ses_new"]);
});

test("what a bot whose bot.json can't be read runs is stopped: its terminals and its OpenCode turn", async () => {
  const w = await world();
  const { turnDir } = await mod("bots/opencode.js");
  const kept = `${turnDir(w.b, "home")}/config.json`;
  mkdirSync(dirname(kept), { recursive: true });
  writeFileSync(kept, JSON.stringify({ session: "ses_home" }));
  writeFileSync(`${w.b.home}/bot.json`, "{ not json");
  fake.terminals = [{ address: "t-turn", state: "live", labels: { bot: "scout", chat: "home", turn: "1" } }, { address: "t-work", state: "live", labels: { bot: "scout", worker: "1" } }];
  await w.S.stopUnread("scout");
  assert.deepEqual(w.ended, ["ses_home"]);
  assert.deepEqual(fake.terminals, []);
});

test("a bot renamed by hand, set to OpenCode again, keeps its old conversation, and takes no id the app didn't make", async () => {
  const w = await world(), mine = `ses_bot${"0123456789abcdef0123"}`, theirs = ["ses_7f3a9c21bffe", "ses_botx", `${mine}ff`];
  w.dirs[mine] = `${w.b.home}-old`;
  // As after a rename: what is kept by the folder's name is gone, so it came back on Claude Code.
  await w.S.configure(w.b, { agent: "claude" });
  await w.S.saveMeta(w.b, { session: mine, chats: theirs.map((session, i) => ({ id: `c${i}`, title: "T", session })) });
  await w.S.configure(await w.S.readBot("scout"), { agent: "opencode" });
  for (const c of (await w.S.readBot("scout")).chats) assert.ok(!theirs.includes(c.session), c.session);
  await w.S.send(await w.S.readBot("scout"), "hello");
  const kept = (await w.S.readBot("scout")).chats.filter((c) => c.past);
  assert.deepEqual(kept.map((c) => c.session), [mine]);
});

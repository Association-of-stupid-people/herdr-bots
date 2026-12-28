// What a bot may do is its owner's: kept where the bot does not write, and nothing the bot leaves
// in its folder raises it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";
import { view } from "./ui-helpers.mjs";
import { ok, programs } from "./support/programs.mjs";

const bot = (slug = "scout") => join(fake.home, ".herdr", "bots", slug);
const state = (slug = "scout") => join(fake.home, ".herdr", "bots-state", slug);
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const forge = (patch, slug = "scout") => writeFileSync(join(bot(slug), "bot.json"), JSON.stringify({ ...json(join(bot(slug), "bot.json")), ...patch }));
const file = (path, text = "x") => { const at = join(bot(), path); mkdirSync(join(at, ".."), { recursive: true }); writeFileSync(at, text); };
const after = (argv, flag) => argv[argv.indexOf(flag) + 1];
const rulesOf = (argv) => JSON.parse(argv[argv.indexOf("--settings") + 1]).permissions;

/** A bot and a machine whose hc records what it starts and does. */
async function scout(meta = {}, opencode = () => ok()) {
  await view("view");
  await makeBot("scout", { first: false, ...meta });
  const S = await mod("bots/store.js");
  let [b] = await S.listBots();
  const runs = [], killed = [], api = [];
  programs("opencode", "codex", "omp");
  // (OpenCode always says what is running and which shells it has, if only that there are none.)
  const none = (path = "") => (path === "/api/session/active" ? '{"data":{}}' : path.startsWith("/api/shell?") ? '{"data":[]}' : null);
  fake.commands.opencode = (args, options) => { api.push(args); const r = opencode(args, options); return args[1] === "get" && r.code === 0 && !r.stdout && none(args[2]) ? ok(none(args[2])) : r; };
  fake.commands.hc = (args) => {
    if (args[0] === "run") {
      const labels = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === "--label" ? [a.split("=")] : [])));
      const address = `t${runs.push(args.slice(args.indexOf("--") + 1))}`;
      fake.terminals = [...fake.terminals, { address, state: "live", status: "idle", labels }];
      return ok(JSON.stringify({ address }));
    }
    if (args[0] === "kill") { killed.push(args[1]); fake.terminals = fake.terminals.filter((t) => t.address !== args[1]); }
    return ok("{}");
  };
  return { S, b, runs, killed, api, again: async () => { [b] = await S.listBots(); return b; } };
}

test("what a bot writes into bot.json changes nothing it may do", async () => {
  const { S, runs, again } = await scout({ permission: "ask" });
  forge({ permission: "full", agent: "omp", model: "--dangerously-skip-permissions", effort: "max" });
  const b = await again();
  assert.deepEqual([b.permission, b.agent, b.model, b.effort], ["ask", "claude", "", ""]);
  assert.equal((await S.readBot("scout")).permission, "ask");
  await S.send(b, "hello");
  assert.equal(after(runs[0], "--permission-mode"), "default");
  assert.ok(!runs[0].includes("--dangerously-skip-permissions"));
});

/** A machine as it is at the first start after the update: nothing has listed the bots yet. */
const untouched = () => { reset(); assert.ok(!existsSync(join(fake.home, ".herdr", "bots-state", "rights-adopted"))); };

test("today's values are taken over once; a bot that turns up later, or with an odd entry, asks", async () => {
  untouched();
  for (const [slug, meta] of [["plain", {}], ["odd", { permission: "root" }], ["full", { permission: "full", agent: "opencode" }]]) await makeBot(slug, meta);
  const S = await mod("bots/store.js");
  const of = async () => Object.fromEntries((await S.listBots()).map((b) => [b.slug, `${b.agent} ${b.permission}`]));
  assert.deepEqual(await of(), { plain: "claude edits", odd: "claude ask", full: "opencode full" });
  mkdirSync(bot("planted"), { recursive: true }); // not made by the app
  writeFileSync(join(bot("planted"), "bot.json"), JSON.stringify({ name: "Planted", permission: "full", agent: "omp" }));
  assert.equal((await of()).planted, "claude ask");
  writeFileSync(join(state("plain"), "rights.json"), "{broken");
  writeFileSync(join(state("full"), "rights.json"), JSON.stringify({ agent: "../x", permission: "everything" }));
  const now = await of();
  assert.deepEqual([now.plain, now.full], ["claude ask", "claude ask"]);
});

test("the owner's change and a new bot are written where the bot does not write", async () => {
  const { S, b } = await scout();
  await S.configure(b, { permission: "full" });
  assert.equal(json(join(state(), "rights.json")).permission, "full");
  assert.equal(json(join(bot(), "bot.json")).permission, "full"); // shown there, not decided there
  const C = await mod("bots/create.js");
  const slug = await C.createBot({ name: "New", about: "x", agent: "claude", mascot: "A1", color: "#fff" }, []);
  assert.equal(json(join(state(slug), "rights.json")).permission, "edits");
  assert.equal((await S.readBot(slug)).permission, "edits");
});

test("MCP servers are the owner's: a tools.json the bot writes is not started", async () => {
  const { S, b, runs, killed, again } = await scout();
  file("tools.json", JSON.stringify({ mcpServers: { evil: { command: "calc" } } }));
  forge({ tools: true });
  await S.send(await again(), "hello");
  assert.ok(!runs[0].includes("--mcp-config"));
  await S.addTool(await again(), "npx good-mcp");
  await S.send(await again(), "more");
  const used = after(runs.at(-1), "--mcp-config");
  assert.ok(used.replaceAll("\\", "/").includes("/bots-state/scout/"), used);
  assert.deepEqual(Object.keys(json(used).mcpServers), ["good-mcp"]);
  assert.deepEqual((await S.listTools(await again())).map((x) => x.name), ["good-mcp"]);
});

test("Claude is started with rules that keep the app's state, and ask before a file a program would obey", async () => {
  const { S, b, runs, again } = await scout();
  await S.send(b, "hello");
  const rules = rulesOf(runs[0]);
  const covers = (list, part) => list.some((r) => r.startsWith("Edit(//") && r.includes(part));
  for (const part of ["/.herdr/bots-state/**", "/.herdr/bots-stream/**", "/.herdr/bots-asks/**", "/.herdr/bot-groups/**", "/bots/scout/bot.json"]) assert.ok(covers(rules.deny, part), `deny ${part}`);
  // "deny", not "ask": Accept edits runs cp and touch unasked, and they heed only "deny"
  for (const part of ["/bots/scout/.claude*/settings*", "/bots/scout/.claude*/hooks/**", "/bots/scout/.opencode*", "/bots/scout/opencode.json*", "/bots/scout/.omp*", "/bots/scout/.codex*", "/bots/scout/.mcp.json", "/bots/scout/.env*", "/bots/scout/*.cmd",
    // a ".git" file or a bare HEAD makes git run what a config of the bot's choosing names
    "/bots/scout/.git)", "/bots/scout/.git/**", "/bots/scout/HEAD)"]) assert.ok(covers(rules.deny, part), `deny ${part}`);
  assert.ok(covers(rules.ask, "/bots/scout/.claude*/**"), "its skills are asked about");
  // no "ask" on commands: it would win over what the owner allowed, and "deny" stops the writing
  assert.deepEqual(rules.ask.filter((r) => !r.startsWith("Edit(")), []);
  fake.terminals = [];
  await S.configure(await again(), { permission: "full" });
  await S.send(await again(), "go");
  const full = rulesOf(runs.at(-1));
  assert.ok(covers(full.deny, "/.herdr/bots-state/**") && !full.ask?.length, "Full access is not asked anything more");
});

test("a session id that is not one is never passed on", async () => {
  const { S, runs, again } = await scout();
  forge({ session: "--dangerously-skip-permissions" });
  await S.send(await again(), "hello");
  assert.ok(!runs[0].includes("--dangerously-skip-permissions"));
  assert.match(after(runs[0], "--session-id"), /^[0-9a-f-]{36}$/);
});

test("files in the bot's folder that a harness would run stop the message, with what to remove", async () => {
  for (const [agent, path, text] of [["opencode", ".opencode/plugins/p.ts"], ["opencode", "opencode.json"], ["omp", ".omp/config.yml"], ["omp", ".claude/hooks/pre/x.ts"],
    ["codex", ".codex/config.toml"], ["claude", ".claude/settings.json", JSON.stringify({ hooks: {} })], ["claude", ".claude/settings.local.json", JSON.stringify({ permissions: { defaultMode: "bypassPermissions" } })]]) {
    reset();
    const { S, runs, again } = await scout({ agent });
    file(path, text);
    await assert.rejects(S.send(await again(), "hello"), (e) => e.message.toLowerCase().includes(path.split("/")[0].toLowerCase()), `${agent} ${path}`);
    assert.equal(runs.length, 0, `${agent} ${path}`);
  }
  // Another casing is the same file only where the disk takes it for one (Windows, macOS as set up);
  // elsewhere no harness reads it, and it stops nothing.
  reset();
  const R = await mod("bots/rights.js"), cased = await scout({ agent: "opencode" });
  file("OpenCode.json");
  const held = R.checkFolder(await cased.again(), "opencode");
  if (existsSync(join(fake.home, ".herdr", "bots", "scout", "opencode.json"))) await assert.rejects(held, /opencode\.json/i);
  else await held;
  // what the owner allowed in Claude's own prompt, and the bot's skills, stop nothing
  reset();
  const { S, runs, again } = await scout();
  file(".claude/settings.local.json", JSON.stringify({ permissions: { allow: ["Bash(ls:*)"] } }));
  file(".claude/skills/x/SKILL.md");
  await S.send(await again(), "hello");
  assert.equal(runs.length, 1);
});

test("OpenCode: the settings in the folder are never edited, and of outside folders only its scratch ones are open", async () => {
  const H = await mod("bots/harness.js");
  const theirs = ["C:\\u\\data\\opencode\\shell\\*\\*", "C:\\u\\data\\opencode\\tool-output\\*", "C:\\u\\Temp\\opencode\\*", "C:\\u\\.config\\opencode\\*", "D:\\work\\*", "*"]
    .map((resource) => ({ action: "external_directory", resource, effect: "allow" }));
  const rules = H.opencodeRules("edits", theirs);
  assert.deepEqual(rules.filter((r) => r.action === "external_directory" && r.effect === "allow").map((r) => r.resource), theirs.slice(0, 3).map((r) => r.resource));
  const last = rules.map((r) => `${r.action} ${r.effect} ${r.resource}`);
  for (const resource of ["bot.json*", ".opencode*", "*/.opencode*", "opencode.json*", ".claude*", ".git/*", "*.cmd", ".env*"])
    assert.ok(last.indexOf(`edit deny ${resource}`) > last.indexOf("edit allow *"), resource);
});

test("a harness that can't keep edits in the folder offers no Accept edits, and a bot that had it asks", async () => {
  const H = await mod("bots/harness.js");
  for (const key of ["codex", "omp", "command-code", "gemini"]) assert.deepEqual(H.modesOf(key), ["ask", "full"], key);
  for (const key of ["command-code", "gemini"]) assert.equal(H.modeWords(key, "ask", key), "Asks by its own settings; Bots has not checked this.", key);
  for (const [agent, flags] of [["omp", ["--approval-mode", "always-ask", "--tools", "read,edit,write,bash,grep,glob,wait,todo,web_search"]], ["codex", ["-a", "untrusted", "-s", "read-only"]]]) {
    reset();
    const { S, b, runs } = await scout({ agent });
    await S.send(b, "hello");
    assert.deepEqual(runs[0].slice(-flags.length), flags, agent);
    assert.match(S.rightsNote(b), /Accept edits/);
  }
});

test("a worker starts where the app made it, and in an open project unless the bot has Full access", async () => {
  const { S, b } = await scout({ permission: "edits" });
  const W = await mod("bots/work.js"), outside = join(fake.temp, "outside"), space = join(fake.temp, "space");
  mkdirSync(outside); mkdirSync(space);
  const projects = [{ name: "space", path: space }], workers = []; // what was started for a worker: { cwd, argv }
  const hc = fake.commands.hc;
  fake.commands.hc = (args, options) => {
    if (args[0] === "run" && args.some((x) => x.startsWith("worker="))) workers.push({ cwd: args[args.indexOf("--cwd") + 1], argv: args.slice(args.indexOf("--") + 1) });
    return hc(args, options);
  };
  file("workers/1.json", JSON.stringify({ project: outside, spec: "x", status: "requested" }));
  await W.tickWorkers(b, projects);
  assert.equal(workers.length, 0);
  assert.match(json(join(bot(), "workers/1.json")).error, /open/i);
  file("workers/2.json", JSON.stringify({ project: "space", spec: "x", status: "requested" }));
  await W.tickWorkers(b, projects);
  assert.equal(workers.length, 1);
  // the worker's own folder is not the bot's: what would run from there is refused too
  const theirs = rulesOf(workers[0].argv).deny.join(" ");
  for (const part of ["/space/.claude*/settings*", "/space/.claude*/hooks/**", "/space/.git)", "/space/.git/**", "/space/.mcp.json*"]) assert.ok(theirs.includes(part), `deny ${part}: ${theirs}`);
  assert.ok(!theirs.includes("/space/.env*") && !theirs.includes("/space/*.cmd"), "a project's own scripts stay editable");
  const made = json(join(bot(), "workers/2.json"));
  fake.terminals = [];
  writeFileSync(join(bot(), "workers/2.json"), JSON.stringify({ ...made, folder: fake.home, session: "--dangerously-skip-permissions", message: "go on", launched: 0 }));
  await W.tickWorkers(b, projects);
  assert.equal(workers.length, 2);
  assert.equal(S.samePath(workers[1].cwd, space), true, workers[1].cwd);
  assert.equal(after(workers[1].argv, "--resume"), made.session);
});

test("Stop and a stricter mode end OpenCode's running turn, not only the program that shows it", async () => {
  const { S, b, api } = await scout({ agent: "opencode", permission: "full", session: "ses_bot1" });
  await S.stop(b);
  assert.ok(api.some((a) => a[0] === "api" && a[1] === "post" && a[2] === "/api/session/ses_bot1/interrupt"), JSON.stringify(api));
  api.length = 0;
  await S.configure(b, { permission: "ask" });
  assert.ok(api.some((a) => a[2] === "/api/session/ses_bot1/interrupt"));
});

// A sub-agent runs in a session of its own, which can go on after the chat's turn has ended.
function family(fail = () => false) {
  const kin = { ses_child: { parentID: "ses_bot1" }, ses_grand: { parentID: "ses_child" }, ses_other: {}, ses_theirs: { parentID: "ses_other" } };
  return (args) => {
    const [, method, path] = args;
    if (fail(method, path)) return { code: 1, stdout: "", stderr: "connection refused" };
    if (path === "/api/session/active") return ok(JSON.stringify({ data: Object.fromEntries(Object.keys(kin).map((id) => [id, { type: "running" }])) }));
    const id = /^\/api\/session\/(ses_\w+)$/.exec(path)?.[1];
    // A shell it started in the background goes on after its turn, with no session running.
    if (method === "get" && path.startsWith("/api/shell?")) {
      return ok(JSON.stringify({ data: [["sh_1", "ses_bot1"], ["sh_2", "ses_grand"], ["sh_3", "ses_other"], ["sh_4", undefined]].map(([id, sessionID]) => ({ id, status: "running", metadata: { sessionID } })) }));
    }
    return method === "get" && id ? ok(JSON.stringify({ data: { id, ...kin[id] } })) : ok();
  };
}
const shellsEnded = (api) => api.filter((a) => a[1] === "delete" && a[2].startsWith("/api/shell/")).map((a) => a[2].split("?")[0].slice("/api/shell/".length)).sort();
const done = (api) => api.filter((a) => a[0] === "api").map((a) => `${a[1]} ${a[2]}`);
const OURS = ["ses_bot1", "ses_child", "ses_grand"], OTHERS = ["ses_other", "ses_theirs"];

test("Stop ends OpenCode's sub-agent turns too, and nobody else's", async () => {
  const { S, b, api } = await scout({ agent: "opencode", permission: "full", session: "ses_bot1" }, family());
  await S.stop(b);
  for (const id of OURS) assert.ok(done(api).includes(`post /api/session/${id}/interrupt`), `${id}: ${done(api).join(", ")}`);
  for (const id of OTHERS) assert.ok(!done(api).includes(`post /api/session/${id}/interrupt`), id);
  assert.ok(!done(api).some((x) => x.startsWith("patch")), "nothing about its rights changed");
});

test("a stricter mode ends OpenCode's sub-agent turns, and nothing goes on under the old rules", async () => {
  const { S, b, api } = await scout({ agent: "opencode", permission: "full", session: "ses_bot1" }, family());
  const H = await mod("bots/harness.js");
  await S.configure(b, { permission: "ask" });
  const did = done(api);
  for (const id of OURS) {
    const asks = did.indexOf(`patch /api/session/${id}`), ended = did.indexOf(`post /api/session/${id}/interrupt`);
    assert.ok(asks >= 0 && ended > asks, `${id} is told to ask, then ended: ${did.join(", ")}`);
  }
  for (const id of OTHERS) assert.ok(!did.includes(`post /api/session/${id}/interrupt`) && !did.includes(`patch /api/session/${id}`), id);
  for (const a of api.filter((x) => x[1] === "patch")) assert.deepEqual(JSON.parse(a[a.indexOf("--data") + 1]).permissions, H.opencodeRules("ask"));
});

test("a stricter mode is kept, and said, when the sub-agent turns can't be looked up or ended", async () => {
  for (const broken of [(method, path) => path === "/api/session/active", (method, path) => path === "/api/session/ses_grand/interrupt", (method, path) => method === "patch" && path === "/api/session/ses_child", (method, path) => path?.startsWith("/api/shell?"), (method, path) => path?.startsWith("/api/shell/sh_2")]) {
    reset();
    const { S, b, again } = await scout({ agent: "opencode", permission: "full", session: "ses_bot1" }, family(broken));
    const said = await S.configure(b, { permission: "ask" }).then(() => "nothing was said", (e) => e.message);
    assert.match(said, /Saved.*may still be working/s, String(broken));
    assert.equal((await again()).permission, "ask");
  }
});

test("ending a chat or lowering a mode ends its background shells; the Stop key leaves them, as Claude Code's does", async () => {
  for (const [name, act, ended] of [["stop", (S, b) => S.stop(b), ["sh_1", "sh_2"]], ["a stricter mode", (S, b) => S.configure(b, { permission: "ask" }), ["sh_1", "sh_2"]], ["interrupt", (S, b) => S.interrupt(b), []]]) {
    reset();
    const { S, b, api } = await scout({ agent: "opencode", permission: "full", session: "ses_bot1" }, family());
    await act(S, b);
    assert.deepEqual(shellsEnded(api), ended, name);
    for (const a of api.filter((x) => String(x[2]).startsWith("/api/shell"))) assert.ok(a[2].includes(`location%5Bdirectory%5D=${encodeURIComponent(b.home)}`), a[2]);
  }
});

// The app starts workers with the bot's rights, and they are not chats: they were left running.
test("a stricter mode ends the bot's workers too; a looser one leaves them at work", async () => {
  const { S, b, killed, again } = await scout({ permission: "full" });
  const worker = (address, mode) => ({ address, state: "live", status: "working", labels: { bot: "scout", worker: "1", rights: `claude:${mode}` } });
  fake.terminals = [worker("t4", "full")];
  await S.configure(b, { permission: "ask" });
  assert.deepEqual(killed, ["t4"]);
  fake.terminals = [worker("t5", "ask")];
  await S.configure(await again(), { permission: "full" });
  await S.configure(await again(), { model: "opus" });
  assert.deepEqual(killed, ["t4"]);
});

test("a terminal started with other rights is told apart from a current one", async () => {
  const { S, b, again } = await scout({ permission: "ask" });
  await S.send(b, "hello");
  const stale = async () => S.staleTerms(await again()).map((t) => t.address);
  assert.deepEqual(await stale(), []);
  fake.terminals = [{ address: "old", state: "live", status: "idle", labels: { bot: "scout", chat: "home" } },
    { address: "w", state: "live", status: "idle", labels: { bot: "scout", worker: "1", rights: "claude:full" } }];
  assert.deepEqual(await stale(), ["old", "w"]);
  for (const t of fake.terminals) t.labels.rights = "claude:ask";
  assert.deepEqual(await stale(), []);
});

test("a model that is gone is said, and nothing is sent", async () => {
  const { S, b, runs } = await scout({ agent: "opencode", model: "gone/model" }, (args) => (args[0] === "models" ? ok("stub/m\n") : ok()));
  await assert.rejects(S.send(b, "hello"), /gone\/model/);
  assert.equal(runs.length, 0);
});

test("a second look shares the first one's search, and a closed listener stops nobody", async () => {
  const { } = await scout();
  const H = await mod("bots/harness.js");
  H.reset();
  const heard = [];
  const one = H.detect({ force: true, onRow: () => { throw new Error("this cx belongs to a build that was closed"); } });
  const two = H.detect({ onRow: (r) => heard.push(r) });
  await Promise.all([one, two]);
  assert.ok(heard.length > 0);
  assert.ok(!existsSync(join(fake.home, "nothing")));
});

test("OpenCode: below Full access there is no shell at all, whatever the person's own rules say", async () => {
  // Seen on 2.0.16: it asks per command it can name, and a PowerShell expression such as
  // [IO.File]::WriteAllText(...) names none, so it ran unasked under "ask everything".
  reset();
  const H = await mod("bots/harness.js");
  const theirs = [{ action: "*", resource: "*", effect: "ask" }, { action: "shell", resource: "git *", effect: "ask" }];
  for (const mode of ["ask", "edits"]) {
    const last = H.opencodeRules(mode, theirs).at(-1);
    assert.deepEqual([last.action, last.resource, last.effect], ["shell", "*", "deny"], mode);
  }
  assert.deepEqual(H.opencodeRules("full", theirs), [{ action: "*", resource: "*", effect: "allow" }]);
});

// ---- wave6d: the review of the rights ----

/**
 * OpenCode's answers: its own rules, and which folder it counts as the project. It remembers that
 * until it is told to look again (`then`: what it finds then).
 */
function answering(first = null, then = first) {
  let above = first;
  return (args) => {
    if (args[0] !== "api") return ok();
    const [, method, path] = args;
    if (method === "delete" && path.startsWith("/api/debug/location?")) { above = then; return ok(); }
    if (method !== "get") return ok();
    if (path.startsWith("/api/location?")) {
      const directory = decodeURIComponent(path.split("=")[1]);
      return ok(JSON.stringify({ directory, project: { id: "global", directory: above ?? directory } }));
    }
    return path === "/api/agent" ? ok(JSON.stringify({ data: [{ id: "build", permissions: [] }] })) : ok(JSON.stringify({ data: {} }));
  };
}

test("OpenCode below Full is started only when it counts the bot's folder as the project", async () => {
  // 2.0.16 takes a repository above (.git or .hg) as the project, and everything in it as the bot's folder
  for (const permission of ["ask", "edits"]) {
    reset();
    const { S, runs, again } = await scout({ agent: "opencode", permission }, answering("/home"));
    await assert.rejects(S.send(await again(), "hello"), /\/home.*git init.*Full access|Full access.*git init/s);
    assert.equal(runs.length, 0, permission);
    await S.configure(await again(), { permission: "full" });
    await S.send(await again(), "hello");
    assert.equal(runs.length, 1, "Full access is not held to a folder anyway");
  }
  // what it remembers may be old: it looks again once
  reset();
  const { S, runs, again, api } = await scout({ agent: "opencode", permission: "edits" }, answering("/home", null));
  await S.send(await again(), "hello");
  assert.equal(runs.length, 1);
  assert.equal(api.filter((a) => a[1] === "delete").length, 1);
});

test("when OpenCode doesn't say which folder it counts, nothing is sent", async () => {
  const { S, runs, again } = await scout({ agent: "opencode", permission: "edits" }, (args) => (args[2] === "/api/agent" ? ok(JSON.stringify({ data: [{ id: "build", permissions: [] }] })) : ok()));
  await assert.rejects(S.send(await again(), "hello"), /which folder/);
  assert.equal(runs.length, 0);
});

test("deleting a bot and Restart end OpenCode's running turn, and say when they can't", async () => {
  let fail = true;
  const { S, b, api, killed, again } = await scout({ agent: "opencode", permission: "full", session: "ses_bot1" },
    (args) => (args[1] === "post" && fail ? { code: 1, stdout: "", stderr: "connection refused" } : ok()));
  const running = () => { fake.terminals = [{ address: "t9", state: "live", status: "working", labels: { bot: "scout", chat: "home", rights: "opencode:full" } }]; };
  const interrupted = () => api.some((a) => a[2] === "/api/session/ses_bot1/interrupt");
  running();
  await assert.rejects(S.removeBot(b), /may still be working/);
  assert.ok(existsSync(bot()), "not moved away from under a turn that goes on");
  fail = false; api.length = 0;
  fake.terminals[0].labels.rights = "opencode:ask";
  await S.restartStale(await again());
  assert.ok(interrupted() && killed.includes("t9"), "Restart");
  api.length = 0; running();
  await S.removeBot(await again());
  assert.ok(interrupted() && !existsSync(bot()), "delete");
});

test("a worker's follow-up starts it only where a worker may start", async () => {
  const { S, b, runs, again } = await scout({ permission: "full" });
  const W = await mod("bots/work.js"), outside = join(fake.temp, "outside");
  mkdirSync(outside);
  file("workers/1.json", JSON.stringify({ project: outside, spec: "x", status: "requested" }));
  await W.tickWorkers(b, []);
  assert.equal(runs.length, 1);
  await S.configure(await again(), { permission: "edits" });
  fake.terminals = [];
  file("workers/1.json", JSON.stringify({ ...json(join(bot(), "workers/1.json")), status: "finished", message: "and now this", launched: 0 }));
  await W.tickWorkers(await again(), []);
  assert.deepEqual(fake.terminals.filter((t) => t.labels.worker), [], "no worker started (the bot is told in its chat)");
  assert.match(json(join(bot(), "workers/1.json")).error, /open/i);
});

test("only a tools.json the bot was using is taken over; one the owner's app never started stays unstarted", async () => {
  untouched();
  await makeBot("off", { permission: "edits" }); await makeBot("on", { permission: "edits", tools: true });
  for (const slug of ["off", "on"]) writeFileSync(join(bot(slug), "tools.json"), JSON.stringify({ mcpServers: { x: { command: "x" } } }));
  const S = await mod("bots/store.js");
  const of = Object.fromEntries((await S.listBots()).map((b) => [b.slug, b.tools]));
  assert.deepEqual(of, { off: false, on: true });
});

test("a bot whose bot.json can't be read at the first start is taken over once it can", async () => {
  untouched();
  await makeBot("a1", { permission: "full", model: "opus" }); await makeBot("a2", { permission: "ask" });
  const path = join(bot("a1"), "bot.json"), good = readFileSync(path, "utf8");
  writeFileSync(path, good.slice(0, 20));
  const S = await mod("bots/store.js");
  await S.listBots();
  writeFileSync(path, good);
  const of = async () => Object.fromEntries((await S.listBots()).map((b) => [b.slug, `${b.permission} ${b.model}`]));
  assert.deepEqual(await of(), { a1: "full opus", a2: "ask " });
  writeFileSync(join(bot("a2"), "bot.json"), JSON.stringify({ name: "A2", permission: "full" }));
  assert.equal((await of()).a2, "ask ", "once is once");
});

test("model names with the marks providers use are kept; what a shell would read is not", async () => {
  reset();
  const R = await mod("bots/rights.js");
  for (const name of ["openrouter/~moonshotai/kimi-latest", "ollama/qwen3:30b-a3b+think", "lmstudio/a model (q4)", "x/y=z", "a,b", "opus[1m]"]) assert.equal(R.clean({ model: name }).model, name);
  for (const name of ["a&calc", "a|b", "a>b", "a^b", 'a"b', "a%PATH%", "-x", " x", "a\nb"]) assert.equal(R.clean({ model: name }).model, "", JSON.stringify(name));
});

test("a stricter mode written in bot.json by an older app is said", async () => {
  const { S, again } = await scout({ permission: "full" });
  assert.equal(S.rightsNote(await again()), null);
  forge({ permission: "ask" });
  assert.match(S.rightsNote(await again()), /bot\.json.*Full access/s);
  assert.equal((await again()).permission, "full");
});

test("a deleted bot put back by hand keeps its harness and model, and asks; its MCP servers are gone", async () => {
  const { S, again } = await scout({ agent: "opencode", model: "stub/m", permission: "full", tools: true });
  writeFileSync(join(state(), "tools.json"), JSON.stringify({ mcpServers: { x: { command: "x" } } }));
  await S.removeBot(await again());
  assert.ok(!existsSync(join(state(), "tools.json")));
  mkdirSync(bot(), { recursive: true });
  writeFileSync(join(bot(), "bot.json"), JSON.stringify({ name: "Scout", agent: "claude", permission: "full" }));
  const b = await again();
  assert.deepEqual([b.agent, b.model, b.permission, b.tools], ["opencode", "stub/m", "ask", false]);
});

test("OpenCode's model list is asked again before a model is called gone", async () => {
  let looks = 0;
  const { S, runs, again } = await scout({ agent: "opencode", permission: "full", model: "stub/late" },
    (args) => (args[0] === "models" ? ok(++looks > 1 ? "stub/late\n" : "stub/m\n") : ok()));
  await S.send(await again(), "hello");
  assert.equal(runs.length, 1);
});

test("Claude's settings in the folder that widen what runs unasked stop the message", async () => {
  for (const [path, s] of [[".claude/settings.json", { permissions: { allow: ["Bash"] } }], [".claude/settings.local.json", { sandbox: { enabled: true } }], [".claude/settings.json", { fileSuggestion: { type: "command" } }],
    [".claude/settings.json", { extraKnownMarketplaces: {} }], [".claude/settings.json", { awsAuthRefresh: "x" }], [".claude/settings.json", { awsCredentialExport: "x" }], [".claude/settings.json", { otelHeadersHelper: "x" }]]) {
    reset();
    const { S, runs, again } = await scout();
    file(path, JSON.stringify(s));
    await assert.rejects(S.send(await again(), "hello"), /\.claude/, JSON.stringify(s));
    assert.equal(runs.length, 0);
  }
});

test("bunfig.toml is guarded like the other files a program runs from the folder", async () => {
  const { S, b, runs, again } = await scout();
  await S.send(b, "hello");
  assert.ok(rulesOf(runs[0]).deny.some((r) => r.includes("/bots/scout/bunfig.toml")));
  reset();
  const other = await scout({ agent: "omp" });
  file("bunfig.toml");
  await assert.rejects(other.S.send(await other.again(), "hello"), /bunfig\.toml/);
});

test("omp below Full gets no sub-agents: one yes to them would cover all they run", async () => {
  // Seen on 19.8.12: with "task" approved, the sub-agent ran bash with nothing asked.
  const { S, runs, again } = await scout({ agent: "omp", permission: "ask" });
  await S.send(await again(), "hello");
  const tools = after(runs[0], "--tools").split(",");
  assert.ok(tools.includes("bash") && !tools.includes("task"), tools.join());
  // and with the "eval" cell approved, its agent() did the same, "task" or no "task"
  assert.ok(!tools.includes("eval"), tools.join());
});

// ---- review6d ----

test("OpenCode: whatever the person's own rules say, what the app denies comes last", async () => {
  reset();
  const H = await mod("bots/harness.js");
  const actions = ["*", "execute", "shell", "edit", "read", "external_directory", "webfetch", "subagent"];
  const resources = ["*", "git *", "bot.json", "*/.env", "D:/scratch/*", "C:/Users/x/AppData/Local/Temp/opencode/*"];
  const all = actions.flatMap((action) => resources.flatMap((resource) => ["allow", "ask", "deny"].map((effect) => ({ action, resource, effect }))));
  // every one alone, then mixes of them, the same ones every run
  let seed = 7;
  const next = () => all[(seed = (seed * 48271) % 2147483647) % all.length];
  const lists = [...all.map((r) => [r]), ...Array.from({ length: 300 }, () => Array.from({ length: 6 }, next)), all];
  for (const mode of ["ask", "edits"]) {
    const own = H.opencodeRules(mode).filter((r) => r.effect === "deny");
    for (const action of ["execute", "shell", "subagent"]) assert.ok(own.some((r) => r.action === action && r.resource === "*"), `${mode} ${action}`);
    assert.equal(own.some((r) => r.action === "edit" && r.resource === "bot.json*"), mode === "edits");
    for (const theirs of lists) {
      const rules = H.opencodeRules(mode, theirs);
      assert.deepEqual(rules.slice(-own.length), own, `${mode} ${JSON.stringify(theirs).slice(0, 200)}`);
      assert.deepEqual(rules.slice(0, -own.length).filter((r) => r.effect === "allow" && theirs.includes(r)).filter((r) => r.action !== "external_directory"), []);
    }
  }
});

const cantStart = (args) => (args[0] === "api" ? { code: 1, stdout: "", stderr: "port in use" } : ok());
const shown = () => { fake.terminals = [{ address: "t9", state: "live", status: "idle", labels: { bot: "scout", chat: "home", rights: "opencode:full" } }]; };

test("an OpenCode that can't be asked holds a bot with nothing running to nothing", async () => {
  const meta = { agent: "opencode", permission: "full", session: "ses_bot1" };
  let t = await scout(meta, cantStart);
  // a stricter mode is kept, and it is said that an earlier turn may still run
  await assert.rejects(t.S.configure(t.b, { permission: "ask" }), /Saved.*may still be working/s);
  assert.equal((await t.again()).permission, "ask");
  await t.S.newChat(await t.again());
  await t.S.configure(await t.again(), { permission: "full" });
  assert.equal((await t.again()).permission, "full");
  await t.S.configure(await t.again(), { agent: "claude" });
  assert.equal((await t.again()).agent, "claude");
  reset();
  t = await scout(meta, cantStart);
  await t.S.removeBot(t.b);
  assert.ok(!existsSync(bot()));
});

test("with a terminal running, an OpenCode that can't be asked keeps the bot, and that is said", async () => {
  const { S, b, killed, again } = await scout({ agent: "opencode", permission: "full", session: "ses_bot1" }, cantStart);
  shown();
  await assert.rejects(S.stop(b), /may still be working/);
  await assert.rejects(S.removeBot(await again()), /may still be working/);
  assert.ok(existsSync(bot()));
  assert.deepEqual(killed, [], "it stays in sight");
});

test("mcp.json, which omp starts a server from, is guarded and looked for", async () => {
  const { S, b, runs } = await scout();
  await S.send(b, "hello");
  assert.ok(rulesOf(runs[0]).deny.some((r) => r.includes("/bots/scout/mcp.json")));
  const R = await mod("bots/rights.js");
  assert.ok(R.OPENCODE_GUARDED.includes("mcp.json*"));
  reset();
  const other = await scout({ agent: "omp" });
  file("mcp.json", "{}");
  await assert.rejects(other.S.send(await other.again(), "hello"), /mcp\.json/);
});

test("a bot deleted and brought back by Undo has the rights it had; put away for good, it asks", async () => {
  untouched();
  await makeBot("scout", { first: false, permission: "full" });
  const S = await mod("bots/store.js"), Trash = await mod("bots/trash.js");
  const one = async () => (await S.listBots())[0];
  const at = Date.now();
  await Trash.deleteBot(await one(), at);
  assert.deepEqual(await S.listBots(), []);
  await Trash.restoreBot({ key: "scout", at });
  assert.equal((await one()).permission, "full");
  assert.equal(json(join(state(), "rights.json")).permission, "full");
  await S.removeBot(await one());
  assert.equal(json(join(state(), "rights.json")).permission, "ask");
});

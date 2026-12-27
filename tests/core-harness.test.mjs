// Harnesses (harness.js): what each may do when a bot's message starts it, and what this machine has.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";
import { view } from "./ui-helpers.mjs";
import { ok, no, programs } from "./support/programs.mjs";


/**
 * OpenCode 2.0.16 as it behaves: a session has to exist before it takes a prompt, `api` creates,
 * reads and patches one, and the agent list is empty the first time it is asked.
 */
function opencode({ sessions = new Map(), agent = [], version = "opencode v2.0.16" } = {}) {
  const calls = [];
  let asked = 0;
  const handle = (args) => {
    calls.push(args);
    if (args[0] === "--version") return ok(version);
    if (args[0] !== "api") return ok();
    const [, method, path] = args, data = args.includes("--data") ? JSON.parse(args[args.indexOf("--data") + 1]) : null;
    if (path === "/api/agent") return ok(JSON.stringify({ data: asked++ ? [{ id: "build", permissions: agent }] : [] }));
    if (path.startsWith("/api/location?")) { const directory = decodeURIComponent(path.split("=")[1]); return ok(JSON.stringify({ directory, project: { directory } })); }
    if (method === "post" && path === "/api/session") { sessions.set(data.id, data); return ok(JSON.stringify({ data })); }
    const [, , , id, what] = path.split("/");
    if (!sessions.has(id)) return { code: 1, stdout: JSON.stringify({ _tag: "SessionNotFoundError", sessionID: id }), stderr: "HTTP 404 Not Found" };
    if (what) return ok('{"data":{}}'); // its model, its prompt
    if (method === "patch") Object.assign(sessions.get(id), data);
    return ok(JSON.stringify({ data: sessions.get(id) }));
  };
  return { handle, calls, sessions };
}

/** A bot and a machine whose hc records what it starts. */
async function scout(meta = {}, oc = opencode()) {
  await view("view");
  await makeBot("scout", { first: false, ...meta });
  const S = await mod("bots/store.js");
  const [b] = await S.listBots();
  const runs = [];
  programs("opencode", "codex", "omp", "gemini", "aider");
  fake.commands.opencode = (args) => oc.handle(args);
  fake.commands.hc = (args) => {
    if (args[0] === "run") {
      const chat = args.find((a) => a.startsWith("chat="))?.slice(5) ?? "home", address = `t${runs.push(args.slice(args.indexOf("--") + 1))}`;
      fake.terminals = [...fake.terminals, { address, state: "live", status: "idle", labels: { bot: "scout", chat } }];
      return ok(JSON.stringify({ address }));
    }
    return ok("{}");
  };
  return { S, b, runs, oc };
}
const after = (argv, flag) => argv[argv.indexOf(flag) + 1];
/** The message handed to the service: { id: its session, text, after: what was asked of it before }. */
function prompted(oc) {
  const at = oc.calls.findIndex((a) => a[1] === "post" && /\/prompt$/.test(a[2]));
  return { id: oc.calls[at][2].split("/")[3], text: JSON.parse(oc.calls[at].at(-1)).text, before: oc.calls.slice(0, at).map((a) => `${a[1]} ${a[2]}`) };
}
const effects = (rules, action, resource = "*") => rules.filter((r) => r.action === action && r.resource === resource).map((r) => r.effect);

test("OpenCode's first message: its session is made first, with rules that ask", async () => {
  const { S, b, runs, oc } = await scout({ agent: "opencode" });
  await S.send(b, "hello");
  assert.equal(runs.length, 1);
  const { id, text, before } = prompted(oc);
  assert.match(text, /hello/);
  assert.ok(before.includes("post /api/session") && before.includes(`patch /api/session/${id}`), "the session and its rules come before the message");
  const { permissions, location } = oc.sessions.get(id);
  assert.equal(location.directory, b.home);
  assert.deepEqual(effects(permissions, "*"), ["ask"]);
  assert.deepEqual(effects(permissions, "edit"), ["allow"]); // a bot never set otherwise accepts edits
  assert.deepEqual(effects(permissions, "execute"), ["deny"]);
  assert.deepEqual(effects(permissions, "subagent"), ["deny"]);
});

test("OpenCode in Ask mode allows no edit, and what the person's own settings refuse stays refused", async () => {
  const theirs = [{ action: "*", resource: "*", effect: "allow" }, { action: "read", resource: "secret/*", effect: "deny" },
    { action: "shell", resource: "rm *", effect: "deny" }, { action: "shell", resource: "git *", effect: "allow" },
    { action: "external_directory", resource: "D:/scratch/*", effect: "allow" }];
  const { S, b, runs, oc } = await scout({ agent: "opencode", permission: "ask" }, opencode({ agent: theirs }));
  await S.send(b, "hello");
  const rules = oc.sessions.get(prompted(oc).id).permissions;
  assert.deepEqual(effects(rules, "edit"), []);
  assert.deepEqual(effects(rules, "shell", "git *"), [], "nothing they allow is added back");
  assert.deepEqual(effects(rules, "*"), ["ask"]);
  const last = rules.map((r) => `${r.effect} ${r.action} ${r.resource}`);
  for (const kept of ["deny read secret/*", "deny shell rm *"]) assert.ok(last.indexOf(kept) > last.indexOf("allow read *"), kept);
  assert.ok(!last.includes("allow external_directory D:/scratch/*"), "a bot keeps to its folder, whatever else they allow themselves");
});

test("OpenCode with Full access is allowed everything by rule, and keeps what the person refuses", async () => {
  const theirs = [{ action: "shell", resource: "rm *", effect: "deny" }, { action: "edit", resource: "*", effect: "ask" }];
  const { S, b, oc } = await scout({ agent: "opencode", permission: "full" }, opencode({ agent: theirs }));
  await S.send(b, "hello");
  assert.deepEqual(oc.sessions.get(prompted(oc).id).permissions, [{ action: "*", resource: "*", effect: "allow" }, theirs[0]]);
});

test("an OpenCode chat that exists keeps its session, and gets the mode of now", async () => {
  const had = new Map([["ses_old1", { id: "ses_old1", permissions: [] }]]);
  const { S, b, oc } = await scout({ agent: "opencode", session: "ses_old1", permission: "ask" }, opencode({ sessions: had }));
  await S.send(b, "hello");
  assert.equal(prompted(oc).id, "ses_old1");
  assert.ok(!oc.calls.some((a) => a[1] === "post" && a[2] === "/api/session"), "not made again");
  assert.deepEqual(effects(had.get("ses_old1").permissions, "*"), ["ask"]);
});

test("OpenCode whose rules can't be read gets nothing, and the chat says why", async () => {
  const oc = opencode();
  const real = oc.handle;
  oc.handle = (args) => (args[2] === "/api/agent" ? ok(JSON.stringify({ data: [] })) : real(args));
  const { S, b, runs } = await scout({ agent: "opencode" }, oc);
  await assert.rejects(S.send(b, "hello"), /permission rules/);
  assert.equal(runs.length, 0);
});

test("an OpenCode older than 2 is named as that", async () => {
  const oc = { handle: (args) => (args[0] === "--version" ? ok("1.3.4") : no("Unknown command: api")), sessions: new Map(), calls: [] };
  const { S, b, runs } = await scout({ agent: "opencode" }, oc);
  await assert.rejects(S.send(b, "hello"), /OpenCode 2 or newer/);
  assert.equal(runs.length, 0);
});

// omp asks with every way to a sub-agent left out (core-rights says why)
const OMP_ASK = ["--approval-mode", "always-ask", "--tools", "read,edit,write,bash,grep,glob,wait,todo,web_search"];
for (const [agent, permission, flags] of [
  ["codex", "", ["-a", "untrusted", "-s", "read-only"]],
  ["codex", "ask", ["-a", "untrusted", "-s", "read-only"]],
  ["codex", "full", ["-a", "never", "-s", "danger-full-access"]],
  ["omp", "", OMP_ASK],
  ["omp", "ask", OMP_ASK],
  ["omp", "auto", OMP_ASK],
  ["omp", "full", ["--approval-mode", "yolo"]],
  ["gemini", "", ["--approval-mode", "default"]],
  ["aider", "full", []],
]) {
  test(`${agent} set to ${permission || "nothing"} starts with ${flags.join(" ") || "no flags"}`, async () => {
    const { S, b, runs } = await scout({ agent, ...(permission ? { permission } : {}) });
    S.registerAgents([{ key: agent, name: agent, installed: true, run: [agent] }]);
    fake.commands.omp = () => ok(JSON.stringify({ value: "yolo" }));
    await S.send(b, "hello");
    assert.deepEqual(runs[0].slice(1), flags);
  });
}

test("omp keeps a stricter setting of the person's own, and its model is passed", async () => {
  const { S, b, runs } = await scout({ agent: "omp", model: "p/m1" });
  fake.commands.omp = () => ok(JSON.stringify({ value: "always-ask" }));
  await S.send(b, "hello");
  assert.deepEqual(runs[0].slice(1), [...OMP_ASK, "--model", "p/m1"]);
});

test("a tool OpenCode refused is said as that in the chat", async () => {
  const { S, b, oc } = await scout({ agent: "opencode", session: "ses_x1" });
  const real = oc.handle;
  fake.commands.opencode = (args) => (args[0] !== "session" ? real(args) : ok(JSON.stringify({ messages: [
    { id: "m1", type: "user", text: "do it", time: { created: 1 } },
    { id: "m2", type: "assistant", time: { created: 2 }, error: { type: "aborted", message: "Step interrupted" },
      content: [{ type: "tool", name: "shell", state: { status: "error", input: { command: "rm x" }, error: { type: "aborted", message: "The user declined this tool call" } } }] },
  ] })));
  const items = await S.transcript(b);
  assert.deepEqual(items.map((i) => i.kind), ["user", "step", "error"]);
  assert.equal(items[2].text, "Not run: you didn't allow it.");
});

// ---- detection ----

/** Fresh detection on a machine with these programs: name -> handler(args). */
async function machine(handlers) {
  await view("view");
  programs(...Object.keys(handlers));
  for (const [name, handle] of Object.entries(handlers)) fake.commands[name] = handle;
  const H = await mod("bots/harness.js"), win = await mod("bots/win.js");
  H.reset(); win.forget();
  return H;
}
const versioned = (version, more) => (args) => (args[0] === "--version" ? ok(version) : more(args));
const by = (rows) => Object.fromEntries(rows.map((r) => [r.key, r]));

test("detection: ready, not signed in with the command to run, and can be installed with its command", async () => {
  const H = await machine({
    claude: versioned("2.1.0 (Claude Code)", () => ok(JSON.stringify({ loggedIn: false }))),
    codex: versioned("codex-cli 0.133.0", (a) => (a[0] === "login" ? ok("Logged in using an API key - sk-abc123***XYZ") : ok(JSON.stringify({ models: [{ slug: "gpt-x", display_name: "GPT X", visibility: "list" }, { slug: "hidden", visibility: "hide" }] })))),
    omp: versioned("omp/19.8.12", () => ok(JSON.stringify({ models: [{ provider: "zen", id: "a", selector: "zen/a", name: "A", kind: "chat" }, { provider: "zen", id: "e", kind: "embedding" }] }))),
  });
  const rows = by(await H.detect());
  assert.deepEqual([rows.claude.state, rows.claude.command, rows.claude.version], ["signin", "claude auth login", "2.1.0"]);
  assert.deepEqual([rows.codex.state, rows.codex.models], ["ready", [["gpt-x", "GPT X"]]]);
  assert.deepEqual([rows.omp.state, rows.omp.version, rows.omp.models], ["ready", "19.8.12", [["zen/a", "A"]]]);
  assert.deepEqual([rows.opencode.state, rows.opencode.command], ["absent", "npm i -g @opencode/cli"]);
  assert.ok(!JSON.stringify(rows).includes("sk-abc"), "what a status command says about a key is not kept");
});

test("detection: broken (a package with no program, an old version, a program that won't start)", async () => {
  const H = await machine({
    codex: () => ({ code: 1, stdout: "", stderr: "boom" }),
    opencode: versioned("1.3.4", () => ok()),
  });
  const npm = process.platform === "win32" ? ["AppData", "Roaming", "npm", "node_modules"] : [".npm-global", "lib", "node_modules"];
  mkdirSync(join(fake.home, ...npm, "command-code", "dist"), { recursive: true });
  mkdirSync(join(fake.home, ...npm, "@openai", "codex"), { recursive: true });
  const rows = by(await H.detect());
  assert.equal(rows["command-code"].state, "broken");
  assert.equal(rows["command-code"].command, "npm i -g command-code");
  assert.equal(rows.opencode.state, "broken");
  assert.match(rows.opencode.note, /OpenCode 2 or newer/);
  assert.equal(rows.codex.state, "broken");
});

test("detection: OpenCode is signed in when it has models, and a subscription's Anthropic models aren't offered", async () => {
  const models = "gate/kimi\nanthropic/claude-x\n";
  for (const [type, want, noted] of [["oauth", ["gate/kimi"], true], ["api", ["gate/kimi", "anthropic/claude-x"], false]]) {
    const H = await machine({ opencode: versioned("opencode v2.0.16", (a) => (a[0] === "models" ? ok(models) : ok(JSON.stringify([{ integrationID: "anthropic", type }])))) });
    const row = by(await H.detect()).opencode;
    assert.deepEqual([row.state, row.models.map((m) => m[0])], ["ready", want]);
    assert.equal(/Claude Pro or Max/.test(row.note ?? ""), noted);
  }
  const H = await machine({ opencode: versioned("opencode v2.0.16", () => ok("")) });
  assert.equal(by(await H.detect()).opencode.state, "signin");
});

test("detection: what was found is kept for the next window, and each row is told as it answers", async () => {
  const H = await machine({ claude: versioned("2.1.0", () => ok(JSON.stringify({ loggedIn: true }))) });
  const S = await mod("bots/store.js"), seen = [];
  await H.detect({ onRow: (rows) => seen.push(rows.length), keep: S.put });
  assert.deepEqual(seen, [1, 2, 3, 4, 5]);
  H.reset();
  assert.equal(by(await H.cached()).claude.state, "ready");
});

test("detection: OpenCode's list is empty the first time a folder is asked from, and that isn't signed out", async () => {
  let asked = 0;
  const H = await machine({ opencode: versioned("opencode v2.0.16", () => ok(asked++ ? "gate/kimi\n" : "")) });
  const row = by(await H.detect()).opencode;
  assert.deepEqual([row.state, row.models], ["ready", [["gate/kimi", "kimi"]]]);
});

test("a new model leaves a running terminal harness alone; a new permission ends it", async () => {
  reset();
  const S = await mod("bots/store.js");
  await makeBot("scout", { agent: "codex" });
  const b = (await S.listBots())[0];
  fake.terminals = [{ address: "t1", state: "live", status: "idle", labels: { bot: "scout", chat: "home" } }];
  const killed = () => fake.log.exec.filter((e) => e.command === "hc" && e.args[0] === "kill").length;
  await S.configure(b, { model: "gpt-x" });
  assert.equal(killed(), 0, "Bots can't resume a terminal's conversation, so it is not ended");
  await S.configure(b, { permission: "ask" });
  assert.equal(killed(), 1, "a stricter mode has to hold at once");
});

test("OpenCode quotes a message that has spaces: the chat shows what was typed", async () => {
  // `opencode run` wraps such an argument in quotes and escapes the ones inside, as OpenCode 2.0.16 does.
  const stored = (sent) => `"${sent.replace(/"/g, '\\"')}"`;
  const said = ['say "hello" to me', '"quoted, the whole of it"'];
  const { S, b } = await scout({ agent: "opencode" });
  fake.commands.opencode = (args) => (args[0] === "session" && args[1] === "export"
    ? ok(JSON.stringify({ messages: said.map((text, i) => ({ id: `m${i}`, type: "user", text: stored(`[Herdr time: 2026-01-31 17:05 Sat]\n${text}`), time: { created: i + 1 } })) }))
    : ok("{}"));
  b.session = "ses_bot1";
  assert.deepEqual((await S.transcript(b)).map((i) => i.text), said);
});

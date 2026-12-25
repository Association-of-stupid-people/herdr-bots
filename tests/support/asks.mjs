// What core-asks and core-permits share: a bot with terminals as hc tells of them, and Claude Code's
// PermissionRequest hook run for real, with sh.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./harness.mjs";
import * as sc from "./screens.mjs";

export const A = await mod("bots/asks.js");
export const P = await mod("bots/permits.js");
export const S = await mod("bots/store.js");
export const W = await mod("bots/win.js");

export const running = new Set();
export const end = (child) => {
  if (process.platform === "win32") spawnSync(`${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\taskkill.exe`, ["/pid", String(child.pid), "/t", "/f"]);
  child.kill("SIGKILL");
  for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe?.destroy();
};
test.afterEach(async () => { for (const h of running) end(h.child); running.clear(); });

/** A bot with terminals. `status` is what hc says of each; `screen` what it shows. */
export async function world() {
  reset();
  await makeBot("scout", { first: false });
  const [b] = await S.listBots();
  const terms = {}, pressed = [];
  const add = (address, { chat = "home", labels = {}, status = "blocked", kind = "permission", msg = "", turn = 1, since = Date.now() - 1000, screen = sc.idle() } = {}) => {
    terms[address] = { screen, kind, msg, turn, since };
    fake.terminals = [...fake.terminals, { address, state: "live", status, labels: { bot: "scout", chat, ...labels } }];
    return terms[address];
  };
  fake.commands.hc = (args) => {
    const t = terms[args[1] === "--" ? args[2] : args[1]];
    const out = (stdout) => ({ code: 0, stdout, stderr: "" });
    if (args[0] === "get") return t ? out(JSON.stringify({ status: { kind: t.kind, msg: t.msg }, turn: t.turn, status_ms: t.since })) : { code: 1, stdout: "", stderr: "no such terminal" };
    if (args[0] === "read") return out(t?.screen ?? "");
    if (args[0] === "keys" || args[0] === "send") pressed.push(args.join(" "));
    return out("{}");
  };
  const settings = await P.withPermits({ hooks: {} }, "sh", b, "home");
  await P.beat(); // a window that shows cards is open
  return { b, add, terms, pressed, hook: settings.hooks.PermissionRequest[0].hooks[0] };
}

const env = { ...process.env, PATH: W.IS_WINDOWS ? "C:\\Windows\\System32" : "/nowhere" };
delete env.Path;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Runs the hook as Claude Code does for one request. `more`: other fields of its input; `args`: in place of the hook's. */
export async function started(w, tool, input, { more = {}, args = w.hook.args } = {}) {
  const sh = W.IS_WINDOWS ? await W.find("sh") : "/bin/sh";
  const child = spawn(sh, args, { env });
  const h = { child, said: "" };
  child.stdout.on("data", (d) => { h.said += d; });
  child.stderr.on("data", (d) => { h.said += d; });
  h.done = new Promise((done) => child.on("close", () => { running.delete(h); done(h.said ? JSON.parse(h.said).hookSpecificOutput.decision : null); }));
  running.add(h);
  child.stdin.end(JSON.stringify({ session_id: "s", hook_event_name: "PermissionRequest", tool_name: tool, tool_input: input, ...more }));
  return h;
}
/** The same, and waits until it is waiting. */
export async function asked(w, tool, input, how) {
  const had = (await P.requests(w.b)).map((r) => r.file);
  const h = await started(w, tool, input, how);
  for (let i = 0; i < 100; i++) {
    const now = (await P.requests(w.b)).find((r) => !had.includes(r.file));
    if (now) return Object.assign(h, { request: now });
    await sleep(100);
  }
  throw new Error("the hook did not ask");
}
// A card's blocks as one text, the ones that are Herdr's own words named.
export const drawn = (blocks) => blocks.map((x) => (x.kind === "code" ? x.text : `<${x.kind}> ${x.text}`)).join("\n");
export const bash = (command, description) => ({ command, ...(description ? { description } : {}) });
// A press: the key of the option that does this.
export const press = (ask, does, more = {}) => ({ option: ask.options.find((o) => o.does === does).key, ...more });
// (A limit only for a hook that never ends: it is long, as a busy machine is slow to start programs.)
export const within = (h, ms = 60000) => {
  let timer; // cleared, or a test file stays open until it is over
  return Promise.race([h.done.then(() => true), new Promise((r) => { timer = setTimeout(r, ms, false); })]).finally(() => clearTimeout(timer));
};
export const left = (w) => { const d = join(fake.home, ".herdr", "bots-asks", "scout", "home"); return existsSync(d) ? readdirSync(d) : []; };
export const one = async (b) => { const asks = await A.readAsks(b); assert.equal(asks.length, 1, JSON.stringify(asks)); return asks[0]; };

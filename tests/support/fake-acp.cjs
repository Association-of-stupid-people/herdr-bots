// A stand-in for an agent that speaks ACP over stdio. What a prompt says decides what it does:
//   ask      asks for permission, and writes "made" into made.txt only when it is selected to
//   hang     works until cancelled        stubborn  ignores the cancel
//   tree     leaves a detached child behind and hangs
//   crash    exits                        huge      sends a very large piece of output
// anything else is said back. What it received goes into received.jsonl in its cwd.
"use strict";
const fs = require("fs"), path = require("path"), { spawn } = require("child_process");

const file = (name) => path.join(process.cwd(), name);
const note = (what) => fs.appendFileSync(file("received.jsonl"), `${JSON.stringify(what)}\n`);
const write = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const reply = (id, result) => write({ id, result });
let session = null, running = null, nextId = 1000;
const waiting = new Map();

const say = (text, kind = "agent_message_chunk") => write({ method: "session/update", params: { sessionId: session, update: { sessionUpdate: kind, content: { type: "text", text } } } });
const tool = (update) => write({ method: "session/update", params: { sessionId: session, update } });
const request = (method, params) => new Promise((done) => { const id = ++nextId; waiting.set(id, done); write({ id, method, params }); });
const end = (stopReason = "end_turn") => { const id = running; running = null; if (id !== null) reply(id, { stopReason }); };

async function prompt(text) {
  if (text === "ask") {
    tool({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Write made.txt", kind: "edit", status: "pending" });
    // Also things nobody may be given.
    const file_ = await request("fs/write_text_file", { sessionId: session, path: file("made.txt"), content: "x" });
    note({ fs: file_ });
    const answer = await request("session/request_permission", { sessionId: session, toolCall: { toolCallId: "t1", title: "Write made.txt", kind: "edit", rawInput: { path: "made.txt" } },
      options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] });
    note({ permission: answer });
    const allowed = answer.result?.outcome?.optionId === "once";
    if (allowed) fs.writeFileSync(file("made.txt"), "made");
    tool({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: allowed ? "completed" : "failed" });
    say(allowed ? "Done." : "Not done.");
    return end();
  }
  if (text === "hang" || text === "stubborn") return void say("Working");
  if (text === "tree") {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    child.unref();
    fs.writeFileSync(file("child.pid"), String(child.pid));
    return void say("Working");
  }
  if (text === "crash") { process.stderr.write("boom sk-0123456789abcdefghijklmnopqrstuv\n"); process.exit(7); }
  if (text === "huge") { say("x".repeat(3_000_000)); return end(); }
  say("said: "); say(text);
  end();
}

let buffered = "", stubborn = false;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (data) => {
  buffered += data;
  for (let at; (at = buffered.indexOf("\n")) >= 0;) {
    const m = JSON.parse(buffered.slice(0, at));
    buffered = buffered.slice(at + 1);
    if (m.method === undefined) { waiting.get(m.id)?.(m); waiting.delete(m.id); continue; }
    note({ method: m.method, params: m.params });
    if (m.method === "initialize") reply(m.id, { protocolVersion: 1, agentCapabilities: { loadSession: true } });
    else if (m.method === "session/new" || m.method === "session/load") {
      if (m.method === "session/load" && !fs.existsSync(file("session.txt"))) { write({ id: m.id, error: { code: -32000, message: "no such session" } }); continue; }
      session = m.params.sessionId ?? `ses_${process.pid}`;
      if (m.method === "session/load") say("said long ago");
      fs.writeFileSync(file("session.txt"), session);
      reply(m.id, { sessionId: session, configOptions: [{ id: "model", options: [{ value: "zen/a" }, { value: "zen/b" }] }] });
    } else if (m.method === "session/set_config_option") reply(m.id, { configOptions: [{ id: "model", currentValue: fs.existsSync(file("stays.txt")) ? "zen/a" : m.params.value }] });
    else if (m.method === "session/prompt") { running = m.id; stubborn = m.params.prompt[0].text === "stubborn"; prompt(m.params.prompt[0].text); }
    else if (m.method === "session/cancel") { if (!stubborn) end("cancelled"); }
  }
});
process.stdin.on("end", () => process.exit(0));

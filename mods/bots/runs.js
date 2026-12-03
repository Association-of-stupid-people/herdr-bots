// Automations: what a bot does later, once or on a schedule (Orca: bot-automation-sessions.ts,
// bot-run-results.ts, bot-waits.ts).
//
//   automations/<name>.json   written by the bot or the owner:
//     { name, cron, prompt, enabled, runs_in?: "new" | "home", room?: <group id>, react?: true,
//       agent?: "claude", precheck?: "<shell command>", precheck_timeout?: seconds, grace?: minutes }   on a schedule
//     { name, at, prompt, enabled, room? }                                                              once (a reminder or a wait)
//
// A scheduled run happens in a conversation of its own, in a terminal nobody sees, and ends when
// it is done. Its final message becomes a note in the Home Chat ("Morning digest finished: ...");
// the bot itself reads it with its owner's next message there. `runs_in: "home"` runs it in the
// Home Chat instead; `room` runs it in a group room the bot is a member of (the prompt is posted
// there as an automation-marked owner post the bot answers); `react: true` sends the result to the
// Home Chat as a message the bot answers. `agent: "claude"` runs a conversation of its own with
// Claude Code whatever the bot's own agent is. `precheck` is a shell command run in the bot's folder
// before a scheduled run: when it fails or times out the run is skipped and recorded. `grace` is how
// many minutes late a scheduled run may still start (default 720).
// A one-time run happens in the Home Chat (or its room), however late, and its file is removed.
// Fields the mod doesn't know are kept when it saves a file again.
//
// State, outside the bot's home: runs.json (runs going on), results.jsonl (their results, each
// seen by the bot or not), run-history.jsonl (every run, miss and skip: { id, n, at, name, outcome:
// "completed" | "failed" | "skipped" | "started", note, output?, truncated?, took?, session?, trigger? },
// n being the run's number among its automation's), schedule.json (when each schedule was last looked at).

import { exec } from "./win.js";
import { readTextFile, writeTextFile, terminals } from "herdr";
import { put, send, start, stateDir, readJsonDir, claim, claudeFlags, claudeTranscript, statusAt, driverOf, brief, sessionFile, addRider, limitOf, isoNow, listBots, HOME } from "./store.js";
import { uuid, identity, quiet } from "./bot.js";
import { parse, latestDue } from "./cron.js";
import { mail } from "./mail.js";
import { guard } from "./memory.js";
import { listGroups, postAutomation } from "./groups.js";

/** How late a scheduled run may start by default (Orca's missed-run grace), and how long one may take. */
const GRACE_MIN = 720, RUN_LIMIT = 30 * 60000;
/** The most of a run's output the history keeps (the run page then says it is the latest saved output). */
const OUTPUT_KEPT = 5000;
const KNOWN = ["name", "cron", "at", "prompt", "enabled", "runs_in", "chat", "react", "room", "agent", "precheck", "precheck_timeout", "grace"];
/** What the bot's next message carries of results it hasn't seen (Orca's limits). */
const SHOWN = { results: 10, chars: 4000, each: 400 };

const two = (n) => String(n).padStart(2, "0");
const clock = (ms) => { const d = new Date(ms); const h = d.getHours(); return `${h % 12 || 12}:${two(d.getMinutes())} ${h < 12 ? "AM" : "PM"}`; };

export async function listAutomations(b) {
  const found = await readJsonDir(`${b.home}/automations`);
  return found.map(({ file, data }) => {
    // Either a schedule (`cron`) or one time (`at`, local): the latter is removed once it ran.
    const at = data.at ? Date.parse(String(data.at)) : NaN;
    return {
      file, name: String(data.name ?? file.replace(/\.json$/, "")), cron: String(data.cron ?? ""),
      at: Number.isFinite(at) ? at : null, atText: data.at ? String(data.at) : "",
      prompt: String(data.prompt ?? ""), enabled: data.enabled !== false,
      runsIn: data.runs_in === "home" || data.chat === "home" ? "home" : "new", react: data.react === true,
      room: typeof data.room === "string" && data.room ? data.room : "", agent: data.agent === "claude" ? "claude" : "",
      precheck: typeof data.precheck === "string" ? data.precheck.trim() : "",
      precheckTimeout: Number.isFinite(Number(data.precheck_timeout)) && Number(data.precheck_timeout) > 0 ? Math.min(600, Math.floor(Number(data.precheck_timeout))) : 60,
      grace: Number.isFinite(Number(data.grace)) && data.grace !== "" && data.grace != null ? Math.max(0, Math.floor(Number(data.grace))) : GRACE_MIN,
      extra: Object.fromEntries(Object.entries(data).filter(([k]) => !KNOWN.includes(k))),
      valid: data.at ? Number.isFinite(at) : Boolean(parse(data.cron)),
    };
  }).sort((x, y) => x.name.localeCompare(y.name));
}

/** The file name an automation of this name gets. */
export const fileOf = (name) => `${String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "automation"}.json`;

/** Writes an automation (a new one, or one changed): the shape `listAutomations` reads, plus what the file held that the mod doesn't know. */
export async function saveAutomation(b, a) {
  await exec("mkdir", ["-p", `${b.home}/automations`]);
  const file = a.file || fileOf(a.name);
  await put(`${b.home}/automations/${file}`, JSON.stringify({ ...(a.extra ?? {}), name: a.name, ...(a.atText ? { at: a.atText } : { cron: a.cron }), prompt: a.prompt,
    ...(a.room ? { room: a.room } : a.runsIn === "home" ? { runs_in: "home" } : {}), ...(a.react && !a.room ? { react: true } : {}),
    ...(a.agent && !a.room && a.runsIn !== "home" ? { agent: a.agent } : {}),
    ...(a.atText ? {} : { ...(a.precheck ? { precheck: a.precheck, precheck_timeout: a.precheckTimeout ?? 60 } : {}), ...(a.grace != null && a.grace !== GRACE_MIN ? { grace: a.grace } : {}) }),
    enabled: a.enabled !== false }, null, 2) + "\n");
  return file;
}

export async function removeAutomation(b, a) {
  await exec("rm", ["-f", `${b.home}/automations/${a.file}`]);
}

// Rewrites one of the record files without the rows of an automation (`to` null), or with its rows under a new name.
async function rewriteRows(b, file, from, to) {
  const path = `${stateDir(b)}/${file}`, raw = await readTextFile(path);
  if (raw == null) return;
  const rows = raw.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const next = rows.filter((r) => r.name !== from || to != null).map((r) => (r.name === from ? { ...r, name: to } : r));
  try { await writeTextFile(path, next.map((r) => JSON.stringify(r)).join("\n") + (next.length ? "\n" : ""), raw); } catch {}
}
/** An automation was deleted: its run history goes with it ("Delete <name> and its run history."). */
export async function forgetRuns(b, name) { await rewriteRows(b, "run-history.jsonl", name, null); }
/** An automation was renamed: its runs keep their place under the new name. */
export async function renameRuns(b, from, to) {
  if (from === to) return;
  await rewriteRows(b, "run-history.jsonl", from, to);
  await rewriteRows(b, "results.jsonl", from, to);
}

// ---- the record of runs ----

const append = async (b, file, row) => {
  await exec("mkdir", ["-p", stateDir(b)]);
  await exec("sh", ["-c", 'printf "%s\\n" "$1" >> "$2"; tail -n 400 "$2" > "$2.tmp" && mv "$2.tmp" "$2"', "sh", JSON.stringify(row), `${stateDir(b)}/${file}`]);
};
const rowsOf = async (b, file) => ((await readTextFile(`${stateDir(b)}/${file}`)) ?? "").split("\n").filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

/** Every run, miss and skip of the bot's automations, oldest first: { id, n, at, name, outcome: "completed" | "failed" | "skipped" | "started", note, output?, truncated?, took?, session?, trigger? }. */
export const runHistory = (b) => rowsOf(b, "run-history.jsonl");

// Records one run, giving it its id and its number among its automation's runs.
async function record(b, row) {
  const mine = (await rowsOf(b, "run-history.jsonl")).filter((r) => r.name === row.name);
  const n = mine.reduce((top, r, i) => Math.max(top, r.n ?? i + 1), 0) + 1;
  const text = typeof row.output === "string" ? row.output.trim() : "";
  const { output: _drop, ...rest } = row;
  await append(b, "run-history.jsonl", { id: uuid().slice(0, 8), n, at: Date.now(), ...rest, ...(text ? { output: text.slice(0, OUTPUT_KEPT), ...(text.length > OUTPUT_KEPT ? { truncated: true } : {}) } : {}) });
}

/**
 * The runs of one automation (all when `name` is omitted), newest first, for its page: the history
 * plus the runs going on now ("running"). Rows from before runs had ids get one from their time.
 */
export async function runRecords(b, name) {
  const rows = await runHistory(b), seen = new Set(rows.map((r) => r.id).filter(Boolean));
  const counts = {};
  const done = rows.map((r) => { counts[r.name] = (counts[r.name] ?? 0) + 1; return { ...r, id: r.id ?? `t${r.at}`, n: r.n ?? counts[r.name] }; });
  const live = (await running(b)).filter((r) => !seen.has(r.id)).map((r) => ({ id: r.id, n: null, at: r.at, name: r.name, outcome: "running", note: "", session: r.session, trigger: r.trigger }));
  return [...done, ...live].filter((r) => !name || r.name === name).sort((x, y) => y.at - x.at);
}
/** The results that became notes in the Home Chat, oldest first: { id, at, name, outcome: "finished" | "failed", text, session, seen }. */
export const results = (b) => rowsOf(b, "results.jsonl");

const runsPath = (b) => `${stateDir(b)}/runs.json`;
async function running(b) { try { return JSON.parse((await readTextFile(runsPath(b))) ?? "[]"); } catch { return []; } }

/** The terminal of a run that is going on, or null. */
export const runTerm = (b, id) => terminals().find((t) => t.labels?.bot === b.slug && t.labels?.run === id && t.state === "live") ?? null;

// ---- running one ----

const ownRun = (a) => `[Herdr schedule: ${a.name}]\n${a.prompt}\n\n(This is a run of your automation "${a.name}", in a conversation of its own. Your owner sees only your final message, as a note in your Home Chat: make it the result, complete in itself. End with NO_REPLY when there is nothing to tell them.)`;

/** What the owner reads when a bot has left the room its automation runs in (Orca: bot-group-automation-run.ts). */
export const leftRoom = (name) => `${name} is no longer a member of that group room, so the automation can't run there. Edit it to run somewhere else.`;

/** The room an automation runs in, if the bot is still in it: { g, bots }, or throws with Orca's words. */
async function roomOf(b, a) {
  const g = (await listGroups()).find((x) => x.id === a.room);
  if (!g || !g.members.includes(b.slug)) throw new Error(leftRoom(b.name));
  return { g, bots: await listBots() };
}

/**
 * Runs an automation now. A schedule gets a conversation of its own (or the Home Chat, or a group
 * room, when it says so); a one-time run happens in the Home Chat (or its room). `trigger`:
 * "scheduled" | "manual" | "once" (what the run page says started it). Returns "new" | "home" | "room".
 */
export async function runAutomation(b, a, trigger = a.at != null ? "once" : "manual") {
  if (a.room) {
    try {
      const { g, bots } = await roomOf(b, a);
      const sent = await postAutomation(g, `@${b.name} ${a.prompt}`, bots, { name: a.name, file: a.file, bot: b.slug });
      if (!sent.bots.length) throw new Error(`${b.name} didn't start in the group room “${g.name}”; the room says why.`); // the turn did not start
      await record(b, { name: a.name, outcome: "started", note: `In the group room “${g.name}”.`, trigger });
    } catch (e) {
      await record(b, { name: a.name, outcome: "failed", note: String(e?.message ?? e), trigger });
      throw e;
    }
    return "room";
  }
  // Its own conversation is Claude Code's: a bot on another agent runs it in the Home Chat, unless the automation names Claude.
  if (a.at != null || a.runsIn === "home" || (driverOf(b) !== "claude" && a.agent !== "claude")) {
    await mail(b, `[Herdr schedule: ${a.name}]\n${a.prompt}`, HOME);
    await record(b, { name: a.name, outcome: "started", note: "In the Home Chat.", trigger });
    return "home";
  }
  await brief(b);
  const id = uuid().slice(0, 8), session = uuid();
  const list = await running(b);
  await exec("mkdir", ["-p", stateDir(b)]);
  await put(runsPath(b), JSON.stringify([...list, { id, name: a.name, session, at: Date.now(), react: a.react, trigger }]));
  try {
    await start([`bot=${b.slug}`, `run=${id}`], b.home, ["claude", ...claudeFlags(b), "--append-system-prompt", identity(b.name), "--session-id", session,
      "--", `[Herdr time: ${isoNow().replace("T", " ").slice(0, 16)}]\n${ownRun(a)}`]);
  } catch (e) {
    await put(runsPath(b), JSON.stringify((await running(b)).filter((r) => r.id !== id)));
    await finish(b, { id, name: a.name, session, at: Date.now(), trigger }, "failed", `"${a.name}" couldn't start. ${e?.message ?? e}`);
    throw e;
  }
  return "new";
}

/** Runs the automation's precheck in the bot's folder: { ok: true }, or { ok: false, why } in Orca's words. */
export async function precheck(b, a) {
  if (!a.precheck) return { ok: true };
  const t0 = Date.now();
  try {
    const r = await exec("sh", ["-c", a.precheck], { cwd: b.home, timeout: a.precheckTimeout * 1000 });
    return r.code === 0 ? { ok: true } : { ok: false, why: `Precheck exited with code ${r.code ?? "unknown"}.` };
  } catch (e) {
    return Date.now() - t0 >= a.precheckTimeout * 1000 - 500 ? { ok: false, why: `Precheck timed out after ${Math.max(1, Math.round((Date.now() - t0) / 1000))}s.` } : { ok: false, why: `Precheck failed: ${e?.message ?? e}` };
  }
}

// One run is over: its record, its note in the Home Chat, and what the owner is told.
async function finish(b, run, outcome, text) {
  const said = outcome === "finished" ? quiet(text) : { text, quiet: false };
  await record(b, { id: run.id, name: run.name, outcome: outcome === "finished" ? "completed" : "failed",
    note: outcome === "finished" ? (said.text.trim() ? said.text.trim().split("\n")[0].slice(0, 200) : "Nothing to report.") : text, output: outcome === "finished" ? said.text : text, session: run.session, took: Date.now() - run.at, trigger: run.trigger });
  // A quiet result tells nobody.
  if (outcome === "finished" && !said.text.trim()) return null;
  if (outcome === "finished" && run.react) { await mail(b, `[Herdr result: ${run.name}]\nResult of "${run.name}":\n\n${said.text.trim()}`, HOME); return null; }
  const row = { id: run.id, at: Date.now(), name: run.name, outcome, text: said.text.trim(), session: run.session, seen: false };
  await append(b, "results.jsonl", row);
  return row;
}

/**
 * Looks at the runs going on: one whose agent has finished its turn is ended and its final
 * message recorded; one whose agent is gone, or that ran too long, failed. Returns the results
 * that just arrived: [{ name, outcome, text }].
 */
export async function tickRuns(b) {
  const path = runsPath(b);
  const raw = await readTextFile(path);
  let list = [];
  try { list = JSON.parse(raw ?? "[]"); } catch {}
  if (!list.length) return [];
  const left = [], over = [];
  for (const r of list) {
    const t = runTerm(b, r.id), st = t ? statusAt(t) : null, age = Date.now() - r.at;
    if (t && (st === "working" || st === "starting" || st === "blocked") && age < RUN_LIMIT) { left.push(r); continue; }
    if (!t && age < 20000) { left.push(r); continue; } // its terminal is still coming up
    over.push({ r, t });
  }
  if (!over.length) return [];
  try { await writeTextFile(path, JSON.stringify(left), raw); } catch { return []; } // another copy has them
  const arrived = [];
  for (const { r, t } of over) {
    const said = (await sessionFile(r.session)) ? [...(await claudeTranscript(r.session, 80))].reverse().find((i) => i.kind === "text" || i.kind === "limit") : null;
    if (t) { try { await exec("hc", ["kill", t.address]); } catch {} }
    try { await guard(b, `Automation ${r.name}`); } catch {}
    const late = Date.now() - r.at >= RUN_LIMIT;
    const row = said?.kind === "text" && !late ? await finish(b, r, "finished", said.text)
      : await finish(b, r, "failed", said?.kind === "limit" ? `"${r.name}" stopped at the usage limit.` : late ? `"${r.name}" ran too long and was stopped.` : `"${r.name}" ended before it finished.`);
    if (row) arrived.push(row);
  }
  return arrived;
}

// ---- what is due ----

const schedulePath = (b) => `${stateDir(b)}/schedule.json`;

/**
 * Runs what is due. Every copy of the mod may call this: the schedule file (when each
 * automation was last looked at) is replaced only if nobody else replaced it first, so a due
 * run starts once. A schedule seen for the first time starts counting from now. A paused bot's
 * runs are skipped and recorded, not caught up later; one missed past the grace window is
 * recorded as missed. One-time runs wait for a paused bot and then run, however late.
 */
export async function runDue(b) {
  const all = (await listAutomations(b)).filter((a) => a.enabled && a.valid && a.prompt.trim());
  const failed = [];
  if (!b.paused) {
    for (const a of all.filter((x) => x.at != null && x.at <= Date.now())) {
      const claimed = `${b.home}/automations/.ran-${a.file}`;
      if (!(await claim(`${b.home}/automations/${a.file}`, claimed))) continue;
      // A one-time run that can't start is gone like one that ran, but the owner is told.
      try { await runAutomation(b, a, "once"); } catch (e) { failed.push({ name: a.name, outcome: "failed", text: `"${a.name}" couldn't start. ${e?.message ?? e}` }); }
      await exec("rm", ["-f", claimed]);
    }
  }
  const autos = all.filter((a) => a.at == null);
  await exec("mkdir", ["-p", stateDir(b)]);
  const path = schedulePath(b);
  let raw = await readTextFile(path);
  if (raw == null) { // moved here from the bot's own folder, where the bot could rewrite it
    const old = await readTextFile(`${b.home}/automations/.state.json`);
    if (old != null) { await put(path, old); raw = old; await exec("rm", ["-f", `${b.home}/automations/.state.json`]); }
  }
  if (!autos.length && raw == null) return failed;
  let state = {};
  try { state = JSON.parse(raw ?? "{}"); } catch {}
  const now = Date.now(), due = [], skipped = [], nextState = {};
  for (const a of autos) {
    const last = state[a.file];
    if (typeof last !== "number") { nextState[a.file] = now; continue; }
    const within = latestDue(a.cron, last, now, a.grace + 2), ever = latestDue(a.cron, last, now, 60 * 24 * 400);
    if (ever == null) { nextState[a.file] = last; continue; }
    nextState[a.file] = now;
    if (b.paused) skipped.push([a, `${b.name} is paused, so Herdr skipped this run.`]);
    else if (within == null) skipped.push([a, "This run was past its missed-run grace window when Herdr next checked."]);
    else due.push(a);
  }
  const text = JSON.stringify(nextState);
  if (text === (raw ?? "{}")) return failed;
  try { await writeTextFile(path, text, raw); } catch { return failed; } // another copy got there first
  for (const [a, why] of skipped) await record(b, { at: now, name: a.name, outcome: "skipped", note: why, trigger: "scheduled" });
  for (const a of due) {
    const pre = await precheck(b, a);
    if (!pre.ok) { await record(b, { name: a.name, outcome: "skipped", note: pre.why, precheck: true, trigger: "scheduled" }); continue; }
    try { await runAutomation(b, a, "scheduled"); } catch (e) { failed.push({ name: a.name, outcome: "failed", text: `"${a.name}" couldn't start. ${e?.message ?? e}` }); }
  }
  return failed;
}

// ---- what the bot reads of them ----

// With its owner's next message in the Home Chat, the bot is given the results it has not seen (the owner saw them as notes).
addRider(async (b, chat, opts) => {
  if (chat !== HOME || !opts.owner) return "";
  const path = `${stateDir(b)}/results.jsonl`;
  const raw = await readTextFile(path);
  const rows = (raw ?? "").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const unseen = rows.filter((r) => !r.seen);
  if (!unseen.length) return "";
  try { await writeTextFile(path, rows.map((r) => JSON.stringify({ ...r, seen: true })).join("\n") + "\n", raw); } catch { return ""; }
  const shown = unseen.slice(-SHOWN.results);
  let lines = shown.map((r) => `- ${clock(r.at)}, ${r.name}, ${r.outcome === "finished" ? "finished" : "couldn't finish"}: ${r.text.replace(/\s+/g, " ").slice(0, SHOWN.each)}`);
  while (lines.join("\n").length > SHOWN.chars && lines.length > 1) lines = lines.slice(1);
  const earlier = unseen.length - lines.length;
  return `[Herdr mark: results ${unseen.length}]\n[Since your last message: ${unseen.length === 1 ? "1 automation result" : `${unseen.length} automation results`} arrived in this chat. You haven't seen them; the user saw them as notes.\n${earlier > 0 ? `(+${earlier} earlier ${earlier === 1 ? "result" : "results"})\n` : ""}${lines.join("\n")}]`;
});

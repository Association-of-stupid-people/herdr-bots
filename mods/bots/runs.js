// Automations: what a bot does later, once or on a schedule (Orca: bot-automation-sessions.ts,
// bot-run-results.ts, bot-waits.ts).
//
//   automations/<name>.json   written by the bot or the owner:
//     { name, cron, prompt, enabled, runs_in?: "new" | "home", react?: true }   on a schedule
//     { name, at, prompt, enabled }                                             once (a reminder or a wait)
//
// A scheduled run happens in a conversation of its own, in a terminal nobody sees, and ends when
// it is done. Its final message becomes a note in the Home Chat ("Morning digest finished: ...");
// the bot itself reads it with its owner's next message there. `runs_in: "home"` runs it in the
// Home Chat instead; `react: true` sends the result to the Home Chat as a message the bot answers.
// A one-time run happens in the Home Chat, however late, and its file is removed.
//
// State, outside the bot's home: runs.json (runs going on), results.jsonl (their results, each
// seen by the bot or not), run-history.jsonl (every run, miss and skip), schedule.json (when each
// schedule was last looked at).

import { exec } from "./win.js";
import { readTextFile, writeTextFile, terminals } from "herdr";
import { put, startAllowed, claudeHad, stateDir, readJsonDir, claim, recover, update, resolve, claudeFlags, claudeTranscript, statusAt, driverOf, brief, sessionFile, addRider, isoNow, isDeleted, present, rightsNow, HOME } from "./store.js";
import { checkFolder } from "./rights.js";
import { uuid, identity, quiet } from "./bot.js";
import { parse, latestDue } from "./cron.js";
import { mail } from "./mail.js";
import { guard } from "./memory.js";
import { need } from "./env.js";

/** How late a scheduled run may start (Orca's missed-run grace), and how long one may take. */
const GRACE_MIN = 722, RUN_LIMIT = 30 * 60000;
/** What the bot's next message carries of results it hasn't seen (Orca's limits). */
const SHOWN = { results: 10, chars: 4000, each: 400 };

const two = (n) => String(n).padStart(2, "0");
const clock = (ms) => { const d = new Date(ms); const h = d.getHours(); return `${h % 12 || 12}:${two(d.getMinutes())} ${h < 12 ? "AM" : "PM"}`; };

export async function listAutomations(b, listed = null) {
  const found = await readJsonDir(`${b.home}/automations`, listed);
  return found.map(({ file, data }) => {
    // Either a schedule (`cron`) or one time (`at`, local): the latter is removed once it ran.
    const at = data.at ? Date.parse(String(data.at)) : NaN;
    return {
      file, name: String(data.name ?? file.replace(/\.json$/, "")), cron: String(data.cron ?? ""),
      at: Number.isFinite(at) ? at : null, atText: data.at ? String(data.at) : "",
      prompt: String(data.prompt ?? ""), enabled: data.enabled !== false,
      runsIn: data.runs_in === "home" || data.chat === "home" ? "home" : "new", react: data.react === true,
      item: Number(data.item) || null, // a wait set for an item (care.js)
      valid: data.at ? Number.isFinite(at) : Boolean(parse(data.cron)),
    };
  }).sort((x, y) => x.name.localeCompare(y.name));
}

export async function saveAutomation(b, a) {
  await exec("mkdir", ["-p", `${b.home}/automations`]);
  const file = a.file || `${a.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "automation"}.json`;
  // What the file holds besides (the bot writes these files too) stays.
  let had = {};
  try { had = JSON.parse((await readTextFile(`${b.home}/automations/${file}`)) ?? "{}") ?? {}; } catch {}
  const { name: _n, at: _a, cron: _c, prompt: _p, runs_in: _i, react: _r, item: _t, enabled: _e, ...other } = had;
  await put(`${b.home}/automations/${file}`, JSON.stringify({ ...other, name: a.name, ...(a.atText ? { at: a.atText } : { cron: a.cron }), prompt: a.prompt,
    ...(a.runsIn === "home" ? { runs_in: "home" } : {}), ...(a.react ? { react: true } : {}), ...(a.item ? { item: a.item } : {}), enabled: a.enabled !== false }, null, 2) + "\n");
}

export async function removeAutomation(b, a) {
  await exec("rm", ["-f", `${b.home}/automations/${a.file}`]);
}

// ---- the record of runs ----

const append = async (b, file, row) => {
  await exec("mkdir", ["-p", stateDir(b)]);
  // Trimmed only when well over, so a row another copy appends meanwhile is rarely in the way.
  const r = await exec("sh", ["-c", 'printf "%s\\n" "$1" >> "$2" || exit 1; if [ "$(wc -l < "$2")" -gt 500 ]; then tail -n 400 "$2" > "$2.$$" && mv "$2.$$" "$2"; fi', "sh", JSON.stringify(row), `${stateDir(b)}/${file}`]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Couldn't write ${file}.`);
};
const rowsOf = async (b, file) => ((await readTextFile(`${stateDir(b)}/${file}`)) ?? "").split("\n").filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// results.jsonl is read with a call that takes no file over 1 MiB: a result past RESULT characters is
// cut, and says so; past FULL bytes the older rows keep their line and lose their text.
const RESULT = 60000, FULL = 900000, WHOLE = 750000;
const bounded = (text) => (text.length > RESULT ? `${text.slice(0, RESULT)}\n\n… (Cut here: too long to keep. The whole message is in the conversation of this run.)` : text);
const SHRINK = `if [ "$(wc -c < "$1")" -gt ${FULL} ]; then LC_ALL=C awk -v BINMODE=3 -v WHOLE=${WHOLE} '{ line[NR] = $0 }
END { for (i = NR; i > 0; i--) { total += length(line[i]) + 1; if (total > WHOLE && i < NR) sub(/"text":"[^"\\\\]*(\\\\.[^"\\\\]*)*"/, "\\"text\\":\\"(Older: no longer kept here. The conversation of that run has it.)\\"", line[i]) }
  for (i = 1; i <= NR; i++) print line[i] }' "$1" > "$1.$$" && mv "$1.$$" "$1"; fi`;
async function keepResult(b, row) {
  await append(b, "results.jsonl", row);
  // (The row is in: a file that could not be made smaller now is made so after the next one.)
  await exec("sh", ["-c", SHRINK, "sh", `${stateDir(b)}/results.jsonl`]);
}

/** Every run, miss and skip of the bot's automations, oldest first: { at, name, outcome: "completed" | "failed" | "skipped" | "started", note }. */
export const runHistory = (b) => rowsOf(b, "run-history.jsonl");
/**
 * The results that became notes in the Home Chat, oldest first: { id, at, name, outcome: "finished" | "failed", text, session, seen }.
 * With them, one note for each that could not be written yet (tickRuns tries again).
 */
export const results = async (b) => [
  ...(await rowsOf(b, "results.jsonl")),
  ...(await running(b)).filter((r) => r.unkept).map((r) => ({ id: r.id, at: r.unkeptAt, name: r.name, outcome: "failed", session: r.session, seen: true,
    text: `Its result couldn't be kept here (${r.unkept}). Herdr tries again; the conversation of this run has it.` })),
];

const runsPath = (b) => `${stateDir(b)}/runs.json`;
async function running(b) { try { return JSON.parse((await readTextFile(runsPath(b))) ?? "[]"); } catch { return []; } }

/** The terminal of a run that is going on, or null. */
export const runTerm = (b, id) => terminals().find((t) => t.labels?.bot === b.slug && t.labels?.run === id && t.state === "live") ?? null;

// ---- running one ----

const ownRun = (a) => `[Herdr schedule: ${a.name}]\n${a.prompt}\n\n(This is a run of your automation "${a.name}", in a conversation of its own. Your owner sees only your final message, as a note in your Home Chat: make it the result, complete in itself. End with NO_REPLY when there is nothing to tell them.)`;

/**
 * Runs an automation now. A schedule gets a conversation of its own (or the Home Chat, when it
 * says so); a one-time run happens in the Home Chat. Returns "new" | "home".
 */
export async function runAutomation(b, a) {
  await present(b);
  if (a.at != null || a.runsIn === "home" || driverOf(b) !== "claude") {
    await mail(b, `[Herdr schedule: ${a.name}]\n${a.prompt}`, HOME, { ifThere: true });
    await append(b, "run-history.jsonl", { at: Date.now(), name: a.name, file: a.file, outcome: "started", note: "In the Home Chat." });
    return "home";
  }
  const id = uuid().slice(0, 8), session = uuid();
  try {
    await need("claude");
    await checkFolder(await rightsNow(b), "claude");
    await brief(b);
    await exec("mkdir", ["-p", stateDir(b)]);
    await update(runsPath(b), (list) => [...list, { id, name: a.name, file: a.file, session, at: Date.now(), react: a.react }]);
    const claude = await resolve("claude"), asked = `[Herdr time: ${isoNow().replace("T", " ").slice(0, 16)}]\n${ownRun(a)}`;
    await startAllowed(b, async (x) => {
      await checkFolder(x, "claude");
      return { labels: [`bot=${b.slug}`, `run=${id}`], cwd: b.home, argv: [claude, ...claudeFlags(x), "--append-system-prompt", identity(x.name), "--session-id", session, "--", asked] };
    }, { had: () => claudeHad(session), what: "what it was given, so it was not started again" });
  } catch (e) {
    if (e?.unsure && !e.lowered) { // it may be running: it stays on the list, with longer to show up
      await update(runsPath(b), (list) => list.map((r) => (r.id === id ? { ...r, unsure: true } : r)));
      throw e;
    }
    await update(runsPath(b), (list) => (list.some((r) => r.id === id) ? list.filter((r) => r.id !== id) : undefined));
    if (e?.gone) throw e;
    await finish(b, { id, name: a.name, file: a.file, session, at: Date.now() }, "failed", `"${a.name}" couldn't start. ${e?.message ?? e}`);
    throw e;
  }
  return "new";
}

// One run is over: its note in the Home Chat (or the message to the bot), then its record. What the
// owner is to see comes first, so that a run tried again never tells it twice.
async function finish(b, run, outcome, text) {
  const said = outcome === "finished" ? quiet(text) : { text, quiet: false };
  // A quiet result tells nobody.
  const silent = outcome === "finished" && !said.text.trim();
  let row = null, told = false;
  if (!silent && outcome === "finished" && run.react) { await mail(b, `[Herdr result: ${run.name}]\nResult of "${run.name}":\n\n${said.text.trim()}`, HOME); told = true; }
  else if (!silent) {
    row = { id: run.id, at: Date.now(), name: run.name, outcome, text: bounded(said.text.trim()), session: run.session, seen: false };
    await keepResult(b, row);
    told = true;
  }
  try {
    await append(b, "run-history.jsonl", { at: Date.now(), name: run.name, file: run.file, outcome: outcome === "finished" ? "completed" : "failed",
      note: outcome === "finished" ? (said.text.trim() ? said.text.trim().split("\n")[0].slice(0, 200) : "Nothing to report.") : text, session: run.session, took: Date.now() - run.at });
  } catch (e) { if (!told) throw e; }
  return row;
}

/**
 * Looks at the runs going on: one whose agent has finished its turn is ended and its final
 * message recorded; one whose agent is gone, or that ran too long, failed. Returns the results
 * that just arrived: [{ name, outcome, text }].
 */
export async function tickRuns(b) {
  if (await isDeleted(b)) return [];
  const path = runsPath(b);
  const raw = await readTextFile(path);
  let list = [];
  try { list = JSON.parse(raw ?? "[]"); } catch {}
  if (!list.length) return [];
  const left = [], over = [];
  for (const r of list) {
    const t = runTerm(b, r.id), st = t ? statusAt(t) : null, age = Date.now() - r.at;
    // Its result could not be written: tried again, not at every look.
    if (r.unkept && Date.now() - (r.triedAt ?? 0) < 60000) { left.push(r); continue; }
    if (t && (st === "working" || st === "starting" || st === "blocked") && age < RUN_LIMIT) { left.push(r); continue; }
    if (!t && age < (r.unsure ? 5 * 60000 : 20000)) { left.push(r); continue; } // its terminal is still coming up
    over.push({ r, t });
  }
  if (!over.length) return [];
  try { await writeTextFile(path, JSON.stringify(left), raw); } catch { return []; } // another copy has them
  const arrived = [];
  for (const { r, t } of over) {
    try {
      if (t) {
        const k = await exec("hc", ["kill", t.address]);
        // Still running: it stays on the list and is ended next time.
        if (k.code !== 0 && runTerm(b, r.id)) { await update(path, (now) => [...now, r]); continue; }
      }
      const said = (await sessionFile(r.session)) ? [...(await claudeTranscript(r.session, 80))].reverse().find((i) => i.kind === "text" || i.kind === "limit") : null;
      try { await guard(b, `Automation ${r.name}`); } catch {}
      // Only one still at work ran too long: one that finished while Herdr was closed or asleep keeps its result.
      const late = t && ["working", "starting", "blocked"].includes(statusAt(t)) && Date.now() - r.at >= RUN_LIMIT;
      const row = said?.kind === "text" && !late ? await finish(b, r, "finished", said.text)
        : await finish(b, r, "failed", said?.kind === "limit" ? `"${r.name}" stopped at the usage limit.` : late ? `"${r.name}" ran too long and was stopped.` : `"${r.name}" ended before it finished.`);
      if (row) arrived.push(row);
    } catch (e) {
      // It stays on the list: results() says so on Home, and it is tried again. Said aloud once.
      const why = String(e?.message ?? e).trim().slice(0, 300);
      try { await update(path, (now) => [...now.filter((x) => x.id !== r.id), { ...r, unkept: why, unkeptAt: r.unkeptAt ?? Date.now(), triedAt: Date.now() }]); } catch {}
      if (!r.unkept) arrived.push({ name: r.name, outcome: "failed", text: `"${r.name}": its result couldn't be recorded. ${why}` });
    }
  }
  return arrived;
}

// ---- what is due ----

const schedulePath = (b) => `${stateDir(b)}/schedule.json`;
// Beside when a schedule was looked at (under the file's name), which cron line it was.
const cronKey = (file) => `cron:${file}`;
const scheduleOf = (cron) => String(cron ?? "").trim().replace(/\s+/g, " ");

/**
 * The owner saved a new schedule: it counts from this moment, which is what the editor showed. (With
 * no record yet, the first look starts it.)
 */
export async function scheduled(b, file, cron, now = Date.now()) {
  await update(schedulePath(b), (had) => (had ? { ...had, [file]: now, [cronKey(file)]: scheduleOf(cron) } : undefined), null);
}

/**
 * Runs what is due. Every copy of the mod may call this: the schedule file (when each
 * automation was last looked at) is replaced only if nobody else replaced it first, so a due
 * run starts once. A schedule seen for the first time starts counting from now. A paused bot's
 * runs are skipped and recorded, not caught up later; one missed past the grace window is
 * recorded as missed. One-time runs wait for a paused bot and then run, however late.
 * A changed schedule counts from when it is seen: nothing before is missed by it.
 */
// `files`: false when its automations folder is known to be empty, so nothing is started to look.
export async function runDue(b, files = true) {
  const failed = [];
  if (await isDeleted(b)) return failed; // a deleted bot runs nothing; after Undo its automations are as they were
  if (files) await recover(`${b.home}/automations`, "ran");
  const all = files ? (await listAutomations(b)).filter((a) => a.enabled && a.valid && a.prompt.trim()) : [];
  if (!b.paused) {
    for (const a of all.filter((x) => x.at != null && x.at <= Date.now())) {
      const file = `${b.home}/automations/${a.file}`, claimed = `${b.home}/automations/.ran-${a.file}`;
      if (!(await claim(file, claimed))) continue;
      try { await runAutomation(b, a); await exec("rm", ["-f", claimed]); }
      catch (e) {
        // It didn't run: the reminder stays, and is tried again. One written meanwhile takes its place.
        if ((await readTextFile(file)) == null) await exec("mv", ["-n", "--", claimed, file]);
        else await exec("rm", ["-f", "--", claimed]);
        if (e?.gone) return failed;
        failed.push({ name: a.name, outcome: "failed", text: `"${a.name}" couldn't start. ${e?.message ?? e}` });
      }
    }
  }
  const autos = all.filter((a) => a.at == null);
  const path = schedulePath(b);
  let raw = await readTextFile(path);
  if (raw == null) { // moved here from the bot's own folder, where the bot could rewrite it
    const old = await readTextFile(`${b.home}/automations/.state.json`);
    if (old != null) { await exec("mkdir", ["-p", stateDir(b)]); await put(path, old); raw = old; await exec("rm", ["-f", `${b.home}/automations/.state.json`]); }
  }
  if (!autos.length && raw == null) return failed; // nothing scheduled: nothing is started for it
  if (raw == null) await exec("mkdir", ["-p", stateDir(b)]);
  let state = {};
  try { state = JSON.parse(raw ?? "{}"); } catch {}
  const now = Date.now(), due = [], skipped = [], nextState = {};
  for (const a of autos) {
    // Which schedule the time was noted for (none noted: the one it has).
    const cron = scheduleOf(a.cron), noted = state[cronKey(a.file)] ?? cron;
    nextState[cronKey(a.file)] = cron;
    const last = noted === cron ? state[a.file] : undefined;
    if (typeof last !== "number") { nextState[a.file] = now; continue; }
    const within = latestDue(a.cron, last, now, GRACE_MIN), ever = latestDue(a.cron, last, now, 60 * 24 * 400);
    if (ever == null) { nextState[a.file] = last; continue; }
    nextState[a.file] = now;
    if (b.paused) skipped.push([a, `${b.name} is paused, so Herdr skipped this run.`]);
    else if (within == null) skipped.push([a, "This run was past its missed-run grace window when Herdr next checked."]);
    else due.push(a);
  }
  const text = JSON.stringify(nextState);
  if (text === (raw ?? "{}")) return failed;
  try { await writeTextFile(path, text, raw); } catch { return failed; } // another copy got there first
  for (const [a, why] of skipped) await append(b, "run-history.jsonl", { at: now, name: a.name, file: a.file, outcome: "skipped", note: why });
  for (const a of due) {
    // Deleted since it was listed: it doesn't run.
    if ((await readTextFile(`${b.home}/automations/${a.file}`)) == null) continue;
    try { await runAutomation(b, a); } catch (e) { if (!e?.gone) failed.push({ name: a.name, outcome: "failed", text: `"${a.name}" couldn't start. ${e?.message ?? e}` }); }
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

// Automations as a form: what a person fills in, to and from the file runs.js reads (cron, or `at` for
// once), what it will do next in local time, what is wrong with it, and what it did. Data only; runs.js
// still does the running.

import { readTextFile } from "herdr";
import { exec } from "./win.js";
import { parse, next } from "./cron.js";
import { listAutomations, saveAutomation, scheduled } from "./runs.js";
import { stateDir, HOME } from "./store.js";
import { fold } from "./find.js";
import { time, dayMonth } from "./time.js";

const two = (n) => String(n).padStart(2, "0");
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** The ways a schedule can be filled in. "custom": a cron line the others can't say. */
export const KINDS = ["minutes", "hours", "daily", "weekdays", "weekly", "monthly", "once", "custom"];

export const blank = () => ({ name: "", prompt: "", enabled: true, runsIn: "new", react: false, file: "", item: null,
  when: { kind: "daily", every: 30, time: "09:00", days: [1], day: 1, date: "", minute: 0, cron: "" } });

// A time as typed: "9:30 PM", as the app writes times, or "21:30".
const timeOf = (text) => {
  const m = /^\s*(\d{1,2}):(\d{2})\s*(?:([ap])\.?m?\.?)?\s*$/i.exec(text ?? "");
  if (!m || Number(m[2]) > 59) return null;
  const h = Number(m[1]), half = m[3]?.toLowerCase();
  if (half ? h < 1 || h > 12 : h > 23) return null;
  return [half ? (h % 12) + (half === "p" ? 12 : 0) : h, Number(m[2])];
};
/** Whether two typed times are the same one. */
export const sameTime = (a, b) => { const x = timeOf(a), y = timeOf(b); return Boolean(x && y) && x[0] === y[0] && x[1] === y[1]; };
const whole = (v, lo, hi) => Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi && String(v).trim() !== "";
// "1-5", "1,3,5" or "0,6": the days as numbers, Sunday 0; null for anything with a step.
function daysOf(field) {
  const out = new Set();
  for (const part of field.split(",")) {
    const m = /^([0-7])(?:-([0-7]))?$/.exec(part);
    if (!m || Number(m[2] ?? m[1]) < Number(m[1])) return null;
    for (let d = Number(m[1]); d <= Number(m[2] ?? m[1]); d++) out.add(d % 7);
  }
  return [...out].sort((a, b) => a - b);
}

/** The form's `when` for a cron line; one the form can't say keeps its line, as "custom". */
export function whenOf(cron) {
  const when = { ...blank().when, kind: "custom", cron: String(cron ?? "").trim() };
  const parts = when.cron.split(/\s+/);
  if (parts.length !== 5 || !parse(when.cron)) return when;
  const [m, h, dom, mon, dow] = parts;
  if (mon !== "*") return when;
  const every = /^\*(?:\/(\d+))?$/.exec(m), hours = /^\*(?:\/(\d+))?$/.exec(h);
  // A step the plain form has no number for stays as written.
  if (every && h === "*" && dom === "*" && dow === "*" && whole(every[1] ?? 1, 1, 59)) return { ...when, kind: "minutes", every: Number(every[1] ?? 1) };
  if (!/^\d+$/.test(m)) return when;
  if (hours && dom === "*" && dow === "*" && whole(hours[1] ?? 1, 1, 23)) return { ...when, kind: "hours", every: Number(hours[1] ?? 1), minute: Number(m) };
  if (!/^\d+$/.test(h)) return when;
  const time = `${two(Number(h))}:${two(Number(m))}`;
  if (dom !== "*") return dow === "*" && /^\d+$/.test(dom) ? { ...when, kind: "monthly", day: Number(dom), time } : when;
  if (dow === "*") return { ...when, kind: "daily", time };
  const days = daysOf(dow);
  if (!days) return when;
  return days.join() === "1,2,3,4,5" ? { ...when, kind: "weekdays", time } : { ...when, kind: "weekly", days, time };
}

/** The cron line of a `when`, or null when it has none ("once") or isn't filled in rightly. */
export function cronOf(w) {
  if (w.kind === "custom") return parse(w.cron) ? String(w.cron).trim().replace(/\s+/g, " ") : null;
  if (w.kind === "minutes") return whole(w.every, 1, 59) ? `${Number(w.every) === 1 ? "*" : `*/${Number(w.every)}`} * * * *` : null;
  if (w.kind === "hours") return whole(w.every, 1, 23) && whole(w.minute ?? 0, 0, 59) ? `${Number(w.minute ?? 0)} ${Number(w.every) === 1 ? "*" : `*/${Number(w.every)}`} * * *` : null;
  const at = timeOf(w.time);
  if (!at) return null;
  const head = `${at[1]} ${at[0]}`;
  if (w.kind === "daily") return `${head} * * *`;
  if (w.kind === "weekdays") return `${head} * * 1-5`;
  if (w.kind === "weekly") { const days = [...new Set((w.days ?? []).map(Number))].filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b); return days.length ? `${head} * * ${days.join(",")}` : null; }
  if (w.kind === "monthly") return whole(w.day, 1, 31) ? `${head} ${Number(w.day)} * *` : null;
  return null;
}

// "once": date "YYYY-MM-DD" and time "HH:MM" as local time, or null for a day there isn't.
function onceAt(w) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(w.date ?? "").trim()), at = timeOf(w.time);
  if (!d || !at) return null;
  const made = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), at[0], at[1]);
  return made.getMonth() === Number(d[2]) - 1 && made.getDate() === Number(d[3]) ? made : null;
}

/** The form for an automation as runs.js lists it. */
export function formOf(a) {
  const form = { ...blank(), name: a.name, prompt: a.prompt, enabled: a.enabled, runsIn: a.runsIn, react: a.react, file: a.file, item: a.item ?? null };
  if (!a.atText) return { ...form, when: whenOf(a.cron) };
  const d = a.at != null ? new Date(a.at) : null;
  return { ...form, when: { ...blank().when, kind: "once", date: d ? `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` : "", time: d ? `${two(d.getHours())}:${two(d.getMinutes())}` : "" } };
}

/** What runs.js `saveAutomation` takes. `taken`: the other automations of the bot, so that a new one never replaces one. */
export function automationOf(form, taken = []) {
  const name = String(form.name ?? "").trim();
  let file = form.file;
  if (!file) {
    const stem = fold(name).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "automation";
    const used = new Set(taken.map((a) => a.file.toLowerCase()));
    for (let n = 1; !file || used.has(file); n++) file = n === 1 ? `${stem}.json` : `${stem}-${n}.json`;
  }
  const once = form.when.kind === "once", at = once ? onceAt(form.when) : null;
  return { file, name, prompt: String(form.prompt ?? "").trim(), enabled: form.enabled !== false, runsIn: form.runsIn, react: Boolean(form.react), item: form.item ?? null,
    ...(once ? { atText: at ? `${form.when.date.trim()}T${two(at.getHours())}:${two(at.getMinutes())}` : "" } : { cron: cronOf(form.when) ?? "" }) };
}

// Times are written as everywhere in the app (time.js); a run also says its weekday.
const clock = (d) => time(d.getTime());
const day = (d) => `${DAYS[d.getDay()].slice(0, 3)}, ${dayMonth(d.getTime())}`;
// "HH:MM" as typed in the form, in words.
/** A time as the app writes it; what is no time stays as typed. */
export const typed = (text) => { const at = timeOf(text); return at ? time(new Date(2000, 0, 1, at[0], at[1]).getTime()) : text; };

/** The schedule in a few words, for a row of a list: "Daily 8:00 AM", "Mondays 9:00 AM". */
export function short(w) {
  const cron = cronOf(w);
  if (w.kind === "once") { const at = onceAt(w); return at ? `Once ${dayMonth(at.getTime())}, ${clock(at)}` : "Once"; }
  if (!cron) return "";
  if (w.kind === "minutes") return Number(w.every) === 1 ? "Every minute" : `Every ${Number(w.every)} min`;
  if (w.kind === "hours") return Number(w.every) === 1 ? "Hourly" : `Every ${Number(w.every)} h`;
  if (w.kind === "daily") return `Daily ${typed(w.time)}`;
  if (w.kind === "weekdays") return `Weekdays ${typed(w.time)}`;
  if (w.kind === "monthly") return `Day ${Number(w.day)} monthly ${typed(w.time)}`;
  if (w.kind !== "weekly") return summary(w);
  const days = daysOf(cron.split(" ")[4]);
  return `${days.length === 1 ? `${DAYS[days[0]]}s` : days.length > 3 ? `${days.length} days a week` : days.map((d) => DAYS[d].slice(0, 3)).join(", ")} ${typed(w.time)}`;
}

/** The schedule in words. */
export function summary(w) {
  const cron = cronOf(w);
  if (w.kind === "once") { const at = onceAt(w); return at ? `Once, ${day(at)}, ${at.getFullYear()} at ${clock(at)}` : "Once"; }
  if (!cron) return "";
  if (w.kind === "minutes") return Number(w.every) === 1 ? "Every minute" : `Every ${Number(w.every)} minutes`;
  if (w.kind === "hours") return `${Number(w.every) === 1 ? "Every hour" : `Every ${Number(w.every)} hours`} at :${two(Number(w.minute ?? 0))}`;
  if (w.kind === "daily") return `Every day at ${typed(w.time)}`;
  if (w.kind === "weekdays") return `Monday to Friday at ${typed(w.time)}`;
  if (w.kind === "weekly") return `Every ${daysOf(cron.split(" ")[4]).map((d) => DAYS[d]).join(", ")} at ${typed(w.time)}`;
  if (w.kind === "monthly") return `Every month on day ${Number(w.day)} at ${typed(w.time)}`;
  // One day of one month: the other lines the form can't say stay as they are written.
  const [m, h, dom, mon, dow] = cron.split(" ");
  if (dow === "*" && [m, h, dom, mon].every((x) => /^\d+$/.test(x))) return `Every year on ${dayMonth(new Date(2000, mon - 1, dom).getTime())} at ${typed(`${h}:${two(Number(m))}`)}`;
  return `Cron: ${cron}`;
}

/**
 * The next `n` times it will run, in local time, as the runner will have it:
 * [{ at (ms), text, note }].
 */
export function preview(form, now = Date.now(), n = 5) {
  const w = form.when;
  // A day in another year than this one says which.
  const dated = (d) => (d.getFullYear() === new Date(now).getFullYear() ? day(d) : `${day(d)}, ${d.getFullYear()}`);
  if (w.kind === "once") {
    const at = onceAt(w);
    if (!at) return [];
    const asked = timeOf(w.time), moved = at.getHours() !== asked[0];
    return [{ at: at.getTime(), text: `${dated(at)}, ${clock(at)}`, note: at.getTime() <= now ? "That time has passed." : moved ? `The clocks go forward that night, so ${typed(w.time)} doesn't exist: it runs at ${clock(at)}.` : "" }];
  }
  const cron = cronOf(w);
  if (!cron) return [];
  const c = parse(cron), [m, h] = cron.split(" "), fixed = /^\d+$/.test(m) && /^\d+$/.test(h);
  const out = [];
  let from = now;
  while (out.length < n) {
    const at = next(cron, from);
    if (at == null) break;
    const d = new Date(at), before = out.at(-1)?.at;
    // Due at a time the cron line doesn't name: the one it names was jumped over.
    const moved = !c.sets[0].has(d.getMinutes()) || !c.sets[1].has(d.getHours());
    const back = before != null && d.getTimezoneOffset() > new Date(before).getTimezoneOffset();
    out.push({ at, text: `${dated(d)}, ${clock(d)}`, note: moved ? `The clocks go forward that night, so ${fixed ? typed(`${two(h)}:${two(m)}`) : "that time"} doesn't exist: it runs at ${clock(d)}.`
      : back ? "The clocks went back before this run: the repeated hour runs nothing a second time." : "" });
    from = at;
  }
  return out;
}

/**
 * What is wrong with a form, in words: { errors: [{ field, text }], warnings: [...] }. With errors it
 * isn't saved; warnings are said and it may be.
 */
export function check(form, { now = Date.now(), paused = false } = {}) {
  const errors = [], warnings = [], w = form.when;
  const error = (field, text) => errors.push({ field, text }), warn = (field, text) => warnings.push({ field, text });
  if (!String(form.name ?? "").trim()) error("name", "Give it a name.");
  if (!String(form.prompt ?? "").trim()) error("prompt", "Say what the bot should do.");
  if (w.kind === "minutes") {
    if (!whole(w.every, 1, 59)) error("every", "Minutes: a whole number from 1 to 59.");
    else {
      if (60 % Number(w.every)) warn("every", `It starts again at each full hour, so the last gap of an hour is shorter than ${Number(w.every)} minutes.`);
      if (Number(w.every) < 5) warn("every", "Each run starts its agent and uses your plan: this is very often.");
    }
  } else if (w.kind === "hours") {
    if (!whole(w.every, 1, 23)) error("every", "Hours: a whole number from 1 to 23.");
    else if (24 % Number(w.every)) warn("every", `It starts again at midnight, so the last gap of a day is shorter than ${Number(w.every)} hours.`);
    if (!whole(w.minute ?? 0, 0, 59)) error("minute", "Minute: from 0 to 59.");
  } else if (w.kind === "custom") {
    if (!parse(w.cron)) error("cron", "Not a five-part cron line, like \"30 9 * * 1-5\".");
    else if (next(cronOf(w), now) == null) error("cron", "No day matches this.");
  } else if (!timeOf(w.time)) error("time", "Time: hours and minutes, like 9:30 AM.");
  if (w.kind === "weekly" && !(w.days ?? []).length) error("days", "Pick at least one day.");
  if (w.kind === "monthly") {
    if (!whole(w.day, 1, 31)) error("day", "Day of the month: from 1 to 31.");
    else if (Number(w.day) > 28) warn("day", `Months without a day ${Number(w.day)} are skipped.`);
  }
  if (w.kind === "once" && timeOf(w.time)) {
    const at = onceAt(w);
    if (!at) error("date", "Date: a day that exists, like 2027-03-09.");
    else if (at.getTime() <= now) error("date", "That time has passed.");
  }
  if (paused) warn("enabled", w.kind === "once" ? "The bot is paused: this waits until you resume it, then runs." : "The bot is paused: scheduled runs are skipped until you resume it.");
  return { errors, warnings };
}

/** Saves a form for the bot and returns its file name; throws with the first thing wrong. */
export async function save(b, form) {
  const wrong = check(form).errors[0];
  if (wrong) throw new Error(wrong.text);
  const taken = await listAutomations(b);
  let made = automationOf(form, taken);
  // A file that can't be read isn't listed; a new automation still doesn't go over it.
  const there = async (path) => { try { return (await readTextFile(path)) != null; } catch { return true; } };
  while (!form.file && (await there(`${b.home}/automations/${made.file}`))) {
    taken.push({ file: made.file });
    made = automationOf(form, taken);
  }
  // On or off is the switch's own, which writes the file at the press: a form read before that
  // doesn't put it back.
  const had = taken.find((a) => a.file === made.file);
  if (had) made = { ...made, enabled: had.enabled };
  await saveAutomation(b, made);
  if (made.cron && made.cron !== had?.cron) await scheduled(b, made.file, made.cron);
  return made.file;
}

// The rows of one of runs.js's records. One too long to be read whole (the app stops at 1 MiB) gives
// its end.
async function recent(b, name, read) {
  const path = `${stateDir(b)}/${name}`;
  let text;
  try { text = await read(path); }
  catch { text = (await exec("sh", ["-c", 'tail -c 800000 "$1" 2>/dev/null; true', "sh", path])).stdout; }
  return String(text ?? "").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

const OUTCOME = { completed: "finished", failed: "failed", skipped: "skipped", started: "started" };

/**
 * What the bot's automations did, newest first, from what runs.js has written (nothing is started to
 * find out): [{ name, outcome: "running" | "finished" | "failed" | "skipped" | "started", at (ms, when
 * it began or was due), ended, took (ms) | null, text, session | null, chat: "home" | null }].
 * `session` is the run's own conversation (read it with store.claudeTranscript); `chat` where it went
 * to the Home Chat instead.
 */
export async function history(b, limit = 50, { read = readTextFile } = {}) {
  const [rows, told] = await Promise.all([recent(b, "run-history.jsonl", read), recent(b, "results.jsonl", read)]);
  let going = [];
  try { going = JSON.parse((await readTextFile(`${stateDir(b)}/runs.json`)) ?? "[]"); } catch {}
  const full = new Map(told.filter((r) => r.session).map((r) => [r.session, r.text]));
  const out = rows.map((r) => ({ name: r.name, file: r.file ?? null, outcome: OUTCOME[r.outcome] ?? "failed", at: r.at - (r.took ?? 0), ended: r.at, took: r.took ?? null,
    text: full.get(r.session) || r.note || "", session: r.session ?? null, chat: r.outcome === "started" ? HOME : null }));
  for (const r of Array.isArray(going) ? going : []) out.push({ name: r.name, file: r.file ?? null, outcome: "running", at: r.at, ended: null, took: null, text: "", session: r.session ?? null, chat: null });
  return out.sort((a, z) => z.at - a.at).slice(0, limit);
}

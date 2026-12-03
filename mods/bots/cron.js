// Five-field cron ("minute hour day-of-month month day-of-week"), local time.
// Fields take *, a, a-b, a,b,c and /step. Day-of-week is 0-7, 0 and 7 Sunday.
// As in cron, when both day fields are restricted either one matching is enough.

const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

function field(text, [lo, hi]) {
  const set = new Set();
  for (const part of text.split(",")) {
    const [range, stepText] = part.split("/");
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) return null;
    let a, b;
    if (range === "*") { a = lo; b = hi; }
    else if (range.includes("-")) { [a, b] = range.split("-").map(Number); }
    else { a = Number(range); b = stepText === undefined ? a : hi; }
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < lo || b > hi || a > b) return null;
    for (let v = a; v <= b; v += step) set.add(v);
  }
  return set;
}

/** The parsed schedule, or null when `text` isn't a five-field cron line. */
export function parse(text) {
  const parts = String(text ?? "").trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets = parts.map((p, i) => field(p, RANGES[i]));
  if (sets.some((s) => !s)) return null;
  if (sets[4].has(7)) sets[4].add(0);
  return { sets, anyDom: parts[2] === "*", anyDow: parts[4] === "*" };
}

function matches(c, d) {
  const [min, hour, dom, mon, dow] = c.sets;
  if (!min.has(d.getMinutes()) || !hour.has(d.getHours()) || !mon.has(d.getMonth() + 1)) return false;
  const onDom = dom.has(d.getDate()), onDow = dow.has(d.getDay());
  if (c.anyDom && c.anyDow) return true;
  if (c.anyDom) return onDow;
  if (c.anyDow) return onDom;
  return onDom || onDow;
}

const minute = (ms) => { const d = new Date(ms); d.setSeconds(0, 0); return d; };

/** The latest matching minute after `after` and up to `now` (both ms), looking back at most `graceMin`. */
export function latestDue(cron, after, now, graceMin = 720) {
  const c = parse(cron);
  if (!c) return null;
  const d = minute(now);
  for (let i = 0; i <= graceMin; i++) {
    if (d.getTime() <= after) return null;
    if (matches(c, d)) return d.getTime();
    d.setMinutes(d.getMinutes() - 1);
  }
  return null;
}

/** The next matching minute after `from` (ms), within about a year, or null. */
export function next(cron, from) {
  const c = parse(cron);
  if (!c) return null;
  const d = minute(from);
  for (let i = 0; i < 527040; i++) {
    d.setMinutes(d.getMinutes() + 1);
    // Skip whole days and hours that can't match, so a yearly schedule stays cheap.
    if (!c.sets[3].has(d.getMonth() + 1)) { d.setDate(d.getDate() + 1); d.setHours(0, -1, 0, 0); continue; }
    if (!c.sets[1].has(d.getHours())) { d.setMinutes(59); continue; }
    if (matches(c, d)) return d.getTime();
  }
  return null;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const two = (n) => String(n).padStart(2, "0");

/** Orca's words for a schedule: "Hourly at :15", "Daily at 9:00 AM", "Weekdays at 9:00 AM", "Mondays at 9:00 AM", else the cron line itself. */
export function describe(cron) {
  const p = String(cron ?? "").trim().split(/\s+/);
  if (p.length !== 5 || !parse(cron)) return String(cron ?? "");
  const [m, h, dom, mon, dow] = p;
  if (dom !== "*" || mon !== "*") return cron;
  if (/^\d+$/.test(m) && h === "*" && dow === "*") return `Hourly at :${two(m)}`;
  if (!/^\d+$/.test(m) || !/^\d+$/.test(h)) return cron;
  const at = `${Number(h) % 12 || 12}:${two(m)} ${Number(h) < 12 ? "AM" : "PM"}`;
  if (dow === "*") return `Daily at ${at}`;
  if (dow === "1-5") return `Weekdays at ${at}`;
  if (/^[0-7]$/.test(dow)) return `${LONG[Number(dow) % 7]}s at ${at}`;
  return cron;
}

/** "in 5m", "today 14:00", "Tue 09:00" for a time in ms. */
export function when(ms, now = Date.now()) {
  if (ms == null) return "";
  const s = (ms - now) / 1000, d = new Date(ms), hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))}m`;
  if (s < 86400 && d.getDate() === new Date(now).getDate()) return `today ${hm}`;
  return `${DAYS[d.getDay()]} ${hm}`;
}

// ---- the editor's presets (Orca: automation-schedules.ts, AutomationSchedulePicker.tsx) ----

/** The schedule choices of the editor: [key, label] (Orca's order). */
export const PRESETS = [["hourly", "Hourly"], ["daily", "Daily"], ["weekdays", "Weekdays"], ["weekly", "Weekly"], ["custom", "Custom cron"]];

/** The cron line of a preset: the minute (hourly), the hour and minute, and the weekday (0 is Sunday) for weekly. */
export function build(preset, hour = 9, minute = 0, dow = 1) {
  if (preset === "hourly") return `${minute} * * * *`;
  if (preset === "weekdays") return `${minute} ${hour} * * 1-5`;
  if (preset === "weekly") return `${minute} ${hour} * * ${dow}`;
  return `${minute} ${hour} * * *`;
}

/** What a cron line is, for the editor: { preset, hour, minute, dow }; what no preset makes is "custom". */
export function presetOf(cron) {
  const p = String(cron ?? "").trim().split(/\s+/);
  const base = { preset: "custom", hour: 9, minute: 0, dow: 1 };
  if (p.length !== 5 || !parse(cron)) return base;
  const [m, h, dom, mon, dow] = p;
  if (dom !== "*" || mon !== "*" || !/^\d+$/.test(m)) return base;
  const minute = Number(m);
  if (h === "*" && dow === "*") return { ...base, preset: "hourly", minute };
  if (!/^\d+$/.test(h)) return base;
  const hour = Number(h);
  if (dow === "*") return { ...base, preset: "daily", hour, minute };
  if (dow === "1-5") return { ...base, preset: "weekdays", hour, minute };
  if (/^[0-7]$/.test(dow)) return { ...base, preset: "weekly", hour, minute, dow: Number(dow) % 7 };
  return base;
}

/** The five fields of a cron line, for the chips under its box ("..." where one isn't typed yet). */
export const fieldsOf = (cron) => { const p = String(cron ?? "").trim().split(/\s+/).filter(Boolean); return [0, 1, 2, 3, 4].map((i) => p[i] ?? "..."); };
export const FIELD_NAMES = ["Minute", "Hour", "Day", "Month", "Weekday"];

/** The line under the cron box: { kind: "empty" | "invalid" | "valid", label } (Orca's words). */
export function check(cron) {
  const text = String(cron ?? "").trim();
  if (!text) return { kind: "empty", label: "Enter a five-field cron." };
  if (!parse(text)) return { kind: "invalid", label: "Enter a valid five-field cron before saving." };
  const said = describe(text);
  return { kind: "valid", label: said === text ? "Valid custom cron" : said };
}

/** The weekdays, Sunday first (the editor's Day select). */
export const WEEKDAYS = LONG;

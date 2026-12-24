// Five-field cron ("minute hour day-of-month month day-of-week"), local time.
// Fields take *, a, a-b, a,b,c and /step. Day-of-week is 0-7, 0 and 7 Sunday.
// As in cron, when both day fields are restricted either one matching is enough.
// A time the clocks jump over is due once, at the first time there is after the jump; a time that
// comes twice is due once, the first time.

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

const MINUTE = 60000, DAY = 1440 * MINUTE;
// Time is stepped as instants, and only ever read as local time, never written: setting a Date's
// fields moves it by itself at a clock change, and not the same way in every engine.
const floor = (ms) => Math.floor(ms / MINUTE) * MINUTE;

function onDay(c, month, date, weekday) {
  if (!c.sets[3].has(month)) return false;
  const onDom = c.sets[2].has(date), onDow = c.sets[4].has(weekday);
  if (c.anyDom && c.anyDow) return true;
  if (c.anyDom) return onDow;
  if (c.anyDow) return onDom;
  return onDom || onDow;
}
const matches = (c, minute, hour, month, date, weekday) => c.sets[0].has(minute) && c.sets[1].has(hour) && onDay(c, month, date, weekday);
// A local time written as if it were UTC, so that one the clocks skip can be written too.
const wallOf = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());

// Whether something is due in the minute that begins at `t`, `d`.
function due(c, t, d) {
  const off = d.getTimezoneOffset();
  if (d.getMinutes() % 15 === 0) { // the clocks only ever land on a quarter hour
    const before = new Date(t - MINUTE);
    if (before.getTimezoneOffset() > off) { // they have just jumped forward
      for (let wall = wallOf(before) + MINUTE, end = wallOf(d); wall < end; wall += MINUTE) {
        const w = new Date(wall);
        if (matches(c, w.getUTCMinutes(), w.getUTCHours(), w.getUTCMonth() + 1, w.getUTCDate(), w.getUTCDay())) return true;
      }
    }
  }
  if (!matches(c, d.getMinutes(), d.getHours(), d.getMonth() + 1, d.getDate(), d.getDay())) return false;
  // Not the second time round of a time the clocks went back over.
  const back = off - new Date(t - 180 * MINUTE).getTimezoneOffset();
  return !(back > 0 && wallOf(new Date(t - back * MINUTE)) === wallOf(d));
}

// How many minutes on (`way` 1: to the next day or hour) or back (-1: to the first of this one) can be
// stepped at once from `d`, because nothing is due in between. Never over a change of the clocks.
function stride(c, t, d, way) {
  const h = d.getHours(), m = d.getMinutes();
  const size = !onDay(c, d.getMonth() + 1, d.getDate(), d.getDay()) ? 1440 : !c.sets[1].has(h) ? 60 : 0;
  if (!size) return 1;
  const into = size === 60 ? m : h * 60 + m, n = way > 0 ? size - into : into;
  return n > 1 && new Date(t + way * n * MINUTE).getTimezoneOffset() === d.getTimezoneOffset() ? n : 1;
}

/** The latest due minute after `after` and up to `now` (both ms), looking back at most `graceMin`. */
export function latestDue(cron, after, now, graceMin = 720) {
  const c = parse(cron);
  if (!c) return null;
  let t = floor(now);
  for (const oldest = t - graceMin * MINUTE; t >= oldest && t > after;) {
    const d = new Date(t);
    if (due(c, t, d)) return t;
    t -= stride(c, t, d, -1) * MINUTE;
  }
  return null;
}

// Answers that still hold: a screen asks again at every draw, and a yearly line or one no day matches
// is a long walk. [since, at]: from `since` up to `at` the next one is `at`.
const known = new Map();

/** The next due minute after `from` (ms), within about a year, or null. */
export function next(cron, from) {
  // (The two offsets: another time zone has other answers.)
  const key = `${cron}|${new Date(0).getTimezoneOffset()},${new Date(15552000000).getTimezoneOffset()}`, since = floor(from);
  const had = known.get(key) ?? [];
  const hit = had.find(([lo, at]) => since >= lo && since < (at ?? lo + DAY));
  if (hit) return hit[1];
  const at = walk(cron, from);
  if (known.size >= 200) known.delete(known.keys().next().value);
  known.set(key, [[since, at], ...had].slice(0, 8));
  return at;
}

function walk(cron, from) {
  const c = parse(cron);
  if (!c) return null;
  let t = floor(from) + MINUTE;
  // (29 February can be eight years away.)
  for (const end = t + 8 * 366 * DAY; t < end;) {
    const d = new Date(t);
    if (due(c, t, d)) return t;
    t += stride(c, t, d, 1) * MINUTE;
  }
  return null;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const two = (n) => String(n).padStart(2, "0");

/** "Weekdays 9:00", "Daily 18:30", "Hourly", "Mondays 9:00", else the cron line itself. */
export function describe(cron) {
  const p = String(cron ?? "").trim().split(/\s+/);
  if (p.length !== 5 || !parse(cron)) return String(cron ?? "");
  const [m, h, dom, mon, dow] = p;
  if (dom !== "*" || mon !== "*") return cron;
  if (/^\d+$/.test(m) && h === "*" && dow === "*") return m === "0" ? "Hourly" : `Hourly at :${two(m)}`;
  if (!/^\d+$/.test(m) || !/^\d+$/.test(h)) return cron;
  const at = `${Number(h)}:${two(m)}`;
  if (dow === "*") return `Daily ${at}`;
  if (dow === "1-5") return `Weekdays ${at}`;
  if (dow === "0,6" || dow === "6,0" || dow === "6,7") return `Weekends ${at}`;
  if (/^[0-7]$/.test(dow)) return `${LONG[Number(dow) % 7]}s ${at}`;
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

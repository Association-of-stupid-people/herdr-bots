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

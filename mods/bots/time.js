// The one place times are written. No gpui here, so anything may use it.
//
// Which to use:
//   ago       a list's right edge: "now", "5m", "3h", "2d"
//   span      how long something took or has run: "42s", "2m 5s"
//   time      a time of day: "5:46 PM"
//   past      when something happened: "5:46 PM", "yesterday 5:46 PM", "Oct 29"
//   upcoming  when something will happen: "6:00 PM", "Thu 9:00 AM", "Nov 30, 9:00 AM"
//   dayName   a heading over a day's entries: "Today", "Yesterday", "Oct 29"
//   dayTime   a full stamp: "Nov 24, 5:46 PM"

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

export const two = (n) => String(n).padStart(2, "0");
export const ago = (ms, now = Date.now()) => { const s = (now - ms) / 1000; return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; };
export const span = (ms) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };
export const time = (ms) => { const d = new Date(ms), h = d.getHours(); return `${h % 12 || 12}:${two(d.getMinutes())} ${h < 12 ? "AM" : "PM"}`; };
/** 24-hour "17:46". The chat's captions still use it; new code uses `time`. */
export const clock = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
export const dayMonth = (ms) => { const d = new Date(ms); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; };
export const dayTime = (ms) => `${dayMonth(ms)}, ${time(ms)}`;

export function dayName(ms, now = Date.now()) {
  return sameDay(ms, now) ? "Today" : sameDay(ms, now - 86400000) ? "Yesterday" : dayMonth(ms);
}
export function past(ms, now = Date.now()) {
  return sameDay(ms, now) ? time(ms) : sameDay(ms, now - 86400000) ? `yesterday ${time(ms)}` : dayMonth(ms);
}
export function upcoming(ms, now = Date.now()) {
  if (sameDay(ms, now)) return time(ms);
  if (ms - now < 6 * 86400000) return `${DAYS[new Date(ms).getDay()]} ${time(ms)}`;
  return dayTime(ms);
}

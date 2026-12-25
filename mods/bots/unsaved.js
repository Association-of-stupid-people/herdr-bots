// Words typed on a screen and not saved. A screen can go without a word to its view (a click beside
// it, a closing window, the app quitting), so they are kept as they are typed. The host keeps
// `shared` in shared.json, which outlives the app, and redraws every mod when it is written: so typing
// is written down after a short pause, and `View.close(cx)` writes what is still waiting (flush).

import { shared, setShared } from "herdr";

const KEY = "bots.unsaved", OLD = 30 * 86400000;
export const PAUSE = 400;

const copy = (v) => JSON.parse(JSON.stringify(v));
const waiting = new Map(); // id -> value, or null to drop: not written yet
let turn = 0;

/**
 * What was kept under `id`, or null. `born`: when its bot was made; words kept for another of the
 * same name are not its.
 */
export function kept(id, born) {
  const e = waiting.has(id) ? waiting.get(id) : shared(KEY)?.[id];
  return e?.value == null || (born && e.born && e.born !== born) ? null : copy(e.value);
}

/** Keeps `value` under `id`; null drops it. With `cx` (typing) it is written after a pause, else at once. */
export function keepWords(id, value, cx, born) {
  waiting.set(id, value == null ? null : { value: copy(value), born });
  if (!cx) return flush();
  const mine = ++turn;
  cx.timer.after(PAUSE, () => { if (mine === turn) flush(); });
}

/** Writes down what is waiting. */
export function flush(now = Date.now()) {
  if (!waiting.size) return;
  const next = Object.fromEntries(Object.entries(shared(KEY) ?? {}).filter(([, v]) => now - v.at < OLD));
  let changed = false;
  for (const [id, e] of waiting) {
    if (e == null) {
      if (id in next) { delete next[id]; changed = true; }
    } else if (JSON.stringify(next[id]?.value) !== JSON.stringify(e.value) || next[id]?.born !== e.born) {
      next[id] = { value: e.value, born: e.born, at: now };
      changed = true;
    }
  }
  waiting.clear();
  if (changed) setShared(KEY, next);
}

/** Drops everything kept under ids beginning with one of these. */
export function dropWords(...prefixes) {
  flush();
  const all = Object.entries(shared(KEY) ?? {});
  const left = all.filter(([id]) => !prefixes.some((p) => id.startsWith(p)));
  if (left.length !== all.length) setShared(KEY, Object.fromEntries(left));
}

// Where the reader is in each conversation and room: whether they follow its live end, and the
// last few shown, kept so that a switch draws at once. A ScrollHandle goes in; no drawing here.

/** Pixels short of the end that still count as at it. */
export const SLACK = 4;
/** How many items are kept for a reader who is up in a long conversation; the newest read is always among them. */
export const MOST = 3000;
/** The most rows drawn for a reader up in a conversation. The app gives up on a draw of about 50 ms, so of what is held only what is around them is drawn. */
export const DRAWN = 240;
export const GAP = "Some messages in between are not shown here";
/** How many conversations and rooms are kept. */
export const KEPT = 12;

const laidOut = (at) => Boolean(at.handle.viewport_size?.().height);
/** True when the scroll area shows its end, or has not been laid out yet. */
export function atEnd(handle) {
  const height = handle.viewport_size?.().height;
  return !height || handle.offset().y + height >= handle.content_size().height - SLACK;
}

/** A conversation not read yet, at its end. */
export const reading = (handle, key = null) => ({ key, handle, following: true, below: false, y: 0,
  items: [], loadedKey: null, turns: {}, limit: null, // what was drawn
  jump: false, // the next draw goes to the end
  cards: 0, busy: 0, extra: null, // what the last draw held
  first: null, last: null, shown: [], cut: false, // what it drew: the ids of its ends, the items, and whether more come after them
  live: null, held: {}, // the turn drawn as running: { id, step }; turns kept that way for a reader up in them
  anchor: null }); // "Show earlier" and "Show newer": what to put back in place

/**
 * Takes in where the scroll area is now. Only a move up away from the end releases the reader:
 * content that grows under them, or a box that shrinks, does not. True when following changed.
 */
export function look(at) {
  if (!laidOut(at)) return false;
  const was = at.following, y = at.handle.offset().y;
  if (atEnd(at.handle) && !at.cut) follow(at); // the foot of what is drawn is not the end while more come after it
  else if (y < at.y - 1) at.following = false;
  at.y = y;
  return was !== at.following;
}
/** The reader opened or shut something in place: whether they are still at the end is asked afresh. */
export function recheck(at) {
  if (!laidOut(at)) return false;
  const was = at.following;
  if (atEnd(at.handle) && !at.cut) follow(at); else at.following = false;
  at.y = at.handle.offset().y;
  return was !== at.following;
}
/** Something new came: true when the reader is to be taken to it, else it waits below them. */
export function arrived(at) {
  look(at);
  if (!at.following) at.below = true;
  return at.following;
}
export function follow(at) { at.following = true; at.below = false; }

// `line(x)`: takes a line of its own; `joined(x)`: drawn as one with what is before it (a turn's
// parts). No more than six items are taken for a line.
const each = { line: () => true, joined: () => false };
function back(list, to, lines, line) {
  let from = to;
  for (let n = 0; from > 0 && n < lines && to - from < lines * 6; from--) if (line(list[from - 1])) n++;
  return from;
}

/** Where in `list` the draw starts: the newest `page` lines for a reader at the end; what was first for one who is up. */
export function firstDrawn(at, list, page, how = each) {
  const pinned = at.following ? -1 : list.findIndex((x) => x.id === at.first);
  const from = pinned >= 0 ? pinned : back(list, list.length, Math.min(page, DRAWN), how.line);
  at.first = list[from]?.id ?? null;
  return from;
}
/** "Show earlier": a page more above `from`, from the start of a turn. Returns the new first. */
export function older(list, from, page, how = each) {
  let first = back(list, from, page, how.line);
  while (first > 0 && how.joined(list[first])) first--;
  return first;
}
/**
 * Whether the draw of `list` stops before item `i` (not inside a turn), with `rows` laid out: a reader
 * up in it gets DRAWN of them. What was drawn before stays, so nothing under their eyes goes; after
 * "Show earlier" or "Show newer" it is the row put back in place that stays, with `page` after it.
 */
export function stops(at, list, page) {
  const held = at.anchor?.id ?? at.last, keep = list.findIndex((x) => x.id === held);
  return (i, rows) => !at.following && i > keep && rows >= (at.anchor ? Math.max(DRAWN, (at.anchor.index ?? 0) + page) : DRAWN);
}
/** What the draw held: [from, end) of `list`. */
export function drew(at, list, from, end) { at.shown = list.slice(from, end); at.last = list[end - 1]?.id ?? null; at.cut = end < list.length; }
/**
 * "Show newer": what comes next needs room, so the top gives it. `marks`: [row, id] of the items a draw
 * may start at, `rows` the number drawn. Returns the new first's id.
 */
export function newerFirst(marks, rows, page) { return (marks.find(([n]) => n >= rows - (DRAWN - page)) ?? marks[marks.length - 1])?.[1]; }

/**
 * A read holds only the newest of a long conversation. What a reader who is up in it has stays, and
 * what is new goes after it: nothing drawn above them leaves. `gap` makes the line that says where
 * items are missing. Past MOST the newest read is kept all the same: what is above the drawn items
 * (`shown`) goes first, then what is between them and the read.
 */
export function keepOlder(had, now, gap, shown = []) {
  if (!now.length) return had;
  if (!had.length) return now;
  const where = new Map(had.map((x, n) => [x.id, n]));
  const shared = now.find((x) => where.has(x.id));
  const all = shared ? [...had.slice(0, where.get(shared.id)), ...now] : [...had, gap(now[0]), ...now];
  if (all.length <= MOST) return all;
  const seen = new Set(shown.map((x) => x.id));
  const rest = all.slice(Math.min(all.length - MOST, Math.max(0, all.findIndex((x) => seen.has(x.id)))));
  return rest.length <= MOST ? rest : [...rest.slice(0, Math.max(0, MOST - now.length - 1)), gap(now[0]), ...now];
}

/**
 * The kept reading for `key`, made with `handle()` when there is none. The longest unseen go
 * first once there are more than KEPT (never the ones in `inUse`).
 */
export function openReading(kept, key, handle, inUse = []) {
  const at = kept.get(key) ?? reading(handle(), key);
  kept.delete(key); kept.set(key, at);
  for (const [old, x] of kept) {
    if (kept.size <= KEPT) break;
    if (x === at || inUse.includes(x)) continue;
    kept.delete(old);
    try { x.handle.release?.(); } catch {}
  }
  return at;
}

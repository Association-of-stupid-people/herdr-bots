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
  held: false, // the button is down over the conversation
  off: false, // the wheel took the reader up: only their own hand brings them back
  end: null, stuck: null, tries: 0, checking: false, // the last row drawn; getting back to it (catchUp); a recheck is on its way
  previews: new Map(), gone: new Map(), as: new Map(), had: new Set(), // the elements messages are drawn as (elementOf)
  items: [], loadedKey: null, turns: {}, limit: null, // what was drawn
  jump: false, // the next draw goes to the end
  cards: 0, busy: 0, extra: null, // what the last draw held
  first: null, last: null, shown: [], cut: false, // what it drew: the ids of its ends, the items, and whether more come after them
  live: null, kept: {}, // the turn drawn as running: { id, step }; turns kept that way for a reader up in them
  anchor: null, // "Show earlier" and "Show newer": what to put back in place
  left: null, place: null }); // where an up reader was when the conversation was left; that being put back

/**
 * Takes in where the scroll area is now. Only the reader releases themselves: with the wheel (`wheel`),
 * or by moving up with the button held over the conversation (`press`: its scrollbar, a selection
 * dragged). A move up that a change of layout made (a box of another height, a message not yet laid
 * out) does not: `catchUp` takes them back. True when following changed.
 */
export function look(at) {
  if (!laidOut(at) || at.place) return false; // (what is measured while a place is put back says nothing)
  const was = at.following, y = at.handle.offset().y;
  // The foot of what is drawn is not the end while more come after it. And turned up, a scroll that was on
  // its way can still land at the end: that is not the reader coming back.
  if (atEnd(at.handle) && !at.cut && (!at.off || at.handle.content_size().height <= at.handle.viewport_size().height + SLACK)) follow(at);
  else if (at.held && y < at.y - 1) { at.following = false; at.off = true; }
  at.y = y;
  return was !== at.following;
}
/** A turn of the wheel over the conversation: up, it ends following at once. True when it did. */
export function wheel(at, e) {
  at.place = null; // the reader's own hand: nothing is put back over it
  if (e?.delta?.y < 0) at.off = false;
  if (!(e?.delta?.y > 0) || !laidOut(at) || at.handle.content_size().height <= at.handle.viewport_size().height + SLACK) return false;
  const was = at.following;
  at.following = false; at.off = true; at.jump = false; at.y = at.handle.offset().y;
  return was;
}
/** The button went down over the conversation. */
export function press(at) { at.place = null; at.held = true; at.off = false; at.jump = false; if (laidOut(at)) at.y = at.handle.offset().y; }
/** And up again, wherever: what it moved meanwhile is the reader's. True when following changed. */
export function release(at) {
  if (!at.held) return false;
  const changed = look(at);
  at.held = false;
  return changed;
}
/**
 * A reader who follows and was left short of the end by the layout is taken to it again (`at.end`: the
 * last row drawn). The next frame does it, and true says to draw one now: a request left waiting would
 * be applied by the repaint of the reader's own wheel notch, over it. Given up when three times
 * changed nothing.
 */
export function catchUp(at) {
  if (!at.following || at.held || at.cut || at.checking || at.end == null || atEnd(at.handle)) { at.stuck = null; return false; }
  const h = at.handle, now = `${h.offset().y} ${h.content_size().height} ${h.viewport_size().height}`;
  at.tries = now === at.stuck ? at.tries + 1 : 0;
  at.stuck = now;
  if (at.tries > 2) return false;
  h.scroll_to_item(at.end);
  return true;
}

const bare = (text) => String(text ?? "").replace(/\s+/g, "");
/**
 * Says what is previewed in this draw, as [[element id, text]]; call it before `elementOf`, and before
 * `drew`.
 */
export function previewing(at, previews) {
  const now = new Map(previews.map(([id, text]) => [id, bare(text)]));
  for (const [id, words] of at.previews) if (!now.has(id)) at.gone.set(id, words);
  for (const id of now.keys()) at.gone.delete(id);
  while (at.gone.size > 8) at.gone.delete(at.gone.keys().next().value);
  at.previews = now;
  at.had = new Set(at.shown.map((x) => x.id));
}
/**
 * The element a saved message is drawn as (`own`, but for one that takes a preview's place: it takes
 * the preview's element). A new element is not laid out on its first frame, and the conversation would
 * be shorter by the reply for it.
 */
export function elementOf(at, id, own, text) {
  const kept = at.as.get(id);
  if (kept) return at.previews.has(kept) ? own : kept; // (the preview back again: never two of one element)
  if (!at.gone.size || at.had.has(id)) return own;
  const words = bare(text);
  if (words) for (const [element, was] of at.gone) {
    if (!was || !(words.includes(was) || was.includes(words))) continue;
    at.gone.delete(element);
    at.as.set(id, element);
    if (at.as.size > 60) at.as.delete(at.as.keys().next().value);
    return element;
  }
  return own;
}

/** The reader opened or shut something in place: whether they are still at the end is asked afresh. */
export function recheck(at) {
  at.checking = false;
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
export function follow(at) { at.following = true; at.below = false; at.off = false; at.place = null; }

/**
 * The conversation drawn changes from `was` to `at` (null: none is drawn). The one left keeps where
 * its reader is. One come back to, whose reader was up in it, has that put back (`place`; ui.js
 * holdOffset): its first frames are not laid out whole, and would pull them up to the end.
 */
export function turnTo(was, at) {
  if (was === at) return;
  if (was && !was.following && !was.place && laidOut(was)) was.left = { y: was.handle.offset().y, height: was.handle.content_size().height, view: was.handle.viewport_size().height };
  if (at) at.place = !at.following && at.left ? { ...at.left, tries: 0 } : null;
}
/** What is put back is there again, or won't come: true when the marker that held it can go. */
export function placed(at) {
  const p = at.place;
  if (!p || p.tries++ === 0) return false; // (drawn once at least)
  if (at.handle.content_size().height < p.height - SLACK && p.tries < 20) return false;
  at.place = null;
  at.y = at.handle.offset().y;
  return true;
}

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

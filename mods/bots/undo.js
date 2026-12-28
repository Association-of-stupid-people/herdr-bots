// The Undo lines of a list: one for each delete that can still be taken back. They stand at the foot
// of the dialog, inside what Tab goes round, and come from what is written down (trash.js), so a
// screen opened again still offers them and no toast takes them away.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import * as K from "./kit.js";

const SHOWN = 2;

/** What a view keeps for them: deletes under way, and marks whose Undo was pressed. */
export const undoState = () => ({ going: new Map(), undone: new Set(), all: false });
const mark = (key, at) => `${key}@${at}`;
let last = 0;
/** The time of a press, and of nothing else: two deletes are never mistaken for one. */
export const stamp = () => (last = Math.max(Date.now(), last + 1));

/**
 * Writes a delete down. `write()` marks it and resolves once the list shows that. `entry`:
 * { key, at, name }. While it is under way the row is hidden by `entry.key`.
 */
export function deleteNow(state, hidden, entry, write, cx, failed) {
  hidden.add(entry.key);
  const going = { ...entry };
  going.done = (async () => write())(); // at once, not after this press: the screen may be gone by then
  state.going.set(mark(entry.key, entry.at), going);
  cx.spawn(async (cx) => {
    try { await going.done; }
    catch (e) { failed(`“${entry.name}” wasn't deleted. ${e?.message ?? e}`); }
    state.going.delete(mark(entry.key, entry.at));
    hidden.delete(entry.key);
    cx.notify();
  });
}

/** Resolves when every delete under way has been written: for `View.close(cx)`. */
export const written = (state) => Promise.allSettled([...state.going.values()].map((g) => g.done));

function bringBack(state, line, restore, cx, failed) {
  const id = mark(line.key, line.at);
  state.undone.add(id);
  const going = state.going.get(id);
  cx.spawn(async (cx) => {
    try {
      // A delete still being written is waited for; one that fails has nothing to bring back.
      if (going) { try { await going.done; } catch { return; } }
      await restore({ key: line.key, at: line.at }, cx);
    } catch (e) {
      state.undone.delete(id);
      failed(`“${line.name}” couldn't be brought back. ${e?.message ?? e}`);
    }
    cx.notify();
  });
  cx.notify();
}

/**
 * The lines, newest first, or null. `marks`: what is written down ([{ key, at, name }]); `opts`:
 * { restore(entry, cx), failed(text), keep() (the pressed button goes: hold the keyboard) }.
 */
export function undoLines(id, t, state, marks, { restore, failed, keep }) {
  const byMark = new Map([...state.going.values(), ...(marks ?? [])].map((x) => [mark(x.key, x.at), x]));
  const lines = [...byMark].filter(([k]) => !state.undone.has(k)).map(([, x]) => x).sort((a, b) => b.at - a.at);
  if (!lines.length) return null;
  const shown = state.all ? lines : lines.slice(0, SHOWN);
  // (The frame puts a spacer on a line of its own after a foot's lead: its gap is taken back.)
  return v_flex().id(`${id}-undos`).w_full().min_w(0).flex_none().gap(K.SPACE.xs).mb(-K.SPACE.sm)
    .children(shown.map((line) => h_flex().w_full().min_w(0).items_center().gap(K.SPACE.sm)
      .child(K.cut(div()).flex_1().text_size(K.TEXT.sm).child(`Deleted “${line.name}”`))
      .child(K.button(`${id}-undo-${line.key}-${line.at}`, "Undo", t, (cx) => { keep(); bringBack(state, line, restore, cx, failed); }, { size: "sm" }))))
    .when(lines.length > SHOWN && !state.all, (x) => x.child(h_flex().child(K.button(`${id}-undo-more`, `${lines.length - SHOWN} more`, t, (cx) => { keep(); state.all = true; cx.notify(); }, { size: "sm", kind: "ghost" }))));
}

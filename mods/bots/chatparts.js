// Small pieces the chat's views share: a box for text exactly as it is, and pages of a long one.
// Drawn from plain data; docs/DESIGN.md says which kit component each uses.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { settings } from "herdr";
import * as K from "./kit.js";

export const mono = (el) => el.font_family(settings().font_family ?? "monospace");

/** A page of a long text: whole lines, at most `lines` of them and about `chars` characters. */
export function pagesOf(text, { lines = 120, chars = 6000 } = {}) {
  const out = [];
  let page = [], size = 0;
  const end = () => { if (page.length) out.push(page.join("\n")); page = []; size = 0; };
  for (const line of String(text ?? "").split("\n")) {
    // A line longer than a page is cut in pieces of one page each: none of it is left out.
    for (let at = 0; at === 0 || at < line.length; at += chars) {
      const part = line.slice(at, at + chars);
      if (page.length >= lines || (size + part.length > chars && page.length)) end();
      page.push(part);
      size += part.length + 1;
    }
  }
  end();
  return out.length ? out : [""];
}

/**
 * A box for a tool's own words: a command, its output. Nothing of Herdr's goes in it. `ink`: the
 * words' color. It wraps; a box higher than `max` scrolls, by the wheel only, so give it `max` only
 * where nothing is pressed inside it.
 */
export function codeBox(id, text, t, { ink, max } = {}) {
  const box = mono(v_flex().id(id).w_full().min_w(0).flex_none().px(K.SPACE.sm).py(K.SPACE.sm).rounded(K.RADIUS.md).bg(t.raised)
    .text_size(K.TEXT.sm).text_color(ink ?? K.tones(t).ink));
  if (max) box.max_h(max).overflow_y_scroll();
  // One element a line: a very long text in one is slow to lay out, and a blank line keeps its height.
  return box.children(String(text ?? "").split("\n").map((line) => div().w_full().min_w(0).child(line || " ")));
}

/**
 * "‹ 2 of 5 ›": which page of a long text is shown. `go(page, cx)`. `what` names the pages for a
 * screen reader. Nothing when there is one.
 */
export function pager(id, page, count, t, go, what = "Part") {
  if (count < 2) return null;
  return h_flex().id(id).w_full().flex_none().items_center().justify_end().gap(K.SPACE.xs)
    .child(div().flex_none().text_size(K.TEXT.xs).text_color(K.tones(t).sub).child(`${what} ${page + 1} of ${count}`))
    .child(K.iconButton(`${id}-back`, "chevron-left", `Previous ${what.toLowerCase()}`, t, (cx) => go(page - 1, cx), { disabled: page <= 0 }))
    .child(K.iconButton(`${id}-next`, "chevron-right", `Next ${what.toLowerCase()}`, t, (cx) => go(page + 1, cx), { disabled: page >= count - 1 }));
}

/** A heading of one's own inside a card or a step's details. */
export const small = (t, text, ink) => div().w_full().min_w(0).text_size(K.TEXT.xs).text_color(ink ?? K.tones(t).sub).child(text);

// A letter with the marks on it, and how much room it takes (wide ones take two).
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]|\p{Extended_Pictographic}/u;
const room = (letter) => (WIDE.test(letter) ? 2 : 1);

/**
 * A name cut in the MIDDLE to `most` letters' room, so that names that begin alike still differ: its end
 * (the number, the extension) stays. Say the whole of it on hover.
 */
export function middle(text, most) {
  const letters = String(text ?? "").match(/\P{M}\p{M}*|\p{M}+/gu) ?? [];
  if (letters.reduce((n, l) => n + room(l), 0) <= most) return String(text ?? "");
  const take = (list, size) => { const out = []; let used = 0; for (const l of list) { if ((used += room(l)) > size) break; out.push(l); } return out; };
  const tail = take([...letters].reverse(), Math.floor((most - 1) / 2)).reverse();
  return `${take(letters, Math.ceil((most - 1) / 2)).join("")}…${tail.join("")}`;
}

/**
 * What the ask card, the queue strip and the attachments above the box may each be high, of a chat
 * `height` high: about half of it between them, and each scrolls past its share. `files`: how many
 * are attached; `preview`: one is being looked at.
 */
export function shares(height, { ask = false, queued = false, files = 0, preview = false } = {}) {
  const half = Math.max(240, Math.round(height / 2));
  // (56: two rows of small chips, or 30 for one when the card has little left. 116: four of them, or three large.)
  const chips = !files ? 0 : preview ? Math.round(half * (ask ? 0.25 : 0.5))
    : ask ? Math.min(56, Math.max(30, half - 220 - 34 - 32)) : Math.min(116, Math.round(half / 3));
  // With something asked, the queue is its header line; the card has what is left, and never less than it needs.
  const queue = !queued ? 0 : ask ? 34 : Math.max(96, Math.min(200, half - chips));
  // (32: the gaps between them and the line that counts what is out of sight.)
  return { chips, queue, ask: ask ? Math.max(220, half - chips - queue - 32) : 0 };
}

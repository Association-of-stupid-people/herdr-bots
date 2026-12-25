// The "Find" palette: a field and the bots, chats, items and actions that answer it (find.js),
// drawn from plain data. docs/DESIGN.md says which kit component each part uses.
//
// The keyboard stays in the field: ↑ ↓ move the one lit row, Enter runs it, Esc closes. Enter runs
// only a row that was drawn lit and is on screen. A row's id holds what it says, so a press counts
// only on the words it began on, however the list moved under it. Nothing here does anything itself:
// every entry goes to `on.run`, which opens a place or does a thing that can be done again the other
// way (an entry never removes anything).

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, ScrollHandle } from "gpui-base";
import { settings } from "herdr";
import * as K from "./kit.js";
import { ic } from "./ui.js";
import { search } from "./find.js";

const ROW = 32, ROWS_PAGE = 8;
const KEYS = ["up", "down", "pageup", "pagedown", "enter", "escape"], ACTION = "bots-find::";
let bound = false;

const ICONS = { bot: "user-round", chat: "message-square", item: "list-todo", group: "users", template: "sparkles", setting: "settings", action: "play" };
const WHAT = { bot: "bot", chat: "chat", item: "item", group: "group", template: "template", setting: "settings", action: "action" };

/** "ctrl-shift-k" as it is read: "Ctrl+Shift+K". */
export const keyName = (stroke) => String(stroke ?? "").split("-").filter(Boolean).map((k) => k[0].toUpperCase() + k.slice(1)).join("+");

/**
 * A short line with what matched in bold: `ranges` are [from, to) in `text`, in order. Words before
 * the first match are cut to `before` letters, so it is seen in a narrow window; matches further than
 * `reach` letters on from there are left plain, so the line can still be cut with an ellipsis.
 */
export function marked(t, text, ranges, { before = 24, reach = 36 } = {}) {
  const made = String(text ?? ""), hits = [];
  for (const [from, to] of ranges ?? []) {
    if (!(to > from) || from >= made.length) continue;
    const last = hits.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else if (!last || to - hits[0][0] <= reach) hits.push([from, to]);
  }
  if (!hits.length) return K.cut(div()).child(made);
  const piece = (words) => div().flex_none().whitespace_nowrap().child(words);
  const bold = (from, to) => piece(made.slice(from, to)).font_bold().text_color(K.tones(t).accent);
  const first = hits[0][0];
  const parts = first ? [piece(first > before ? `…${made.slice(first - before + 1, first)}` : made.slice(0, first))] : [];
  hits.forEach(([from, to], i) => {
    if (i) parts.push(piece(made.slice(hits[i - 1][1], from)));
    parts.push(bold(from, to));
  });
  return h_flex().w_full().min_w(0).items_center().children(parts).child(K.cut(div()).flex_1().child(made.slice(hits.at(-1)[1])));
}

/** What the palette keeps. Make it in init(). `focus: false` for one that only shows (the gallery). */
export function findState(cx, { focus = true, placeholder = "Find a bot, chat, item or action" } = {}) {
  if (!bound) { bound = true; cx.bind_keys(KEYS.map((k) => ({ keystroke: k, action: `${ACTION}${k}`, context: "BotsFind > Input" }))); }
  const input = InputState.new({ placeholder, value: "" });
  // `shown`: the rows as last drawn; `at`: the lit one; `data`: what they were drawn from.
  const state = { input, scroll: ScrollHandle.new(), text: "", at: 0, shown: [], made: null, data: null, ran: false, focused: focus, takes: focus, width: 0 };
  input.on("change", (_e, cx) => {
    const text = input.value();
    if (text === state.text) return;
    state.text = text;
    state.at = 0;
    state.made = null;
    state.scroll.scroll_to_item(0);
    // Looked for here, not while drawing: a draw is cut off much sooner, and thousands of entries take a while.
    if (state.data?.indexed) found(state, state.data);
    cx.notify();
  });
  input.on("focus", (_e, cx) => { state.focused = true; cx.notify(); });
  input.on("blur", (_e, cx) => { state.focused = false; cx.notify(); });
  if (focus) cx.timer.after(50, () => input.focus());
  return state;
}

/** For a palette shown again: empty, the first row lit. */
export function findReset(state, text = "") {
  state.text = text;
  state.input.set_value(text);
  Object.assign(state, { at: 0, made: null, ran: false, shown: [] });
  state.scroll.scroll_to_item(0);
}

// The rows for what is typed, looked for again only when the words or the data changed.
function found(state, data) {
  const made = state.made;
  if (made && made.indexed === data.indexed && made.recent === data.recent && made.text === state.text) return made.rows;
  // New data under the same words: the light stays with its entry.
  const lit = made && made.text === state.text ? state.shown[state.at]?.entry.id : null;
  const rows = search(data.indexed ?? [], state.text, { recent: data.recent ?? {}, limit: data.limit ?? 30 });
  state.made = { indexed: data.indexed, recent: data.recent, text: state.text, rows };
  const again = lit ? rows.findIndex((r) => r.entry.id === lit) : -1;
  state.at = again >= 0 ? again : Math.min(state.at, Math.max(0, rows.length - 1));
  return rows;
}

// Is the lit row where it can be seen?
function seen(state) {
  const view = state.scroll.viewport_size().height, from = state.scroll.offset().y, top = state.at * (ROW + K.SPACE.hair);
  return view > 0 && top >= from - 1 && top + ROW <= from + view + 1;
}

const run = (state, entry, on, cx) => {
  // Once: a double click must not do it twice.
  if (state.ran) return;
  state.ran = true;
  on.run(entry, cx);
};

/** A key for the palette: "up", "down", "pageup", "pagedown", "enter", "escape". */
export function findKey(state, key, on, cx) {
  const n = state.shown.length;
  if (key === "escape") return on.close(cx);
  if (!n) return;
  if (key === "enter") {
    // What Enter would run has to be on the screen already.
    if (state.made && state.made.rows !== state.shown) return;
    // Wheeled out of sight: the first Enter only brings it back.
    if (!seen(state)) state.scroll.scroll_to_item(state.at);
    else return run(state, state.shown[state.at].entry, on, cx);
  } else {
    const to = key === "up" ? (state.at + n - 1) % n : key === "down" ? (state.at + 1) % n
      : Math.max(0, Math.min(n - 1, state.at + (key === "pageup" ? -ROWS_PAGE : ROWS_PAGE)));
    state.at = to;
    state.scroll.scroll_to_item(to);
  }
  cx.notify();
}

function row(t, state, { entry, ranges }, i, on) {
  const tone = K.tones(t), lit = state.at === i;
  const title = String(entry.title).normalize();
  // A title that takes the row leaves no room for what stands beside it: a stray "…" says nothing.
  const under = entry.subtitle && title.length < ((state.width || 560) - 80) / 7 - 8 ? entry.subtitle : "";
  return h_flex().id(`find-${entry.id}-${title}`).w_full().h(ROW).flex_none().px(K.SPACE.sm).gap(K.SPACE.sm).items_center().rounded(K.RADIUS.sm)
    .bg(lit ? t.selected : "#00000000").role("menu_item").aria_selected(lit).cursor_pointer()
    .accessibility_label(`${title}, ${WHAT[entry.kind] ?? entry.kind}${entry.subtitle ? `, ${entry.subtitle}` : ""}${entry.urgent ? ", needs you" : ""}`)
    // One light: the pointer takes it.
    .on_hover((inside, cx) => { if (inside && state.at !== i) { state.at = i; cx.notify(); } })
    .on_click((_e, cx) => run(state, entry, on, cx))
    .child(ic(ICONS[entry.kind] ?? "file-text", K.ICON.md, entry.urgent ? tone.attention : tone.sub))
    // The title keeps its words; what it is or where gives way first.
    .child(h_flex().flex_1().min_w(0).gap(K.SPACE.sm).items_center()
      .child(h_flex().min_w(0).max_w_full().text_size(K.TEXT.md).child(marked(t, title, ranges, { before: 32 })))
      .when(Boolean(under), (x) => x.child(K.cut(div()).flex_1().text_size(K.TEXT.xs).text_color(tone.sub).child(under))))
    .when(Boolean(entry.shortcut), (x) => x.child(div().flex_none().px(K.SPACE.xs).rounded(K.RADIUS.sm).bg(t.raised).text_size(K.TEXT.xs).text_color(tone.sub).child(keyName(entry.shortcut))));
}

/**
 * The palette. `data`: { indexed (find.index(find.entries(…))), recent (find.loadRecent), loading,
 * error, limit }. Make `indexed` in spawned work, not in a draw (2,000 entries: about 0.1 s). `on`: { run(entry, cx), close(cx) }. It fills what it is put in: an overlay of
 * about 560 × 420.
 */
export function findView(t, state, data, on) {
  const tone = K.tones(t);
  state.data = data;
  // Nothing of the list moves under the pointer: with nothing typed it is shown once all it ranks has
  // been read.
  const waiting = !data.indexed || (Boolean(data.loading) && !data.error && !state.text.trim());
  const rows = waiting ? [] : found(state, data);
  state.shown = rows;
  let body;
  if (waiting) body = data.error ? K.errorState("find-failed", t, data.error, on.retry) : K.loadingState(t, { rows: 6, height: ROW });
  else if (!rows.length) body = K.emptyState(t, { id: "find-none", icon: "search", title: "Nothing matches", body: state.text ? "Try fewer letters, or with no accents." : "There is nothing to find yet." });
  else body = v_flex().id("find-rows").w_full().flex_1().min_h(0).gap(K.SPACE.hair).overflow_y_scroll().track_scroll(state.scroll)
    .role("menu").accessibility_label("Matches").children(rows.map((r, i) => row(t, state, r, i, on)));
  let box = v_flex().id("find").size_full().min_h(0).p(K.SPACE.sm).gap(K.SPACE.sm).bg(t.surface).text_color(t.foreground)
    .key_context("BotsFind").role("dialog").accessibility_label("Find")
    // A click beside the rows doesn't leave the field: typing and the arrows go on.
    .on_mouse_down("left", (_e, cx) => { if (state.takes) cx.timer.after(0, () => state.input.focus()); })
    // (A size comes in window px.)
    .on_size_change((size, cx) => { const width = Math.round(size.width / (settings().zoom || 1)); if (width !== state.width) { state.width = width; cx.notify(); } })
    .child(K.textField("find-field", state.input, t, { icon: "search", size: "lg", focused: state.focused, label: "Find" }))
    .child(body)
    .child(h_flex().w_full().flex_none().gap(K.SPACE.sm).px(K.SPACE.sm).text_size(K.TEXT.xs).text_color(tone.sub)
      .child(K.cut(div()).flex_1().child(data.loading ? "Still reading the chats and items…" : "↑↓ to move · Enter to open · Esc to close"))
      .when(Boolean(data.error) && Boolean(data.indexed), (x) => x.child(div().flex_none().text_color(tone.danger).child("Some of it can't be read"))));
  for (const key of KEYS) box = box.on_action(`${ACTION}${key}`, (_a, cx) => findKey(state, key, on, cx));
  return box;
}

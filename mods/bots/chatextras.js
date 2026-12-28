// The small pieces around a message: attachment chips with a preview, the context meter, and what
// can be done with a message (copy, reply, try again).

import { div, image } from "gpui-kit";
import { v_flex, h_flex, Button, ScrollHandle } from "gpui-base";
import { settings } from "herdr";
import * as K from "./kit.js";
import { ic, CLEAR } from "./ui.js";
import { middle, mono, small } from "./chatparts.js";

// ---- attachments ----

const size = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
const ICONS = { image: "image", paste: "file-text", folder: "folder", file: "file-text" };

// How much of a name a chip shows (letters), by the chip's width.
const NAME = 28, NAME_SMALL = 13;

// One attachment: press it to look, × to take it off. Both are buttons, for the keyboard. Many of
// them are a line each (two fit beside each other in a narrow chat), with the size in the tip.
function chip(t, a, open, on, small, thumb) {
  const tone = K.tones(t), id = `att-${a.id}`, box = small ? 20 : 28, how = a.size != null ? size(a.size) : a.kind;
  const face = thumb ? image(thumb).size(box).flex_none().rounded(K.RADIUS.sm) : div().flex().flex_none().items_center().justify_center().size(box).child(ic(ICONS[a.kind] ?? "file-text", K.ICON.md, tone.sub));
  const look = Button.new(`${id}-look`).flex().items_center().gap(small ? K.SPACE.xs : K.SPACE.sm).min_w(0).max_w(small ? 120 : 220).h(small ? K.HEIGHT.sm : 34).pl(K.SPACE.hair).pr(K.SPACE.xs).rounded(K.RADIUS.sm)
    .border_1().border_color(CLEAR).accessibility_label(`${a.name}, ${how}, ${open ? "hide" : "show"} a preview`).tooltip(`${a.name} · ${how}`)
    .hover((s) => s.bg(t.hover)).focus((s) => s.border_color(tone.accent))
    .child(face)
    .child(v_flex().min_w(0).child(K.cut(div()).text_size(K.TEXT.sm).child(middle(a.name, small ? NAME_SMALL : NAME))).when(!small, (x) => x.child(div().text_size(K.TEXT.xs).text_color(tone.sub).child(how))));
  look.on_click((_e, cx) => on.preview(open ? null : a.id, cx));
  return h_flex().id(id).flex_none().min_w(0).items_center().rounded(K.RADIUS.md).border_1().border_color(open ? tone.accent : t.border).bg(t.surface)
    .child(look)
    .child(K.iconButton(`${id}-off`, "x", `Take off ${a.name}`, t, (cx) => on.remove(a, cx)));
}

/**
 * The chips of a draft's attachments, and the preview of the one being looked at; null when there are
 * none. `view`: { preview: id | null, text: the words of a paste being looked at, note }. `on`:
 * { preview(id | null, cx), remove(a, cx) }. `view.thumbs`: id → a picture's path under the app's folder,
 * the only kind Herdr draws. `view.high`: what they may take, `view.scroll` (`chipScroll`) keeps
 * their place when they are more than that, `view.width`: the chat's.
 */
/** A view's place in its attachments. Make it in init(). */
export const chipScroll = () => ScrollHandle.new();

export function attachments(t, list, view, on) {
  if (!list?.length && !view?.note) return null;
  const tone = K.tones(t), shown = (list ?? []).find((a) => a.id === view.preview);
  const many = (list?.length ?? 0) > 3, row = (many ? K.HEIGHT.sm : 34) + 2, bounded = Boolean(view?.high && view.scroll);
  // A quarter of a short window at most, so that the box under it stays on screen.
  let tall = Math.min(240, Math.max(96, Math.round((globalThis.window?.viewport_size?.().height ?? 960) / (settings().zoom || 1) / 4)));
  if (bounded) tall = Math.min(tall, Math.max(96, view.high - row - 24));
  // Above the chips, not among them: what closes it must not be scrolled away.
  const preview = shown && v_flex().id("att-preview").w_full().min_w(0).flex_none().p(K.SPACE.sm).gap(K.SPACE.xs).rounded(K.RADIUS.md).bg(t.raised)
    .child(h_flex().w_full().min_w(0).flex_none().gap(K.SPACE.xs).items_start()
      .child(div().flex_1().min_w(0).child(small(t, `${shown.path}`)))
      .child(K.iconButton("att-preview-close", "x", "Close the preview", t, (cx) => on.preview(null, cx))))
    .when(Boolean(view.thumbs?.get(shown.id)), (p) => p.child(image(view.thumbs.get(shown.id)).max_w_full().max_h(Math.max(48, tall - 56)).flex_none()))
    .when(shown.kind === "paste" && view.text != null, (p) => p.child(v_flex().id("att-preview-text").w_full().min_w(0).max_h(Math.max(48, tall - 56)).overflow_y_scroll()
      .children(String(view.text).split("\n").slice(0, 200).map((line) => mono(div().w_full().min_w(0).text_size(K.TEXT.sm)).child(line || " ")))));
  // In rows of their own, so that what scrolls can be measured: as many to a row as the chat is wide.
  const each = Math.max(many ? 2 : 1, Math.floor(((view.width || 320) + 4) / (many ? 156 : 260)));
  const rows = [];
  for (let n = 0; n < (list?.length ?? 0); n += each) {
    rows.push(h_flex().w_full().min_w(0).flex_none().gap(K.SPACE.xs).children(list.slice(n, n + each).map((a) => chip(t, a, a.id === view.preview, on, many, view.thumbs?.get(a.id)))));
  }
  // Whole rows, so that no chip is cut through (one row under a preview).
  const fit = !bounded ? rows.length : shown ? 1 : Math.max(1, Math.floor((view.high + K.SPACE.xs) / (row + K.SPACE.xs)));
  let area = v_flex().id("attachments").w_full().min_w(0).flex_none();
  // More than that scrolls, and a key on one that is out of sight only brings it back.
  area = bounded ? area.max_h(fit * (row + K.SPACE.xs) - K.SPACE.xs).overflow_y_scroll().track_scroll(view.scroll).children(K.inView("attachments", view.scroll, rows, { gap: K.SPACE.xs }))
    : area.gap(K.SPACE.xs).children(rows);
  const over = bounded && rows.length > fit;
  if (!preview && !over && !view.note) return area;
  return v_flex().w_full().min_w(0).flex_none().gap(K.SPACE.xs).children([
    preview || null,
    rows.length ? area : null,
    // How many there are is said when some are out of sight.
    over ? small(t, `${list.length} attached · scroll for the rest`) : null,
    view.note ? small(t, view.note, view.quiet ? undefined : tone.danger) : null,
  ].filter(Boolean));
}

/**
 * The files a message was sent with, as the box showed them: a small picture or a mark, the name,
 * the full path on hover. `known`: path → { gone, thumb }; a file that is gone says so.
 */
export function sentFiles(t, id, files, known) {
  const tone = K.tones(t);
  return h_flex().id(`${id}-files`).w_full().min_w(0).flex_wrap().gap(K.SPACE.xs).children(files.map((a, n) => {
    const { gone = false, thumb = null } = known.get(a.path) ?? {};
    const face = thumb && !gone ? image(thumb).size(28).flex_none().rounded(K.RADIUS.sm) : div().flex().flex_none().items_center().justify_center().size(28).child(ic(ICONS[a.kind] ?? "file-text", K.ICON.md, tone.sub));
    return h_flex().id(`${id}-file-${n}`).h(34).min_w(0).max_w(260).gap(K.SPACE.sm).pl(K.SPACE.hair).pr(K.SPACE.sm).items_center().rounded(K.RADIUS.md).border_1().border_color(t.border).bg(t.surface)
      .tooltip(a.path).child(face)
      .child(v_flex().min_w(0).child(K.cut(div()).text_size(K.TEXT.sm).child(middle(a.name ?? a.path, NAME)))
        .when(gone, (x) => x.child(div().text_size(K.TEXT.xs).text_color(tone.sub).child("No longer there"))));
  }));
}

// ---- the context meter ----

const tokens = (n) => (n >= 1000000 ? `${(n / 1000000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** How full the agent's context is (usage.js `readUsage`), or null when unknown. */
export function meter(t, usage) {
  if (!usage?.used) return null;
  const tone = K.tones(t), share = usage.percent;
  const ink = share == null ? tone.sub : share >= 90 ? tone.danger : share >= 75 ? tone.warn : tone.sub;
  const said = share == null ? `Context: ${tokens(usage.used)} tokens` : `Context: ${Math.round(share)}% of ${tokens(usage.limit)} tokens`;
  return h_flex().id("context-meter").flex_none().items_center().gap(K.SPACE.xs).h(K.HEIGHT.sm).px(K.SPACE.xs)
    .role("status").accessibility_label(said).tooltip(share == null ? `${tokens(usage.used)} tokens in the conversation` : `${tokens(usage.used)} of ${tokens(usage.limit)} tokens in the conversation`)
    .when(share != null, (x) => x.child(div().w(28).h(4).flex_none().rounded(K.RADIUS.full).bg(t.hover).child(div().h_full().w(Math.max(2, Math.round(28 * Math.min(100, share) / 100))).rounded(K.RADIUS.full).bg(ink))))
    .child(div().text_size(K.TEXT.xs).text_color(ink).child(share == null ? tokens(usage.used) : `${Math.round(share)}%`));
}

// ---- a message's actions ----

/** A view's memory of what was just copied, and of which message has its actions out. */
export const actionState = () => ({ copied: null, want: null, over: null, at: null, reach: null }); // reach: what Tab just landed on, for the view to bring in

// A message's actions are mounted only where they can be wanted: on every row of a long conversation
// they cost more than everything else in it.
const HOVER_WAIT = 100; // the pointer rests this long: one passing over, or a scroll, draws nothing

/** `el`, a message with an id of its own, whose actions come under the pointer and when Tab lands on it. */
export function withActions(el, t, state, id) {
  const settle = (cx) => cx.timer.after(HOVER_WAIT, (cx) => { if (state.over !== state.want) { state.over = state.want; cx.notify(); } });
  // The ring of the keyboard, only where Tab last landed (a press gives none). It takes no room.
  el.rounded(K.RADIUS.sm).border_1().border_color(CLEAR).mx(-5).px(4).my(-1);
  if (state.at === id) el.focus((s) => s.border_color(K.tones(t).accent));
  return el.tab_index(0)
    .on_hover((inside, cx) => {
      if (inside) state.want = id; else if (state.want === id) state.want = null; else return;
      settle(cx);
    })
    // (From one of its buttons too: Shift+Tab can land on any message, and every one must answer.)
    .on_key_up((e, cx) => { if (e.key === "tab" && state.at !== id) { state.at = state.reach = id; cx.notify(); } });
}

export const actionsOut = (state, id) => state.over === id || state.at === id;

/**
 * The room a message's actions take, out or not, so that nothing moves when they come. `stays`: they
 * are always out (the newest answer), with their whole height. Else only a small gap is kept, and the
 * ones that come under the pointer or with Tab lie over it and the padding around it.
 */
export const actionSlot = (actions, stays = false) => (stays
  ? div().h(K.HEIGHT.sm).w_full().flex_none().when(Boolean(actions), (x) => x.child(actions))
  : div().h(SLOT).w_full().flex_none().relative().when(Boolean(actions), (x) => x.child(div().absolute().top((SLOT - K.HEIGHT.sm) / 2).left(0).right(0).child(actions))));
const SLOT = 10;

/**
 * The row under a message: Copy, Reply, Try again, as many as `on` has. `on`: { copy(cx) → promise,
 * reply(cx), retry(cx) }. `end`: at the right, under what the person said.
 */
export function messageActions(t, id, state, on, { end = false } = {}) {
  const did = state.copied === id;
  const copy = on.copy && K.iconButton(`${id}-copy`, did ? "check" : "copy", did ? "Copied" : "Copy", t, (cx) => cx.spawn(async (cx) => {
    try { await on.copy(cx); state.copied = id; } catch { state.copied = null; }
    cx.notify();
  }));
  const buttons = [copy,
    on.reply && K.iconButton(`${id}-reply`, "corner-up-left", "Reply", t, (cx) => on.reply(cx)),
    on.retry && K.iconButton(`${id}-retry`, "rotate-ccw", "Try again", t, (cx) => on.retry(cx)),
  ].filter(Boolean);
  return h_flex().id(`${id}-actions`).w_full().flex_none().gap(K.SPACE.hair).when(end, (x) => x.justify_end()).children(buttons);
}

/** A message quoted for a reply: its first lines, marked. */
export function quoted(text) {
  const lines = String(text ?? "").trim().split("\n");
  const head = lines.slice(0, 4).map((l) => `> ${l.length > 160 ? `${l.slice(0, 159)}…` : l}`);
  return `${head.join("\n")}${lines.length > 4 ? "\n> …" : ""}\n\n`;
}

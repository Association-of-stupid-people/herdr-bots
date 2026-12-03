// Controls of Orca's bot settings view (settings-view/BotSettingsRows.tsx, ui/switch, ui/select),
// drawn for Herdr: the inset card of rows, a switch, a select, the crumb and an in-panel dialog.

import { div } from "gpui-kit";
import { v_flex, h_flex, Popover } from "gpui-base";
import { ic, QUICK, FADE } from "./ui.js";

/** A theme color at some opacity (Orca's `bg-foreground/[0.035]`). */
export const tint = (color, a) => (/^#[0-9a-f]{6}$/i.test(color ?? "") ? color + Math.round(a * 255).toString(16).padStart(2, "0") : color);

/** Orca's compact switch (16 x 28): on is the solid color. */
export function toggle(id, on, t, change, off = false) {
  return h_flex().id(id).relative().w(28).h(16).flex_none().rounded(8).cursor_pointer()
    .bg(on ? t.solid : tint(t.foreground, 0.22)).when(off, (el) => el.opacity(0.5))
    .on_click((_e, cx) => { if (!off) change(!on, cx); })
    .child(div().absolute().top(2).left(on ? 14 : 2).size(12).rounded(6).bg(on ? t.solid_foreground : t.background).transition("left", QUICK));
}

/** A select: a field showing the chosen option, a list under it. `options`: [[key, label, detail?]]. */
export function selectBox(v, id, options, value, pick, t, { w = 150, trigW } = {}) {
  const open = v.selOpen === id;
  const cur = options.find(([k]) => k === value) ?? options[0];
  const trigger = h_flex().id(`${id}-trigger`).h(28).px(8).gap(6).items_center().rounded(6).border_1().border_color(t.input).cursor_pointer()
    .when(Boolean(trigW), (el) => el.w(trigW)).hover((s) => s.bg(t.hover)).text_size(12)
    .child(div().flex_1().min_w(0).truncate().child(cur?.[1] ?? ""))
    .child(ic("chevrons-up-down", 12, t.dim));
  const list = v_flex().id(`${id}-list`).w(w).max_h(280).overflow_y_scrollbar().p(4).gap(1).rounded(8).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground)
    .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); v.selOpen = null; cx.notify(); } })
    .children(options.map(([key, text, detail]) => h_flex().id(`${id}-o-${key || "default"}`).min_h(28).px(8).py(4).gap(8).items_center().rounded(6).cursor_pointer().text_size(12.5)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { v.selOpen = null; pick(key, cx); cx.notify(); })
      .child(v_flex().flex_1().min_w(0).child(div().truncate().child(text)).when(Boolean(detail), (el) => el.child(div().text_size(11).text_color(t.dim).child(detail))))
      .when(key === (cur?.[0] ?? ""), (el) => el.child(ic("check", 13, t.foreground)))));
  return Popover.new(id).open(open).anchor("top_right").on_open_change((o, cx) => { v.selOpen = o ? id : null; cx.notify(); }).trigger(trigger).when(open, (el) => el.content(list));
}

/** A small heading over a card (Orca's group title), with an optional control at its end. */
const groupTitle = (title, action, t) => h_flex().min_h(20).px(12).gap(6).items_center()
  .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.muted).child(title)).when(Boolean(action), (el) => el.child(action));

/** Orca's inset group: a muted card of rows with hairlines between them, a title above and a foot line below. */
export function group(t, { title, action, foot, id } = {}, rows = []) {
  const live = rows.filter(Boolean);
  const body = [];
  live.forEach((r, i) => { if (i) body.push(div().h(1).ml(12).flex_none().bg(t.border)); body.push(r); });
  return v_flex().gap(6).flex_none().min_w(0)
    .when(Boolean(title || action), (el) => el.child(groupTitle(title, action, t)))
    .child(v_flex().id(id ?? "g").rounded(10).overflow_hidden().bg(tint(t.foreground, 0.05)).children(body))
    .when(Boolean(foot), (el) => el.child(div().px(12).text_size(12).text_color(t.muted).child(foot)));
}

/**
 * Orca's inset row: icon, title with an optional detail line, a short value, then a control or a chevron.
 * `onOpen` makes the row open something (a chevron when there is no `end`); `compact` is the root's 36 px row.
 */
export function row(t, { id, icon, title, detail, value, end, onOpen, compact, wrap = true }) {
  const text = h_flex().flex_1().min_w(0).gap(10).items_center()
    .when(Boolean(icon), (el) => el.child(div().w(16).flex_none().flex().justify_center().child(ic(icon, compact ? 14 : 16, t.muted))))
    .child(v_flex().flex_1().min_w(0).child(div().truncate().text_size(13).font_medium().child(title))
      .when(Boolean(detail), (el) => el.child(wrap ? div().text_size(12).text_color(t.muted).child(detail) : div().truncate().text_size(12).text_color(t.muted).child(detail))))
    .when(Boolean(value), (el) => el.child(div().flex_none().max_w(120).truncate().text_size(12).text_color(t.muted).child(value)));
  const base = () => h_flex().min_h(compact ? 36 : 44).w_full().min_w(0).gap(10).py(compact ? 4 : 8).pl(12).pr(10).items_center();
  if (onOpen && end === undefined) {
    return base().id(id).cursor_pointer().hover((s) => s.bg(tint(t.foreground, 0.04))).on_click((_e, cx) => onOpen(cx))
      .child(text).child(ic("chevron-right", 14, t.muted));
  }
  return base().child(onOpen ? text.id(`${id}-open`).cursor_pointer().on_click((_e, cx) => onOpen(cx)) : text).when(Boolean(end), (el) => el.child(div().flex_none().child(end)));
}

/** A free line of content as a card row. */
export const pad = (t, child, id) => v_flex().id(id ?? "pad").w_full().min_w(0).gap(8).px(12).py(10).child(child);

/** The breadcrumb over a settings screen: "‹ {Bot} / Settings / {Page}". `go`: "root" | "exit". */
export function crumb(v, b, page, title, t, go) {
  const sep = div().flex_none().text_size(13).text_color(t.muted).child("/");
  const link = (id, text, to, shrink) => div().id(id).when(shrink, (el) => el.min_w(0).truncate()).flex_none().px(4).py(2).rounded(4).cursor_pointer().text_size(13).text_color(t.muted)
    .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => go(to, cx)).child(text);
  return h_flex().h(44).pl(6).pr(10).gap(2).flex_none().items_center().border_b(1).border_color(t.border)
    .child(h_flex().id("crumb-back").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .tooltip(page ? "Back to Settings" : "Back to Home").on_click((_e, cx) => go(page ? "root" : "exit", cx)).child(ic("chevron-left", 16, t.muted)))
    .child(div().min_w(0).max_w(110).truncate().child(link("crumb-bot", b.name, "exit", true)))
    .child(sep)
    .child(page ? link("crumb-settings", "Settings", "root") : div().flex_none().px(4).text_size(13).font_semibold().child("Settings"))
    .when(Boolean(page), (el) => el.child(sep).child(div().flex_1().min_w(0).truncate().px(4).text_size(13).font_semibold().child(title)));
}

/** A dialog drawn over the panel: a veil and a card in its middle. `body`: the card's content; `close`: Esc and a press on the veil. */
export function modal(t, { id, title, detail, body, footer, w = 300, close }) {
  return div().id(`${id}-veil`).absolute().top(0).left(0).size_full().flex().items_center().justify_center().p(14).bg("#00000066")
    .on_click((_e, cx) => { if (close) close(cx); }).opacity(1).transition("opacity", FADE)
    .on_key_down((e, cx) => { if (e.key === "escape" && close) { cx.stop_propagation(); close(cx); } })
    .child(v_flex().id(`${id}-card`).w_full().max_w(w).max_h_full().rounded(10).border_1().border_color(t.border).bg(t.popover).on_click((_e, cx) => cx.stop_propagation())
      .child(v_flex().px(16).pt(14).pb(8).gap(4).flex_none().child(div().text_size(14).font_semibold().child(title)).when(Boolean(detail), (el) => el.child(div().text_size(12).text_color(t.muted).child(detail))))
      .child(v_flex().id(`${id}-body`).flex_1().min_h(0).overflow_y_scrollbar().px(16).pb(10).gap(10).children(Array.isArray(body) ? body : [body]))
      .when(Boolean(footer), (el) => el.child(h_flex().px(16).py(10).gap(6).flex_none().items_center().border_t(1).border_color(t.border).child(footer))));
}

/** A labeled field: a small label over a bordered input frame. */
export function field(t, label, input, hint) {
  return v_flex().gap(4).child(div().text_size(12).font_medium().child(label))
    .child(h_flex().min_h(32).px(8).items_center().rounded(6).border_1().border_color(t.input).bg(t.surface).child(input))
    .when(Boolean(hint), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(hint)));
}

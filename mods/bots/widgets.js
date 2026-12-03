// Small controls the creation dialogs share: a popover, a compact switch, a chip, a field.

import { div } from "gpui-kit";
import { v_flex, h_flex, Popover, Input } from "gpui-base";
import { CLEAR, ic } from "./ui.js";
import { IS_WINDOWS } from "./win.js";

/** The key hint on a submit button: ⌘↵ on macOS, Ctrl ↵ elsewhere (Orca: ButtonKeyHint). */
export const SUBMIT_HINT = IS_WINDOWS ? "Ctrl ↵" : "⌘↵";
/** True for the chord that submits a form: Ctrl/Cmd+Enter. */
export const isSubmit = (e) => e.key === "enter" && (e.modifiers?.control || e.modifiers?.platform);

/**
 * A surface anchored to a trigger, open while `state[key]` is true. `content` is drawn on the popover surface
 * (`t.popover`, bordered and rounded) with the given width.
 */
export function popover(id, state, key, t, trigger, content, width, anchor = "bottom_left") {
  return Popover.new(id).anchor(anchor).open(Boolean(state[key]))
    .on_open_change((open, cx) => { state[key] = open; cx.notify(); })
    .trigger(trigger)
    .content(v_flex().id(`${id}-surface`).w(width).max_w(400).rounded(8).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground).shadow_lg().child(content));
}

/** Orca's compact switch (size "compact": 28 x 16 track, 12 px thumb). */
export function toggle(id, on, t, action, label) {
  return div().id(id).relative().w(28).h(16).flex_none().rounded(16).cursor_pointer().bg(on ? t.solid : t.input).transition("opacity", { duration: 130, easing: "ease-out" })
    .accessibility_label(label ?? id).on_click((_e, cx) => action(!on, cx))
    .child(div().absolute().top(2).size(12).rounded(12).bg(on ? t.solid_foreground : t.background).left(on ? 14 : 2).transition("left", { duration: 130, easing: "ease-out" }));
}

/** A rounded chip with an icon, 26 px high (Orca: PartsChip). `tone`: "plain" | "partial" | "needs". */
export const partsChip = (id, icon, label, tone, t, action) => h_flex().id(id).h(26).px(10).gap(6).flex_none().items_center().rounded(13).border_1()
  .border_color(tone === "needs" ? "#f9731673" : t.border).text_size(12).font_medium().cursor_pointer().hover((s) => s.bg(t.hover))
  .text_color(tone === "needs" ? "#f97316" : tone === "partial" ? t.muted : t.foreground)
  .on_click((_e, cx) => action(cx)).child(ic(icon, 14, tone === "needs" ? "#f97316" : tone === "partial" ? t.muted : t.foreground)).child(label);

/** A row of a parts popover: icon, title (and a line under it), what state it is in. */
export const partRow = (icon, title, line, state, t, mono = false) => h_flex().px(8).py(6).gap(10).items_start().rounded(4)
  .child(div().pt(2).flex_none().child(ic(icon, 14, t.muted)))
  .child(v_flex().flex_1().min_w(0).child(div().text_size(mono ? 12 : 14).when(mono, (el) => el.font_family("monospace")).child(title))
    .when(Boolean(line), (el) => el.child(div().text_size(12).text_color(t.muted).child(line))))
  .child(div().pt(2).flex_none().text_size(12).text_color(t.muted).child(state));

/** A bordered single-line field holding an Input. */
export const field = (state, t, h = 36, size = 14) => div().h(h).px(10).flex().items_center().rounded(6).border_1().border_color(t.input).bg(t.background).child(Input.new(state).h_full().w_full().text_size(size));

/** A section label over a field (Orca: Label variant "settings"). */
export const fieldLabel = (text, t) => div().pb(4).text_size(12).text_color(t.muted).child(text);

export { CLEAR };

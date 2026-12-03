// The Soul editor: SOUL.md as a card, after Orca's BotSoulEditor.tsx. Read shows it as text, Edit changes it;
// it saves when the field loses focus, on Done and when the page is left, and a change on disk under an
// unsaved edit is offered as Use theirs / Keep mine.

import { div } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextView } from "gpui-base";
import { exec } from "./win.js";
import { ic, spinner } from "./ui.js";
import { tint, modal } from "./controls.js";
import { button } from "./ui.js";

export const SOUL_FILE = "SOUL.md";
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The soul page was entered or the file was read: opens in Edit when there is nothing to read yet (Orca's defaultMode). */
export function soulLoaded(v, text) { v.soulEdit = !text.trim(); v.soulLeave = null; }

/** Leaves Edit: saves what was typed, shows it as text. */
function enterRead(v, cx) {
  if (v.dirty && v.theirs == null) v.save(cx);
  v.soulEdit = false; cx.notify();
}
function enterEdit(v, cx) { v.soulEdit = true; cx.timer.after(16, (cx) => { v.editor.focus(); cx.notify(); }); cx.notify(); }

/** Orca's file-changed notice, with Use theirs and Keep mine. */
function changedNotice(v, t) {
  const use = (id, text, act) => h_flex().id(id).h(22).px(8).flex_none().items_center().rounded(6).border_1().border_color(t.input).text_size(11.5).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => act(cx)).child(text);
  return h_flex().px(10).py(8).gap(8).flex_none().items_center().rounded(8).border_1().border_color("#f97316").bg(tint("#f97316", 0.1)).text_color("#f97316")
    .child(ic("triangle-alert", 14, "#f97316")).child(div().flex_1().min_w(0).text_size(12).child(`${SOUL_FILE} changed on disk.`))
    .child(use("soul-theirs", "Use theirs", (cx) => { v.editor.set_value(v.theirs); v.disk = v.theirs; v.theirs = null; cx.notify(); }))
    .child(use("soul-mine", "Keep mine", (cx) => { v.disk = v.theirs; v.theirs = null; v.save(cx); cx.notify(); }));
}

/** The card: its head (name, saved state, Read | Edit, Open as file), the text, and the counts under it. */
export function soulBody(v, b, t) {
  const text = v.dirty ? v.editor.value() : v.disk ?? "";
  const lines = text ? text.split("\n").length : 0, words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const changed = Boolean(v.theirs != null && v.dirty), edit = changed || v.soulEdit;
  const state = v.saving ? [spinner(12, t.muted), "Saving…"] : v.dirty ? [null, "Unsaved"] : [ic("check", 12, t.muted), "Saved"];
  const seg = (id, label, on, off, act) => h_flex().id(id).h(24).px(10).items_center().rounded(5).text_size(11).font_medium().when(off, (el) => el.opacity(0.5))
    .bg(on ? t.background : tint(t.foreground, 0)).text_color(on ? t.foreground : t.muted).when(!off, (el) => el.cursor_pointer().on_click((_e, cx) => act(cx))).child(label);
  const head = h_flex().h(40).px(12).gap(8).flex_none().items_center().border_b(1).border_color(tint(t.foreground, 0.1))
    .child(h_flex().flex_1().min_w(0).gap(8).items_center()
      .child(div().truncate().text_size(12).font_family("monospace").child(SOUL_FILE))
      .child(h_flex().flex_none().gap(4).items_center().text_size(10.5).text_color(t.muted).when(Boolean(state[0]), (el) => el.child(state[0])).child(state[1])))
    .child(h_flex().flex_none().p(2).gap(2).rounded(6).bg(tint(t.foreground, 0.07))
      .child(seg("soul-read", "Read", !edit, changed, (cx) => enterRead(v, cx))).child(seg("soul-edit", "Edit", edit, false, (cx) => enterEdit(v, cx))))
    .child(h_flex().id("soul-file").size(22).flex_none().items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Open as file")
      .on_click(() => { exec("open", [`${b.home}/${SOUL_FILE}`]).catch(() => {}); }).child(ic("external-link", 14, t.muted)));
  const body = edit
    ? v_flex().id("soul-write").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(12).child(Textarea.new(v.editor).w_full().text_size(13))
    : v_flex().id("soul-read-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(12)
      .on_click((e, cx) => { if (e?.click_count === 2) enterEdit(v, cx); })
      .child(text.trim() ? div().text_size(13).child(TextView.markdown(`soul-${b.slug}`, text).selectable())
        : div().text_size(12.5).text_color(t.muted).child("No instructions yet. Select Edit to write who it is and what it is for."));
  const foot = h_flex().h(32).px(12).flex_none().items_center().justify_between().border_t(1).border_color(tint(t.foreground, 0.1)).text_size(10.5).text_color(t.muted)
    .child(`${plural(lines, "line", "lines")} · ${plural(words, "word", "words")}`).when(!edit, (el) => el.child("Double-click to edit"));
  return v_flex().flex_1().min_h(0).gap(10).when(changed, (el) => el.child(changedNotice(v, t)))
    .child(v_flex().id("soul-card").flex_1().min_h(300).overflow_hidden().rounded(10)
      .when(edit, (el) => el.border_1().border_color(t.input).bg(t.background)).when(!edit, (el) => el.bg(tint(t.foreground, 0.05)))
      .on_key_down((e, cx) => { if (e.key === "escape" && edit && !changed) { cx.stop_propagation(); enterRead(v, cx); } })
      .child(head).child(body).child(foot));
}

/** What Back asks when SOUL.md changed on disk under an unsaved edit (Orca's leave guard): the edit or the file is kept before leaving. */
export function soulLeaveModal(v, t) {
  if (!v.soulLeave) return null;
  const done = (cx) => { const then = v.soulLeave.then; v.soulLeave = null; then(cx); };
  return modal(t, { id: "soul-leave", title: `${SOUL_FILE} changed on disk.`, detail: "Keep your edit or use the file as it is now before you leave.", w: 300,
    close: (cx) => { v.soulLeave = null; cx.notify(); }, body: [],
    footer: h_flex().w_full().gap(6).justify_end()
      .child(button("soul-leave-theirs", "Use theirs", t, (cx) => { v.editor.set_value(v.theirs); v.disk = v.theirs; v.theirs = null; done(cx); }))
      .child(button("soul-leave-mine", "Keep mine", t, (cx) => { v.disk = v.theirs; v.theirs = null; v.save(cx); done(cx); }, true)) });
}

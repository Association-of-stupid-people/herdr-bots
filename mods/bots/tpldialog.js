// The Bot templates dialog (Orca: BotTemplatesDialog): templates under their category headings, a Use button on
// each row (and double-click, Enter), a detail pane with what the bot does first and what comes with it,
// search with "/", the arrow keys, and the last template picked remembered. `v.tp` holds its state.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, checking, shared, setShared } from "herdr";
import { CLEAR, MASCOTS, TILES, ic, picture, button } from "./ui.js";
import { newBotDialog } from "./nav.js";

const close = () => closeOverlay(props()?.overlay);
export const CATEGORIES = [["coding", "Coding", "code-xml"], ["releases", "Releases & CI", "rocket"], ["support", "Support & triage", "messages-square"],
  ["planning", "Planning & docs", "layout-grid"], ["ops", "Ops", "wrench"], ["personal", "Personal assistant", "user-round-check"]];
const CONNECTORS = { github: "GitHub", slack: "Slack", linear: "Linear", google: "Google" };
const NARROW = 680;
const categoryName = (id) => CATEGORIES.find(([k]) => k === id)?.[1] ?? id;

/** The tile a template's picture is drawn on (one of the first eight colors, by its mascot). */
export const tileFor = (x) => (MASCOTS.includes(x.mascot) ? TILES[MASCOTS.indexOf(x.mascot) % 8][1] : TILES[0][1]);
/** Templates matching a search (name, line, category), in category order. */
export function filtered(list, query) {
  const q = query.trim().toLowerCase();
  const order = (x) => { const i = CATEGORIES.findIndex(([k]) => k === x.category); return i < 0 ? CATEGORIES.length : i; };
  return list.filter((x) => !q || `${x.name} ${x.line} ${categoryName(x.category)}`.toLowerCase().includes(q)).map((x, i) => [x, i]).sort((a, b) => order(a[0]) - order(b[0]) || a[1] - b[1]).map(([x]) => x);
}

export function initTemplates(v, cx) {
  const tp = v.tp = { list: [], at: null, narrow: false };
  tp.search = InputState.new({ placeholder: "Search templates", value: "" });
  tp.search.on("change", (_e, cx) => cx.notify());
  tp.search.on("submit", (_e, cx) => { const x = current(tp); if (x) use(x); });
  if (checking()) return;
  tp.search.focus();
  cx.spawn(async (cx) => {
    tp.list = (await v.templates()).templates;
    const last = shared("bots.lastTemplate");
    tp.at = tp.list.find((x) => x.id === last)?.id ?? filtered(tp.list, "")[0]?.id ?? null;
    cx.notify();
  });
  cx.timer.after(400, (cx) => cx.notify()); cx.timer.after(1200, (cx) => cx.notify());
}

const current = (tp) => { const list = filtered(tp.list, tp.search.value()); return list.find((x) => x.id === tp.at) ?? list[0] ?? null; };
const use = (x) => { setShared("bots.lastTemplate", x.id); close(); newBotDialog(x.id); };
const pickRow = (tp, x) => { tp.at = x.id; setShared("bots.lastTemplate", x.id); };

export function renderTemplates(v, t) {
  const tp = v.tp, typed = tp.search.value().trim(), list = filtered(tp.list, typed), cur = current(tp);
  let width = 920;
  try { width = window.viewport_size().width; } catch {}
  const narrow = width < NARROW;
  const move = (by, cx) => { if (!list.length) return; const i = Math.max(0, list.findIndex((x) => x.id === cur?.id)); pickRow(tp, list[Math.min(list.length - 1, Math.max(0, i + by))]); cx.notify(); };
  const face = (x, size) => picture(MASCOTS.includes(x.mascot) ? x.mascot : MASCOTS[0], tileFor(x), size);
  const publisher = (x) => h_flex().gap(4).items_center().text_size(12).text_color(t.muted).child(`${categoryName(x.category)} · by Orca`).child(ic("badge-check", 12, t.accent));
  const row = (x) => {
    const on = cur?.id === x.id;
    return h_flex().id(`tpl-${x.id}`).px(8).py(8).gap(10).flex_none().items_center().rounded(8).cursor_pointer().bg(on ? t.selected : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
      .on_click((e, cx) => { if (e?.click_count >= 2) { use(x); return; } pickRow(tp, x); cx.notify(); })
      .child(face(x, 36))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(6).items_center().child(div().text_size(13).font_medium().truncate().child(x.name))
          .when(Boolean(x.needsSetup), (el) => el.child(h_flex().h(16).px(6).flex_none().items_center().rounded(8).border_1().border_color("#f9731673").text_size(10.5).text_color("#f97316").child("Needs setup"))))
        .child(div().text_size(12).text_color(t.muted).truncate().child(x.line)))
      .child(h_flex().id(`tpl-use-${x.id}`).h(26).px(10).flex_none().items_center().rounded(6).border_1().border_color(on ? t.solid : t.input).bg(on ? t.solid : CLEAR)
        .text_size(12).font_medium().text_color(on ? t.solid_foreground : t.foreground).hover((s) => s.opacity(0.85)).on_click((_e, cx) => { cx.stop_propagation?.(); use(x); }).child("Use"));
  };
  const heading = ([id, name, icon]) => h_flex().h(30).px(8).gap(6).flex_none().items_center().bg(t.surface).text_size(12).font_semibold().text_color(t.muted).child(ic(icon, 14, t.muted)).child(name);
  const rows = [];
  for (const [id, name, icon] of [...CATEGORIES, ["", "Other", "layout-grid"]]) {
    const group = list.filter((x) => (CATEGORIES.some(([k]) => k === x.category) ? x.category : "") === id);
    if (group.length) { rows.push(heading([id, name, icon])); for (const x of group) rows.push(row(x)); }
  }
  const part = (icon, title, body) => v_flex().gap(4).child(h_flex().gap(6).items_center().text_size(12).font_semibold().text_color(t.muted).child(ic(icon, 13, t.muted)).child(title)).child(body);
  const detail = (x) => v_flex().gap(14)
    .child(h_flex().gap(12).items_center().child(face(x, 56)).child(v_flex().flex_1().min_w(0).gap(2).child(div().text_size(17).font_semibold().child(x.name)).child(publisher(x))))
    .child(div().text_size(13).child(x.line))
    .child(part("zap", "What it does first", div().text_size(12.5).text_color(t.muted).child(x.firstChat)))
    .child(part("eye", "Watches", div().text_size(12.5).child(x.watches))).child(part("wrench", "Does", div().text_size(12.5).child(x.does))).child(part("send", "Reports", div().text_size(12.5).child(x.reports)))
    .child(part("layout-grid", "Comes with", v_flex().gap(3).text_size(12.5)
      .children([
        ...(x.skills ?? []).map((s) => [ic("wrench", 13, t.muted), `Skill: ${s}`]),
        ...(x.schedules ?? []).map((s) => [ic("calendar-clock", 13, t.muted), `Schedule, off: ${s.when}: ${s.what}`]),
        ...(x.connectors ?? []).map((c) => [ic("plug", 13, "#f97316"), `Needs ${CONNECTORS[c] ?? c}`]),
        ...(x.events ?? []).map((e) => [ic("zap", 13, "#f97316"), `Needs events Herdr doesn't have: ${e.name}`]),
      ].map(([icon, text]) => h_flex().gap(6).items_start().child(div().pt(2).child(icon)).child(div().flex_1().min_w(0).child(text))))))
    .child(v_flex().p(10).gap(4).rounded(8).bg(t.background).text_size(12).text_color(t.muted).children((x.example ?? []).map((line) => div().child(line))))
    .child(h_flex().child(button("tpl-use", "Use template", t, () => use(x), true)));
  return v_flex().id("templates").size_full().bg(t.surface).text_color(t.foreground).text_size(13)
    .on_key_down((e, cx) => {
      if (e.key === "down") move(1, cx); else if (e.key === "up") move(-1, cx);
      else if (e.key === "enter" && cur) use(cur);
      else if (e.key === "/" && !typed) tp.search.focus();
    })
    .child(h_flex().h(52).px(16).gap(8).flex_none().items_center().border_b(1).border_color(t.border)
      .child(div().id("tpl-back").size(26).flex().items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => { close(); newBotDialog(); }).tooltip("Back to New bot").child(ic("chevron-left", 16, t.muted)))
      .child(div().flex_1().text_size(15).font_semibold().child("Bot templates"))
      .child(button("tpl-blank", "Blank bot", t, () => { close(); newBotDialog(); }))
      .child(div().id("tpl-close").size(26).flex().items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => close()).child(ic("x", 16, t.muted))))
    .child(h_flex().px(16).py(10).flex_none().items_center()
      .child(h_flex().w_full().h(32).px(8).gap(6).items_center().rounded(6).border_1().border_color(t.input).child(ic("search", 14, t.muted)).child(Input.new(tp.search).h_full().flex_1().text_size(12.5))
        .child(div().px(5).rounded(4).border_1().border_color(t.border).text_size(10.5).text_color(t.dim).child("/"))))
    .child(h_flex().flex_1().min_h(0)
      .child(v_flex().flex_1().min_w(0).h_full().overflow_y_scrollbar().px(10).pb(10).gap(2)
        .when(!list.length, (el) => el.child(v_flex().p(12).gap(10).items_start()
          .child(div().text_size(13).text_color(t.muted).child(typed ? `No templates match “${typed}”` : "No templates yet."))
          .when(Boolean(typed), (x) => x.child(h_flex().gap(8).child(button("tpl-blank-for", "Blank bot", t, () => { close(); newBotDialog(); }, true)).child(button("tpl-clear", "Clear search", t, (cx) => { tp.search.set_value(""); cx.notify(); }))))))
        .children(rows)
        // Narrow: the picked template's detail opens under the list instead of beside it.
        .when(narrow && Boolean(cur), (el) => el.child(v_flex().p(12).mt(8).rounded(8).border_1().border_color(t.border).child(detail(cur)))))
      .when(!narrow && Boolean(cur), (el) => el.child(v_flex().w(360).flex_none().h_full().overflow_y_scrollbar().p(18).border_l(1).border_color(t.border).child(detail(cur)))));
}

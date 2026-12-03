// The Snooze until dialog (Orca: BotItemSnoozeDialog.tsx, bot-item-snooze.ts): a list of times, and
// "Custom time ›" for a calendar and a time of day, with a Back step. Opened by nav.js `snoozeDialog`;
// the answer (a time in ms) goes back through `shared("bots.answer")` (dialogs.js `answer`).

import { div } from "gpui-kit";
import { v_flex, h_flex, Popover, CalendarState } from "gpui-base";
import { checking } from "herdr";
import { CLEAR, ic, button, iconButton, two } from "./ui.js";

const MAX = 366 * 86400000, SLOT = 15, MORNING = 540;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const clock = (d) => `${d.getHours() % 12 || 12}:${two(d.getMinutes())} ${d.getHours() < 12 ? "AM" : "PM"}`;

/** A snooze time as its menu shows it: "6:00 PM" today, "Thu 9:00 AM" within six days, else "Nov 30, 9:00 AM". */
export function whenLabel(ms, now = Date.now()) {
  const d = new Date(ms), n = new Date(now);
  if (d.toDateString() === n.toDateString()) return clock(d);
  if (ms - now < 6 * 86400000) return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${clock(d)}`;
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} ${d.getDate()}, ${clock(d)}`;
}
/** The snooze choices: [{ key, label, at }]. After 5 PM, "Later today" becomes "In 3 hours" (on the hour). `week`: with "In a week". */
export function snoozePresets(now = new Date(), week = false) {
  const at = (days, h) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d.getTime(); };
  const later = now.getHours() >= 17
    ? { key: "later", label: "In 3 hours", at: (() => { const d = new Date(now.getTime() + 3 * 3600000); if (d.getMinutes() || d.getSeconds()) d.setHours(d.getHours() + 1, 0, 0, 0); return d.getTime(); })() }
    : { key: "later", label: "Later today", at: at(0, 18) };
  const toMonday = ((8 - now.getDay()) % 7) || 7; // on a Monday: the next one
  return [later, { key: "tomorrow", label: "Tomorrow", at: at(1, 9) }, { key: "monday", label: "Monday", at: at(toMonday, 9) }, ...(week ? [{ key: "week", label: "In a week", at: at(7, 9) }] : [])];
}

const dayKey = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const dayAt = (key, minutes) => { const [y, m, d] = key.split("-").map(Number); return new Date(y, m - 1, d, Math.floor(minutes / 60), minutes % 60, 0, 0).getTime(); };
/** The times of a day that can be chosen: every 15 minutes, after now and within a year. */
export function slotsOn(key, now = Date.now()) {
  const out = [];
  for (let m = 0; m < 1440; m += SLOT) { const at = dayAt(key, m); if (at > now && at <= now + MAX) out.push(m); }
  return out;
}
/** The picked time on a day: a time that has passed rolls forward to the next open slot, or null when the day has none. */
export function slotOn(key, minutes, now = Date.now()) {
  const all = slotsOn(key, now);
  return all.find((m) => m >= minutes) ?? all[all.length - 1] ?? null;
}

export function initSnooze(v) {
  v.step = "presets"; v.timeOpen = false;
  v.minutes = MORNING;
  v.cal = CalendarState.new();
  const tomorrow = new Date(Date.now() + 86400000);
  v.day = dayKey(tomorrow);
  v.cal.set_value(v.day);
  if (!checking() && tomorrow.getMonth() !== new Date().getMonth()) v.cal.next_month();
  v.cal.on("change", (day, cx) => { if (typeof day === "string") v.day = day; cx.notify(); });
}

const rowStyle = (el, t) => el.h(34).px(8).gap(8).flex_none().items_center().rounded(7).cursor_pointer().hover((x) => x.bg(t.hover));

export function renderSnooze(v, t, { frame, head, answer, close, props }) {
  const now = Date.now(), p = props() ?? {};
  if (v.step !== "pick") {
    return frame("bots-snooze", t)
      .child(head("Snooze until", t, p.title))
      .child(v_flex().px(14).pt(6).gap(2).flex_1().min_h(0)
        .children(snoozePresets(new Date(now), true).map((s) => rowStyle(h_flex().id(`snooze-${s.key}`), t)
          .on_click(() => answer(s.at)).child(div().flex_1().child(s.label)).child(div().text_size(12).text_color(t.dim).child(whenLabel(s.at)))))
        .child(div().h(1).my(4).bg(t.border).flex_none())
        .child(rowStyle(h_flex().id("snooze-custom"), t).on_click((_e, cx) => { v.step = "pick"; cx.notify(); })
          .child(ic("calendar", 15, t.muted)).child(div().flex_1().child("Custom time")).child(ic("chevron-right", 15, t.muted)))
        .child(div().px(8).pt(10).text_size(11.5).text_color(t.dim).child("Snoozing hides the item until then. The bot is not told.")))
      .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().justify_end().child(button("snooze-no", "Cancel", t, () => close())));
  }
  // The calendar and the time of day.
  const grid = v.cal.month_days()[0] ?? [], month = v.cal.month() - 1, today = dayKey(new Date(now));
  const first = slotsOn(dayKey(new Date(now)), now).length ? today : dayKey(new Date(now + 86400000)), last = dayKey(new Date(now + MAX));
  const picked = v.day < first ? first : v.day > last ? last : v.day;
  const slot = slotOn(picked, v.minutes, now), until = slot === null ? null : dayAt(picked, slot);
  const list = slotsOn(picked, now);
  const cell = (day) => {
    const inMonth = Number(day.slice(5, 7)) - 1 === month, off = day < first || day > last, on = day === picked;
    return h_flex().id(`snz-d-${day}`).h(30).flex_1().items_center().justify_center().rounded(8).text_size(12.5)
      .bg(on ? t.solid : CLEAR).text_color(on ? t.solid_foreground : off ? t.dim : inMonth ? t.foreground : t.dim).opacity(off ? 0.4 : 1)
      .when(day === today && !on, (el) => el.border_1().border_color(t.input))
      .when(!off, (el) => el.cursor_pointer().when(!on, (x) => x.hover((s) => s.bg(t.hover))).on_click((_e, cx) => { v.day = day; v.cal.set_value(day); cx.notify(); }))
      .child(String(Number(day.slice(8))));
  };
  const timeButton = h_flex().id("snz-time").h(30).w(128).px(10).gap(6).items_center().rounded(7).border_1().border_color(t.input).bg(t.background).cursor_pointer().text_size(12.5)
    .child(div().flex_1().child(slot === null ? "No time" : clock(new Date(dayAt(picked, slot))))).child(ic("chevron-down", 13, t.muted));
  return frame("bots-snooze", t)
    .child(head("Snooze until", t, p.title))
    .child(v_flex().px(20).pt(6).gap(8).flex_1().min_h(0)
      .child(h_flex().h(28).items_center().gap(4)
        .child(div().flex_1().text_size(13).font_semibold().child(`${MONTHS[month]} ${v.cal.year()}`))
        .child(iconButton("snz-prev", "chevron-left", t, (cx) => { v.cal.prev_month(); cx.notify(); }))
        .child(iconButton("snz-next", "chevron-right", t, (cx) => { v.cal.next_month(); cx.notify(); })))
      .child(h_flex().children(["S", "M", "T", "W", "T", "F", "S"].map((d) => h_flex().flex_1().items_center().justify_center().h(22).text_size(11).text_color(t.dim).child(d))))
      .children(grid.map((week) => h_flex().gap(0).children(week.map(cell))))
      .child(h_flex().h(32).items_center().justify_between().gap(8)
        .child(div().text_size(13).child("Time"))
        .child(Popover.new("snz-time-pop").open(v.timeOpen).on_open_change((open, cx) => { v.timeOpen = open; cx.notify(); }).trigger(timeButton)
          .content(v_flex().id("snz-times").w(128).max_h(220).overflow_y_scrollbar().p(4).gap(1).rounded(8).border_1().border_color(t.border).bg(t.popover).text_size(12.5)
            .children(list.map((m) => h_flex().id(`snz-t-${m}`).h(26).px(8).flex_none().items_center().rounded(6).cursor_pointer().bg(m === slot ? t.selected : CLEAR).hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => { v.minutes = m; v.timeOpen = false; cx.notify(); }).child(clock(new Date(dayAt(picked, m))))))))))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(until === null ? "" : whenLabel(until, now)))
      .child(button("snooze-back", "Back", t, (cx) => { v.step = "presets"; v.timeOpen = false; cx.notify(); }))
      .child(button("snooze-yes", "Snooze", t, () => { if (until !== null) answer(until); }, true).when(until === null, (el) => el.opacity(0.45))));
}

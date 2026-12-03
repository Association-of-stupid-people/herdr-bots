// The right panel of a bot's view: its header and tabs, its Home (what needs the owner, its
// items, workers, automations and suggestions) and one item opened. Drawn from the state
// main.js keeps (`v`); everything a control does is one of its methods. Rows are in rows.js,
// the opened item in itemview.js.

import { div } from "gpui-kit";
import { v_flex, h_flex, Popover } from "gpui-base";
import { shared } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import * as R from "./runs.js";
import { describe, next } from "./cron.js";
import { ORANGE, CLEAR, QUICK, ic, picture, iconButton, small, lookOf, spinner } from "./ui.js";
import { whenLabel } from "./dialogs.js";
import { soulTab, memoryTab, settingsTab } from "./files.js";
import { reviewDialog } from "./nav.js";
import { glyph, ghost, sectionHeader, slide, moreRow, itemRow, needRow, suggestionRow, lookSteps, lookedText, workerRow, ROW_H } from "./rows.js";
import { quietLine, approvalOf, needsFold } from "./items.js";
import { itemTab as itemView, deletedItem } from "./itemview.js";

export { glyph };
const SECTIONS = [["needs_you", "Needs you"], ["working", "In progress"], ["waiting", "Waiting"], ["planned", "Planned"],
  ["snoozed", "Snoozed"], ["stale", "Stale"], ["closed", "Closed"]];
/** The sections of Home that start folded. */
export const FOLDED = { planned: true, snoozed: true, stale: true, closed: true };
const closed = (i) => i.status === "done" || i.status === "canceled";
// Where an item belongs on Home: by its status, unless it is snoozed or stale.
export const sectionOf = (i) => (closed(i) ? "closed" : i.snoozed ? "snoozed" : i.stale ? "stale" : i.status);
const PAGE = { open: 5, closed: 50 };
const hhmm = (ms) => { const d = new Date(ms), h = d.getHours(); return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
/** "4:12 PM" today, "yesterday 4:12 PM", else "Oct 29". */
const dayTime = (ms) => {
  const d = new Date(ms), n = new Date(), y = new Date(Date.now() - 86400000);
  if (d.toDateString() === n.toDateString()) return hhmm(ms);
  if (d.toDateString() === y.toDateString()) return `yesterday ${hhmm(ms)}`;
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} ${d.getDate()}`;
};

/** The filter on Home: `{ needs, chats: Set of chat ids }`. */
const filterOf = (v) => v.filter ?? { needs: false, chats: new Set() };
const filtering = (f) => f.needs || f.chats.size > 0;

// ---- Home ----

/** The filter button's menu: "Needs you only" and one line per chat. */
function filterMenu(v, b, t, f) {
  const row = (id, text, on, toggle) => h_flex().id(id).h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer().text_size(12.5).hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { toggle(); cx.notify(); })
    .child(h_flex().size(14).flex_none().items_center().justify_center().when(on, (el) => el.child(ic("check", 13, t.accent)))).child(div().flex_1().min_w(0).truncate().child(text));
  const set = (patch) => { v.filter = { ...f, ...patch }; };
  const chats = S.chatsOf(b);
  return Popover.new("flt-menu").open(Boolean(v.fltOpen)).on_open_change((o, cx) => { v.fltOpen = o; cx.notify(); })
    .trigger(iconButton("flt", "list-filter", t, () => {}, filtering(f) ? t.accent : t.muted).tooltip("Filter items"))
    .content(v_flex().w(220).max_h(300).overflow_y_scrollbar().p(4).gap(1).rounded(8).border_1().border_color(t.border).bg(t.popover)
      .child(row("flt-needs", "Needs you only", f.needs, () => set({ needs: !f.needs })))
      .when(chats.length > 1, (el) => el.child(div().px(8).pt(6).pb(2).text_size(11).text_color(t.dim).child("Chat")))
      .children(chats.length > 1 ? chats.map((c, n) => row(`flt-chat-${n}`, c.title ?? "Home Chat", f.chats.has(c.id), () => { const s = new Set(f.chats); if (s.has(c.id)) s.delete(c.id); else s.add(c.id); set({ chats: s }); })) : []));
}

function homeTab(v, b, t) {
  const all = v.itemsBy[b.slug] ?? [], f = filterOf(v), chatsAll = S.chatsOf(b);
  const items = all.filter((i) => (!f.needs || (i.status === "needs_you" && !i.snoozed)) && (!f.chats.size || f.chats.has(i.chat)));
  const picked = v.picked ?? new Set();
  const liveItems = new Set((v.workers ?? []).filter(W.workerLive).map((w) => w.item).filter(Boolean));
  const digits = String(Math.max(0, ...all.map((i) => i.n))).length;
  const ctx = { picked, liveItems, digits };
  const out = [];
  const clear = (cx) => { v.filter = { needs: false, chats: new Set() }; cx.notify(); };
  // What the bot's agents ask in their terminals: approvals, never folded.
  const asking = v.askers(b).filter((x) => v.asks[x.address] || S.statusAt(x) === "blocked");

  // The filter: its chips and button.
  const chip = (id, text) => h_flex().id(id).h(20).px(7).gap(4).flex_none().items_center().rounded(20).bg(t.selected).text_size(11).cursor_pointer().tooltip("Remove filter")
    .child(div().truncate().max_w(110).child(text)).child(ic("x", 10, t.muted));
  const chips = [];
  if (f.needs) chips.push(chip("flt-chip-needs", "Needs you only").on_click((_e, cx) => { v.filter = { ...f, needs: false }; cx.notify(); }));
  for (const id of f.chats) chips.push(chip(`flt-chip-${id}`, chatsAll.find((c) => c.id === id)?.title ?? "Home Chat").on_click((_e, cx) => { const s = new Set(f.chats); s.delete(id); v.filter = { ...f, chats: s }; cx.notify(); }));
  out.push(h_flex().h(ROW_H).px(8).gap(4).flex_none().items_center().flex_wrap()
    .children(chips).when(chips.length > 1, (el) => el.child(ghost("flt-clear", "Clear filters", t, clear, t.muted)))
    .child(div().flex_1()).child(filterMenu(v, b, t, f)));

  for (const [key, title] of SECTIONS) {
    let list = items.filter((i) => sectionOf(i) === key);
    // Unseen first, then the latest activity; snoozed ones by when they come back.
    list = key === "snoozed" ? [...list].sort((x, y) => x.snoozed - y.snoozed)
      : [...list].sort((x, y) => Number(v.unseen(b, y)) - Number(v.unseen(b, x)) || y.mtime - x.mtime);
    const extra = key === "needs_you" && !f.chats.size ? asking : [];
    if (!list.length && !extra.length) continue;
    const folded = v.foldOf(b, key), fresh = list.filter((i) => v.unseen(b, i)).length;
    const staleBar = key === "stale" ? (v.staleAsk
      ? h_flex().gap(4).child(ghost("stale-keep", "Keep", t, (cx) => { v.staleAsk = false; cx.notify(); }, t.muted)).child(ghost("stale-yes", `Cancel ${list.length}`, t, (cx) => { v.staleAsk = false; v.cancelStale(b, cx); }))
      : ghost("stale-cancel", "Cancel all", t, (cx) => { v.staleAsk = true; cx.notify(); }, t.muted)) : null;
    out.push(sectionHeader(v, b, t, { key, title, list: [...list, ...extra], fresh, actions: staleBar }));
    if (key === "stale" && v.staleAsk && !folded) out.push(div().px(8).pb(4).text_size(11.5).text_color(t.muted)
      .child(`Cancel ${list.length} stale ${list.length === 1 ? "item" : "items"}? Reason sent to the bot: “No activity for ${S.staleDays(b)} days.” Nothing is deleted.`));
    const rows = [];
    if (key === "needs_you") {
      // Approvals first and never folded; the rest five at a time ("Show N more").
      const cards = [];
      for (const x of extra) {
        const perm = v.perms?.[x.address], trust = v.asks[x.address] === "trust", { tool, code } = approvalOf(perm);
        const signIn = /sign ?in|log ?in|authenticat/i.test(String(perm ?? ""));
        const open = (cx) => { if (x.labels?.worker) v.peek(x.address); else { v.narrowPanel = false; v.toBottom = true; cx.notify(); } };
        const who = x.labels?.worker ? `Worker #${x.labels.worker}` : x.labels?.run ? "An automation run" : b.name;
        const yes = (cx) => (trust ? v.answerTrust(x.address, true, cx) : v.act(cx, () => S.answerAt(x.address, true)));
        const no = (cx) => (trust ? v.answerTrust(x.address, false, cx) : v.act(cx, () => S.answerAt(x.address, false)));
        cards.push({ key: `ask-${x.address}`, approval: true, el: needRow(v, t, { id: x.address, kind: signIn ? "sign-in" : "approval", worker: x.labels?.worker ? `#${x.labels.worker}` : null,
          title: trust ? `${who} asks to trust its folder` : signIn ? `${who} stopped: sign in needed` : tool ? `Permission · ${tool}` : `${who} asks for permission`,
          detail: trust ? "Trust this folder" : tool ? `${who} asks to use ${tool}` : "", code, action: { label: "Open", run: open },
          buttons: signIn ? [] : [{ label: "Allow", run: yes }, { label: "Deny", run: no }] }) });
      }
      for (const i of list) cards.push({ key: `item-${i.n}`, approval: false, n: i.n, el: i.asks.length
        ? needRow(v, t, { id: `q${i.n}`, kind: "question", number: i.n, title: i.ask?.question ?? i.title, detail: `${b.name} asks`, action: { label: "Open", run: (cx) => v.openTheItem(i.n, cx) } })
        : itemRow(v, b, t, i, ctx) });
      const fold = needsFold(cards, Boolean(v.more?.needs), null);
      for (const c of fold.ordered) if (fold.visible.has(c.key)) rows.push([c.el, ROW_H]);
      if (fold.hidden) rows.push([moreRow("more-needs", `Show ${fold.hidden} more`, t, (cx) => { v.more = { ...(v.more ?? {}), needs: true }; cx.notify(); }), 24]);
      else if (fold.folds && v.more?.needs) rows.push([moreRow("less-needs", "Show less", t, (cx) => { v.more = { ...(v.more ?? {}), needs: false }; cx.notify(); }), 24]);
    } else {
      const page = v.more?.[key] ?? (key === "closed" ? PAGE.closed : PAGE.open), step = key === "closed" ? PAGE.closed : 20;
      for (const i of list.slice(0, page)) rows.push([itemRow(v, b, t, i, ctx), ROW_H]);
      if (list.length > page) rows.push([moreRow(`more-${key}`, `Show ${Math.min(list.length - page, step)} more`, t, (cx) => { v.more = { ...(v.more ?? {}), [key]: page + step }; cx.notify(); }), 24]);
    }
    const s = slide(v, key, folded, rows);
    if (s) out.push(s);
  }
  if (!items.length && !(asking.length && !f.chats.size)) {
    if (filtering(f) && all.length) out.push(f.needs && !f.chats.size
      ? h_flex().px(8).py(12).gap(8).items_center().child(ic("circle-check", 16, t.muted)).child(v_flex().child(div().text_size(13).font_medium().child("Nothing needs you")).child(div().text_size(12).text_color(t.muted).child(`${b.name} is not waiting on you.`)))
      : v_flex().px(8).py(12).gap(6).child(div().text_size(13).text_color(t.muted).child("No items match these filters.")).child(h_flex().child(ghost("flt-clear-empty", "Clear filters", t, clear))));
    else out.push(v_flex().px(8).py(14).gap(10).items_center().child(div().opacity(0.6).child(picture(lookOf(b), 28)))
      .child(div().text_size(13).font_medium().child("No items yet"))
      .child(div().text_size(12).text_color(t.muted).child(`Items appear here when ${b.name} needs you or takes something on.`)));
  }

  // Its workers: the agents it handed code work to.
  const workers = v.workers ?? [];
  if (workers.length) {
    const folded = v.foldOf(b, "workers"), cap = v.more?.workers ?? 5;
    out.push(sectionHeader(v, b, t, { key: "workers", title: "Workers", list: workers }));
    if (!folded) {
      for (const w of workers.slice(0, cap)) out.push(workerRow(v, b, t, w, { items: all }));
      if (workers.length > cap) out.push(moreRow("more-workers", `Show ${workers.length - cap} more`, t, (cx) => { v.more = { ...(v.more ?? {}), workers: 50 }; cx.notify(); }));
    }
  }

  // Automations: memory upkeep and Look around first, then its schedules, then what it waits for.
  const autos = v.autos ?? [], look = W.lookOf(b), lastRun = (name) => [...(v.runs ?? [])].reverse().find((r) => r.name === name && r.outcome !== "started");
  const ran = (r) => (r ? (r.outcome === "failed" ? "Failed" : r.outcome === "skipped" ? "Skipped" : `Ran ${dayTime(r.at)}`) : "");
  const rows = [];
  if (b.tidy && b.tidy !== "off") rows.push({ key: "tidy", name: "Tidy memory", line: v.running?.[b.slug] === "tidy" ? "Tidying…" : `${b.tidy === "weekly" ? "Once a week" : "Each night"}, after 3 AM${v.tidy?.last ? ` · last ${dayTime(v.tidy.last)}` : ""}`, rank: 2, icon: "archive",
    run: (cx) => v.background(b, "tidy", cx), more: () => (v.tidy?.historyId ? reviewDialog(b.slug) : null) });
  if (look.on) { const due = W.nextLook(b); rows.push({ key: "look", name: "Look around", line: v.running?.[b.slug] === "look" ? "Looking…" : due ? `Next: ${whenLabel(due)}${look.weekdays ? " · weekdays" : ""}` : "Paused", rank: 2, icon: "eye", run: (cx) => v.background(b, "look", cx) }); }
  for (const a of autos) {
    const last = lastRun(a.name), at = a.at ?? (a.enabled && a.valid ? next(a.cron, Date.now()) : null);
    const state = !a.valid ? "invalid" : !a.enabled ? "paused" : last?.outcome === "failed" ? "failed" : "on";
    rows.push({ key: a.file, a, name: a.name, rank: state === "failed" ? 0 : state === "paused" ? 9 : a.at != null ? 5 : 3, at: at ?? Infinity, state,
      line: !a.valid ? "Its time can't be read" : a.at != null ? `Waiting · until ${whenLabel(a.at)}` : `${a.enabled ? (at ? `Next: ${whenLabel(at)} · ` : "") : "Paused · "}${describe(a.cron)}${last ? ` · ${ran(last)}` : ""}`,
      icon: a.at != null ? "alarm" : state === "paused" ? "pause" : "calendar-clock" });
  }
  rows.sort((x, y) => x.rank - y.rank || (x.at ?? 0) - (y.at ?? 0));
  if (rows.length || v.adding) {
    const paused = rows.filter((r) => r.state === "paused").length, cap = v.more?.autos ?? 5;
    out.push(h_flex().h(30).px(8).mt(6).gap(6).flex_none().items_center()
      .child(div().flex_1().text_size(12).font_semibold().text_color(t.muted).child("Automations"))
      .child(iconButton("auto-add", "plus", t, () => v.addAutomation(b)).tooltip("New automation")));
    for (const r of rows.slice(0, cap)) out.push(h_flex().id(`auto-${r.key}`).px(8).py(5).gap(8).flex_none().items_center().rounded(6).hover((s) => s.bg(t.hover))
      .child(ic(r.icon, 14, r.state === "failed" ? t.ansi1 : r.state === "paused" ? t.dim : t.muted))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(13).truncate().text_color(r.state === "paused" ? t.muted : t.foreground).child(r.name))
        .child(div().text_size(11.5).truncate().text_color(r.state === "failed" || r.state === "invalid" ? t.ansi1 : t.dim).child(r.line)))
      .when(Boolean(r.run), (el) => el.child(iconButton(`auto-run-${r.key}`, "play", t, r.run).tooltip(r.key === "look" ? "Look now" : "Tidy now")))
      .when(Boolean(r.more), (el) => el.child(iconButton(`auto-more-${r.key}`, "history", t, r.more).tooltip("Review the last tidy-up")))
      .when(Boolean(r.a), (el) => el
        .child(iconButton(`auto-run-${r.key}`, "play", t, (cx) => v.act(cx, () => R.runAutomation(b, r.a))).tooltip("Run now"))
        .when(r.a?.at == null, (x) => x.child(small(`auto-toggle-${r.key}`, r.a.enabled ? "Pause" : "Resume", t, (cx) => v.act(cx, () => R.saveAutomation(b, { ...r.a, enabled: !r.a.enabled })))))
        .child(iconButton(`auto-del-${r.key}`, "trash", t, (cx) => v.act(cx, () => R.removeAutomation(b, r.a))).tooltip(r.a?.at != null ? "Cancel this wait" : "Delete"))));
    if (rows.length > cap) out.push(h_flex().id("more-autos").h(26).pl(30).flex_none().items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { v.more = { ...(v.more ?? {}), autos: 100 }; cx.notify(); }).child(`All ${rows.length} automations${paused ? ` · ${paused} paused` : ""}`));
  }

  // Suggestions from Look around. Hidden while there are none and it isn't looking.
  const open = (v.sugg?.list ?? []).filter((s) => s.state === "open");
  const looking = v.running?.[b.slug] === "look";
  if (open.length || looking) {
    const fresh = open.filter((s) => !s.seen).length, folded = v.foldOf(b, "suggestions");
    out.push(sectionHeader(v, b, t, { key: "suggestions", title: "Suggestions", list: open, fresh,
      summary: !folded ? (open.length ? (fresh ? `${open.length} · ${fresh} new` : String(open.length)) : null) : null,
      tail: !looking && v.sugg?.looked ? div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(lookedText(v.sugg.looked)) : null,
      live: looking ? spinner(12, t.working) : null,
      actions: iconButton("sugg-look", "refresh-cw", t, (cx) => (b.paused ? v.tell("Turn the bot on to look around.", cx) : v.background(b, "look", cx))).tooltip("Look now") }));
    if (!folded) {
      const steps = lookSteps(t, v.lookSteps, looking);
      if (steps) out.push(steps);
      else if (looking) out.push(div().px(8).pb(4).text_size(12).text_color(t.dim).child("Looking…"));
      for (const s of open) out.push(suggestionRow(v, b, t, s));
    }
  }
  const n = picked.size;
  return v_flex().flex_1().min_h(0)
    .child(v_flex().id("home-rows").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(10).gap(1)
      .on_key_down((e, cx) => { if (e.key === "escape" && picked.size) { v.clearPicks(); cx.notify(); } })
      .children(out))
    // What is picked, and where to move it: one message to the bot for all of them. It rises into place.
    .child(h_flex().id("picks").relative().flex_none().justify_center().overflow_hidden().h(n ? 42 : 0).top(n ? 0 : 6).opacity(n ? 1 : 0)
      .transition("height", QUICK).transition("opacity", QUICK).transition("top", QUICK)
      .when(n > 0, (el) => el.child(h_flex().h(34).pl(12).pr(6).gap(8).items_center().rounded(34).border_1().border_color(t.border).bg(t.popover)
        .child(div().text_size(12.5).child(`${n} selected`))
        .child(h_flex().id("picks-move").h(24).px(8).gap(4).items_center().rounded(7).cursor_pointer().bg(t.selected).text_size(12).on_click(() => v.itemMenu(b, all.filter((i) => picked.has(i.n)), "move"))
          .child("Move to").child(ic("chevron-down", 12, t.muted)))
        .child(iconButton("picks-clear", "x", t, (cx) => { v.clearPicks(); cx.notify(); }).tooltip("Clear selection")))));
}

// ---- one item, opened (itemview.js); the item is gone: "This item was deleted." ----

export function itemTab(v, b, i, t, wide) { return itemView(v, b, i, t, wide); }

// ---- the panel: its tabs, the bot's header, then Home, an item, Soul, Memory or Settings ----

export function side(v, b, t, wide) {
  const st = S.overall(b), n = v.needs(b), item = v.openItem;
  const due = (v.autos ?? []).filter((a) => a.enabled && a.valid).map((a) => [a.at ?? next(a.cron, Date.now()), a.name]).filter((x) => x[0]).sort((x, y) => x[0] - y[0])[0];
  const limit = (shared("bots.limit") ?? {})[b.slug];
  const run = v.running?.[b.slug], doing = run === "look" ? "Look around" : run === "tidy" ? "Tidy memory" : typeof run === "string" ? run : null;
  const quiet = quietLine({ running: doing ?? (st === "working" || st === "starting" ? b.name : null), next: due ? { at: due[0], name: due[1] } : null });
  const line = !wide && quiet.short ? quiet.short : quiet.text;
  const under = b.paused ? "Paused" : n ? (n === 1 ? "1 needs you" : `${n} need you`) : limit ? (limit.reset ? `Hit its usage limit · continues ${whenLabel(limit.reset)}` : "Hit its usage limit") : line;
  const dot = b.paused ? t.dim : n ? ORANGE : st === "working" || st === "starting" ? t.working : t.ansi2;
  const tabPill = (key, text, icon, badge) => h_flex().id(`side-${key}`).h(28).px(text ? 10 : 7).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
    .bg(v.side === key ? t.selected : CLEAR).text_color(v.side === key ? t.foreground : t.muted)
    .text_size(12.5).font_medium().hover((s) => s.bg(v.side === key ? t.selected : t.hover))
    .on_click((_e, cx) => v.tab(key, cx)).child(ic(icon, 14, v.side === key ? t.foreground : t.muted))
    .when(Boolean(text), (el) => el.child(text))
    .when(Boolean(badge), (el) => el.child(h_flex().h(15).px(5).items_center().rounded(15).bg(ORANGE).text_color("#ffffff").text_size(10).font_semibold().child(String(badge))));
  return v_flex().h_full().flex_none().bg(t.chrome).when(wide, (el) => el.w(340).border_l(1).border_color(t.border)).when(!wide, (el) => el.flex_1().min_w(0))
    .child(h_flex().h(42).px(8).gap(2).flex_none().items_center().border_b(1).border_color(t.border)
      .child(tabPill("home", "Home", "house", n)).child(tabPill("soul", "Soul", "user-round")).child(tabPill("memory", "Memory", "book-open"))
      .child(div().flex_1()).child(tabPill("settings", "", "settings")))
    .child(h_flex().px(14).pt(12).pb(8).gap(10).flex_none().items_center()
      // Its picture opens the picker; the dot says how it is.
      .child(div().id("head-face").relative().flex_none().cursor_pointer().on_click((_e, cx) => { v.picking = true; v.tab("settings", cx); }).child(v.avatar(b, t, 36, t.chrome))
        .child(div().absolute().right(-1).bottom(-1).size(10).rounded(10).border_2().border_color(t.chrome).bg(dot)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(14).font_semibold().truncate().child(b.name))
        .child(div().text_size(12).text_color(n ? t.foreground : t.muted).truncate().child(under)))
      .child(iconButton("head-more", "ellipsis", t, () => v.headMenu(b))))
    .child(v_flex().id("side-body").relative().flex_1().min_h(0).left(v.swapped ? 0 : 10).opacity(v.swapped ? 1 : 0)
      .transition("opacity", v.swapped ? QUICK : 1).transition("left", v.swapped ? QUICK : 1)
      .child(v.side === "settings" ? settingsTab(v, b, t) : v.side === "soul" ? soulTab(v, b, t) : v.side === "memory" ? memoryTab(v, b, t)
        : v.item != null ? (item ? itemTab(v, b, item, t, wide) : (v.itemsLoaded?.[b.slug] ? deletedItem(v, b, t) : homeTab(v, b, t))) : homeTab(v, b, t)));
}

// The right panel of a bot's view: its header and tabs, its Home (what needs the owner, its
// items, workers, automations and suggestions) and one item opened. Drawn from the state
// main.js keeps (`v`); everything a control does is one of its methods.

import { div } from "gpui-kit";
import { v_flex, h_flex, Input, Textarea, TextView } from "gpui-base";
import { exec } from "./win.js";
import { shared, home } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import * as R from "./runs.js";
import { describe, next } from "./cron.js";
import { ORANGE, CLEAR, QUICK, clip, ago, ic, picture, button, iconButton, small, lookOf, spinner, guard, openPath, awaited } from "./ui.js";
import { whenLabel } from "./dialogs.js";
import { matchOf } from "./side.js";
import { soulTab, memoryTab, settingsTab } from "./files.js";
import { reviewDialog } from "./nav.js";

const SECTIONS = [["needs_you", "Needs you"], ["working", "In progress"], ["waiting", "Waiting"], ["planned", "Planned"],
  ["snoozed", "Snoozed"], ["stale", "Stale"], ["closed", "Closed"]];
/** The sections of Home that start folded. */
export const FOLDED = { planned: true, snoozed: true, stale: true, closed: true };
const WORKER_NAME = { requested: "Starting", starting: "Starting", running: "Working", asked: "Asked a question", finished: "Finished", failed: "Failed", stopped: "Stopped", ended: "Ended", stop: "Stopping" };
const closed = (i) => i.status === "done" || i.status === "canceled";
// What a blocked terminal waits for (main.js `asksWhat`), in the words of its line.
const waitsFor = (v, a) => (v.asks[a] === "trust" ? "asks to trust its folder" : v.asksWhat?.[a]?.question ? "has a question" : v.asksWhat?.[a]?.plan ? "has a plan" : "asks for permission");
// Where an item belongs on Home: by its status, unless it is snoozed or stale.
export const sectionOf = (i) => (closed(i) ? "closed" : i.snoozed ? "snoozed" : i.stale ? "stale" : i.status);
const PAGE = { open: 5, needs: 20, closed: 50 };
const hhmm = (ms) => { const d = new Date(ms), h = d.getHours(); return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
/** "Looked 4:12 PM" today, "yesterday 4:12 PM", else "Oct 29". */
const dayTime = (ms) => {
  const d = new Date(ms), n = new Date(), y = new Date(Date.now() - 86400000);
  if (d.toDateString() === n.toDateString()) return hhmm(ms);
  if (d.toDateString() === y.toDateString()) return `yesterday ${hhmm(ms)}`;
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} ${d.getDate()}`;
};

/** An item's status mark, in a 14 px box: a dashed ring for planned, a ring (or spinner) in progress, a half-filled ring waiting, a dot for needs-you. */
export function glyph(i, t, live) {
  const status = typeof i === "string" ? i : i.status;
  const ring = (color) => div().size(10).rounded(10).border(2).border_color(color);
  const box = (el) => h_flex().size(14).flex_none().items_center().justify_center().child(el);
  if (status === "needs_you") return box(div().size(9).rounded(9).bg(typeof i !== "string" && i.stale ? t.dim : ORANGE));
  if (status === "working") return live ? box(spinner(11, t.working)) : box(ring(t.working));
  if (status === "waiting") return box(div().size(10).rounded(10).border(2).border_color(t.muted).overflow_hidden().child(div().mt(3).h(5).w(8).bg(t.muted)));
  if (status === "done") return box(ic("check", 12, t.done ?? t.ansi2));
  if (status === "canceled") return box(ic("circle-slash", 12, t.dim));
  return box(ic("circle-dashed", 12, t.dim));
}

// A link on an item, as its chip names it: a pull request or issue by number, a page by its host, a file by its name.
function linkName(link) {
  const gh = /github\.com\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)/.exec(link);
  if (gh) return [`${gh[2] === "pull" ? "PR" : "Issue"} #${gh[3]}`, gh[2] === "pull" ? "git-branch" : "circle"];
  const url = /^https?:\/\/([^/?#]+)/.exec(link);
  if (url) return [url[1].replace(/^www\./, ""), "link"];
  return [link.split(/[\\/]/).pop() || link, "file-text"];
}
const peekOr = (v, b, w) => () => { const x = W.workerTerm(b, w.n); if (x) v.peek(x.address); else if (w.folder) openPath(w.folder); };
// What a link on an item opens: an address or a full path as it is, anything else inside the bot's folder.
export const linkTarget = (b, l) => (/^([a-z][a-z0-9+.-]+:|\/|\\\\|[A-Za-z]:[\\/])/i.test(l) ? l : l.startsWith("~/") ? `${home()}${l.slice(1)}` : `${b.home}/${l}`);
async function stopWorker(address) {
  const r = await exec("hc", ["kill", address]);
  if (r.code !== 0) throw new Error(`Couldn't stop the worker: ${(r.stderr || r.stdout).trim() || "hc kill failed"}`);
}

// ---- Home ----

function homeTab(v, b, t) {
  const read = v.itemsBy[b.slug] !== undefined; // until then "no items" is not said
  const all = v.itemsBy[b.slug] ?? [];
  // A search looks at every item's title and number, in all sections, folded or not.
  const q = v.searchingItems ? v.itemQuery.value().trim() : "";
  const found = q ? all.filter((i) => matchOf(i.title, q) || matchOf(`#${i.n}`, q)) : all;
  const items = v.filterNeeds ? found.filter((i) => i.status === "needs_you" && !i.snoozed) : found;
  const matches = [];
  const picked = v.picked ?? new Set();
  const liveItems = new Set((v.workers ?? []).filter(W.workerLive).map((w) => w.item).filter(Boolean));
  const out = [];
  // A section that can't be drawn says so; the others stay.
  const broken = (what, e) => out.push(div().px(8).py(6).flex_none().text_size(12).text_color(t.ansi1).child(`Couldn’t draw ${what}: ${e?.message ?? e}`));
  const header = (key, title, list, extra) => h_flex().id(`sec-${key}`).h(30).px(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { v.setFold(b, key, !v.foldOf(b, key), cx); cx.notify(); })
    .child(ic(v.foldOf(b, key) ? "chevron-right" : "chevron-down", 12, t.dim))
    .child(div().text_size(12).font_semibold().text_color(t.muted).child(title))
    .when(v.foldOf(b, key) && list.length > 0, (el) => {
      const fresh = list.filter((i) => v.unseen(b, i)).length;
      return el.child(div().text_size(11).text_color(fresh ? t.foreground : t.dim).child(fresh ? `${list.length} · ${fresh} new` : String(list.length)));
    })
    .child(div().flex_1())
    .when(Boolean(extra), (el) => el.child(extra));
  const itemRow = (i) => {
    const on = picked.has(i.n), hover = v.hoverItem === i.n, any = picked.size > 0, open = !closed(i);
    const fresh = v.unseen(b, i);
    const mark = (hover || any || on) && !(i.status === "needs_you" && i.asks.length)
      ? h_flex().id(`pick-${i.n}`).size(14).flex_none().items_center().justify_center().rounded(4).border_1().border_color(on ? t.accent : t.input).bg(on ? t.accent : CLEAR)
        .tooltip(`Select ${i.title}`).on_click((e, cx) => { v.pickItem(b, i, e, cx); })
        .when(on, (el) => el.child(ic("check", 10, "#ffffff")))
      : glyph(i, t, liveItems.has(i.n));
    const keyed = Boolean(q) && matches.push(i.n) - 1 === v.itemAt;
    const line = h_flex().id(`item-${i.n}`).h(32).px(8).gap(8).flex_none().items_center().rounded(6).cursor_pointer().bg(on || keyed ? t.selected : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
      .on_mouse_down("right", () => v.itemMenu(b, [i], "move"))
      .on_hover((inside, cx) => { if (inside) v.hoverItem = i.n; else if (v.hoverItem === i.n) v.hoverItem = null; cx.notify(); })
      .on_click((e, cx) => { if (e?.modifiers?.shift || any) v.pickItem(b, i, e, cx); else v.openTheItem(i.n, cx); })
      .child(mark)
      .child(div().flex_none().text_size(12).text_color(t.dim).child(`#${i.n}`))
      .child(div().flex_1().min_w(0).truncate().text_size(13).when(fresh, (x) => x.font_semibold()).text_color(closed(i) ? t.muted : t.foreground).child(i.title))
      .when(fresh && !hover, (el) => el.child(div().size(6).rounded(6).flex_none().bg(t.accent)))
      .when(hover && open && !any, (el) => el
        .child(iconButton(`item-done-${i.n}`, "check", t, (cx) => v.moveItems(b, [i], "done", cx)).tooltip("Done"))
        .child(iconButton(`item-snz-${i.n}`, "clock", t, () => v.itemMenu(b, [i], "snooze")).tooltip("Snooze"))
        .child(iconButton(`item-cancel-${i.n}`, "x", t, (cx) => v.moveItems(b, [i], "canceled", cx)).tooltip("Cancel")))
      .when(!(hover && open && !any), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim)
        .child(i.snoozed ? `until ${whenLabel(i.snoozed)}` : i.mtime ? ago(i.mtime) : "")));
    // Resting the pointer on an open item says what it asks (and the answers offered), or what it waits on.
    const about = i.ask ? `${i.ask.question}${i.ask.options.length ? `\n${i.ask.options.map((o) => `· ${o.label}`).join("\n")}` : ""}` : i.status === "waiting" && i.waiting_on ? `Waiting on: ${i.waiting_on}` : "";
    return about && !any ? line.tooltip(about) : line;
  };
  // What the bot's agents ask in their terminals comes first: the chat shows the question and its buttons.
  const asking = q ? [] : v.askers(b).filter((x) => v.asks[x.address] || S.statusAt(x) === "blocked");
  const filterChip = v.filterNeeds ? h_flex().id("flt-chip").h(20).px(7).gap(4).flex_none().items_center().rounded(20).bg(t.selected).text_size(11).cursor_pointer()
    .on_click((_e, cx) => { v.filterNeeds = false; cx.notify(); }).child("Needs you only").child(ic("x", 10, t.muted)) : null;
  out.push(h_flex().h(26).px(8).gap(6).flex_none().items_center()
    .child(div().flex_1().text_size(11).font_semibold().text_color(t.dim).child("ITEMS"))
    .when(Boolean(filterChip), (el) => el.child(filterChip))
    .child(iconButton("items-search", "search", t, (cx) => v.toggleItemSearch(cx), v.searchingItems ? t.accent : t.muted).tooltip("Search items"))
    .child(iconButton("flt", "filter", t, (cx) => { v.filterNeeds = !v.filterNeeds; cx.notify(); }, v.filterNeeds ? t.accent : t.muted).tooltip("Filter items")));
  if (v.searchingItems) out.push(h_flex().id("items-searchbox").mx(8).mb(4).h(28).pl(8).pr(4).gap(4).flex_none().items_center().rounded(7).border_1().border_color(t.input)
    .on_key_down((e, cx) => v.itemSearchKey(e, cx))
    .child(Input.new(v.itemQuery).h_full().flex_1().text_size(12))
    .child(iconButton("items-search-close", "x", t, (cx) => v.toggleItemSearch(cx))));
  for (const [key, title] of SECTIONS) {
    try {
    let list = items.filter((i) => sectionOf(i) === key);
    // Unseen first, then the latest activity; snoozed ones by when they come back.
    list = key === "snoozed" ? [...list].sort((x, y) => x.snoozed - y.snoozed)
      : [...list].sort((x, y) => Number(v.unseen(b, y)) - Number(v.unseen(b, x)) || y.mtime - x.mtime);
    const extra = key === "needs_you" ? asking : [];
    if (!list.length && !extra.length) continue;
    out.push(header(key, title, list, key === "stale" && !q && !v.foldOf(b, key) ? (v.staleAsk
      ? h_flex().gap(6).child(small("stale-keep", "Keep", t, (cx) => { v.staleAsk = false; cx.notify(); })).child(small("stale-yes", `Cancel ${list.length}`, t, (cx) => { v.staleAsk = false; v.cancelStale(b, cx, list); }))
      : small("stale-cancel", "Cancel all", t, (cx) => { v.staleAsk = true; cx.notify(); })) : null));
    // The section's rows slide open and shut: they stay drawn until they have slid away.
    const folded = !q && v.foldOf(b, key), moving = Date.now() - (v.movedAt?.[key] ?? 0) < 190;
    if (folded && !moving) continue;
    const inner = [];
    let tall = 0;
    for (const x of extra) {
      inner.push(h_flex().id(`ask-${x.address}`).h(32).px(8).gap(8).flex_none().items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { v.narrowPanel = false; v.toEnd(); cx.notify(); })
        .child(glyph("needs_you", t))
        .child(div().flex_1().min_w(0).truncate().text_size(13)
          .child(`${x.labels?.worker ? `Worker #${x.labels.worker}` : x.labels?.run ? "An automation run" : b.name} ${waitsFor(v, x.address)} (see the chat)`)));
      tall += 33;
    }
    // Needs you twenty at a time, Closed fifty, the others five.
    const page = v.more?.[key] ?? (q ? PAGE.closed : key === "needs_you" ? PAGE.needs : key === "closed" ? PAGE.closed : PAGE.open);
    for (const i of list.slice(0, page)) { inner.push(itemRow(i)); tall += 33; }
    if (list.length > page) {
      inner.push(h_flex().id(`more-${key}`).h(26).pl(30).flex_none().items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { v.more = { ...(v.more ?? {}), [key]: page + (key === "closed" ? PAGE.closed : 20) }; cx.notify(); }).child(`Show ${Math.min(list.length - page, key === "closed" ? PAGE.closed : 20)} more`));
      tall += 27;
    }
    if (key === "stale" && v.staleAsk && !q && !folded) out.push(div().px(8).pb(4).text_size(11.5).text_color(t.muted)
      .child(`Cancel ${list.length} stale ${list.length === 1 ? "item" : "items"}? Reason sent to the bot: “No activity for ${S.staleDays(b)} days.” Nothing is deleted.`));
    out.push(v_flex().id(`sec-rows-${key}`).flex_none().overflow_hidden().gap(1).h(folded ? 0 : tall).transition("height", QUICK).children(inner));
    } catch (e) { broken(`“${title}”`, e); }
  }
  v.matches = matches;
  // A folder that can't be listed is said so: what it held before may still be shown, and nothing is called empty.
  const shut = (folder) => S.cantList(`${b.home}/${folder}`);
  const cant = (folder, what) => div().id(`cant-list-${folder}`).px(8).py(6).flex_none().text_size(12).text_color(t.ansi1).child(`Couldn't read the ${what}: ${b.home}/${folder} can't be listed.`);
  if (shut("items")) out.push(cant("items", "items"));
  if (shut("workers") && !q) out.push(cant("workers", "workers"));
  if (!read) out.push(awaited(t, v.botErrors?.[b.slug]));
  if (read && q && !items.length) out.push(div().px(8).py(8).flex_none().text_size(12.5).text_color(t.dim).child("No matching items."));
  if (read && !q && !items.length && !asking.length && !shut("items")) out.push(h_flex().px(8).py(10).gap(8).items_center()
    .child(div().opacity(0.6).child(picture(lookOf(b), 22)))
    .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.muted).child(v.filterNeeds ? (all.length ? "Nothing needs you." : "No items match.") : `Items appear here when ${b.name} needs you or takes something on.`)));

  // A search shows items only.
  if (!q) {
  // Its workers: the agents it handed code work to.
  try {
  const workers = v.workers ?? [];
  if (workers.length) {
    out.push(header("workers", "Workers", workers));
    if (!v.foldOf(b, "workers")) for (const w of workers.slice(0, v.more?.workers ?? 5)) {
      const term = W.workerTerm(b, w.n), live = Boolean(term);
      const asks = live && (v.asks[term.address] || S.statusAt(term) === "blocked");
      out.push(h_flex().id(`worker-${w.n}`).px(8).py(5).gap(8).flex_none().items_start().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(peekOr(v, b, w))
        .child(div().pt(2).child(asks ? glyph("needs_you", t) : w.status === "asked" ? glyph("needs_you", t) : w.status === "running" ? glyph("working", t, true) : w.status === "finished" ? glyph("done", t) : w.status === "failed" ? glyph("canceled", t) : glyph("planned", t)))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(6).child(div().flex_none().text_size(12).text_color(t.dim).child(`#${w.n}`)).child(div().flex_1().min_w(0).truncate().text_size(13).child(w.title)))
          .child(div().text_size(11.5).text_color(t.dim).truncate().child([WORKER_NAME[w.status] ?? w.status, w.pr?.line || w.branch, w.error].filter(Boolean).join(" · "))))
        .when(live, (el) => el.child(iconButton(`worker-stop-${w.n}`, "square", t, (cx) => v.act(cx, () => stopWorker(term.address), `stop-${term.address}`)).tooltip("Stop this worker"))));
    }
    if (!v.foldOf(b, "workers") && workers.length > (v.more?.workers ?? 5)) out.push(h_flex().id("more-workers").h(26).pl(30).flex_none().items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { v.more = { ...(v.more ?? {}), workers: 50 }; cx.notify(); }).child(`Show ${workers.length - (v.more?.workers ?? 5)} more`));
  }

  } catch (e) { broken("the workers", e); }

  // Automations: memory upkeep and Look around first, then its schedules, then what it waits for.
  try {
  const autos = v.autos ?? [], look = W.lookOf(b), lastRun = (name) => [...(v.runs ?? [])].reverse().find((r) => r.name === name && r.outcome !== "started");
  const ran = (r) => (r ? (r.outcome === "failed" ? "Failed" : r.outcome === "skipped" ? "Skipped" : `Ran ${dayTime(r.at)}`) : "");
  const rows = [];
  if (b.tidy && b.tidy !== "off") rows.push({ key: "tidy", name: "Tidy memory", line: v.running?.[b.slug] === "tidy" ? "Tidying…" : `${b.tidy === "weekly" ? "Once a week" : "Each night"}, after ${W.tidyAtLabel?.(b) ?? "3 AM"}${v.tidy?.last ? ` · last ${dayTime(v.tidy.last)}` : ""}`, rank: 2, icon: "archive",
    run: (cx) => v.background(b, "tidy", cx), more: () => (v.tidy?.historyId ? reviewDialog(b.slug) : null) });
  if (W.LOOK_AROUND && look.on) { const due = W.nextLook(b); rows.push({ key: "look", name: "Look around", line: v.running?.[b.slug] === "look" ? "Looking…" : due ? `Next: ${whenLabel(due)}${look.weekdays ? " · weekdays" : ""}` : "Paused", rank: 2, icon: "eye", run: (cx) => v.background(b, "look", cx) }); }
  for (const a of autos) {
    const last = lastRun(a.name), at = a.at ?? (a.enabled && a.valid ? next(a.cron, Date.now()) : null);
    const state = !a.valid ? "invalid" : !a.enabled ? "paused" : last?.outcome === "failed" ? "failed" : "on";
    rows.push({ key: a.file, a, name: a.name, rank: state === "failed" ? 0 : state === "paused" ? 9 : a.at != null ? 5 : 3, at: at ?? Infinity, state,
      line: !a.valid ? "Its time can't be read" : a.at != null ? `Waiting · until ${whenLabel(a.at)}` : `${a.enabled ? (at ? `Next: ${whenLabel(at)} · ` : "") : "Paused · "}${describe(a.cron)}${last ? ` · ${ran(last)}` : ""}`,
      icon: a.at != null ? "alarm" : state === "paused" ? "pause" : "calendar-clock" });
  }
  rows.sort((x, y) => x.rank - y.rank || (x.at ?? 0) - (y.at ?? 0));
  if (shut("automations")) out.push(cant("automations", "automations"));
  if (rows.length || v.adding) {
    const paused = rows.filter((r) => r.state === "paused").length, cap = v.more?.autos ?? 5;
    out.push(h_flex().h(30).px(8).mt(6).gap(6).flex_none().items_center()
      .child(div().flex_1().text_size(12).font_semibold().text_color(t.muted).child("Automations"))
      .child(iconButton("auto-add", "plus", t, (cx) => v.addAutomation(b, cx)).tooltip("New automation")));
    for (const r of rows.slice(0, cap)) out.push(h_flex().id(`auto-${r.key}`).px(8).py(5).gap(8).flex_none().items_center().rounded(6).hover((s) => s.bg(t.hover))
      .child(ic(r.icon, 14, r.state === "failed" ? t.ansi1 : r.state === "paused" ? t.dim : t.muted))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(13).truncate().text_color(r.state === "paused" ? t.muted : t.foreground).child(r.name))
        .child(div().text_size(11.5).truncate().text_color(r.state === "failed" || r.state === "invalid" ? t.ansi1 : t.dim).child(r.line)))
      .when(Boolean(r.run), (el) => el.child(iconButton(`auto-run-${r.key}`, "play", t, r.run).tooltip(r.key === "look" ? "Look now" : "Tidy now")))
      .when(Boolean(r.more), (el) => el.child(iconButton(`auto-more-${r.key}`, "history", t, r.more).tooltip("Review the last tidy-up")))
      .when(Boolean(r.a), (el) => el
        .child(iconButton(`auto-run-${r.key}`, "play", t, (cx) => v.act(cx, () => R.runAutomation(b, r.a), `run-${r.key}`)).tooltip("Run now"))
        .when(r.a?.at == null, (x) => x.child(small(`auto-toggle-${r.key}`, r.a.enabled ? "Pause" : "Resume", t, (cx) => v.act(cx, () => R.saveAutomation(b, { ...r.a, enabled: !r.a.enabled })))))
        .child(iconButton(`auto-del-${r.key}`, "trash", t, (cx) => v.act(cx, () => R.removeAutomation(b, r.a))).tooltip(r.a?.at != null ? "Cancel this wait" : "Delete"))));
    if (rows.length > cap) out.push(h_flex().id("more-autos").h(26).pl(30).flex_none().items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { v.more = { ...(v.more ?? {}), autos: 100 }; cx.notify(); }).child(`All ${rows.length} automations${paused ? ` · ${paused} paused` : ""}`));
  }

  } catch (e) { broken("the automations", e); }

  // Suggestions from Look around. Hidden while there are none and it isn't looking.
  try {
  const open = (v.sugg?.list ?? []).filter((s) => s.state === "open");
  const looking = v.running?.[b.slug] === "look";
  if (open.length || (W.LOOK_AROUND && (looking || v.sugg?.looked))) {
    const fresh = open.filter((s) => !s.seen).length;
    out.push(h_flex().h(30).px(8).mt(6).gap(6).flex_none().items_center()
      .child(div().text_size(12).font_semibold().text_color(t.muted).child("Suggestions"))
      .when(fresh > 0, (el) => el.child(div().text_size(11).text_color(t.foreground).child(`${open.length} · ${fresh} new`)))
      .child(div().flex_1().text_size(11).text_color(t.dim).truncate().child(!W.LOOK_AROUND ? "" : looking ? "Looking…" : v.sugg?.looked ? `Looked ${dayTime(v.sugg.looked)}` : ""))
      .when(W.LOOK_AROUND, (el) => el.child(looking ? spinner(12, t.working)
        : iconButton("sugg-look", "refresh-cw", t, (cx) => (b.paused ? v.tell("Turn the bot on to look around.", cx) : v.background(b, "look", cx))).tooltip("Look now"))));
    if (W.LOOK_AROUND && !open.length && !looking) out.push(div().px(8).pb(4).text_size(12).text_color(t.dim).child(v.sugg?.lastFailure ? `The last look didn't finish: ${v.sugg.lastFailure}` : "Nothing to suggest now."));
    for (const s of open) out.push(v_flex().id(`sg-${s.id}`).px(8).py(6).gap(4).flex_none().rounded(6).hover((x) => x.bg(t.hover))
      .child(h_flex().gap(8).items_start().child(div().pt(2).child(ic("lightbulb", 14, t.muted)))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(6).items_center().child(div().flex_1().min_w(0).text_size(13).child(s.title)).when(!s.seen, (el) => el.child(div().size(6).rounded(6).flex_none().bg(t.accent))))
          .when(Boolean(s.why), (el) => el.child(div().text_size(12).text_color(t.muted).child(s.why)))))
      .child(h_flex().pl(22).gap(6)
        .child(small(`sg-start-${s.id}`, "Start", t, (cx) => v.startSuggestion(b, s, cx)))
        .child(small(`sg-no-${s.id}`, "Dismiss", t, (cx) => v.act(cx, () => W.resolveSuggestion(b, s.id, false), `sg-${s.id}`)))));
  }
  } catch (e) { broken("the suggestions", e); }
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

// ---- an item's questions ----

// One question: its options whole (they wrap), the recommended one first marked. Among several, an
// answered or skipped one folds to a line that undoes it, and one taking several picks stays open.
function questionLine(v, b, i, t, q, at, { key, held, several, typing, multi }) {
  const filled = q.question in held, id = several ? `${at}-` : "", value = held[q.question];
  // Picks are held as a list (a label may itself hold ", "); a typed answer is words, and folds, or nothing would show it.
  if (several && filled && !(q.multi && Array.isArray(value))) return h_flex().id(`held-${at}`).gap(6).items_start().rounded(6).px(4).py(2).cursor_pointer().hover((s) => s.bg(t.hover))
    .tooltip("Change").on_click((_e, cx) => { v.unhold(key, q.question); cx.notify(); })
    .child(div().pt(2).flex_none().child(ic(value == null ? "circle-slash" : "check", 12, t.muted)))
    .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.muted).child(`${q.question} → ${value ?? "Skipped"}`));
  const picked = several ? new Set(Array.isArray(value) ? value : []) : multi;
  const aim = () => { v.aims[key] = { question: q.question }; v.reply.focus(); };
  const press = (o) => (e, cx) => {
    if (e?.modifiers?.alt || e?.modifiers?.shift) { v.reply.set_value(o.label); aim(); cx.notify(); return; }
    if (q.multi) {
      const set = new Set(picked); if (set.has(o.label)) set.delete(o.label); else set.add(o.label);
      if (several) v.pickSeveral(b, i, q.question, [...set]); else v.multi = { ...(v.multi ?? {}), [key]: set };
      cx.notify();
    } else v.fill(b, i, q.question, o.label, cx);
  };
  return v_flex().gap(8)
    .when(Boolean(q.context) && !v.hideAsk, (x) => x.child(div().text_size(12.5).text_color(t.muted).child(TextView.markdown(`ask-ctx-${i.n}-${at}`, q.context).selectable())))
    .child(h_flex().gap(8).items_start().child(div().mt(5).size(8).rounded(8).flex_none().bg(ORANGE)).child(div().flex_1().min_w(0).text_size(13.5).font_medium().child(q.question))
      .when(several, (x) => x.child(div().id(`ask-skip-${at}`).flex_none().px(4).text_size(11.5).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => v.fill(b, i, q.question, null, cx)).child("Skip"))))
    .when(q.options.length > 0, (x) => x.child(h_flex().flex_wrap().gap(6).children(q.options.map((o, n) => {
      const best = q.recommended === n, on = picked.has(o.label), col = o.label.length > 28 || Boolean(o.detail);
      return v_flex().id(`opt-${id}${n}`).px(12).py(col ? 7 : 6).gap(2).rounded(col ? 10 : 18).cursor_pointer().when(col, (y) => y.w_full())
        .border_1().border_color(on ? t.accent : best ? t.solid : t.input).bg(best && !q.multi ? t.solid : on ? t.selected : CLEAR)
        .text_size(13).text_color(best && !q.multi ? t.solid_foreground : t.foreground).hover((s) => s.opacity(0.85))
        // A quick reply answers its question; with Alt or Shift its words go to the box instead.
        .on_click(press(o))
        .child(h_flex().gap(6).items_start().when(q.multi, (y) => y.child(div().pt(2).flex_none().child(ic(on ? "check" : "circle", 12, on ? t.accent : t.dim))))
          .child(div().min_w(0).when(col, (y) => y.flex_1()).child(o.label))
          .when(best, (y) => y.child(div().flex_none().text_size(11).opacity(0.8).child("★ Recommended"))))
        .when(Boolean(o.detail), (y) => y.child(div().text_size(12).opacity(0.75).child(o.detail)));
    }))))
    .child(h_flex().gap(8)
      .when(!several && q.multi && multi.size > 0, (x) => x.child(button("ask-multi-send", `Answer with ${multi.size}`, t, (cx) => { const text = [...multi].join(", "); v.multi = { ...(v.multi ?? {}), [key]: new Set() }; v.fill(b, i, q.question, text, cx); }, true)))
      .child(small(`ask-type-${at}`, several && typing ? "Typing below" : "Type your answer", t, (cx) => { aim(); cx.notify(); })));
}

function sendBar(v, b, i, t, held) {
  const values = i.asks.filter((q) => q.question in held).map((q) => held[q.question]), skipped = values.filter((a) => a == null).length, ready = values.length > 0;
  return h_flex().gap(8).items_center()
    .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.dim).child(skipped ? `${values.length - skipped} answered, ${skipped} skipped` : `${values.length} of ${i.asks.length} answered`))
    .child(button("asks-send", "Send", t, (cx) => { if (ready) v.sendAnswers(b, i, cx); }, true).when(!ready, (el) => el.opacity(0.45)));
}

// ---- one item, opened ----

function itemTab(v, b, i, t) {
  const all = v.itemsBy[b.slug] ?? [];
  const open = all.filter((x) => !closed(x)).sort((x, y) => x.n - y.n), list = closed(i) ? all.filter(closed) : open;
  const at = list.findIndex((x) => x.n === i.n);
  const key = `${b.slug}#${i.n}`, held = v.held?.[key] ?? {}; // question -> the answer not sent yet
  v.pin(i, key);
  const { q: ask, gone } = v.target(i, key);
  const actor = (a) => (a.by === "owner" ? "You" : a.by === "herdr" ? "Herdr" : b.name);
  const shown = v.earlier?.[key] ?? 12, acts = i.activity;
  const chatTitle = S.chatsOf(b).find((c) => c.id === i.chat)?.title ?? "Home Chat";
  const isLong = (text) => text.length > 500 || text.split("\n").length > 8;
  // A held answer keeps the list form: its Send is there even when the other questions went.
  const several = i.asks.length > 1 || i.asks.some((q) => q.question in held);
  const long = i.description.length > 260 || i.description.split("\n").length > 4;
  const multi = v.multi?.[key] ?? new Set();
  return v_flex().flex_1().min_h(0)
    .child(v_flex().px(14).pt(4).pb(10).gap(6).flex_none().border_b(1).border_color(t.border)
      .child(h_flex().gap(6).items_center()
        .child(h_flex().id("item-back").h(22).pr(6).gap(4).items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted).hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => v.closeItem(cx)).child(ic("arrow-left", 13, t.muted)).child("Home"))
        .child(div().flex_1())
        .when(list.length > 1, (el) => el.child(div().text_size(11).text_color(t.dim).child(`${at + 1} / ${list.length}`))
          .child(iconButton("item-prev", "arrow-up", t, (cx) => v.openTheItem(list[(at - 1 + list.length) % list.length].n, cx)).tooltip("Previous item"))
          .child(iconButton("item-next", "arrow-down", t, (cx) => v.openTheItem(list[(at + 1) % list.length].n, cx)).tooltip("Next item"))))
      .child(h_flex().gap(6).items_start().child(div().pt(1).text_size(13).text_color(t.dim).child(`#${i.n}`)).child(div().flex_1().text_size(15).font_semibold().child(i.title)))
      .child(h_flex().gap(8).items_center()
        // Its status opens the six it can move to.
        .child(h_flex().id("item-status").h(24).pl(6).pr(8).gap(6).items_center().rounded(7).border_1().border_color(t.input).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click(() => v.itemMenu(b, [i], "move"))
          .child(glyph(i, t)).child(div().text_size(12.5).text_color(i.status === "needs_you" ? ORANGE : t.foreground).child(S.STATUS_NAMES[i.status])).child(ic("chevron-down", 11, t.dim)))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(`Item ${i.n} · ${i.assignee === "owner" ? "Yours · " : ""}${chatTitle}${i.mtime ? ` · ${ago(i.mtime)}` : ""}`))
        .when(!closed(i), (el) => el.child(iconButton("item-snooze", "clock", t, () => v.itemMenu(b, [i], "snooze")).tooltip("Snooze"))))
      .when(Boolean(i.snoozed), (el) => el.child(h_flex().gap(8).items_center().text_size(12).text_color(t.muted)
        .child(ic("clock", 12, t.muted)).child(div().flex_1().child(`Snoozed until ${whenLabel(i.snoozed)}`)).child(small("item-unsnooze", "Unsnooze", t, (cx) => v.act(cx, () => S.snoozeItem(b, i, null))))))
      .when(i.links.length > 0, (el) => el.child(h_flex().flex_wrap().gap(4).children(i.links.slice(0, v.allLinks?.[key] ? 50 : 4).map((l, n) => {
        const [name, icon] = linkName(l);
        return h_flex().id(`link-${n}`).h(22).max_w(220).px(7).gap(4).items_center().rounded(6).bg(t.raised).text_size(11.5).text_color(t.muted).cursor_pointer().tooltip(l)
          .on_click(() => openPath(linkTarget(b, l))).child(ic(icon, 11, t.muted)).child(div().truncate().child(name));
      })).when(i.links.length > 4 && !v.allLinks?.[key], (x) => x.child(small("links-more", `+${i.links.length - 4}`, t, (cx) => { v.allLinks = { ...(v.allLinks ?? {}), [key]: true }; cx.notify(); }))))))
    .child(v_flex().id("item-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(10)
      .when(Boolean(i.description), (el) => el.child(v_flex().gap(2)
        .child(div().text_size(13).when(long && !v.fullText?.[key], (x) => x.max_h(57).overflow_hidden()).child(TextView.markdown(`item-desc-${i.n}`, i.description).selectable()))
        .when(long, (x) => x.child(h_flex().child(small("desc-more", v.fullText?.[key] ? "Show less" : "Show more", t, (cx) => { v.fullText = { ...(v.fullText ?? {}), [key]: !v.fullText?.[key] }; cx.notify(); }))))))
      .when(Boolean(i.close_note) && closed(i), (el) => el.child(h_flex().gap(8).items_start().child(div().w(84).flex_none().text_size(12).text_color(t.dim).child(i.status === "done" ? "Done:" : "Canceled:")).child(div().flex_1().min_w(0).text_size(13).child(i.close_note))))
      .child(h_flex().gap(8).items_center().child(div().w(84).flex_none().text_size(12).text_color(t.dim).child("Chat"))
        .child(h_flex().id("item-chat").h(22).px(7).gap(5).items_center().rounded(6).bg(t.raised).text_size(12).cursor_pointer().on_click((_e, cx) => { v.narrowPanel = false; v.selectChat(i.chat, cx); })
          .child(ic(i.chat === S.HOME ? "house" : "message-square", 11, t.muted)).child(chatTitle)))
      .when(Boolean(i.done_means), (el) => el.child(h_flex().gap(8).items_start().child(div().w(84).flex_none().text_size(12).text_color(t.dim).child("Done means")).child(div().flex_1().min_w(0).text_size(13).child(i.done_means))))
      .when(Boolean(i.waiting_on) && i.status === "waiting", (el) => el.child(h_flex().gap(8).items_start().child(div().w(84).flex_none().text_size(12).text_color(t.dim).child("Waiting on")).child(div().flex_1().min_w(0).text_size(13).child(i.waiting_on))))
      .when(acts.length > 0, (el) => el.child(v_flex().gap(4)
        .child(div().text_size(12).text_color(t.dim).child("Activity"))
        .when(acts.length > shown, (x) => x.child(h_flex().child(small("act-earlier", "Show earlier", t, (cx) => { v.earlier = { ...(v.earlier ?? {}), [key]: shown + 50 }; cx.notify(); }))))
        .children(acts.slice(-shown).map((a, n) => (a.by === "bot" || (a.by === "owner" && (a.text.includes("\n") || !/^(marked|canceled|reopened|moved|snoozed|unsnoozed)\b/.test(a.text)))
          // A comment: the bot's, or the owner's own words.
          ? v_flex().gap(3).py(3)
            .child(h_flex().gap(6).items_center()
              .child(a.by === "bot" ? picture(lookOf(b), 18) : h_flex().size(18).flex_none().items_center().justify_center().rounded(18).bg(t.raised).child(ic("user-round", 11, t.muted)))
              .child(div().text_size(12).font_semibold().child(a.by === "bot" ? b.name : "You"))
              .when(Boolean(a.at), (x) => x.child(div().text_size(11).text_color(t.dim).child(ago(Date.parse(a.at) || Date.now())))))
            .child(div().pl(24).text_size(13).when(isLong(a.text) && !v.fullText?.[`${key}/${a.at}/${n}`], (x) => x.max_h(114).overflow_hidden()).child(TextView.markdown(`act-${i.n}-${n}`, a.text).selectable()))
            .when(isLong(a.text), (x) => x.child(h_flex().pl(24).child(small(`act-more-${n}`, v.fullText?.[`${key}/${a.at}/${n}`] ? "Show less" : "Show more", t, (cx) => { const at = `${key}/${a.at}/${n}`; v.fullText = { ...(v.fullText ?? {}), [at]: !v.fullText?.[at] }; cx.notify(); }))))
            .when(Boolean(a.delivered), (x) => x.child(h_flex().pl(24).gap(4).items_center().text_size(11).text_color(t.dim).child(ic("check", 11, t.dim)).child("Delivered to the agent")))
          : h_flex().gap(8).items_start().text_size(12.5).text_color(t.muted)
            .child(div().mt(7).size(4).rounded(4).flex_none().bg(t.dim))
            .child(div().flex_1().child(a.by === "owner" ? `You ${a.text.replace(/^Owner /, "")}` : `${actor(a)}: ${a.text}`))
            .when(Boolean(a.at), (x) => x.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(Date.parse(a.at) || Date.now())))))))))
      // Its questions: one on its own answers at a press; several show at once, and Send takes what is filled.
      .when(i.asks.length > 0 && (several || Boolean(ask)), (el) => el.child(v_flex().id("asks").p(10).gap(12).rounded(10).border_1().border_color(t.border).bg(t.surface)
        .children(i.asks.map((q, at) => questionLine(v, b, i, t, q, at, { key, held, several, typing: q === ask, multi })))
        .when(several, (x) => x.child(sendBar(v, b, i, t, held))))))
    .child(v_flex().mx(14).mb(10).p(6).gap(4).flex_none().rounded(12).border_1().border_color(t.input).bg(t.surface)
      .on_drop((e, cx) => { const had = v.reply.value(); v.reply.set_value(`${had}${had && !had.endsWith(" ") ? " " : ""}${(e.paths ?? []).slice(0, 10).map((p) => `@${p}`).join(" ")} `); cx.notify(); })
      .when(gone, (el) => el.child(div().px(8).text_size(11.5).text_color(t.muted).child("That question is no longer asked. Your text is kept.")))
      .when(Boolean(ask), (el) => el.child(h_flex().id("ask-reply").h(22).px(8).gap(6).items_center().rounded(6).bg(t.background).text_size(11.5).text_color(t.muted).cursor_pointer()
        .on_click((_e, cx) => { v.hideAsk = !v.hideAsk; cx.notify(); })
        .child(div().size(6).rounded(6).flex_none().bg(ORANGE)).child(div().flex_1().truncate().child(`Replying to: ${ask?.question ?? ""}`)).child(div().flex_none().text_color(t.dim).child(v.hideAsk ? "Show question" : "Hide question"))))
      .child(h_flex().items_end().gap(4)
        .child(div().flex_1().min_w(0).px(6).py(2).child(Textarea.new(v.reply).w_full().text_size(13)))
        .child(h_flex().id("item-send").size(24).flex_none().items_center().justify_center().rounded(24).cursor_pointer()
          .bg(v.reply.value().trim() ? t.solid : t.raised).on_click((_e, cx) => v.answer(v.reply.value().trim(), cx))
          .child(ic("arrow-up", 13, v.reply.value().trim() ? t.solid_foreground : t.dim)))));
}

// ---- the panel: its tabs, the bot's header, then Home, an item, Soul, Memory or Settings ----

export function side(v, b, t, wide) {
  const st = S.overall(b), n = v.needs(b), item = v.openItem;
  const due = (v.autos ?? []).filter((a) => a.enabled && a.valid).map((a) => [a.at ?? next(a.cron, Date.now()), a.name]).filter((x) => x[0]).sort((x, y) => x[0] - y[0])[0];
  const limit = (shared("bots.limit") ?? {})[b.slug];
  const under = b.paused ? "Paused" : n ? (n === 1 ? "1 needs you" : `${n} need you`) : limit ? (limit.reset ? `Hit its usage limit · continues ${whenLabel(limit.reset)}` : "Hit its usage limit")
    : st === "working" || st === "starting" ? `Running ${b.name}` : due ? `Idle · next ${whenLabel(due[0])} · ${due[1]}` : "Idle";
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
      // Its picture opens the picker.
      .child(div().id("head-face").cursor_pointer().on_click((_e, cx) => { v.picking = true; v.tab("settings", cx); }).child(v.avatar(b, t, 36, t.chrome)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(14).font_semibold().truncate().child(b.name))
        .child(div().text_size(12).text_color(!b.paused && !n && limit ? "#d97706" : n ? t.foreground : t.muted).truncate().child(under)))
      .child(iconButton("head-more", "ellipsis", t, () => v.headMenu(b))))
    // Alone on a narrow view, the panel says what the hidden chat column would have.
    .when(!wide && Boolean(v.note) && v.side === "home", (el) => el.child(div().px(14).pb(6).flex_none().text_size(12).text_color(t.ansi1).child(v.note)))
    .child(v_flex().id("side-body").relative().flex_1().min_h(0).left(v.swapped ? 0 : 10).opacity(v.swapped ? 1 : 0)
      .transition("opacity", v.swapped ? QUICK : 1).transition("left", v.swapped ? QUICK : 1)
      .child(guard(() => (v.side === "settings" ? settingsTab(v, b, t) : v.side === "soul" ? soulTab(v, b, t) : v.side === "memory" ? memoryTab(v, b, t) : item ? itemTab(v, b, item, t) : homeTab(v, b, t)), t, "this tab")));
}

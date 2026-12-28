// The right panel of a bot's view: its header and tabs, its Home (what needs the owner, its
// items, workers, automations and suggestions) and one item opened. Drawn from the state
// main.js keeps (`v`); everything a control does is one of its methods.

import { div } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextView } from "gpui-base";
import { exec } from "./win.js";
import { shared, home } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import * as R from "./runs.js";
import { next } from "./cron.js";
import { summary, short, whenOf } from "./schedule.js";
import { ORANGE, CLEAR, QUICK, ago, ic, picture, lookOf, spinner, guard, openPath, awaited } from "./ui.js";
import { TEXT, SPACE, tones, column, button, iconButton, listRow, sectionHeader, segmented, checkbox, textField, composer, card, emptyState } from "./kit.js";
import { upcoming, past, time } from "./time.js";
import { matchOf } from "./side.js";
import { soulTab, memoryTab, settingsTab } from "./files.js";
import { reviewDialog, automationsDialog } from "./nav.js";
import { goingAway, deleteAutomation, automationUndo } from "./screens.js";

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
  const out = column(), sub = tones(t).sub;
  const line = (ink) => div().px(SPACE.sm).py(6).text_size(TEXT.sm).text_color(ink);
  // A section that can't be drawn says so; the others stay.
  const broken = (what, e) => out.add(`broken-${what}`, line(t.ansi1).child(`Couldn’t draw ${what}: ${e?.message ?? e}`));
  const header = (key, title, list, action) => {
    const folded = !q && v.foldOf(b, key), fresh = folded ? list.filter((i) => v.unseen(b, i)).length : 0;
    out.add(`sec-${key}`, sectionHeader(`sec-${key}`, title, t, {
      // A search shows what it found, folded or not: nothing to fold then.
      open: q ? undefined : !folded, onToggle: (cx) => { v.setFold(b, key, !v.foldOf(b, key), cx); cx.notify(); },
      count: folded && list.length ? (fresh ? `${list.length} · ${fresh} new` : list.length) : undefined, action,
    }), 28);
  };
  const more = (name, title, onPress) => out.add(name, listRow(name, t, { dense: true, muted: true, passive: true, indent: 22, title, onPress }), 24);
  const itemRow = (i) => {
    const on = picked.has(i.n), any = picked.size > 0, hover = v.hoverItem === i.n, fresh = v.unseen(b, i), done = closed(i);
    const acting = hover && !done && !any;
    // The box that picks it takes the mark's place; a row with a question keeps its dot until picking has begun.
    const mark = (hover || any || on) && !(i.status === "needs_you" && i.asks.length)
      ? h_flex().id(`pick-${i.n}`).size(14).flex_none().items_center().justify_center().rounded(4).border_1().border_color(on ? t.accent : sub).bg(on ? t.accent : CLEAR)
        .tooltip(`Select ${i.title}`).on_click((e, cx) => { cx.stop_propagation(); v.pickItem(b, i, e, cx); })
        .when(on, (el) => el.child(ic("check", 10, t.accent_foreground)))
      : glyph(i, t, liveItems.has(i.n));
    const keyed = Boolean(q) && matches.push(i.n) - 1 === v.itemAt;
    // Resting the pointer on an open item says what it asks (and the answers offered), or what it waits on.
    const about = i.ask ? `${i.ask.question}${i.ask.options.length ? `\n${i.ask.options.map((o) => `· ${o.label}`).join("\n")}` : ""}` : i.status === "waiting" && i.waiting_on ? `Waiting on: ${i.waiting_on}` : "";
    const age = i.snoozed ? `until ${upcoming(i.snoozed)}` : i.mtime ? ago(i.mtime) : "";
    const row = listRow(`item-${i.n}`, t, {
      leading: [mark, div().flex_none().text_size(TEXT.sm).text_color(sub).child(`#${i.n}`)],
      title: i.title, strong: fresh, muted: done, selected: on || keyed, press: false, passive: !acting,
      accessory: fresh && !acting ? div().size(6).rounded(6).flex_none().bg(t.accent) : undefined,
      meta: acting ? "" : age,
      trailing: acting ? [
        iconButton(`item-done-${i.n}`, "check", "Done", t, (cx) => v.moveItems(b, [i], "done", cx)),
        iconButton(`item-snz-${i.n}`, "clock", "Snooze", t, () => v.itemMenu(b, [i], "snooze", `item-${i.n}`)),
        iconButton(`item-cancel-${i.n}`, "x", "Cancel", t, (cx) => v.moveItems(b, [i], "canceled", cx)),
      ] : undefined,
      tip: about && !any ? about : undefined,
      say: `#${i.n} ${i.title}, ${S.STATUS_NAMES[i.status]}${fresh ? ", new" : ""}${on ? ", selected" : ""}${age ? `, ${age}` : ""}`,
      onPress: (cx, e) => { if (e?.modifiers?.shift || any) v.pickItem(b, i, e, cx); else { v.bodyFocus.focus(); v.openTheItem(i.n, cx); } },
      // Its menu holds what the row's buttons do; "x" picks it.
      onMenu: () => v.itemMenu(b, [i], "row"), keys: { x: (cx) => v.pickItem(b, i, null, cx) },
    }).on_hover((inside, cx) => { if (inside) v.hoverItem = i.n; else if (v.hoverItem === i.n) v.hoverItem = null; cx.notify(); });
    out.add(`item-${i.n}`, row, 32);
  };
  // What the bot's agents ask in their terminals comes first: the chat shows the question and its buttons.
  const asking = q ? [] : v.askers(b).filter((x) => v.asks[x.address] || S.statusAt(x) === "blocked");
  out.add("items-head", h_flex().h(28).pl(SPACE.sm).gap(SPACE.xs).items_center()
    .child(div().flex_1().text_size(TEXT.xs).font_semibold().text_color(sub).child("ITEMS"))
    .when(Boolean(v.filterNeeds), (el) => el.child(button("flt-chip", "Needs you only", t, (cx) => { v.bodyFocus.focus(); v.filterNeeds = false; cx.notify(); }, { size: "sm", round: true, icon: "x", say: "Showing only what needs you. Show all" })))
    .child(iconButton("items-search", "search", "Search items", t, (cx) => v.toggleItemSearch(cx), { selected: Boolean(v.searchingItems) }))
    .child(iconButton("flt", "filter", "Show only what needs you", t, (cx) => { v.filterNeeds = !v.filterNeeds; cx.notify(); }, { selected: Boolean(v.filterNeeds) })), 28, 0);
  if (v.searchingItems) out.add("items-search-row", v_flex().px(SPACE.xs).pb(SPACE.xs)
    .child(textField("items-searchbox", v.itemQuery, t, { icon: "search", focused: v.itemQueryFocused, label: "Search items", trailing: iconButton("items-search-close", "x", "Close search", t, (cx) => v.toggleItemSearch(cx)) })
      .on_key_down((e, cx) => v.itemSearchKey(e, cx))));
  for (const [key, title] of SECTIONS) {
    try {
      let list = items.filter((i) => sectionOf(i) === key);
      // Unseen first, then the latest activity; snoozed ones by when they come back.
      list = key === "snoozed" ? [...list].sort((x, y) => x.snoozed - y.snoozed)
        : [...list].sort((x, y) => Number(v.unseen(b, y)) - Number(v.unseen(b, x)) || y.mtime - x.mtime);
      const extra = key === "needs_you" ? asking : [];
      if (!list.length && !extra.length) continue;
      header(key, title, list, key === "stale" && !q && !v.foldOf(b, key) ? (v.staleAsk
        ? [button("stale-keep", "Keep", t, (cx) => { v.bodyFocus.focus(); v.staleAsk = false; cx.notify(); }, { size: "sm" }), button("stale-yes", `Cancel ${list.length}`, t, (cx) => { v.bodyFocus.focus(); v.staleAsk = false; v.cancelStale(b, cx, list); }, { size: "sm", kind: "destroy" })]
        : button("stale-cancel", "Cancel all", t, (cx) => { v.bodyFocus.focus(); v.staleAsk = true; cx.notify(); }, { size: "sm", kind: "ghost" })) : undefined);
      if (!q && v.foldOf(b, key)) continue;
      if (key === "stale" && v.staleAsk && !q) out.add("stale-ask", line(sub)
        .child(`Cancel ${list.length} stale ${list.length === 1 ? "item" : "items"}? Reason sent to the bot: “No activity for ${S.staleDays(b)} days.” Nothing is deleted.`));
      for (const x of extra) out.add(`ask-${x.address}`, listRow(`ask-${x.address}`, t, {
        leading: glyph("needs_you", t), press: false, passive: true,
        title: `${x.labels?.worker ? `Worker #${x.labels.worker}` : x.labels?.run ? "An automation run" : b.name} ${waitsFor(v, x.address)} (see the chat)`,
        onPress: (cx) => { v.narrowPanel = false; v.toEnd(); cx.notify(); },
      }), 32);
      // Needs you twenty at a time, Closed fifty, the others five.
      const page = v.more?.[key] ?? (q ? PAGE.closed : key === "needs_you" ? PAGE.needs : key === "closed" ? PAGE.closed : PAGE.open);
      for (const i of list.slice(0, page)) itemRow(i);
      const step = key === "closed" ? PAGE.closed : 20;
      if (list.length > page) more(`more-${key}`, `Show ${Math.min(list.length - page, step)} more`, (cx) => { v.more = { ...(v.more ?? {}), [key]: page + step }; cx.notify(); });
    } catch (e) { broken(`“${title}”`, e); }
  }
  v.matches = matches;
  // A folder that can't be listed is said so: what it held before may still be shown, and nothing is called empty.
  const shut = (folder) => S.cantList(`${b.home}/${folder}`);
  const cant = (folder, what) => out.add(`cant-list-${folder}`, line(t.ansi1).id(`cant-list-${folder}`).child(`Couldn't read the ${what}: ${b.home}/${folder} can't be listed.`));
  if (shut("items")) cant("items", "items");
  if (shut("workers") && !q) cant("workers", "workers");
  if (!read) out.add("awaited", awaited(t, v.botErrors?.[b.slug]));
  if (read && q && !items.length) out.add("no-match", line(sub).child("No matching items."));
  if (read && !q && !items.length && !asking.length && !shut("items")) out.add("no-items", emptyState(t, {
    art: div().opacity(0.6).child(picture(lookOf(b), 22)),
    body: v.filterNeeds ? (all.length ? "Nothing needs you." : "No items match.") : `Items appear here when ${b.name} needs you or takes something on.`,
  }));

  // A search shows items only.
  if (!q) {
    workerRows(v, b, t, out, header, more);
    try { automationRows(v, b, t, out, more, cant, shut); } catch (e) { broken("the automations", e); }
    try { suggestionRows(v, b, t, out); } catch (e) { broken("the suggestions", e); }
  }
  out.add("home-end", div().h(10), 10, 0);
  const n = picked.size;
  return v_flex().flex_1().min_h(0)
    .child(v_flex().id("home-rows").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(v.homeScroll).px(6)
      .on_key_down((e, cx) => { if (e.key === "escape" && picked.size) { v.clearPicks(); cx.notify(); } })
      .children(out.draw("home", v.homeScroll)))
    // What is picked, and where to move it: one message to the bot for all of them. It rises into place.
    .child(h_flex().id("picks").relative().flex_none().justify_center().overflow_hidden().h(n ? 42 : 0).top(n ? 0 : 6).opacity(n ? 1 : 0)
      .transition("height", QUICK).transition("opacity", QUICK).transition("top", QUICK)
      .when(n > 0, (el) => el.child(h_flex().h(34).pl(SPACE.md).pr(SPACE.xs).gap(SPACE.sm).items_center().rounded(34).border_1().border_color(t.border).bg(t.popover)
        .child(div().text_size(TEXT.sm).child(`${n} selected`))
        .child(button("picks-move", "Move to", t, () => v.itemMenu(b, all.filter((i) => picked.has(i.n)), "move"), { size: "sm", trail: ic("chevron-down", 12, sub) }))
        .child(iconButton("picks-clear", "x", "Clear selection", t, (cx) => { v.bodyFocus.focus(); v.clearPicks(); cx.notify(); })))));
}

// Its workers: the agents it handed code work to.
function workerRows(v, b, t, out, header, more) {
  try {
    const workers = v.workers ?? [];
    if (!workers.length) return;
    header("workers", "Workers", workers);
    if (v.foldOf(b, "workers")) return;
    for (const w of workers.slice(0, v.more?.workers ?? 5)) {
      const term = W.workerTerm(b, w.n), live = Boolean(term);
      const asks = live && (v.asks[term.address] || S.statusAt(term) === "blocked");
      const mark = asks || w.status === "asked" ? glyph("needs_you", t) : w.status === "running" ? glyph("working", t, true) : w.status === "finished" ? glyph("done", t) : w.status === "failed" ? glyph("canceled", t) : glyph("planned", t);
      const state = [WORKER_NAME[w.status] ?? w.status, w.pr?.line || w.branch, w.error].filter(Boolean).join(" · ");
      out.add(`worker-${w.n}`, listRow(`worker-${w.n}`, t, {
        leading: [mark, div().flex_none().text_size(TEXT.sm).text_color(tones(t).sub).child(`#${w.n}`)], title: w.title, sub: state, press: false, passive: !live,
        trailing: live ? iconButton(`worker-stop-${w.n}`, "square", "Stop this worker", t, (cx) => v.act(cx, () => stopWorker(term.address), `stop-${term.address}`)) : undefined,
        say: `Worker #${w.n} ${w.title}, ${state}`, onPress: peekOr(v, b, w),
      }), 44);
    }
    const shown = v.more?.workers ?? 5;
    if (workers.length > shown) more("more-workers", `Show ${workers.length - shown} more`, (cx) => { v.more = { ...(v.more ?? {}), workers: 50 }; cx.notify(); });
  } catch (e) { out.add("broken-workers", div().px(SPACE.sm).py(6).text_size(TEXT.sm).text_color(t.ansi1).child(`Couldn’t draw the workers: ${e?.message ?? e}`)); }
}

// Automations: memory upkeep and Look around first, then its schedules, then what it waits for.
function automationRows(v, b, t, out, more, cant, shut) {
  const autos = (v.autos ?? []).filter((a) => !goingAway(v, b, a.file)), undo = automationUndo(v, b, t), look = W.lookOf(b), lastRun = (name) => [...(v.runs ?? [])].reverse().find((r) => r.name === name && r.outcome !== "started");
  const ran = (r) => (r ? (r.outcome === "failed" ? "Failed" : r.outcome === "skipped" ? "Skipped" : `Ran ${past(r.at)}`) : "");
  const rows = [];
  if (b.tidy && b.tidy !== "off") rows.push({ key: "tidy", name: "Tidy memory", line: v.running?.[b.slug] === "tidy" ? "Tidying…" : `${b.tidy === "weekly" ? "Once a week" : "Each night"}, after ${W.tidyAtLabel?.(b) ?? "3 AM"}${v.tidy?.last ? ` · last ${past(v.tidy.last)}` : ""}`, rank: 2, icon: "archive",
    run: (cx) => v.background(b, "tidy", cx), more: v.tidy?.historyId ? () => reviewDialog(b.slug) : null });
  if (W.LOOK_AROUND && look.on) { const due = W.nextLook(b); rows.push({ key: "look", name: "Look around", line: v.running?.[b.slug] === "look" ? "Looking…" : due ? `Next: ${upcoming(due)}${look.weekdays ? " · weekdays" : ""}` : "Paused", rank: 2, icon: "eye", run: (cx) => v.background(b, "look", cx) }); }
  for (const a of autos) {
    const last = lastRun(a.name), at = a.at ?? (a.enabled && a.valid ? next(a.cron, Date.now()) : null);
    const state = !a.valid ? "invalid" : !a.enabled ? "paused" : last?.outcome === "failed" ? "failed" : "on";
    // The row says the schedule in its short form, whole at the panel's width; the rest is on hover.
    const plain = !a.valid || a.at != null;
    const line = !a.valid ? "Its time can't be read" : a.at != null ? `Waiting · until ${upcoming(a.at)}`
      : `${a.enabled ? "" : "Paused · "}${short(whenOf(a.cron)) || a.cron}${last && last.outcome !== "finished" ? ` · ${ran(last)}` : ""}`;
    const tip = plain ? line : [at && a.enabled ? `Next: ${upcoming(at)}` : a.enabled ? "" : "Paused", summary(whenOf(a.cron)) || a.cron, ran(last)].filter(Boolean).join(" · ");
    rows.push({ key: a.file, a, name: a.name, rank: state === "failed" ? 0 : state === "paused" ? 9 : a.at != null ? 5 : 3, at: at ?? Infinity, state, line, tip,
      icon: a.at != null ? "alarm" : state === "paused" ? "pause" : "calendar-clock" });
  }
  rows.sort((x, y) => x.rank - y.rank || (x.at ?? 0) - (y.at ?? 0));
  if (shut("automations")) cant("automations", "automations");
  if (!rows.length && !v.adding && !undo) return;
  const paused = rows.filter((r) => r.state === "paused").length, cap = v.more?.autos ?? 5, ink = tones(t);
  out.add("sec-autos", sectionHeader("sec-autos", "Automations", t, { action: iconButton("auto-add", "plus", "New automation", t, (cx) => v.addAutomation(b, cx)) }), 28, 6);
  for (const r of rows.slice(0, cap)) {
    const bad = r.state === "failed" || r.state === "invalid", a = r.a;
    const controls = [];
    if (r.run) controls.push(iconButton(`auto-run-${r.key}`, "play", r.key === "look" ? "Look now" : "Tidy now", t, r.run));
    if (r.more) controls.push(iconButton(`auto-more-${r.key}`, "history", "Review the last tidy-up", t, r.more));
    if (a) {
      controls.push(iconButton(`auto-run-${r.key}`, "play", "Run now", t, (cx) => v.act(cx, () => R.runAutomation(b, a), `run-${r.key}`)));
      if (a.at == null) controls.push(button(`auto-toggle-${r.key}`, a.enabled ? "Pause" : "Resume", t, (cx) => v.act(cx, () => R.saveAutomation(b, { ...a, enabled: !a.enabled })), { size: "sm" }));
      controls.push(iconButton(`auto-del-${r.key}`, "trash", a.at != null ? "Cancel this wait" : "Delete", t, (cx) => deleteAutomation(v, b, a, cx)));
    }
    out.add(`auto-${r.key}`, listRow(`auto-${r.key}`, t, {
      leading: ic(r.icon, 14, bad ? ink.danger : ink.sub), title: r.name, sub: r.line, subColor: bad ? ink.danger : undefined,
      muted: r.state === "paused", trailing: controls, tip: r.tip,
      ...(a ? { onPress: () => automationsDialog(b.slug, { file: a.file }) } : {}),
    }), 44);
  }
  if (undo) out.add("undo-autos", undo, 64);
  if (rows.length > cap) more("more-autos", `All ${rows.length} automations${paused ? ` · ${paused} paused` : ""}`, (cx) => { v.more = { ...(v.more ?? {}), autos: 100 }; cx.notify(); });
}

// Suggestions from Look around. Hidden while there are none and it isn't looking.
function suggestionRows(v, b, t, out) {
  const open = (v.sugg?.list ?? []).filter((s) => s.state === "open");
  const looking = v.running?.[b.slug] === "look";
  if (!open.length && !(W.LOOK_AROUND && (looking || v.sugg?.looked))) return;
  const fresh = open.filter((s) => !s.seen).length, sub = tones(t).sub;
  out.add("sec-sugg", sectionHeader("sec-sugg", "Suggestions", t, {
    count: fresh > 0 ? `${open.length} · ${fresh} new` : undefined,
    note: !W.LOOK_AROUND ? "" : looking ? "Looking…" : v.sugg?.looked ? `Looked ${past(v.sugg.looked)}` : "",
    action: !W.LOOK_AROUND ? undefined : looking ? spinner(12, t.working)
      : iconButton("sugg-look", "refresh-cw", "Look now", t, (cx) => (b.paused ? v.tell("Turn the bot on to look around.", cx) : v.background(b, "look", cx))),
  }), 28, 6);
  if (W.LOOK_AROUND && !open.length && !looking) out.add("sugg-none", div().px(SPACE.sm).pb(SPACE.xs).text_size(TEXT.sm).text_color(sub).child(v.sugg?.lastFailure ? `The last look didn't finish: ${v.sugg.lastFailure}` : "Nothing to suggest now."));
  for (const s of open) out.add(`sg-${s.id}`, card(`sg-${s.id}`, t, {
    title: s.title, leading: ic("lightbulb", 14, sub), note: s.seen ? undefined : "New",
    children: s.why ? [div().text_size(TEXT.sm).text_color(sub).child(s.why)] : [],
    actions: [button(`sg-start-${s.id}`, "Start", t, (cx) => { v.bodyFocus.focus(); v.startSuggestion(b, s, cx); }, { size: "sm" }),
      button(`sg-no-${s.id}`, "Dismiss", t, (cx) => { v.bodyFocus.focus(); v.act(cx, () => W.resolveSuggestion(b, s.id, false), `sg-${s.id}`); }, { size: "sm", kind: "ghost" })],
  }), undefined, SPACE.xs);
}

// ---- an item's questions ----

// An option that is short and says nothing more is a chip; any other is a row, its words in full.
const isChip = (o, best) => !o.detail && o.label.length + (best ? 14 : 0) <= 32;

// One question, as rows: its options whole (long ones wrap), the recommended one marked. Among several,
// an answered or skipped one folds to a line that undoes it, and one taking several picks stays open.
function questionRows(v, b, i, t, q, at, { key, held, several, typing, multi }) {
  const filled = q.question in held, id = several ? `${at}-` : "", value = held[q.question], sub = tones(t).sub;
  // Picks are held as a list (a label may itself hold ", "); a typed answer is words, and folds, or nothing would show it.
  if (several && filled && !(q.multi && Array.isArray(value))) {
    const undo = (cx) => { v.bodyFocus.focus(); v.unhold(key, q.question); cx.notify(); };
    return [[`held-${at}`, h_flex().id(`held-row-${at}`).gap(6).items_center().cursor_pointer().on_click((_e, cx) => undo(cx))
      .child(div().flex_none().child(ic(value == null ? "circle-slash" : "check", 12, sub)))
      .child(div().flex_1().min_w(0).text_size(TEXT.sm).text_color(sub).child(`${q.question} → ${value ?? "Skipped"}`))
      .child(button(`held-${at}`, "Change", t, undo, { size: "sm", kind: "ghost", say: `Change the answer to: ${q.question}` }))]];
  }
  const picked = several ? new Set(Array.isArray(value) ? value : []) : multi;
  const aim = () => { v.aims[key] = { question: q.question }; v.reply.focus(); };
  // A quick reply answers its question; with Alt or Shift its words go to the box instead.
  const press = (o) => (e, cx) => {
    if (!q.multi) v.bodyFocus.focus(); // the question may fold away with the option that had it
    if (e?.modifiers?.alt || e?.modifiers?.shift) { v.reply.set_value(o.label); aim(); cx.notify(); return; }
    if (q.multi) {
      const set = new Set(picked); if (set.has(o.label)) set.delete(o.label); else set.add(o.label);
      if (several) v.pickSeveral(b, i, q.question, [...set]); else v.multi = { ...(v.multi ?? {}), [key]: set };
      cx.notify();
    } else v.fill(b, i, q.question, o.label, cx);
  };
  const rows = [];
  if (q.context && !v.hideAsk) rows.push([`ctx-${at}`, div().text_size(TEXT.sm).text_color(sub).child(TextView.markdown(`ask-ctx-${i.n}-${at}`, q.context).selectable())]);
  rows.push([`q-${at}`, h_flex().gap(SPACE.sm).items_center().child(div().size(8).rounded(8).flex_none().bg(ORANGE)).child(div().flex_1().min_w(0).text_size(TEXT.md).font_medium().child(q.question))
    .when(several, (x) => x.child(button(`ask-skip-${at}`, "Skip", t, (cx) => { v.bodyFocus.focus(); v.fill(b, i, q.question, null, cx); }, { size: "sm", kind: "ghost", say: `Skip: ${q.question}` })))]);
  let chips = [];
  const flush = () => { if (chips.length) rows.push([`chips-${at}-${rows.length}`, h_flex().flex_wrap().gap(6).children(chips)]); chips = []; };
  q.options.forEach((o, n) => {
    const best = q.recommended === n, on = picked.has(o.label), name = `opt-${id}${n}`;
    const say = `${o.label}${best ? ", recommended" : ""}${q.multi ? (on ? ", picked" : ", not picked") : ""}`;
    if (isChip(o, best)) {
      chips.push(button(name, best ? `${o.label}  ★ Recommended` : o.label, t, (cx, e) => press(o)(e, cx), {
        kind: best && !q.multi ? "primary" : "secondary", round: true, say, icon: q.multi ? (on ? "check" : "circle") : undefined, selected: q.multi && on ? true : undefined,
      }));
      return;
    }
    flush();
    // Words that wrap can't go inside a button (gpui sets its lines one em apart): the mark beside them is
    // the control, and a press anywhere on the row does the same.
    const control = q.multi ? checkbox(name, on, say, t, (_next, cx, e) => press(o)(e, cx))
      : iconButton(name, "circle", `Answer: ${say}`, t, (cx, e) => press(o)(e, cx));
    rows.push([name, h_flex().id(`opt-row-${id}${n}`).gap(SPACE.sm).items_start().p(SPACE.sm).rounded(10).border_1().border_color(on ? t.accent : best ? t.solid : t.input)
      .bg(on ? t.selected : CLEAR).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(press(o))
      .child(control)
      .child(v_flex().flex_1().min_w(0).gap(SPACE.hair)
        .child(div().text_size(TEXT.md).child(o.label))
        .when(Boolean(o.detail), (y) => y.child(div().text_size(TEXT.sm).text_color(sub).child(o.detail)))
        .when(best, (y) => y.child(div().text_size(TEXT.xs).text_color(sub).child("★ Recommended"))))]);
  });
  flush();
  rows.push([`type-${at}`, h_flex().gap(SPACE.sm)
    .when(!several && q.multi && multi.size > 0, (x) => x.child(button("ask-multi-send", `Answer with ${multi.size}`, t, (cx) => { v.bodyFocus.focus(); const text = [...multi].join(", "); v.multi = { ...(v.multi ?? {}), [key]: new Set() }; v.fill(b, i, q.question, text, cx); }, { size: "sm", kind: "primary" })))
    .child(button(`ask-type-${at}`, several && typing ? "Typing below" : "Type your answer", t, (cx) => { aim(); cx.notify(); }, { size: "sm" }))]);
  return rows;
}

function sendBar(v, b, i, t, held) {
  const values = i.asks.filter((q) => q.question in held).map((q) => held[q.question]), skipped = values.filter((a) => a == null).length, ready = values.length > 0;
  return h_flex().gap(SPACE.sm).items_center()
    .child(div().flex_1().min_w(0).text_size(TEXT.xs).text_color(tones(t).sub).child(skipped ? `${values.length - skipped} answered, ${skipped} skipped` : `${values.length} of ${i.asks.length} answered`))
    .child(button("asks-send", "Send", t, (cx) => { if (ready) { v.bodyFocus.focus(); v.sendAnswers(b, i, cx); } }, { size: "sm", kind: "primary", disabled: !ready }));
}

// The questions as one card, in rows of their own: a card higher than the panel could never be keyed.
function askRows(v, b, i, t, state, out) {
  const rows = i.asks.flatMap((q, at) => questionRows(v, b, i, t, q, at, { ...state, typing: q === state.ask }));
  if (state.several) rows.push(["asks-bar", sendBar(v, b, i, t, state.held)]);
  rows.forEach(([name, el], n) => {
    const first = n === 0, last = n === rows.length - 1;
    out.add(name, v_flex().px(SPACE.md).pt(first ? 10 : SPACE.sm).pb(last ? 10 : 0).border_l(1).border_r(1).border_color(t.border).bg(t.surface)
      .when(first, (x) => x.border_t(1).rounded_tl(10).rounded_tr(10)).when(last, (x) => x.border_b(1).rounded_bl(10).rounded_br(10)).child(el), undefined, first ? 10 : 0);
  });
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
  const sub = tones(t).sub, out = column();
  const small = (name, label, action, opts) => h_flex().child(button(name, label, t, action, { size: "sm", kind: "ghost", ...opts }));
  const label = (text) => div().w(84).flex_none().text_size(TEXT.sm).text_color(sub).child(text);
  const field = (name, el, gap = 10) => out.add(name, h_flex().gap(SPACE.sm).items_start().child(label(name)).child(div().flex_1().min_w(0).text_size(TEXT.md).child(el)), undefined, gap);

  if (i.description) {
    out.add("desc", div().text_size(TEXT.md).when(long && !v.fullText?.[key], (x) => x.max_h(57).overflow_hidden()).child(TextView.markdown(`item-desc-${i.n}`, i.description).selectable()), undefined, 0);
    if (long) out.add("desc-more", small("desc-more", v.fullText?.[key] ? "Show less" : "Show more", (cx) => { v.fullText = { ...(v.fullText ?? {}), [key]: !v.fullText?.[key] }; cx.notify(); }), undefined, SPACE.hair);
  }
  if (i.close_note && closed(i)) field(i.status === "done" ? "Done:" : "Canceled:", i.close_note);
  out.add("chat", h_flex().gap(SPACE.sm).items_center().child(label("Chat"))
    .child(button("item-chat", chatTitle, t, (cx) => { v.narrowPanel = false; v.selectChat(i.chat, cx); }, { size: "sm", icon: i.chat === S.HOME ? "house" : "message-square" })), undefined, 10);
  if (i.done_means) field("Done means", i.done_means);
  if (i.waiting_on && i.status === "waiting") field("Waiting on", i.waiting_on);
  if (acts.length) {
    out.add("activity", div().text_size(TEXT.sm).text_color(sub).child("Activity"), undefined, 10);
    if (acts.length > shown) out.add("act-earlier", small("act-earlier", "Show earlier", (cx) => { v.earlier = { ...(v.earlier ?? {}), [key]: shown + 50 }; cx.notify(); }), undefined, SPACE.xs);
    acts.slice(-shown).forEach((a, n) => {
      const kept = Math.max(0, acts.length - shown) + n; // its place among all of them: its rows stay its own as more arrive
      const when = a.at ? ago(Date.parse(a.at) || Date.now()) : "";
      if (!(a.by === "bot" || (a.by === "owner" && (a.text.includes("\n") || !/^(marked|canceled|reopened|moved|snoozed|unsnoozed)\b/.test(a.text))))) {
        out.add(`act-${kept}`, h_flex().gap(SPACE.sm).items_start().text_size(TEXT.sm).text_color(sub)
          .child(div().mt(7).size(4).rounded(4).flex_none().bg(sub))
          .child(div().flex_1().min_w(0).child(a.by === "owner" ? `You ${a.text.replace(/^Owner /, "")}` : `${actor(a)}: ${a.text}`))
          .when(Boolean(when), (x) => x.child(div().flex_none().text_size(TEXT.xs).child(when))), undefined, SPACE.xs);
        return;
      }
      // A comment: the bot's, or the owner's own words.
      const mark = `${key}/${a.at}/${n}`, full = v.fullText?.[mark];
      out.add(`act-${kept}`, v_flex().gap(3).py(3)
        .child(h_flex().gap(6).items_center()
          .child(a.by === "bot" ? picture(lookOf(b), 18) : h_flex().size(18).flex_none().items_center().justify_center().rounded(18).bg(t.raised).child(ic("user-round", 11, sub)))
          .child(div().text_size(TEXT.sm).font_semibold().child(a.by === "bot" ? b.name : "You"))
          .when(Boolean(when), (x) => x.child(div().text_size(TEXT.xs).text_color(sub).child(when))))
        .child(div().pl(24).text_size(TEXT.md).when(isLong(a.text) && !full, (x) => x.max_h(114).overflow_hidden()).child(TextView.markdown(`act-${i.n}-${n}`, a.text).selectable()))
        .when(Boolean(a.delivered), (x) => x.child(h_flex().pl(24).gap(SPACE.xs).items_center().text_size(TEXT.xs).text_color(sub).child(ic("check", 11, sub)).child("Delivered to the agent"))), undefined, SPACE.xs);
      if (isLong(a.text)) out.add(`act-more-${kept}`, small(`act-more-${n}`, full ? "Show less" : "Show more", (cx) => { v.fullText = { ...(v.fullText ?? {}), [mark]: !v.fullText?.[mark] }; cx.notify(); }).pl(24), undefined, 0);
    });
  }
  // Its questions: one on its own answers at a press; several show at once, and Send takes what is filled.
  if (i.asks.length > 0 && (several || Boolean(ask))) askRows(v, b, i, t, { key, held, several, multi, ask }, out);

  out.add("item-end", div().h(10), 10, 0);
  const words = v.reply.value().trim();
  return v_flex().flex_1().min_h(0)
    .child(v_flex().px(14).pt(SPACE.xs).pb(10).gap(6).flex_none().border_b(1).border_color(t.border)
      .child(h_flex().gap(6).items_center()
        .child(button("item-back", "Home", t, (cx) => { v.bodyFocus.focus(); v.closeItem(cx); }, { size: "sm", kind: "ghost", icon: "arrow-left", say: "Back to Home" }))
        .child(div().flex_1())
        .when(list.length > 1, (el) => el.child(div().text_size(TEXT.xs).text_color(sub).child(`${at + 1} / ${list.length}`))
          .child(iconButton("item-prev", "arrow-up", "Previous item", t, (cx) => v.openTheItem(list[(at - 1 + list.length) % list.length].n, cx)))
          .child(iconButton("item-next", "arrow-down", "Next item", t, (cx) => v.openTheItem(list[(at + 1) % list.length].n, cx)))))
      .child(h_flex().gap(6).items_start().child(div().pt(1).text_size(TEXT.md).text_color(sub).child(`#${i.n}`)).child(div().flex_1().min_w(0).text_size(TEXT.lg).font_semibold().child(i.title)))
      .child(h_flex().gap(SPACE.sm).items_center()
        // Its status opens the six it can move to.
        .child(button("item-status", S.STATUS_NAMES[i.status], t, () => v.itemMenu(b, [i], "move"), { size: "sm", lead: glyph(i, t), trail: ic("chevron-down", 11, sub), say: `Status: ${S.STATUS_NAMES[i.status]}. Change` }))
        .child(div().flex_1().min_w(0).whitespace_nowrap().text_ellipsis().text_size(TEXT.xs).text_color(sub).child(`Item ${i.n} · ${i.assignee === "owner" ? "Yours · " : ""}${chatTitle}${i.mtime ? ` · ${ago(i.mtime)}` : ""}`))
        .when(!closed(i), (el) => el.child(iconButton("item-snooze", "clock", "Snooze", t, () => v.itemMenu(b, [i], "snooze")))))
      .when(Boolean(i.snoozed), (el) => el.child(h_flex().gap(SPACE.sm).items_center().text_size(TEXT.sm).text_color(sub)
        .child(ic("clock", 12, sub)).child(div().flex_1().min_w(0).child(`Snoozed until ${upcoming(i.snoozed)}`)).child(button("item-unsnooze", "Unsnooze", t, (cx) => v.act(cx, () => S.snoozeItem(b, i, null)), { size: "sm" }))))
      .when(i.links.length > 0, (el) => el.child(h_flex().flex_wrap().gap(SPACE.xs).children([
        ...i.links.slice(0, v.allLinks?.[key] ? 50 : 4).map((l, n) => {
          const [name, icon] = linkName(l);
          return button(`link-${n}`, name, t, () => openPath(linkTarget(b, l)), { size: "sm", icon, tip: l, say: `Open ${l}` });
        }),
        ...(i.links.length > 4 && !v.allLinks?.[key] ? [button("links-more", `+${i.links.length - 4}`, t, (cx) => { v.allLinks = { ...(v.allLinks ?? {}), [key]: true }; cx.notify(); }, { size: "sm", kind: "ghost", say: `Show ${i.links.length - 4} more links` })] : []),
      ]))))
    .child(v_flex().id("item-body").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(v.itemScroll).px(14)
      .children(out.draw("item-body", v.itemScroll)))
    .child(v_flex().mx(14).mb(10).gap(SPACE.xs).flex_none()
      .when(gone, (el) => el.child(div().px(SPACE.sm).text_size(TEXT.xs).text_color(sub).child("That question is no longer asked. Your text is kept.")))
      .when(Boolean(ask), (el) => el.child(listRow("ask-reply", t, {
        dense: true, muted: true, press: false, passive: true, leading: div().size(6).rounded(6).flex_none().bg(ORANGE),
        title: `Replying to: ${ask?.question ?? ""}`, meta: v.hideAsk ? "Show question" : "Hide question",
        onPress: (cx) => { v.hideAsk = !v.hideAsk; cx.notify(); },
      })))
      .child(composer("item-reply", v.reply, t, {
        focused: v.replyFocused, label: "Reply",
        toolbar: [div().flex_1(), iconButton("item-send", "arrow-up", "Send", t, (cx) => v.answer(v.reply.value().trim(), cx), { kind: words ? "primary" : "ghost", round: true })],
      }).on_drop((e, cx) => { const had = v.reply.value(); v.reply.set_value(`${had}${had && !had.endsWith(" ") ? " " : ""}${(e.paths ?? []).slice(0, 10).map((p) => `@${p}`).join(" ")} `); cx.notify(); })));
}

// ---- the panel: its tabs, the bot's header, then Home, an item, Soul, Memory or Settings ----

export function side(v, b, t, wide) {
  const st = S.overall(b), n = v.needs(b), item = v.openItem, ink = tones(t);
  const due = (v.autos ?? []).filter((a) => a.enabled && a.valid).map((a) => [a.at ?? next(a.cron, Date.now()), a.name]).filter((x) => x[0]).sort((x, y) => x[0] - y[0])[0];
  const limit = (shared("bots.limit") ?? {})[b.slug];
  const under = b.paused ? "Paused" : n ? (n === 1 ? "1 needs you" : `${n} need you`) : limit ? (limit.reset ? `Hit its usage limit · continues ${upcoming(limit.reset)}` : "Hit its usage limit")
    : st === "working" || st === "starting" ? `Running ${b.name}` : due ? `Idle · next ${upcoming(due[0])} · ${due[1]}` : "Idle";
  // It takes the height left: the narrow view has a bar over it.
  return v_flex().flex_1().min_h(0).bg(t.chrome).when(wide, (el) => el.w(340).border_l(1).border_color(t.border)).when(!wide, (el) => el.min_w(0))
    .child(h_flex().h(42).px(SPACE.sm).gap(SPACE.xs).flex_none().items_center().border_b(1).border_color(t.border)
      .child(segmented("side-tabs", [["home", "Home", n || undefined], ["soul", "Soul"], ["memory", "Memory"]], v.side, t, (key, cx) => v.tab(key, cx), { label: "Panel" }))
      .child(div().flex_1())
      .child(iconButton("side-settings", "settings", "Settings", t, (cx) => v.tab("settings", cx), { selected: v.side === "settings", size: "md" })))
    .child(h_flex().px(10).pt(SPACE.sm).pb(SPACE.xs).gap(SPACE.sm).flex_none().items_center()
      // Its picture opens the picker.
      .child(iconButton("head-face", "user-round", "Change picture", t, (cx) => { v.picking = true; v.tab("settings", cx); }, { size: "row2", face: v.avatar(b, t, 36, t.chrome), press: false }))
      .child(v_flex().flex_1().min_w(0)
        .child(div().min_w(0).whitespace_nowrap().text_ellipsis().text_size(14).font_semibold().child(b.name))
        .child(div().min_w(0).whitespace_nowrap().text_ellipsis().text_size(TEXT.sm).text_color(!b.paused && !n && limit ? ink.warn : n ? t.foreground : ink.sub).child(under)))
      .child(iconButton("head-more", "ellipsis", "More", t, () => v.headMenu(b))))
    // Alone on a narrow view, the panel says what the hidden chat column would have.
    .when(!wide && Boolean(v.note) && v.side === "home", (el) => el.child(div().px(14).pb(6).flex_none().text_size(TEXT.sm).text_color(t.ansi1).child(v.note)))
    .child(v_flex().id("side-body").track_focus(v.bodyFocus).relative().flex_1().min_h(0).left(v.swapped ? 0 : 10).opacity(v.swapped ? 1 : 0)
      .transition("opacity", v.swapped ? QUICK : 1).transition("left", v.swapped ? QUICK : 1)
      .child(guard(() => (v.side === "settings" ? settingsTab(v, b, t) : v.side === "soul" ? soulTab(v, b, t) : v.side === "memory" ? memoryTab(v, b, t) : item ? itemTab(v, b, item, t) : homeTab(v, b, t)), t, "this tab")));
}

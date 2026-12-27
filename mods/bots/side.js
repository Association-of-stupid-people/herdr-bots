// The Bots section of the sidebar, drawn from the state main.js keeps (`v`, its sidebar copy):
// every bot and group as a row, a bot's chats and workers nested under it when it is unfolded,
// search, the options, and a preview of faces when the whole section is folded.
//
// The runtime stops a render that runs too long, and other mods make each element call dearer,
// so a render reads the host once (`snapshot`), draws a bounded number of lines, builds a hover
// card only for the row under the pointer, and past its time budget draws plain rows.

import { div } from "gpui-kit";
import { v_flex, h_flex, Input, HoverCard } from "gpui-base";
import { run, shared, setShared, terminals } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import { ORANGE, CLEAR, TILES, QUICK, clip, ago, dayTime, ic, picture, button, iconButton, lookOf, spinner, setupCard, setupHeight, awaited } from "./ui.js";
import { openPanel, openRoom, newBotDialog, templatesDialog } from "./nav.js";

/** What a row and what one nested line take of the section's height. */
export const ROW = 46, SUB = 25;
/** What one render may cost: the lines (rows and nested ones) listed before "Show more", and the time before rows go plain. */
export const LIMITS = { lines: 60, chats: 8, liveWorkers: 10, ms: 50 };
const AMBER = "#d97706";
const busy = (s) => s === "working" || s === "starting";
const hhmm = (ms) => { const d = new Date(ms), h = d.getHours(); return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };

// ---- search: whole phrase anywhere, or every word at the start of a word, in any order; case and accents don't count ----

export const plain = (s) => {
  let t = String(s ?? "").toLowerCase();
  try { t = t.normalize("NFD").replace(/[̀-ͯ]/g, ""); } catch {}
  return t.replace(/đ/g, "d");
};
/** Where a search matches a text: [start, end] of what to highlight, or null. */
export function matchOf(text, q) {
  const t = plain(text), p = plain(q).trim();
  if (!p) return null;
  const at = t.indexOf(p);
  if (at >= 0) return [at, at + p.length];
  const starts = p.split(/\s+/).map((w) => { for (let i = t.indexOf(w); i >= 0; i = t.indexOf(w, i + 1)) if (i === 0 || !/[a-z0-9]/.test(t[i - 1])) return [i, i + w.length]; return null; });
  return starts.every(Boolean) ? starts[0] : null;
}
// A text with the matched part standing out.
function marked(text, m, t, strong) {
  if (!m || plain(text).length !== String(text).length) return div().truncate().child(text);
  return h_flex().min_w(0).overflow_hidden().child(div().flex_none().child(text.slice(0, m[0])))
    .child(div().flex_none().text_color(strong).font_semibold().child(text.slice(m[0], m[1]))).child(div().truncate().child(text.slice(m[1])));
}

// ---- what one render knows ----

/**
 * The host's terminals and shared values, read once, and each bot's status worked out once:
 * every terminals() or shared() call copies the whole value into JS.
 */
export function snapshot(v) {
  const kept = {}, infos = new Map();
  let terms = null;
  const s = {
    get: (key) => (key in kept ? kept[key] : (kept[key] = shared(key))),
    termsOf(slug) {
      if (!terms) {
        terms = new Map();
        for (const t of terminals()) if (t.labels?.bot && t.state === "live") { if (!terms.has(t.labels.bot)) terms.set(t.labels.bot, []); terms.get(t.labels.bot).push(t); }
      }
      return terms.get(slug) ?? [];
    },
    of(b) {
      let info = infos.get(b.slug);
      if (!info) infos.set(b.slug, (info = infoOf(s, v, b)));
      return info;
    },
  };
  return s;
}

const ORDER = ["blocked", "starting", "working", "done", "idle"];
// What store.js statusOf/overall say, from the snapshot's terminals instead of a new read per question.
function infoOf(s, v, b) {
  const terms = s.termsOf(b.slug), driver = S.driverOf(b);
  const own = (t) => !t.labels.worker && !t.labels.run;
  const byChat = new Map();
  for (const t of terms) if (own(t) && !byChat.has(t.labels.chat ?? S.HOME)) byChat.set(t.labels.chat ?? S.HOME, t);
  const statusOf = (chat) => {
    if (driver === "opencode") return S.statusOf(b, chat); // its terminal doesn't say
    const t = byChat.get(chat);
    if (!t) return null;
    return typeof t.status === "string" ? t.status : driver === "claude" ? "starting" : "idle";
  };
  const chats = S.chatsOf(b).filter(Boolean);
  const all = new Set([...S.allChats(b).filter(Boolean).map((c) => statusOf(c.id)), ...terms.filter((t) => !own(t)).map(S.statusAt)]);
  const workers = v.workersBy[b.slug] ?? [], live = workers.filter(W.workerLive);
  const asks = (v.itemsBy[b.slug] ?? []).filter((i) => i.status === "needs_you" && !i.snoozed);
  const ask = s.get("bots.ask");
  let sorted = null;
  return {
    terms, statusOf, chats, workers, live, asks,
    needs: asks.length + terms.filter((t) => t.status === "blocked").length + (ask?.slug === b.slug ? ask.n : 0),
    overall: ORDER.find((x) => all.has(x)) ?? null,
    last: (s.get("bots.last") ?? {})[b.slug],
    limit: (s.get("bots.limit") ?? {})[b.slug],
    unfolded: Boolean((s.get("bots.unfolded") ?? {})[b.slug]),
    /** Home first, then the ones asking, the ones replying, then the newest. */
    sortedChats() {
      if (!sorted) {
        const ranked = chats.map((c) => { const st = statusOf(c.id); return [c.id === S.HOME ? 0 : st === "blocked" ? 1 : busy(st) ? 2 : 3, String(c.created ?? ""), c]; });
        sorted = ranked.sort((x, y) => x[0] - y[0] || y[1].localeCompare(x[1])).map((x) => x[2]);
      }
      return sorted;
    },
  };
}

// ---- a bot's row ----

/**
 * A bot's second line, as Orca orders it: paused, an agent asking, what needs you, a usage limit,
 * what it is doing now, its workers, what it last said, what it waits for, else what it is for.
 * Returns [text, strong?, color?]: a color where the line must stand out.
 */
export function lineOf(v, b, s = snapshot(v)) {
  const info = s.of(b), n = info.needs;
  if (b.paused) return ["Paused", false];
  const asking = info.terms.find((t) => t.status === "blocked");
  if (asking) {
    const worker = Boolean(asking.labels?.worker);
    if (v.asksWhat?.[asking.address]?.question) return [worker ? "A worker has a question" : "Has a question", true];
    return [worker ? "A worker asks for your approval" : "Wants your approval", true];
  }
  if (n) return [n === 1 ? "1 needs you" : `${n} need you`, true];
  const limit = info.limit;
  if (limit) return [`Usage limit · ${!limit.reset ? "send a message to go on" : `${limit.continued ? "continued" : "continues"} ${limit.reset - Date.now() > 72000000 ? dayTime(limit.reset) : `at ${hhmm(limit.reset)}`}`}`, false, AMBER];
  if (info.overall === "starting") return ["Reading your message", false];
  const at = info.chats.find((c) => info.statusOf(c.id) === "working");
  if (at) return [v.liveStep?.[b.slug] || (at.id === S.HOME ? "Replying" : `Replying in ${at.title}`), false];
  if (info.live.length) return [`${info.live.length} working`, false];
  const said = info.last?.text;
  if (said) return [said, false];
  const wait = v.waitsBy?.[b.slug];
  if (wait) return [`Waiting for ${wait.name} · until ${hhmm(wait.at)}`, false];
  return [v.purpose[b.slug] || "Idle", false];
}

// The bot's picture with the mark Orca puts on its corner: a question for needs-you, a gauge for a usage limit, a grey dot for paused.
export function face(v, b, t, size, ring, s) {
  const tile = picture(lookOf(b), size);
  if (!ring) return tile;
  const info = (s ?? snapshot(v)).of(b);
  // Stopped on a usage limit: the picture fades and an amber gauge carries the row.
  const stopped = !info.needs && Boolean(info.limit);
  const mark = info.needs ? ["?", ORANGE] : stopped ? [ic("gauge", Math.round(size * 0.3), "#ffffff"), AMBER] : b.paused ? ["", t.dim] : null;
  if (!mark) return tile;
  const d = Math.max(11, Math.round(size * 0.4));
  return div().relative().size(size).flex_none().child(stopped ? tile.opacity(0.4) : tile)
    .child(h_flex().absolute().right(-3).bottom(-3).size(d).rounded(d).border(2).border_color(ring).bg(mark[1]).items_center().justify_center()
      .text_size(d * 0.62).font_bold().text_color("#ffffff").child(mark[0]));
}

// What shows when the pointer rests on a bot's row (Orca's hover card).
function card(v, b, t, s) {
  const [line] = lineOf(v, b, s), info = s.of(b), st = info.overall, last = info.last;
  const asks = info.asks;
  const waiting = info.terms.filter((x) => x.status === "blocked");
  const questions = waiting.filter((x) => v.asksWhat?.[x.address]?.question).length, blocked = waiting.length;
  const n = asks.length + blocked;
  return v_flex().w(288).p(12).gap(10).rounded(10).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground)
    .child(h_flex().gap(10).items_center()
      .child(picture(lookOf(b), 56))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(14).font_semibold().truncate().child(b.name))
        .child(h_flex().gap(5).items_center().text_size(12).text_color(t.muted)
          .when(busy(st), (el) => el.child(spinner(10, t.working)))
          .child(div().truncate().child(b.paused ? "Paused" : busy(st) ? line : "Idle"))))
      .child(iconButton(`card-home-${b.slug}`, "house", t, () => openPanel({ slug: b.slug }, b.name)).tooltip(`Open ${b.name}’s Home`)))
    .when(Boolean(v.purpose[b.slug]), (el) => el.child(div().text_size(12).text_color(t.muted).child(clip(v.purpose[b.slug], 160))))
    .when(Boolean(last?.text), (el) => el.child(div().p(8).rounded(8).bg(t.surface).text_size(12).text_color(t.foreground)
      .child(`${last.at ? `${ago(last.at)} · ` : ""}${last.text}`)))
    .when(n > 0, (el) => el.child(v_flex().gap(4)
      .child(h_flex().id(`card-needs-${b.slug}`).gap(6).items_center().cursor_pointer().on_click(() => openPanel({ slug: b.slug, side: "home" }, b.name))
        .child(div().size(7).rounded(7).flex_none().bg(ORANGE))
        .child(div().flex_1().text_size(12.5).font_semibold().child(n === 1 ? "1 thing needs you" : `${n} things need you`))
        .child(div().text_size(11.5).text_color(t.muted).child("Review →")))
      .children(asks.slice(0, 3).map((i) => div().pl(13).text_size(12).text_color(t.muted).truncate().child(`#${i.n} ${i.title} · Waiting for your answer`)))
      .children([[questions, "Has a question", "Have a question"], [blocked - questions, "Wants your approval", "Want your approval"]].filter(([n]) => n > 0)
        .map(([n, one, many]) => div().pl(13).text_size(12).text_color(t.muted).child(n === 1 ? `An agent · ${one}` : `${n} agents · ${many}`)))
      .when(asks.length > 3, (x) => x.child(div().pl(13).text_size(11.5).text_color(t.dim).child(`+${asks.length - 3} more asks`)))));
}

// One nested line under a bot: a chat or a worker.
function sub(id, icon, text, right, mark, t, action, menu, strong) {
  return h_flex().id(id).h(SUB - 1).ml(27).pl(6).pr(8).gap(6).flex_none().items_center().rounded(6)
    .cursor_pointer().text_size(12).text_color(strong ? t.foreground : t.muted).hover((s) => s.bg(t.hover)).on_click(action)
    .when(Boolean(menu), (el) => el.on_mouse_down("right", menu))
    .child(ic(icon, 12, t.muted)).child(div().flex_1().min_w(0).truncate().when(strong, (x) => x.font_semibold()).child(text))
    .when(mark === "blocked" || mark === "asked", (el) => el.child(div().size(7).rounded(7).flex_none().bg(ORANGE)))
    .when(mark === "working" || mark === "starting" || mark === "running" || mark === "requested", (el) => el.child(spinner(10, t.working)))
    .when(mark === "failed" || mark === "ended", (el) => el.child(div().flex_none().text_size(10.5).text_color(t.ansi1).child("failed")))
    .when(Boolean(right) && !["blocked", "asked", "working", "starting", "running", "requested", "failed", "ended"].includes(mark), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(right)));
}

/** A bot's chats as its row lists them: the first few in order (more on request). */
export function chatsIn(v, b, s = snapshot(v)) {
  const all = s.of(b).sortedChats(), extra = Boolean(v.moreChats?.[b.slug]);
  const shown = all.slice(0, extra ? 30 : LIMITS.chats);
  return { shown, more: all.length - shown.length, extra: extra && all.length > LIMITS.chats };
}
/** A bot's workers as its row lists them: the live ones, then two finished (eight more on request). Sleeping ones can be hidden. */
export function workersIn(v, b, s = snapshot(v)) {
  const info = s.of(b), all = info.workers, extra = Boolean(v.moreWorkers?.[b.slug]);
  const live = info.live.slice(0, extra ? 30 : LIMITS.liveWorkers);
  if (s.get("bots.hideSleeping")) return { shown: live, more: info.live.length - live.length, extra: extra && info.live.length > LIMITS.liveWorkers };
  const shown = [...live, ...all.filter((w) => !W.workerLive(w)).slice(0, extra ? 10 : 2)];
  return { shown, more: all.length - shown.length, extra };
}
/** How many nested lines a bot shows now. */
export function nestedCount(v, b, s = snapshot(v)) {
  if (!s.of(b).unfolded) return 0;
  const c = chatsIn(v, b, s), w = workersIn(v, b, s);
  return c.shown.length + (c.more > 0 || c.extra ? 1 : 0) + w.shown.length + (w.more > 0 || w.extra ? 1 : 0);
}

// The line under a list that shows the rest of it, or folds it back.
const moreLine = (id, text, t, action) => h_flex().id(id).h(SUB - 1).ml(27).pl(24).flex_none().items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
  .hover((s) => s.bg(t.hover)).on_click(action).child(text);

function nested(v, b, t, s) {
  const info = s.of(b), last = info.last, w = workersIn(v, b, s), c = chatsIn(v, b, s);
  const asked = info.live.filter((x) => x.status === "asked").length, running = info.live.length - asked;
  const trail = [asked ? `${asked} ${asked === 1 ? "needs" : "need"} you` : "", running ? `${running} running` : ""].filter(Boolean).join(" · ");
  const toggle = (field, on) => (_e, cx) => { (v[field] ??= {})[b.slug] = on; v.fit(cx); cx.notify(); };
  return [
    ...c.shown.map((chat) => {
      const cs = info.statusOf(chat.id);
      return sub(`side-chat-${b.slug}-${chat.id}`, chat.id === S.HOME ? "house" : chat.past ? "history" : "message-square", chat.title,
        chat.id === S.HOME ? trail || (last?.at ? ago(last.at) : "") : "", cs === "blocked" || busy(cs) ? cs : "", t,
        () => openPanel({ slug: b.slug, chat: chat.id }, b.name), () => v.chatMenu(b, chat), false);
    }),
    ...(c.more > 0 || c.extra ? [moreLine(`side-morechats-${b.slug}`, c.extra ? "Show fewer chats" : `Show ${c.more} more ${c.more === 1 ? "chat" : "chats"}`, t, toggle("moreChats", !c.extra))] : []),
    ...w.shown.map((x) => sub(`side-worker-${b.slug}-${x.n}`, "git-branch", x.title, x.status === "finished" ? "done" : x.status === "stopped" ? "stopped" : "", x.status, t,
      () => { const term = W.workerTerm(b, x.n); if (term) run("terminal.peek", { terminal: term.address }); else openPanel({ slug: b.slug, side: "home" }, b.name); }, null, false)),
    ...(w.more > 0 || w.extra ? [moreLine(`side-more-${b.slug}`, w.extra ? "Show fewer" : `Show ${Math.min(w.more, 8)} more ${Math.min(w.more, 8) === 1 ? "worker" : "workers"}`, t, toggle("moreWorkers", !w.extra))] : []),
  ];
}

// A row's name field while it is renamed: Enter and a click elsewhere keep it (main.js), Esc drops it.
const renameField = (v, t, key) => div().id(`side-rename-${key}`).flex_1().min_w(0).h(20).px(4).flex().items_center().rounded(5).border_1().border_color(t.accent).bg(t.background)
  .on_key_down((e, cx) => { if (e.key === "escape") v.cancelRename(cx); })
  .child(Input.new(v.renameInput).h_full().w_full().text_size(12.5));

// A row in its cheapest form (no picture, status or nested lines): past the time budget, or when drawing it failed.
function plainRow(t, id, name, open, why) {
  const row = h_flex().id(id).h(ROW - 2).pl(46).pr(8).gap(6).flex_none().items_center().rounded(8).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(open)
    .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.muted).child(String(name)));
  return why ? row.tooltip(`Couldn’t draw this row: ${why}`).child(div().flex_none().text_size(10.5).text_color(t.ansi1).child("error")) : row;
}
const openOf = (v, e) => (_e, cx) => (e.kind === "folder" ? v.foldFolder(e.folder.id, !e.folder.folded, cx) : e.kind === "bot" ? openPanel({ slug: e.b.slug }, e.b.name) : openRoom(e.g.id, e.g.name));

// The pointer may cross other rows on its way from a picture into the open card, so the card it left stays a moment.
const KEPT = 800;
function hovered(v, slug, cx) {
  if (v.hoverBot === slug) return;
  v.hoverKept = { slug: v.hoverBot, until: Date.now() + KEPT };
  v.hoverBot = slug; cx.notify();
}
const hasCard = (v, slug) => v.hoverBot === slug || (v.hoverKept?.slug === slug && Date.now() < v.hoverKept.until);

function botRow(v, b, t, ctx) {
  const s = ctx.snap, info = s.of(b);
  const on = ctx.front?.slug === b.slug, last = info.last;
  const st = info.overall, working = busy(st) && !info.needs;
  const unread = v.unread(b, s), [line, strong, color] = ctx.snippet ? [ctx.snippet, false] : lineOf(v, b, s);
  const open = info.unfolded, renaming = v.renaming === b.slug;
  const flash = v.flash?.key === b.slug && v.flash.until > Date.now();
  const tips = v.suggBy?.[b.slug] ?? 0;
  // What its workers want most, shown on the fold strip while it is folded.
  const worst = info.live.some((w) => w.status === "asked") ? "asked" : info.live.length ? "running" : "";
  const dragging = v.drag?.active && v.drag.key === b.slug;
  const main = h_flex().id(`side-${b.slug}`).h(ROW - 2).pl(6).gap(8).flex_none().items_center().rounded(8).cursor_pointer()
    .bg(on ? t.selected : flash ? t.hover : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
    .when(Boolean(b.paused) || dragging, (el) => el.opacity(dragging ? 0.45 : 0.6))
    .on_click((e) => { if (Date.now() - (v.dragged ?? 0) < 350 || renaming) return; if (e?.click_count === 2) v.startRename(b.slug, b.name); else openPanel({ slug: b.slug }, b.name); })
    .on_mouse_down("left", (e) => v.dragDown(b.slug, e))
    .on_mouse_down("right", () => v.botMenu(b))
    // Only the row under the pointer gets its card built; the last one stays, as the pointer may move into it.
    .on_hover((inside, cx) => { if (inside) hovered(v, b.slug, cx); })
    .child(v.drag || renaming ? face(v, b, t, 32, on ? t.selected : t.chrome, s)
      // Resting the pointer on its picture shows the bot's card (Orca shows it for the whole row; here a press on the row stays the row's own).
      : HoverCard.new(`hover-${b.slug}`).trigger(face(v, b, t, 32, on ? t.selected : t.chrome, s)).content(hasCard(v, b.slug) ? div().id(`hovercard-${b.slug}`).on_hover((inside, cx) => { if (inside) hovered(v, b.slug, cx); }).child(card(v, b, t, s)) : div()).open_delay(550).close_delay(120).anchor("top_right"))
    .child(v_flex().flex_1().min_w(0)
      .child(h_flex().gap(6).items_center()
        .child(renaming
          ? renameField(v, t, b.slug)
          : div().flex_1().min_w(0).text_size(13).text_color(unread || on ? t.foreground : t.muted)
            .when(unread, (x) => x.font_semibold()).when(!unread, (x) => x.font_medium()).child(ctx.match ? marked(b.name, ctx.match, t, t.foreground) : div().truncate().child(b.name)))
        .when(tips > 0 && !renaming, (x) => x.child(h_flex().id(`side-tips-${b.slug}`).gap(2).flex_none().items_center().text_size(10.5).text_color(AMBER)
          .tooltip(`${tips} new ${tips === 1 ? "suggestion" : "suggestions"} · click to see`).on_click(() => openPanel({ slug: b.slug, side: "home" }, b.name))
          .child(ic("lightbulb", 11, AMBER)).child(String(tips))))
        .when(unread && !renaming, (x) => x.child(div().size(6).rounded(6).flex_none().bg(t.foreground)))
        .when(Boolean(last?.at) && !working && !unread && !renaming, (x) => x.child(div().flex_none().text_size(10.5).text_color(t.dim).child(ago(last.at)))))
      .child(div().text_size(12).truncate().text_color(color ?? (strong ? t.foreground : b.paused ? t.dim : t.muted)).child(line)))
    // The strip at the row's end: its working spinner, else what folds and unfolds it.
    .child(h_flex().id(`side-fold-${b.slug}`).w(20).h_full().flex_none().items_center().justify_center().rounded(6).hover((s) => s.bg(t.hover))
      .tooltip(`${open ? "Fold" : "Unfold"} ${b.name}`).on_click((_e, cx) => { v.dragged = Date.now(); v.toggleFold(b.slug, cx); cx.notify(); })
      .child(working ? spinner(12, t.working)
        : !open && worst === "asked" ? div().size(7).rounded(7).bg(ORANGE)
        : !open && worst === "running" ? spinner(10, t.working)
        : ic(open ? "chevron-down" : "chevron-right", 12, t.dim)));
  if (ctx.searching) return main;
  // Its chats and workers slide open under it, and shut again; they are drawn until they have slid away.
  const moving = Date.now() - (v.foldedAt?.[b.slug] ?? 0) < 230;
  const lines = open || moving ? nested(v, b, t, s) : [];
  return v_flex().flex_none().child(main)
    .child(v_flex().id(`side-nest-${b.slug}`).flex_none().overflow_hidden().h(open ? nestedCount(v, b, s) * SUB : 0).transition("height", QUICK).gap(1).children(lines));
}

// A group's faces in the row's slot, laid out as Orca does: one, two overlapping, three, or two and a count.
export function faces(members, size, t, ring) {
  const k = size / 28, shown = members.length > 3 ? members.slice(0, 2) : members.slice(0, 3);
  const spots = { 1: [[4, 4, 20]], 2: [[11, 0, 17], [0, 10, 18]], 3: [[14, 0, 14], [0, 3, 15], [5, 15, 13]] }[shown.length] ?? [];
  const slots = members.length > 3 ? [[10, 0, 17], [0, 9, 17]] : spots;
  let box = div().relative().size(size).flex_none();
  shown.forEach((b, i) => { const [x, y, d] = slots[i]; box = box.child(div().absolute().left(x * k).top(y * k).rounded(d * k * 0.25).border(1.5).border_color(ring).child(picture(lookOf(b), d * k))); });
  if (members.length > 3) box = box.child(h_flex().absolute().right(0).bottom(0).size(13 * k).rounded(13 * k).border(1.5).border_color(ring).bg(t.surface).items_center().justify_center()
    .text_size(7.5 * k).text_color(t.muted).child(`+${members.length - 2}`));
  return box;
}

function groupRow(v, g, t, ctx) {
  const members = g.members.map((slug) => v.bots.find((b) => b.slug === slug)).filter(Boolean);
  const on = ctx.room === g.id, renaming = v.renaming === `g:${g.id}`;
  const states = members.map((b) => ctx.snap.of(b).statusOf(`g-${g.id}`));
  const needs = states.includes("blocked"), working = states.some(busy);
  const unread = (g.latest?.at ?? 0) > ((ctx.snap.get("bots.seen") ?? {})[`g:${g.id}`] ?? 0) && !on;
  const second = g.latest?.text ? `${g.latest.author || "You"}: ${g.latest.text}` : members.map((b) => b.name).join(", ");
  const dragging = v.drag?.active && v.drag.key === `g:${g.id}`;
  return h_flex().id(`side-group-${g.id}`).h(ROW - 2).pl(6).pr(8).gap(8).flex_none().items_center().rounded(8).cursor_pointer()
    .bg(on ? t.selected : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover)).when(dragging, (el) => el.opacity(0.45))
    .on_click((e) => { if (Date.now() - (v.dragged ?? 0) < 350 || renaming) return; if (e?.click_count === 2) v.startRename(`g:${g.id}`, g.name); else openRoom(g.id, g.name); })
    .on_mouse_down("left", (e) => v.dragDown(`g:${g.id}`, e))
    .on_mouse_down("right", () => v.groupMenu(g))
    .child(div().size(32).flex_none().flex().items_center().justify_center().child(faces(members, 30, t, on ? t.selected : t.chrome)))
    .child(v_flex().flex_1().min_w(0)
      .child(h_flex().gap(6).items_center()
        .child(renaming
          ? renameField(v, t, `g:${g.id}`)
          : div().flex_1().min_w(0).text_size(13).truncate().text_color(unread || on ? t.foreground : t.muted).when(unread, (x) => x.font_semibold()).when(!unread, (x) => x.font_medium())
            .child(ctx.match ? marked(g.name, ctx.match, t, t.foreground) : g.name))
        .when(needs, (x) => x.child(div().size(7).rounded(7).flex_none().bg(ORANGE)))
        .when(!needs && unread, (x) => x.child(div().size(6).rounded(6).flex_none().bg(t.foreground)))
        .when(Boolean(g.latest?.at) && !needs && !unread && !working, (x) => x.child(div().flex_none().text_size(10.5).text_color(t.dim).child(ago(g.latest.at)))))
      .child(div().text_size(12).truncate().text_color(t.muted).child(second)))
    .when(working && !needs, (x) => x.child(spinner(12, t.working)));
}

// ---- a folder's row ----

// What a folder's members add up to: the bots whose faces it shows, how many need the owner, news, work.
function folderState(v, e, ctx) {
  const faces_ = new Map();
  let needs = 0, unread = false, working = false;
  for (const m of e.members) {
    try {
      if (m.kind === "bot") {
        const info = ctx.snap.of(m.b);
        faces_.set(m.b.slug, m.b);
        needs += info.needs; unread ||= v.unread(m.b, ctx.snap); working ||= busy(info.overall);
      } else {
        for (const slug of m.g.members) {
          const b = v.bots.find((x) => x.slug === slug);
          if (!b) continue;
          faces_.set(slug, b);
          const st = ctx.snap.of(b).statusOf(`g-${m.g.id}`);
          if (st === "blocked") needs++;
          working ||= busy(st);
        }
        unread ||= (m.g.latest?.at ?? 0) > ((ctx.snap.get("bots.seen") ?? {})[`g:${m.g.id}`] ?? 0) && ctx.room !== m.g.id;
      }
    } catch {} // its own row says what is wrong
  }
  return { bots: [...faces_.values()], needs, unread, working };
}

function folderRow(v, e, t, ctx) {
  const f = e.folder, n = e.members.length, st = folderState(v, e, ctx);
  const renaming = v.renaming === e.key, dragging = v.drag?.active && v.drag.key === e.key, into = v.drag?.active && v.drag.drop?.into === f.id;
  const shut = f.folded, unread = shut && st.unread, needs = shut ? st.needs : 0, working = shut && st.working && !needs;
  const size = `${n} ${e.members.some((m) => m.kind === "group") ? (n === 1 ? "item" : "items") : n === 1 ? "bot" : "bots"}`;
  const icon = shut && st.bots.length ? faces(st.bots, 28, t, t.chrome)
    : h_flex().size(28).rounded(6).items_center().justify_center().bg(t.surface).child(ic("folder", 15, t.muted));
  const row = h_flex().id(`side-folder-${f.id}`).h(ROW - 2).pl(6).gap(8).flex_none().items_center().rounded(8).cursor_pointer()
    .bg(into ? t.selected : CLEAR).hover((s) => s.bg(t.hover)).when(dragging, (el) => el.opacity(0.45))
    .on_click((_e, cx) => { if (Date.now() - (v.dragged ?? 0) < 350 || renaming) return; v.foldFolder(f.id, !shut, cx); })
    .on_mouse_down("left", (ev) => v.dragDown(e.key, ev))
    .on_mouse_down("right", () => v.folderMenu(f))
    // What needs the owner inside rings the faces.
    .child(h_flex().size(32).flex_none().items_center().justify_center().rounded(9).border(1.5).border_color(needs ? ORANGE : CLEAR).child(icon))
    .child(v_flex().flex_1().min_w(0)
      .child(h_flex().gap(6).items_center()
        .child(renaming ? renameField(v, t, e.key)
          : div().flex_1().min_w(0).text_size(13).truncate().text_color(unread ? t.foreground : t.muted).when(unread, (x) => x.font_semibold()).when(!unread, (x) => x.font_medium()).child(f.name))
        .when(unread && !renaming, (x) => x.child(div().size(6).rounded(6).flex_none().bg(t.foreground))))
      .child(div().text_size(12).truncate().text_color(needs ? t.foreground : t.dim).child(needs ? (needs === 1 ? "1 needs you" : `${needs} need you`) : size)))
    .child(h_flex().w(20).h_full().flex_none().items_center().justify_center()
      .child(working ? spinner(12, t.working) : ic(shut ? "chevron-right" : "chevron-down", 12, t.dim)));
  if (shut || n) return row;
  return v_flex().flex_none().child(row).child(h_flex().id(`side-fadd-${f.id}`).h(SUB - 1).ml(27).pl(24).flex_none().items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
    .hover((s) => s.bg(t.hover)).on_click(() => v.folderAddMenu(f.id)).child("+ Add bots or groups"));
}

// ---- the section ----

/** How tall the section is for what it shows now, in pixels (up to about nine rows; past that it scrolls). */
export function heightOf(v) {
  if (shared("bots.folded")) return 40;
  const extra = setupHeight(v);
  if (!v.bots.length) return (v.listed && !v.listError ? 152 : 40 + ROW + 4) + extra; // not read yet: no welcome card
  const s = snapshot(v);
  const list = v.searching && v.query.value().trim() ? v.results(s) : v.rows(s);
  let rows = 0;
  // Only as far as the section can grow: what is below the fold costs nothing.
  for (let i = 0; i < list.length && rows < 9 * ROW; i++) {
    const e = list[i];
    rows += v.searching ? ROW : v.rowHeight(e, s);
  }
  return 40 + (v.searching ? 34 : 0) + Math.max(34, Math.min(rows, 9 * ROW)) + 4 + extra;
}

// The faces shown beside "Bots" while the section is folded: who needs you, who has news, who is working.
function preview(v, t, s) {
  const of = (b) => {
    try {
      const info = s.of(b), unread = v.unread(b, s), working = busy(info.overall);
      return { b, needs: info.needs, unread, working, rank: info.needs ? 0 : unread ? 1 : working ? 2 : 3 };
    } catch { return { b, needs: 0, unread: false, working: false, rank: 3 }; } // its row says what is wrong
  };
  const sorted = v.bots.map(of).sort((x, y) => x.rank - y.rank);
  const fit = Math.max(1, Math.min(5, Math.floor(((v.width ?? 300) - 120) / 28)));
  const shown = sorted.slice(0, fit), rest = sorted.length - shown.length;
  const says = ({ b }) => { try { return `${b.name} · ${lineOf(v, b, s)[0]}`; } catch { return String(b.name); } };
  return h_flex().gap(4).flex_none().items_center()
    // A ring round a face that needs the owner; the border turns while it works.
    .children(shown.map((x) => h_flex().id(`side-face-${x.b.slug}`).relative().size(24).flex_none().items_center().justify_center().rounded(7).border(1.5)
      .border_color(x.needs > 0 ? ORANGE : CLEAR).cursor_pointer().tooltip(says(x))
      .on_click(() => openPanel({ slug: x.b.slug }, x.b.name)).child(picture(lookOf(x.b), 20))
      .when(!x.needs && x.unread, (el) => el.child(div().absolute().right(-2).bottom(-2).size(8).rounded(8).border(1.5).border_color(t.chrome).bg(t.foreground)))
      .when(!x.needs && x.working, (el) => el.child(div().absolute().top(-3).left(-3).child(spinner(27, t.working))))))
    .when(rest > 0, (el) => el.child(h_flex().id("side-face-more").size(20).rounded(20).flex_none().items_center().justify_center().bg(t.surface).text_size(9.5).text_color(t.muted)
      .cursor_pointer().tooltip([...sorted.slice(fit, fit + 10).map(says), ...(rest > 10 ? [`and ${rest - 10} more`] : [])].join("\n")).on_click(() => setShared("bots.folded", false)).child(`+${rest}`)));
}

export function renderSidebar(v, t) {
  const started = Date.now();
  const rail = (v.width ?? 999) < 160;
  const s = snapshot(v);
  const front = v.shown(), room = s.get("bots.view") === true ? s.get("bots.room") ?? null : null;
  const folded = Boolean(s.get("bots.folded"));
  const root = v_flex().id("bots-side").size_full().text_color(t.foreground)
    .on_size_change((size, cx) => { v.width = size.width; cx.notify(); })
    // A row dragged past the list's edge can still be let go anywhere in the section.
    .on_mouse_up("left", (_e, cx) => v.dragUp(cx));
  const limit = v.listMax ?? LIMITS.lines;
  const showMore = (cx) => { v.listMax = limit + LIMITS.lines; cx.notify(); };
  if (rail) {
    const bots = v.entries(s).filter((e) => e.kind === "bot");
    return root.child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().pt(6).gap(2)
      .children(setupCard(v, t, "rail"))
      .children(bots.slice(0, limit).map(({ b }) => {
        const cell = h_flex().id(`side-${b.slug}`).h(44).flex_none().items_center().justify_center().rounded(8).cursor_pointer().hover((x) => x.bg(t.hover))
          .on_click(() => openPanel({ slug: b.slug }, b.name));
        try { return cell.child(face(v, b, t, 28, t.chrome, s)); } catch (e) { return cell.tooltip(`${b.name}: ${e?.message ?? e}`).child("!"); }
      }))
      .when(bots.length > limit, (el) => el.child(h_flex().id("side-showmore").h(28).flex_none().items_center().justify_center().cursor_pointer().text_size(11).text_color(t.dim)
        .on_click((_e, cx) => showMore(cx)).child(`+${bots.length - limit}`))));
  }
  const q = v.searching ? v.query.value().trim() : "";
  const list = q ? v.results(s) : v.rows(s);
  const filters = (s.get("bots.hidePaused") ? 1 : 0) + (s.get("bots.hideSleeping") ? 1 : 0);
  const anyOpen = v.bots.some((b) => Boolean((s.get("bots.unfolded") ?? {})[b.slug]));
  const hiddenPaused = q && s.get("bots.hidePaused") ? v.bots.filter((b) => b.paused && (matchOf(b.name, q) || matchOf(v.purpose[b.slug] ?? "", q))).length : 0;
  const rows = [];
  const drop = v.drag?.active ? v.drag.drop : null;
  // Where a dragged row would land: set in when that is inside a folder.
  const dropLine = () => div().h(2).mx(8).when(Boolean(drop?.folder), (el) => el.ml(24)).flex_none().rounded(2).bg(t.accent);
  let lines = 0, drawn = 0;
  // What the search has selected is always listed.
  const least = q ? (v.searchAt ?? 0) + 1 : 1;
  for (let i = 0; !folded && i < list.length && (lines < limit || i < least); i++, drawn++) {
    const e = list[i], key = e.kind === "folder" ? `side-folder-${e.folder.id}` : e.kind === "bot" ? `side-${e.b.slug}` : `side-group-${e.g.id}`;
    if (drop?.line === i) rows.push(dropLine());
    const ctx = { front, room, snap: s, searching: Boolean(q), match: e.match ?? null, snippet: e.snippet ?? null };
    let row;
    lines += 1;
    if (Date.now() - started > LIMITS.ms) row = plainRow(t, key, e.name, openOf(v, e));
    else {
      try {
        row = e.kind === "folder" ? folderRow(v, e, t, ctx) : e.kind === "bot" ? botRow(v, e.b, t, ctx) : groupRow(v, e.g, t, ctx);
        if (e.kind === "bot" && !q) lines += nestedCount(v, e.b, s);
      } catch (err) { row = plainRow(t, key, e.name, openOf(v, e), String(err?.message ?? err)); }
    }
    if (e.in && !q) row = div().flex_none().pl(14).child(row);
    rows.push(q && i === (v.searchAt ?? 0) ? div().flex_none().rounded(8).border_1().border_color(t.accent).child(row) : row);
  }
  if (drop?.line === list.length && drawn === list.length) rows.push(dropLine());
  if (!folded && drawn < list.length) rows.push(h_flex().id("side-showmore").h(28).px(8).flex_none().items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
    .hover((x) => x.bg(t.hover)).on_click((_e, cx) => showMore(cx)).child(`Show ${list.length - drawn} more`));
  return root
    .child(h_flex().h(32).mt(4).pl(8).pr(8).gap(2).flex_none().items_center()
      .child(h_flex().id("side-fold").flex_1().min_w(0).h(24).px(4).gap(6).items_center().rounded(6).cursor_pointer()
        .on_click(() => setShared("bots.folded", !folded))
        .child(ic(folded ? "chevron-right" : "chevron-down", 12, t.dim))
        .child(div().flex_none().text_size(12).font_semibold().text_color(t.muted).child("Bots"))
        .when(folded && v.bots.length > 0, (el) => el.child(preview(v, t, s))))
      .when(!folded && v.bots.length > 1, (el) => el
        .child(iconButton("side-search", "search", t, (cx) => v.toggleSearch(cx)).tooltip("Search bots"))
        .child(div().relative().child(iconButton("side-sort", "sliders", t, () => v.optionsMenu()).tooltip("Sort and filter"))
          .when(filters > 0, (x) => x.child(h_flex().absolute().right(-2).top(-2).size(11).rounded(11).bg(t.accent).items_center().justify_center().text_size(8).text_color("#ffffff").child(String(filters)))))
        .child(iconButton("side-collapse", anyOpen ? "chevrons-down-up" : "chevrons-up-down", t, (cx) => { v.foldAll(!anyOpen, cx); cx.notify(); }).tooltip(anyOpen ? "Collapse all bots" : "Expand all bots")))
      .child(iconButton("side-new", "plus", t, () => v.addMenu()).tooltip("New bot or group")))
    // What is missing before bots can run, and bots that can't be read.
    .when(!folded, (el) => el.children(setupCard(v, t, "side")))
    // The search field slides open under the heading.
    .when(!folded, (el) => el.child(div().id("side-searchslot").flex_none().overflow_hidden().h(v.searching ? 34 : 0).transition("height", QUICK)
      .when(Boolean(v.searching), (slot) => slot.child(h_flex().id("side-searchbox").mx(8).mb(4).h(28).pl(8).pr(4).gap(4).flex_none().items_center().rounded(7).border_1().border_color(t.input)
        .on_key_down((e, cx) => v.searchKey(e, cx))
        .child(Input.new(v.query).h_full().flex_1().text_size(12))
        .when(Boolean(q), (x) => x.child(iconButton("side-search-clear", "x", t, (cx) => { v.query.set_value(""); v.searchAt = 0; cx.notify(); })))))))
    // Before the bots are read there is no welcome: a spinner, or why they couldn't be.
    .when(!folded && v.bots.length === 0 && !v.listed, (el) => el.child(v_flex().h(ROW).flex_none().child(awaited(t, v.listError))))
    .when(!folded && v.bots.length === 0 && v.listed && Boolean(v.listError) && !v.problems.length, (el) => el.child(div().px(12).py(6).flex_none().text_size(12).text_color(t.ansi1).child(v.listError)))
    .when(!folded && v.bots.length === 0 && v.listed && !v.listError, (el) => el.child(v_flex().mx(8).p(12).gap(8).rounded(10).border_1().border_color(t.border)
      .child(h_flex().children(["A1", "E1", "M1"].map((id, n) => div().ml(n ? -4 : 0).rounded(7).border(2).border_color(t.chrome).child(picture(id, TILES[n * 3][1], 20)))))
      .child(div().text_size(13).font_semibold().child("Your AI teammate"))
      .child(h_flex().gap(6).child(button("side-first", "+ New bot", t, () => newBotDialog(), true)).child(button("side-templates", "Templates", t, () => templatesDialog())))))
    .when(!folded && v.bots.length > 0, (el) => el.child(v_flex().id("bots-list").flex_1().min_h(0).overflow_y_scrollbar().px(6).gap(2)
      // Leaving the list keeps a drag: at its edge the pointer goes out and back in.
      .on_mouse_move((e, cx) => v.dragMove(e, cx)).on_mouse_up("left", (_e, cx) => v.dragUp(cx)).on_hover((inside, cx) => v.dragHover(inside, cx))
      .when(list.length === 0, (x) => x.child(h_flex().px(8).py(6).gap(6).text_size(12).text_color(t.dim)
        .child(q ? "No matches" : "All bots are paused and hidden.")
        .when(Boolean(q), (y) => y.child(div().id("side-nomatch-clear").cursor_pointer().text_color(t.muted).on_click((_e, cx) => { v.query.set_value(""); cx.notify(); }).child("· Clear search")))))
      .children(rows)
      .when(hiddenPaused > 0, (x) => x.child(h_flex().px(8).py(4).gap(6).text_size(11.5).text_color(t.dim)
        .child(`${hiddenPaused} paused ${hiddenPaused === 1 ? "match" : "matches"}`)
        .child(div().id("side-show-paused").cursor_pointer().text_color(t.muted).on_click(() => setShared("bots.hidePaused", false)).child("· Show"))))));
}

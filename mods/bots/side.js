// The Bots section of the sidebar, drawn from the state main.js keeps (`v`, its sidebar copy):
// every bot and group as a row, a bot's chats and workers nested under it when it is unfolded,
// search, the options, and a preview of faces when the whole section is folded.

import { div } from "gpui-kit";
import { v_flex, h_flex, Input, HoverCard } from "gpui-base";
import { run, shared, setShared } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import { ORANGE, CLEAR, TILES, QUICK, clip, ago, ic, picture, button, iconButton, lookOf, spinner } from "./ui.js";
import { openPanel, openRoom, newBotDialog, templatesDialog } from "./nav.js";
import { roomChats } from "./groups.js";

/** What a row and what one nested line take of the section's height. */
export const ROW = 46, SUB = 25;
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

// ---- a bot's row ----

/**
 * A bot's second line, as Orca orders it: paused, an agent asking, what needs you, a usage limit,
 * what it is doing now, its workers, what it last said, what it waits for, else what it is for.
 * Returns [text, strong?].
 */
export function lineOf(v, b) {
  const n = v.needs(b), st = S.overall(b);
  if (b.paused) return ["Paused", false];
  const asking = S.termsOf(b).find((t) => t.status === "blocked");
  if (asking) return [asking.labels?.worker ? "A worker asks for your approval" : "Wants your approval", true];
  if (n) return [n === 1 ? "1 needs you" : `${n} need you`, true];
  const limit = (shared("bots.limit") ?? {})[b.slug];
  if (limit) return [limit.reset ? `${limit.continued ? "Continued" : "Continues"} at ${hhmm(limit.reset)}` : "Hit its usage limit", false];
  if (st === "starting") return ["Reading your message", false];
  const at = S.chatsOf(b).find((c) => S.statusOf(b, c.id) === "working");
  if (at) return [v.liveStep?.[b.slug] || (at.id === S.HOME ? "Replying" : `Replying in ${at.title}`), false];
  const live = (v.workersBy[b.slug] ?? []).filter(W.workerLive).length;
  if (live) return [`${live} working`, false];
  const said = (shared("bots.last") ?? {})[b.slug]?.text;
  if (said) return [said, false];
  const wait = v.waitsBy?.[b.slug];
  if (wait) return [`Waiting for ${wait.name} · until ${hhmm(wait.at)}`, false];
  return [v.purpose[b.slug] || "Idle", false];
}

// The bot's picture with the mark Orca puts on its corner: a question for needs-you, a gauge for a usage limit, a grey dot for paused.
export function face(v, b, t, size, ring) {
  const tile = picture(lookOf(b), size);
  const mark = v.needs(b) ? ["?", ORANGE] : (shared("bots.limit") ?? {})[b.slug] ? ["!", AMBER] : b.paused ? ["", t.dim] : null;
  if (!ring || !mark) return tile;
  const d = Math.max(11, Math.round(size * 0.4));
  return div().relative().size(size).flex_none().child(tile)
    .child(h_flex().absolute().right(-3).bottom(-3).size(d).rounded(d).border(2).border_color(ring).bg(mark[1]).items_center().justify_center()
      .text_size(d * 0.62).font_bold().text_color("#ffffff").child(mark[0]));
}

// What shows when the pointer rests on a bot's row (Orca's hover card).
function card(v, b, t) {
  const [line] = lineOf(v, b), st = S.overall(b), last = (shared("bots.last") ?? {})[b.slug];
  const asks = (v.itemsBy[b.slug] ?? []).filter((i) => i.status === "needs_you" && !i.snoozed);
  const blocked = S.termsOf(b).filter((x) => x.status === "blocked").length;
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
      .when(blocked > 0, (x) => x.child(div().pl(13).text_size(12).text_color(t.muted).child(blocked === 1 ? "An agent · Wants your approval" : `${blocked} agents · Want your approval`)))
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

/** A bot's chats in the order they are listed: Home first, then the ones asking, the ones replying, then the newest. */
export function chatsIn(b) {
  const rank = (c) => (c.id === S.HOME ? 0 : S.statusOf(b, c.id) === "blocked" ? 1 : busy(S.statusOf(b, c.id)) ? 2 : 3);
  return [...S.chatsOf(b)].sort((x, y) => rank(x) - rank(y) || String(y.created ?? "").localeCompare(String(x.created ?? "")));
}
/** A bot's workers as its row lists them: the live ones, then two finished (eight more on request). Sleeping ones can be hidden. */
export function workersIn(v, b) {
  const all = v.workersBy[b.slug] ?? [];
  const live = all.filter(W.workerLive), rest = all.filter((w) => !W.workerLive(w));
  if (shared("bots.hideSleeping")) return { shown: live, more: 0, extra: false };
  const extra = Boolean(v.moreWorkers?.[b.slug]);
  const shown = [...live, ...rest.slice(0, extra ? 10 : 2)];
  return { shown, more: all.length - shown.length, extra };
}
/** How many nested lines a bot shows now. */
export function nestedCount(v, b) {
  if (!v.unfolded(b.slug)) return 0;
  const w = workersIn(v, b);
  return chatsIn(b).length + w.shown.length + (w.more > 0 || w.extra ? 1 : 0);
}

function nested(v, b, t, last) {
  const w = workersIn(v, b);
  const live = (v.workersBy[b.slug] ?? []).filter(W.workerLive);
  const asked = live.filter((x) => x.status === "asked").length;
  const trail = asked || live.length ? [asked ? `${asked} ${asked === 1 ? "needs" : "need"} you` : "", live.length - asked ? `${live.length - asked} running` : ""].filter(Boolean).join(" · ") : "";
  return [
    ...chatsIn(b).map((c) => {
      const cs = S.statusOf(b, c.id);
      return sub(`side-chat-${b.slug}-${c.id}`, c.id === S.HOME ? "house" : c.past ? "history" : "message-square", c.title,
        c.id === S.HOME ? trail || (last?.at ? ago(last.at) : "") : "", cs === "blocked" || busy(cs) ? cs : "", t,
        () => openPanel({ slug: b.slug, chat: c.id }, b.name), () => v.chatMenu(b, c), false);
    }),
    ...w.shown.map((x) => sub(`side-worker-${b.slug}-${x.n}`, "git-branch", x.title, x.status === "finished" ? "done" : x.status === "stopped" ? "stopped" : "", x.status, t,
      () => { const term = W.workerTerm(b, x.n); if (term) run("terminal.peek", { terminal: term.address }); else openPanel({ slug: b.slug, side: "home" }, b.name); }, null, false)),
    ...(w.more > 0 || w.extra ? [h_flex().id(`side-more-${b.slug}`).h(SUB - 1).ml(27).pl(24).flex_none().items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { v.moreWorkers[b.slug] = !w.extra; v.fit(cx); cx.notify(); })
      .child(w.extra ? "Show fewer" : `Show ${Math.min(w.more, 8)} more ${Math.min(w.more, 8) === 1 ? "worker" : "workers"}`)] : []),
  ];
}

function botRow(v, b, t, ctx) {
  const on = ctx.front?.slug === b.slug, last = (shared("bots.last") ?? {})[b.slug];
  const st = S.overall(b), working = busy(st) && !v.needs(b);
  const unread = v.unread(b), [line, strong] = ctx.snippet ? [ctx.snippet, false] : lineOf(v, b);
  const open = v.unfolded(b.slug), renaming = v.renaming === b.slug;
  const flash = v.flash?.key === b.slug && v.flash.until > Date.now();
  const tips = v.suggBy?.[b.slug] ?? 0;
  // What its workers want most, shown on the fold strip while it is folded.
  const live = (v.workersBy[b.slug] ?? []).filter(W.workerLive);
  const worst = live.some((w) => w.status === "asked") ? "asked" : live.length ? "running" : "";
  const dragging = v.drag?.active && v.drag.key === b.slug;
  const main = h_flex().id(`side-${b.slug}`).h(ROW - 2).pl(6).gap(8).flex_none().items_center().rounded(8).cursor_pointer()
    .bg(on ? t.selected : flash ? t.hover : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
    .when(Boolean(b.paused) || dragging, (el) => el.opacity(dragging ? 0.45 : 0.6))
    .on_click((e) => { if (Date.now() - (v.dragged ?? 0) < 350 || renaming) return; if (e?.click_count === 2) v.startRename(b.slug, b.name); else openPanel({ slug: b.slug }, b.name); })
    .on_mouse_down("left", (e) => v.dragDown(b.slug, e))
    .on_mouse_down("right", () => v.botMenu(b))
    .child(v.drag || renaming ? face(v, b, t, 32, on ? t.selected : t.chrome)
      // Resting the pointer on its picture shows the bot's card (Orca shows it for the whole row; here a press on the row stays the row's own).
      : HoverCard.new(`hover-${b.slug}`).trigger(face(v, b, t, 32, on ? t.selected : t.chrome)).content(card(v, b, t)).open_delay(550).close_delay(120).anchor("top_right"))
    .child(v_flex().flex_1().min_w(0)
      .child(h_flex().gap(6).items_center()
        .child(renaming
          ? div().flex_1().min_w(0).h(20).px(4).flex().items_center().rounded(5).border_1().border_color(t.accent).bg(t.background).child(Input.new(v.renameInput).h_full().w_full().text_size(12.5))
          : div().flex_1().min_w(0).text_size(13).text_color(unread || on ? t.foreground : t.muted)
            .when(unread, (x) => x.font_semibold()).when(!unread, (x) => x.font_medium()).child(ctx.match ? marked(b.name, ctx.match, t, t.foreground) : div().truncate().child(b.name)))
        .when(tips > 0 && !renaming, (x) => x.child(h_flex().id(`side-tips-${b.slug}`).gap(2).flex_none().items_center().text_size(10.5).text_color(AMBER)
          .tooltip(`${tips} new ${tips === 1 ? "suggestion" : "suggestions"} · click to see`).on_click(() => openPanel({ slug: b.slug, side: "home" }, b.name))
          .child(ic("lightbulb", 11, AMBER)).child(String(tips))))
        .when(unread && !renaming, (x) => x.child(div().size(6).rounded(6).flex_none().bg(t.foreground)))
        .when(Boolean(last?.at) && !working && !unread && !renaming, (x) => x.child(div().flex_none().text_size(10.5).text_color(t.dim).child(ago(last.at)))))
      .child(div().text_size(12).truncate().text_color(strong ? t.foreground : b.paused ? t.dim : t.muted).child(line)))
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
  const lines = open || moving ? nested(v, b, t, last) : [];
  return v_flex().flex_none().child(main)
    .child(v_flex().id(`side-nest-${b.slug}`).flex_none().overflow_hidden().h(open ? nestedCount(v, b) * SUB : 0).transition("height", QUICK).gap(1).children(lines));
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
  const chats = roomChats(g); // the room and its threads
  const needs = members.some((b) => chats.some((c) => S.statusOf(b, c) === "blocked")), working = members.some((b) => chats.some((c) => busy(S.statusOf(b, c))));
  const unread = (g.latest?.at ?? 0) > ((shared("bots.seen") ?? {})[`g:${g.id}`] ?? 0) && !on;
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
          ? div().flex_1().min_w(0).h(20).px(4).flex().items_center().rounded(5).border_1().border_color(t.accent).bg(t.background).child(Input.new(v.renameInput).h_full().w_full().text_size(12.5))
          : div().flex_1().min_w(0).text_size(13).truncate().text_color(unread || on ? t.foreground : t.muted).when(unread, (x) => x.font_semibold()).when(!unread, (x) => x.font_medium())
            .child(ctx.match ? marked(g.name, ctx.match, t, t.foreground) : g.name))
        .when(needs, (x) => x.child(div().size(7).rounded(7).flex_none().bg(ORANGE)))
        .when(!needs && unread, (x) => x.child(div().size(6).rounded(6).flex_none().bg(t.foreground)))
        .when(Boolean(g.latest?.at) && !needs && !unread && !working, (x) => x.child(div().flex_none().text_size(10.5).text_color(t.dim).child(ago(g.latest.at)))))
      .child(div().text_size(12).truncate().text_color(t.muted).child(second)))
    .when(working && !needs, (x) => x.child(spinner(12, t.working)));
}

// ---- the section ----

/** How tall the section is for what it shows now, in pixels (up to about nine rows; past that it scrolls). */
export function heightOf(v) {
  if (shared("bots.folded")) return 40;
  if (!v.bots.length) return 152;
  const list = v.searching && v.query.value().trim() ? v.results() : v.entries();
  const rows = list.reduce((sum, e) => sum + ROW + (e.kind === "bot" && !v.searching ? nestedCount(v, e.b) * SUB : 0), 0);
  return 40 + (v.searching ? 34 : 0) + Math.max(34, Math.min(rows, 9 * ROW)) + 4;
}

// The faces shown beside "Bots" while the section is folded: who needs you, who has news, who is working.
function preview(v, t) {
  const rank = (b) => (v.needs(b) ? 0 : v.unread(b) ? 1 : busy(S.overall(b)) ? 2 : 3);
  const sorted = [...v.bots].sort((a, b) => rank(a) - rank(b));
  const fit = Math.max(1, Math.min(5, Math.floor(((v.width ?? 300) - 120) / 24)));
  const shown = sorted.slice(0, fit), rest = sorted.length - shown.length;
  return h_flex().gap(4).flex_none().items_center()
    .children(shown.map((b) => div().id(`side-face-${b.slug}`).relative().size(20).flex_none().cursor_pointer().tooltip(`${b.name} · ${lineOf(v, b)[0]}`)
      .on_click(() => openPanel({ slug: b.slug }, b.name)).child(picture(lookOf(b), 20))
      .when(v.needs(b) > 0, (el) => el.child(div().absolute().right(-2).bottom(-2).size(8).rounded(8).border(1.5).border_color(t.chrome).bg(ORANGE)))
      .when(!v.needs(b) && v.unread(b), (el) => el.child(div().absolute().right(-2).bottom(-2).size(8).rounded(8).border(1.5).border_color(t.chrome).bg(t.foreground)))
      .when(!v.needs(b) && !v.unread(b) && busy(S.overall(b)), (el) => el.child(div().absolute().right(-3).bottom(-3).child(spinner(9, t.working))))))
    .when(rest > 0, (el) => el.child(h_flex().id("side-face-more").size(20).rounded(20).flex_none().items_center().justify_center().bg(t.surface).text_size(9.5).text_color(t.muted)
      .cursor_pointer().tooltip(sorted.slice(fit).map((b) => `${b.name} · ${lineOf(v, b)[0]}`).join("\n")).on_click(() => setShared("bots.folded", false)).child(`+${rest}`)));
}

export function renderSidebar(v, t) {
  const rail = (v.width ?? 999) < 160;
  const front = v.shown(), room = shared("bots.view") === true ? shared("bots.room") ?? null : null;
  const folded = Boolean(shared("bots.folded"));
  const root = v_flex().id("bots-side").size_full().text_color(t.foreground)
    .on_size_change((size, cx) => { v.width = size.width; cx.notify(); });
  if (rail) return root.child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().pt(6).gap(2).children(v.entries().filter((e) => e.kind === "bot").map(({ b }) =>
    h_flex().id(`side-${b.slug}`).h(44).flex_none().items_center().justify_center().rounded(8).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click(() => openPanel({ slug: b.slug }, b.name)).child(face(v, b, t, 28, t.chrome)))));
  const q = v.searching ? v.query.value().trim() : "";
  const list = q ? v.results() : v.entries();
  const filters = (shared("bots.hidePaused") ? 1 : 0) + (shared("bots.hideSleeping") ? 1 : 0);
  const anyOpen = v.bots.some((b) => v.unfolded(b.slug));
  const hiddenPaused = q && shared("bots.hidePaused") ? v.bots.filter((b) => b.paused && (matchOf(b.name, q) || matchOf(v.purpose[b.slug] ?? "", q))).length : 0;
  const rows = [];
  list.forEach((e, i) => {
    // Where a dragged row would land.
    if (v.drag?.active && v.drag.target === i) rows.push(div().h(2).mx(8).flex_none().rounded(2).bg(t.accent));
    const ctx = { front, room, searching: Boolean(q), match: e.match ?? null, snippet: e.snippet ?? null };
    const row = e.kind === "bot" ? botRow(v, e.b, t, ctx) : groupRow(v, e.g, t, ctx);
    rows.push(q && i === (v.searchAt ?? 0) ? div().flex_none().rounded(8).border_1().border_color(t.accent).child(row) : row);
  });
  if (v.drag?.active && v.drag.target === list.length) rows.push(div().h(2).mx(8).flex_none().rounded(2).bg(t.accent));
  return root
    .child(h_flex().h(32).mt(4).pl(8).pr(8).gap(2).flex_none().items_center()
      .child(h_flex().id("side-fold").flex_1().min_w(0).h(24).px(4).gap(6).items_center().rounded(6).cursor_pointer()
        .on_click(() => setShared("bots.folded", !folded))
        .child(ic(folded ? "chevron-right" : "chevron-down", 12, t.dim))
        .child(div().flex_none().text_size(12).font_semibold().text_color(t.muted).child("Bots"))
        .when(folded && v.bots.length > 0, (el) => el.child(preview(v, t))))
      .when(!folded && v.bots.length > 1, (el) => el
        .child(iconButton("side-search", "search", t, (cx) => v.toggleSearch(cx)).tooltip("Search bots"))
        .child(div().relative().child(iconButton("side-sort", "sliders", t, () => v.optionsMenu()).tooltip("Sort and filter"))
          .when(filters > 0, (x) => x.child(h_flex().absolute().right(-2).top(-2).size(11).rounded(11).bg(t.accent).items_center().justify_center().text_size(8).text_color("#ffffff").child(String(filters)))))
        .child(iconButton("side-collapse", anyOpen ? "chevrons-down-up" : "chevrons-up-down", t, (cx) => { v.foldAll(!anyOpen, cx); cx.notify(); }).tooltip(anyOpen ? "Collapse all bots" : "Expand all bots")))
      .child(iconButton("side-new", "plus", t, () => v.addMenu()).tooltip("New bot or group")))
    // The search field slides open under the heading.
    .when(!folded, (el) => el.child(div().id("side-searchslot").flex_none().overflow_hidden().h(v.searching ? 34 : 0).transition("height", QUICK)
      .when(Boolean(v.searching), (slot) => slot.child(h_flex().id("side-searchbox").mx(8).mb(4).h(28).pl(8).pr(4).gap(4).flex_none().items_center().rounded(7).border_1().border_color(t.input)
        .on_key_down((e, cx) => v.searchKey(e, cx))
        .child(Input.new(v.query).h_full().flex_1().text_size(12))
        .when(Boolean(q), (x) => x.child(iconButton("side-search-clear", "x", t, (cx) => { v.query.set_value(""); v.searchAt = 0; cx.notify(); })))))))
    .when(!folded && v.bots.length === 0, (el) => el.child(v_flex().mx(8).p(12).gap(8).rounded(10).border_1().border_color(t.border)
      .child(h_flex().children(["A1", "E1", "M1"].map((id, n) => div().ml(n ? -4 : 0).rounded(7).border(2).border_color(t.chrome).child(picture(id, TILES[n * 3][1], 20)))))
      .child(div().text_size(13).font_semibold().child("Your AI teammate"))
      .child(h_flex().gap(6).child(button("side-first", "+ New bot", t, () => newBotDialog(), true)).child(button("side-templates", "Templates", t, () => templatesDialog())))))
    .when(!folded && v.bots.length > 0, (el) => el.child(v_flex().id("bots-list").flex_1().min_h(0).overflow_y_scrollbar().px(6).gap(2)
      .on_mouse_move((e, cx) => v.dragMove(e, cx)).on_mouse_up("left", (_e, cx) => v.dragUp(cx)).on_hover((inside, cx) => { if (!inside) v.dragCancel(cx); })
      .when(list.length === 0, (x) => x.child(h_flex().px(8).py(6).gap(6).text_size(12).text_color(t.dim)
        .child(q ? "No matches" : "All bots are paused and hidden.")
        .when(Boolean(q), (y) => y.child(div().id("side-nomatch-clear").cursor_pointer().text_color(t.muted).on_click((_e, cx) => { v.query.set_value(""); cx.notify(); }).child("· Clear search")))))
      .children(rows)
      .when(hiddenPaused > 0, (x) => x.child(h_flex().px(8).py(4).gap(6).text_size(11.5).text_color(t.dim)
        .child(`${hiddenPaused} paused ${hiddenPaused === 1 ? "match" : "matches"}`)
        .child(div().id("side-show-paused").cursor_pointer().text_color(t.muted).on_click(() => setShared("bots.hidePaused", false)).child("· Show"))))));
}

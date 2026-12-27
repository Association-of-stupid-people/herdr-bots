// The Bots section of the sidebar, drawn from the state main.js keeps (`v`, its sidebar copy):
// every bot and group as a row, a bot's chats and workers nested under it when it is unfolded,
// search, the options, and a preview of faces when the whole section is folded.
//
// The runtime stops a render that runs too long, and other mods make each element call dearer,
// so a render reads the host once (`snapshot`), draws a bounded number of lines, builds a hover
// card only for the row under the pointer, and past its time budget draws plain rows.

import { div } from "gpui-kit";
import { v_flex, h_flex, HoverCard } from "gpui-base";
import { notify, run, shared, setShared, terminals, theme } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import { ORANGE, CLEAR, TILES, QUICK, clip, ago, dayTime, ic, picture, lookOf, spinner, setupCard, setupHeight, awaited } from "./ui.js";
import { TEXT, SPACE, RADIUS, tones, cut, inView, button, iconButton, textField, listRow, emptyState } from "./kit.js";
import { openPanel, openRoom, newBotDialog, templatesDialog } from "./nav.js";
import { findable } from "./screens.js";
import * as Trash from "./trash.js";
import { undoState, undoLines } from "./undo.js";
import { time } from "./time.js";

/** What a row and what one nested line take of the section's height: the kit's rows (44 and 24) and what parts them. */
export const ROW = 46, SUB = 25;
// Rows sit two apart, a bot's nested lines right under it and one apart.
const APART = { row: 2, afterLines: 3, line: 1 };
// Where a row's content starts and ends: the face sits 6 px in, and a fold button reaches the edge.
const FLUSH = [5, 0], ENDED = [5, 7];
/** What one render may cost: the lines (rows and nested ones) listed before "Show more", and the time before rows go plain. */
export const LIMITS = { lines: 60, chats: 8, liveWorkers: 10, ms: 50 };
const busy = (s) => s === "working" || s === "starting";
const dot = (color, size = 7) => div().size(size).rounded(size).flex_none().bg(color);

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
function marked(text, m, t) {
  if (!m || plain(text).length !== String(text).length) return text;
  return h_flex().min_w(0).child(div().flex_none().child(text.slice(0, m[0])))
    .child(div().flex_none().font_semibold().text_color(t.foreground).child(text.slice(m[0], m[1]))).child(cut(div()).child(text.slice(m[1])));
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
  // With no terminal (most bots, most of the time) there is no status to work out: nothing is built for it.
  // (Except OpenCode: its turn runs at the service, with or without a terminal here.)
  const byChat = terms.length ? new Map() : null;
  for (const t of terms) if (own(t) && !byChat.has(t.labels.chat ?? S.HOME)) byChat.set(t.labels.chat ?? S.HOME, t);
  const statusOf = (chat) => {
    if (driver === "opencode") return S.statusOf(b, chat); // its terminal doesn't say
    const t = byChat?.get(chat);
    if (!t) return null;
    return typeof t.status === "string" ? t.status : driver === "claude" ? "starting" : "idle";
  };
  let chats = null;
  const chatList = () => (chats ??= S.chatsOf(b).filter(Boolean));
  const all = terms.length || driver === "opencode" ? new Set([...S.allChats(b).filter(Boolean).map((c) => statusOf(c.id)), ...terms.filter((t) => !own(t)).map(S.statusAt)]) : null;
  const workers = v.workersBy[b.slug] ?? [], live = workers.filter(W.workerLive);
  const asks = (v.itemsBy[b.slug] ?? []).filter((i) => i.status === "needs_you" && !i.snoozed);
  const ask = s.get("bots.ask");
  let sorted = null;
  return {
    terms, statusOf, workers, live, asks,
    get chats() { return chatList(); },
    needs: asks.length + terms.filter((t) => S.statusAt(t) === "blocked").length + (ask?.slug === b.slug ? ask.n : 0),
    overall: all ? ORDER.find((x) => all.has(x)) ?? null : null,
    last: (s.get("bots.last") ?? {})[b.slug],
    limit: (s.get("bots.limit") ?? {})[b.slug],
    unfolded: Boolean((s.get("bots.unfolded") ?? {})[b.slug]),
    /** Home first, then the ones asking, the ones replying, then the newest. */
    sortedChats() {
      if (!sorted) {
        const ranked = chatList().map((c) => { const st = statusOf(c.id); return [c.id === S.HOME ? 0 : st === "blocked" ? 1 : busy(st) ? 2 : 3, String(c.created ?? ""), c]; });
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
  const asking = info.terms.find((t) => S.statusAt(t) === "blocked");
  if (asking) {
    const worker = Boolean(asking.labels?.worker);
    if (v.asksWhat?.[asking.address]?.question) return [worker ? "A worker has a question" : "Has a question", true];
    return [worker ? "A worker asks for your approval" : "Wants your approval", true];
  }
  if (n) return [n === 1 ? "1 needs you" : `${n} need you`, true];
  const limit = info.limit;
  if (limit) return [`Usage limit · ${!limit.reset ? "send a message to go on" : `${limit.continued ? "continued" : "continues"} ${limit.reset - Date.now() > 72000000 ? dayTime(limit.reset) : `at ${time(limit.reset)}`}`}`, false, tones(theme()).warn];
  if (info.overall === "starting") return ["Reading your message", false];
  const at = info.chats.find((c) => info.statusOf(c.id) === "working");
  if (at) return [v.liveStep?.[b.slug] || (at.id === S.HOME ? "Replying" : `Replying in ${at.title}`), false];
  if (info.live.length) return [`${info.live.length} working`, false];
  const said = info.last?.text;
  if (said) return [said, false];
  const wait = v.waitsBy?.[b.slug];
  if (wait) return [`Waiting for ${wait.name} · until ${time(wait.at)}`, false];
  return [v.purpose[b.slug] || "Idle", false];
}

// The bot's picture with the mark Orca puts on its corner: a question for needs-you, a gauge for a usage limit, a grey dot for paused.
export function face(v, b, t, size, ring, s) {
  const tile = picture(lookOf(b), size);
  if (!ring) return tile;
  const info = (s ?? snapshot(v)).of(b);
  // Stopped on a usage limit: the picture fades and an amber gauge carries the row.
  const stopped = !info.needs && Boolean(info.limit);
  const mark = info.needs ? ["?", ORANGE] : stopped ? [ic("gauge", Math.round(size * 0.3), "#ffffff"), tones(t).warn] : b.paused ? ["", t.dim] : null;
  if (!mark) return tile;
  const d = Math.max(11, Math.round(size * 0.4));
  return div().relative().size(size).flex_none().child(stopped ? tile.opacity(0.4) : tile)
    .child(h_flex().absolute().right(-3).bottom(-3).size(d).rounded(d).border(2).border_color(ring).bg(mark[1]).items_center().justify_center()
      .text_size(d * 0.62).font_bold().text_color("#ffffff").child(mark[0]));
}

// What shows when the pointer rests on a bot's row (Orca's hover card).
function card(v, b, t, s) {
  const [line] = lineOf(v, b, s), info = s.of(b), st = info.overall, last = info.last;
  const asks = info.asks, sub = tones(t).sub;
  const waiting = info.terms.filter((x) => S.statusAt(x) === "blocked");
  const questions = waiting.filter((x) => v.asksWhat?.[x.address]?.question).length, blocked = waiting.length;
  const n = asks.length + blocked;
  return v_flex().w(288).p(SPACE.md).gap(SPACE.sm).rounded(RADIUS.lg).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground).text_size(TEXT.sm)
    .child(h_flex().gap(SPACE.sm).items_center()
      .child(picture(lookOf(b), 48))
      .child(v_flex().flex_1().min_w(0).gap(SPACE.hair)
        .child(cut(div()).text_size(TEXT.lg).font_semibold().child(b.name))
        .child(h_flex().gap(SPACE.xs).items_center().text_color(sub)
          .when(busy(st), (el) => el.child(spinner(10, t.working)))
          .child(cut(div()).child(b.paused ? "Paused" : busy(st) ? line : "Idle"))))
      .child(iconButton(`card-home-${b.slug}`, "house", `Open ${b.name}’s Home`, t, () => openPanel({ slug: b.slug }, b.name))))
    .when(Boolean(v.purpose[b.slug]), (el) => el.child(div().min_w(0).text_color(sub).child(clip(v.purpose[b.slug], 160))))
    .when(Boolean(last?.text), (el) => el.child(div().min_w(0).p(SPACE.sm).rounded(RADIUS.md).bg(t.surface).child(`${last.at ? `${ago(last.at)} · ` : ""}${last.text}`)))
    .when(n > 0, (el) => el.child(v_flex().gap(SPACE.xs)
      .child(listRow(`card-needs-${b.slug}`, t, { dense: true, strong: true, leading: dot(ORANGE), title: n === 1 ? "1 thing needs you" : `${n} things need you`, meta: "Review →", onPress: () => openPanel({ slug: b.slug, side: "home" }, b.name) }))
      .children(asks.slice(0, 3).map((i) => cut(div()).pl(SPACE.lg).text_color(sub).child(`#${i.n} ${i.title} · Waiting for your answer`)))
      .children([[questions, "Has a question", "Have a question"], [blocked - questions, "Wants your approval", "Want your approval"]].filter(([n]) => n > 0)
        .map(([n, one, many]) => div().pl(SPACE.lg).text_color(sub).child(n === 1 ? `An agent · ${one}` : `${n} agents · ${many}`)))
      .when(asks.length > 3, (x) => x.child(div().pl(SPACE.lg).text_color(sub).child(`+${asks.length - 3} more asks`)))));
}

// One nested line under a bot: a chat or a worker.
function subRow(id, icon, text, right, mark, t, action, menu, indent) {
  const tag = mark === "blocked" || mark === "asked" ? dot(ORANGE)
    : mark === "working" || mark === "starting" || mark === "running" || mark === "requested" ? spinner(10, t.working)
    : mark === "failed" || mark === "ended" ? div().flex_none().text_size(TEXT.xs).text_color(tones(t).danger).child("failed") : null;
  return listRow(id, t, { dense: true, muted: true, press: false, inset: ENDED, indent: indent + 27, leading: ic(icon, 12, t.muted), title: text,
    accessory: tag ?? undefined, meta: tag ? undefined : right || undefined, say: [text, mark, right].filter(Boolean).join(", "), onPress: action, onMenu: menu ?? undefined });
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
const moreLine = (id, text, t, action, indent) => listRow(id, t, { dense: true, muted: true, press: false, inset: ENDED, indent: indent + 45, title: text, onPress: action });

/** The lines under an unfolded bot: [[key, row, "line"]]. */
function nested(v, b, t, s, indent) {
  const info = s.of(b), last = info.last, w = workersIn(v, b, s), c = chatsIn(v, b, s);
  const asked = info.live.filter((x) => x.status === "asked").length, running = info.live.length - asked;
  const trail = [asked ? `${asked} ${asked === 1 ? "needs" : "need"} you` : "", running ? `${running} running` : ""].filter(Boolean).join(" · ");
  const toggle = (field, on) => (cx) => { (v[field] ??= {})[b.slug] = on; v.fit(cx); cx.notify(); };
  const out = [];
  for (const chat of c.shown) {
    const cs = info.statusOf(chat.id), key = `side-chat-${b.slug}-${chat.id}`;
    out.push([key, subRow(key, chat.id === S.HOME ? "house" : chat.past ? "history" : "message-square", chat.title,
      chat.id === S.HOME ? trail || (last?.at ? ago(last.at) : "") : "", cs === "blocked" || busy(cs) ? cs : "", t,
      () => openPanel({ slug: b.slug, chat: chat.id }, b.name), () => v.chatMenu(b, chat), indent), "line"]);
  }
  if (c.more > 0 || c.extra) out.push([`side-morechats-${b.slug}`, moreLine(`side-morechats-${b.slug}`, c.extra ? "Show fewer chats" : `Show ${c.more} more ${c.more === 1 ? "chat" : "chats"}`, t, toggle("moreChats", !c.extra), indent), "line"]);
  for (const x of w.shown) {
    const key = `side-worker-${b.slug}-${x.n}`;
    out.push([key, subRow(key, "git-branch", x.title, x.status === "finished" ? "done" : x.status === "stopped" ? "stopped" : "", x.status, t,
      () => { const term = W.workerTerm(b, x.n); if (term) run("terminal.peek", { terminal: term.address }); else openPanel({ slug: b.slug, side: "home" }, b.name); }, null, indent), "line"]);
  }
  if (w.more > 0 || w.extra) out.push([`side-more-${b.slug}`, moreLine(`side-more-${b.slug}`, w.extra ? "Show fewer" : `Show ${Math.min(w.more, 8)} more ${Math.min(w.more, 8) === 1 ? "worker" : "workers"}`, t, toggle("moreWorkers", !w.extra), indent), "line"]);
  return out;
}

// A row's name field while it is renamed: Enter and a click elsewhere keep it (main.js), Esc drops it.
const renameField = (v, t, key) => textField(`side-rename-${key}`, v.renameInput, t, { size: "sm", focused: true, label: "Name" })
  .on_key_down((e, cx) => { if (e.key === "escape") v.cancelRename(cx); });

// A row in its cheapest form (no picture, status or nested lines): past the time budget, or when drawing it failed.
function plainRow(t, id, name, open, why) {
  return listRow(id, t, { title: String(name), sub: " ", muted: true, press: false, inset: ENDED, indent: 40, onPress: open, say: String(name),
    tip: why ? `Couldn’t draw this row: ${why}` : undefined, accessory: why ? div().flex_none().text_size(TEXT.xs).text_color(tones(t).danger).child("error") : undefined });
}
const openOf = (v, e) => (cx) => (e.kind === "folder" ? v.foldFolder(e.folder.id, !e.folder.folded, cx) : e.kind === "bot" ? openPanel({ slug: e.b.slug }, e.b.name) : openRoom(e.g.id, e.g.name));

// The pointer may cross other rows on its way from a picture into the open card, so the card it left stays a moment.
const KEPT = 800;
function hovered(v, slug, cx) {
  if (v.hoverBot === slug) return;
  v.hoverKept = { slug: v.hoverBot, until: Date.now() + KEPT };
  v.hoverBot = slug; cx.notify();
}
const hasCard = (v, slug) => v.hoverBot === slug || (v.hoverKept?.slug === slug && Date.now() < v.hoverKept.until);

// A press on a row's name: not the end of a drag, and twice in a row renames it.
const pressed = (v, key, name, open) => (cx, e) => {
  if (Date.now() - (v.dragged ?? 0) < 350) return;
  if (e?.click_count === 2) v.startRename(key, name, cx); else open(cx);
};

function botRow(v, b, t, ctx) {
  const s = ctx.snap, info = s.of(b);
  const on = ctx.front?.slug === b.slug, last = info.last;
  const st = info.overall, working = busy(st) && !info.needs;
  const unread = v.unread(b, s), [line, strong, color] = ctx.snippet ? [ctx.snippet, false] : lineOf(v, b, s);
  const open = info.unfolded, renaming = v.renaming === b.slug;
  const flash = v.flash?.key === b.slug && v.flash.until > Date.now();
  const tips = v.suggBy?.[b.slug] ?? 0;
  // What its workers want most, shown on the fold button while it is folded.
  const worst = info.live.some((w) => w.status === "asked") ? "asked" : info.live.length ? "running" : "";
  const dragging = v.drag?.active && v.drag.key === b.slug;
  const avatar = v.drag || renaming ? face(v, b, t, 32, on ? t.selected : t.chrome, s)
    // Resting the pointer on its picture shows the bot's card (Orca shows it for the whole row; here a press on the row stays the row's own).
    : HoverCard.new(`hover-${b.slug}`).trigger(face(v, b, t, 32, on ? t.selected : t.chrome, s)).content(hasCard(v, b.slug) ? div().id(`hovercard-${b.slug}`).on_hover((inside, cx) => { if (inside) hovered(v, b.slug, cx); }).child(card(v, b, t, s)) : div()).open_delay(550).close_delay(120).anchor("top_right");
  const suggestions = tips > 0 && !renaming ? iconButton(`side-tips-${b.slug}`, "lightbulb", `${tips} new ${tips === 1 ? "suggestion" : "suggestions"} · click to see`, t, () => openPanel({ slug: b.slug, side: "home" }, b.name),
    { face: h_flex().items_center().text_size(TEXT.xs).text_color(tones(t).warn).child(ic("lightbulb", 11, tones(t).warn)).child(String(tips)) }).my(-8) : null; // 24 px to press, none of it added to the line: the row stays as high as its neighbours
  // The strip at the row's end: its working spinner, else what folds and unfolds it. A second Tab stop per bot
  // would cost as much as half a row, so the keyboard folds from the row itself: Right and Left.
  const flip = (cx) => { v.toggleFold(b.slug, cx); cx.notify(); };
  const fold = h_flex().id(`side-fold-${b.slug}`).w(20).h_full().flex_none().items_center().justify_center().rounded(RADIUS.sm).hover((x) => x.bg(t.hover))
    .tooltip(`${open ? "Fold" : "Unfold"} ${b.name} (${open ? "←" : "→"})`).on_mouse_down("left", (_e, cx) => cx.stop_propagation()) // the arrow's press is not the row's: no drag starts on it
    .on_click((_e, cx) => { cx.stop_propagation(); v.dragged = Date.now(); flip(cx); })
    .child(working ? spinner(12, t.working)
      : !open && worst === "asked" ? dot(ORANGE)
      : !open && worst === "running" ? spinner(10, t.working)
      : ic(open ? "chevron-down" : "chevron-right", 12, t.dim));
  const row = listRow(`side-${b.slug}`, t, {
    leading: avatar, title: renaming ? renameField(v, t, b.slug) : ctx.match ? marked(b.name, ctx.match, t) : b.name,
    sub: line, subColor: color ?? (strong ? t.foreground : undefined), strong: unread, muted: !(unread || on), selected: on,
    say: `${b.name}${unread ? ", new" : ""}, ${line}, ${open ? "unfolded" : "folded"}`, keys: open ? { left: flip } : { right: flip },
    accessory: [suggestions, unread && !renaming ? dot(t.foreground, 6) : null].filter(Boolean),
    meta: last?.at && !working && !unread && !renaming ? ago(last.at) : undefined,
    trailing: fold, passive: true, press: false, inset: FLUSH, show: ctx.lit ? "focus" : undefined, indent: ctx.indent,
    onDown: (e) => v.dragDown(b.slug, e),
    ...(renaming ? {} : { onPress: pressed(v, b.slug, b.name, () => openPanel({ slug: b.slug }, b.name)), onMenu: () => v.botMenu(b) }),
  });
  if (flash && !on) row.bg(t.hover);
  if (b.paused || dragging) row.opacity(dragging ? 0.45 : 0.6);
  // Only the row under the pointer gets its card built; the last one stays, as the pointer may move into it.
  row.on_hover((inside, cx) => { if (inside) hovered(v, b.slug, cx); });
  // Its chats and workers are rows of the list, under it.
  return [[`side-${b.slug}`, row, "row"], ...(open && !ctx.searching ? nested(v, b, t, s, ctx.indent) : [])];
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
  const row = listRow(`side-group-${g.id}`, t, {
    leading: div().size(32).flex_none().flex().items_center().justify_center().child(faces(members, 30, t, on ? t.selected : t.chrome)),
    title: renaming ? renameField(v, t, `g:${g.id}`) : ctx.match ? marked(g.name, ctx.match, t) : g.name,
    sub: second, strong: unread, muted: !(unread || on), selected: on, say: `Group ${g.name}${needs ? ", needs you" : unread ? ", new" : ""}, ${second}`,
    accessory: needs ? dot(ORANGE) : unread ? dot(t.foreground, 6) : undefined,
    meta: g.latest?.at && !needs && !unread && !working ? ago(g.latest.at) : undefined,
    trailing: working && !needs ? spinner(12, t.working) : undefined, passive: true, press: false, inset: ENDED, show: ctx.lit ? "focus" : undefined, indent: ctx.indent,
    onDown: (e) => v.dragDown(`g:${g.id}`, e),
    ...(renaming ? {} : { onPress: pressed(v, `g:${g.id}`, g.name, () => openRoom(g.id, g.name)), onMenu: () => v.groupMenu(g) }),
  });
  if (dragging) row.opacity(0.45);
  return [[`side-group-${g.id}`, row, "row"]];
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
    : h_flex().size(28).rounded(RADIUS.sm).items_center().justify_center().bg(t.surface).child(ic("folder", 15, t.muted));
  const under = needs ? (needs === 1 ? "1 needs you" : `${needs} need you`) : size;
  const row = listRow(`side-folder-${f.id}`, t, {
    // What needs the owner inside rings the faces.
    leading: h_flex().size(32).flex_none().items_center().justify_center().rounded(9).border(1.5).border_color(needs ? ORANGE : CLEAR).child(icon),
    title: renaming ? renameField(v, t, e.key) : f.name, sub: under, subColor: needs ? t.foreground : undefined,
    strong: unread, muted: !unread, selected: Boolean(into), say: `Folder ${f.name}, ${under}, ${shut ? "folded" : "unfolded"}`,
    accessory: unread && !renaming ? dot(t.foreground, 6) : undefined,
    trailing: h_flex().w(20).flex_none().justify_center().child(working ? spinner(12, t.working) : ic(shut ? "chevron-right" : "chevron-down", 12, tones(t).sub)), passive: true, press: false, inset: FLUSH,
    show: ctx.lit ? "focus" : undefined, indent: ctx.indent,
    onDown: (ev) => v.dragDown(e.key, ev),
    ...(renaming ? {} : { onPress: (cx) => { if (Date.now() - (v.dragged ?? 0) >= 350) v.foldFolder(f.id, !shut, cx); }, onMenu: () => v.folderMenu(f) }),
  });
  if (dragging) row.opacity(0.45);
  const add = `side-fadd-${f.id}`;
  return [[`side-folder-${f.id}`, row, "row"], ...(shut || n ? [] : [[add, moreLine(add, "+ Add bots or groups", t, () => v.folderAddMenu(f.id), 0), "line"]])];
}

// ---- the section ----

/** How tall the section is for what it shows now, in pixels (up to about nine rows; past that it scrolls). */
export function heightOf(v) {
  if (shared("bots.folded")) return 40 + undoHeight(v);
  const extra = setupHeight(v) + undoHeight(v);
  if (!v.bots.length) return (v.listed && !v.listError ? 180 : 40 + ROW + 4) + extra; // not read yet: no welcome card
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
  return h_flex().gap(SPACE.xs).flex_none().items_center()
    // A ring round a face that needs the owner; the border turns while it works.
    .children(shown.map((x) => iconButton(`side-face-${x.b.slug}`, "user-round", says(x), t, () => openPanel({ slug: x.b.slug }, x.b.name), { face:
      h_flex().relative().size(22).items_center().justify_center().rounded(RADIUS.sm).border(1.5).border_color(x.needs > 0 ? ORANGE : CLEAR).child(picture(lookOf(x.b), 20))
        .when(!x.needs && x.unread, (el) => el.child(div().absolute().right(-2).bottom(-2).size(8).rounded(8).border(1.5).border_color(t.chrome).bg(t.foreground)))
        .when(!x.needs && x.working, (el) => el.child(div().absolute().top(-3).left(-3).child(spinner(27, t.working)))) })))
    .when(rest > 0, (el) => el.child(iconButton("side-face-more", "ellipsis", [...sorted.slice(fit, fit + 10).map(says), ...(rest > 10 ? [`and ${rest - 10} more`] : [])].join("\n"), t, () => setShared("bots.folded", false),
      { face: div().text_size(TEXT.xs).text_color(tones(t).sub).child(`+${rest}`) })));
}

export function renderSidebar(v, t) {
  const started = Date.now();
  const rail = (v.width ?? 999) < 160;
  const s = snapshot(v);
  const front = v.shown(), room = s.get("bots.view") === true ? s.get("bots.room") ?? null : null;
  const folded = Boolean(s.get("bots.folded"));
  const root = findable(v_flex().id("bots-side"), "BotsSide", v).size_full().text_color(t.foreground).track_focus(v.sideFocus) // where the keyboard goes when a row goes
    .on_size_change((size, cx) => { v.width = size.width; cx.notify(); })
    // A row dragged past the list's edge can still be let go anywhere in the section.
    .on_mouse_up("left", (_e, cx) => v.dragUp(cx))
    // Any release ends a drag: the window hears those a control kept to itself, and those outside the
    // section, which move nothing. After the section's own, which drops the row.
    .on_window_mouse_up("left", (_e, cx) => cx.timer.after(0, (cx) => v.dragCancel(cx)))
    .when(Boolean(v.drag?.active), (x) => x.on_window_mouse_move((e, cx) => v.dragOut(e, cx)));
  const limit = v.listMax ?? LIMITS.lines;
  const showMore = (cx) => { v.listMax = limit + LIMITS.lines; cx.notify(); };
  if (rail) {
    const bots = v.entries(s).filter((e) => e.kind === "bot");
    const setup = setupCard(v, t, "rail");
    const cells = bots.slice(0, limit).map(({ b }) => {
      const id = `side-${b.slug}`, open = () => openPanel({ slug: b.slug }, b.name);
      let drawn, name = String(b.name);
      try { drawn = face(v, b, t, 28, t.chrome, s); } catch (e) { drawn = div().child("!"); name = `${name}: ${e?.message ?? e}`; }
      return [id, h_flex().h(44).w_full().items_center().justify_center().child(iconButton(id, "user-round", name, t, open, { size: "lg", face: drawn }))];
    });
    if (bots.length > limit) cells.push(["side-showmore", h_flex().w_full().justify_center().child(button("side-showmore", `+${bots.length - limit}`, t, showMore, { kind: "ghost", size: "sm" }))]);
    return root.child(v_flex().id("side-rail").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(v.railScroll)
      .children(inView("side-rail", v.railScroll, [...setup, ...cells.map(([, el]) => el)], { gap: SPACE.hair, keys: [...setup.map((_el, n) => `setup-${n}`), ...cells.map(([key]) => key)] })));
  }
  const q = v.searching ? v.query.value().trim() : "";
  const list = q ? v.results(s) : v.rows(s);
  const undo = botUndo(v, t);
  const filters = (s.get("bots.hidePaused") ? 1 : 0) + (s.get("bots.hideSleeping") ? 1 : 0);
  const anyOpen = v.bots.some((b) => Boolean((s.get("bots.unfolded") ?? {})[b.slug]));
  const hiddenPaused = q && s.get("bots.hidePaused") ? v.bots.filter((b) => b.paused && (matchOf(b.name, q) || matchOf(v.purpose[b.slug] ?? "", q))).length : 0;
  const rows = []; // [key, element], one control row each
  const drop = v.drag?.active ? v.drag.drop : null;
  // Where a dragged row would land: set in when that is inside a folder.
  const dropLine = () => ["side-drop", div().h(2).mx(SPACE.sm).when(Boolean(drop?.folder), (el) => el.ml(24)).rounded(2).bg(t.accent)];
  let lines = 0, drawn = 0;
  // What the search has selected is always listed.
  const least = q ? (v.searchAt ?? 0) + 1 : 1;
  for (let i = 0; !folded && i < list.length && (lines < limit || i < least); i++, drawn++) {
    const e = list[i], key = e.kind === "folder" ? `side-folder-${e.folder.id}` : e.kind === "bot" ? `side-${e.b.slug}` : `side-group-${e.g.id}`;
    if (drop?.line === i) rows.push(dropLine());
    const indent = e.in && !q ? 14 : 0;
    const ctx = { front, room, snap: s, searching: Boolean(q), match: e.match ?? null, snippet: e.snippet ?? null, indent, lit: Boolean(q) && i === (v.searchAt ?? 0) };
    lines += 1;
    if (Date.now() - started > LIMITS.ms) { rows.push([key, plainRow(t, key, e.name, openOf(v, e)), "row"]); continue; }
    try {
      rows.push(...(e.kind === "folder" ? folderRow(v, e, t, ctx) : e.kind === "bot" ? botRow(v, e.b, t, ctx) : groupRow(v, e.g, t, ctx)));
      if (e.kind === "bot" && !q) lines += nestedCount(v, e.b, s);
    } catch (err) { rows.push([key, plainRow(t, key, e.name, openOf(v, e), String(err?.message ?? err)), "row"]); }
  }
  if (drop?.line === list.length && drawn === list.length) rows.push(dropLine());
  if (!folded && drawn < list.length) rows.push(["side-showmore", listRow("side-showmore", t, { dense: true, muted: true, title: `Show ${list.length - drawn} more`, onPress: showMore })]);
  const said = (text, more) => h_flex().w_full().px(SPACE.sm).py(SPACE.xs).gap(SPACE.xs).items_center().flex_wrap().text_size(TEXT.sm).text_color(tones(t).sub).child(text).when(Boolean(more), (x) => x.child(more));
  if (list.length === 0) rows.push(["side-none", said(q ? "No matches" : "All bots are paused and hidden.",
    q ? button("side-nomatch-clear", "Clear search", t, (cx) => { v.query.set_value(""); v.query.focus(); cx.notify(); }, { kind: "ghost", size: "sm" }) : null)]);
  if (hiddenPaused > 0) rows.push(["side-paused", said(`${hiddenPaused} paused ${hiddenPaused === 1 ? "match" : "matches"}`,
    button("side-show-paused", "Show", t, () => setShared("bots.hidePaused", false), { kind: "ghost", size: "sm" }))]);
  // What parts a row from the one above it, and so how high it is when it is one of the two kinds of row.
  const gaps = rows.map(([, , kind], i) => (i === 0 ? 0 : kind === "line" ? (rows[i - 1][2] === "line" ? APART.line : 0) : rows[i - 1][2] === "line" ? APART.afterLines : APART.row));
  const tall = (i) => (rows[i][2] === "row" ? gaps[i] + ROW - APART.row : rows[i][2] === "line" ? gaps[i] + SUB - APART.line : undefined);
  return root
    .child(h_flex().h(32).mt(4).px(SPACE.sm).gap(SPACE.hair).flex_none().items_center()
      .child(h_flex().flex_1().min_w(0).gap(SPACE.sm).items_center()
        .child(button("side-fold", "Bots", t, () => setShared("bots.folded", !folded), { kind: "ghost", size: "sm", icon: folded ? "chevron-right" : "chevron-down", say: folded ? "Bots, folded" : "Bots, unfolded" }))
        .when(folded && v.bots.length > 0, (el) => el.child(preview(v, t, s))))
      .when(!folded && v.bots.length > 1, (el) => el
        .child(iconButton("side-search", "search", "Search bots", t, (cx) => v.toggleSearch(cx), { selected: Boolean(v.searching) }))
        .child(div().relative().child(iconButton("side-sort", "sliders", filters > 0 ? `Sort and filter, ${filters} ${filters === 1 ? "filter" : "filters"} on` : "Sort and filter", t, () => v.optionsMenu()))
          .when(filters > 0, (x) => x.child(h_flex().absolute().right(-2).top(-2).size(11).rounded(11).bg(t.accent).items_center().justify_center().text_size(8).text_color(t.accent_foreground).child(String(filters)))))
        .child(iconButton("side-collapse", anyOpen ? "chevrons-down-up" : "chevrons-up-down", anyOpen ? "Collapse all bots" : "Expand all bots", t, (cx) => { v.foldAll(!anyOpen, cx); cx.notify(); })))
      .child(iconButton("side-new", "plus", "New bot or group", t, () => v.addMenu())))
    // What is missing before bots can run, and bots that can't be read.
    .when(!folded, (el) => el.children(setupCard(v, t, "side")))
    // The search field slides open under the heading.
    .when(!folded, (el) => el.child(div().id("side-searchslot").flex_none().overflow_hidden().h(v.searching ? 34 : 0).transition("height", QUICK)
      .when(Boolean(v.searching), (slot) => slot.child(div().px(SPACE.sm).child(textField("side-searchbox", v.query, t, { icon: "search", label: "Search bots", focused: Boolean(v.queryFocused),
        trailing: q ? iconButton("side-search-clear", "x", "Clear search", t, (cx) => { v.query.set_value(""); v.searchAt = 0; v.query.focus(); cx.notify(); }) : undefined })
        .on_key_down((e, cx) => v.searchKey(e, cx)))))))
    // Before the bots are read there is no welcome: a spinner, or why they couldn't be.
    .when(!folded && v.bots.length === 0 && !v.listed, (el) => el.child(v_flex().h(ROW).flex_none().child(awaited(t, v.listError))))
    .when(!folded && v.bots.length === 0 && v.listed && Boolean(v.listError) && !v.problems.length, (el) => el.child(div().px(SPACE.md).py(SPACE.sm).flex_none().text_size(TEXT.sm).text_color(tones(t).danger).child(v.listError)))
    .when(!folded && v.bots.length === 0 && v.listed && !v.listError, (el) => el.child(emptyState(t, { id: "side-welcome", title: "Your AI teammate",
      art: h_flex().children(["A1", "E1", "M1"].map((id, n) => div().ml(n ? -4 : 0).rounded(7).border(2).border_color(t.chrome).child(picture(id, TILES[n * 3][1], 20)))),
      actions: [button("side-first", "New bot", t, () => newBotDialog(), { kind: "primary", size: "sm", icon: "plus" }), button("side-templates", "Templates", t, () => templatesDialog(), { size: "sm" })] })))
    .when(!folded && v.bots.length > 0, (el) => el.child(v_flex().id("bots-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(v.sideScroll).px(SPACE.xs + SPACE.hair)
      // Leaving the list keeps a drag: at its edge the pointer goes out and back in.
      .on_mouse_move((e, cx) => v.dragMove(e, cx)).on_mouse_up("left", (_e, cx) => v.dragUp(cx)).on_hover((inside, cx) => v.dragHover(inside, cx))
      .children(inView("side", v.sideScroll, rows.map(([, row]) => row), { gap: (i) => gaps[i], tall, keys: rows.map(([key]) => key) }))))
    .when(Boolean(undo), (el) => el.child(undo));
}

const undoable = (v) => (v.deletedBots ?? []).filter((m) => !Trash.expired(m.at));
// What the lines of botUndo take: its padding, and a line a bot (undo.js shows two and a button for more).
function undoHeight(v) {
  const n = undoable(v).filter((m) => !v.botUndo?.undone.has(`${m.key}@${m.at}`)).length;
  return n ? 12 + 30 * (v.botUndo?.all ? n : Math.min(n, 3)) : 0;
}

/** The Undo lines of deleted bots, or null. `v.deletedBots`: what is marked (main.js). */
export function botUndo(v, t) {
  const marks = undoable(v);
  const lines = undoLines("side-bot", t, (v.botUndo ??= undoState()), marks, {
    restore: async (entry, cx) => {
      const as = await Trash.restoreBot(entry);
      if (as) notify({ title: `“${entry.name}” is back as “${as}”`, body: "Another bot has its name now." });
      await v.reload(cx);
    },
    failed: (text) => { v.note = text; v.listError = text; },
    keep: () => (v.sideFocus ?? v.bodyFocus)?.focus(),
  });
  return lines && div().w_full().flex_none().px(SPACE.sm).pt(SPACE.xs).pb(SPACE.sm).child(lines);
}

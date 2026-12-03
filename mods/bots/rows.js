// Home's building blocks, drawn as Orca's right panel draws them (BotPanelSection.tsx, BotItemRow.tsx,
// BotNeedRow.tsx, BotUpNextSection.tsx, BotLookSteps.tsx, WorkerActivityRow.tsx): section headers with
// hover-only actions, item rows, Needs-you rows, Suggestions, Workers, and the hover cards over them.
// Rows that open something are never nested inside another clickable: the hover card wraps only the
// row's body, and its buttons stand beside it.

import { div } from "gpui-kit";
import { v_flex, h_flex, HoverCard } from "gpui-base";
import { exec } from "./win.js";
import * as S from "./store.js";
import * as W from "./work.js";
import { ORANGE, CLEAR, QUICK, ic, picture, iconButton, lookOf, spinner, ago } from "./ui.js";
import { whenLabel } from "./snooze.js";
import { approvalOf, duration, stamp, repliesOf } from "./items.js";

export const ROW_H = 28;
const GAP = 1;
const closed = (i) => i.status === "done" || i.status === "canceled";

// ---- hover cards ----

/** A hover card's box: Orca's `variant="workspace-details"` (a 288 px surface, 12 px text). */
export const cardBox = (t, ...parts) => v_flex().w(288).p(12).gap(6).rounded(10).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground).text_size(12.5).children(parts);
/** A label and its value, as a worker's details lay them out. */
export const fact = (t, label, value) => h_flex().gap(12).items_start().child(div().w(64).flex_none().text_color(t.muted).child(label)).child(div().flex_1().min_w(0).child(String(value)));
/** `trigger` with a card after the pointer rests on it a moment; the card stays while the pointer is on it. */
export const hoverOver = (id, trigger, card) => HoverCard.new(id).trigger(trigger).content(card).open_delay(400).close_delay(100).anchor("top_right");

// ---- a section's header: title, count when folded, chevron after, actions on hover ----

/**
 * `list`: what the section holds (counts: folded, "N · M new"). `actions`: shown while the pointer is on the header;
 * `live`: always shown (a spinner). `fresh`: how many are new.
 */
export function sectionHeader(v, b, t, { key, title, list, fresh = 0, actions = null, live = null, summary = null, tail = null }) {
  const folded = v.foldOf(b, key), hot = v.hoverSec === key;
  const count = summary ?? (folded && list?.length ? (fresh ? `${list.length} · ${fresh} new` : String(list.length)) : null);
  return h_flex().id(`sec-${key}`).h(ROW_H).px(8).gap(2).flex_none().items_center().mt(2)
    .on_hover((inside, cx) => { if (inside) v.hoverSec = key; else if (v.hoverSec === key) v.hoverSec = null; cx.notify(); })
    .child(h_flex().id(`sec-fold-${key}`).flex_1().min_w(0).h_full().gap(4).items_center().rounded(5).cursor_pointer()
      .on_click((_e, cx) => { v.setFold(b, key, !folded, cx); cx.notify(); })
      .child(div().truncate().text_size(12).font_semibold().text_color(t.muted).opacity(0.85).child(title))
      .when(Boolean(count), (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child(fresh && folded ? h_flex().child(`${list.length} `).child(div().text_color(t.foreground).child(`· ${fresh} new`)) : count)))
      .child(ic(folded ? "chevron-right" : "chevron-down", 12, t.dim)))
    .when(Boolean(tail), (el) => el.child(tail))
    .when(Boolean(actions) && hot, (el) => el.child(h_flex().gap(2).items_center().child(actions)))
    .when(Boolean(live), (el) => el.child(live));
}

/** A section's rows [[element, height]], sliding open and shut: drawn until they have slid away. Null when folded. */
export function slide(v, key, folded, rows) {
  const moving = Date.now() - (v.movedAt?.[key] ?? 0) < 190;
  if (folded && !moving) return null;
  const tall = rows.reduce((sum, [, h]) => sum + h + GAP, 0);
  return v_flex().id(`sec-rows-${key}`).flex_none().overflow_hidden().gap(GAP).h(folded ? 0 : tall).transition("height", QUICK).children(rows.map(([el]) => el));
}

/** "Show N more", under a section's rows. */
export const moreRow = (id, text, t, action) => h_flex().id(id).h(24).pl(26).flex_none().items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted)
  .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => action(cx)).child(text);

/** A row's hover buttons: text, 24 px, ghost. */
export const ghost = (id, text, t, action, color) => h_flex().id(id).h(24).px(8).flex_none().items_center().rounded(6).cursor_pointer().text_size(12).text_color(color ?? t.foreground)
  .hover((s) => s.bg(t.selected)).on_click((_e, cx) => action(cx)).child(text);

// ---- an item row ----

/** An item's status mark, 14 px (home.js exports it for the item view too). */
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

/** What an open item says in its hover card: the question and its replies, or what it waits on; null for other rows. */
function itemCard(t, i) {
  if (i.ask) {
    const replies = repliesOf(i.ask);
    return cardBox(t, div().font_medium().child(i.ask.question),
      ...replies.map((r, n) => h_flex().gap(6).items_center().text_color(t.muted)
        .child(div().w(14).flex_none().text_size(11).text_color(t.dim).child(String(n + 1))).child(div().flex_1().min_w(0).child(r.label))
        .when(r.recommended, (el) => el.child(ic("star", 12, t.accent)))));
  }
  if (i.status === "waiting" && i.waiting_on) return cardBox(t, div().text_color(t.muted).child("Waiting on"), div().child(i.waiting_on));
  return null;
}

/** One item on Home (BotItemRow.tsx): status glyph (a checkbox on hover), "#N" column, title, age, unseen dot, hover actions. */
export function itemRow(v, b, t, i, ctx) {
  const { picked, liveItems, digits } = ctx;
  const on = picked.has(i.n), hover = v.hoverItem === i.n, any = picked.size > 0, open = !closed(i), fresh = v.unseen(b, i);
  const mark = (hover || any || on) && !(i.status === "needs_you" && i.asks.length)
    ? h_flex().id(`pick-${i.n}`).size(14).flex_none().items_center().justify_center().rounded(4).border_1().border_color(on ? t.accent : t.input).bg(on ? t.accent : CLEAR)
      .tooltip(`Select ${i.title}`).on_click((e, cx) => { v.pickItem(b, i, e, cx); })
      .when(on, (el) => el.child(ic("check", 10, "#ffffff")))
    : glyph(i, t, liveItems.has(i.n));
  const acts = hover && open && !any;
  const body = h_flex().id(`item-${i.n}`).w_full().h(ROW_H).gap(8).items_center().cursor_pointer()
    .on_click((e, cx) => { if (e?.modifiers?.shift || any) v.pickItem(b, i, e, cx); else v.openTheItem(i.n, cx); })
    .child(div().flex_none().w(digits * 7 + 6).text_size(12).text_color(t.dim).child(`#${i.n}`))
    .child(div().flex_1().min_w(0).truncate().text_size(13).when(fresh, (x) => x.font_semibold()).text_color(closed(i) ? t.muted : t.foreground).child(i.title))
    .when(fresh && !hover, (el) => el.child(div().size(6).rounded(6).flex_none().bg(t.foreground)))
    .when(!acts, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(i.snoozed ? `until ${whenLabel(i.snoozed)}` : i.mtime ? ago(i.mtime) : "")));
  const card = !any ? itemCard(t, i) : null;
  return h_flex().id(`row-${i.n}`).h(ROW_H).pl(8).pr(4).gap(8).flex_none().items_center().rounded(6).bg(on ? t.selected : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
    .on_hover((inside, cx) => { if (inside) v.hoverItem = i.n; else if (v.hoverItem === i.n) v.hoverItem = null; cx.notify(); })
    .child(mark)
    .child(div().flex_1().min_w(0).child(card ? hoverOver(`hc-item-${i.n}`, body, card) : body))
    .when(acts, (el) => el
      .child(iconButton(`item-done-${i.n}`, "check", t, (cx) => v.moveItems(b, [i], "done", cx)).tooltip("Done"))
      .child(iconButton(`item-snz-${i.n}`, "clock", t, () => v.itemMenu(b, [i], "snooze")).tooltip("Snooze"))
      .child(iconButton(`item-cancel-${i.n}`, "x", t, (cx) => v.moveItems(b, [i], "canceled", cx)).tooltip("Cancel")));
}

// ---- Needs you ----

const NEED_ICON = { approval: ["shield", "#f97316"], question: ["circle-help", "#f97316"], "sign-in": ["circle-alert", "#ef4444"], stopped: ["circle-alert", null] };

/**
 * One ask in Needs you (BotNeedRow.tsx): a glyph for its kind and its title on one line; who asks and what, in the hover card.
 * `skip`, `action`: { label, run }, shown beside the row on hover; `buttons`: more of them, before those.
 */
export function needRow(v, t, { id, kind, title, detail, code, worker, number, action, buttons = [] }) {
  const [icon, tint] = NEED_ICON[kind] ?? NEED_ICON.question, hot = v.hoverNeed === id;
  const body = h_flex().id(`need-${id}`).w_full().h(ROW_H).gap(8).items_center().when(Boolean(action), (el) => el.cursor_pointer().on_click((_e, cx) => action.run(cx)))
    .when(number != null, (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child(`#${number}`)))
    .child(div().flex_1().min_w(0).truncate().text_size(13).child(title));
  const facts = cardBox(t, div().font_medium().child(title),
    h_flex().flex_wrap().gap(4).text_color(t.muted).when(Boolean(worker), (el) => el.child(div().text_color(t.foreground).child(`Worker: ${worker}${detail ? " ·" : ""}`)))
      .child(detail).when(Boolean(code), (el) => el.child(div().max_w(264).font_family("monospace").text_size(12).child(code))));
  return h_flex().id(`need-row-${id}`).h(ROW_H).pl(8).pr(4).gap(8).flex_none().items_center().rounded(6).hover((s) => s.bg(t.hover))
    .on_hover((inside, cx) => { if (inside) v.hoverNeed = id; else if (v.hoverNeed === id) v.hoverNeed = null; cx.notify(); })
    .child(h_flex().w(14).flex_none().items_center().justify_center().child(ic(icon, 13, tint ?? t.muted)))
    .child(div().flex_1().min_w(0).child(hoverOver(`hc-need-${id}`, body, facts)))
    .when(hot, (el) => el.children(buttons.map((x) => ghost(`need-${id}-${x.label}`, x.label, t, x.run, x.color))).when(Boolean(action), (x) => x.child(ghost(`need-${id}-open`, action.label, t, action.run))));
}

// ---- Suggestions (BotUpNextSection.tsx) ----

const sourceIcon = (link) => (/github\.com/i.test(link) ? "github" : /linear\.app/i.test(link) ? "circle-dot" : /slack\.com/i.test(link) ? "slack" : null);

/** "Looked 4:12 PM" today, "Looked yesterday 4:12 PM", then "Looked Oct 29". */
export function lookedText(ms) { return `Looked ${stamp(ms).replace(/^Yesterday/, "yesterday").replace(/, \d+:\d\d [AP]M$/, "")}`; }

/** One suggestion: its source, its title; Start and a dismiss cross on hover; a click opens its link. */
export function suggestionRow(v, b, t, s) {
  const hot = v.hoverSug === s.id, icon = sourceIcon(s.link ?? ""), link = s.link ?? "";
  const body = h_flex().id(`sg-${s.id}`).w_full().h(ROW_H).gap(8).items_center().when(Boolean(link), (el) => el.cursor_pointer().on_click(() => { exec("open", [link]).catch(() => {}); }))
    .child(h_flex().w(14).flex_none().items_center().justify_center().when(Boolean(icon), (el) => el.child(ic(icon, 14, t.muted))))
    .child(div().flex_1().min_w(0).truncate().text_size(13).child(s.title))
    .when(!s.seen && !hot, (el) => el.child(div().size(6).rounded(6).flex_none().bg(t.foreground)));
  const card = cardBox(t, div().font_medium().child(s.title), s.why ? div().text_color(t.muted).child(s.why) : div(),
    ...(link ? [div().text_color(t.muted).truncate().child(link.replace(/^https?:\/\//, ""))] : []));
  return h_flex().id(`sg-row-${s.id}`).h(ROW_H).pl(8).pr(4).gap(6).flex_none().items_center().rounded(6).hover((x) => x.bg(t.hover))
    .on_hover((inside, cx) => { if (inside) v.hoverSug = s.id; else if (v.hoverSug === s.id) v.hoverSug = null; cx.notify(); })
    .child(div().flex_1().min_w(0).child(hoverOver(`hc-sg-${s.id}`, body, card)))
    .when(hot, (el) => el
      .child(h_flex().id(`sg-start-${s.id}`).h(22).px(8).flex_none().items_center().rounded(6).border_1().border_color(t.input).bg(t.raised).text_size(12).cursor_pointer().hover((x) => x.opacity(0.85))
        .on_click((_e, cx) => v.startSuggestion(b, s, cx)).child("Start"))
      .child(iconButton(`sg-no-${s.id}`, "x", t, (cx) => v.act(cx, () => W.resolveSuggestion(b, s.id, false))).tooltip("Dismiss")));
}

const PRESENT = [[/^Read /, "Reading "], [/^Edited /, "Editing "], [/^Wrote /, "Writing "], [/^Ran /, "Running "], [/^Searched /, "Searching "], [/^Fetched /, "Fetching "], [/^Started /, "Starting "]];
const stepIcon = (text) => (/^Read|^Edit|^Wrote/.test(text) ? "file-text" : /^Ran/.test(text) ? "terminal" : /^Search|^Fetch/.test(text) ? "search" : "sparkles");
/** The running look's latest steps, read from its own session (BotLookSteps.tsx): a rule on the left, the live one last. */
export function lookSteps(t, steps, looking) {
  if (!steps?.length) return null;
  return v_flex().mx(8).mb(6).gap(4).pl(10).py(2).border_l(1).border_color(t.border).flex_none()
    .children(steps.map((st, n) => {
      const live = looking && n === steps.length - 1, text = live ? PRESENT.reduce((s, [re, to]) => s.replace(re, to), st.text) : st.text;
      return h_flex().h(16).gap(6).items_center().text_size(11).text_color(live ? t.foreground : t.muted)
        .child(ic(stepIcon(st.text), 12, live ? t.foreground : t.muted)).child(div().flex_1().min_w(0).truncate().child(text))
        .child(live ? spinner(11, t.working) : ic("check", 11, t.muted));
    }));
}

// ---- Workers (WorkerActivityRow.tsx) ----

/** A worker's mark: running spins, asking is Needs you, a result is a check or a cross. */
function workerMark(w, asking, t) {
  if (asking || w.status === "asked") return glyph("needs_you", t);
  if (w.status === "running") return glyph("working", t, true);
  if (w.status === "finished") return glyph("done", t);
  if (w.status === "failed") return h_flex().size(14).flex_none().items_center().justify_center().child(ic("circle-x", 13, t.ansi1));
  if (w.status === "stopped" || w.status === "ended" || w.status === "stop") return glyph("canceled", t);
  return glyph("planned", t);
}

/** What a worker says where its time goes: the time it has worked, or why it is not working. */
export function workerMeta(b, w, term, asking, now = Date.now()) {
  if (asking) return "Needs you";
  if (w.status === "asked") return `Asked ${b.name} a question`;
  if (w.status === "requested" || w.status === "starting") return "Starting";
  if (w.status === "stop") return "Stopping";
  if (W.workerLive(w)) return term && ["idle", "done"].includes(S.statusAt(term)) ? "Idle" : w.started ? duration(now - w.started) : "";
  return w.started && w.mtime ? duration(w.mtime - w.started) : "";
}

/** One worker: mark, title, its time, then its progress note and workspace; a card of details; Stop while it runs. */
export function workerRow(v, b, t, w, ctx) {
  const term = W.workerTerm(b, w.n), asking = Boolean(term && (v.asks[term.address] || S.statusAt(term) === "blocked"));
  const live = Boolean(term), hot = v.hoverWorker === w.n, note = v.workerNotes?.[w.n];
  const meta = workerMeta(b, w, term, asking), where = String(w.folder ?? "").replace(/\/+$/, "").split("/").pop();
  const stop = (cx) => v.act(cx, () => exec("hc", ["kill", term.address]));
  const open = () => { if (term) v.peek(term.address); else if (w.folder) exec("open", [w.folder]).catch(() => {}); };
  const line2 = [note && W.workerLive(w) ? `${note.text} ${ago(note.at)}` : "", where].filter(Boolean).join(" · ");
  const chat = S.chatsOf(b).find((c) => c.id === (ctx.items.find((i) => i.n === w.item)?.chat ?? S.HOME));
  const body = h_flex().id(`worker-${w.n}`).w_full().gap(8).items_start().cursor_pointer().on_click(open)
    .child(div().pt(2).child(workerMark(w, asking, t)))
    .child(v_flex().flex_1().min_w(0)
      .child(h_flex().gap(6).items_center().h(20).child(div().flex_1().min_w(0).truncate().text_size(13).text_color(W.workerLive(w) ? t.foreground : t.muted).child(w.title))
        .when(!hot || !live, (el) => el.child(div().flex_none().max_w(120).truncate().text_size(11).text_color(asking ? ORANGE : t.dim).child(meta))))
      .when(Boolean(line2), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(line2))));
  const card = cardBox(t, div().font_medium().child(w.title),
    fact(t, "Agent", S.agentName(S.agentOf(b))),
    ...(note && W.workerLive(w) ? [fact(t, "Progress", `${note.text} ${ago(note.at)}`)] : []),
    ...(w.report || w.error ? [fact(t, "Result", clipText(w.report || w.error, 220))] : []),
    fact(t, "Chat", chat?.title ?? "Home Chat"),
    ...(where ? [fact(t, "Workspace", where)] : []), ...(w.branch ? [fact(t, "Branch", w.branch)] : []),
    ...(w.pr?.line ? [fact(t, "PR", w.pr.line)] : []));
  return h_flex().id(`worker-row-${w.n}`).pl(8).pr(4).py(3).gap(4).flex_none().items_start().rounded(6).hover((x) => x.bg(t.hover))
    .on_hover((inside, cx) => { if (inside) v.hoverWorker = w.n; else if (v.hoverWorker === w.n) v.hoverWorker = null; cx.notify(); })
    .child(div().flex_1().min_w(0).child(hoverOver(`hc-worker-${w.n}`, body, card)))
    .when(hot && live, (el) => el.child(h_flex().h(20).flex_none().items_center().child(ghost(`worker-stop-${w.n}`, "Stop", t, stop))));
}
const clipText = (s, n) => { s = String(s).replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };


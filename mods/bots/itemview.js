// One item, opened (Orca: items/BotItemPane.tsx, BotItemHeader.tsx, BotItemView.tsx, BotItemActivityList.tsx,
// BotItemQuestionStep.tsx, BotItemQuickReplyRows.tsx, BotItemCommentBox.tsx, BotItemLinkChips.tsx): a sticky
// header (title, status, date, links), the description and fields, an Activity rail of cards (comments, events,
// the Waiting-on card, answered questions, comments on their way), the open question, and the comment box.

import { div, image } from "gpui-kit";
import { v_flex, h_flex, Input, Textarea, TextView, Popover } from "gpui-base";
import { exec } from "./win.js";
import * as S from "./store.js";
import * as W from "./work.js";
import * as R from "./runs.js";
import { ORANGE, CLEAR, ic, picture, button, iconButton, lookOf, spinner, ago } from "./ui.js";
import { whenLabel } from "./snooze.js";
import { glyph, ghost } from "./rows.js";
import { activityOf, stamp, repliesOf, shortLabel, placeholderFor, linkOf, waitsOf, prKnown, readPr, PR_WORDS } from "./items.js";
import * as P from "./pickers.js";

const closed = (i) => i.status === "done" || i.status === "canceled";
const FIELD_NAMES = { title: "title", description: "description", doneMeans: "done means" };

/** The state of an item's question lines: { key, held, open, shown, qs }. `open`: indexes not answered yet; `shown`: the line on screen. */
export function lineOf(v, b, i) {
  const key = `${b.slug}#${i.n}`, held = v.held?.[key] ?? {}, qs = (v.qs ??= {})[key] ??= { reopened: null, checks: {}, sending: false, failed: null };
  const open = i.asks.map((_, n) => n).filter((n) => !(i.asks[n].question in held));
  const shown = qs.reopened != null && i.asks[qs.reopened] ? qs.reopened : open[0] ?? null;
  return { key, held, open, shown, qs };
}

// ---- cards ----

const tile = (t, el) => h_flex().size(20).flex_none().rounded(6).items_center().justify_center().bg(t.raised).text_size(11).text_color(t.muted).child(el);
function avatarOf(b, t, by, name) {
  if (by === "bot") return picture(lookOf(b), 20);
  return tile(t, by === "owner" ? ic("user-round", 12, t.muted) : String(name ?? "H")[0]);
}
const actor = (b, a) => (a.by === "owner" ? "You" : a.by === "herdr" ? "Herdr" : b.name);

/** A card on the Activity rail: avatar, a name (or a whole sentence as `heading`), the time; `children` below. */
function card(t, { avatar, name, heading, at, tag, quiet, id, children = [] }) {
  return v_flex().id(id).my(5).px(16).py(14).gap(4).rounded(12).flex_none().border_1().border_color(quiet ? t.border : t.input).bg(quiet ? t.surface : t.raised)
    .child(h_flex().gap(8).items_start().text_size(12).text_color(t.muted)
      .child(avatar)
      .child(heading ? div().flex_1().min_w(0).text_size(13).child(heading)
        : h_flex().flex_1().min_w(0).gap(6).items_center().h(20).child(div().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(name)).when(Boolean(tag), (el) => el.child(tag)))
      .when(Boolean(at), (el) => el.child(div().flex_none().text_size(10.5).h(20).flex().items_center().child(stamp(at)))))
    .children(children);
}
const bold = (t, text) => div().font_medium().text_color(t.foreground).child(text);
const line = (...parts) => h_flex().flex_wrap().gap(4).items_center().children(parts);
const needsTag = (t) => h_flex().h(16).px(8).gap(5).flex_none().items_center().rounded(16).bg(`${ORANGE}20`).text_size(10.5).font_semibold().text_color(ORANGE)
  .child(div().size(6).rounded(6).bg(ORANGE)).child("Needs you");

/** A question's answers, one per line, as folded lines ("✓ Label: answer"). `change`: [onClick] to reopen it. */
function answeredLine(t, id, question, answer, change) {
  return h_flex().id(id).min_h(28).py(4).gap(10).items_start().text_size(13)
    .child(h_flex().h(19).w(18).flex_none().items_center().justify_center().child(ic("check", 14, t.accent)))
    .child(div().flex_1().min_w(0).max_h(40).overflow_hidden().child(h_flex().flex_wrap().gap(4).child(div().text_color(t.muted).child(`${shortLabel(question)}:`)).child(div().child(answer))))
    .when(Boolean(change), (el) => el.child(h_flex().id(`${id}-change`).h(19).px(4).flex_none().items_center().rounded(4).cursor_pointer().text_size(12).text_color(t.muted).hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => change(cx)).child("Change")));
}

function images(v, t, key, paths) {
  if (!paths?.length) return null;
  const all = v.moreImages?.[key], shown = all ? paths : paths.slice(0, 4);
  return v_flex().gap(4).pt(4).child(h_flex().flex_wrap().gap(6).children(shown.map((p, n) => div().id(`${key}-img-${n}`).size(72).flex_none().rounded(8).overflow_hidden().cursor_pointer().on_click((_e, cx) => { v.viewer = { paths, at: n }; cx.notify(); }).child(image(p).size(72)))))
    .when(paths.length > 4, (el) => el.child(h_flex().child(ghost(`${key}-imgs`, all ? "Show less" : `+${paths.length - 4} more`, t, (cx) => { v.moreImages = { ...(v.moreImages ?? {}), [key]: !all }; cx.notify(); }, t.muted))));
}
const fileChips = (t, files) => (files?.length ? h_flex().flex_wrap().gap(4).pt(4).children(files.map((f, n) => h_flex().id(`file-${n}-${f.length}`).h(22).max_w(220).px(7).gap(4).items_center().rounded(6).bg(t.background).text_size(11.5).text_color(t.muted)
  .cursor_pointer().tooltip(f).on_click(() => { exec("open", [f]).catch(() => {}); }).child(ic("file-text", 11, t.muted)).child(div().truncate().child(String(f).split(/[\\/]/).pop())))) : null);

// ---- the Activity list ----

function eventCard(v, b, t, i, r, key) {
  const e = r.event, a = r.entry, who = bold(t, actor(b, a)), by = a.by;
  const base = { id: `ev-${key}-${r.n}`, quiet: true, at: r.at, avatar: avatarOf(b, t, by, actor(b, a)) };
  const word = (s) => bold(t, s);
  if (e.kind === "status") {
    const text = e.to === "done" ? "marked this done" : e.to === "canceled" ? "canceled this" : e.reopened ? "reopened this to" : "moved this to";
    return card(t, { ...base, heading: line(who, text, ...(e.to === "done" || e.to === "canceled" ? [glyph(e.to, t)] : [glyph(e.to, t), word(S.STATUS_NAMES[e.to] ?? e.to)])),
      children: e.note ? [div().text_size(13).text_color(t.muted).child(e.note)] : [] });
  }
  if (e.kind === "made") return card(t, { ...base, heading: line(who, e.needs ? "added this item as" : "added this item", ...(e.needs ? [word("Needs you")] : [])) });
  if (e.kind === "linked") return card(t, { ...base, heading: line(who, "linked", ...((e.links ?? []).map((l) => word(linkOf(l, { workers: v.workers, autos: v.autos }).label)))) });
  if (e.kind === "snoozed") return card(t, { ...base, heading: line(who, e.until ? `snoozed this until ${whenLabel(e.until)}` : "snoozed this") });
  if (e.kind === "unsnoozed") return card(t, { ...base, heading: e.early ? div().text_color(t.muted).child("Back from snooze early") : line(who, "unsnoozed this") });
  if (e.kind === "worker") return card(t, { ...base, heading: line(`Worker ${e.state === "started" ? "started:" : e.state === "finished" ? "finished:" : e.state === "failed" ? "failed:" : e.state === "asks" ? "asks:" : "stopped:"}`, word(e.title)) });
  if (e.kind === "edited") {
    const open = v.fieldOpen?.[`${key}.${r.n}`], fields = e.fields ?? Object.keys(e.data ?? {});
    return card(t, { ...base, heading: line(who, ...fields.map((f) => h_flex().id(`ed-${key}-${r.n}-${f}`).gap(2).items_center().cursor_pointer().text_color(t.muted).hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { v.fieldOpen = { ...(v.fieldOpen ?? {}), [`${key}.${r.n}`]: !open }; cx.notify(); }).child(`changed ${FIELD_NAMES[f] ?? f}`).child(ic("chevron-right", 12, t.muted)))),
      children: open ? fields.map((f) => v_flex().gap(2).child(div().text_size(12).text_color(t.muted).child(FIELD_NAMES[f] ?? f))
        .child(v_flex().gap(1).pl(8).border_l(2).border_color(t.border).when(Boolean(e.fields && e.data?.[f]?.from), (x) => x.child(div().line_through().text_color(t.muted).child(String(e.data[f].from)))).child(div().child(String(e.data?.[f]?.to ?? ""))))) : [] });
  }
  return null;
}

function commentCard(v, b, t, i, r, key) {
  const a = r.entry, n = r.n, name = actor(b, a);
  const common = { id: `cm-${key}-${n}`, at: r.at, avatar: avatarOf(b, t, a.by, name), name };
  // An answer to the bot's question(s): folded to "Answered {question}" (or "{N} of {M} answered"), opened by a click.
  if (a.answers?.length) {
    const open = v.unfold?.[`${key}.${n}`], total = a.total ?? a.answers.length, one = a.answers.length === 1 && total === 1;
    return card(t, { ...common, quiet: true, children: [
      h_flex().id(`cm-fold-${key}-${n}`).gap(6).items_center().cursor_pointer().text_size(13).text_color(t.muted).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { v.unfold = { ...(v.unfold ?? {}), [`${key}.${n}`]: !open }; cx.notify(); })
        .child(one ? h_flex().gap(6).min_w(0).child("Answered").child(div().min_w(0).truncate().font_medium().text_color(t.foreground).child(shortLabel(a.answers[0].question, 60)))
          : div().truncate().child(`${a.answers.length} of ${total} answered`))
        .child(ic(open ? "chevron-down" : "chevron-right", 14, t.muted)),
      ...(open ? a.answers.map((x, k) => answeredLine(t, `cm-a-${key}-${n}-${k}`, x.question, x.answer, null)) : [])] });
  }
  const replyTo = a.reply_to ? h_flex().id(`cm-re-${key}-${n}`).gap(4).items_center().text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
    .tooltip("Go to the question").on_click((_e, cx) => v.goToQuestion?.(i, a.reply_to, cx)).child(ic("corner-down-right", 12, t.muted)).child(div().min_w(0).truncate().child(`Replying to: ${a.reply_to}`)) : null;
  return card(t, { ...common, children: [
    ...(replyTo ? [replyTo] : []),
    div().text_size(13).child(TextView.markdown(`act-${i.n}-${n}`, a.text).selectable()),
    ...[images(v, t, `${key}.${n}`, a.images), fileChips(t, a.files)].filter(Boolean)] });
}

function waitCard(b, t, i, r, key) {
  return card(t, { id: `wait-${key}`, quiet: true, at: r.at, avatar: tile(t, glyph("waiting", t)), name: "Waiting on", children: [div().text_size(13).child(r.wait)] });
}

/** A comment on its way or that did not go: "Sending…", or "Not sent." with Retry and Discard. */
function pendingCard(v, b, t, i, key, p) {
  return card(t, { id: `pend-${p.id}`, at: p.at, avatar: avatarOf(b, t, "owner", "You"), name: "You", children: [
    div().text_size(13).child(p.text),
    p.state === "failed"
      ? h_flex().gap(10).items_center().text_size(12).text_color(t.muted).child(div().child(p.error ? `Not sent. ${p.error}` : "Not sent."))
        .child(h_flex().id(`pend-retry-${p.id}`).cursor_pointer().font_medium().text_color(t.foreground).hover((s) => s.opacity(0.8)).on_click((_e, cx) => v.retryComment(b, i, p, cx)).child("Retry"))
        .child(h_flex().id(`pend-drop-${p.id}`).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => v.discardComment(key, p, cx)).child("Discard"))
      : h_flex().gap(6).items_center().text_size(12).text_color(t.muted).child(spinner(11, t.working)).child("Sending…")] });
}

// ---- the open question ----

const keycap = (t, label) => h_flex().min_w(18).h(18).px(4).flex_none().items_center().justify_center().rounded(4).border_1().border_color(t.input).bg(t.background).text_size(11).text_color(t.muted).child(label);
const QROW = (el) => el.min_h(34).px(8).gap(8).flex_none().items_center().rounded(6).text_size(13);

/** The answers of the shown question: numbered rows, the suggested one first and starred, then an "Other…" line. */
function replyRows(v, b, t, i, L) {
  const ask = i.asks[L.shown], replies = repliesOf(ask), multi = ask.multi, current = L.held[ask.question];
  const checks = L.qs.checks[L.shown] ?? new Set();
  const toBox = (text, cx) => { v.reply.set_value(text); v.reply.focus(); cx.notify(); };
  const rows = replies.map((r, n) => {
    const on = multi ? checks.has(r.label) : r.label === current;
    return h_flex().id(`qr-${n}`).w_full().min_h(34).px(8).gap(8).flex_none().items_center().rounded(6).text_size(13).cursor_pointer().tooltip(r.detail ? `${r.label}\n${r.detail}` : r.label)
      .bg(r.recommended ? t.background : multi && on ? t.selected : CLEAR).hover((s) => s.bg(r.recommended ? t.background : t.hover))
      .on_click((e, cx) => {
        if (e?.modifiers?.alt || e?.modifiers?.shift) { toBox(r.label, cx); return; }
        if (multi) { const set = new Set(checks); if (set.has(r.label)) set.delete(r.label); else set.add(r.label); L.qs.checks[L.shown] = set; cx.notify(); }
        else v.answerLine(r.label, cx);
      })
      .child(keycap(t, String(n + 1)))
      .when(multi, (el) => el.child(h_flex().size(14).flex_none().items_center().justify_center().rounded(4).border_1().border_color(on ? t.accent : t.input).bg(on ? t.accent : t.background).when(on, (x) => x.child(ic("check", 10, "#ffffff")))))
      .child(div().flex_1().min_w(0).truncate().child(r.label))
      .when(r.recommended, (el) => el.child(ic("star", 14, t.accent).tooltip("Suggested")))
      .when(!multi && on, (el) => el.child(ic("check", 14, t.accent)));
  });
  const other = h_flex().id("qr-other").w_full().min_h(34).px(8).gap(8).flex_none().items_center().rounded(6).text_size(13).hover((s) => s.bg(t.hover))
    .child(keycap(t, String(replies.length + 1)))
    .child(div().flex_1().min_w(0).h(34).flex().items_center().child(Input.new(v.other).w_full().text_size(13)))
    .when(!multi && v.other.value().trim(), (el) => el.child(keycap(t, "↵")));
  const blank = h_flex().id("qr-own").w_full().min_h(34).px(8).gap(8).flex_none().items_center().rounded(6).text_size(13).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { v.reply.focus(); cx.notify(); }).child(keycap(t, "1")).child("Your answer…");
  return v_flex().id("q-rows").mt(6).children(replies.length ? [...rows, other] : [blank])
    .when(multi && replies.length > 0, (el) => el.child(h_flex().mt(8).justify_end().child(button("q-multi", L.open.length > 1 ? "Next" : "Send", t, (cx) => {
      const text = [...replies.filter((r) => checks.has(r.label)).map((r) => r.label), v.other.value().trim()].filter(Boolean).join(", ");
      if (text) { L.qs.checks[L.shown] = new Set(); v.answerLine(text, cx); }
    }, L.open.length <= 1).when(!checks.size && !v.other.value().trim(), (x) => x.opacity(0.45)))));
}

function questionCard(v, b, t, i, L) {
  const asks = i.asks, many = asks.length > 1, count = Object.keys(L.held).filter((q) => asks.some((a) => a.question === q)).length;
  const ask = asks[L.shown], stale = Object.entries(L.held).filter(([q]) => !asks.some((a) => a.question === q));
  const parts = [];
  asks.forEach((q, n) => {
    if (n === L.shown || !(q.question in L.held)) return;
    parts.push(answeredLine(t, `q-held-${n}`, q.question, L.held[q.question], (cx) => v.reopenLine(i, n, cx)));
  });
  // Answers for a question the bot has since replaced: kept, and put in the box on a click.
  for (const [k, [q, a]] of stale.entries()) parts.push(h_flex().id(`q-stale-${k}`).py(3).gap(4).text_size(13).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
    .on_click((_e, cx) => { v.unhold(L.key, q); v.reply.set_value(a); v.reply.focus(); cx.notify(); }).child(`${shortLabel(q, 40)} → ${a} · not sent yet`));
  if (ask) {
    parts.push(v_flex().mt(6)
      .when(Boolean(ask.context), (el) => el.child(div().mb(6).text_size(13).text_color(t.muted).child(TextView.markdown(`ask-ctx-${i.n}-${L.shown}`, ask.context).selectable())))
      .child(div().mb(6).text_size(13).font_semibold().child(TextView.markdown(`ask-q-${i.n}-${L.shown}`, ask.question).selectable()))
      .child(v_flex().p(8).rounded(10).border_1().border_color(t.border).bg(t.surface).child(replyRows(v, b, t, i, L))));
  }
  if (many) {
    const can = (count > 0 || Boolean(v.reply.value().trim())) && !L.qs.sending;
    parts.push(h_flex().mt(8).gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(`${count} of ${asks.length} answered`))
      .child(h_flex().id("q-send").h(26).px(12).gap(5).flex_none().items_center().rounded(7).bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium().when(can, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => v.sendAnswers(b, i, cx))).when(!can, (el) => el.opacity(0.45))
        .when(L.qs.sending, (el) => el.child(spinner(11, t.solid_foreground))).child(L.qs.sending ? "Sending…" : "Send")));
  }
  if (L.qs.failed) parts.push(h_flex().mt(6).gap(10).items_center().text_size(12).text_color(t.muted).child(div().child(`Not sent. ${L.qs.failed}`))
    .child(h_flex().id("q-retry").cursor_pointer().font_medium().text_color(t.foreground).on_click((_e, cx) => v.sendAnswers(b, i, cx)).child("Retry"))
    .child(h_flex().id("q-discard").cursor_pointer().on_click((_e, cx) => { L.qs.failed = null; v.held[L.key] = {}; v.saveHeld(b, i.n); cx.notify(); }).child("Discard")));
  return card(t, { id: `q-card-${i.n}`, avatar: avatarOf(b, t, "bot", b.name), name: b.name, tag: needsTag(t), at: i.mtime, children: parts });
}

// ---- links ----

const chipW = (c) => 24 + Math.min(180, c.label.length * 6.4) + (c.kind === "pr" ? 44 : 0);
function chip(v, b, t, c, i, k = 0) {
  const pr = c.kind === "pr" ? prKnown(c.link) : null, live = c.kind === "worker" && c.w && W.workerLive(c.w);
  const pass = { open: t.ansi2, draft: t.muted, merged: t.ansi5 ?? t.accent, closed: t.ansi1 };
  const open = (cx) => {
    if (c.kind === "chat") { v.narrowPanel = false; v.selectChat(c.chat, cx); }
    else if (c.kind === "worker") { const x = W.workerTerm(b, c.n); if (x) v.peek(x.address); else if (c.w?.folder) exec("open", [c.w.folder]).catch(() => {}); }
    else if (c.kind === "automation") v.openAutomation?.(b, c.a?.name ?? c.label);
    else exec("open", [c.link.startsWith("http") || c.link.startsWith("/") || /^[A-Za-z]:/.test(c.link) ? c.link : `${b.home}/${c.link}`]).catch(() => {});
    cx?.notify?.();
  };
  const id = `link-${k}-${c.kind}-${c.link.length}`;
  const body = h_flex().id(id).h(22).max_w(220).px(7).gap(4).items_center().rounded(6).bg(t.raised).text_size(11.5).text_color(t.muted).cursor_pointer().tooltip(pr ? `${c.label} · ${PR_WORDS[pr.state] ?? "Not read yet"}` : c.link)
    .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => open(cx))
    .child(ic(c.kind === "pr" && pr?.state === "merged" ? "git-merge" : c.icon, 11, pr?.state ? pass[pr.state] ?? t.muted : t.muted))
    .when(c.kind === "automation", (el) => el.child(div().flex_none().child("Waits for")))
    .child(div().truncate().child(c.label))
    .when(c.kind === "pr", (el) => el.child(div().flex_none().text_size(11).text_color(pr?.state ? pass[pr.state] : t.dim).child(pr?.state ? PR_WORDS[pr.state] : "Not read yet")));
  if (live || (c.kind === "automation" && c.a)) {
    const tip = live ? `Stop ${c.w.title}` : `Cancel waiting for ${c.label}`;
    return h_flex().gap(2).items_center().child(body).child(iconButton(`${id}-x`, live ? "square" : "x", t, (cx) => {
      if (live) v.act(cx, () => exec("hc", ["kill", W.workerTerm(b, c.n)?.address ?? ""])); else v.act(cx, () => R.removeAutomation(b, c.a));
    }).tooltip(tip));
  }
  return body;
}

/** Up to two lines of chips under the title; the ones with no room go behind "+N", whose menu lists them whole. */
function linkRow(v, b, t, i, width) {
  if (!i.links.length && !i.waits.length) return null;
  const chips = [...i.waits.map((a) => ({ kind: "automation", label: a.name, icon: "hourglass", link: `automation:${a.file}`, a })), ...i.chips];
  let line = 1, used = 0;
  const shown = [], rest = [];
  const room = width - 28;
  chips.forEach((c) => {
    const w = chipW(c) + 4;
    if (rest.length) { rest.push(c); return; }
    if (used + w > room) { if (line === 2) { rest.push(c); return; } line = 2; used = 0; }
    // The second line keeps room for the "+N" that may follow.
    if (line === 2 && used + w > room - 40 && chips.indexOf(c) < chips.length - 1) { rest.push(c); return; }
    used += w; shown.push(c);
  });
  const plus = rest.length ? Popover.new("links-more").open(Boolean(v.linksOpen)).on_open_change((o, cx) => { v.linksOpen = o; cx.notify(); })
    .trigger(h_flex().id("links-plus").h(22).px(8).items_center().rounded(6).bg(t.raised).text_size(11.5).text_color(t.muted).cursor_pointer().tooltip(`${rest.length} more links`).child(`+${rest.length}`))
    .content(v_flex().w(260).max_h(240).overflow_y_scrollbar().p(4).gap(1).rounded(8).border_1().border_color(t.border).bg(t.popover).text_size(12.5)
      .child(div().px(8).py(4).text_size(11).text_color(t.dim).child("Links")).children(rest.map((c, k) => chip(v, b, t, c, i, 100 + k)))) : null;
  return h_flex().flex_wrap().gap(4).items_center().children(shown.map((c, k) => chip(v, b, t, c, i, k))).when(Boolean(plus), (el) => el.child(plus));
}

// ---- the comment box ----

function commentBox(v, b, t, i, ask, list, at) {
  const has = v.reply.value().trim().length > 0;
  const stepper = list.length > 1;
  const go = (d) => (cx) => v.openTheItem(list[(at + d + list.length) % list.length].n, cx);
  return v_flex().mx(14).mb(10).p(6).gap(4).flex_none().rounded(12).border_1().border_color(t.input).bg(t.surface).relative()
    .on_drop((e, cx) => P.dropPaths(v, b, e.paths, cx))
    .when(Boolean(v.pk), (el) => el.child(v_flex().absolute().left(0).right(0).bottom(0).mb(130).child(P.menu(v, b, t))))
    .when(Boolean(ask), (el) => el.child(h_flex().id("ask-reply").h(22).px(8).gap(6).items_center().rounded(6).bg(t.background).text_size(11.5).text_color(t.muted).cursor_pointer()
      .on_click((_e, cx) => { v.hideAsk = !v.hideAsk; cx.notify(); })
      .child(div().size(6).rounded(6).flex_none().bg(ORANGE)).child(div().flex_1().truncate().child(`Replying to: ${ask?.question ?? ""}`)).child(div().flex_none().text_color(t.dim).child(v.hideAsk ? "Show question" : "Hide question"))))
    .child(P.thumbs(v, t) ?? div())
    .child(div().px(6).py(2).child(Textarea.new(v.reply).w_full().text_size(13).token((ctx) => P.pill(t, ctx))))
    .when(Boolean(v.replyNote), (el) => el.child(div().px(6).text_size(11.5).text_color(t.muted).child(v.replyNote)))
    .child(h_flex().items_center().gap(2)
      .child(iconButton("reply-attach", "paperclip", t, (cx) => P.attach(v, b, cx)).tooltip("Attach file"))
      .child(div().flex_1())
      .when(stepper, (el) => el.child(div().text_size(11).text_color(t.dim).pr(4).child(`${at + 1} / ${list.length}`))
        .child(iconButton("item-prev", "arrow-up", t, go(-1)).tooltip("Previous item")).child(iconButton("item-next", "arrow-down", t, go(1)).tooltip("Next item")))
      .child(h_flex().id("item-send").size(24).flex_none().items_center().justify_center().rounded(24).cursor_pointer().ml(4)
        .bg(has ? t.solid : t.raised).tooltip("Comment").on_click((_e, cx) => v.submitReply(cx)).child(ic("arrow-up", 13, has ? t.solid_foreground : t.dim))));
}

/** The image viewer: the comment's pictures large, with previous, next, Open and close. */
function viewer(v, t) {
  const w = v.viewer;
  if (!w) return null;
  const n = w.paths.length, at = Math.min(w.at, n - 1), path = w.paths[at];
  return v_flex().id("img-viewer").absolute().top(0).left(0).size_full().bg("#000000cc").p(12).gap(8).on_click((_e, cx) => { v.viewer = null; cx.notify(); })
    .child(h_flex().gap(4).items_center().justify_end()
      .child(div().flex_1().text_size(12).text_color("#ffffffcc").child(n > 1 ? `${at + 1} / ${n}` : ""))
      .child(ghost("viewer-open", "Open", t, () => { exec("open", [path]).catch(() => {}); }, "#ffffff"))
      .child(iconButton("viewer-x", "x", t, (cx) => { v.viewer = null; cx.notify(); }, "#ffffff")))
    .child(h_flex().flex_1().min_h(0).gap(8).items_center().justify_center()
      .when(n > 1, (el) => el.child(iconButton("viewer-prev", "chevron-left", t, (cx) => { v.viewer = { ...w, at: (at - 1 + n) % n }; cx.notify(); }, "#ffffff")))
      .child(image(path).max_w(300).max_h(420).rounded(8))
      .when(n > 1, (el) => el.child(iconButton("viewer-next", "chevron-right", t, (cx) => { v.viewer = { ...w, at: (at + 1) % n }; cx.notify(); }, "#ffffff"))));
}

// ---- the pane ----

/** "This item was deleted." (it was open and its file is gone). */
export function deletedItem(v, b, t) {
  return v_flex().flex_1().min_h(0).id("item-pane")
    .child(h_flex().px(14).pt(4).pb(8).child(backRow(v, t)))
    .child(h_flex().px(14).py(10).gap(8).items_center().text_size(13).text_color(t.muted).child(ic("trash", 14, t.muted)).child("This item was deleted."));
}
const backRow = (v, t) => h_flex().id("item-back").h(22).pr(6).gap(4).items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted).hover((s) => s.text_color(t.foreground))
  .on_click((_e, cx) => v.closeItem(cx)).child(ic("arrow-left", 13, t.muted)).child(v.room ? "Back" : "Home");

export function itemTab(v, b, i, t, wide) {
  const all = v.itemsBy[b.slug] ?? [];
  const open = all.filter((x) => !closed(x)).sort((x, y) => x.n - y.n), list = closed(i) ? all.filter(closed) : open;
  const at = Math.max(0, list.findIndex((x) => x.n === i.n));
  const L = lineOf(v, b, i), ask = L.shown != null ? i.asks[L.shown] : null;
  const key = `${b.slug}#${i.n}`;
  const chatTitle = S.chatsOf(b).find((c) => c.id === i.chat)?.title ?? "Home Chat";
  const width = wide ? 340 : (v.size ?? 360);
  // Links by kind; a pull request's state is read in the background.
  const ctx = { workers: v.workers ?? [], autos: v.autos ?? [], chats: S.chatsOf(b), item: i };
  const chips = i.links.map((l) => linkOf(l, ctx));
  for (const c of chips) if (c.kind === "pr") readPr(c.link);
  const withLinks = { ...i, chips, waits: waitsOf(i, v.autos, chips) };
  const rows = activityOf(i), shown = v.earlier?.[key] ?? 12, pend = v.pendingBy?.[key] ?? [];
  const cards = rows.slice(-shown).map((r) => (r.wait ? waitCard(b, t, i, r, key) : r.event ? eventCard(v, b, t, i, r, key) : commentCard(v, b, t, i, r, key))).filter(Boolean);
  const long = i.description.length > 260 || i.description.split("\n").length > 4;
  const created = i.created ? stamp(i.created) : "";
  const subWhere = !wide && width >= 360 ? `Item ${i.n} · ${chatTitle}${created ? " ·" : ""}` : "";
  const chat = h_flex().id("item-chat").h(24).px(7).gap(5).items_center().rounded(6).bg(t.raised).text_size(12).cursor_pointer().on_click((_e, cx) => { v.narrowPanel = false; v.selectChat(i.chat, cx); })
    .child(ic(i.chat === S.HOME ? "house" : "message-square", 11, t.muted)).child(div().truncate().child(chatTitle));
  const head = v_flex().px(14).pt(4).pb(8).gap(6).flex_none().border_b(1).border_color(t.border)
    .child(h_flex().child(backRow(v, t)))
    .child(div().max_h(42).overflow_hidden().text_size(15).font_semibold().child(h_flex().flex_wrap().gap(5).child(div().font_normal().text_color(t.muted).child(`#${i.n}`)).child(i.title)))
    .child(h_flex().gap(8).items_center().min_h(24)
      // Its status opens the six it can move to.
      .child(h_flex().id("item-status").h(24).px(6).gap(6).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => v.itemMenu(b, [i], "move"))
        .child(glyph(i, t)).child(div().text_size(12.5).text_color(i.status === "needs_you" ? ORANGE : t.foreground).child(S.STATUS_NAMES[i.status])).child(ic("chevron-down", 11, t.dim)))
      .child(h_flex().flex_1().min_w(0).gap(4).text_size(12).text_color(t.muted).child(div().truncate().child(subWhere)).child(div().flex_none().child(created))))
    .when(Boolean(i.snoozed), (el) => el.child(h_flex().gap(6).items_center().text_size(12).text_color(t.muted)
      .child(ic("alarm-clock", 12, t.muted)).child(div().flex_1().min_w(0).truncate().child(`Snoozed until ${whenLabel(i.snoozed)}`))
      .child(h_flex().id("item-unsnooze").h(22).px(8).items_center().rounded(6).border_1().border_color(t.input).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => v.act(cx, () => S.snoozeItem(b, i, null))).child("Unsnooze"))))
    .child(linkRow(v, b, t, withLinks, width) ?? div());
  const body = v_flex().id("item-body").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(v.itemScroll).px(14).py(10).gap(12)
    .when(Boolean(i.description), (el) => el.child(v_flex().gap(2)
      .child(div().text_size(13).when(long && !v.fullText?.[key], (x) => x.max_h(57).overflow_hidden()).child(TextView.markdown(`item-desc-${i.n}`, i.description).selectable()))
      .when(long, (x) => x.child(h_flex().child(ghost("desc-more", v.fullText?.[key] ? "Show less" : "Show more", t, (cx) => { v.fullText = { ...(v.fullText ?? {}), [key]: !v.fullText?.[key] }; cx.notify(); }, t.muted))))))
    .when(Boolean(i.close_note) && closed(i), (el) => el.child(h_flex().gap(8).items_start().child(div().w(84).flex_none().text_size(12).text_color(t.muted).child(i.status === "done" ? "Done:" : "Canceled:")).child(div().flex_1().text_size(13).child(i.close_note))))
    .child(h_flex().gap(8).items_center().child(div().w(84).flex_none().text_size(12).text_color(t.muted).child("Chat")).child(chat))
    .when(Boolean(i.done_means), (el) => el.child(h_flex().gap(8).items_start().child(div().w(84).flex_none().text_size(12).text_color(t.muted).child("Done means")).child(div().flex_1().text_size(13).child(i.done_means))))
    .child(v_flex().gap(2)
      .child(div().text_size(12).text_color(t.muted).child("Activity"))
      .when(rows.length > shown, (x) => x.child(h_flex().child(ghost("act-earlier", "Show earlier", t, (cx) => { v.earlier = { ...(v.earlier ?? {}), [key]: shown + 50 }; cx.notify(); }, t.muted))))
      .children(cards)
      .children(pend.map((p) => pendingCard(v, b, t, i, key, p)))
      .when(ask || Object.keys(L.held).length > 0, (x) => x.child(questionCard(v, b, t, i, L)))
      .when(!cards.length && !pend.length && !ask, (x) => x.child(div().py(6).text_size(13).text_color(t.muted).child("No comments yet."))));
  // Asked to be at the bottom (an answer or a comment was sent): the last child of the body is the Activity.
  if (v.itemBottom) { v.itemBottom = false; v.itemScroll.scroll_to_item(1 + Number(Boolean(i.description)) + Number(Boolean(i.close_note) && closed(i)) + Number(Boolean(i.done_means))); }
  return v_flex().id("item-pane").relative().flex_1().min_h(0).track_focus(v.itemFocus)
    .on_key_down((e, cx) => v.itemKey(e, cx, i, list, at, L, ask))
    .child(head).child(body)
    .child(commentBox(v, b, t, i, ask, list, at))
    .child(viewer(v, t) ?? div());
}

export { placeholderFor };

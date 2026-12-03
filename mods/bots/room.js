// A group's room (Orca: BotGroupChat.tsx, BotGroupTurn.tsx, BotGroupApprovalDock.tsx): the room's threads as tabs,
// what the owner and its bots said, each bot's turn under the post it answers (opening to that member's session),
// who is working now, the approvals dock, and the composer with its "Replies" choice; on the right the group's
// own panel (groupitems.js). Drawn from the state main.js keeps (`v.group`, `v.thread`, `v.roomItems`, `v.roomTurns`,
// `v.roomSessions`, `v.roomPerms`, `v.roomFiles`); what its controls do are main.js methods.

import { div, image } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextView } from "gpui-base";
import { run, shared } from "herdr";
import { exec } from "./win.js";
import * as S from "./store.js";
import * as G from "./groups.js";
import { ORANGE, CLEAR, span, ic, picture, button, iconButton, lookOf, spinner, small } from "./ui.js";
import { menu } from "./nav.js";
import { topBar, barButton, lightsOf } from "./panel.js";
import { faces } from "./side.js";
import { groupPanel } from "./groupitems.js";

// The chat's own renderer for a member's session (transcript.js, when it is there): tools, thinking, diffs.
let Tx = null;
import("./transcript.js").then((m) => { if (typeof m.renderTranscriptItems === "function") Tx = m; }).catch(() => {});

const row = (el) => h_flex().w_full().flex_none().justify_center().px(24).child(v_flex().w_full().max_w(760).child(el));
const busy = (s) => s === "working" || s === "starting" || s === "blocked";
const md = (id, text) => TextView.markdown(id, text).selectable();

// A turn's session as rows: through the chat's renderer when it exists, else its steps and words.
function detail(v, b, key, items, t, live) {
  // The chat's renderer gives rows (an array); nested = inside this turn's card: no centring, no "Worked for" header of its own.
  if (Tx) { try { const rows = Tx.renderTranscriptItems(v, b, items, { t, nested: true, live, key: `${key}-` }); if (rows.length) return v_flex().gap(4).children(rows); } catch {} }
  const rows = items.slice(-80);
  if (!rows.length) return div().text_size(12).text_color(t.dim).child(live ? "Nothing yet." : "Nothing to show for this turn.");
  return v_flex().gap(5).children(rows.map((i, n) => (i.kind === "text" ? div().text_size(12.5).child(md(`rd-${key}-${n}`, i.text))
    : i.kind === "error" || i.kind === "limit" ? div().text_size(12).text_color(t.ansi1).child(i.text)
    : h_flex().gap(7).items_start().text_size(12).text_color(t.muted).child(div().mt(6).size(4).rounded(4).flex_none().bg(t.dim)).child(div().flex_1().min_w(0).child(i.text ?? i.kind)))));
}

// ---- the bar: the room and its threads as tabs ----

function bar(v, t, g, members) {
  const tab = (thread) => {
    const on = (v.thread ?? "") === thread, label = G.roomLabel(g, thread);
    const el = h_flex().id(`room-tab-${thread || "main"}`).h(29).px(10).gap(8).flex_none().items_center().rounded(7).cursor_pointer().text_size(12.8)
      .border(1).border_color(on ? t.border : t.chrome).bg(on ? t.raised : t.chrome).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(on ? t.raised : t.hover))
      .on_click((e, cx) => { if (e?.click_count === 2 && thread) v.renameThreadAsk(thread); else v.selectThread(thread, cx); })
      .child(thread ? ic("messages-square", 14, t.muted) : faces(members, 18, t, on ? t.raised : t.chrome))
      .child(div().max_w(thread ? 170 : 260).truncate().child(label));
    // A thread can be renamed from its tab's own menu.
    return thread ? el.on_mouse_down("right", () => menu([["Rename thread…", `gtrename-${thread}`]])) : el;
  };
  const wide = (v.size ?? 1200) >= 860 + (shared("bots.sidebar") !== shared("layout") ? 220 : 0);
  const needs = members.reduce((n, b) => n + v.needs(b), 0);
  return topBar(t, v.inView ? lightsOf() : 10, [
    ...(v.inView ? [barButton("view-back", "", "arrow-left", t, (cx) => v.leave(cx)).tooltip("Back to your tabs")] : []),
    tab(""), ...G.threadsOf(g).map((x) => tab(x.id)),
    h_flex().id("room-add").size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`New thread in ${g.name}`).on_click(() => menu([[`New thread in ${g.name}`, "gnewthread", false, "starts fresh"]])).child(ic("plus", 14, t.dim)),
  ], [
    ...(!wide ? [barButton("show-items", needs ? `Items · ${needs}` : "Items", "list-checks", t, (cx) => { v.narrowPanel = true; cx.notify(); })] : []),
  ]);
}

// ---- the transcript ----

function ownerRow(m, t) {
  const images = (m.files ?? []).filter((f) => f.image), files = (m.files ?? []).filter((f) => !f.image);
  return row(v_flex().w_full().items_end().pt(14).pb(2).gap(6)
    .when(Boolean(m.automation), (el) => el.child(h_flex().gap(5).items_center().text_size(11.5).text_color(t.dim).child(ic("clock", 12, t.dim)).child(`Automation · ${m.automation.name}`)))
    .when(images.length > 0, (el) => el.child(h_flex().flex_wrap().gap(6).justify_end().children(images.map((f, n) => div().id(`rm-img-${m.id}-${n}`).size(88).rounded(8).overflow_hidden().bg(t.raised).border_1().border_color(t.border)
      .cursor_pointer().tooltip(f.name).on_click(() => { exec("open", [f.path]).catch(() => {}); }).child(image(f.path).size(88))))))
    .when(files.length > 0, (el) => el.child(h_flex().flex_wrap().gap(6).justify_end().children(files.map((f, n) => h_flex().id(`rm-file-${m.id}-${n}`).h(24).px(8).gap(5).items_center().rounded(6).bg(t.raised)
      .text_size(11.5).text_color(t.muted).child(ic("file-text", 12, t.muted)).child(div().max_w(220).truncate().child(f.name))))))
    .when(Boolean(m.text.trim()), (el) => el.child(div().id(`rm-${m.id}`).max_w(600).px(14).py(10).rounded(12).border_1().border_color(t.border).bg(t.raised).text_size(13.5).child(m.text))));
}

// What a turn's header says while it has not produced anything yet.
function pending(turn, st, t) {
  if (turn?.state === "queued") return "Queued";
  if (turn?.state === "unconfirmed") return "Delivery unconfirmed";
  return st == null || st === "starting" ? "Starting…" : null;
}

function botRow(v, m, t) {
  const b = v.bots.find((x) => x.slug === m.author.bot), key = m.id;
  const open = Boolean(v.roomOpen?.has(key)), took = m.took;
  return row(v_flex().pt(10).gap(4)
    .child(h_flex().gap(8).items_center().text_size(13).text_color(t.muted)
      .child(b ? picture(lookOf(b), 20) : div().size(20).rounded(5).bg(t.raised))
      .child(div().font_semibold().text_color(t.foreground).child(m.author.name))
      // "Worked for 12s" opens what the member did in this turn.
      .when(Boolean(took) && Boolean(b), (el) => el.child(h_flex().id(`rm-turn-${key}`).h(20).px(4).gap(3).items_center().rounded(5).cursor_pointer().text_size(12).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => v.toggleTurn(key, m.author.bot, cx)).child(`Worked for ${span(took)}`).child(ic(open ? "chevron-down" : "chevron-right", 12, t.dim))))
      .when(!b, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("Member removed")))
      .child(div().flex_1())
      .when(Boolean(b), (el) => el.child(iconButton(`rm-reply-${m.id}`, "corner-up-left", t, (cx) => v.replyTo(m.author.name, cx)).tooltip(`Reply to ${m.author.name}`))))
    .when(open && Boolean(b), (el) => el.child(v_flex().pl(28).pb(4).gap(6).child(detail(v, b, key, G.turnItems(v.roomSessions?.[m.author.bot], m.at - (took ?? 0), m.at), t, false))))
    .child(div().pl(28).text_size(13.5).child(md(`rm-${m.id}`, m.text))));
}

// A member at work: its state, what it is doing, Stop; its approval is in the dock under the transcript.
function liveRow(v, b, turn, st, t) {
  const key = `live-${b.slug}`, open = Boolean(v.roomOpen?.has(key)), wait = pending(turn, st, t);
  const items = G.turnItems(v.roomSessions?.[b.slug], turn?.at ?? Date.now(), null);
  const step = [...items].reverse().find((i) => i.kind === "step");
  return row(v_flex().pt(10).gap(4)
    .child(h_flex().gap(8).items_center().text_size(13).text_color(t.muted)
      .child(picture(lookOf(b), 20))
      .child(div().font_semibold().text_color(t.foreground).child(b.name))
      .when(st === "blocked", (el) => el.child(div().size(7).rounded(7).flex_none().bg(ORANGE)).child("Waiting for you"))
      .when(st !== "blocked" && Boolean(wait), (el) => el.child(spinner(12, t.working)).child(wait))
      .when(st !== "blocked" && !wait, (el) => el.child(spinner(12, t.working)).child(h_flex().id(`rm-turn-${key}`).h(20).px(4).gap(3).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => v.toggleTurn(key, b.slug, cx)).child(`Working for ${span(Date.now() - (turn?.at ?? Date.now()))}`).child(ic(open ? "chevron-down" : "chevron-right", 12, t.dim))))
      .child(div().flex_1())
      .child(iconButton(`rm-stop-${b.slug}`, "square", t, (cx) => v.stopRoom(b.slug, cx)).tooltip(`Stop ${b.name}`))
      .child(iconButton(`rm-live-reply-${b.slug}`, "corner-up-left", t, (cx) => v.replyTo(b.name, cx)).tooltip(`Reply to ${b.name}`)))
    .when(!open && Boolean(step) && st !== "blocked", (el) => el.child(div().pl(28).truncate().text_size(12).text_color(t.dim).child(step.text)))
    .when(open, (el) => el.child(v_flex().pl(28).pb(4).child(detail(v, b, key, items, t, true)))));
}

// ---- approvals (Orca: BotGroupApprovalDock.tsx) ----

function dock(v, members, t) {
  const waiting = members.filter((b) => S.statusOf(b, G.roomChat(v.group, v.thread ?? "")) === "blocked");
  if (!waiting.length) return null;
  const b = waiting.find((x) => x.slug === v.dockSlug) ?? waiting[0], perm = v.roomPerms?.[b.slug];
  const label = `${b.name} · Needs you`;
  return h_flex().w_full().flex_none().justify_center().px(24).pb(8).child(v_flex().w_full().max_w(760).gap(6)
    .child(waiting.length > 1
      ? h_flex().id("dock-pick").h(28).px(10).gap(6).self_start().items_center().rounded(7).border_1().border_color(t.input).cursor_pointer().text_size(12).hover((s) => s.bg(t.hover))
        .on_click(() => menu([["Needs you", null], ...waiting.map((x) => [`${x.slug === b.slug ? "✓ " : "   "}${x.name} · Needs you`, `gdock-${x.slug}`])])).child(label).child(ic("chevron-down", 12, t.dim))
      : div().text_size(12).text_color(t.dim).child(label))
    .child(v_flex().p(12).gap(8).rounded(12).border_1().border_color(t.border).bg(t.surface)
      .child(h_flex().gap(8).items_center().child(ic("shield", 14, ORANGE)).child(div().text_size(13).font_semibold().child(perm?.text ? "Permission" : "Waiting for you")))
      .child(div().max_h(140).overflow_hidden().text_size(12).text_color(t.muted).child(perm?.text ?? "It asks something in its terminal that cannot be answered here."))
      .child(h_flex().gap(8)
        .when(Boolean(perm?.text), (el) => el.child(button(`dock-yes-${b.slug}`, "Approve once", t, (cx) => v.answerRoom(b, true, cx), true)).child(button(`dock-no-${b.slug}`, "Decline", t, (cx) => v.answerRoom(b, false, cx))))
        .when(Boolean(perm?.address), (el) => el.child(button(`dock-open-${b.slug}`, perm?.text ? "Open terminal" : "Answer in terminal", t, () => run("terminal.peek", { terminal: perm.address })))))));
}

// ---- the composer ----

function attachments(v, t) {
  const files = v.roomFiles ?? [];
  if (!files.length) return null;
  return h_flex().px(6).pt(4).gap(6).flex_wrap().children(files.map((f, n) => h_flex().id(`room-file-${n}`).h(26).pl(4).pr(6).gap(6).items_center().rounded(7).bg(t.raised).border_1().border_color(t.border)
    .text_size(11.5).text_color(t.muted)
    .child(f.image ? div().size(18).rounded(4).overflow_hidden().child(image(f.path).size(18)) : ic("file-text", 13, t.muted))
    .child(div().max_w(180).truncate().child(f.name))
    .child(div().id(`room-file-x-${n}`).tooltip("Remove attachment").cursor_pointer().on_click((_e, cx) => { v.roomFiles = files.filter((_x, i) => i !== n); cx.notify(); }).child(ic("x", 11, t.dim)))));
}

function composer(v, t, g, members, working) {
  const typed = v.roomMsg.value().trim(), has = Boolean(typed) || (v.roomFiles ?? []).length > 0;
  const to = typed ? G.addressed(g, typed, v.bots) : { bots: [] };
  const mode = g.reply?.kind === "all" ? "All bots" : g.reply?.kind === "bot" ? members.find((b) => b.slug === g.reply.bot)?.name ?? "Only when mentioned" : "Only when mentioned";
  // What the Replies button says for the message being typed.
  const replies = to.error ? "Correct mention" : typed && G.mentionsOf(typed, members).bots.length
    ? (to.bots.length === members.length && members.length > 1 ? `All bots · ${members.length}` : to.bots.length === 1 ? members.find((b) => b.slug === to.bots[0])?.name : `${to.bots.length} mentioned`) : mode;
  const ready = has && !to.error;
  return v_flex().w_full().flex_none()
    .when(Boolean(v.note), (el) => el.child(row(div().pb(6).text_size(12).text_color(t.ansi1).child(v.note))))
    .when(Boolean(to.error) && !v.note, (el) => el.child(row(div().pb(6).text_size(12).text_color(t.ansi1).child(to.error))))
    .child(h_flex().w_full().justify_center().px(24).pb(12)
      .child(v_flex().id("room-composer").w_full().max_w(760).p(6).gap(4).rounded(12).border_1().border_color(t.input).bg(t.surface)
        .on_drop((e, cx) => v.roomDrop(e.paths ?? [], cx))
        .child(attachments(v, t) ?? div())
        .child(div().px(6).pt(4).child(Textarea.new(v.roomMsg).w_full().text_size(13.5)))
        .child(h_flex().items_center().gap(4)
          .child(iconButton("room-attach", "paperclip", t, (cx) => v.roomAttach(cx)).tooltip("Attach file"))
          // Who can be mentioned: a press puts the name in the message.
          .children([...members.map((b) => [b.name, b.slug]), ["everyone", "everyone"]].slice(0, 6).map(([name, key]) => h_flex().id(`room-at-${key}`).h(22).px(6).items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { const had = v.roomMsg.value(); v.roomMsg.set_value(`${had}${had && !had.endsWith(" ") ? " " : ""}@${name} `); v.roomMsg.focus(); cx.notify(); }).child(`@${name}`)))
          .child(div().flex_1())
          .child(h_flex().id("room-replies").h(24).px(8).gap(4).flex_none().items_center().rounded(7).cursor_pointer().text_size(12).text_color(to.error ? t.ansi1 : t.muted).bg(CLEAR)
            .hover((s) => s.bg(t.hover)).on_click(() => v.repliesMenu()).child(`Replies: ${replies}`).child(ic("chevron-down", 12, t.dim)))
          .child(working && !ready
            ? h_flex().id("room-stop").ml(4).size(26).flex_none().items_center().justify_center().rounded(26).cursor_pointer().bg(t.solid)
              .on_click((_e, cx) => v.stopRoom(null, cx)).child(ic("square", 11, t.solid_foreground))
            : h_flex().id("room-send").ml(4).size(26).flex_none().items_center().justify_center().rounded(26).cursor_pointer()
              .bg(ready ? t.solid : t.raised).on_click((_e, cx) => v.postRoom(cx)).child(ic("arrow-up", 14, ready ? t.solid_foreground : t.dim))))));
}

// ---- the room ----

export function renderRoom(v, t) {
  const g = v.group, thread = v.thread ?? "";
  const members = g.members.map((s) => v.bots.find((b) => b.slug === s)).filter(Boolean);
  const chat = G.roomChat(g, thread);
  const wide = (v.size ?? 1200) >= 860 + (shared("bots.sidebar") !== shared("layout") ? 220 : 0);
  const panel = !wide && v.narrowPanel;
  const turning = new Map((v.roomTurns ?? []).map((x) => [x.bot, x]));
  const rows = [div().h(8).flex_none()];
  if (v.roomMore) rows.push(row(h_flex().justify_center().pb(6).child(small("room-earlier", "Load earlier messages", t, (cx) => v.loadEarlierRoom(cx)))));
  const base = rows.length;
  for (const m of v.roomItems) {
    if (m.author === "owner") rows.push(ownerRow(m, t));
    else if (m.line) rows.push(row(h_flex().w_full().justify_center().py(6).text_size(11.5).text_color(t.dim).child(G.peerText(m))));
    else rows.push(botRow(v, m, t));
  }
  // Who is at work now, each with its own stop.
  for (const b of members) {
    const st = S.statusOf(b, chat), turn = turning.get(b.slug);
    if (turn || st === "working" || st === "blocked") rows.push(liveRow(v, b, turn, st, t));
  }
  rows.push(div().h(12).flex_none());
  // Reading position: scrolls to the end only when it was at the end (or the owner just posted); keeps its place when earlier messages load.
  const pos = v.scroll, atEnd = pos.content_size().height <= pos.viewport_size().height + 1 || pos.offset().y + pos.viewport_size().height >= pos.content_size().height - 48;
  v.roomAtEnd = atEnd;
  if (v.toBottom) { v.toBottom = false; v.scroll.scroll_to_item(rows.length - 1); }
  else if (v.keepId) { const at = v.roomItems.findIndex((m) => m.id === v.keepId); v.keepId = null; if (at >= 0) v.scroll.scroll_to_item(base + at); }
  const working = members.some((b) => { const st = S.statusOf(b, chat); return st === "working" || st === "starting"; }) || (v.roomTurns ?? []).length > 0;
  const empty = v.roomLoaded && v.roomItems.length === 0 && !working;
  const dockEl = dock(v, members, t);
  return h_flex().flex_1().min_w(0).h_full()
    .when(!panel, (el) => el.child(v_flex().flex_1().min_w(0).h_full()
      .child(bar(v, t, g, members))
      .child(!v.roomLoaded ? v_flex().flex_1().min_h(0).items_center().pt(32).child(div().text_size(13).text_color(t.dim).child("Loading group…"))
        : empty
          ? v_flex().flex_1().min_h(0).items_center().justify_center().gap(10).px(24)
            .child(faces(members, 84, t, t.background))
            .child(div().text_size(16).font_semibold().child(G.roomLabel(g, thread)))
            .child(div().max_w(460).text_size(12.5).text_color(t.muted).child("Start a conversation with this group. Mention bots with @Name or @everyone."))
          : div().relative().flex_1().min_h(0)
            .child(v_flex().id("room-rows").size_full().track_scroll(v.scroll).overflow_y_scrollbar().children(rows))
            .when(!atEnd, (el) => el.child(h_flex().absolute().bottom(10).left(0).right(0).justify_center()
              .child(h_flex().id("room-jump").h(28).px(12).gap(5).items_center().rounded(14).border_1().border_color(t.border).bg(t.raised).cursor_pointer().text_size(12).text_color(t.foreground)
                .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { v.toBottom = true; cx.notify(); }).child(ic("arrow-down", 12, t.muted)).child("Jump to latest")))))
      .child(dockEl ?? div())
      .child(composer(v, t, g, members, working))))
    .when(wide || panel, (el) => el.child(v_flex().h_full().when(!wide, (x) => x.flex_1().min_w(0))
      .when(panel, (x) => x.child(h_flex().h(34).px(10).flex_none().items_center().bg(t.chrome).child(button("show-room", "Back to room", t, (cx) => { v.narrowPanel = false; cx.notify(); }))))
      .child(groupPanel(v, g, members, t, wide))));
}

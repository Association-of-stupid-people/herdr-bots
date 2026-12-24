// A group's room: what the owner and its bots said, each bot's turn under the post it answers,
// who is working now, and the composer with its "Replies" choice. Drawn from the state main.js
// keeps (`v.group`, `v.roomItems`, `v.roomTurns`); what its controls do are main.js methods.

import { div } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextView } from "gpui-base";
import { run } from "herdr";
import * as S from "./store.js";
import * as G from "./groups.js";
import { ORANGE, CLEAR, span, ic, picture, button, iconButton, small, lookOf, spinner, awaited, hand, latest, holdPlace, EARLIER, FOOT, FOOT_SHORT } from "./ui.js";
import { firstDrawn, stops, drew, wheel, previewing, elementOf, DRAWN } from "./reading.js";
import { groupDialog } from "./nav.js";
import { topBar, barButton, lightsOf, CHAT_PAGE } from "./panel.js";
import { partial } from "./stream.js";
import { faces } from "./side.js";

const row = (el) => h_flex().w_full().flex_none().justify_center().px(24).child(v_flex().w_full().max_w(760).min_w(0).child(el));

/** What the room draws of the message being typed: whether there is one, whom it goes to, what the Replies button says. */
export function composerSays(v) {
  const g = v.group, typed = v.roomMsg.value().trim();
  const members = g.members.map((s) => v.bots.find((b) => b.slug === s)).filter(Boolean);
  const to = typed ? G.addressed(g, typed, v.bots) : { bots: [] };
  const mode = g.reply?.kind === "all" ? "All bots" : g.reply?.kind === "bot" ? members.find((b) => b.slug === g.reply.bot)?.name ?? "Only when mentioned" : "Only when mentioned";
  const replies = to.error ? "Correct mention" : typed && G.mentionsOf(typed, members).bots.length
    ? (to.bots.length === members.length && members.length > 1 ? `All bots · ${members.length}` : to.bots.length === 1 ? members.find((b) => b.slug === to.bots[0])?.name : `${to.bots.length} mentioned`) : mode;
  return { ready: Boolean(typed) && !to.error, error: to.error ?? null, replies };
}

export function renderRoom(v, t) {
  const g = v.group;
  const members = g.members.map((s) => v.bots.find((b) => b.slug === s)).filter(Boolean);
  const chat = G.roomChat(g);
  const says = composerSays(v), replies = says.replies, to = { error: says.error };
  const rows = [div().h(8).flex_none()];
  const turning = new Map((v.roomTurns ?? []).map((x) => [x.bot, x]));
  const md = (id, text) => TextView.markdown(id, text).selectable();
  // Only the newest: every keystroke in the composer redraws the room. A reader up in it keeps what is above them.
  const at = v.roomAt, limit = v.roomLimit ?? CHAT_PAGE, all = v.roomItems;
  const from = firstDrawn(at, all, limit);
  const turnOf = (id, text, action) => row(h_flex().w_full().h(EARLIER).justify_center().items_center().child(small(id, text, t, action)));
  if (from > 0) rows.push(turnOf("room-earlier", "Show earlier", (cx) => { v.roomLimit = Math.min(DRAWN, limit + CHAT_PAGE); v.showEarlier(at, cx, all, from); }));
  if (at.anchor) at.anchor.index = null;
  const stop = stops(at, all, CHAT_PAGE), marks = []; // where a later draw may start: [row, id]
  let end = from;
  // What each member is writing: known before the posts are drawn, as one may take a preview's place.
  const previews = new Map(members.map((b) => { const { said, since } = v.roomSaid(b.slug); return [b.slug, partial(b, chat, said, { since })]; }));
  previewing(at, [...previews.values()].flat().map((m) => [`rm-live-${m.id}`, m.text]));
  for (; end < all.length; end++) {
    const m = all[end];
    if (stop(end, rows.length)) break;
    marks.push([rows.length, m.id]);
    try {
    if (at.anchor?.id === m.id) at.anchor.index = rows.length;
    if (m.author === "owner") {
      rows.push(row(h_flex().w_full().justify_end().pt(14).pb(2).child(div().id(`rm-${m.id}`).max_w(600).min_w(0).px(14).py(10).rounded(12).border_1().border_color(t.border).bg(t.raised).text_size(13.5).child(m.text))));
      continue;
    }
    const b = v.bots.find((x) => x.slug === m.author.bot);
    if (m.line) { rows.push(row(h_flex().w_full().justify_center().py(6).text_size(11.5).text_color(t.dim).child(m.text))); continue; }
    rows.push(row(v_flex().pt(10).gap(4)
      .child(h_flex().gap(8).items_center().text_size(13).text_color(t.muted)
        .child(b ? picture(lookOf(b), 20) : div().size(20).rounded(5).bg(t.raised))
        .child(div().min_w(0).truncate().font_semibold().text_color(t.foreground).child(m.author.name))
        .when(Boolean(m.took), (el) => el.child(div().flex_none().text_size(12).child(`Worked for ${span(m.took)}`)))
        .when(!b, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child("Member removed")))
        .child(div().flex_1())
        .when(Boolean(b), (el) => el.child(iconButton(`rm-reply-${m.id}`, "corner-up-left", t, (cx) => { v.roomMsg.set_value(G.replyTo(m.author.name, v.roomMsg.value(), v.bots.map((x) => x.name))); v.roomMsg.focus(); cx.notify(); }).tooltip(`Reply to ${m.author.name}`))))
      .child(div().pl(28).text_size(13.5).child(md(elementOf(at, m.id, `rm-${m.id}`, G.saidIn(m)), m.text)))));
    } catch (e) { rows.push(row(div().py(4).text_size(12).text_color(t.ansi1).child(`Couldn’t draw this message: ${e?.message ?? e}`))); }
  }
  drew(at, all, from, end);
  // Who is at work now, each with its own stop.
  let asking = 0, atWork = 0;
  const foot = rows.length;
  for (const b of members) {
    const st = S.statusOf(b, chat), turn = turning.get(b.slug);
    // What it is writing, where its message will stand: also between its turn and the post.
    const writing = () => previews.get(b.slug).forEach((m, n) => {
      // What it writes for another post gets a head of its own, as its message will: not read as one.
      if (n) rows.push(row(h_flex().pt(10).gap(8).items_center().text_size(13).child(picture(lookOf(b), 20)).child(div().min_w(0).truncate().font_semibold().text_color(t.foreground).child(b.name))));
      rows.push(row(div().pl(28).text_size(13.5).child(md(`rm-live-${m.id}`, m.text))));
    });
    if (!turn && st !== "working" && st !== "blocked") { writing(); continue; }
    const term = S.term(b, chat);
    atWork++;
    if (st === "blocked") asking++;
    rows.push(row(h_flex().pt(10).gap(8).items_center().text_size(13).text_color(t.muted)
      .child(picture(lookOf(b), 20))
      .child(div().min_w(0).truncate().font_semibold().text_color(t.foreground).child(b.name))
      .when(st === "blocked", (el) => el.child(div().size(7).rounded(7).flex_none().bg(ORANGE)).child(div().flex_none().child("Needs you: it waits for your approval")))
      .when(st !== "blocked", (el) => el.child(spinner(12, t.working)).child(div().flex_none().child(st == null || st === "starting" ? "Starting…" : `Working for ${span(Date.now() - (turn?.at ?? Date.now()))}`)))
      .child(div().flex_1())
      .when(st === "blocked" && Boolean(term), (el) => el
        .child(button(`rm-peek-${b.slug}`, "Open terminal", t, () => run("terminal.peek", { terminal: term.address })))
        .child(button(`rm-deny-${b.slug}`, "Deny", t, (cx) => v.act(cx, () => S.answerAt(term.address, false), `perm-${term.address}`)))
        .child(button(`rm-allow-${b.slug}`, "Allow once", t, (cx) => v.act(cx, () => S.answerAt(term.address, true), `perm-${term.address}`), true)))
      .child(iconButton(`rm-stop-${b.slug}`, "square", t, (cx) => v.stopRoom(b.slug, cx)).tooltip(`Stop ${b.name}`))));
    writing();
  }
  // Where the drawn part stops short, who is at work belongs to the end, further down.
  if (at.cut) {
    rows.length = foot;
    rows.push(turnOf("room-newer", "Show newer", (cx) => v.showNewer(at, cx, marks, foot, all[end]?.id)));
  }
  rows.push(div().h(at.cut ? FOOT_SHORT : FOOT).flex_none());
  // A row for who has started, or a card to answer: a reader at the end is taken to it.
  if (at.following && (asking > at.cards || atWork > at.busy)) at.jump = true;
  at.cards = asking; at.busy = atWork;
  at.end = rows.length - 1;
  if (at.jump) { at.jump = false; at.anchor = null; at.stuck = null; at.handle.scroll_to_item(at.end); }
  else holdPlace(rows, at);
  const key = `room:${g.id}`, read = at.loadedKey === key;
  const failed = !read && v.roomError?.key === key ? v.roomError.text : null;
  const working = members.some((b) => { const st = S.statusOf(b, chat); return st === "working" || st === "starting"; }) || (v.roomTurns ?? []).length > 0;
  const ready = says.ready;
  return v_flex().flex_1().min_w(0).h_full()
    // The room's bar, drawn as the bot's (and as Herdr's tab bar, whose place it takes).
    .child(topBar(t, v.inView ? lightsOf() : 10, [
      ...(v.inView ? [barButton("view-back", "", "arrow-left", t, (cx) => v.leave(cx)).tooltip("Back to your tabs")] : []),
      h_flex().h(29).px(10).gap(8).flex_none().items_center().rounded(7).border(1).border_color(t.border).bg(t.raised).text_size(12.8)
        .child(faces(members, 18, t, t.raised)).child(div().max_w(260).truncate().child(g.name)),
      div().pl(6).min_w(0).max_w(360).truncate().text_size(11.5).text_color(t.dim).child(members.map((b) => b.name).join(", ") || "Every bot has left this group."),
    ], [barButton("room-members", "Manage members…", "users", t, () => groupDialog(g.id))]))
    .child(read && v.roomItems.length === 0 && !working
      ? v_flex().flex_1().min_h(0).items_center().justify_center().gap(10).px(24)
        .child(faces(members, 84, t, t.background))
        .child(div().text_size(16).font_semibold().child(g.name))
        .child(div().max_w(460).text_size(12.5).text_color(t.muted).child("Start a conversation with this group. Mention bots with @Name or @everyone."))
      : hand(v_flex().id("room-hand").relative().flex_1().min_h(0), at)
        .child(v_flex().id(`room-rows-${g.id}`).flex_1().min_h(0).track_scroll(at.handle).on_scroll_wheel((e, cx) => { if (wheel(at, e)) cx.notify(); }).overflow_y_scrollbar().children(rows))
        .when(!read && !v.roomItems.length, (el) => el.child(v_flex().absolute().top(0).left(0).size_full().child(awaited(t, failed))))
        .when(!at.following && (at.below || at.cut || asking > 0), (el) => el.child(latest("room-latest", asking > 0, t, (cx) => { v.toEnd(at); cx.notify(); }))))
    .when(Boolean(v.note) && v.note !== failed, (el) => el.child(row(div().pb(6).text_size(12).text_color(t.ansi1).child(v.note))))
    .when(Boolean(to.error) && !v.note, (el) => el.child(row(div().pb(6).text_size(12).text_color(t.ansi1).child(to.error))))
    .child(h_flex().w_full().flex_none().justify_center().px(24).pb(12)
      .child(v_flex().id("room-composer").w_full().max_w(760).p(6).gap(4).rounded(12).border_1().border_color(t.input).bg(t.surface)
        .child(div().px(6).pt(4).child(Textarea.new(v.roomMsg).w_full().text_size(13.5)))
        .child(h_flex().items_center().gap(4)
          // Who can be mentioned: a press puts the name in the message. Long names are cut, never Send.
          .child(h_flex().id("room-mentions").flex_1().min_w(0).overflow_hidden().gap(4).children([...members.map((b) => [b.name, b.slug]), ["everyone", "everyone"]].slice(0, 6).map(([name, key]) => h_flex().id(`room-at-${key}`).h(22).px(6).min_w(0).items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { const had = v.roomMsg.value(); v.roomMsg.set_value(`${had}${had && !had.endsWith(" ") ? " " : ""}@${name} `); v.roomMsg.focus(); cx.notify(); })
            .when(key === "everyone", (el) => el.flex_none()).child(div().max_w(160).truncate().child(`@${name}`)))))
          .child(h_flex().id("room-replies").h(24).px(8).gap(4).flex_none().items_center().rounded(7).cursor_pointer().text_size(12).text_color(to.error ? t.ansi1 : t.muted).bg(CLEAR)
            .hover((s) => s.bg(t.hover)).on_click(() => v.repliesMenu()).child(div().max_w(150).truncate().child(`Replies: ${replies}`)).child(ic("chevron-down", 12, t.dim)))
          .when(working, (el) => el.child(h_flex().id("room-stop").ml(4).size(26).flex_none().items_center().justify_center().rounded(26).cursor_pointer().bg(t.solid)
            .tooltip("Stop everyone").on_click((_e, cx) => v.stopRoom(null, cx)).child(ic("square", 11, t.solid_foreground))))
          .child(h_flex().id("room-send").ml(4).size(26).flex_none().items_center().justify_center().rounded(26).cursor_pointer()
            .bg(ready ? t.solid : t.raised).on_click((_e, cx) => v.postRoom(cx)).child(ic("arrow-up", 14, ready ? t.solid_foreground : t.dim))))))
    ;
}

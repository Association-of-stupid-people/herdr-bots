// The bot's view, drawn from the state main.js keeps: its chats in the middle (a strip of
// tabs, the conversation, the composer) and on the right its Home, Soul, Memory and Settings.
// `v` is the view (main.js); everything a control does is one of its methods.

import { div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { home, run, shared, layout, window, settings } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import * as R from "./runs.js";
import * as M from "./memory.js";
import { ORANGE, TILES, FADE, dayTime, clip, labelOf, span, clock, ic, picture, button, small, find, lookOf, spinner, guard, openPath, setupCard, awaited, hand, latest, holdPlace, holdOffset, EARLIER, FOOT, FOOT_SHORT } from "./ui.js";
import { firstDrawn, stops, drew, older, wheel, turnTo, previewing, elementOf, DRAWN } from "./reading.js";
import { newBotDialog, templatesDialog, reviewDialog } from "./nav.js";
import { partial } from "./stream.js";
import { merge, group as inRuns, isStep } from "./cards.js";
import { stepState, stepRows, loadFull } from "./chatsteps.js";
import { askDock, isWhole } from "./chatasks.js";
import { queueStrip } from "./chatqueue.js";
import { composerView, sentOf } from "./chatcomposer.js";
import { matchSent } from "./drafts.js";
import { meter, messageActions, withActions, actionsOut, actionSlot, sentFiles } from "./chatextras.js";
import { fullOfAsk } from "./asks.js";
import { isTrusting } from "./keeper.js";
import { shares } from "./chatparts.js";
import * as K from "./kit.js";
import { time } from "./time.js";
import { side } from "./home.js";
import { renderRoom } from "./room.js";

const closed = (i) => i.status === "done" || i.status === "canceled";
// What the bot did to an item in a turn, as its note says it (Orca's wording); the last entry is what follows the item's name.
const NOTE = { added: ["Added", ""], asked: ["Asked you about", ""], done: ["Marked", "done"], canceled: ["Canceled", ""], commented: ["Commented on", ""], linked: ["Linked something to", ""], updated: ["Updated", ""] };
const RANK = ["done", "canceled", "asked", "added", "commented", "moved", "linked", "updated"];
/** How much of a conversation is drawn: every keystroke redraws it, so only the newest, and more on request. */
export const CHAT_PAGE = 60;
const SLOW_START = 45000; // an agent this long without a word gets a card with what to do
// A turn's work: its tool calls and thinking. Without the session's cards, a step is only its line.
const isWork = (i) => i.kind === "step" || i.kind === "thinking" || isStep(i);

// What is missing, above whatever the view shows.
const setup = (v, t) => setupCard(v, t, "view").map((card) => div().w_full().min_w(0).px(24).pt(8).flex_none().child(card));

// What the owner is to know about the bot's rights: a mode its agent can't be held to, and
// terminals that still run with the rights they were started with.
function rightsBars(v, b, t) {
  // Its own ground and a line under it, as the paused bar has: nothing slides by under its button.
  const bar = (id, text, button) => h_flex().id(id).w_full().min_w(0).flex_none().px(K.SPACE.lg).py(K.SPACE.sm).gap(K.SPACE.sm).items_center()
    .bg(t.surface).border_b(1).border_color(t.border)
    .child(div().flex_1().min_w(0).text_size(K.TEXT.sm).text_color(K.tones(t).warn).child(text)).when(Boolean(button), (el) => el.child(button));
  const note = S.rightsNote(b), stale = S.staleTerms(b);
  // A terminal that doesn't say its rights was started by the version before: they may well be the same.
  const old = stale.filter((x) => !x.labels?.rights).length, other = stale.length - old;
  const some = (n, one, many) => `${n === 1 ? "A terminal" : `${n} terminals`} of ${b.name} ${n === 1 ? one : many}.`;
  const bars = [
    ...(other ? [["rights-stale", some(other, "still runs with other rights than it has now", "still run with other rights than it has now")]] : []),
    ...(old ? [["rights-old", some(old, "was started before the update", "were started before the update")]] : []),
  ];
  // One Restart for all of them, under the last line.
  const restart = () => K.button("rights-restart", "Restart", t, (cx) => v.restartStale(b, cx), { size: "sm", say: `Restart ${b.name}'s terminals` });
  return [
    ...(note ? [bar("rights-note", note)] : []),
    ...bars.map(([id, text], n) => bar(id, text, n === bars.length - 1 ? restart() : null)),
  ];
}

// A bot whose bot.json can't be read: which one, where the file is, and the two things to do.
// Try again: reads anew, and says how it went. A read that fails again would else look like nothing done.
function retry(v, p, cx) {
  if (v.retried?.busy) return;
  v.retried = { slug: p.slug, busy: true };
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      await v.reload(cx);
      if (v.bot) v.pick(v.sel, cx);
    } finally {
      v.retried = { slug: p.slug, at: Date.now() };
      cx.notify();
    }
  });
}

function brokenBot(v, t, p) {
  const tried = v.retried?.slug === p.slug ? v.retried : null;
  return v_flex().id("broken-bot").flex_1().min_w(0).h_full().items_center().justify_center().px(24)
    .child(v_flex().w_full().max_w(520).min_w(0).gap(10)
      .child(div().w_full().min_w(0).text_size(16).font_semibold().child(`Couldn’t read the bot “${p.slug}”`))
      .child(div().w_full().min_w(0).text_size(13).text_color(t.muted).child("Its file can’t be read. Fix or remove it, then try again."))
      .child(div().id("broken-path").w_full().min_w(0).text_size(12).child(`${p.home}/bot.json`))
      .child(h_flex().gap(8).flex_wrap().pt(4)
        .child(button("broken-open", "Open folder", t, () => openPath(p.home)))
        .child(button("broken-retry", tried?.busy ? "Trying…" : "Try again", t, (cx) => retry(v, p, cx), true))
        .when(v.inView, (el) => el.child(button("first-close", "Close", t, (cx) => v.leave(cx)))))
      .when(Boolean(tried?.at), (el) => el.child(div().id("broken-still").text_size(12).text_color(t.ansi1).child(`Still can’t be read (tried ${time(tried.at)})`)))
      .child(div().w_full().min_w(0).text_size(11).text_color(t.dim).child(p.why)));
}

export function renderBot(v, t) {
  const b = v.bot;
  const broken = !b && v.sel ? v.problems?.find((p) => p.slug === v.sel) : null;
  if (broken) return brokenBot(v, t, broken);
  // Until the bots have been looked for, and the picked one found, "none yet" is not said.
  const error = v.bots.length ? null : v.listError;
  // min_w(0): a long path in an error must not set the view's width.
  if (!b && (!v.listed || error || v.sel)) return v_flex().flex_1().min_w(0).h_full().items_center().justify_center().gap(12)
    .children(setup(v, t))
    .child(awaited(t, error ?? (v.sel ? v.note : null), error ? (cx) => { v.reload(cx); } : null))
    .when(v.inView, (el) => el.child(button("first-close", "Close", t, (cx) => v.leave(cx))));
  if (!b) return v_flex().flex_1().h_full().items_center().justify_center().gap(12)
    .children(setup(v, t))
    .child(h_flex().children(["A1", "E1", "M1"].map((id, n) => div().ml(n ? -8 : 0).rounded(13).border(3).border_color(t.background).child(picture(id, TILES[n * 3][1], 40)))))
    .child(div().text_size(16).font_semibold().child("Your AI teammate"))
    .child(div().text_size(12.5).text_color(t.muted).child("A bot takes jobs from its chat or a schedule, and remembers what it learns."))
    .child(h_flex().gap(8).child(button("first-bot", "+ New bot", t, () => newBotDialog(), true))
      .child(button("first-templates", "Templates", t, () => templatesDialog()))
      .when(v.inView, (el) => el.child(button("first-close", "Close", t, (cx) => v.leave(cx)))));
  if (v.room && v.group) return guard(() => renderRoom(v, t), t, "this room");
  // The view's own width, in the pixels a script writes (the app tells a size in window pixels, which
  // are `zoom` of those each). Less the list of bots, where the view draws one.
  const room = (v.size ?? 1200) / (settings().zoom || 1) - (shared("bots.sidebar") !== shared("layout") ? LIST : 0);
  // Below this the chat would be squeezed beside the panel: the panel gives way, a button away.
  const wide = room >= CHAT_ROOM + SIDE;
  const panel = !wide && v.narrowPanel;
  if (panel) { turnTo(v.drawn, null); v.drawn = null; } // the chat is out of sight: its place is kept
  return h_flex().flex_1().min_w(0).h_full()
    .when(!panel, (el) => el.child(v_flex().flex_1().min_w(0).h_full().child(guard(() => strip(v, b, t, wide, room - (wide ? SIDE : 0)), t, "the chat tabs")).children(setup(v, t)).children(rightsBars(v, b, t))
      // The paused banner slides in under the bar.
      .child(div().id("paused-slot").flex_none().overflow_hidden().h(b.paused ? 34 : 0).transition("height", FADE)
        .when(Boolean(b.paused), (x) => x.child(h_flex().h(34).px(16).gap(10).items_center().bg(t.surface).border_b(1).border_color(t.border).text_size(12.5).text_color(t.muted)
          .child(ic("pause", 13, t.muted)).child(div().flex_1().child("Paused. Nothing runs for you until you turn it back on."))
          .child(small("resume", "Resume", t, (cx) => v.act(cx, () => S.saveMeta(b, { paused: false })))))))
      .child(guard(() => chat(v, b, t), t, "the conversation"))))
    .when(wide || panel, (el) => el.child(v_flex().h_full().when(!wide, (x) => x.flex_1().min_w(0))
      .when(panel, (x) => x.child(h_flex().h(34).px(10).flex_none().items_center().bg(t.chrome)
        .child(button("show-chat", "Back to chat", t, (cx) => { v.narrowPanel = false; cx.notify(); }))))
      .child(guard(() => side(v, b, t, wide), t, "this panel"))));
}

// The bar over the conversation. In a layout's bot view it stands where Herdr's own tab bar
// stood a moment ago, so it is drawn the same way (height, color, the shape of a tab) and holds
// only what is the bot's: a way back, its chats as tabs, a new chat, and on the right a new
// Home Chat and its terminal. The space's own tabs are not repeated here.
export function topBar(t, lights, left, right) {
  return h_flex().h(42).pl(lights).pr(10).gap(3).flex_none().items_center().bg(t.chrome).border_b(1).border_color(t.border)
    .children(left).child(div().flex_1().min_w(0)).children(right);
}
/** A button of that bar, as Herdr draws its Files and Changes buttons. */
export const barButton = (id, text, icon, t, action) => h_flex().id(id).h(26).px(8).gap(5).flex_none().items_center().rounded(6).cursor_pointer()
  .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => action(cx)).child(ic(icon, 14, t.muted)).when(Boolean(text), (el) => el.child(text));
/** Room for the macOS window buttons when the sidebar is hidden, as Herdr's tab bar leaves. */
export function lightsOf() {
  const tree = layout(), bar = find(tree, "sidebar"), w = window();
  return w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && tree?.traffic_lights
    ? Math.max(10, (tree.traffic_lights[0] + 64) / (settings().zoom || 1) - (bar?.hidden ? 0 : bar?.size?.px ?? 0)) : 10;
}

// ---- what fits in the bar over the conversation ----

// The list of bots inside the view, the panel on the right, and the least the chat beside it is given.
const LIST = 220, SIDE = 340, CHAT_ROOM = 520;
// Widths are worked out before anything is drawn: a letter of the bar is about 7 px wide, an East Asian
// one or a picture nearly twice that.
const BROAD = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60\u{1f300}-\u{1faff}]/u;
const textWide = (s, px = 7) => [...String(s)].reduce((sum, c) => sum + (BROAD.test(c) ? 13 : px), 0);
const READABLE = 8; // the letters of a name a tab keeps at the least
const GAP = 3, ICON_BUTTON = 30, MORE = 92;
// The "more" menu: its longest name or word, with the mark and the room around them.
const menuWide = (items) => Math.min(320, Math.max(160, 54 + Math.max(...items.map((x) => Math.max(textWide(x.label), textWide(x.hint ?? "", 6))))));
const labelled = (text) => 8 * 2 + 14 + 5 + textWide(text, 6.6);

/** A tab's width with its whole name, and the least it is still read at. */
function tabWidths(b, c, on) {
  const st = S.statusOf(b, c.id), name = c.id === S.HOME ? b.name : c.title;
  const rest = 2 + 20 + (c.id === S.HOME ? 16 : 14) + 7 + (st === "working" || st === "starting" ? 19 : st === "blocked" ? 13 : 0) + (on && c.id !== S.HOME ? 20 : 0);
  const whole = Math.min(170, textWide(name));
  return { full: rest + whole, least: rest + Math.min(whole, textWide([...String(name)].slice(0, READABLE).join("")) + 9) };
}

/**
 * The chats that get a tab, the ones left for the "more" menu, and whether the buttons keep their
 * words. `avail`: what tabs and buttons share. The words go before any name is cut; a name is cut down
 * to READABLE letters and no further; the open chat always has its tab.
 */
function fitTabs(b, chats, open, avail, words, icons) {
  const list = chats.map((c) => ({ c, ...tabWidths(b, c, c.id === open) }));
  const sum = (key) => list.reduce((n, x) => n + x[key] + GAP, 0);
  if (sum("full") + words <= avail) return { labels: true, shown: list, hidden: [] };
  if (sum("least") + icons <= avail) return { labels: false, shown: list, hidden: [] };
  const own = list.find((x) => x.c.id === open) ?? list[0];
  let left = avail - icons - MORE - own.least - GAP, full = false;
  const shown = [], hidden = [];
  for (const x of list) {
    if (x !== own && !full && x.least + GAP <= left) left -= x.least + GAP; else if (x !== own) { full = true; hidden.push(x); continue; }
    shown.push(x);
  }
  return { labels: false, shown, hidden };
}

function strip(v, b, t, wide, width) {
  const live = S.term(b, v.chat);
  const needs = !wide ? v.needs(b) : 0, homeText = needs ? `Home · ${needs}` : "Home";
  const newText = v.chat === S.HOME ? "New Home Chat" : "Start over";
  const lights = v.inView ? lightsOf() : 10;
  // The bar's edges, the way back, "+", and the space before the buttons.
  const fixed = lights + 10 + (v.inView ? ICON_BUTTON + GAP : 0) + 26 + 2 * GAP;
  const home = wide ? 0 : labelled(homeText) + GAP;
  const words = labelled(newText) + GAP + (live ? labelled("Terminal") + GAP : 0) + home;
  const icons = ICON_BUTTON + GAP + (live ? ICON_BUTTON + GAP : 0) + home;
  const { labels, shown, hidden } = fitTabs(b, S.chatsOf(b), v.chat, width - fixed, words, icons);
  const tab = ({ c, least }) => {
    const on = c.id === v.chat, st = S.statusOf(b, c.id);
    // Tabs give way, names cut, down to what can still be read: what would not fit is in the menu.
    return h_flex().id(`chat-tab-${c.id}`).h(29).px(10).gap(7).min_w(shown.length > 1 ? least : 0).items_center().rounded(7).cursor_pointer().text_size(12.8)
      .border(1).border_color(on ? t.border : t.chrome).bg(on ? t.raised : t.chrome).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(on ? t.raised : t.hover))
      .on_click((_e, cx) => v.selectChat(c.id, cx))
      .when(c.id !== S.HOME, (el) => el.on_mouse_down("right", () => v.chatMenu(b, c)))
      .child(c.id === S.HOME ? picture(lookOf(b), 16) : ic(c.past ? "history" : "message-square", 14, t.muted))
      .child(div().min_w(0).max_w(170).truncate().child(c.id === S.HOME ? b.name : c.title))
      .when(st === "working" || st === "starting", (el) => el.child(spinner(12, t.working)))
      .when(st === "blocked", (el) => el.child(div().size(6).rounded(3).flex_none().bg(ORANGE)))
      // A chat other than Home closes from its own tab, as a tab of the app does; it can be opened again.
      .when(c.id !== S.HOME && on, (el) => el.child(div().id(`chat-close-${c.id}`).flex_none().text_color(t.dim).hover((s) => s.text_color(t.foreground))
        // A chat that is only its terminal's screen (another agent's) has nothing to come back to.
        .tooltip(S.driverOf(b) === "screen" ? "Close chat (ends its terminal: what is on screen is not kept)" : "Close chat (reopen it from the bot’s ⋯ menu)")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => v.closeChat(b, c.id, cx)).child(ic("x", 13, t.dim))));
  };
  const fresh = (cx) => (v.items.length && shared("bots.askNewChat") !== false
    ? v.confirm(b, v.chat === S.HOME ? "Start a new Home Chat?" : "Start this chat over?", v.chat === S.HOME
      ? `${b.name} keeps its soul and memory. This conversation stays in the list as a chat of its own. (Its settings can turn this question off.)`
      : `${b.name} keeps its soul and memory, but not this conversation.`, "newchatyes")
    : v.freshChat(b, cx));
  const marked = (st) => hidden.some((x) => st.includes(S.statusOf(b, x.c.id)));
  const rest = hidden.map(({ c }) => {
    const st = S.statusOf(b, c.id);
    return { key: c.id, label: c.id === S.HOME ? b.name : c.title, icon: c.past ? "history" : "message-square",
      ...(st === "blocked" ? { hint: "Needs your answer" } : st === "working" || st === "starting" ? { hint: "Working" } : {}) };
  });
  const more = () => h_flex().id("chat-more-slot").flex_none().items_center().gap(4)
    .child(K.popMenu("chat-more", `${hidden.length} more`, t, {
      menu: v.moreMenu, width: menuWide(rest), say: `${hidden.length} more chats${marked(["blocked"]) ? ", one needs your answer" : marked(["working", "starting"]) ? ", one is working" : ""}`,
      items: rest,
      onPick: (x, cx) => v.selectChat(x.key, cx),
    }))
    .when(marked(["blocked"]), (el) => el.child(div().id("chat-more-needs").size(6).rounded(3).flex_none().bg(ORANGE)))
    .when(!marked(["blocked"]) && marked(["working", "starting"]), (el) => el.child(spinner(12, t.working)));
  return topBar(t, lights, [
    ...(v.inView ? [barButton("view-back", "", "arrow-left", t, (cx) => v.leave(cx)).tooltip("Back to your tabs")] : []),
    ...shown.map(tab),
    ...(hidden.length ? [more()] : []),
    h_flex().id("chat-add").size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("New chat with this bot").on_click((_e, cx) => v.addChat(b, cx)).child("+"),
  ], [
    barButton("new-chat", labels ? newText : "", "square-pen", t, fresh).when(!labels, (el) => el.tooltip(newText)),
    ...(live ? [barButton("terminal", labels ? "Terminal" : "", "square-terminal", t, () => v.peek(live.address)).when(!labels, (el) => el.tooltip("Terminal"))] : []),
    ...(!wide ? [barButton("show-home", homeText, "house", t, (cx) => { v.narrowPanel = true; cx.notify(); })] : []),
  ]);
}

// One row of the conversation, centered in a readable column.
const row = (el) => h_flex().w_full().flex_none().justify_center().px(24).child(v_flex().w_full().max_w(760).min_w(0).child(el));

function chat(v, b, t) {
  const at = v.at; // where the reader is in this conversation
  turnTo(v.drawn, at); v.drawn = at;
  const st = S.statusOf(b, v.chat);
  const mine = S.term(b, v.chat);
  const ask = mine ? v.asks[mine.address] ?? null : null;
  const stuck = Boolean(ask);
  const busy = st === "working" || (st === "starting" && !stuck);
  const rows = [div().h(8).flex_none()];
  const boxed = (id, text, faint) => h_flex().w_full().justify_end()
    .child(div().id(id).max_w(600).min_w(0).px(14).py(10).rounded(12).border_1().border_color(t.border).bg(t.raised)
      .text_size(13.5).opacity(faint ? 0.55 : 1).child(text));
  const notes = sentOf(v.box, b, v.chat);
  // What the composer sent with files shows the words, and the files as chips.
  const withFiles = (id, e, words) => (e ? v_flex().min_w(0).gap(8).when(Boolean(words), (x) => x.child(words)).child(sentFiles(t, id, e.files, notes.files)) : null);
  const bubble = (id, text, faint) => {
    const e = notes.list.findLast((x) => x.text === text);
    return row(v_flex().w_full().pt(14).pb(2).gap(2).child(boxed(id, withFiles(id, e, e?.words) ?? text, faint)));
  };
  const actions = (x, on, end) => messageActions(t, `act-${x.id}`, v.acted, on, { end });
  const said = (x, text) => ({ copy: async (cx) => cx.write_to_clipboard(text), reply: (cx) => v.replyTo(b, text, cx) });
  // A message with what can be done with it, inside its own row so that the actions add none.
  let reached = null; // the row of the message Tab has just landed on
  const message = (x, el, end, always) => {
    const drawn = row(withActions(el.id(`msg-${x.id}`), t, v.acted, x.id)
      .child(actionSlot(always || actionsOut(v.acted, x.id) ? actions(x, said(x, x.text), end) : null, always)));
    if (v.acted.reach === x.id) reached = drawn;
    return drawn;
  };
  // A turn's answer. Its row is made once the newest one is known: that one's actions are always out.
  const answers = new Map(); // the place kept in `rows` -> its entry
  const answered = (x) => { const place = {}; answers.set(place, x); return place; };
  const md = (id, text) => TextView.markdown(id, text).selectable();
  const saved = (x) => md(elementOf(at, x.id, `m-${x.id}`, x.text), x.text); // (a preview's element goes on in it)
  // A turn: what the bot did after one message. As in Orca, only its last message stays in view
  // once it ends: its steps and what it said before them fold under "Worked for".
  let turn = null;
  const known = new Set(); // items this conversation has already named
  const flush = (live) => {
    if (!turn || (!turn.entries.length && !live)) { turn = null; return; }
    const id = turn.id;
    // A reader who was up while this turn ran keeps it as it was when it ends: the same steps, at the
    // same sizes. Folding or restyling it would move the text they are reading.
    const kept = at.live?.id === id ? at.live.step : at.kept[id]; // the first step drawn last time
    if (!live && at.live?.id === id) { if (at.following) delete at.kept[id]; else at.kept[id] = at.live.step; at.live = null; }
    const held = !live && Object.hasOwn(at.kept, id), asLive = live || held;
    const open = asLive || v.turns[id];
    const took = (turn.end || Date.now()) - (turn.start || Date.now());
    // One note per item a turn touched, worded by the most telling thing it did to it.
    const verbs = new Map();
    for (const x of turn.entries) if (x.kind === "item") {
      const verb = String(x.verb ?? "updated"), kind = verb.startsWith("moved:") ? "moved" : verb === "added-asked" ? "asked" : verb === "added" && known.has(x.n) ? "updated" : verb;
      const had = verbs.get(x.n);
      if (!had || RANK.indexOf(kind) < RANK.indexOf(had.kind)) verbs.set(x.n, { kind, to: verb.startsWith("moved:") ? verb.slice(6) : "" });
    }
    const seen = new Set();
    const entries = turn.entries.filter((x) => {
      if (x.kind !== "item") return true;
      if (seen.has(x.n)) return false;
      seen.add(x.n); known.add(x.n);
      const w = verbs.get(x.n);
      x.text = w.kind === "moved" ? "Moved" : NOTE[w.kind][0];
      x.tail = w.kind === "moved" ? `to ${S.STATUS_NAMES[w.to] ?? w.to}` : NOTE[w.kind][1];
      return true;
    });
    const texts = entries.filter((x) => x.kind === "text");
    const final = asLive ? null : texts[texts.length - 1] ?? null;
    const folded = entries.some((x) => isWork(x) || (x.kind === "text" && x !== final));
    const headAt = rows.length;
    rows.push(row(h_flex().id(`turn-${id}`).h(30).gap(8).items_center().text_size(13).text_color(t.muted)
      .when(folded && !live, (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { if (held) delete at.kept[id]; delete at.pages?.[id]; v.turns[id] = !open; v.recheckSoon(cx); cx.notify(); }))
      .child(v.avatar(b, t, 20))
      .when(live, (el) => el.child(spinner(12, t.working)))
      .child(live ? `Working for ${span(took)}` : `Worked for ${span(took)}`)
      .when(folded && !live, (el) => el.child(ic(open ? "chevron-down" : "chevron-right", 13, t.dim)))));
    // While it runs, and for a reader who saw it run, a step is a row of its own, so that none
    // changes its height; in a finished turn that is opened, what succeeded is said in runs.
    const parts = [];
    let stretch = [];
    const endStretch = () => {
      for (const c of asLive ? stretch : inRuns(stretch, at.steps?.kept)) parts.push(c);
      stretch = [];
    };
    for (const x of entries) if (isWork(x)) stretch.push(x); else { endStretch(); parts.push(x); }
    endStretch();
    const steps = parts.filter((x) => isWork(x) || x.kind === "run");
    // No turn is drawn past DRAWN parts at a time, so a very long one can't stall the draw; a press
    // shows the next or the earlier ones. Only what folds away once it has ended counts, its steps and
    // notes on the way: never its answer.
    const answer = live ? null : texts[texts.length - 1];
    const skip = at.pages?.[id] ?? 0;
    let drawnParts = 0, earlier = 0, more = 0, cutAt = 0;
    const room = () => {
      if (live && at.following) return true;
      const n = drawnParts++;
      if (n < skip) { earlier++; return false; }
      if (n < skip + DRAWN) return true;
      if (!more++) cutAt = rows.length;
      return false;
    };
    // A page of the turn, read from its top.
    const turnPage = (key, text, from) => row(h_flex().id(`${key}-${id}`).pl(28).py(2).gap(6).items_center().cursor_pointer().text_size(12).text_color(t.dim).hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { (at.pages ??= {})[id] = from; at.following = false; at.jump = false; at.anchor = null; at.handle.scroll_to_item(headAt); cx.notify(); })
      .child(text).child(ic(from > skip ? "chevron-down" : "chevron-up", 12, t.dim)));
    // Its last eight steps while it works; a reader up in it keeps the ones they had.
    const had = steps.findIndex((x) => x.id === kept);
    let start = 0;
    if (live) {
      start = Math.max(0, steps.length - 8);
      if (!at.following && had >= 0 && had < start) start = had;
      at.live = { id, step: steps[start]?.id ?? null };
    } else if (held && had >= 0) start = had;
    const shown = new Set(steps.slice(start));
    for (const x of parts) {
      if (x === final) continue;
      if (isWork(x) || x.kind === "run") { if (open && shown.has(x) && room()) work(x); }
      else if (x.kind === "compact") work(x);
      else if (x.kind === "text") {
        if (asLive) { if (x === answer || room()) rows.push(row(div().py(5).text_size(13.5).child(saved(x)))); }
        else if (open && room()) rows.push(row(div().pl(28).py(3).text_size(12.5).text_color(t.muted).child(saved(x))));
      }
      else if (x.kind === "item") rows.push(row(h_flex().id(`note-${x.id}`).h(26).gap(6).items_center().cursor_pointer().text_size(13).text_color(t.muted)
        .on_click((_e, cx) => { v.side = "home"; v.narrowPanel = true; v.openTheItem(x.n, cx); })
        .child(ic("list-todo", 14, t.muted)).child(x.text)
        .child(h_flex().h(20).max_w(420).px(6).items_center().rounded(6).bg(t.raised).text_size(12).text_color(t.foreground)
          .child(div().truncate().child(`#${x.n} ${(v.itemsBy[b.slug] ?? []).find((i) => i.n === x.n)?.title ?? ""}`)))
        .when(Boolean(x.tail), (el) => el.child(x.tail))));
      else if (x.kind === "error") {
        // (Only where the conversation ends on it: asked again after an answer, things would be done twice.)
        const asked = x === newest && !busy ? turn.asked : null;
        rows.push(row(v_flex().w_full().py(5).gap(2)
          .child(div().text_size(12.5).text_color(t.ansi1).child(x.text))
          .when(Boolean(asked), (el) => el.child(actions(x, { retry: (cx) => v.askAgain(b, asked, cx) })))));
      }
    }
    if (more) rows.splice(cutAt, 0, turnPage("turn-more", `${more} more in this turn`, skip + DRAWN));
    if (earlier) rows.splice(headAt + 1, 0, turnPage("turn-before", `${earlier} earlier in this turn`, Math.max(0, skip - DRAWN)));
    if (final) rows.push(answered(final));
    turn = null;
  };
  // One step as its card: a line, and what it did once opened.
  const work = (x) => {
    if (x.kind === "step") { rows.push(row(K.stepRow(`step-${x.id}`, t, { text: x.text, icon: "terminal", indent: 28 }))); return; }
    const state = (at.steps ??= stepState());
    state.changed = (cx) => v.recheckSoon(cx, at);
    for (const el of stepRows(t, x, state, { indent: 28, load: (card, cx) => loadFull(state, at.path, card, cx) })) rows.push(row(el));
  };
  const head = (icon, text) => h_flex().gap(6).items_center().text_size(13).text_color(t.muted).child(ic(icon, 14, t.muted)).child(div().truncate().child(text));
  const title = S.chatsOf(b).find((c) => c.id === v.chat)?.title ?? "Home Chat";
  const all = derived(v, title, at.deck), newest = all[all.length - 1];
  // The newest, or what a reader who is up has in front of them: a line each but for a turn's steps, folded away.
  const inTurn = (i) => isWork(i) || i.kind === "text" || i.kind === "error" || i.kind === "item" || i.kind === "compact";
  const lines = { line: (i) => !isWork(i), joined: inTurn };
  const limit = v.chatLimit ?? CHAT_PAGE;
  // A search hit: what is drawn starts just above its message (an answer's parts carry its id).
  const sought = v.seek?.slug === b.slug && v.seek.chat === v.chat && v.loadedKey === v.chatKey(b) ? v.seek.id : null;
  const isSought = (i) => sought != null && (i.id === sought || String(i.id).startsWith(`${sought}-`));
  const hit = sought == null ? -1 : all.findIndex(isSought);
  if (hit >= 0) { at.following = false; at.jump = false; at.anchor = null; at.place = null; at.first = all[older(all, hit + 1, 3, lines)].id; at.last = null; }
  let soughtRow = null;
  const from = firstDrawn(at, all, limit, lines);
  const turnOf = (id, text, action) => row(h_flex().w_full().h(EARLIER).justify_center().items_center().child(small(id, text, t, action)));
  if (from > 0) rows.push(turnOf("chat-earlier", "Show earlier", (cx) => { v.chatLimit = Math.min(DRAWN, limit + CHAT_PAGE); v.showEarlier(at, cx, all, from, lines); }));
  const chip = (n) => h_flex().h(20).max_w(300).px(6).flex_none().items_center().rounded(6).bg(t.raised).text_size(12).text_color(t.foreground)
    .child(div().truncate().child(`#${n} ${(v.itemsBy[b.slug] ?? []).find((i) => i.n === n)?.title ?? ""}`));
  // One entry that can't be drawn says so; the rest of the conversation stays.
  const lost = (e) => { turn = null; rows.push(row(div().py(4).text_size(12).text_color(t.ansi1).child(`Couldn’t draw this part: ${e?.message ?? e}`))); };
  if (at.anchor) at.anchor.index = null;
  // What is being written and not saved yet, weighed against the very items drawn, so never twice; drawn
  // as a saved message is, so nothing moves when one takes its place; and where its asking is.
  const writing = v.loadedKey === v.chatKey(b) ? partial(b, v.chat, v.items) : [];
  previewing(at, writing.map((m) => [`live-${m.id}`, m.text]));
  const write = (list) => { for (const m of list) rows.push(row(div().py(5).text_size(13.5).child(md(`live-${m.id}`, m.text)))); };
  const last = writing.filter((m) => !m.before);
  const stop = stops(at, all, CHAT_PAGE), marks = []; // where a later draw may start: [row, id]
  let end = from;
  const sentItems = matchSent(notes.list, all);
  for (; end < all.length; end++) {
    const i = all[end];
    try {
    if (!inTurn(i)) { flush(false); if (stop(end, rows.length)) break; marks.push([rows.length, i.id]); write(writing.filter((m) => m.before === i.id)); }
    // The row to put back in place: its turn's first, or its own.
    if (at.anchor?.id === i.id) at.anchor.index = rows.length;
    if (soughtRow == null && isSought(i)) soughtRow = rows.length;
    if (inTurn(i)) {
      if (!turn) turn = { id: i.id, start: i.at, end: i.at, entries: [] };
      // What follows a note (the bot was created, or stopped) starts when it starts, not when the note was made.
      if (turn.loose && !turn.entries.length) turn.start = i.at;
      turn.entries.push(i);
      if (i.at) turn.end = i.at;
      continue;
    }
    flush(false);
    if (i.kind === "result") {
      // An automation's result, as the owner sees it; the bot itself reads it with their next message.
      const r = i.r, line = r.text.split("\n")[0];
      rows.push(row(v_flex().pt(12).pb(2).gap(3)
        .child(head("calendar-clock", `${r.name} ${r.outcome === "finished" ? "finished" : "couldn't finish"}${line && r.outcome === "finished" ? `: ${clip(line, 140)}` : ""} · ${clock(r.at)}`))
        .when(r.outcome !== "finished" || r.text.includes("\n") || line.length > 140, (el) => el.child(div().pl(20).text_size(12.5).text_color(r.outcome === "finished" ? t.muted : t.ansi1).child(clip(r.text, 700))))
        .when(!r.seen, (el) => el.child(div().pl(20).text_size(11.5).text_color(t.dim).child(`${b.name} hasn't read this yet. It goes with your next message.`)))));
      turn = null; continue;
    }
    if (i.kind === "memory") {
      const r = i.r, n = r.added.length + r.removed.length;
      const text = r.by === "tidy" ? `Tidied memory · ${n} ${n === 1 ? "change" : "changes"}`
        : r.by === "kept" ? `Kept ${(r.kept ?? []).length === 1 ? "a memory line" : `${(r.kept ?? []).length} memory lines`} it took out`
        : `Memory updated · ${[r.added.length ? `${r.added.length} added` : "", r.removed.length ? `${r.removed.length} removed` : ""].filter(Boolean).join(", ")}`;
      rows.push(row(h_flex().id(`memrow-${r.id}`).h(26).gap(6).items_center().cursor_pointer().text_size(12.5).text_color(t.muted).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { if (r.by === "tidy") reviewDialog(b.slug); else { v.memTab = "history"; v.narrowPanel = true; v.tab("memory", cx); } })
        .child(ic(r.by === "tidy" ? "archive" : "book-open", 13, t.muted)).child(text).child(div().text_color(t.dim).child(r.by === "tidy" ? "· Review" : "· Open memory"))));
      turn = null; continue;
    }
    if (i.kind === "owner-items") {
      // What the owner did to items by hand, as a quiet line.
      const text = i.verb === "done" ? "You marked" : i.verb === "canceled" ? "You canceled" : `You moved ${i.ns.length === 1 ? "" : `${i.ns.length} items`}`.trim();
      rows.push(row(h_flex().pt(10).pb(2).gap(6).flex_wrap().items_center().text_size(12.5).text_color(t.muted)
        .child(ic("list-todo", 13, t.muted)).child(text).children(i.ns.slice(0, 4).map(chip)).when(i.ns.length > 4, (el) => el.child(`+${i.ns.length - 4} more`))
        .child(i.verb === "done" ? "done" : i.verb === "canceled" ? "" : `to ${S.STATUS_NAMES[i.verb] ?? i.verb}`)));
      turn = { id: i.id, start: i.at, end: i.at, entries: [], loose: true }; continue;
    }
    if (i.kind === "limit") {
      // Claude Code's own line when the plan's limit stopped the turn.
      const when = i.reset ? dayTime(i.reset) : "";
      rows.push(row(v_flex().my(8).p(12).gap(4).rounded(10).border_1().border_color("#d97706").bg(t.surface)
        .child(div().text_size(13).font_semibold().child(`${S.agentName(S.agentOf(b))} hit its ${i.window ? `${i.window} ` : "usage "}limit.${when ? ` It resets at ${when}.` : ""}`))
        .child(div().text_size(12).text_color(t.muted).child(when ? `${b.name} continues by itself then. Mail for it waits until it does.` : "Send a message to continue once your plan allows it."))));
      turn = null; continue;
    }
    if (i.kind === "user") {
      const e = sentItems.get(i.id);
      rows.push(message(i, v_flex().w_full().pt(14).pb(2).gap(2).child(boxed(`u-${i.id}`, withFiles(`u-${i.id}`, e, e?.words) ?? (i.tag ? `Re ${i.tag}: ${i.text}` : i.text), false)), true));
      // What rode along with the message, said in a caption under it.
      const marks = i.marks ?? [], results = marks.find((m) => m.startsWith("results "));
      const caption = [results ? `Sent with ${results.slice(8) === "1" ? "1 automation result" : `${results.slice(8)} automation results`}` : "", marks.includes("soul") ? "Updated soul applied" : "", marks.includes("memory") ? "Memory edited outside this chat" : ""].filter(Boolean).join(" · ");
      if (caption) rows.push(row(h_flex().w_full().justify_end().text_size(11).text_color(t.dim).child(caption)));
    }
    else if (i.kind === "sched") rows.push(row(v_flex().pt(14).pb(2).gap(3)
      .child(head("calendar-clock", `${i.result ? "Result" : "Scheduled"} · ${i.text}${i.at ? ` · ${clock(i.at)}` : ""}`))
      .when(Boolean(i.result) && Boolean(i.body), (el) => el.child(div().pl(20).text_size(12.5).text_color(t.dim).child(clip(i.body.replace(/^Result of "[^"]*":\s*/, ""), 500))))));
    else if (i.kind === "mail") rows.push(row(v_flex().pt(14).pb(2).gap(3)
      .child(head("mail", `From ${i.from}${i.type ? ` · ${i.type}` : ""}`))
      .child(div().pl(20).text_size(12.5).text_color(t.dim).child(clip(i.text, 400)))));
    else if (i.kind === "worker") rows.push(row(v_flex().id(`wk-${i.id}`).pt(14).pb(2).gap(3).cursor_pointer()
      .on_click(() => { const w = W.workerTerm(b, i.n); if (w) v.peek(w.address); })
      .child(head("git-branch", `Worker #${i.n} ${i.type}`))
      .child(div().pl(20).text_size(12.5).text_color(t.dim).child(clip(i.text, 500)))));
    else if (i.kind === "screen") rows.push(row(div().my(8).p(10).rounded(8).bg(t.surface).border_1().border_color(t.border)
      .text_size(12).font_family(settings().font_family ?? "monospace").child(i.text || "(nothing on its screen yet)")));
    else rows.push(row(h_flex().w_full().justify_center().py(8).text_size(11).text_color(t.dim).child(i.text)));
    turn = { id: i.id, start: i.at, end: i.at, entries: [], loose: i.kind === "note" && i.text !== "Bot created", asked: i.kind === "user" ? i.text : null };
    } catch (e) { lost(e); }
  }
  drew(at, all, from, end);
  const sent = v.pending.length > 0;
  const key = v.chatKey(b), read = v.loadedKey === key;
  // Where the drawn part stops short, what belongs to the end (the running turn, cards) is not drawn.
  let foot = null;
  if (at.cut) { try { flush(false); } catch (e) { lost(e); } foot = rows.length; }
  else if (!sent) { try { flush(busy); } catch (e) { lost(e); } write(last); }
  else {
    flush(false);
    // A reply to what was asked before the first of these goes above it; else it answers that one.
    const earlier = (m) => m.asked || m.at < v.pending[0].at;
    write(last.filter(earlier));
    // Claude answers in the order sent: the first such reply is the first message's, and so on.
    const theirs = last.filter((m) => !earlier(m));
    v.pending.forEach((p, n) => { rows.push(bubble(`p-${n}`, p.text, true)); write(n === v.pending.length - 1 ? theirs.slice(n) : theirs.slice(n, n + 1)); });
    if (st !== "blocked" && !stuck) { turn = { id: "pending", start: v.pending[0].at, end: 0, entries: [] }; flush(true); }
  }
  const lastAnswer = [...answers.values()].pop();
  for (let n = 0, x; n < rows.length; n++) if ((x = answers.get(rows[n]))) {
    try { rows[n] = message(x, v_flex().w_full().py(5).gap(2).child(div().w_full().text_size(13.5).child(saved(x))), false, x === lastAnswer); }
    catch (e) { rows[n] = row(div().py(4).text_size(12).text_color(t.ansi1).child(`Couldn’t draw this part: ${e?.message ?? e}`)); }
  }
  // What is being written and not saved yet: after the very items it is weighed against, so never twice,
  // and drawn as a saved message is, so nothing moves when one takes its place.
  // Cards of the conversation. What its agents ask is docked above the box, below (chatasks.js).
  const card = (id, title, body, mono, buttons) => row(v_flex().id(id).my(8).p(12).gap(10).rounded(10).border_1().border_color(ORANGE).bg(t.surface)
    .child(h_flex().gap(8).items_center().child(div().size(8).rounded(8).flex_none().bg(ORANGE)).child(div().min_w(0).text_size(13).font_semibold().child(title)))
    .when(Boolean(body), (el) => el.child(mono
      ? div().p(8).rounded(8).bg(t.background).text_size(12).text_color(t.muted).font_family(settings().font_family ?? "monospace").child(body)
      : div().text_size(12).text_color(t.muted).child(body)))
    .child(h_flex().gap(8).flex_wrap().justify_end().children(buttons)));
  let cards = 0, asking = 0; // asking: the cards that wait for an answer
  for (const x of v.askers(b)) {
    const a = x.address, who = x.labels?.worker ? `Worker #${x.labels.worker}` : x.labels?.run ? `${b.name}'s automation run` : b.name;
    const open = button(`peek-${a}`, "Open terminal", t, () => v.peek(a));
    const own = a === mine?.address;
    const again = own && !v.isSending(b, v.chat) ? [button(`retry-${a}`, "Try again", t, (cx) => v.retryStart(b, cx, a))] : [];
    const late = own && st === "starting" && v.startingAt?.[a] != null && Date.now() - v.startingAt[a] > SLOW_START;
    if (v.asks[a] === "other" || late) { cards++; if (v.asks[a]) asking++; rows.push(card(`other-${a}`, v.asks[a] === "other" ? `${who} needs you` : `${who} is taking long to start`,
      v.asks[a] === "other" ? `${S.agentName(S.agentOf(b))} is asking something in its terminal before it starts. Answer it there.`
        : `${S.agentName(S.agentOf(b))} hasn't answered yet. Look at its terminal, or start it again.`, false, [...again, open])); }
  }
  const waiting = new Set(v.askers(b).filter((x) => ["blocked", "starting"].includes(S.statusAt(x))).map((x) => x.address));
  // (Not a trust question Herdr is answering itself, nor what has a card of its own above.)
  const docked = v.askList.filter((x) => x.bot === b.slug && waiting.has(x.terminal) && !(x.kind === "trust" && isTrusting(x.terminal)) && v.asks[x.terminal] !== "other");
  cards += docked.length;
  // What the docked card and the files in the box may take of the chat.
  const waits = v.queueSeen?.key === `${b.slug}/${v.chat}` ? v.queueSeen.q : null;
  const share = shares(v.chatHigh ?? 640, { ask: docked.length > 0, queued: Boolean(waits?.items.length), files: v.box.draft.attachments.length, preview: Boolean(v.box.preview) });
  const dock = askDock(t, docked, v.asking, { answer: (ask, choice, cx) => v.answerDock(ask, choice, cx), full: fullOfAsk, terminal: (a) => v.peek(a) },
    { high: docked.length ? share.ask : undefined, scope: `${b.slug}/${v.chat}` });
  // Still being started, with no terminal to open yet. The send is on its way: nothing to press.
  if (!mine && v.pending.some((p) => !p.sent && Date.now() - p.at > SLOW_START)) { cards++; rows.push(card("starting-slow", `${b.name} is taking long to start`,
    `${S.agentName(S.agentOf(b))} hasn't started yet. Your message is still being sent.`, false, [])); }
  if (v.chat === S.HOME) for (const o of v.offers ?? []) {
    cards++;
    rows.push(row(v_flex().id(`offer-${o.id}`).my(8).p(12).gap(6).rounded(10).border_1().border_color(t.border).bg(t.surface)
      .child(h_flex().gap(8).items_center().child(ic("sparkles", 14, t.muted)).child(div().flex_1().text_size(13).font_semibold().child(`New bot: ${o.name}`)).child(div().text_size(11.5).text_color(t.dim).child(`Proposed by ${b.name}`)))
      .when(Boolean(o.purpose), (el) => el.child(div().text_size(12.5).child(o.purpose)))
      .children([["Watches", o.watches], ["Does", o.does], ["Reports", o.reports]].filter((x) => x[1]).map(([k, text]) => h_flex().gap(8).items_start().child(div().w(60).flex_none().text_size(11.5).text_color(t.dim).child(k)).child(div().flex_1().text_size(12.5).text_color(t.muted).child(text))))
      .child(h_flex().gap(8).justify_end()
        .child(button(`offer-no-${o.id}`, "Not now", t, (cx) => v.takeOffer(b, o, false, cx)))
        .child(button(`offer-yes-${o.id}`, "Create bot", t, (cx) => v.takeOffer(b, o, true, cx), true)))));
  }
  if (foot != null) {
    rows.length = foot;
    rows.push(turnOf("chat-newer", "Show newer", (cx) => v.showNewer(at, cx, marks, foot, all[end]?.id)));
  }
  rows.push(div().h(at.cut ? FOOT_SHORT : FOOT).flex_none());
  // A card that has just come up, or an automation's result: a reader at the end is taken to it.
  const extra = v.derived.extra, news = at.extra != null && extra > at.extra;
  if (at.following && (cards > at.cards || news)) at.jump = true;
  else if (news) at.below = true;
  at.cards = cards; at.extra = extra;
  at.end = rows.length - 1;
  // The keyboard's reader has gone to it: nothing holds them elsewhere, and only the newest one is
  // followed from. (What is in view already does not move.)
  v.acted.reach = null;
  if (reached) { if (reached !== rows[at.end]) at.following = false; at.jump = false; at.anchor = null; at.place = null; }
  if (at.jump) { at.jump = false; at.anchor = null; at.stuck = null; at.handle.scroll_to_item(at.end); }
  else holdPlace(rows, at);
  holdOffset(rows, at);
  if (reached) at.handle.scroll_to_item(rows.indexOf(reached));
  // Gone to once. One older than what is read of the conversation leaves the chat at its end.
  // Kept until its row is there: a chat already open is drawn before it has been read back.
  if (sought != null && (soughtRow != null || v.seek.read)) { if (soughtRow != null) at.handle.scroll_to_item(soughtRow); v.seek = null; }

  // A new bot whose first turn ended with nothing said can be greeted again.
  const silent = v.chat === S.HOME && !writing.length && !sent && !busy && !cards && v.items.length > 0 && v.items.every((i) => i.kind === "note") && st == null && S.driverOf(b) === "claude";
  const failed = !read && v.readError?.key === key ? v.readError.text : null;
  const running = st === "working" || st === "starting";
  // (A card read whole has the chat to itself: the queue waits out of sight.)
  const whole = docked.length > 0 && isWhole(v.asking);
  const strip = whole ? null : queueStrip(t, waits, v.queueUi, v.queueOn(b, v.chat), { high: share.queue || 200 });
  const empty = read && (v.items.length === 0 || silent) && !writing.length && !sent && !busy && !cards;
  const glow = (v.glow ?? 0) > Date.now();
  const ready = Boolean(v.msg.value().trim()) || v.box.draft.attachments.length > 0;
  const agent = S.agentOf(b);
  const models = v.models[agent] ?? S.AGENTS[agent]?.models ?? [["", "Default"]];
  const efforts = S.AGENTS[agent]?.efforts ?? null;
  const picked = [S.agentName(agent), b.model ? labelOf(models, b.model) : "", b.effort && efforts ? labelOf(efforts, b.effort) : ""].filter(Boolean).join(" ");
  // What the chip offers: the agent, its model and its effort, the present ones ticked.
  const picks = (field, title, options, value) => [{ header: title }, ...options.map(([key, label]) => ({ key: `${field}:${key}`, label, checked: key === value }))];
  const choices = [
    { key: "harness:", label: "Harness and model…" },
    ...(models.length > 1 && models.length <= 12 ? picks("model", "Model", models, b.model ?? "") : []),
    ...(efforts ? picks("effort", "Effort", efforts, b.effort ?? "") : []),
  ];
  // (A model's own name may hold a ":".)
  const choose = ({ key }, cx) => {
    // (A menu is no control that asks for a dialog, so where the keyboard goes back to is said here.)
    if (key === "harness:") { K.holdPlace(v.hung, v.msg); return v.pickHarness(b, cx); }
    const at = key.indexOf(":"); v.configure(b, { [key.slice(0, at)]: key.slice(at + 1) }, cx);
  };
  return v_flex().id("chat-column").flex_1().min_h(0)
    // What the docked card may take of the chat.
    .on_size_change((size, cx) => {
      const high = Math.round(size.height / (settings().zoom || 1));
      if (Math.abs(high - (v.chatHigh ?? 0)) > 8) { v.chatHigh = high; if (docked.length) cx?.notify?.(); }
    })
    .child(empty
      ? v_flex().flex_1().min_h(0).items_center().justify_center().gap(10).px(24)
        .child(v.avatar(b, t, 56))
        .child(div().text_size(16).font_semibold().child(v.chat === S.HOME ? b.name : S.chatsOf(b).find((c) => c.id === v.chat)?.title ?? b.name))
        .child(div().max_w(460).text_size(12.5).text_color(t.muted)
          .child(silent ? "Couldn’t finish setting up: its first message got no answer." : v.chat !== S.HOME ? `A side chat: a separate topic with ${b.name}. It knows the same soul and memory.`
            : clip(v.purpose[b.slug], 240) || `Ask ${b.name} anything. It remembers what matters across chats.`))
        .when(silent, (el) => el.child(button("kick-again", "Try again", t, (cx) => v.retryKickoff(b, cx), true)))
      // The conversation fades in the first time it is read. Each chat is its own element: a switch to one already read doesn't.
      : hand(v_flex().id("chat-hand").relative().flex_1().min_h(0), at)
        .child(v_flex().id(`chat-rows-${b.slug}-${v.chat}`).flex_1().min_h(0).track_scroll(at.handle).on_scroll_wheel((e, cx) => { if (wheel(at, e)) cx.notify(); }).overflow_y_scrollbar().opacity(read || sent || cards ? 1 : 0).transition("opacity", FADE).children(rows))
        .when(!read && !sent && !cards, (el) => el.child(v_flex().absolute().top(0).left(0).size_full()
          .child(awaited(t, failed, failed ? (cx) => { v.readError = null; v.unreadFrom = null; v.loadChat(cx); cx.notify(); } : null))))
        .when(!at.following && (at.below || at.cut || asking > 0), (el) => el.child(latest("chat-latest", asking > 0, t, (cx) => { v.toEnd(); cx.notify(); }))))
    .when(Boolean(dock), (el) => el.child(row(div().pb(6).child(dock))))
    .when(Boolean(v.note) && v.note !== failed, (el) => el.child(row(div().pb(6).text_size(12).text_color(t.ansi1).child(v.note))))
    .child(h_flex().w_full().flex_none().justify_center().px(24)
      .child(v_flex().w_full().max_w(760).min_w(0).gap(6)
        .when(Boolean(strip), (el) => el.child(strip))
        .child(composerView(t, v.box, {
          glow, label: `Message ${b.name}`, high: whole ? 1 : share.chips,
          left: [K.iconButton("attach", "folder", `Open ${b.name}'s folder`, t, () => openPath(b.home)), ...(at.usage?.used ? [meter(t, at.usage)] : [])],
          right: [
            K.popMenu("chip-model", picked, t, { menu: v.modelMenu, items: choices, say: `Harness and model: ${picked}`, onOpen: (cx) => v.loadModels(b, cx), onPick: choose }),
            // Stop is there all the while it works or starts, beside Send.
            ...(running ? [K.iconButton("stop", "square", `Stop ${b.name}`, t, (cx) => v.stopTurn(b, cx), { kind: "primary", round: true })] : []),
            K.iconButton("send", "arrow-up", "Send", t, (cx) => v.sendMsg(cx), { kind: ready ? "primary" : "secondary", round: true }),
          ],
        }))))
    .child(row(div().h(24).px(8).pt(4).text_size(10.5).text_color(t.dim).truncate()
      .child(`This computer · ${b.home.replace(home(), "~")}`)));
}


// The conversation with its automation results and memory changes, in time order. Kept until one of
// them changes: this is asked for on every keystroke.
function derived(v, title, deck) {
  const c = v.derived, rev = deck?.rev;
  if (c && c.items === v.items && c.results === v.results && c.history === v.history && c.chat === v.chat && c.title === title && c.deck === deck && c.rev === rev) return c.all;
  const extra = [
    ...(v.chat === S.HOME ? (v.results ?? []).map((r) => ({ kind: "result", id: `res-${r.id}-${r.at}`, at: r.at, r })) : []),
    ...(v.history ?? []).filter((r) => (r.by === "tidy" ? v.chat === S.HOME : ["chat", "forget", "kept"].includes(r.by) && r.source === title)).map((r) => ({ kind: "memory", id: `mem-${r.id}`, at: r.at, r })),
  ];
  let clockAt = 0;
  const timed = (deck ? merge(v.items, deck) : v.items).map((i) => ({ ...i, _t: (clockAt = Math.max(clockAt, i.at || 0)) }));
  const first = timed[0]?._t ?? 0;
  const all = [...timed, ...extra.filter((x) => x.at >= first).map((x) => ({ ...x, _t: x.at }))].sort((x, y) => x._t - y._t);
  v.derived = { items: v.items, results: v.results, history: v.history, chat: v.chat, title, deck, rev, all, extra: all.length - timed.length };
  return all;
}

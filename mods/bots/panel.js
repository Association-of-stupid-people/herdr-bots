// The bot's view, drawn from the state main.js keeps: its chats in the middle (a strip of
// tabs, the conversation, the composer) and on the right its Home, Soul, Memory and Settings.
// `v` is the view (main.js); everything a control does is one of its methods.

import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Input, Textarea, TextView } from "gpui-base";
import { exec } from "./win.js";
import { home, panes, spaces, focused, run, shared, layout, window, settings } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import * as R from "./runs.js";
import * as M from "./memory.js";
import { ORANGE, CLEAR, TILES, FADE, dayTime, clip, labelOf, span, ago, clock, ic, picture, button, iconButton, small, pills, find, lookOf, spinner } from "./ui.js";
import { closeView, newBotDialog, templatesDialog, reviewDialog } from "./nav.js";
import { side } from "./home.js";
import { renderRoom } from "./room.js";
import { renderConversation, chatKeys } from "./transcript.js";

const closed = (i) => i.status === "done" || i.status === "canceled";

export function renderBot(v, t) {
  const b = v.bot;
  if (!b) return v_flex().flex_1().h_full().items_center().justify_center().gap(12)
    .child(h_flex().children(["A1", "E1", "M1"].map((id, n) => div().ml(n ? -8 : 0).rounded(13).border(3).border_color(t.background).child(picture(id, TILES[n * 3][1], 40)))))
    .child(div().text_size(16).font_semibold().child("Your AI teammate"))
    .child(div().text_size(12.5).text_color(t.muted).child("A bot takes jobs from its chat or a schedule, and remembers what it learns."))
    .child(h_flex().gap(8).child(button("first-bot", "+ New bot", t, () => newBotDialog(), true))
      .child(button("first-templates", "Templates", t, () => templatesDialog()))
      .when(v.inView, (el) => el.child(button("first-close", "Close", t, (cx) => v.leave(cx)))));
  if (v.room && v.group) return renderRoom(v, t);
  const wide = (v.size ?? 1200) >= 860 + (shared("bots.sidebar") !== shared("layout") ? 220 : 0);
  const panel = !wide && v.narrowPanel;
  return h_flex().flex_1().min_w(0).h_full()
    .when(!panel, (el) => el.child(v_flex().flex_1().min_w(0).h_full().child(strip(v, b, t, wide))
      // The paused banner slides in under the bar.
      .child(div().id("paused-slot").flex_none().overflow_hidden().h(b.paused ? 34 : 0).transition("height", FADE)
        .when(Boolean(b.paused), (x) => x.child(h_flex().h(34).px(16).gap(10).items_center().bg(t.surface).border_b(1).border_color(t.border).text_size(12.5).text_color(t.muted)
          .child(ic("pause", 13, t.muted)).child(div().flex_1().child("Paused. Nothing runs for you until you turn it back on."))
          .child(small("resume", "Resume", t, (cx) => v.act(cx, () => S.saveMeta(b, { paused: false })))))))
      .child(chat(v, b, t))))
    .when(wide || panel, (el) => el.child(v_flex().h_full().when(!wide, (x) => x.flex_1().min_w(0))
      .when(panel, (x) => x.child(h_flex().h(34).px(10).flex_none().items_center().bg(t.chrome)
        .child(button("show-chat", "Back to chat", t, (cx) => { v.narrowPanel = false; cx.notify(); }))))
      .child(side(v, b, t, wide))));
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

function strip(v, b, t, wide) {
  const live = S.term(b, v.chat);
  const tab = (c) => {
    const on = c.id === v.chat, st = S.statusOf(b, c.id);
    return h_flex().id(`chat-tab-${c.id}`).h(29).px(10).gap(7).flex_none().items_center().rounded(7).cursor_pointer().text_size(12.8)
      .border(1).border_color(on ? t.border : t.chrome).bg(on ? t.raised : t.chrome).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(on ? t.raised : t.hover))
      .on_click((_e, cx) => v.selectChat(c.id, cx))
      .child(c.id === S.HOME ? picture(lookOf(b), 16) : ic(c.past ? "history" : "message-square", 14, t.muted))
      .child(div().max_w(170).truncate().child(c.id === S.HOME ? b.name : c.title))
      .when(st === "working" || st === "starting", (el) => el.child(spinner(12, t.working)))
      .when(st === "blocked", (el) => el.child(div().size(6).rounded(3).flex_none().bg(ORANGE)))
      // A chat other than Home closes from its own tab, as a tab of the app does.
      .when(c.id !== S.HOME && on, (el) => el.child(div().id(`chat-close-${c.id}`).flex_none().text_color(t.dim).hover((s) => s.text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => v.closeChat(b, c.id, cx)).child(ic("x", 13, t.dim))));
  };
  const fresh = (cx) => (v.items.length && shared("bots.askNewChat") !== false
    ? v.confirm(b, v.chat === S.HOME ? "Start a new Home Chat?" : "Start this chat over?", v.chat === S.HOME
      ? `${b.name} keeps its soul and memory. This conversation stays in the list as a chat of its own. (Its settings can turn this question off.)`
      : `${b.name} keeps its soul and memory, but not this conversation.`, "newchatyes")
    : v.freshChat(b, cx));
  return topBar(t, v.inView ? lightsOf() : 10, [
    ...(v.inView ? [barButton("view-back", "", "arrow-left", t, (cx) => v.leave(cx)).tooltip("Back to your tabs")] : []),
    ...S.chatsOf(b).map(tab),
    h_flex().id("chat-add").size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("New chat with this bot").on_click((_e, cx) => v.addChat(b, cx)).child("+"),
  ], [
    barButton("new-chat", v.chat === S.HOME ? "New Home Chat" : "Start over", "square-pen", t, fresh),
    ...(live ? [barButton("terminal", "Terminal", "square-terminal", t, () => v.peek(live.address))] : []),
    ...(!wide ? [barButton("show-home", v.needs(b) ? `Home · ${v.needs(b)}` : "Home", "house", t, (cx) => { v.narrowPanel = true; cx.notify(); })] : []),
  ]);
}

// One row of the conversation, centered in a readable column.
const row = (el) => h_flex().w_full().flex_none().justify_center().px(24).child(v_flex().w_full().max_w(760).child(el));

function chat(v, b, t) {
  const st = S.statusOf(b, v.chat);
  const mine = S.term(b, v.chat);
  const ask = mine ? v.asks[mine.address] ?? null : null;
  const stuck = Boolean(ask);
  const busy = st === "working" || (st === "starting" && !stuck);
  const sent = v.pending.length > 0;
  const read = v.loadedKey === `${b.slug}/${v.chat}/${S.chatsOf(b).find((c) => c.id === v.chat)?.session}`;
  // The conversation itself, its docks and its viewport: transcript.js.
  const conv = renderConversation(v, b, t, { st, busy, stuck, read }), cards = conv.cards;

  // A new bot whose first turn ended with nothing said can be greeted again.
  const silent = v.chat === S.HOME && !sent && !busy && !cards && v.items.length > 0 && v.items.every((i) => i.kind === "note") && st == null && S.driverOf(b) === "claude";
  const empty = read && (v.items.length === 0 || silent) && !sent && !busy && !cards;
  const glow = (v.glow ?? 0) > Date.now();
  const ready = Boolean(v.msg.value().trim());
  const agent = S.agentOf(b);
  const models = v.models[agent] ?? S.AGENTS[agent]?.models ?? [["", "Default"]];
  const efforts = S.AGENTS[agent]?.efforts ?? null;
  const picked = [S.agentName(agent), b.model ? labelOf(models, b.model) : "", b.effort && efforts ? labelOf(efforts, b.effort) : ""].filter(Boolean).join(" ");
  const group = (field, title, options) => v_flex().gap(4)
    .child(div().text_size(10.5).font_semibold().text_color(t.dim).child(title))
    .child(pills(`opt-${field}`, options, field === "agent" ? agent : b[field] ?? "", t, (key, cx) => v.configure(b, { [field]: key }, cx)));
  return v_flex().id("chat").flex_1().min_h(0).on_key_down((e, cx) => chatKeys(v, e, cx))
    .child(empty
      ? v_flex().flex_1().min_h(0).items_center().justify_center().gap(10).px(24)
        .child(v.avatar(b, t, 56))
        .child(div().text_size(16).font_semibold().child(v.chat === S.HOME ? b.name : S.chatsOf(b).find((c) => c.id === v.chat)?.title ?? b.name))
        .child(div().max_w(460).text_size(12.5).text_color(t.muted)
          .child(silent ? "Couldn’t finish setting up: its first message got no answer." : v.chat !== S.HOME ? `A side chat: a separate topic with ${b.name}. It knows the same soul and memory.`
            : v.purpose[b.slug] || `Ask ${b.name} anything. It remembers what matters across chats.`))
        .when(silent, (el) => el.child(button("kick-again", "Try again", t, (cx) => v.retryKickoff(b, cx), true)))
      // The conversation fades in once it has been read.
      : conv.el)
    .when(Boolean(v.note), (el) => el.child(row(div().pb(6).text_size(12).text_color(t.ansi1).child(v.note))))
    .child(h_flex().w_full().flex_none().justify_center().px(24)
      // Files dropped on the composer are named in the message, for the bot to read.
      .child(v_flex().id("composer").w_full().max_w(760).p(6).gap(4).rounded(12).border_1().border_color(glow ? t.accent : t.input).bg(t.surface)
        .on_drop((e, cx) => { const had = v.msg.value(); v.msg.set_value(`${had}${had && !had.endsWith("\n") ? "\n" : ""}${(e.paths ?? []).join("\n")}\n`); cx.notify(); })
        .child(div().px(6).pt(4).child(Textarea.new(v.msg).w_full().text_size(13.5)))
        .when(Boolean(v.menu), (el) => el.child(v_flex().gap(8).px(6).py(6).rounded(8).bg(t.background)
          .when(v.agents.length > 1, (x) => x.child(group("agent", "AGENT", v.agents.map((key) => [key, S.agentName(key)]))))
          .when(S.driverOf(b) !== "screen", (x) => x.child(group("model", "MODEL", models)))
          .when(Boolean(efforts), (x) => x.child(group("effort", "EFFORT", efforts)))))
        .child(h_flex().items_center().gap(2)
          .child(iconButton("attach", "folder", t, () => { exec("open", [b.home]).catch(() => {}); }))
          .child(div().flex_1())
          .child(h_flex().id("chip-model").h(24).px(8).gap(4).flex_none().items_center().rounded(7).cursor_pointer()
            .text_size(12).text_color(v.menu ? t.foreground : t.muted).bg(v.menu ? t.selected : CLEAR)
            .hover((s) => s.bg(t.hover)).on_click((_e, cx) => v.openMenu(b, cx))
            .child(picked).child(ic("chevron-down", 12, t.dim)))
          .child(st === "working" && !ready
            ? h_flex().id("stop").ml(4).size(26).flex_none().items_center().justify_center().rounded(26).cursor_pointer().bg(t.solid)
              .on_click((_e, cx) => v.act(cx, () => S.interrupt(b, v.chat))).child(ic("square", 11, t.solid_foreground))
            : h_flex().id("send").ml(4).size(26).flex_none().items_center().justify_center().rounded(26).cursor_pointer()
              .bg(ready ? t.solid : t.raised).on_click((_e, cx) => v.sendMsg(cx))
              .child(ic("arrow-up", 14, ready ? t.solid_foreground : t.dim))))))
    .child(row(div().h(24).px(8).pt(4).text_size(10.5).text_color(t.dim).truncate()
      .child(`This computer · ${b.home.replace(home(), "~")}`)));
}


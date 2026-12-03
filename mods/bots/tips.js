// The "Your AI teammate" feature tip (Orca: feature-tips/BotsTeammateTipDialog.tsx): a three-page dialog, shown once to
// someone who has no bot yet, whose primary action opens New bot. The pages play by themselves (a page every six
// seconds, its picture filling in as it goes) and can be picked with the arrows and dots.
//
// State: ~/.herdr/bots-state/tip-teammate.json exists once the tip has been shown (it is written when the tip opens,
// so closing it any way counts as seen).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec } from "./win.js";
import { home, props, closeOverlay, checking, readTextFile } from "herdr";
import * as S from "./store.js";
import { TILES, FADE, ic, picture, spinner } from "./ui.js";
import { newBotDialog, tipDialog } from "./nav.js";

const PAGE_MS = 6000;
const flag = () => `${home()}/.herdr/bots-state/tip-teammate.json`;
let asked = false;

/** Opens the tip once, a moment after start, when there is no bot and it was never shown. `cx`: the caller's context. */
export function maybeTip(bots, cx) {
  if (checking() || asked || bots.length) return;
  asked = true;
  cx.spawn(async (cx) => {
    try {
      if ((await readTextFile(flag())) != null) return;
      await exec("mkdir", ["-p", `${home()}/.herdr/bots-state`]);
      await S.put(flag(), `${JSON.stringify({ shown: new Date().toISOString() })}\n`);
    } catch { return; }
    await cx.sleep(2500);
    tipDialog();
  });
}

export function initTip(v, cx) {
  v.page = 0; v.t = 0; v.visit = 0;
  if (checking()) return;
  cx.timer.every(100, (cx) => {
    v.t += 100 / PAGE_MS;
    if (v.t >= 1) { v.t = 0; v.page = (v.page + 1) % 3; }
    cx.notify();
  });
}

const goTo = (v, page, cx) => { v.page = Math.max(0, Math.min(2, page)); v.t = 0; cx.notify(); };

// ---- the pictures: small drawings of the thing each page talks about, filling in as the page plays ----

const reveal = (p, at, el) => el.opacity(p >= at ? 1 : 0).transition("opacity", FADE);
const face = (id, n, size = 22) => picture(id, TILES[n][1], size);
const card = (t) => v_flex().w(300).p(12).gap(10).rounded(12).border_1().border_color(t.border).bg(t.surface);
const bubble = (t, text, mine) => h_flex().w_full().when(mine, (el) => el.justify_end())
  .child(div().max_w(220).px(10).py(7).rounded(10).border_1().border_color(t.border).bg(mine ? t.raised : t.background).text_size(12).child(text));
const say = (t, who, text) => h_flex().gap(8).items_start().child(who).child(div().max_w(230).px(10).py(7).rounded(10).bg(t.background).text_size(12).child(text));

function threadPicture(t, p) {
  return card(t)
    .child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim).child("# mobile").child("·").child("Thread"))
    .child(reveal(p, 0.05, bubble(t, "Fix the CSV export, the Safari login bug and update the docs.", true)))
    .child(reveal(p, 0.3, say(t, face("A1", 0), "On it. Tracking each one as an item.")))
    .child(reveal(p, 0.55, say(t, face("A1", 0), "Fixed the export. Opened pull request #1302 for review.")));
}

function itemsPicture(t, p) {
  const row = (glyph, title, tail) => h_flex().gap(8).h(30).px(8).items_center().rounded(6).bg(t.background)
    .child(h_flex().size(14).flex_none().items_center().justify_center().child(glyph)).child(div().flex_1().text_size(12.5).truncate().child(title))
    .child(div().text_size(11).text_color(t.dim).child(tail));
  return card(t)
    .child(h_flex().gap(6).items_center().child(div().text_size(12).font_semibold().text_color(t.muted).child("Items")).child(div().flex_1()).child(div().text_size(11).text_color(t.dim).child("1 needs you")))
    .child(reveal(p, 0.05, row(p < 0.6 ? spinner(11, t.working) : ic("check", 12, t.ansi2), "Fix the CSV export", p < 0.6 ? "In progress" : "Closed")))
    .child(reveal(p, 0.25, row(div().size(9).rounded(9).bg("#f97316"), "Fix the Safari login bug", "Needs you")))
    .child(reveal(p, 0.45, row(ic("circle-dashed", 12, t.dim), "Update the docs", "Planned")))
    .child(reveal(p, 0.7, v_flex().p(8).gap(4).rounded(8).bg(t.background).text_size(12)
      .child(div().text_color(t.dim).child("Fix the Safari login bug · Activity"))
      .child(div().text_color(t.muted).child("Sign everyone out once, or keep current sessions?"))));
}

function groupPicture(t, p) {
  return card(t)
    .child(h_flex().gap(8).items_center().child(h_flex().children([0, 1, 2].map((n) => div().ml(n ? -6 : 0).rounded(6).border(2).border_color(t.surface).child(face(["A1", "E1", "B1"][n], n * 3, 20)))))
      .child(div().text_size(12.5).font_semibold().child("Launch crew")))
    .child(reveal(p, 0.05, bubble(t, "Ship the new settings page.", true)))
    .child(reveal(p, 0.2, say(t, face("A1", 0), "Building it.")))
    .child(reveal(p, 0.4, say(t, face("E1", 3), "The save button overlaps the footer on small screens.")))
    .child(reveal(p, 0.6, say(t, face("B1", 6), "Updated the settings docs.")))
    .child(reveal(p, 0.8, say(t, face("A1", 0), "Fixed the overlap. Ready for you: #1302 New settings page")));
}

// ---- the copy ----

const PAGES = [
  { title: "Your AI teammate", text: "Ask it in a chat. It runs the work, gets it reviewed and brings back a pull request.", lines: [
    ["Always on.", "Picks up work while you’re away."], ["Part of the team.", "Ask it in a chat, or let a schedule start it."], ["Learns as it goes.", "Remembers what you teach it."]], picture: threadPicture, agents: true },
  { title: "Its work, in one list", text: "Ask for a few things at once. It tracks each one as an item until it’s done.", lines: [
    ["One list of its work.", "Every task you hand it."], ["Moves it along itself.", "In progress, then closed."], ["Asks you on the item.", "Reply there and it carries on."]], picture: itemsPicture },
  { title: "Bots work together", text: "Put a few bots in one group chat and give them one goal. They split the work and come back with one answer.", lines: [
    ["Put bots in one chat.", "Mention one, or all of them."], ["They hand work to each other.", "Each one picks up its part."], ["You get one answer.", "With the pull request."]], picture: groupPicture },
];

export function renderTip(v, t) {
  const page = PAGES[v.page], agents = Object.values(S.AGENTS).map((a) => a.name);
  const arrow = (id, icon, to) => h_flex().id(id).size(24).items_center().justify_center().rounded(12).when(to >= 0 && to <= 2, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => goTo(v, to, cx))).when(!(to >= 0 && to <= 2), (el) => el.opacity(0.35)).child(ic(icon, 14, t.muted));
  const body = h_flex().size_full().bg(t.surface).text_color(t.foreground).id("bots-tip");
  return body
    // The picture, one layer per page, fading into each other.
    .child(div().relative().w(340).h_full().flex_none().flex().items_center().justify_center().bg(t.chrome).border_r(1).border_color(t.border)
      .children(PAGES.map((pg, n) => div().absolute().top(0).left(0).size_full().flex().items_center().justify_center().opacity(n === v.page ? 1 : 0).transition("opacity", FADE)
        .child(n === v.page ? pg.picture(t, v.t) : pg.picture(t, 0)))))
    .child(v_flex().flex_1().min_w(0).h_full().px(32).py(28)
      .child(h_flex().gap(8).items_center().child(div().px(6).h(18).flex().items_center().rounded(5).bg(t.solid).text_color(t.solid_foreground).text_size(10.5).font_semibold().child("New"))
        .child(div().text_size(12).text_color(t.muted).child("Herdr Bots")))
      .child(v_flex().flex_1().justify_center().gap(12)
        .child(div().text_size(24).font_semibold().child(page.title))
        .child(div().max_w(380).text_size(13.5).text_color(t.muted).child(page.text))
        .child(v_flex().gap(6).children(page.lines.map(([lead, rest]) => h_flex().gap(5).flex_wrap().text_size(13).text_color(t.muted).child(div().font_semibold().text_color(t.foreground).child(lead)).child(rest))))
        .when(Boolean(page.agents), (el) => el.child(v_flex().gap(6).pt(6).child(div().text_size(12).text_color(t.dim).child("Works with the agents you use"))
          .child(h_flex().gap(5).flex_wrap().children(agents.map((name) => div().px(7).h(20).flex().items_center().rounded(6).bg(t.raised).text_size(11.5).text_color(t.muted).child(name)))))))
      .child(h_flex().gap(8).items_center().h(34).flex_none()
        .child(arrow("tip-prev", "chevron-left", v.page - 1))
        .child(h_flex().gap(6).items_center().children([0, 1, 2].map((n) => h_flex().id(`tip-dot-${n}`).relative().h(6).w(n === v.page ? 28 : 6).rounded(6).overflow_hidden().bg(t.raised).cursor_pointer()
          .on_click((_e, cx) => goTo(v, n, cx)).when(n === v.page, (el) => el.child(div().absolute().left(0).top(0).h_full().w(28 * Math.min(1, v.t)).bg(t.foreground))))))
        .child(arrow("tip-next", "chevron-right", v.page + 1))
        .child(div().flex_1())
        .child(h_flex().id("tip-create").h(32).pl(8).pr(12).gap(8).flex_none().items_center().rounded(8).bg(t.solid).text_color(t.solid_foreground).text_size(13).font_medium()
          .cursor_pointer().hover((s) => s.opacity(0.88)).on_click(() => { closeOverlay(props()?.overlay); newBotDialog(); })
          .child(h_flex().children([["A1", 0], ["E1", 3], ["B1", 6]].map(([id, n], i) => div().ml(i ? -6 : 0).rounded(5).border(1.5).border_color(t.solid).child(face(id, n, 18)))))
          .child("Create a bot"))));
}

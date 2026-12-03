// Getting to a bot, a group and the mod's dialogs, from any of its views.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { layout, panes, spaces, run, shared, setShared, openOverlay, closeOverlay, props } from "herdr";
import { find, ic } from "./ui.js";

// A layout with a "bot-view" block (in the stack "work-stack") shows the bot over the
// whole work area, in place of the tab bar and the terminals; elsewhere it is a tab.
// The stack's other child is the app itself: "work-app", a column of the tab bar and the work
// area, so that going to a bot and back is one switch and nothing is hidden or shown beside it.
// (A layout made before that has only "work-body" there, and its tab bar is hidden meanwhile.)
export const hasView = () => Boolean(find(layout(), "bot-view"));
export const viewOpen = () => shared("bots.view") === true && hasView();
const appSide = () => (find(layout(), "work-app") ? "work-app" : "work-body");
export function closeView() {
  const app = appSide();
  run("layout.select", { stack: "work-stack", child: app });
  if (app === "work-body") run("layout.show", { id: "tabs" });
  setShared("bots.view", false);
}

/** Shows a bot (its view, else the Bots tab, making one if there is none): pick = { slug, chat?, side?, item?, room? }. */
export function openPanel(pick, name) {
  setShared("bots.pick", { ...pick, n: Date.now() });
  if (hasView()) {
    run("layout.select", { stack: "work-stack", child: "bot-view" });
    if (appSide() === "work-body") run("layout.hide", { id: "tabs" });
    if (shared("bots.view") !== true) setShared("bots.view", true);
    run("bots.pick"); // the view takes the pick at once; its own timer would a moment later
    return;
  }
  const p = panes().find((x) => x.mod === "bots");
  if (!p) { run("tab.new", { name: name ?? "Bots", mod: "bots" }); return; }
  const space = spaces().find((s) => s.tabs.some((c) => c.id === p.tab));
  if (space && !space.active) run("space.select", { id: space.id });
  run("tab.select", { id: p.tab });
  if (name) run("tab.rename", { id: p.tab, name });
}
/** Shows a group's room (or one of its threads), where the bot view is. */
export const openRoom = (id, name, thread) => openPanel({ room: id, thread: thread ?? "" }, name);

export const newBotDialog = (template, offer) => openOverlay({ mod: "bots", props: { role: "new", template: template ?? null, offer: offer ?? null }, kind: "dialog", modal: true, width: 520 });
export const templatesDialog = () => openOverlay({ mod: "bots", props: { role: "templates" }, kind: "dialog", width: 920, height: 620 });
/**
 * A popup menu at the pointer. An item is [label, command, danger?, hint?], or { label, command, danger?, hint?, icon?,
 * check?, reason? }; "-" is a separator and { heading } a small heading. A null command draws the item greyed out
 * (`reason`: why, on hover); `icon` is a name in icons/; `check` true/false puts a tick column. The command comes back
 * as "bots.<command>".
 */
const norm = (i) => (i === "-" ? { sep: true } : Array.isArray(i) ? { label: i[0], command: i[1], danger: i[2], hint: i[3] } : i);
const tall = (i) => (i.sep ? 9 : i.heading ? 26 : i.hint ? 46 : 30);
export function menu(raw) {
  const items = raw.map(norm);
  openOverlay({ mod: "bots", props: { role: "menu", items }, kind: "popup", width: items.some((i) => i.hint) ? 336 : items.some((i) => i.icon || i.check !== undefined) ? 232 : 216,
    height: 12 + items.reduce((sum, i) => sum + tall(i), 0) });
}
/** The popup menu's drawing (dialogs.js shows it for role "menu"). */
export function renderMenu(_v, t) {
  const items = props()?.items ?? [], lead = items.some((i) => i.icon || i.check !== undefined);
  const pick = (command) => { closeOverlay(props()?.overlay); run(`bots.${command}`); };
  return v_flex().id("bots-menu").w_full().p(6).bg(t.popover).text_color(t.foreground).text_size(12.5).children(items.map((i, n) => {
    if (i.sep) return div().h(9).flex().items_center().child(div().h(1).w_full().bg(t.border));
    if (i.heading) return div().h(26).px(9).pt(8).text_size(11).font_medium().text_color(t.dim).child(i.heading);
    const color = !i.command ? t.dim : i.danger ? t.ansi1 : t.foreground;
    return h_flex().id(`menu-${n}`).h(i.hint ? 46 : 30).px(9).gap(8).items_center().rounded(6).text_color(color)
      .when(Boolean(i.command), (el) => el.cursor_pointer().hover((s) => s.bg(t.selected)).on_click(() => pick(i.command)))
      .when(!i.command && Boolean(i.reason), (el) => el.tooltip(i.reason))
      .when(lead, (el) => el.child(div().size(14).flex_none().flex().items_center().justify_center()
        .child(i.icon ? ic(i.icon, 14, i.danger ? t.ansi1 : t.muted) : i.check ? ic("check", 14, t.foreground) : div())))
      .child(v_flex().flex_1().min_w(0).child(div().truncate().child(i.label))
        .when(Boolean(i.hint), (el) => el.child(div().text_size(11).text_color(t.dim).truncate().child(i.hint))));
  }));
}

/**
 * Asks for a line or a few lines of text. The answer comes back to the copy that asked, through
 * `shared("bots.answer")` = { id, value } (see main.js `ask`); nothing comes back when it is cancelled.
 * spec: { id, title, detail?, label?, value?, placeholder?, ok?, danger?, lines?, max?, required? }.
 */
export const askDialog = (spec) => openOverlay({ mod: "bots", props: { role: "ask", ...spec }, kind: "dialog", width: 460, height: spec.lines ? 300 : spec.detail ? 232 : 196 });
/** Picks when snoozed items come back: answers like `askDialog`, with value = the time in ms. */
export const snoozeDialog = (id, title) => openOverlay({ mod: "bots", props: { role: "snooze", id, title }, kind: "dialog", width: 420, height: 452 });
/** Makes a group, or changes one's members (`group`: its id). */
export const groupDialog = (group) => openOverlay({ mod: "bots", props: { role: "group", group: group ?? null }, kind: "dialog", width: 480, height: 560 });
/** What the last tidy-up did to a bot's memory, with Undo. */
export const reviewDialog = (slug) => openOverlay({ mod: "bots", props: { role: "review", slug }, kind: "dialog", width: 520, height: 480 });
/** Hands the focused space to a bot. */
export const handDialog = (space) => openOverlay({ mod: "bots", props: { role: "hand", space }, kind: "dialog", width: 460, height: 440 });
/** Brings a bot over from another app: what to paste into it, then the folder it wrote. */
export const importDialog = (app) => openOverlay({ mod: "bots", props: { role: "importapp", app: app ?? null }, kind: "dialog", width: 560, height: 640 });
/** Session History: a bot's closed chats, to read and reopen (`chat`: the one to show first). */
export const historyDialog = (slug, chat) => openOverlay({ mod: "bots", props: { role: "history", slug, chat: chat ?? null }, kind: "dialog", width: 780, height: 540 });
/** The "Your AI teammate" tip (tips.js). */
export const tipDialog = () => openOverlay({ mod: "bots", props: { role: "tip" }, kind: "dialog", width: 780, height: 500 });

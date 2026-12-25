// Getting to a bot, a group and the mod's dialogs, from any of its views.

import { layout, panes, spaces, run, shared, setShared, openOverlay, settings } from "herdr";
import { find } from "./ui.js";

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
/** Shows a group's room, where the bot view is. */
export const openRoom = (id, name) => openPanel({ room: id }, name);

export const newBotDialog = (template, offer) => openOverlay({ mod: "bots", props: { role: "new", template: template ?? null, offer: offer ?? null }, kind: "dialog", width: 520 });
// No taller than the window, or its title and close button are cut off (150 % on a small screen).
const fits = (most) => { try { return Math.min(most, Math.floor(window.viewport_size().height / (settings().zoom || 1)) - 24); } catch { return most; } };
export const harnessDialog = (props) => openOverlay({ mod: "bots", props: { role: "harness", ...props }, kind: "dialog", width: 520, height: fits(560) });
export const templatesDialog = () => openOverlay({ mod: "bots", props: { role: "templates" }, kind: "dialog", width: 920, height: 620 });
/**
 * A popup menu at the pointer: items = [[label, command, danger?, hint?]]. A null command draws the
 * item greyed out; the command comes back as "bots.<command>".
 */
export const menu = (items) => openOverlay({ mod: "bots", props: { role: "menu", items }, kind: "popup", width: items.some((i) => i[3]) ? 336 : 216,
  height: 12 + items.reduce((sum, i) => sum + (i[3] ? 46 : 30), 0) });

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
export const importDialog = () => openOverlay({ mod: "bots", props: { role: "importapp" }, kind: "dialog", width: 520, height: 600 });

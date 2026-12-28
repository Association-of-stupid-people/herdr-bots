// Getting to a bot, a group and the mod's dialogs, from any of its views.

import { layout, panes, spaces, run, shared, setShared, openOverlay } from "herdr";
import { find } from "./ui.js";
import { menuHeight, windowSize, hangMenu, stepOut } from "./kit.js";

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

// The opener is noted first: the dialog says when it closes, and the keyboard goes back there (kit).
const dialog = (spec) => { stepOut(); openOverlay(spec); };
export const newBotDialog = (template, offer) => dialog({ mod: "bots", props: { role: "new", template: template ?? null, offer: offer ?? null }, kind: "dialog", width: 520 });
// A dialog with a list has a size of its own, less where the window is smaller.
const within = (width, height) => { const s = windowSize(); return { width: Math.min(width, Math.floor(s.width) - 24), height: Math.min(height, Math.floor(s.height) - 24) }; };
/** A bot's harness and model: `props` { id (the answer's), slug }. */
export const harnessDialog = (props) => dialog({ mod: "bots", props: { role: "harness", ...props }, kind: "dialog", ...within(520, 560) });
/** `at`: the template picked when it opens. */
export const templatesDialog = (at) => dialog({ mod: "bots", props: { role: "templates", ...(at ? { at } : {}) }, kind: "dialog", ...within(920, 620) });
/** Finds a bot, chat, item or action. */
export const findDialog = () => dialog({ mod: "bots", props: { role: "find" }, kind: "dialog", ...within(560, 420) });
// A bot's lists are as high as what is in them (kit `listHeight`), and a click beside them doesn't drop them.
const tall = (props) => dialog({ mod: "bots", props, kind: "dialog", modal: true, width: within(560, 0).width });
/** `at`: { file } opens one's editor, { fresh: true } a new one's. */
export const automationsDialog = (slug, at = {}) => tall({ role: "automations", slug, ...at });
export const chatsDialog = (slug) => tall({ role: "chats", slug });
/**
 * A menu's [[label, command, danger?, hint?]] as the kit's items: a line with no command heads the menu
 * when it is first, and the choices under it when they are indented; "✓ " marks the choice.
 */
export const menuRows = (items) => (items ?? []).map(([text, command, danger, hint], n, all) => {
  if (!command && (n === 0 || /^(✓ | {3})/.test(all[n + 1]?.[0] ?? ""))) return { header: text };
  const mark = /^(✓ | {3})/.exec(text);
  return { key: command ?? "", label: mark ? text.slice(mark[0].length) : text, hint, danger: Boolean(danger), disabled: !command, ...(mark ? { checked: mark[1] === "✓ " } : {}) };
});

/**
 * A popup menu at the pointer: items = [[label, command, danger?, hint?]]. A null command draws the
 * item greyed out; the command comes back as "bots.<command>".
 */
export function menu(items, from) {
  const rows = menuRows(items), long = Math.max(0, ...rows.map((x) => (x.label ?? x.header).length));
  const width = rows.some((x) => x.hint) ? 336 : Math.min(336, Math.max(216, long * 7 + 56));
  if (hangMenu(rows, (x) => run(`bots.${x.key}`), { width, from })) return;
  openOverlay({ mod: "bots", props: { role: "menu", items }, kind: "popup", width, height: menuHeight(rows, 2000) });
}

/**
 * Asks for a line or a few lines of text. The answer comes back to the copy that asked, through
 * `shared("bots.answer")` = { id, value } (see main.js `ask`); nothing comes back when it is cancelled.
 * spec: { id, title, detail?, label?, value?, placeholder?, ok?, danger?, lines?, max?, required? }.
 */
export const askDialog = (spec) => dialog({ mod: "bots", props: { role: "ask", ...spec }, kind: "dialog", width: 460 });
/** Picks when snoozed items come back: answers like `askDialog`, with value = the time in ms. */
export const snoozeDialog = (id, title) => dialog({ mod: "bots", props: { role: "snooze", id, title }, kind: "dialog", width: 420 });
/** Makes a group, or changes one's members (`group`: its id). */
export const groupDialog = (group) => dialog({ mod: "bots", props: { role: "group", group: group ?? null }, kind: "dialog", ...within(480, 560) });
/** What the last tidy-up did to a bot's memory, with Undo. */
export const reviewDialog = (slug) => dialog({ mod: "bots", props: { role: "review", slug }, kind: "dialog", width: 520 });
/** Hands the focused space to a bot. */
export const handDialog = (space) => dialog({ mod: "bots", props: { role: "hand", space }, kind: "dialog", width: 460 });
/** Brings a bot over from another app: what to paste into it, then the folder it wrote. */
export const importDialog = () => dialog({ mod: "bots", props: { role: "importapp" }, kind: "dialog", width: 520 });
/** Shows a confirmation: `command` = { name, args } runs on Confirm. */
export const confirmDialog = (spec) => dialog({ mod: "bots", props: { role: "confirm", ...spec }, kind: "dialog", ...within(440, 132 + 20 * Math.ceil(spec.detail.length / 56)) });

// A confirmation's answer says what it is for: `yes-<once>-<what>-<id>`. `once` is that dialog's own, and
// only the copy that asked holds it, so one copy acts, once, and on what the answer names. A dialog that
// was cancelled or closed leaves nothing that a later Confirm could set off.
/** Asks before something destructive. `asker`: the view that will act (`answered`). */
export function sureDialog(asker, { title, detail }, what, id) {
  asker.confirmWord = Math.random().toString(36).slice(2, 10);
  confirmDialog({ title, detail, command: { name: `bots.yes-${asker.confirmWord}-${what}-${id}`, args: {} } });
}
/** `c` as the yes to what this copy asked: { what, id }; else null. */
export function answered(asker, c) {
  const [, once, what, id] = /^yes-([a-z0-9]+)-([a-z]+)-(.+)$/.exec(c) ?? [];
  if (!once || once !== asker.confirmWord) return null;
  asker.confirmWord = null;
  return { what, id };
}

// The three screens that are dialogs of their own (Find, a bot's automations, its chats) joined to the
// app, and Home's Delete of an automation with its Undo. findview.js, autoview.js and chatsview.js draw
// from plain data; here is what they read and where their controls lead. `v` is a copy of the view
// (main.js): the dialog's own, or for the last part the one that shows Home.

import { div } from "gpui-kit";
import { props, run, shared, closeOverlay, pickFolder, checking } from "herdr";
import * as S from "./store.js";
import * as G from "./groups.js";
import * as R from "./runs.js";
import * as Sched from "./schedule.js";
import * as History from "./history.js";
import * as Find from "./find.js";
import * as Trash from "./trash.js";
import { forget } from "./keeper.js";
import { findState, findView } from "./findview.js";
import { autoState, autoView, autoEdit, parkWords, unparkWords } from "./autoview.js";
import { chatsState, chatsView } from "./chatsview.js";
import { undoState, undoLines, deleteNow, stamp, written } from "./undo.js";
import { flush } from "./unsaved.js";
import { openPanel, findDialog, automationsDialog, chatsDialog, templatesDialog, groupDialog, menu } from "./nav.js";
import { SPACE, holdPlace } from "./kit.js";

export const SCREENS = ["find", "automations", "chats"];
const FIND = "bots-screens::find";
let bound = false;

// ---- getting there ----

/**
 * Ctrl+K opens Find from inside the bots' views, never app wide: a terminal keeps the key. `v`, the
 * view: Esc there gives the keyboard back to where it was.
 */
export function findable(el, context, v) {
  return el.key_context(context).on_action(FIND, () => { holdPlace(v.hung, v.fieldNow()); findDialog(); });
}
export function bindFind(cx) {
  if (bound) return;
  bound = true;
  cx.bind_keys(["BotsSide", "BotsPanel"].map((context) => ({ keystroke: "ctrl-k", action: FIND, context })));
}

/**
 * The commands that lead to the screens, or from them to a place. `alone`: no sidebar section is
 * shown, so what the sidebar would hear for Find comes to the view too. Returns whether it was one.
 */
export function screenCommand(v, c, alone = false) {
  const [verb, ...rest] = c.split("-"), [slug, more] = rest.join("-").split("~");
  const b = v.bots.find((x) => x.slug === slug);
  if (c === "find") findDialog();
  else if (verb === "automations" && slug) automationsDialog(slug);
  else if (verb === "chats" && slug) chatsDialog(slug);
  else if (verb === "templates" && rest.length) templatesDialog(rest.join("-"));
  else if (verb === "itemopen" && b) openPanel({ slug, item: Number(more) }, b.name);
  else if (!alone) return false;
  else if ((verb === "open" || verb === "settings") && b) openPanel(verb === "open" ? { slug } : { slug, side: "settings" }, b.name);
  else if (verb === "groupopen") { const g = (v.groups ?? []).find((x) => x.id === rest.join("-")); openPanel({ room: rest.join("-") }, g?.name); }
  else if (c === "newgroup") groupDialog();
  else if (c === "import") menu([["From a package (.zip)…", "importzip"], ["From a bot folder…", "importfolder"], ["From another app…", "importapp"]]);
  else return false;
  return true;
}

// ---- the dialogs ----

const close = () => closeOverlay(props()?.overlay);
// Closed with nowhere else to go: the view that opened it takes the keyboard back.
const dismiss = () => { close(); run("bots.back"); };
// What is read for a screen is read in spawned work, never in a draw; what can't be read is said.
function read(v, cx, work) {
  cx.spawn(async (cx) => {
    try { await work(cx); }
    catch (e) { v.data = { ...v.data, error: e?.message ?? String(e) }; cx.notify(); }
  });
}
const botOf = async (slug) => {
  const b = (await S.listBots()).find((x) => x.slug === slug);
  if (!b) throw new Error("This bot is gone.");
  return b;
};
// Deletes long past their Undo go when a screen opens, whether or not anything else has swept them.
const sweep = async () => { try { await Trash.sweep(await S.listBots(), { forget: (b, chats, end, all) => forget(b, chats, { end, all }) }); } catch {} };
const undoable = (marks) => marks.filter((m) => !Trash.expired(m.at));

function find(v, cx, templates) {
  const state = findState(cx);
  v.data = { indexed: null, recent: {}, loading: true };
  const on = {
    run: (entry, cx) => {
      // Run first: a note of the pick that fails must not spend the palette.
      run(`bots.${entry.kind === "template" ? `templates-${entry.id.slice(9)}` : entry.command}`);
      Find.picked(entry.id).catch(() => {});
      if (/^(pause|resume)-/.test(entry.command)) dismiss(); else close();
      cx.notify();
    },
    close: () => dismiss(),
    retry: (cx) => load(cx),
  };
  const load = (cx) => read(v, cx, async (cx) => {
    const [bots, groups, gallery, recent] = await Promise.all([S.listBots(), G.listGroups(), templates(), Find.loadRecent()]);
    // Folders are the sidebar's: where there is none, none can be made.
    const hasSide = shared("bots.sidebar") === shared("layout");
    // (When each bot was last looked at: what "recent" goes by.)
    const index = (items) => Find.index(Find.entries({ bots, groups, templates: gallery.templates, items, times: shared("bots.seen") ?? {} }).filter((e) => hasSide || e.command !== "newfolder"));
    v.data = { indexed: index({}), recent, loading: true }; // the names at once, the items when read
    cx.notify();
    v.data = { indexed: index(await Find.itemsOf(bots)), recent };
    cx.notify();
  });
  if (!checking()) load(cx);
  return { state, draw: (t) => findView(t, state, v.data, on) };
}

function automations(v, cx, slug, p) {
  // Asked for a new one, the keyboard is for its name.
  const state = autoState(cx, p.fresh ? { focus: false } : {});
  v.data = { slug, autos: null };
  let bot = null, seen = "", wanted = p.file ?? null;
  const load = async (cx) => {
    bot = await botOf(slug);
    const data = { slug, born: (state.born = bot.created), name: bot.name, paused: bot.paused, autos: await R.listAutomations(bot), runs: await Sched.history(bot), deleted: undoable(await Trash.deletedAutomations(bot)) };
    const now = Date.now(), says = JSON.stringify([data, Math.floor(now / 60000)]);
    const auto = wanted && data.autos.find((a) => a.file === wanted);
    v.data = { ...data, now };
    if (auto) autoEdit(state, auto, cx);
    wanted = null;
    // Drawn again only when what it shows changed.
    if (says !== seen) { seen = says; cx?.notify(); }
  };
  // Looked for again before anything is written: a folder is never made for a bot that is gone.
  const alive = async () => (bot = await botOf(slug));
  let opening = false;
  const on = {
    save: async (form, cx) => { await Sched.save(await alive(), form); await load(cx); },
    run: async (a, cx) => { await R.runAutomation(await alive(), a); await load(cx); },
    pause: async (a, enabled, cx) => { await R.saveAutomation(await alive(), { ...a, enabled }); await load(cx); },
    // (A delete goes on after the press, whose context is dead by then: undo.js draws it again.)
    remove: async (a, at) => { await Trash.deleteAutomation(await alive(), a, at); await load(); },
    restore: async (entry, cx) => { const file = await Trash.restoreAutomation(await alive(), entry); await load(cx); return file; },
    // A second press while the chat is being made would make a second one.
    open: (r, cx) => { if (opening) return; opening = true; read(v, cx, async () => { try { await openRun(slug, r); } finally { opening = false; } }); },
    close: () => dismiss(),
    retry: (cx) => read(v, cx, load),
  };
  if (p.fresh) {
    state.bot = slug;
    autoEdit(state, null, cx);
    cx.timer.after(60, () => state.name.focus());
  }
  if (!checking()) {
    read(v, cx, async (cx) => { await sweep(); await load(cx); });
    cx.timer.every(2000, (cx) => read(v, cx, load));
  }
  return { state, draw: (t) => autoView(t, state, v.data, on) };
}

// A run's own conversation, or the Home Chat it went to.
async function openRun(slug, r) {
  let b = await botOf(slug), chat = r.session && !r.chat ? S.chatsOf(b).concat(S.closedChats(b)).find((c) => c.session === r.session)?.id : S.HOME;
  if (!chat) {
    if (r.outcome === "running") throw new Error("It is still running. Open it once it has finished.");
    chat = await S.addChat(b, `${r.name} · run`);
    await S.saveMeta(b, (now) => ({ chats: (now.chats ?? []).map((c) => (c.id === chat ? { ...c, session: r.session } : c)) }));
  }
  await show(slug, chat);
}

/** Leaves the dialog for a chat of the bot, reopening it first if it was closed. `draft`: its box.
 * `message`: the one to show. */
async function show(slug, chat, draft, message) {
  let b = await botOf(slug);
  if (S.closedChats(b).some((c) => c.id === chat)) await S.reopenChat(b, chat);
  close();
  openPanel({ slug, chat, ...(draft ? { draft } : {}), ...(message ? { message } : {}) }, b.name);
}

function chats(v, cx, slug) {
  const state = chatsState(cx);
  v.data = { slug, rows: null };
  let bot = null;
  const load = async (cx) => {
    bot = await botOf(slug);
    // How many are coming, so that the dialog is as high while they are read as after.
    if (!v.data.rows) { v.data = { slug, name: bot.name, rows: null, count: S.chatsOf(bot).length + S.closedChats(bot).length }; cx?.notify(); }
    const rows = await History.list(bot), had = v.data.previews;
    // The first ones' last words, and again those of any that had them.
    const previews = await History.previews(rows.filter((r, i) => i < 30 || had?.has(r.chat)));
    v.data = { slug, name: bot.name, claude: S.driverOf(bot) === "claude", rows, previews, deleted: undoable(Trash.deletedChats(bot)), now: Date.now() };
    cx?.notify();
  };
  const on = {
    open: (chat, message, cx, draft) => read(v, cx, async () => show(slug, chat, draft, message)),
    search: async (text, o) => {
      const got = await History.search(bot ?? (await botOf(slug)), text, o);
      // A chat found by its title shows its last words, also one far down the list.
      const far = got.rows.filter((r) => r.ranges?.length).slice(0, 60).map((r) => v.data.rows?.find((x) => x.chat === r.chat)).filter((r) => r && !v.data.previews.has(r.chat));
      if (far.length) for (const [k, x] of await History.previews(far)) v.data.previews.set(k, x);
      return got;
    },
    more: (next, cx) => read(v, cx, async (cx) => { for (const [k, x] of await History.previews(next)) v.data.previews.set(k, x); cx.notify(); }),
    rename: async (chat, title, cx) => { await History.rename(bot, chat, title); await load(cx); },
    messages: (chat) => History.messages(bot, chat),
    fork: async (chat, id, cx) => { const made = await History.fork(bot, chat, id); await load(cx); return made; },
    export: async (chat, cx, opts) => { const folder = await pickFolder(); return folder ? History.exportTo(bot, chat, folder, { ...opts, pause: () => cx.sleep(1) }) : null; },
    // The open one goes: the view shows the Home Chat (main.js sees its chat is gone).
    remove: async (chat, at) => { await Trash.deleteChat(bot, chat, at); await load(); },
    restore: async (entry, cx) => { await Trash.restoreChat(bot, entry); await load(cx); },
    close: () => dismiss(),
    retry: (cx) => read(v, cx, load),
  };
  if (!checking()) read(v, cx, async (cx) => { await sweep(); await load(cx); });
  return { state, draw: (t) => chatsView(t, state, v.data, on) };
}

/** The dialog copy of one of SCREENS. `templates`: reads the gallery's (main.js). */
export function initScreen(v, cx, templates) {
  const p = props() ?? {};
  v.screen = v.role === "find" ? find(v, cx, templates) : v.role === "automations" ? automations(v, cx, p.slug, p) : chats(v, cx, p.slug);
}
export const drawScreen = (v, t) => v.screen.draw(t);
/** Before the dialog goes (`View.close`): what was typed is written down, and deletes under way finish. */
export async function closeScreen(v) {
  flush();
  if (v.screen?.state.undo) await written(v.screen.state.undo);
}

// ---- Home's automations ----

const homeUndo = (v, b) => ((v.autoUndo ??= new Map()).get(b.slug) ?? v.autoUndo.set(b.slug, { undo: undoState(), hidden: new Set() }).get(b.slug));

/** Is this automation on its way out? Its row is left out from the press on. */
export const goingAway = (v, b, file) => homeUndo(v, b).hidden.has(file);

/** Home's Delete: marked at the press, with an Undo line until it is final. */
export function deleteAutomation(v, b, a, cx) {
  const at = stamp(), { undo, hidden } = homeUndo(v, b);
  v.bodyFocus.focus(); // the row goes
  parkWords(b.slug, a.file, at, b.created); // words kept for it wait with it, as on its own screen
  const write = async () => {
    await Trash.deleteAutomation(b, a, at);
    // What Home draws from, ahead of the next reading of the folder. (The press's context is dead by now.)
    for (const panel of [v.panelBy?.[b.slug], v.sel === b.slug ? v : null]) {
      if (!panel) continue;
      panel.autos = (panel.autos ?? []).filter((x) => x.file !== a.file);
      panel.deletedAutos = [...(panel.deletedAutos ?? []), { key: a.file, at, name: a.name }];
    }
  };
  deleteNow(undo, hidden, { key: a.file, at, name: a.name }, write, cx, (text) => { v.note = text; unparkWords(b.slug, a.file, at, a.file, b.created); });
  // Then there is nothing left to undo.
  cx.timer.after(Trash.KEEP, (cx) => cx.spawn(async (cx) => { await sweep(); await v.reloadPanel(cx); cx.notify(); }));
  cx.notify();
}

/** The Undo lines under Home's automations, or null. `v.deletedAutos`: what is marked (main.js). */
export function automationUndo(v, b, t) {
  const { undo } = homeUndo(v, b);
  const lines = undoLines("home-auto", t, undo, undoable(v.deletedAutos ?? []), {
    restore: async (entry, cx) => { const file = await Trash.restoreAutomation(b, entry); unparkWords(b.slug, entry.key, entry.at, file, b.created); await v.reloadPanel(cx); },
    failed: (text) => { v.note = text; },
    keep: () => v.bodyFocus.focus(),
  });
  return lines && div().w_full().px(SPACE.sm).pt(SPACE.xs).pb(SPACE.sm).child(lines);
}

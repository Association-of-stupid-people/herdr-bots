// A bot's chats (history.js): each with its last words and time, a search through titles and what
// was said, and rename, fork from a message, export and delete. Drawn from plain data;
// docs/DESIGN.md says which kit component each part uses.
//
// Rows of a fixed height, so nothing moves when the last words arrive. A row's id holds its chat,
// so a press counts for the chat it began on, however the list was reordered under it. A delete is
// written down at the press and can be undone (undo.js). A name typed and not saved is kept as it is
// typed (unsaved.js), because a screen can go without asking.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import * as K from "./kit.js";
import { ic } from "./ui.js";
import { past } from "./time.js";
import { marked } from "./findview.js";
import { kept, keepWords } from "./unsaved.js";
import { undoState, undoLines, deleteNow, stamp } from "./undo.js";

export const PAGE = 30;
/** No more rows than this are drawn at once: a draw stays short however far one reads. */
export const MOST = 3 * PAGE;
const HOME = "home", ESCAPE = "bots-chats::escape", WAIT = 200;
// The list is at least five rows high; `CHROME`: the head, the search box and the foot.
const FLOOR = 5 * (K.HEIGHT.row2 + K.SPACE.hair), CHROME = 180;
let bound = false;

export function chatsState(cx, { focus } = {}) {
  if (!bound) { bound = true; cx.bind_keys(["BotsChats", "BotsChats > Input"].map((context) => ({ keystroke: "escape", action: ESCAPE, context }))); }
  const search = InputState.new({ placeholder: "Search titles and messages", value: "" });
  const name = InputState.new({ placeholder: "Name of the chat", value: "" });
  const state = { search, name, text: "", seq: 0, found: null, from: 0, shown: PAGE, acts: null, renaming: null, forking: null, exporting: null, busy: "", error: "", focused: "",
    hidden: new Set(), undo: undoState(), was: "", bot: "", root: cx.focus_handle(), toast: K.toastState(), dialog: K.dialogState(cx, { focus: focus === false ? false : search }), on: null };
  for (const [key, field] of [["search", search], ["name", name]]) {
    field.on("focus", (_e, cx) => { state.focused = key; cx.notify(); });
    field.on("blur", (_e, cx) => { if (state.focused === key) state.focused = ""; cx.notify(); });
  }
  search.on("change", (_e, cx) => { if (search.value() !== state.text) chatsSearch(state, search.value(), cx); });
  name.on("change", (_e, cx) => {
    if (!state.renaming) return;
    const value = name.value(), same = !value.trim() || value.trim() === state.was.trim();
    keepWords(nameId(state, state.renaming), same ? null : value, cx);
  });
  name.on("submit", (_e, cx) => saveName(state, cx));
  return state;
}

// A new name typed and not saved, for each chat of each bot.
const nameId = (state, chat) => `chat:${state.bot}:${chat}`;

/** Looks for `text` through every chat, a moment after the last letter; an older search is left off. */
export function chatsSearch(state, text, cx) {
  state.text = text;
  state.from = 0;
  state.shown = PAGE;
  const seq = ++state.seq, wanted = text.trim();
  // What the list was stays its height while it shows what is found.
  if (wanted && !state.found) state.held = state.dialog.scroll.viewport_size?.().height ?? 0;
  state.dialog.scroll.scroll_to_item(0);
  // Until the new word's first answer, what the last one showed stays.
  state.found = wanted ? { rows: state.found?.rows ?? [], searching: true, stale: true } : null;
  cx.notify();
  if (!wanted) return;
  cx.timer.after(WAIT, (cx) => {
    if (seq !== state.seq) return;
    cx.spawn(async (cx) => {
      const mine = () => seq === state.seq;
      let found;
      try {
        const got = await state.on.search(wanted, { budget: Infinity, limit: Infinity, stop: () => !mine(),
          onRows: (rows, so) => { if (mine()) { state.found = { rows, searching: true, searched: so?.searched, total: so?.total }; cx.notify(); } } });
        found = { rows: got.rows, searching: false, searched: got.searched, total: got.total, partial: got.partial };
      } catch (e) { found = { rows: [], searching: false, error: String(e?.message ?? e) }; }
      if (!mine()) return;
      state.found = found;
      cx.notify();
    });
  });
}

// What it showed stays; what is under way says nothing any more.
function stopSearch(state) {
  if (!state.found?.searching) return false;
  state.seq++;
  state.found = { ...state.found, rows: state.found.stale ? [] : state.found.rows, searching: false, stopped: true };
  return true;
}

// How far a search is, in a line.
function progress(found) {
  if (!found) return "";
  const { searched, total } = found, of = total == null ? "" : `${searched} of ${total} chats`;
  if (found.searching) return of ? `Searching… ${of}` : "Searching…";
  if (found.stopped) return of ? `Stopped after ${of}` : "Stopped";
  if (total == null) return "";
  if (searched < total) return `${total - searched} of ${total} chats couldn't be searched`;
  return found.partial ? "Some chats couldn't be searched fully" : total ? `Searched all ${total} chats` : "";
}

// One thing at a time; what went wrong is said at the top.
function act(state, name, work, cx) {
  if (state.busy) return;
  state.busy = name;
  state.error = "";
  cx.notify();
  cx.spawn(async (cx) => {
    try { await work(cx); }
    catch (e) { state.error = String(e?.message ?? e); }
    state.busy = "";
    cx.notify();
  });
}

// What was pressed is gone: the keyboard stays in the dialog, so Esc and Tab are still heard.
const keep = (state) => state.dialog.start.focus();

function startName(state, row, cx) {
  state.renaming = row.chat;
  state.was = row.title;
  state.acts = state.forking = state.exporting = null;
  state.name.set_value(kept(nameId(state, row.chat)) ?? row.title);
  state.name.focus();
  cx.notify();
}
function stopName(state, cx) {
  state.renaming = null;
  keep(state);
  cx.notify();
}
function saveName(state, cx) {
  const chat = state.renaming, title = state.name.value().trim();
  if (!chat) return;
  if (!title) { state.error = "Give it a name."; cx.notify(); return; }
  act(state, "rename", async (cx) => {
    await state.on.rename(chat, title, cx);
    keepWords(nameId(state, chat), null);
    if (state.renaming === chat) stopName(state, cx);
  }, cx);
}

function startFork(state, row, cx) {
  const mine = { chat: row.chat, list: null, error: "" };
  state.forking = mine;
  // The actions stay: the keyboard is on the one that was pressed, and Tab goes on into the list.
  state.renaming = state.exporting = null;
  cx.notify();
  cx.spawn(async (cx) => {
    try { mine.list = await state.on.messages(row.chat, cx); }
    catch (e) { mine.error = String(e?.message ?? e); }
    cx.notify();
  });
}
function forkAt(state, chat, id, cx) {
  act(state, "fork", async (cx) => {
    const made = await state.on.fork(chat, id, cx);
    state.forking = state.acts = null;
    keep(state);
    state.on.open(made.chat, null, cx, made.draft);
  }, cx);
}

// An export Herdr ends half-way says nothing by itself (no `finally` runs). Each stretch of it gives a
// sign (`pause`), and one that gives none for this long is called off: its file is written last.
const STILL = 10000;
// Asked first: what goes into the file, and that it may hold secrets.
function exportChat(state, chat, commands, cx) {
  if (state.busy) return;
  const run = (state.exports = (state.exports ?? 0) + 1);
  let until = null; // none while the folder is chosen
  const watch = (cx) => {
    if (state.busy !== "export" || state.exports !== run) return;
    if (until == null || Date.now() <= until) return void cx.timer.after(2000, watch);
    state.busy = "";
    state.error = "The export stopped before it was done: no file was saved.";
    cx.notify();
  };
  cx.timer.after(2000, watch);
  act(state, "export", async (cx) => {
    const pause = async (within = STILL) => { until = Date.now() + within; await cx.sleep(1); };
    const made = await state.on.export(chat, cx, { commands }, pause);
    // Nothing was chosen.
    if (!made) return;
    if (state.exporting?.chat === chat) { state.exporting = null; keep(state); }
    K.showToast(state.toast, cx, { text: `Saved ${made.path.split(/[\\/]/).pop()}${made.cut ? ", without the oldest messages" : ""}. Read it before you share it.` });
  }, cx);
}

function remove(state, row, cx) {
  const at = stamp();
  state.acts = state.forking = state.exporting = null;
  keep(state);
  deleteNow(state.undo, state.hidden, { key: row.chat, at, name: row.title }, () => state.on.remove(row.chat, at, cx), cx, (text) => { state.error = text; });
  cx.notify();
}

const sub = (t, text, ink) => div().w_full().min_w(0).text_size(K.TEXT.xs).text_color(ink ?? K.tones(t).sub).child(text);

// What can be done with a chat, on a line of its own under it.
function actions(t, state, row, can) {
  const button = (id, label, icon, action, opts = {}) => K.button(`chat-${id}-${row.chat}`, label, t, action, { size: "sm", kind: "ghost", icon, ...opts });
  return h_flex().w_full().min_w(0).flex_none().flex_wrap().gap(K.SPACE.xs).pl(K.SPACE.xl)
    .when(row.chat !== HOME, (x) => x.child(button("rename", "Rename", "pencil", (cx) => startName(state, row, cx))))
    .when(can.fork, (x) => x.child(button("fork", "Fork from…", "git-branch", (cx) => startFork(state, row, cx))))
    .when(can.export, (x) => x.child(button("export", "Export", "upload", (cx) => {
      state.exporting = state.exporting?.chat === row.chat ? null : { chat: row.chat, commands: false };
      state.forking = state.renaming = null;
      cx.notify();
    }, { selected: state.exporting?.chat === row.chat })))
    // A closed chat opens again first; the Home Chat stays.
    .when(row.chat !== HOME && !row.closed, (x) => x.child(button("delete", "Delete", "trash", (cx) => remove(state, row, cx), { kind: "danger" })));
}

// What an export puts in the file, asked before a folder is.
function exportPanel(t, state) {
  const mine = state.exporting;
  return v_flex().w_full().min_w(0).flex_none().gap(K.SPACE.xs).pl(K.SPACE.xl)
    .child(h_flex().w_full().min_w(0).items_center().gap(K.SPACE.sm)
      .child(K.checkbox("chat-export-commands", mine.commands, "Include commands and output", t, (next, cx) => { mine.commands = next; cx.notify(); }))
      .child(div().flex_1().min_w(0).text_size(K.TEXT.sm).child("Include commands and output")))
    .child(sub(t, "Secrets may remain. Read the file before you share it."))
    .child(h_flex().w_full().min_w(0).flex_wrap().gap(K.SPACE.xs)
      .child(K.button("chat-export-go", "Save as Markdown", t, (cx) => exportChat(state, mine.chat, mine.commands, cx), { size: "sm", loading: state.busy === "export" }))
      .child(K.button("chat-export-close", "Cancel", t, (cx) => { state.exporting = null; keep(state); cx.notify(); }, { size: "sm", kind: "ghost" })));
}

// The messages a fork can start from, the newest at the foot.
function forkList(t, state) {
  const mine = state.forking;
  const head = h_flex().w_full().flex_none().items_center().gap(K.SPACE.sm).pl(K.SPACE.xl)
    .child(div().flex_1().min_w(0).text_size(K.TEXT.xs).text_color(K.tones(t).sub).child("Pick where the new chat starts: after an answer, or before a message of yours."))
    .child(K.button("chat-fork-close", "Cancel", t, (cx) => { state.forking = null; keep(state); cx.notify(); }, { size: "sm", kind: "ghost" }));
  if (mine.error) return [head, sub(t, mine.error, K.tones(t).danger)];
  if (!mine.list) return [head, K.loadingState(t, { rows: 3, height: K.HEIGHT.sm, id: "chat-fork-loading" })];
  if (!mine.list.length) return [head, sub(t, "Nothing has been said in this chat.")];
  return [head, ...mine.list.map((m) => K.listRow(`chat-from-${mine.chat}-${m.id}`, t, {
    dense: true, indent: K.SPACE.xl, leading: ic(m.role === "user" ? "user-round" : "sparkles", K.ICON.sm, K.tones(t).sub),
    title: m.text, meta: m.at ? past(m.at, state.now) : "", disabled: Boolean(state.busy),
    onPress: (cx) => forkAt(state, mine.chat, m.id, cx),
  }))];
}

const hitRows = (t, state, row, hits, can) => hits.map((h) => K.listRow(`chat-hit-${row.chat}-${h.id}`, t, {
  dense: true, indent: K.SPACE.xl,
  leading: ic(h.role === "user" ? "user-round" : "sparkles", K.ICON.sm, K.tones(t).sub),
  title: marked(t, h.snippet, h.ranges), say: h.snippet,
  trailing: can.fork && h.id ? K.iconButton(`chat-fork-at-${row.chat}-${h.id}`, "git-branch", "Fork from here", t, (cx) => forkAt(state, row.chat, h.id, cx), { disabled: Boolean(state.busy) }) : null,
  onPress: (cx) => state.on.open(row.chat, h.id, cx),
}));

function chatRows(t, state, row, data, hit) {
  const tone = K.tones(t), now = state.now;
  const can = { fork: data.claude !== false && Boolean(row.session), export: data.claude !== false && Boolean(row.session) };
  if (state.renaming === row.chat) return [h_flex().w_full().flex_none().h(K.HEIGHT.row2).items_center().gap(K.SPACE.sm).px(K.SPACE.sm)
    .child(div().flex_1().min_w(0).child(K.textField(`chat-name-${row.chat}`, state.name, t, { focused: state.focused === "name", label: "Name of the chat" })))
    .child(K.button("chat-name-save", "Save", t, (cx) => saveName(state, cx), { size: "sm", kind: "primary", loading: state.busy === "rename" }))
    .child(K.button("chat-name-cancel", "Cancel", t, (cx) => { keepWords(nameId(state, row.chat), null); stopName(state, cx); }, { size: "sm", kind: "ghost" }))];
  const last = data.previews?.get(row.chat);
  const found = hit?.hits?.length ? `${hit.hits.length === 1 ? "1 message matches" : `${hit.hits.length} newest matches`}` : null;
  const typed = kept(nameId(state, row.chat));
  const words = typed != null && typed.trim() !== row.title.trim() ? `Unsaved name: “${typed.trim()}”` : found ?? (last ? `${last.role === "user" ? "You: " : ""}${last.text}` : row.path || data.previews == null ? " " : "Nothing said yet");
  const title = String(row.title).normalize();
  const open = state.acts === row.chat;
  const out = [K.listRow(`chat-row-${row.chat}-${title}`, t, {
    leading: ic(row.chat === HOME ? "house" : row.closed ? "archive" : "message-square", K.ICON.md, tone.sub),
    title: hit?.ranges?.length ? marked(t, title, hit.ranges) : title,
    say: `${title}${row.closed ? ", closed" : ""}, ${words}`,
    sub: words, meta: row.at ? past(row.at, now) : "", muted: row.closed,
    trailing: K.iconButton(`chat-more-${row.chat}`, "ellipsis", `What to do with “${title}”`, t, (cx) => {
      state.acts = open ? null : row.chat;
      state.forking = state.renaming = state.exporting = null;
      cx.notify();
    }, { selected: open }),
    onPress: (cx) => state.on.open(row.chat, null, cx),
  })];
  if (open) out.push(actions(t, state, row, can));
  if (state.forking?.chat === row.chat) out.push(...forkList(t, state));
  if (state.exporting?.chat === row.chat) out.push(exportPanel(t, state));
  out.push(...hitRows(t, state, row, hit?.hits ?? [], can));
  return out;
}

/**
 * The chats of a bot. `data`: { slug, name, claude (false: no fork or export), rows (history.list; null
 * while read), previews (Map from history.previews, filled for the rows on screen), error, now,
 * deleted (trash.deletedChats) }. `on`: { open(chat, messageId, cx, draft), search(text, {stop, onRows}) (history.search),
 * more(rows) (read their last words), rename(chat, title, cx), messages(chat, cx) (history.messages),
 * fork(chat, id, cx) → {chat, draft}, export(chat, cx, { commands }) → {path, cut} | null, remove(chat, at, cx) (trash.deleteChat, then
 * data read again), restore({ key, at }, cx), close(cx), retry(cx) }; what fails throws. `View.close(cx)`
 * awaits undo.written(state.undo) and
 * calls unsaved.flush(). It fills an overlay of about 560 × 620.
 */
export function chatsView(t, state, data, on) {
  state.on = on;
  state.bot = data.slug ?? data.name ?? "";
  state.now = data.now ?? Date.now();
  const tone = K.tones(t);
  const all = (data.rows ?? []).filter((r) => !state.hidden.has(r.chat));
  const found = state.found;
  const body = [];
  // Past MOST rows the next ones take their place, from the top.
  const turn = (from, shown, cx) => { state.from = from; state.shown = shown; state.dialog.scroll.scroll_to_item(0); keep(state); cx.notify(); };
  const newer = () => { if (state.from) body.push(K.button("chats-newer", "Show newer", t, (cx) => turn(Math.max(0, state.from - MOST), Math.min(state.from, MOST), cx), { kind: "ghost", size: "sm" })); };
  const more = (total, read, cx) => {
    const end = state.from + state.shown;
    read?.(end, cx);
    if (state.shown + PAGE > MOST) return turn(end, PAGE, cx);
    state.shown += PAGE;
    if (end + PAGE >= total) keep(state); // the button goes
    cx.notify();
  };
  if (state.error) body.push(K.errorBanner("chats-failed", t, state.error, { dismiss: (cx) => { state.error = ""; cx.notify(); } }));
  if (data.rows == null) body.push(data.error ? K.errorState("chats-unread", t, data.error, on.retry) : K.loadingState(t, { rows: Math.min(PAGE, Math.max(5, data.count ?? 0)), height: K.HEIGHT.row2 }));
  else if (found) {
    const byId = new Map(all.map((r) => [r.chat, r])), hits = found.rows.filter((r) => byId.has(r.chat));
    // Names first, all known at once; then what was said, the newest chats first, as they are read. So
    // what comes later is only ever added below.
    const named = hits.filter((r) => r.ranges?.length), spoken = hits.filter((r) => r.hits?.length).sort((x, y) => (y.at ?? 0) - (x.at ?? 0));
    const entries = [...named.map((hit) => ({ hit, named: true })), ...spoken.map((hit) => ({ hit }))];
    if (found.error) body.push(K.errorState("chats-search-failed", t, found.error, (cx) => chatsSearch(state, state.text, cx)));
    else if (!entries.length) {
      const all_ = !found.stopped && !found.partial && !(found.searched < found.total);
      body.push(found.searching ? K.loadingState(t, { rows: 3, height: K.HEIGHT.row2, id: "chats-searching" })
        : K.emptyState(t, { id: "chats-none", icon: "search", title: all_ ? "Nothing found" : found.stopped ? "Nothing found so far" : "Nothing found in the chats that could be read",
          body: "Titles and what was said are searched, not what tools printed." }));
    }
    newer();
    entries.slice(state.from, state.from + state.shown).forEach(({ hit, named: byName }, at) => {
      const row = byId.get(hit.chat), i = state.from + at;
      if (byName) return body.push(...chatRows(t, state, row, data, { ranges: hit.ranges, hits: [] }));
      if (named.length && i === named.length) body.push(sub(t, "In messages"));
      if (!hit.ranges?.length) return body.push(...chatRows(t, state, row, data, hit));
      // Its own row is above, by its name: here only a line that says whose words these are.
      body.push(K.listRow(`chat-also-${row.chat}`, t, {
        dense: true, leading: ic("message-square", K.ICON.sm, tone.sub), title: String(row.title).normalize(),
        meta: row.at ? past(row.at, state.now) : "", onPress: (cx) => state.on.open(row.chat, null, cx),
      }), ...hitRows(t, state, row, hit.hits, { fork: data.claude !== false && Boolean(row.session) }));
    });
    const left = entries.length - state.from - state.shown;
    if (left > 0) body.push(K.button("chats-more", `Show more (${left} left)`, t, (cx) => more(entries.length, null, cx), { kind: "ghost", size: "sm" }));
  } else if (!all.length) body.push(K.emptyState(t, { id: "chats-empty", icon: "message-square", title: "No chats yet" }));
  else {
    newer();
    for (const row of all.slice(state.from, state.from + state.shown)) body.push(...chatRows(t, state, row, data, null));
    const left = all.length - state.from - state.shown;
    if (left > 0) body.push(K.button("chats-more", `Show more (${left} left)`, t, (cx) => more(all.length, (end) => on.more?.(all.slice(end, end + PAGE), cx), cx), { kind: "ghost", size: "sm" }));
  }

  // Esc leaves one step at a time.
  const escape = (cx) => {
    if (state.renaming) return stopName(state, cx);
    else if (state.exporting) { state.exporting = null; keep(state); }
    else if (state.forking || state.acts) { state.forking = state.acts = null; keep(state); }
    else if (stopSearch(state)) return cx.notify();
    else if (state.text) { state.search.set_value(""); return chatsSearch(state, "", cx); }
    else { K.closeToast(state.toast, cx); return on.close(cx); }
    cx.notify();
  };
  const says = progress(found);
  // As high as its rows; held while searching; all the room for the messages a fork starts from.
  const cap = K.bodyRoom(CHROME), held = found && Math.min(cap, Math.max(FLOOR, state.held));
  const fit = state.forking ? cap : held || cap, floor = state.forking ? cap : held || FLOOR;
  const frame = K.dialogFrame("chats", t, {
    fit, floor,
    onEscape: escape,
    state: state.dialog, title: data.name ? `${data.name}'s chats` : "Chats", body,
    top: v_flex().w_full().min_w(0).gap(K.SPACE.xs)
      .child(K.textField("chats-search", state.search, t, { icon: "search", focused: state.focused === "search", label: "Search chats" }))
      // Its line is there before it says anything, so the list doesn't move.
      .child(div().h(16).w_full().min_w(0).text_size(K.TEXT.xs).text_color(tone.sub).child(says || " ")),
    lead: undoLines("chats", t, state.undo, data.deleted, { restore: (entry, cx) => state.on.restore(entry, cx), failed: (text) => { state.error = text; }, keep: () => keep(state) }),
    onClose: (cx) => { stopSearch(state); K.closeToast(state.toast, cx); on.close(cx); },
  });
  return v_flex().id("chats-view").w_full().min_h(0).max_h_full().key_context("BotsChats").track_focus(state.root)
    .on_key_up((e, cx) => { if (e.key === "tab" && state.root.is_focused()) { state.dialog.start.focus(); window.focus_next(); cx.notify(); } })
    .on_action(ESCAPE, (_a, cx) => escape(cx))
    .child(v_flex().flex_shrink_1().min_h(0).w_full().child(frame))
    .children(K.toastRow(t, state.toast));
}

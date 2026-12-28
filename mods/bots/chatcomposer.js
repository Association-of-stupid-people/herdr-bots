// The message box with what goes with it: a draft kept per chat (drafts.js), attachments, and the
// "@" and "/" menus above it (menus.js). The view gives it its textarea and says what to do with a
// message; keys, drops and long pastes are handled here.
//
// Each chat has one box here for as long as the composer lives, and everything is bound to it when it
// happens: a file still being copied belongs to the chat it was dropped on, a message being sent to
// the chat it was sent from, and what didn't go comes back there, in the order it was sent. What the
// box of a chat holds, and what is on its way from it, is on disk until it is known to have gone.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { readTextFile, appHome, settings } from "herdr";
import { exec, powershell, IS_WINDOWS } from "./win.js";
import * as K from "./kit.js";
import { ic } from "./ui.js";
import { middle, small } from "./chatparts.js";
import { attachments, chipScroll } from "./chatextras.js";
import { createDrafts, attach, keepPaste, discard, unthumb, thumbName, compose, goneAt, draftPath, readSent, changeSent, keepThumb, LIMITS, PAUSE } from "./drafts.js";
import * as S from "./store.js";
import { createFileIndex } from "./fileindex.js";
import { triggerOf, apply, slashEntries, slashMatches, mentions, latest } from "./menus.js";

/** How many entries of a menu are in view. */
export const ROWS = 8;
const KEYS = ["up", "down", "tab", "enter", "escape"];
const ACTION = "bots-menu::";
// Herdr draws only pictures under its own folder, so an attached one gets a small copy there, made to
// fit SIDE pixels. No tool to shrink it with: no picture, only its name. It goes with its attachment;
// what a crash left behind goes after two days, and no more than 40 are ever kept.
const SIDE = 320, MOST_THUMB = 600000;
const SHRINK_WINDOWS = `Add-Type -AssemblyName System.Drawing
$in = [System.Drawing.Image]::FromFile($args[0])
try {
  $s = [Math]::Min(1.0, ${SIDE}.0 / [Math]::Max($in.Width, $in.Height))
  $out = New-Object System.Drawing.Bitmap -ArgumentList ([Math]::Max(1, [int]($in.Width * $s))), ([Math]::Max(1, [int]($in.Height * $s)))
  $g = [System.Drawing.Graphics]::FromImage($out)
  $g.DrawImage($in, 0, 0, $out.Width, $out.Height)
  $out.Save($args[1], [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $out.Dispose()
} finally { $in.Dispose() }`;
const SHRINK = `if command -v sips >/dev/null 2>&1; then sips -Z ${SIDE} -s format png "$1" --out "$2" >/dev/null 2>&1
elif command -v magick >/dev/null 2>&1; then magick "$1[0]" -resize "${SIDE}x${SIDE}>" "png:$2"
elif command -v convert >/dev/null 2>&1; then convert "$1[0]" -resize "${SIDE}x${SIDE}>" "png:$2"
else exit 3; fi`;
const PRUNE = 'd=$1/bot-thumbs; [ -d "$d" ] || exit 0; find "$d" -maxdepth 1 -type f -name "thumb-*" -mtime +1 -delete 2>/dev/null; ls -t "$d" | grep "^thumb-" | tail -n +41 | while read -r f; do rm -f -- "$d/$f"; done; true';
let bound = false;

// What one sending of a box takes with it, and what is added since starts anew.
const newSheet = () => ({ attachments: [], work: Promise.resolve(), busy: 0, errors: [], lost: [] });
const NONE = newSheet();

/**
 * Make it in init(). `area`: the view's TextareaState (its "submit" and "paste_other" stay the
 * view's). `sources()`: { agent, bots, items, chats, folders } of the chat on screen, for the menus.
 * `same()`: true when what the view draws of the typed words (is Send ready) hasn't changed, so that
 * plain typing draws nothing.
 */
export function composerState(cx, { area, sources, same, said = () => [], drafts = createDrafts(), index = createFileIndex() }) {
  // Only while a menu is open does the box wear the context these are bound to: else its own keys work.
  if (!bound) { bound = true; cx.bind_keys(KEYS.map((k) => ({ keystroke: k, action: `${ACTION}${k}`, context: "BotsTypeahead > Input" }))); }
  const state = { area, sources, same, said, drafts, index, boxes: new Map(), box: null, key: null, value: "", focused: false, seq: 0, order: new WeakMap(),
    menu: null, closed: null, asked: 0, preview: null, text: null, thumbs: new Map(), thumbing: Promise.resolve(), swept: false, sent: new Map(), files: new Map(), scroll: chipScroll(), width: 0,
    // What is on screen: the attachments waiting in the box, what to say there, whether it is still read.
    get draft() { return this.box?.sheet ?? NONE; },
    get note() { return this.box?.note ?? ""; },
    get loading() { return Boolean(this.box) && !this.box.loaded; } };
  state.entries = latest((trigger) => entriesFor(state, trigger));
  area.on("change", (_e, cx) => changed(state, cx));
  area.on("focus", (_e, cx) => { state.focused = true; cx.notify(); });
  // No close hook is there to write at the end: leaving the box writes.
  area.on("blur", (_e, cx) => { state.focused = false; state.drafts.flush({ all: true }); cx.notify(); });
  return state;
}

const later = (state, cx) => cx.timer.after(PAUSE + 50, () => state.drafts.flush());
const lines = (...parts) => parts.filter((t) => t && t.trim()).join("\n");

// Puts words in the box as the script's own doing: not typing.
function put(state, text, caret = text.length) {
  state.value = text;
  state.area.set_value(text);
  state.area.set_selected_range({ start: caret, end: caret });
}
const show = (state, box) => { if (state.box === box && state.value !== box.text) put(state, box.text); };

// Its chat was removed, by any copy, since the box was made.
const gone = (box) => goneAt(box.id) >= box.made;
const MAYBE = "This may already have been sent: look in the chat before sending it again.";

// The disk has what the box holds and what is on its way from it: nothing is off it until it has gone.
function persist(state, box, cx) {
  if (!box.loaded || state.boxes.get(box.id) !== box || gone(box)) return;
  const going = [...box.going];
  state.drafts.set(box.b, box.chat, { text: going.length ? lines(...going.map((m) => m.text), box.text) : box.text, unsure: going.length > 0,
    attachments: [...going.flatMap((m) => m.sheet.attachments), ...box.sheet.attachments] });
  later(state, cx);
}

// The box of a chat: made, and read from disk, the first time it is asked for.
function boxOf(state, b, chat, cx) {
  const id = `${b.slug}/${chat}`;
  let box = state.boxes.get(id);
  if (box && !gone(box)) { box.b = b; return box; }
  state.boxes.set(id, (box = { id, b, chat, made: Date.now(), text: "", sheet: newSheet(), going: new Set(), back: [], note: "", loaded: false }));
  let read;
  box.ready = new Promise((done) => { read = done; });
  cx.spawn(async (cx) => {
    let had = { text: "", attachments: [] };
    try { had = await state.drafts.load(b, chat); } catch {}
    // What was typed or dropped while it was read stays, after what was there.
    const typed = box.text || box.sheet.attachments.length;
    box.text = had.text && box.text ? `${had.text}\n${box.text}` : box.text || had.text;
    box.sheet.attachments.unshift(...had.attachments);
    box.loaded = true;
    if (had.unsure) box.note = MAYBE;
    show(state, box);
    if (typed) persist(state, box, cx);
    read();
    thumbnails(state, cx);
    cx.notify();
  });
  loadSent(state, box, cx);
  return box;
}

// A box seen before is read again, in case another window wrote in that chat since; not over anything newer.
function refresh(state, box, cx) {
  loadSent(state, box, cx);
  const { sheet, text } = box, count = sheet.attachments.length;
  cx.spawn(async (cx) => {
    let had;
    try { had = await state.drafts.load(box.b, box.chat); } catch { return; }
    if (box.sheet !== sheet || box.going.size || sheet.busy || box.text !== text || sheet.attachments.length !== count) return;
    if (had.text === text && had.attachments.map((a) => a.id).join() === sheet.attachments.map((a) => a.id).join()) return;
    box.text = had.text;
    sheet.attachments.splice(0, count, ...had.attachments);
    show(state, box);
    thumbnails(state, cx);
    cx.notify();
  });
}

/** The chat on screen changed: what was typed in the last one is written, and this one's box comes back. */
export function openDraft(state, b, chat, cx) {
  // A bot not listed yet has no box: nothing goes to the one shown before, and what is typed
  // meanwhile is for the one that comes.
  if (!b) {
    if (!state.box) return;
    state.drafts.flush({ all: true });
    state.box = state.key = null;
    Object.assign(state, { menu: null, closed: null, preview: null, text: null, asked: state.asked + 1 });
    put(state, "");
    cx.notify();
    return;
  }
  if (state.box && state.box.id === `${b.slug}/${chat}` && !gone(state.box)) { state.box.b = state.key.b = b; return; }
  const typed = state.box ? "" : state.value;
  state.drafts.flush({ all: true });
  if (!state.swept) { state.swept = true; cx.spawn(async () => { await exec("sh", ["-c", PRUNE, "sh", appHome()]); }); }
  const had = state.boxes.get(`${b.slug}/${chat}`), box = boxOf(state, b, chat, cx);
  state.box = box;
  state.key = { b, chat };
  Object.assign(state, { menu: null, closed: null, preview: null, text: null, asked: state.asked + 1 });
  if (typed) { box.text = lines(box.text, typed); persist(state, box, cx); }
  put(state, box.text);
  if (had?.loaded && !box.going.size && !box.sheet.busy) refresh(state, box, cx);
  thumbnails(state, cx);
  cx.notify();
}

// What one change of the box put in: the part between what both ends share.
function inserted(before, after) {
  let start = 0, end = 0;
  while (start < before.length && before[start] === after[start]) start++;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return { start, text: after.slice(start, after.length - end), rest: after.slice(0, start) + after.slice(after.length - end) };
}

/** The view's own change to the shown box (a name put in, a reply begun): kept as if typed. */
export function rewrite(state, text, cx) {
  const box = state.box;
  if (!box) return;
  box.note = "";
  put(state, text);
  box.text = text;
  persist(state, box, cx);
  state.area.focus();
  cx.notify();
}

function changed(state, cx) {
  let value = state.area.value();
  if (value === state.value) return;
  const box = state.box, was = inserted(state.value, value), shown = Boolean(state.menu || box?.note);
  state.value = value;
  if (box) {
    box.note = "";
    // A paste too long to be typed to the agent goes as a file.
    if (was.text.length > LIMITS.paste) {
      put(state, was.rest, was.start);
      value = was.rest;
      addPaste(state, box, was.text, cx);
    }
    box.text = value;
    persist(state, box, cx);
  }
  suggest(state, cx);
  if (shown || state.menu || !state.same?.()) cx.notify();
}

// ---- attachments ----

// Work on the sheet of a box, one thing after another, so that chips come in the order given. A send
// waits for what was begun before it.
function job(state, box, cx, work) {
  const sheet = box.sheet;
  sheet.busy++;
  const done = sheet.work.then(async () => {
    try { await work(sheet); }
    catch (e) { const why = String(e?.message ?? e); sheet.errors.push(why); box.note = why; }
  });
  sheet.work = done;
  cx.spawn(async (cx) => {
    await done;
    sheet.busy--;
    // What was copied for a chat that has gone meanwhile is not left behind.
    if (gone(box)) for (const a of sheet.attachments.splice(0)) await discard(box.b, a).catch(() => {});
    persist(state, box, cx);
    thumbnails(state, cx);
    cx.notify();
  });
  cx.notify();
}

const addPaste = (state, box, text, cx) => job(state, box, cx, async (sheet) => {
  try { await keepPaste(box.b, text, { draft: sheet }); }
  catch (e) {
    // The words are not lost: back in the box, or with the message that was to take them.
    if (box.sheet === sheet) { box.text = lines(box.text, text); show(state, box); }
    else sheet.lost.push(text);
    throw e;
  }
});

/**
 * Files or folders dropped, picked or pasted, on the chat on screen NOW. `source`: their paths, or an
 * async function that resolves to them (a clipboard read): a Send pressed meanwhile waits for them.
 */
export function addFiles(state, source, cx) {
  const box = state.box;
  if (!box) return;
  box.note = "";
  job(state, box, cx, async (sheet) => {
    const paths = typeof source === "function" ? await source() : source, wrong = new Set();
    for (const path of paths ?? []) {
      try { await attach(box.b, path, { draft: sheet }); }
      catch (e) { wrong.add(String(e?.message ?? e)); }
    }
    if (wrong.size) throw new Error([...wrong].join(" "));
  });
}

const waits = (state, id) => [...state.boxes.values()].some((box) => [box.sheet, ...[...box.going].map((m) => m.sheet)].some((s) => s.attachments.some((a) => a.id === id)));
async function shrink(from, to) {
  await exec("mkdir", ["-p", to.replace(/\/[^/]*$/, "")]);
  const r = IS_WINDOWS ? await powershell("thumb", SHRINK_WINDOWS, [from, to]) : await exec("sh", ["-c", SHRINK, "sh", from, to]);
  if (r.code !== 0) return false;
  const size = await exec("sh", ["-c", 'wc -c < "$1"', "sh", to]);
  if (Number(size.stdout) > 0 && Number(size.stdout) <= MOST_THUMB) return true;
  await exec("rm", ["-f", to]);
  return false;
}

/** Makes the small pictures of the images in the box, one after another, once each. */
export function thumbnails(state, cx) {
  for (const a of state.draft.attachments) {
    if (a.kind !== "image" || state.thumbs.has(a.id)) continue;
    state.thumbs.set(a.id, null);
    const b = state.box.b, path = thumbName(b, a);
    state.thumbing = state.thumbing.then(async () => {
      try {
        if (!waits(state, a.id) || !(await shrink(a.path, `${appHome().replace(/\\/g, "/")}/${path}`))) return;
        // Taken off or sent while it was made: it doesn't stay behind.
        if (waits(state, a.id)) { state.thumbs.set(a.id, path); await exec("sh", ["-c", PRUNE, "sh", appHome()]); }
        else await unthumb(b, a);
      } catch {}
    });
    cx.spawn(async (cx) => { await state.thumbing; cx.notify(); });
  }
}

// ---- what was sent with files ----

/** What the messages of a chat were sent with, and what is known of those files (path → { gone, thumb }). */
export const sentOf = (state, b, chat) => ({ list: state.sent.get(`${b.slug}/${chat}`) ?? [], files: state.files });

// (A note that can't be written costs the message its chips, not its going.)
async function keepSent(state, box, change) {
  try { state.sent.set(box.id, await changeSent(box.b, box.chat, change)); } catch {}
}

const LOOKS = 'for f in "$@"; do if [ -e "$f" ]; then echo 1; else echo 0; fi; done';
const LOOKED = 100, SHOWN = 30; // the pictures of the newest messages: no more are kept (PRUNE)
function loadSent(state, box, cx) {
  const { b, chat, id } = box;
  if (chat === "room") return;
  cx.spawn(async (cx) => {
    const list = await readSent(b, chat);
    state.sent.set(id, list); // (none any more: a chat begun again)
    if (!list.length) return;
    cx.notify();
    await look(state, box, cx, named(state, id));
  });
}

/** After a read of the chat: what its messages were sent with is looked at, what is new of it. */
export function lookSent(state, cx) {
  const box = state.box;
  if (!box) return;
  const files = named(state, box.id).filter((f) => !state.files.has(f.path));
  if (files.length) cx.spawn((cx) => look(state, box, cx, files));
}

// The files of the records that a message of the chat has. A record that fits none says nothing, and
// its paths are not so much as looked at: one someone wrote in could name another machine's share.
function named(state, id) {
  const list = state.sent.get(id);
  if (!list?.length) return [];
  const said = new Set(state.said().map((x) => x.text));
  // The newest ones: a command line has its limit.
  return [...new Map(list.filter((e) => said.has(e.text)).flatMap((e) => e.files).map((f) => [f.path, f])).values()].slice(-LOOKED);
}

async function look(state, box, cx, files) {
  if (!files.length) return;
  const { b } = box;
  for (const f of files) if (!state.files.has(f.path)) state.files.set(f.path, { gone: false, thumb: null });
  const app = appHome().replace(/\\/g, "/");
  const pictures = files.filter((f) => f.kind === "image").slice(-SHOWN);
  const r = await exec("sh", ["-c", LOOKS, "sh", ...files.map((f) => f.path), ...pictures.map((f) => `${app}/${thumbName(b, f)}`)]);
  const there = r.stdout.split("\n").map((x) => x.trim() === "1");
  if (r.code !== 0) return;
  files.forEach((f, n) => state.files.set(f.path, { gone: !there[n], thumb: state.files.get(f.path)?.thumb ?? null }));
  cx.notify();
  for (const [n, f] of pictures.entries()) {
    const known = state.files.get(f.path), to = thumbName(b, f);
    if (known.gone) continue;
    try { if (there[files.length + n] || (await shrink(f.path, `${app}/${to}`))) { known.thumb = to; cx.notify(); } } catch {}
  }
}

function remove(state, a, cx) {
  const box = state.box;
  box.sheet.attachments.splice(box.sheet.attachments.indexOf(a), 1);
  box.note = "";
  if (state.preview === a.id) state.preview = null;
  state.thumbs.delete(a.id);
  persist(state, box, cx);
  cx.spawn(async (cx) => {
    try { await discard(box.b, a); }
    catch (e) { box.note = String(e?.message ?? e); cx.notify(); }
  });
  // The chip that had the keyboard is gone: the box takes it.
  state.area.focus();
  cx.notify();
}

function preview(state, id, cx) {
  state.preview = id;
  state.text = null;
  const a = state.draft.attachments.find((x) => x.id === id);
  if (a?.kind === "paste") cx.spawn(async (cx) => {
    let text = null;
    try { text = await readTextFile(a.path); } catch {}
    if (state.preview !== id) return;
    state.text = text ?? "It can't be read any more.";
    cx.notify();
  });
  cx.notify();
}

// ---- sending ----

/** What would be sent now; "" when there is nothing. */
export const message = (state) => compose({ text: state.area.value(), attachments: state.draft.attachments });

/**
 * Sends (or queues) what the box holds, to the chat it is in now: `deliver(text, { b, chat })`
 * resolves once it has gone, and throws when it did not. It waits for files still being copied, and
 * for what was sent from this box before it, so that messages go in the order they were sent. The
 * box is empty at once; when nothing went, the words and attachments come back to that chat.
 */
export function submit(state, cx, deliver) {
  // (`stopped` throws once Stop was pressed: `deliver` asks again right before the words leave.)
  const box = state.box;
  if (!box?.loaded) return false;
  const words = state.area.value().replace(/\s+$/, ""), sheet = box.sheet;
  if (!words.trim() && !sheet.attachments.length && !sheet.busy) return false;
  // Held: it can't go yet, which is said above the box.
  const mine = { seq: ++state.seq, at: Date.now(), text: words, sheet, seen: sheet.errors.length, held: sheet.busy || box.going.size > 0 };
  box.going.add(mine);
  const before = box.sending;
  let over;
  box.sending = new Promise((done) => { over = done; });
  Object.assign(box, { sheet: newSheet(), text: "", note: "", back: [] });
  put(state, "");
  Object.assign(state, { menu: null, preview: null, text: null, asked: state.asked + 1 });
  persist(state, box, cx);
  // Now, not after the pause that typing gets: a crash while it is on its way loses nothing.
  state.drafts.flush({ all: true });
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      await sheet.work;
      if (sheet.errors.length > mine.seen) throw new Error(`${sheet.errors.slice(mine.seen).join(" ")} Nothing was sent.`);
      const text = compose({ text: mine.text, attachments: sheet.attachments });
      await before; // (it went, or came back to the box)
      const stopped = async () => {
        if (mine.stopped || Number(await readTextFile(stopPath(box.b, box.chat))) >= mine.at) throw new Error("Not sent: you pressed Stop.");
      };
      await stopped();
      mine.delivering = true;
      if (mine.held) cx.notify();
      // Noted before it goes, so that it is known the moment it is read back.
      const note = box.chat !== "room" && sheet.attachments.length ? { at: Date.now(), text, words: mine.text.trim(), files: sheet.attachments.map(({ id, kind, path, name, size }) => ({ id, kind, path, name, size })) } : null;
      if (note) await keepSent(state, box, (list) => [...list, note]);
      // (With this task's context: the pressed one's ended with the press.)
      try { if (text) await deliver(text, { b: box.b, chat: box.chat }, cx, stopped); }
      catch (e) { if (note) await keepSent(state, box, (list) => list.filter((x) => x.at !== note.at || x.text !== note.text)); throw e; }
      box.going.delete(mine);
      // Off the draft in the same step: a switch back to this chat reads the draft again.
      persist(state, box, cx);
      // (The message on screen shows its pictures: their small copies stay, until the chat goes.)
      for (const a of sheet.attachments) { state.thumbs.delete(a.id); await (note && a.kind === "image" ? keepThumb : unthumb)(box.b, a).catch(() => {}); }
      if (note) loadSent(state, box, cx);
    } catch (e) {
      box.going.delete(mine);
      comeBack(state, box, mine.seq, lines(mine.text, ...sheet.lost), sheet.attachments);
      box.note = String(e?.message ?? e);
    } finally { over(); }
    persist(state, box, cx);
    await state.drafts.flush({ all: true });
    thumbnails(state, cx);
    cx.notify();
  });
  return true;
}

// When Stop was last pressed for a box, in any window: each has boxes of its own, the disk is one.
const stopPath = (b, chat) => draftPath(b, chat).replace(/draft-([^/]*)\.json$/, "stop-$1");

/**
 * Stop: what still waits to be sent to that chat (for its files, or for the one before) isn't. At once
 * for the boxes here; resolves once the other windows can tell.
 */
export async function holdWaiting(state, b, chat) {
  for (const mine of state.boxes.get(`${b.slug}/${chat}`)?.going ?? []) mine.stopped = true;
  const path = stopPath(b, chat), now = String(Date.now());
  try { await S.put(path, now); }
  catch { await exec("mkdir", ["-p", path.replace(/\/[^/]*$/, "")]); await S.put(path, now); }
}

// A message that didn't go is back in its box, before what was typed since; several, in the order sent.
function comeBack(state, box, seq, text, attachments) {
  const head = lines(...box.back.map((m) => m.text));
  let rest = box.text;
  if (head && (rest === head || rest.startsWith(`${head}\n`))) rest = rest.slice(head.length + 1);
  else box.back = []; // the returned words were changed: they are the person's own now
  if (text.trim()) box.back.push({ seq, text });
  box.back.sort((x, y) => x.seq - y.seq);
  box.text = lines(...box.back.map((m) => m.text), rest);
  for (const a of attachments) state.order.set(a, seq);
  const list = box.sheet.attachments, have = new Set(list.map((a) => a.id));
  list.push(...attachments.filter((a) => !have.has(a.id)));
  list.sort((x, y) => (state.order.get(x) ?? Infinity) - (state.order.get(y) ?? Infinity) || 0);
  show(state, box);
}

// What the view's own code does to a box (not typing), on screen or not.
function write(state, b, chat, cx, change) {
  const box = boxOf(state, b, chat, cx);
  cx.spawn(async (cx) => {
    await box.ready;
    change(box);
    persist(state, box, cx);
    await state.drafts.flush({ all: true });
    cx.notify();
  });
}
/** Words that did not go (and their attachments, if any) return to the chat they were meant for. */
export function giveBack(state, b, chat, text, cx, { attachments = [] } = {}) {
  const seq = ++state.seq;
  write(state, b, chat, cx, (box) => comeBack(state, box, seq, String(text ?? ""), attachments));
}
/** Adds a line to a chat's box: after what is there, or (`first`) before it. Not added twice. */
export function addText(state, b, chat, text, cx, { first = false } = {}) {
  write(state, b, chat, cx, (box) => {
    if (!text || box.text === text) return;
    box.text = first ? lines(text, box.text) : lines(box.text, text);
    show(state, box);
  });
}
/** The chat is gone for good: its box, its draft, the copies made for it and their pictures. */
export async function forget(state, b, chat) {
  const id = `${b.slug}/${chat}`, box = state.boxes.get(id);
  state.boxes.delete(id);
  if (box && state.box === box) { state.box = null; state.key = null; put(state, ""); }
  for (const a of box?.sheet.attachments ?? []) await discard(b, a);
  await state.drafts.drop(b, chat);
}

// ---- the menus ----

async function entriesFor(state, trigger) {
  const { b, chat } = state.key, from = state.sources?.() ?? {};
  if (trigger.kind !== "mention") return { entries: slashMatches(await slashEntries(b, from.agent), trigger) };
  const found = await state.index.search(from.folders ?? [b.home], trigger.query);
  return { entries: mentions(trigger, { b, bots: from.bots, items: from.items, chats: from.chats, chat, files: found.entries, limit: 30 }), loading: found.loading };
}

function suggest(state, cx) {
  const caret = state.area.selected_range().start, trigger = state.key ? triggerOf(state.value.slice(0, caret)) : null;
  state.asked++;
  // (A room's box has no commands: `sources` says so.)
  if (!trigger || (trigger.kind === "command" && state.sources?.().commands === false)) { state.menu = null; state.closed = null; return; }
  if (state.closed === `${trigger.kind}:${trigger.start}`) return;
  state.menu ??= { at: 0, entries: [], loading: true };
  state.menu.trigger = trigger;
  const asked = state.asked, key = state.key;
  cx.spawn(async (cx) => {
    let got = null;
    try { got = await state.entries(trigger); } catch { got = { entries: [] }; }
    if (!got || asked !== state.asked || state.key !== key || !state.menu) return;
    // What the arrows lit stays lit. Else the best match: not what headed the longer list before.
    const same = state.menu.moved ? state.menu.entries[state.menu.at]?.insert : null;
    Object.assign(state.menu, { entries: got.entries, loading: Boolean(got.loading) });
    state.menu.at = Math.max(0, got.entries.findIndex((x) => x.insert === same));
    cx.notify();
    // The files are still being listed: ask again shortly.
    if (got.loading) cx.timer.after(400, (cx) => { if (asked === state.asked && state.menu) suggest(state, cx); });
  });
}

function pick(state, entry, cx) {
  const menu = state.menu;
  if (!menu || !entry) return;
  // The caret may have left the word the menu is for (moving it draws nothing): then nothing is replaced.
  const value = state.area.value(), caret = state.area.selected_range().start, now = triggerOf(value.slice(0, caret));
  if (!now || now.kind !== menu.trigger.kind || now.start !== menu.trigger.start) { state.menu = null; state.asked++; cx.notify(); return; }
  const done = apply(value, menu.trigger, entry, caret);
  put(state, done.text, done.caret);
  state.menu = null;
  state.asked++;
  if (state.box) { state.box.text = done.text; persist(state, state.box, cx); }
  state.area.focus();
  cx.notify();
}

/** A key the open menu takes: "up", "down", "tab", "enter", "escape". */
export function menuKey(state, key, cx) {
  const menu = state.menu;
  if (!menu) return;
  const n = menu.entries.length;
  if (key === "escape") { state.closed = `${menu.trigger.kind}:${menu.trigger.start}`; state.menu = null; }
  // Still looking: the key waits with the menu, so that Enter sends no half-typed message.
  else if (!n) return;
  else if (key === "up" || key === "down") { menu.at = (menu.at + (key === "up" ? n - 1 : 1)) % n; menu.moved = true; }
  else return pick(state, menu.entries[menu.at], cx);
  cx.notify();
}

const ICONS = { command: "terminal", skill: "sparkles", bot: "user-round", item: "list-todo", chat: "message-square", file: "file-text", folder: "folder" };

// The entries above the box: a window of them around the lit one, so nothing scrolls under the keys.
function typeahead(t, state) {
  const menu = state.menu;
  if (!menu) return null;
  const tone = K.tones(t), n = menu.entries.length;
  // The letters a row has room for: the name first, what it is or where with the rest (never under a third).
  const letters = Math.max(24, Math.floor(((state.width || 360) - 64) / 6.6));
  const cut = (entry) => {
    const detail = entry.screen ? `${entry.detail} · opens in the terminal` : String(entry.detail ?? "");
    const label = middle(entry.label, letters - Math.min(detail.length, Math.floor(letters / 3)));
    return [label, middle(detail, Math.max(10, letters - label.length))];
  };
  const from = Math.max(0, Math.min(menu.at - Math.floor(ROWS / 2), n - ROWS));
  const row = (entry, i) => h_flex().id(`menu-${i}`).w_full().h(28).flex_none().px(K.SPACE.sm).gap(K.SPACE.sm).items_center().rounded(K.RADIUS.sm)
    .bg(menu.at === i ? t.selected : "#00000000").role("menu_item").aria_selected(menu.at === i).accessibility_label(`${entry.label}, ${entry.detail}`).cursor_pointer()
    .on_hover((inside, cx) => { if (inside && menu.at !== i) { menu.at = i; cx.notify(); } })
    .on_click((_e, cx) => pick(state, entry, cx))
    .tooltip(`${entry.label}${entry.detail ? ` · ${entry.detail}` : ""}`)
    .child(ic(ICONS[entry.kind] ?? "file-text", K.ICON.md, tone.sub))
    .child(div().flex_none().text_size(K.TEXT.sm).child(cut(entry)[0]))
    .child(K.cut(div()).flex_1().text_size(K.TEXT.xs).text_color(tone.sub).child(cut(entry)[1]));
  const foot = menu.loading ? "Still looking through the files…" : n ? `${n} ${n === 1 ? "match" : "matches"} · ↑↓ then Enter · Esc closes` : "Nothing matches.";
  return v_flex().id("typeahead").w_full().min_w(0).flex_none().p(K.SPACE.xs).rounded(K.RADIUS.lg).border_1().border_color(t.border).bg(t.popover)
    .role("menu").accessibility_label(menu.trigger.kind === "mention" ? "Mention" : "Commands")
    .children(menu.entries.slice(from, from + ROWS).map((entry, i) => row(entry, from + i)))
    .child(div().px(K.SPACE.sm).child(small(t, foot)));
}

/**
 * The menus, the attachments and the box. opts: { left, right (the toolbar's ends), glow, label,
 * high (what the attachments may take: `shares`) }. The view calls `submit` from its textarea's
 * "submit" and its Send.
 */
export function composerView(t, state, { left = [], right = [], glow = false, label = "Message", high } = {}) {
  const tone = K.tones(t), open = Boolean(state.menu?.entries.length || state.menu?.loading), adding = state.draft.busy;
  let box = v_flex().id("composer-box").w_full().min_w(0).flex_none()
    .when(open, (x) => x.key_context("BotsTypeahead"))
    // Files dropped on the box are attached to the message.
    .on_drop((e, cx) => addFiles(state, e.paths, cx))
    .child(K.composer("composer", state.area, t, { focused: state.focused, glow, label, toolbar: [...left, div().flex_1(), ...right] }));
  for (const key of KEYS) box = box.on_action(`${ACTION}${key}`, (_a, cx) => menuKey(state, key, cx));
  const chips = attachments(t, state.draft.attachments, { preview: state.preview, text: state.text, note: state.note || (adding ? "Adding…" : ""), quiet: !state.note, thumbs: state.thumbs, high, scroll: state.scroll, width: state.width }, {
    preview: (id, cx) => preview(state, id, cx), remove: (a, cx) => remove(state, a, cx),
  });
  const held = [...(state.box?.going ?? [])].filter((m) => m.held && !m.delivering).length;
  return v_flex().id("chat-composer").w_full().min_w(0).flex_none().gap(K.SPACE.xs)
    .on_size_change((size, cx) => {
      const width = Math.round(size.width / (settings().zoom || 1));
      if (width && width !== state.width) { state.width = width; cx?.notify?.(); }
    })
    .when(Boolean(state.menu), (x) => x.child(typeahead(t, state)))
    .when(Boolean(chips), (x) => x.child(chips))
    .when(held > 0, (x) => x.child(div().px(K.SPACE.sm).child(small(t, held > 1 ? `Sending ${held} messages, in order…` : "Sending…", tone.sub))))
    .child(box);
}

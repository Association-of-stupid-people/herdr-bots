// What is typed in the message box of each chat and not sent yet, kept on disk, with what is
// attached to it. No drawing here.
//
// <state dir>/draft-<chat>.json: { text, attachments: [{ id, kind, path, name, size, stored }] }
// One file a chat, and a copy of the mod writes only the chats it typed in, so two windows don't
// undo each other's (in one chat, the last to type wins).
//
// An attachment is a path named in the message. An image, and a long paste, is kept as a copy in the
// bot's attachments folder, where only this module puts files; anything else is referred to where it
// is. "stored" marks such a copy, and only those are ever deleted: when taken off, or with a draft
// that was never sent.

import { exec } from "./win.js";
import { readTextFile, writeTextFile, appHome, shared, setShared } from "herdr";
import * as S from "./store.js";
import { uuid } from "./bot.js";

// (`paste`: Windows can't type more than about 32,000 characters into a terminal, and the header, the
// context and the quotes of a message take their share.)
export const LIMITS = { text: 200000, paste: 24000, attachments: 10, image: 10 * 1024 * 1024, file: 100 * 1024 * 1024 };
/** How long after the last key a draft is written. */
export const PAUSE = 700;

// What an image begins with, whatever it is named. ("BM" begins ordinary text too: a bitmap must say so.)
const IMAGES = { png: /^89504e470d0a1a0a/, jpg: /^ffd8ff/, gif: /^47494638/, webp: /^52494646.{8}57454250/, bmp: /^424d/ };
// The names this module gives its copies.
const OWN = /^(image|pasted-text)-\d+-\d+-[0-9a-f]{8}(-[\p{L}\p{M}\p{N} _.()-]+)?\.(png|jpg|gif|webp|bmp|txt)$/u;

const slashes = (p) => String(p ?? "").replace(/\\/g, "/");
const nameOf = (p) => slashes(p).replace(/\/+$/, "").split("/").pop();
const safe = (chat) => String(chat).replace(/[^\w.-]/g, "_");
export const draftPath = (b, chat) => `${S.stateDir(b)}/draft-${safe(chat)}.json`;
const empty = () => ({ text: "", attachments: [] });
export const isEmpty = (d) => !String(d?.text ?? "").trim() && !d?.attachments?.length;

// Chats removed for good, as "slug/chat" -> when, known to every copy: a box made before that
// writes nothing for them again.
const GONE = "bots.gone";
export const goneAt = (id) => shared(GONE)?.[id] ?? 0;
export function markGone(ids, now = Date.now()) {
  const kept = Object.entries(shared(GONE) ?? {}).filter(([, at]) => now - at < 86400000);
  setShared(GONE, Object.fromEntries([...kept, ...ids.map((id) => [id, now])]));
}

const clean = (d) => {
  const text = String(d?.text ?? "");
  // `unsure`: written while its words were being sent; left so, they may have gone.
  return { text: text.slice(0, LIMITS.text), ...(text.length > LIMITS.text ? { cut: true } : {}), ...(d?.unsure === true ? { unsure: true } : {}),
    attachments: (Array.isArray(d?.attachments) ? d.attachments : []).filter((a) => a && typeof a.path === "string").slice(0, 2 * LIMITS.attachments) };
};

// What was sent with files, beside the chat's draft: the message on screen shows them as the box did.
const sentPath = (b, chat) => `${S.stateDir(b)}/sent-${safe(chat)}.json`;
const SENT_KEPT = 200;
const FILE_LINE = /^\[(Image|Pasted text|File): (.+)\]$/;
// An id in the shape thumbnails are dropped by, from the file's path (FNV-1a, four times).
function idOf(path) {
  const part = (seed) => { let h = 0x811c9dc5 ^ seed; for (let i = 0; i < path.length; i++) h = Math.imul(h ^ path.charCodeAt(i), 16777619); return (h >>> 0).toString(16).padStart(8, "0"); };
  const x = part(1) + part(2) + part(3) + part(4);
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
// A record only says that the composer wrote this very message. The words and the files are read from
// the message itself, so that a record someone else wrote into can show nothing that was not sent.
function fromText(x) {
  const lines = x.text.split("\n"), files = [];
  let n = lines.length;
  for (let m; n > 0 && files.length < x.files.length && (m = FILE_LINE.exec(lines[n - 1])); n--) {
    const path = m[2], kind = m[1] === "Image" ? "image" : m[1] === "Pasted text" ? "paste" : x.files.some((f) => f?.path === path && f.kind === "folder") ? "folder" : "file";
    files.unshift({ id: idOf(path), kind, path, name: kind === "paste" ? "Pasted text" : calledAs(path) });
  }
  return { at: x.at, text: x.text, words: lines.slice(0, n).join("\n").trim(), files };
}
const sentOnly = (list) => (Array.isArray(list) ? list : []).filter((x) => x && typeof x.text === "string" && Array.isArray(x.files)).map(fromText).filter((x) => x.files.length);
export async function readSent(b, chat) {
  try { return sentOnly(JSON.parse((await readTextFile(sentPath(b, chat))) ?? "[]")); } catch { return []; }
}
/** `change(list)`: what the record of a chat is to hold. */
export async function changeSent(b, chat, change) {
  await exec("mkdir", ["-p", S.stateDir(b)]);
  return S.update(sentPath(b, chat), (now) => sentOnly(change(sentOnly(now))).slice(-SENT_KEPT));
}
/** A small picture made for the box, kept for the message that was sent with it. */
export async function keepThumb(b, a) {
  const to = `${slashes(appHome())}/${thumbName(b, { id: idOf(a.path) })}`;
  await exec("sh", ["-c", '[ -f "$1" ] && mv -f -- "$1" "$2"; true', "sh", `${slashes(appHome())}/${thumbName(b, a)}`, to]);
}

/**
 * Which of these messages of the owner's were sent with files: item id → its entry. Each entry is
 * one message's, the first with those very words from the time it was sent: typed words that look
 * the same later are words.
 */
export function matchSent(list, items) {
  const found = new Map(), left = [...(list ?? [])];
  for (const i of left.length ? items : []) {
    if (i.kind !== "user") continue;
    const n = left.findIndex((e) => e.text === i.text && !(i.at < e.at - 60000));
    if (n >= 0) found.set(i.id, left.splice(n, 1)[0]);
  }
  return found;
}

/** One per copy of the mod. */
export function createDrafts({ now = Date.now, pause = PAUSE } = {}) {
  const waiting = new Map(); // path -> { draft, at }: typed, not written yet
  let writing = Promise.resolve();

  // A file that could not be removed would bring its draft back: said, and tried again.
  async function remove(path) {
    const r = await exec("rm", ["-f", path]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't remove a draft.");
  }
  async function save(path, draft) {
    if (isEmpty(draft)) { await remove(path); return; }
    // (The folder is nearly always there, and a program to make sure takes longer than the write.)
    const text = JSON.stringify(draft);
    try { await S.put(path, text); }
    catch { await exec("mkdir", ["-p", path.replace(/\/[^/]*$/, "")]); await S.put(path, text); }
  }

  /** The draft of a chat: what waits to be written, else what is on disk. */
  async function load(b, chat) {
    const path = draftPath(b, chat), typed = waiting.get(path);
    if (typed) return { ...typed.draft, attachments: [...typed.draft.attachments] };
    try { return clean(JSON.parse((await readTextFile(path)) ?? "null")); } catch { return empty(); }
  }
  /** Keeps what the box holds now. It is written by a `flush` once typing has paused. */
  const set = (b, chat, draft) => { waiting.set(draftPath(b, chat), { draft: clean(draft), at: now(), b, id: `${b.slug}/${chat}` }); };
  /**
   * Writes the drafts that have rested (all of them with `all`: switching away, or closing). True
   * while some still wait, to be called again. A write that fails is tried at the next flush.
   */
  function flush({ all = false } = {}) {
    writing = writing.then(async () => {
      for (const [path, entry] of [...waiting]) {
        // Its chat was removed since: nothing is written, and the copies made for it go.
        const at = goneAt(entry.id);
        if (at && at >= entry.at) {
          waiting.delete(path);
          for (const a of entry.draft.attachments) await discard(entry.b, a).catch(() => {});
          continue;
        }
        if (!all && now() - entry.at < pause) continue;
        try {
          await save(path, entry.draft);
          if (waiting.get(path) === entry) waiting.delete(path); // nothing newer was typed meanwhile
        } catch {}
      }
      return waiting.size > 0;
    });
    return writing;
  }
  /**
   * The chat is gone for good: its draft goes, and the copies made for it. (What was sent has left the
   * draft: the composer keeps it.)
   */
  async function drop(b, chat) {
    const path = draftPath(b, chat), had = await load(b, chat);
    waiting.delete(path);
    await writing;
    await remove(path); // (its files go only once nothing names them)
    for (const f of (await readSent(b, chat)).flatMap((e) => e.files)) await unthumb(b, f);
    await remove(sentPath(b, chat));
    for (const a of had.attachments) await discard(b, a);
  }
  /** The chats of a bot that have a draft, by the file names' chat ids. */
  async function chats(b) {
    const r = await exec("sh", ["-c", 'ls "$1" 2>/dev/null; true', "sh", S.stateDir(b)]);
    return r.stdout.split("\n").map((n) => /^draft-(.+)\.json\r?$/.exec(n)?.[1]).filter(Boolean);
  }
  /** Removes drafts of chats the bot no longer has (a closed chat keeps its own: it can be opened again). */
  async function sweep(b) {
    // As bot.json is now: a chat made since `b` was read is no gone one.
    let meta = null;
    try { meta = JSON.parse((await readTextFile(`${b.home}/bot.json`)) ?? "null"); } catch {}
    if (!meta) return;
    const now = { ...b, chats: [], rooms: [], closed: [], ...meta };
    // A deleted one keeps its draft while the delete can still be undone (trash.js).
    const have = new Set([...S.allChats(now), ...S.entries(now.closed), ...S.entries(now.deleted)].map((c) => safe(c.id)));
    for (const chat of await chats(b)) if (!have.has(chat)) await drop(b, chat);
  }

  return { load, set, flush, drop, chats, sweep };
}

// ---- attachments ----

let serial = 0;
const coming = new WeakMap(); // draft -> how many are on their way to it
// Holds a place on the draft while `make` produces the attachment, then puts it there.
async function onto(draft, what, make) {
  if (!draft) throw new Error(`${what} needs the draft it goes on.`);
  const due = coming.get(draft) ?? 0;
  if ((draft.attachments?.length ?? 0) + due >= LIMITS.attachments) throw new Error(`At most ${LIMITS.attachments} attachments in one message.`);
  coming.set(draft, due + 1);
  try {
    const item = await make();
    (draft.attachments ??= []).push(item);
    return item;
  } finally { coming.set(draft, coming.get(draft) - 1); }
}
const attachments = (b) => `${slashes(b.home)}/attachments`;
const ownName = (kind, ext, now, stem = "") => `${kind}-${now}-${++serial}-${uuid().slice(0, 8)}${stem && `-${stem}`}.${ext}`;
// The picture's own name, for the copy to carry: letters, digits and a few marks, never a folder's.
const stemOf = (name) => [...name.replace(/\.[^.]*$/, "").replace(/[^\p{L}\p{M}\p{N} _.()-]/gu, "-")].slice(0, 40).join("").trim();
// And back: what a copy is called, without what this module put before it.
const calledAs = (path) => nameOf(path).replace(slashes(path).includes("/attachments/") ? /^image-\d+-\d+-[0-9a-f]{8}-(?=[^.])/ : "", "");

/**
 * A file or folder as an attachment: checked, an image copied into the attachments folder, and put on
 * `draft` (then keep the draft with `set`). Returns it. Throws with what to tell the person.
 */
export const attach = (b, path, { draft, now = Date.now() } = {}) => onto(draft, "attach", () => keep(b, path, now));
async function keep(b, path, now) {
  const from = slashes(path).trim();
  if (!from || /[\n\r]/.test(from)) throw new Error("That path can't be attached.");
  const r = await exec("sh", ["-c", 'f=$1; [ -e "$f" ] || exit 3; [ -d "$f" ] && { echo "dir 0"; exit 0; }; [ -f "$f" ] && [ -r "$f" ] || exit 4; printf "file %s " "$(($(wc -c < "$f")))"; head -c 12 "$f" | od -An -tx1 | tr -d " \\n"', "sh", from]);
  if (r.code === 3) throw new Error(`${nameOf(from)} isn't there.`);
  if (r.code !== 0) throw new Error(`${nameOf(from)} can't be read.`);
  const [type, size, magic = ""] = r.stdout.trim().split(" ");
  const item = { id: uuid(), path: from, name: nameOf(from), size: Number(size), stored: false };
  if (type === "dir") return { ...item, kind: "folder" };
  const ext = Object.keys(IMAGES).find((k) => IMAGES[k].test(magic) && (k !== "bmp" || /\.bmp$/i.test(from)));
  const most = ext ? LIMITS.image : LIMITS.file;
  if (item.size > most) throw new Error(`${item.name} is over ${Math.round(most / 1024 / 1024)} MB.`);
  if (!ext) return { ...item, kind: "file" };
  // One the bot already has is referred to: it has its owner.
  const theirs = [attachments(b), `${slashes(b.home)}/uploads`].some((dir) => from.startsWith(`${dir}/`)) && !from.split("/").includes("..");
  if (theirs) return { ...item, kind: "image" };
  const to = `${attachments(b)}/${ownName("image", ext, now, stemOf(item.name))}`;
  await exec("mkdir", ["-p", attachments(b)]);
  const copied = await exec("cp", ["--", from, to]);
  if (copied.code !== 0) throw new Error(copied.stderr.trim() || `Couldn't keep ${item.name}.`);
  return { ...item, kind: "image", path: to, stored: true };
}

/** A paste too long for the box, kept as a text file and put on `draft` like any attachment. */
export const keepPaste = (b, text, { draft, now = Date.now() } = {}) => onto(draft, "keepPaste", () => pasteFile(b, text, now));
async function pasteFile(b, text, now) {
  const s = String(text), path = `${attachments(b)}/${ownName("pasted-text", "txt", now)}`;
  if (s.length > LIMITS.file) throw new Error("That paste is too long.");
  await exec("mkdir", ["-p", attachments(b)]);
  await writeTextFile(path, s, null);
  return { id: uuid(), kind: "paste", path, name: "Pasted text", size: s.length, stored: true };
}

// $1 the bot's folder, $2 a name. The file goes only if, links followed, it is a plain file right
// inside this bot's own attachments folder.
const REMOVE = 'h=$(cd -P -- "$1" 2>/dev/null && pwd -P) || exit 0; d=$(cd -P -- "$1/attachments" 2>/dev/null && pwd -P) || exit 0; [ "$d" = "$h/attachments" ] || exit 0; f=$d/$2; [ -f "$f" ] && [ ! -L "$f" ] && rm -f -- "$f"; true';

/** Where the small picture of a bot's attachment goes, under the app's folder (the only place Herdr draws from). */
export const thumbName = (b, a) => `bot-thumbs/thumb-${safe(b.slug)}-${safe(a.id)}.png`;
/** The small picture of an attachment that is no longer waiting anywhere. */
export const unthumb = async (b, a) => { if (a.kind === "image") await exec("rm", ["-f", `${slashes(appHome())}/${thumbName(b, a)}`]); };
/** Every small picture of a bot: for when it is removed. */
// (The id is matched by its shape: "scout-*" would take "scout-2"'s too.)
export const dropThumbs = (b) => exec("sh", ["-c", 'for f in "$1"/bot-thumbs/thumb-"$2"-????????-????-????-????-????????????.png; do [ -f "$f" ] && rm -f -- "$f"; done; true', "sh", slashes(appHome()), safe(b.slug)]);

/** An attachment taken off before sending: a copy made for it is removed, and its small picture. */
export async function discard(b, a) {
  await unthumb(b, a);
  const name = nameOf(a.path);
  // Only as this module wrote it down: no other spelling of the path, and only its own names.
  if (a.stored && OWN.test(name) && slashes(a.path) === `${attachments(b)}/${name}`) await exec("sh", ["-c", REMOVE, "sh", slashes(b.home), name]);
}

/** The message a draft sends: its words, then a line for each attachment. */
export const compose = (draft) => [String(draft?.text ?? "").trim(),
  ...(draft?.attachments ?? []).map((a) => `[${a.kind === "image" ? "Image" : a.kind === "paste" ? "Pasted text" : "File"}: ${a.path}]`)].filter(Boolean).join("\n");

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
import { readTextFile, writeTextFile } from "herdr";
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
const OWN = /^(image|pasted-text)-\d+-\d+-[0-9a-f]{8}\.(png|jpg|gif|webp|bmp|txt)$/;

const slashes = (p) => String(p ?? "").replace(/\\/g, "/");
const nameOf = (p) => slashes(p).replace(/\/+$/, "").split("/").pop();
const safe = (chat) => String(chat).replace(/[^\w.-]/g, "_");
export const draftPath = (b, chat) => `${S.stateDir(b)}/draft-${safe(chat)}.json`;
const empty = () => ({ text: "", attachments: [] });
export const isEmpty = (d) => !String(d?.text ?? "").trim() && !d?.attachments?.length;

const clean = (d) => {
  const text = String(d?.text ?? "");
  return { text: text.slice(0, LIMITS.text), ...(text.length > LIMITS.text ? { cut: true } : {}),
    attachments: (Array.isArray(d?.attachments) ? d.attachments : []).filter((a) => a && typeof a.path === "string").slice(0, 2 * LIMITS.attachments) };
};

/** One per copy of the mod. */
export function createDrafts({ now = Date.now, pause = PAUSE } = {}) {
  const waiting = new Map(); // path -> { draft, at }: typed, not written yet
  const typedSince = new Map(); // path -> how often the box has been kept
  let writing = Promise.resolve();

  // A file that could not be removed would bring its draft back: said, and tried again.
  async function remove(path) {
    const r = await exec("rm", ["-f", path]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't remove a draft.");
  }
  async function save(path, draft) {
    if (isEmpty(draft)) { await remove(path); return; }
    await exec("mkdir", ["-p", path.replace(/\/[^/]*$/, "")]);
    await S.put(path, JSON.stringify(draft));
  }

  /** The draft of a chat: what waits to be written, else what is on disk. */
  async function load(b, chat) {
    const path = draftPath(b, chat), typed = waiting.get(path);
    if (typed) return { ...typed.draft, attachments: [...typed.draft.attachments] };
    try { return clean(JSON.parse((await readTextFile(path)) ?? "null")); } catch { return empty(); }
  }
  /** Keeps what the box holds now. It is written by a `flush` once typing has paused. */
  const set = (b, chat, draft) => {
    const path = draftPath(b, chat);
    typedSince.set(path, (typedSince.get(path) ?? 0) + 1);
    waiting.set(path, { draft: clean(draft), at: now() });
  };
  /**
   * Writes the drafts that have rested (all of them with `all`: switching away, or closing). True
   * while some still wait, to be called again. A write that fails is tried at the next flush.
   */
  function flush({ all = false } = {}) {
    writing = writing.then(async () => {
      for (const [path, entry] of [...waiting]) {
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
   * The draft is being sent (or queued): call this as Send is pressed, before the box is emptied,
   * and then one of the two: `sent()` once it has gone, `failed()` when it didn't.
   * `sent()` takes what was sent off the draft on disk, so that a reload can't bring it back and take
   * its files; what was typed or attached since stays. True while some draft is still to be written.
   * `failed()` puts words and attachments back, before what was typed since, and resolves to the
   * draft the box should now show.
   */
  function sending(b, chat, draft) {
    if (!draft) throw new Error("sending needs the draft being sent.");
    const path = draftPath(b, chat), mine = clean(draft), before = typedSince.get(path) ?? 0;
    const ids = new Set(mine.attachments.map((a) => a.id));
    // What is in the draft now: read first, then whatever was typed during the read wins.
    const current = async () => { const read = await load(b, chat), newer = waiting.get(path)?.draft; return newer ?? read; };
    const keepNow = (next) => { waiting.set(path, { draft: clean(next), at: now() }); };
    return {
      async sent() {
        const had = await current(), untouched = (typedSince.get(path) ?? 0) === before;
        keepNow(untouched ? empty() : { text: had.text, attachments: had.attachments.filter((a) => !ids.has(a.id)) });
        return flush({ all: true });
      },
      async failed() {
        const had = await current(), untouched = (typedSince.get(path) ?? 0) === before;
        const text = untouched || !had.text.trim() || had.text === mine.text ? mine.text : [mine.text, had.text].filter((t) => t.trim()).join("\n");
        keepNow({ text, attachments: [...mine.attachments, ...(untouched ? [] : had.attachments.filter((a) => !ids.has(a.id)))] });
        const back = clean(waiting.get(path).draft);
        await flush({ all: true });
        return back;
      },
    };
  }
  /**
   * The chat is gone for good: its draft goes, and the copies made for it. (What was sent has left the
   * draft: `sent`.)
   */
  async function drop(b, chat) {
    const path = draftPath(b, chat), had = await load(b, chat);
    waiting.delete(path);
    await writing;
    await remove(path); // (its files go only once nothing names them)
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
    const have = new Set([...S.allChats(now), ...now.closed].map((c) => safe(c.id)));
    for (const chat of await chats(b)) if (!have.has(chat)) await drop(b, chat);
  }

  return { load, set, sending, flush, drop, chats, sweep };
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
const ownName = (kind, ext, now) => `${kind}-${now}-${++serial}-${uuid().slice(0, 8)}.${ext}`;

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
  const to = `${attachments(b)}/${ownName("image", ext, now)}`;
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

/** An attachment taken off before sending: a copy made for it is removed. */
export async function discard(b, a) {
  const name = nameOf(a.path);
  // Only as this module wrote it down: no other spelling of the path, and only its own names.
  if (a.stored && OWN.test(name) && slashes(a.path) === `${attachments(b)}/${name}`) await exec("sh", ["-c", REMOVE, "sh", slashes(b.home), name]);
}

/** The message a draft sends: its words, then a line for each attachment. */
export const compose = (draft) => [String(draft?.text ?? "").trim(),
  ...(draft?.attachments ?? []).map((a) => `[${a.kind === "image" ? "Image" : a.kind === "paste" ? "Pasted text" : "File"}: ${a.path}]`)].filter(Boolean).join("\n");

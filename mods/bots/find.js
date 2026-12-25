// Finding anything: one list of bots, chats, items, groups, templates, settings and actions, matched
// with or without Vietnamese accents, the recent and likely ones first. Data only; a screen draws it.
//
// Herdr's own palette (ctrl-shift-p) takes a mod's static entries only (mod.json "palette"), so the
// things that change (a bot, a chat, an item) are searched here.

import { home, readTextFile } from "herdr";
import { exec } from "./win.js";
import { chatsOf, closedChats, listItems, listDirs, update, HOME } from "./store.js";

// ---- matching ----

const TONES = "\u0300\u0301\u0303\u0309\u0323"; // huyền, sắc, ngã, hỏi, nặng
const BARE = /[\u0300-\u036f]/g;
const plain = /^[\x20-\x7e]$/;
const letters = new Map();
// One letter as [bare, with its own mark (ô, ơ, ă, đ) but no tone, tone or "", part of a word].
// Kept: the mod's engine is slow at all of this, and there are few different letters.
function letter(c) {
  let known = letters.get(c);
  if (known) return known;
  const part = /[\p{L}\p{N}]/u.test(c);
  if (plain.test(c)) { const low = c.toLowerCase(); known = [low, low, "", part]; }
  else {
    const low = c.toLowerCase(), parts = low.normalize("NFD"), tone = [...parts].filter((m) => TONES.includes(m)).join("");
    const quality = [...parts].filter((m) => !TONES.includes(m)).join("").normalize("NFC");
    known = [low === "đ" ? "d" : parts.replace(BARE, "") || low, quality || low, tone, part];
  }
  letters.set(c, known);
  return known;
}

const ascii = /^[\x00-\x7f]*$/;
const composed = (text) => { const s = String(text ?? ""); return ascii.test(s) ? s : s.normalize(); };

// A composed text as { bare (with no accents and no capitals, a character for a character), words:
// [{ at (in the text), bare, quality (letter by letter), tone }] }.
function read(text) {
  const out = [];
  let bare = "", at = 0, word = null;
  for (const c of text) {
    const known = letters.get(c) ?? letter(c);
    bare += known[0];
    if (known[3]) {
      word ??= { at, bare: "", quality: [], tone: "" };
      word.bare += known[0];
      word.quality.push(known[1]);
      word.tone += known[2];
    } else if (word) { out.push(word); word = null; }
    at += c.length;
  }
  if (word) out.push(word);
  return { bare, words: out };
}

/** A text with no accents and no capitals, a character for a character of `text.normalize()`. */
export const fold = (text) => read(composed(text)).bare;

// Whether what was typed with accents is what the word says: each accented letter typed must be the
// word's own; a plain one stands for any, so half-typed accents still find it.
const accented = (typed, word) => (!typed.tone || word.tone.includes(typed.tone)) && typed.quality.every((q, i) => q === typed.bare[i] || word.quality[i] === q);

function subsequence(needle, hay) {
  let i = 0;
  for (let j = 0; j < hay.length && i < needle.length; j++) if (hay[j] === needle[i]) i++;
  return i === needle.length;
}

// What stands under many entries (a bot's name, "Create a bot") is read once.
const seen = new Map();
function besides(text) {
  let known = seen.get(text);
  if (!known) {
    if (seen.size > 500) seen.clear();
    seen.set(text, (known = read(composed(text))));
  }
  return known;
}

/** What `match` needs of a text, made once. */
export function prepare(text, more = "") {
  const title = composed(text), own = read(title), extra = besides(String(more ?? ""));
  let initials = "";
  for (const w of own.words) initials += w.bare[0];
  return { title, bare: own.bare, words: own.words, extra: extra.words, under: extra.bare, initials };
}

/**
 * How well a prepared text answers a query: { score, ranges: [[from, to)] in `title` }, or null.
 * Every word typed has to be somewhere. An accent typed and not there counts for less, not for nothing.
 */
export function match(made, query) {
  const typed = query.words;
  if (!typed.length) return { score: 0, ranges: [] };
  let score = 0, worst = Infinity;
  const ranges = [];
  for (const t of typed) {
    // Most texts don't have the word at all: said at once, without going through theirs.
    if (!made.bare.includes(t.bare) && !made.under.includes(t.bare) && !made.initials.includes(t.bare)
      && !(typed.length === 1 && t.bare.length > 2 && subsequence(t.bare, made.bare))) return null;
    let best = 0, range = null;
    const hit = (value, word) => {
      const exact = !t.marked || accented(t, word);
      const worth = exact ? value : value * 0.4;
      if (worth > best) { best = worth; range = [word.at, word.at + t.bare.length]; }
    };
    for (let i = 0; i < made.words.length; i++) {
      const w = made.words[i];
      if (w.bare.startsWith(t.bare)) hit((i === 0 ? 800 : 600) + (w.bare.length === t.bare.length ? 50 : 0), w);
      else { const at = t.bare.length > 1 ? w.bare.indexOf(t.bare) : -1; if (at > 0 && 300 > best) { best = 300; range = [w.at + at, w.at + at + t.bare.length]; } }
    }
    if (best < 250 && t.bare.length > 1 && made.initials.includes(t.bare)) { best = 250; range = null; }
    if (best < 200) for (const w of made.extra) if (w.bare.startsWith(t.bare)) { best = !t.marked || accented(t, w) ? 200 : 80; range = null; break; }
    // Text with no spaces in it (Chinese, a path) is found anywhere.
    if (!best) { const at = made.bare.indexOf(t.bare); if (at >= 0 && t.bare.length > 1) { best = 150; range = [at, at + t.bare.length]; } }
    if (!best && typed.length === 1 && t.bare.length > 2 && subsequence(t.bare, made.bare)) best = 100;
    if (!best) return null;
    score += best;
    worst = Math.min(worst, best);
    if (range) ranges.push(range);
  }
  score = score / typed.length + (worst >= 600 ? 100 : 0);
  if (made.bare === query.bare) score += query.marked && made.title.toLowerCase() !== query.text.toLowerCase() ? 100 : 300;
  else if (made.bare.startsWith(query.bare)) score += 120;
  return { score, ranges: ranges.sort((a, b) => a[0] - b[0]) };
}

/** A query made ready once for many matches. */
export function asked(text) {
  const own = composed(String(text ?? "").trim()), made = read(own);
  const typed = made.words.map((w) => ({ ...w, marked: Boolean(w.tone) || w.quality.some((q, i) => q !== w.bare[i]) }));
  return { text: own, bare: made.bare, words: typed, marked: typed.some((w) => w.marked) };
}

// ---- the list ----

const KIND = { bot: 30, chat: 20, group: 18, item: 14, action: 10, setting: 6, template: 0 };

/**
 * The entries of everything there is. `data`: { bots, groups, templates, items: { slug: [item] },
 * times: { "slug/chat" or "slug": ms }, shortcuts: { command: "ctrl-…" } }. Each entry:
 * { id, kind, title, subtitle, command (one the mod answers to as "bots.<command>"), shortcut, at, urgent }.
 */
export function entries({ bots = [], groups = [], templates = [], items = {}, times = {}, shortcuts = {} } = {}) {
  const out = [];
  const add = (kind, id, title, command, more = {}) => {
    out.push({ kind, id: `${kind}:${id}`, title, subtitle: "", command, shortcut: shortcuts[command] ?? "", at: 0, urgent: false, ...more });
  };
  for (const b of bots) {
    const slug = b.slug;
    add("bot", slug, b.name, `open-${slug}`, { subtitle: b.look?.focus ?? "", at: times[slug] ?? 0 });
    const open = chatsOf(b), closed = closedChats(b);
    for (const c of open) if (c.id !== HOME) add("chat", `${slug}/${c.id}`, c.title, `chatopen-${slug}~${c.id}`, { subtitle: b.name, at: times[`${slug}/${c.id}`] ?? 0 });
    for (const c of closed) add("chat", `${slug}/${c.id}`, c.title, `reopen-${slug}~${c.id}`, { subtitle: `${b.name} · closed`, at: times[`${slug}/${c.id}`] ?? 0 });
    for (const i of items[slug] ?? []) {
      // (itemopen is not in the mod yet: see the report.)
      add("item", `${slug}#${i.n}`, `#${i.n} ${i.title}`, `itemopen-${slug}~${i.n}`, { subtitle: `${b.name} · ${i.status === "needs_you" ? "needs you" : i.status.replace("_", " ")}`, at: i.mtime ?? 0, urgent: i.status === "needs_you", over: i.status === "done" || i.status === "canceled" });
    }
    add("setting", slug, `${b.name}: settings`, `settings-${slug}`, { subtitle: "Soul, memory, tools, automations" });
    add("action", `pause/${slug}`, `${b.paused ? "Resume" : "Pause"} ${b.name}`, `${b.paused ? "resume" : "pause"}-${slug}`);
    add("action", `hand/${slug}`, `Hand work to ${b.name}`, `hand-${slug}`);
  }
  for (const g of groups) add("group", g.id, g.name, `groupopen-${g.id}`, { subtitle: `${g.members?.length ?? 0} bots`, at: g.latest?.at ?? 0 });
  for (const t of templates) add("template", t.id, t.name, "templates", { subtitle: t.line ?? "" });
  for (const [command, title, subtitle] of [["new", "New bot", "Create a bot"], ["newgroup", "New group", "Several bots in one room"],
    ["templates", "Bot templates", ""], ["import", "Import a bot", "From a package, a folder or another app"], ["newfolder", "New folder", ""]]) {
    add("action", command, title, command, { subtitle });
  }
  // Ids are used to remember what was picked, so each is one entry's.
  return out;
}

/** Makes the entries ready to be searched; do it once for a list, not for each key. */
export const index = (list) => list.map((entry) => ({ entry, made: prepare(entry.title, entry.subtitle) }));

const DAY = 86400000;
// Picked lately, and how lately: half as much for every three days since.
const recency = (at, now) => (at ? 150 * 0.5 ** (Math.max(0, now - at) / (3 * DAY)) : 0);

/**
 * The entries that answer `text`, best first: [{ entry, score, ranges }]. With nothing typed: what was
 * picked lately and what needs you, then bots, chats and groups, then the rest; finished and canceled
 * items are only searched for. `recent`: { id: ms } (see `picked`).
 */
export function search(indexed, text, { recent = {}, now = Date.now(), limit = 30 } = {}) {
  const query = asked(text), found = [];
  for (const { entry, made } of indexed) {
    const hit = match(made, query);
    if (!hit) continue;
    let score = hit.score + recency(recent[entry.id], now) + KIND[entry.kind] + (entry.urgent ? 60 : 0) + (entry.at ? 40 * 0.5 ** (Math.max(0, now - entry.at) / DAY) : 0);
    let rank = 0;
    if (!query.words.length) {
      // Nothing typed: what is over, and templates and settings, are looked for, not offered.
      if (entry.over || (!recent[entry.id] && (entry.kind === "template" || entry.kind === "setting" || (entry.kind === "action" && !["action:new", "action:newgroup"].includes(entry.id))))) continue;
      rank = entry.urgent || recent[entry.id] ? 0 : ["bot", "chat", "group"].includes(entry.kind) ? 1 : 2;
    }
    found.push({ entry, score, rank, ranges: hit.ranges });
  }
  return found.sort((a, b) => a.rank - b.rank || b.score - a.score || b.entry.at - a.entry.at || (a.entry.title < b.entry.title ? -1 : 1)).slice(0, limit).map(({ rank, ...hit }) => hit);
}

// ---- what was picked ----

const MOST_RECENT = 50;
const recentFile = () => `${home()}/.herdr/bots-state/find.json`;
const asRecent = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

/** What was picked here before: { id: ms }. */
export async function loadRecent() {
  try { return asRecent(JSON.parse((await readTextFile(recentFile())) ?? "{}")); } catch { return {}; }
}
/** Records a pick and returns the new record. */
export async function picked(id, now = Date.now()) {
  await exec("mkdir", ["-p", `${home()}/.herdr/bots-state`]);
  return update(recentFile(), (was) => Object.fromEntries(Object.entries({ ...asRecent(was), [id]: now }).sort((a, b) => b[1] - a[1]).slice(0, MOST_RECENT)), {});
}

/** The items of every bot, for `entries`: one process lists all the folders. */
export async function itemsOf(bots) {
  const listed = await listDirs(bots.map((b) => `${b.home}/items`));
  const out = {};
  await Promise.all(bots.map(async (b) => { out[b.slug] = await listItems(b, new Set(), listed); }));
  return out;
}

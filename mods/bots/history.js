// A bot's conversations: the list with when each was last written to and its last words, a search of
// titles and of what was said, a new name, a fork from a message and a Markdown copy. Claude Code's
// session files are read by one program for many files, never one per file, and never written to.

import { exec } from "./win.js";
import { readTextFile, writeTextFile } from "herdr";
import { chatsOf, closedChats, chatOf, addChat, saveMeta, sessionFile, statusOf, driverOf, HOME, STRETCH, entries } from "./store.js";
import { uuid } from "./bot.js";
import { prepare, match, asked, fold } from "./find.js";
import { claudeLine, REJECTED } from "./cards.js";
import { hide, hideKeys, finds, HIDDEN } from "./secrets.js";

const claude = (b) => driverOf(b) === "claude";
const claudes = (session) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(session ?? ""));
const chats = (b) => [...chatsOf(b).map((c) => ({ ...c, closed: false })), ...closedChats(b).map((c) => ({ ...c, closed: true }))];

// The session files of these ids, with their times and sizes. The project folders are read once, however
// many the ids, and one `stat` looks at the files. "#here <folder>", then "<seconds> <size> <file>".
const STAT = `cd "$HOME/.claude/projects" 2>/dev/null || exit 0
here=$(pwd -W 2>/dev/null) || here=$PWD
found=$(printf '%s\\n' */*.jsonl | awk 'BEGIN { for (i = 1; i < ARGC; i++) want[ARGV[i] ".jsonl"] = 1; ARGC = 1 } substr($0, index($0, "/") + 1) in want' "$@")
[ -n "$found" ] || exit 0
echo "#here $here"
IFS='
'
set -f
set -- $found
stat -c "%Y %s %n" "$@" 2>/dev/null || stat -f "%m %z %N" "$@"`;
async function filesOf(sessions) {
  const out = new Map(), ids = [...new Set(sessions.filter(claudes))];
  if (!ids.length) return out;
  const r = await exec("sh", ["-c", STAT, "sh", ...ids]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't look at the conversations.");
  let here = "";
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("#here ")) here = line.slice(6).trim();
    const m = /^(\d+) (\d+) (.+\/([0-9a-f-]{36})\.jsonl)\r?$/i.exec(line);
    if (m) out.set(m[4], { at: Number(m[1]) * 1000, size: Number(m[2]), path: `${here}/${m[3]}` });
  }
  return out;
}

/**
 * The bot's chats, open and closed, the last written to first; a chat with nothing said comes by when
 * it was made: [{ chat, title, closed, past, session, at (ms) | null, size, path | null }].
 */
export async function list(b) {
  const all = chats(b), found = claude(b) ? await filesOf(all.map((c) => c.session)) : new Map();
  return all.map((c) => {
    const f = found.get(c.session);
    return { chat: c.id, title: c.title, closed: c.closed, past: Boolean(c.past), session: c.session ?? null, at: f?.at ?? (Date.parse(c.created ?? "") || null), size: f?.size ?? 0, path: f?.path ?? null };
  }).sort((x, y) => (y.at ?? 0) - (x.at ?? 0));
}

// ---- what was said ----

// A session file's lines, one after another, as the chat reads them (cards.js): what was wrapped around a
// message, what rode along, replies that say nothing and messages logged twice are its business.
// A line gives { role, text, tools, at, id }, or null when it says nothing.
// `results`: filled with how each call of a tool ended, by the call's id.
function reader(results = new Map()) {
  const heard = new Set();
  return (line) => {
    let d, role = null, id = null;
    try { d = JSON.parse(line); } catch { return null; }
    if (!d || typeof d !== "object") return null;
    const texts = [], tools = [];
    const took = (who, of, text) => { role = who; id ??= of; texts.push(text); };
    const deck = new Proxy({
      heard,
      user: (of, text) => took("user", of, text),
      say: (of, text) => took("bot", of, text),
      fail: (of, text) => took("bot", of, String(text ?? "")),
      call: (of, call, name, input) => { role = "bot"; id ??= of; tools.push({ call, name, input }); },
      result: (call, content, _meta, isError) => results.set(call, { content, isError }),
    }, { get: (mine, name) => mine[name] ?? (() => {}) });
    claudeLine(d, deck);
    const text = texts.join("\n").trim();
    return role && (text || tools.length) ? { role, text, tools, at: Date.parse(d.timestamp) || 0, id } : null;
  };
}
// The newest thing said among these lines, read from the end: a tail is hundreds of lines, thirty
// chats are read in one go, and the app cuts off a script that takes too long over it.
function newest(lines) {
  const said = reader();
  for (let i = lines.length - 1; i >= 0; i--) { const m = lines[i] && said(lines[i]); if (m?.text) return m; }
  return null;
}

// Markdown as the words it shows: a list's line has no room for its marks. What is between backticks or
// in a fence is kept as written, and so is a "*" or "_" that marks nothing (2*3, a_b, *.log).
const MARKED = [
  [/^\s*(\|?\s*:?-{3,}:?\s*)+\|?\s*$|^\s*([-*_]\s*){3,}$/gm, ""],
  [/^\s{0,3}(#{1,6}|>)\s+/gm, ""],
  [/^\s*[-*+]\s+(\[[ xX]\]\s+)?/gm, ""],
  [/^\s*\|(.*)\|\s*$/gm, (_, row) => row.replace(/\|/g, " ")],
  [/!?\[([^\]\n]*)\]\([^()\s]*(?:\([^()\s]*\))?[^()\n]*\)/g, "$1"],
  [/<(https?:\/\/[^>\s]+)>/g, "$1"],
  [/(\*\*|~~)(?=\S)([^\n]*?\S)\1/g, "$2"],
  [/(^|[^\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])/gm, "$1$2"],
  [/(^|[^\p{L}\p{N}_])(__?)(?=[^\s_])([^\n]*?[^\s_])\2(?![\p{L}\p{N}_])/gu, "$1$3"],
];
function plain(text) {
  const kept = [], hold = (words) => `\u0000${kept.push(words) - 1}\u0000`;
  let s = String(text).replace(/^[ \t]*(```|~~~)[^\n]*\n([\s\S]*?)(^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, (_, _f, code) => hold(code))
    .replace(/(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/g, (_, _t, code) => hold(code));
  for (const [mark, words] of MARKED) s = s.replace(mark, words);
  return s.replace(/\u0000(\d+)\u0000/g, (_, n) => kept[n] ?? "");
}

// (Only the start is cleaned: no more of it is shown, and thirty of these are read in one go.)
const oneLine = (text, most = 160) => { const s = plain(String(text).slice(0, most * 8)).replace(/\s+/g, " ").trim(); return s.length > most ? `${s.slice(0, most - 1)}…` : s; };
const TAIL = 65536;

/**
 * The last words of these rows of `list` (the ones on screen): a Map chat -> { role, text, at }.
 * One `tail` reads the end of all of them.
 */
export async function previews(rows) {
  const out = new Map(), with_ = rows.filter((r) => r.path);
  if (!with_.length) return out;
  // With one file `tail` names none, so there is always a second.
  const r = await exec("sh", ["-c", `exec tail -c ${TAIL} -- "$@" /dev/null`, "sh", ...with_.map((x) => x.path)]);
  const by = new Map(with_.map((x) => [x.path.split("/").pop(), x.chat]));
  for (const piece of `\n${r.stdout}`.split(/\n==> (?=[^\n]* <==\n)/)) {
    const nl = piece.indexOf("\n"), chat = by.get(piece.slice(0, nl).replace(/ <==\r?$/, "").split("/").pop());
    if (!chat) continue;
    const m = newest(piece.slice(nl + 1).split("\n"));
    if (m) out.set(chat, { role: m.role, text: oneLine(m.text), at: m.at });
  }
  return out;
}

// ---- searching ----

// A folded letter as a pattern over the file's bytes: each of its forms in both cases, and after it any
// marks of text that stores them apart from their letter.
const MARKS = `(${[..."\u0300\u0301\u0302\u0303\u0304\u0306\u0308\u0309\u030a\u030c\u031b\u0323\u0327\u0328"].join("|")})*`;
let forms = null;
// é, Ế, ü, đ, й and the rest, by the letter `fold` makes of them.
function formsOf(letter) {
  if (!forms) {
    forms = new Map();
    for (const [from, to] of [[0xc0, 0x24f], [0x370, 0x52f], [0x1e00, 0x1fff]]) for (let n = from; n <= to; n++) {
      const c = String.fromCharCode(n), f = fold(c);
      if (f.length !== 1 || f === c) continue;
      if (!forms.has(f)) forms.set(f, []);
      forms.get(f).push(c);
    }
  }
  return forms.get(letter) ?? [];
}
const literal = (c) => JSON.stringify(c).slice(1, -1).replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
// (`fold` takes a Korean syllable apart: put together again, it is what the file holds.)
const pattern = (word) => [...word.normalize("NFC")].map((c) => {
  const all = new Set([c, c.toUpperCase(), ...formsOf(c)]);
  if (c.normalize("NFD") !== c) all.add(c.normalize("NFD"));
  const one = all.size > 1 ? `(${[...all].map(literal).join("|")})` : literal(c);
  return /\p{L}/u.test(c) ? one + MARKS : one;
}).join("");

// ARGV: the patterns, a line each; how many turns to keep of a file; the files. For each file, "#file
// <how many lines could be one> <path>" and its newest matching turns, a line each. A turn matches when
// every pattern is in what was said in it, not only in the line: its own fields say much. Taking out what
// was said costs far more than looking at a line, so only the newest lines that have the words are kept
// (`read` of them) and those are gone through from the newest, at the file's end. Each pattern has a
// place of its own in the program: awk builds a pattern again whenever another one is used in its place.
const READ = 32;
const read = (keep) => Math.max(keep, READ); // how many lines of a file are gone through
// grep drops what tools and requests wrote, most of a big file, before awk sees it: a mac's awk takes
// ten times as long as grep to read the same bytes. It puts each line's file in front ("-H").
const scan = (words) => `p=$1 k=$2; shift 2
{ LC_ALL=C grep -a -H -v -F -e '"type":"api-request' -e '"type":"tool_result"' "$@" </dev/null; [ $? -le 1 ] || echo '#grep failed'; } | LC_ALL=C awk 'BEGIN { split(ARGV[1], P, "\\n"); K = ARGV[2] + 0; M = K > ${READ} ? K : ${READ}
  for (i = 3; i < ARGC; i++) F[i - 2] = ARGV[i]
  n = ARGC - 3; for (i = 1; i < ARGC; i++) ARGV[i] = ""; ARGV[1] = "-" }
function all(s) { return ${Array.from({ length: words }, (_, i) => `s ~ P[${i + 1}]`).join(" && ")} }
function said(s,   t, v, e) {
  t = ""
  if (index(s, "\\"subtype\\":\\"api_error\\"")) gsub(/"message":"/, "\\"text\\":\\"", s)
  while (match(s, /"(text|content|prompt)":"[^"\\\\]*(\\\\.[^"\\\\]*)*"/)) {
    v = substr(s, RSTART, RLENGTH - 1); s = substr(s, RSTART + RLENGTH)
    sub(/^"[a-z]+":"/, "", v)
    sub(/^( |\\\\[nrt])*(<hc[^>]*>)?( |\\\\[nrt])*(<pasted_content id=[^>]*>)?( |\\\\[nrt])*(\\[Herdr time: [^]]*\\])?( |\\\\[nrt])*/, "", v)
    if (index(v, "<herdr_context>") == 1 && (e = index(v, "</herdr_context>"))) v = substr(v, e + 16)
    sub(/(\\\\n)?<\\/(pasted_content id=[^>]*|hc)>(\\\\n)*$/, "", v)
    t = t " " v
  }
  return t
}
function out(   i, k, at) {
  if (file == "") return
  print "#file " count " " file
  for (i = count - 1; i >= 0 && i >= count - M && k < K; i--) if (all(said(ring[i % M]))) at[k++] = i % M
  while (k > 0) print ring[at[--k]]
  count = 0; split("", ring)
}
$0 == "#grep failed" { bad = 1; next }
{
  if (file == "" || substr($0, 1, length(file) + 1) != file ":")
    for (i = 1; i <= n; i++) if (substr($0, 1, length(F[i]) + 1) == F[i] ":") { out(); file = F[i]; count = 0; break }
  $0 = substr($0, length(file) + 2)
}
!(index($0, "\\"type\\":\\"user\\"") || index($0, "\\"type\\":\\"assistant\\"") || index($0, "\\"type\\":\\"queued_command\\"") || index($0, "\\"subtype\\":\\"api_error\\"")) { next }
index($0, "\\"isMeta\\":true") || index($0, "\\"isSidechain\\":true") || index($0, "\\"isCompactSummary\\":true") { next }
index($0, "\\"type\\":\\"tool_use\\"") && !index($0, "\\"type\\":\\"text\\"") { next }
all($0) { ring[count++ % M] = $0 }
END { out(); exit bad }' "$p" "$k" "$@"`;
const PER_FILE = 3, KEPT = 8;

const BATCH = { files: 40, bytes: 40e6 };
// What a search gives one program: files up to a size, so that it ends in time and can be left off.
function batches(rows) {
  const out = [];
  let now = [], size = 0;
  for (const r of rows) {
    if (now.length && (now.length >= BATCH.files || size + r.size > BATCH.bytes)) { out.push(now); now = []; size = 0; }
    now.push(r);
    size += r.size;
  }
  if (now.length) out.push(now);
  return out;
}

const around = (text, ranges) => {
  const flat = text.replace(/\s/g, " "), at = ranges[0]?.[0] ?? 0, from = Math.max(0, at - 60), to = Math.min(flat.length, from + 180);
  const lead = from ? "…" : "";
  return { snippet: lead + flat.slice(from, to) + (to < flat.length ? "…" : ""), ranges: ranges.filter(([a, z]) => a >= from && z <= to).map(([a, z]) => [a - from + lead.length, z - from + lead.length]) };
};
// Where each of the words is in a composed text, or null when one isn't.
function places(text, wanted) {
  let flat = fold(text), from = null;
  // A letter can fold to more than one (a Korean syllable): where each part stands in the text.
  if (flat.length !== text.length) {
    flat = ""; from = [];
    let at = 0;
    for (const c of text) { const f = fold(c); for (let n = 0; n < f.length; n++) from.push([at, at + c.length]); flat += f; at += c.length; }
  }
  const out = [];
  for (const w of wanted) {
    const at = flat.indexOf(w);
    if (at < 0) return null;
    out.push(from ? [from[at][0], from[at + w.length - 1][1]] : [at, at + w.length]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

// What `scan` found in these files: for each, { matched, hits (the newest first) }, by file name.
async function look(files, patterns, keep) {
  const r = await exec("sh", ["-c", scan(patterns.length), "sh", patterns.join("\n"), String(keep), ...files.map((c) => c.path)], { timeout: 20000 });
  if (r.code !== 0) return null;
  const found = new Map();
  let now = null;
  for (const line of r.stdout.split("\n")) {
    const head = /^#file (\d+) (.*?)\r?$/.exec(line);
    if (head) { found.set(head[2].split("/").pop(), (now = { matched: Number(head[1]), lines: [] })); continue; }
    if (now && line) now.lines.push(line);
  }
  return found;
}
// The turns among these lines that say every word, the newest first.
function hitsIn(lines, wanted) {
  const said = reader(), hits = [];
  for (const line of lines) {
    const m = said(line);
    if (!m?.text) continue;
    const text = m.text.normalize(), at = places(text, wanted);
    if (!at) continue;
    // Quoted as it shows, without its marks; as written when a word was only in those.
    const near = plain(text.slice(Math.max(0, at[0][0] - 400), at[0][0] + 800)), shown = places(near, wanted);
    hits.unshift({ id: m.id, role: m.role, at: m.at, ...(shown ? around(near, shown) : around(text, at)) });
  }
  return hits.slice(0, PER_FILE);
}

/**
 * Searches the bot's chats: titles, then what was said, the newest conversations first. Accents are
 * not needed. Returns { rows: [{ chat, title, closed, at, ranges (in the title) | null, hits: [{ id,
 * role, at, snippet, ranges }] }], searched, total, partial }.
 * `onRows(sofar, { searched, total })` hears each step; `stop()` true ends it between steps; `budget` ms
 * at most. A step whose program fails or runs out of time counts as not searched (partial).
 */
export async function search(b, text, { onRows = null, stop = () => false, budget = 30000, limit = 50 } = {}) {
  const query = asked(text);
  if (!query.words.length) return { rows: [], searched: 0, total: 0, partial: false };
  const all = await list(b), wanted = query.words.map((w) => w.bare), patterns = wanted.map(pattern);
  const rows = new Map();
  const row = (c) => {
    if (!rows.has(c.chat)) rows.set(c.chat, { chat: c.chat, title: c.title, closed: c.closed, at: c.at, ranges: null, hits: [] });
    return rows.get(c.chat);
  };
  for (const c of all) { const hit = match(prepare(c.title), query); if (hit) row(c).ranges = hit.ranges; }
  const files = all.filter((c) => c.path), byName = new Map(files.map((c) => [c.path.split("/").pop(), c]));
  const sorted = () => [...rows.values()].sort((x, y) => Number(Boolean(y.ranges)) - Number(Boolean(x.ranges)) || (y.at ?? 0) - (x.at ?? 0)).slice(0, limit);
  const started = Date.now();
  let searched = 0, partial = false;
  const tell = () => onRows?.(sorted(), { searched, total: files.length });
  const tried = async (some, keep) => { try { return await look(some, patterns, keep); } catch { return null; } };
  tell();
  for (const batch of batches(files)) {
    if (stop() || Date.now() - started > budget) { partial = true; break; }
    const found = await tried(batch, KEPT);
    if (!found) { partial = true; tell(); continue; }
    searched += batch.length;
    for (const [name, got] of found) {
      const chat = byName.get(name);
      if (!chat) continue;
      let { matched, lines } = got, hits = hitsIn(lines, wanted), keep = KEPT;
      // What the program took for said may not be (a tool's input with a "text" of its own): while
      // that leaves too few, this file is looked at further back.
      while (hits.length < PER_FILE && matched > read(keep) && !stop()) {
        const more = (await tried([chat], (keep *= 16)))?.get(name);
        if (!more) { partial = true; break; }
        hits = hitsIn(more.lines, wanted);
      }
      if (hits.length) row(chat).hits = hits;
    }
    tell();
  }
  return { rows: sorted(), searched, total: files.length, partial };
}

// ---- a new name ----

export async function rename(b, chat, title) {
  const name = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (chat === HOME) throw new Error("The Home Chat keeps its name.");
  if (!name) throw new Error("Give it a name.");
  const re = (list_) => entries(list_).map((c) => (c.id === chat ? { ...c, title: name } : c));
  await saveMeta(b, (now) => ({ chats: re(now.chats), closed: re(now.closed) }));
  return name;
}

// ---- a fork ----

// The chat of this id, open, closed or a room's: never another one in its place.
function chatNamed(b, id) {
  const c = chats(b).find((x) => x.id === id) ?? chatOf(b, id);
  if (c?.id !== id) throw new Error("That chat isn't there any more.");
  return c;
}

const UNREADABLE = "Herdr can't read how this conversation is written (a newer Claude Code?)";
// A line with a message that is of no kind known here: the file is not written as was thought.
const UNKNOWN = `function unknown(l) { return l ~ /"role": ?"(user|assistant)"/ && !index(l, "\\"type\\":\\"user\\"") && !index(l, "\\"type\\":\\"assistant\\"") && !index(l, "\\"type\\":\\"progress\\"") && !index(l, "\\"type\\":\\"api-request") }`;

// $1 the session file, $2 the message, $3 the old id, $4 the new one, $5 the new file.
// Keeps the lines up to the end of the turn the message is in; for a message of the owner's, up to
// before it (it is printed on stderr, to be written again). 3: the message isn't there. 5: the file is not
// written in a way known here.
const CUT = `set -eu; [ ! -e "$5" ] || exit 4; tmp="$5.$$"; trap 'rm -f "$tmp"' EXIT
LC_ALL=C awk -v BINMODE=3 'BEGIN { want = "\\"uuid\\":\\"" ARGV[1] "\\""; old = ARGV[2]; new = ARGV[3]; ARGV[1] = ARGV[2] = ARGV[3] = "" }
${UNKNOWN}
function prompt(l) { if (index(l, "\\"type\\":\\"queued_command\\"")) return 1
  return index(l, "\\"type\\":\\"user\\"") && !index(l, "\\"type\\":\\"tool_result\\"") && !index(l, "\\"isMeta\\":true") && !index(l, "\\"isSidechain\\":true") && !index(l, "\\"isCompactSummary\\":true") }
{ if (unknown($0)) { bad = 1; exit }
  if (!found && index($0, want)) { found = 1
    if (prompt($0)) { print > "/dev/stderr"; exit }
    if (!index($0, "\\"type\\":\\"assistant\\"")) { bad = 1; exit } }
  else if (found && prompt($0)) exit
  gsub(old, new); print }
END { if (bad) exit 5; if (!found) exit 3 }' "$2" "$3" "$4" "$1" > "$tmp"
if grep -q '"type":"assistant"' "$tmp"; then mv "$tmp" "$5"; echo copied; else echo empty; fi`;

/**
 * A new chat holding this one's conversation up to a message; the old one is not touched. `id`: an
 * item's id from the transcript. From an answer: up to the end of that turn. From a message of the
 * owner's: up to before it, and `draft` is what it said, to be changed and sent again.
 * Returns { chat, draft }.
 */
export async function fork(b, chat, id, title) {
  if (!claude(b)) throw new Error("Only a Claude Code chat can be forked.");
  const from = chatNamed(b, chat), path = await sessionFile(from.session);
  const message = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:-\d+)?$/i.exec(String(id ?? ""))?.[1];
  if (!path || !message) throw new Error("There is nothing to fork from there.");
  const session = uuid(), to = `${path.slice(0, path.lastIndexOf("/"))}/${session}.jsonl`;
  const r = await exec("sh", ["-c", CUT, "sh", path, message, from.session, session, to], { timeout: 60000 });
  if (r.code === 3) throw new Error("That message isn't in the conversation any more.");
  if (r.code === 5) throw new Error(`${UNREADABLE}, so it can't be forked.`);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't copy the conversation.");
  const line = r.stderr.split("\n").find((l) => l.startsWith("{"));
  const draft = line ? (reader()(line)?.text ?? "") : "";
  if (line && !draft) {
    await exec("rm", ["-f", to]);
    throw new Error(`${UNREADABLE}, so it can't be forked.`);
  }
  // A turn still being written can't be taken whole.
  const busy = ["working", "starting", "blocked"].includes(statusOf(b, chat));
  if (!line && busy && (await lastTurn(path, message))) {
    await exec("rm", ["-f", to]);
    throw new Error("It is still working on that answer. Fork once it has finished.");
  }
  const made = await addChat(b, title || `${from.title} · fork`);
  const copied = r.stdout.trim() === "copied";
  await saveMeta(b, (now) => ({ chats: entries(now.chats).map((c) => (c.id === made ? { ...c, ...(copied ? { session } : {}), forkedFrom: { chat, message } } : c)) }));
  return { chat: made, draft };
}
// Whether no message of the owner's comes after this one: its turn is the one going on.
async function lastTurn(path, message) {
  const r = await exec("sh", ["-c", `LC_ALL=C awk -v BINMODE=3 -v want="\\"uuid\\":\\"$2\\"" 'index($0, want) { found = 1; next } found && index($0, "\\"type\\":\\"user\\"") && !index($0, "\\"type\\":\\"tool_result\\"") { later = 1; exit } END { print later + 0 }' "$1"`, "sh", path, message]);
  return r.stdout.trim() !== "1";
}

// ---- a copy in Markdown ----

const MOST = 4e6;
// The turns of a session: the newest up to MOST bytes. "#cut" first when older ones are left out;
// "#unknown" when the file is not written in a way known here. Of what a tool gave back, a line says
// only for which call and whether it failed or was refused; with `whole`, a result up to that many
// bytes is there as written.
const TURNS = `LC_ALL=C exec awk -v BINMODE=3 -v MOST="$2" -v WHOLE="$3" '${UNKNOWN}
function keep(l) { ring[++tail] = l; size += length(l)
  while (size > MOST && head < tail) { size -= length(ring[head + 1]); delete ring[++head]; cut = 1 } }
unknown($0) { strange = 1; exit }
index($0, "\\"type\\":\\"api-request") { next }
index($0, "\\"type\\":\\"tool_result\\"") {
  if (length($0) <= WHOLE) { keep($0); next }
  failed = index($0, "\\"is_error\\":true")
  said = WHOLE ? "(too long to include)" : ""
  if (failed && match($0, /"(content|text)":"(The user doesn\\047t want to |Permission to use [^"]* has been denied)/)) said = "The user doesn\\047t want to proceed with this tool use"
  rest = $0
  while (match(rest, /"tool_use_id":"[^"]+"/)) {
    id = substr(rest, RSTART + 15, RLENGTH - 16); rest = substr(rest, RSTART + RLENGTH)
    keep("{\\"type\\":\\"user\\",\\"message\\":{\\"content\\":[{\\"type\\":\\"tool_result\\",\\"tool_use_id\\":\\"" id "\\",\\"content\\":\\"" said "\\"" (failed ? ",\\"is_error\\":true" : "") "}]}}")
  }
  next }
index($0, "\\"type\\":\\"user\\"") || index($0, "\\"type\\":\\"assistant\\"") || index($0, "\\"type\\":\\"queued_command\\"") { keep($0) }
END { if (strange) { print "#unknown"; exit } if (cut) print "#cut"; for (i = head + 1; i <= tail; i++) print ring[i] }' "$1"`;
const WHOLE = 20000, SHOWN = 4000;
// A long one is read a stretch at a time where `pause` is given: Herdr ends a script that takes too long.
async function turns(path, most, timeout, whole = 0, pause = null) {
  await pause?.(timeout + 10000); // the program may take its own time
  const r = await exec("sh", ["-c", TURNS, "sh", path, String(most), String(whole)], { timeout });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't read the conversation.");
  if (r.stdout.startsWith("#unknown")) throw new Error(`${UNREADABLE}.`);
  const results = new Map(), said = reader(results);
  const all = [];
  let chars = 0;
  for (const line of r.stdout.split("\n")) {
    const m = line ? said(line) : null;
    if (m) all.push(m);
    if (pause && (chars += line.length) >= STRETCH.chars) { await pause(); chars = 0; }
  }
  return { cut: r.stdout.startsWith("#cut"), said: all, results };
}

// How a call ended, in a word: all a copy says of it unless more is asked for.
const ended = (r) => (!r ? "no result" : !r.isError ? "done" : REJECTED.test(textOf(r.content)) ? "not allowed" : "failed");
const textOf = (content) => (typeof content === "string" ? content
  : (Array.isArray(content) ? content : []).map((c) => (c?.type === "text" ? c.text : c?.type === "image" ? "(an image)" : "")).filter(Boolean).join("\n"));
// Looking for secrets is the slow part of an export (a few ms a KB in the app's engine), and Herdr ends
// a script that takes too long: a stretch is given little to look through (`pacer`), a long text goes in
// pieces, and of a step no more is gone through than is shown. What is shown is hidden first and cut
// after: a cut can take from a secret the very part that tells it is one.
const HIDING = 12288, PIECE = 4096, NEAR = 400, LONGEST = 2 * PIECE;
const pacer = (pause) => {
  let spent = 0, began = Date.now();
  return async (size) => {
    if (pause && spent && (spent + size > HIDING || Date.now() - began >= STRETCH.ms)) { await pause(); spent = 0; began = Date.now(); }
    spent += size;
  };
};
// Where the next piece of `text` from `from` ends. It ends with a line;
// in a line longer than a piece, after the last space or comma that no pattern finds anything across.
// (With no such place the line goes whole.)
async function pieceEnd(text, from, pace) {
  if (text.length - from <= PIECE) return text.length;
  const line = text.lastIndexOf("\n", from + PIECE - 1);
  if (line >= from) return line + 1;
  const some = text.slice(from, from + PIECE + NEAR);
  await pace(some.length); // looking for the finds is a look through it too
  const found = finds(some);
  for (let at = PIECE - 1; at > 0; at--) {
    if ((some[at] !== " " && some[at] !== ",") || some[at + 1] === " " || some[at + 1] === "\t") continue;
    if (!found.some(([a, b]) => a <= at && at + 1 < b)) return from + at + 1;
  }
  const end = text.indexOf("\n", from);
  return end < 0 ? text.length : end + 1;
}
/**
 * `hide`, a stretch at a time: { text, cut }. With `most`, it stops once that much is there (`cut`),
 * and before a run too long to hide in one go.
 */
async function hidden(text, pace, most = Infinity) {
  const whole = hideKeys(text);
  let out = "", from = 0;
  while (from < whole.length && out.length <= most) {
    const to = await pieceEnd(whole, from, pace);
    if (most < Infinity && to - from > LONGEST) break;
    await pace(to - from);
    out += hide(whole.slice(from, to));
    from = to;
  }
  return { text: out, cut: from < whole.length };
}

// A block of its own that nothing in it can end.
async function block(text, pace) {
  const some = await hidden(text, pace, SHOWN);
  let shown = some.text.replace(/\r\n?/g, "\n").trimEnd();
  if (shown.length > SHOWN || some.cut) shown = `${shown.slice(0, SHOWN)}\n… (cut)`;
  const fence = "`".repeat(Math.max(3, ...(shown.match(/`+/g) ?? []).map((x) => x.length + 1)));
  return [fence, shown, fence];
}
// What a step was given: the command, or all of it as JSON, with its texts hidden until enough is there.
async function inputOf({ input }, pace) {
  if (typeof input?.command === "string") return input.command;
  let left = SHOWN;
  const safe = async (v) => {
    if (typeof v === "string") {
      if (left < 0) return "…";
      const some = await hidden(v, pace, left);
      left -= some.text.length;
      return some.cut ? `${some.text}…` : some.text;
    }
    if (!v || typeof v !== "object") return v;
    const out = Array.isArray(v) ? [] : {};
    for (const [k, x] of Object.entries(v)) out[k] = await safe(x);
    return out;
  };
  return JSON.stringify(await safe(input ?? {}), null, 2);
}
async function toolLines(tool, results, commands, pace) {
  const r = results.get(tool.call), line = `- *${String(tool.name).replace(/[*_`<>[\]]/g, "\\$&")}*: ${ended(r)}`;
  if (!commands) return [line];
  const output = r ? textOf(r.content) : "";
  const out = [line, "", ...(await block(await inputOf(tool, pace), pace))];
  if (!output.trim()) return out;
  return [...out, "", "Output:", "", ...(await block(output, pace))];
}
const stamp = (ms) => { if (!ms) return ""; const d = new Date(ms), t = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${t(d.getMonth() + 1)}-${t(d.getDate())} ${t(d.getHours())}:${t(d.getMinutes())}`; };
// Who wrote a turn: what Herdr sent by itself is not the owner's, though it came as theirs.
const author = (b, m) => (m.role === "bot" ? b.name : m.text.startsWith("[Herdr ") && !m.text.startsWith("[Herdr item #") ? "Herdr" : "You");

/**
 * The last `limit` messages of a chat, oldest first: [{ id, role, text (a line), at }]. `id` is what
 * `fork` takes. A turn that only used tools is none.
 */
export async function messages(b, chat, limit = 20) {
  if (!claude(b)) return [];
  const c = chats(b).find((x) => x.id === chat) ?? chatOf(b, chat), path = c?.id === chat ? await sessionFile(c.session) : null;
  if (!path) return [];
  const { said } = await turns(path, 400000, 20000);
  return said.filter((m) => m.text).map((m) => ({ id: m.id, role: m.role, text: oneLine(m.text), at: m.at })).slice(-limit);
}

const WARNING = "Secrets may remain: read this file before you share it.";
const holds = (commands) => `${commands ? "It holds what was written, and the tools' commands and output (long ones cut)." : "It holds what was written, and one line for each step of a tool: commands and their output are left out."} Known kinds of keys and passwords show as ${HIDDEN}; one said in plain words does not.`;

/**
 * A chat as Markdown: { markdown, cut }. `cut`: the oldest messages were left out. `commands`: the
 * tools' commands and output are in it too.
 */
export async function markdown(b, chat, { commands = false, pause = null } = {}) {
  if (!claude(b)) throw new Error("Only a Claude Code chat can be exported.");
  const c = chatNamed(b, chat);
  const path = await sessionFile(c.session);
  if (!path) throw new Error("Nothing has been said in this chat.");
  const { said, results, cut } = await turns(path, MOST, 60000, commands ? WHOLE : 0, pause);
  const out = [`# ${hide(c.title)}`, "", `${b.name} · exported ${stamp(Date.now())}`, "", `> ${WARNING}`, ">", `> ${holds(commands)}`, ""];
  if (cut) out.push("*Older messages are left out.*", "");
  let who = null, listing = false;
  const pace = pacer(pause);
  for (const m of said) {
    const name = author(b, m);
    if (name !== who) { out.push(`## ${name}${m.at ? ` · ${stamp(m.at)}` : ""}`, ""); who = name; listing = false; }
    if (m.text) { out.push((await hidden(m.text, pace)).text, ""); listing = false; }
    if (!m.tools.length) continue;
    // Steps one after another make one list.
    if (listing && !commands) out.pop();
    for (const tool of m.tools) out.push(...(await toolLines(tool, results, commands, pace)));
    out.push("");
    listing = true;
  }
  return { markdown: `${out.join("\n").trimEnd()}\n`, cut };
}

/** Writes the chat as a .md file in `folder` without replacing one; returns { path, cut }. */
export async function exportTo(b, chat, folder, { commands = false, pause = null } = {}) {
  const made = await markdown(b, chat, { commands, pause });
  const title = hide(chatNamed(b, chat).title);
  const stem = `${b.name} - ${title}`.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().replace(/\.+$/, "").slice(0, 80) || "chat";
  const dir = String(folder).replace(/\\/g, "/").replace(/\/+$/, "");
  for (let n = 1; n < 100; n++) {
    const path = `${dir}/${stem}${n > 1 ? ` (${n})` : ""}.md`;
    let there = null;
    try { there = await readTextFile(path); } catch { there = ""; } // too big to read: it is there
    if (there != null) continue;
    // Written beside its name and then given it: a write that fails half-way leaves nothing that looks whole.
    const part = `${dir}/.${uuid()}.part`;
    let moved;
    try {
      await writeTextFile(part, made.markdown, null);
      moved = await exec("mv", ["-n", "--", part, path]);
      if ((await exec("test", ["-e", part])).code !== 0) return { path, cut: made.cut };
    } catch (e) {
      await exec("rm", ["-f", "--", part]);
      throw e;
    }
    await exec("rm", ["-f", "--", part]);
    if (moved.code !== 0 && (await exec("test", ["-e", path])).code !== 0) throw new Error(moved.stderr.trim() || "Couldn't save the file.");
    // (The name was taken meanwhile: the next one.)
  }
  throw new Error("That folder already has many copies of this chat.");
}

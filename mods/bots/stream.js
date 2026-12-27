// A Claude bot's reply while it is being written.
//
// Claude Code (2.1.152 and on) gives each batch of finished lines to a MessageDisplay hook. A chat is
// started with a settings file of the mod's own whose hook puts every batch in a new file of its own;
// this reads those files and shows a message only while the saved conversation doesn't hold it. No node:
// the hook is a few lines of sh. Without it (an older Claude, hooks switched off, another agent, a
// chat started before this) nothing is written and a reply arrives whole, as before.
//
// Everything it writes is under ~/.herdr/bots-stream, a folder nothing else uses, one folder a chat,
// <slug>/<chat>/ (names encoded by `safe`):
//   <prompt>.<n>   one batch of the turn answering that prompt, n from 0, made once and never added to.
//                  Claude Code may run several hooks at once; none of them shares a file.
//   head           the prompt of the last batch; its time is when the chat last wrote.
//   settings.json  what the chat was started with.
// A batch file whose text has gone holds "x". An emptied file keeps its name, so numbers go on from it.
// Cleaning up only ever touches files with these names, at this depth.
//
// Text goes when its turn ends (Stop). A turn cut short has no Stop: its text goes when the next turn
// writes, when a poll finds the chat idle for a while, when the chat starts again or is closed
// or removed, or by a sweep once the chat has been quiet ten minutes. No process is left behind to do it.
// (That is the files. What a view has read of a finished reply stays until the saved one is drawn.)
//
// For the view:
//   const v = await poll(b, chat, items, { busy, room })  on a timer under five seconds while a chat is
//       shown. items: what S.transcript gave last; busy: the chat is working. v: another number when
//       partial() may answer differently; each reader keeps the last it saw and draws again when it
//       differs. In a chat a finished message is kept until `items` hold it, since the session file can
//       be written after the chat turns idle; one cut short goes five seconds after the conversation says
//       so. (Either goes after five minutes, should the saved copy never be told for the same.) In a room
//       nothing is given up on until polls have found it not working for five seconds (finished: thirty).
//   partial(b, chat, items, room)  [{ id, text, done, at, asked, before }], oldest first. Give it the
//       very items being drawn, in the same frame: then a reply is never on screen twice.
// A reply belongs to one asking (the prompt it answers). It is drawn where that asking is: before the
// item `before`, else after `items` (and, when `asked` is false, its question may still be on its way
// into them). It lasts until the copy that was saved is drawn, or a later asking has been answered.
// In a room, `items` are what this bot has posted there ({ text, at }, `line` on a status line of its) and `room` is { since }: when
// the oldest of its turns still open began, or null. busy must then count an open turn too: the room
// posts some seconds after the reply is done, and it must not go in between.
// Removing is done already: store.js calls clear() for New chat, Close and Remove.

import { home, readTextFile, writeTextFile } from "herdr";
import { exec, find, IS_WINDOWS } from "./win.js";
import { quiet } from "./bot.js";
import { withPermits } from "./permits.js";
import { ended, forget, partial as ofOpenCode } from "./opencode.js";

const SINCE = [2, 1, 152]; // the first Claude Code with MessageDisplay; an older one warns about it at every start
const GONE_AFTER = 5000; // idle this long and still not in the conversation: a message cut short was never saved
const DONE_GONE_AFTER = 30000; // in a room, a finished one is saved: the post that brings it may just be slow
const LOST = 5 * 60000; // in a chat: a saved copy not told for the same after this long won't be
const AWAY = 5000; // no look for this long: the chat was not being shown
const SAVED = 40; // a message being written is saved at the end: only the last this many are weighed
const SLACK = 5000; // how far apart may be when a batch was read and when a post or a turn was noted
const TRIES = 20; // numbers a batch tries past the free one, taken by hooks running at the same time
const MOST = 2000; // batches of one turn that are kept

// Only these are ever emptied or removed. $d: a chat's folder, bots-stream/<slug>/<chat> and no deeper.
const CHAT = `case $d in */.herdr/bots-stream/*/*/*) exit 0 ;; */.herdr/bots-stream/?*/?*) ;; *) exit 0 ;; esac
`;
// $1 is a batch file: <prompt>.<n>, a plain file.
const BATCH = `batch() {
  f=\${1##*/}
  case $f in *.*) ;; *) return 1 ;; esac
  case \${f%.*} in ""|*[!0-9A-Za-z-]*) return 1 ;; esac
  case \${f##*.} in ""|*[!0-9]*) return 1 ;; esac
  [ -f "$1" ] && [ ! -L "$1" ]
}
`;

// What both hooks read first: their input into $j, its prompt's id into $p.
const INPUT = `j=
while IFS= read -r l || [ -n "$l" ]; do j=$j$l; done
p=\${j#*'"prompt_id":"'}
p=\${p%%'"'*}
case $p in ''|*[!0-9A-Za-z-]*) exit 0 ;; esac
`;
// Claude Code waits for a MessageDisplay hook before it shows the lines, and nothing it does may reach
// the terminal. $1: the chat's folder, with a space after it (see `arg`). Builtins only. `head` is
// written first, so that text is never there without its time. A number is claimed with an empty file,
// then written: a write that fails leaves that one file.
export const HOOK = `exec >/dev/null 2>&1
PATH=/usr/bin:/bin:$PATH
umask 077
d=\${1% }
${CHAT}[ -d "$d" ] || exit 0
${INPUT}case $j in *'"agent_id":"'*) exit 0 ;; esac
s=\${j#*'"transcript_path":"'}
n=0
if [ -e "$d/$p.0" ]; then
  h=1
  while [ -e "$d/$p.$h" ]; do h=$((h * 2)); done
  n=$((h / 2))
  while [ $((h - n)) -gt 1 ]; do
    m=$(((n + h) / 2))
    if [ -e "$d/$p.$m" ]; then n=$m; else h=$m; fi
  done
  n=$h
fi
[ "$n" -lt ${MOST} ] || exit 0
# A turn's first batch: what earlier turns left is saved by now (one cut short ran no Stop).
if [ "$n" = 0 ]; then
  ${BATCH}for x in "$d"/*; do
    case \${x##*/} in "$p".*) continue ;; esac
    batch "$x" && echo x > "$x"
  done
fi
printf '%s\\n' "$p" > "$d/head"
set -C
t=0
until true > "$d/$p.$n"; do
  [ -e "$d/$p.$n" ] && [ "$t" -lt ${TRIES} ] || exit 0
  n=$((n + 1))
  t=$((t + 1))
done
set +C
printf '{"transcript_path":"%s","turn_id":"%s\\n' "\${s%%'"'*}" "\${j#*'"turn_id":"'}" > "$d/$p.$n"
exit 0
`;
// The turn is over and the conversation holds it: the reply doesn't stay in a second place. Only the
// files of its own prompt are emptied: run async (Claude Code names a Stop hook it waits for in its
// spinner), it may start long after its turn, when a queued one has written, and no other file says
// whether it is older. (An earlier turn cut short: the next turn's first batch takes its text.) It may
// also start before the last batch's hook has written, so it gives that a moment. Other turns' emptied
// files are removed.
export const STOP = `exec >/dev/null 2>&1
PATH=/usr/bin:/bin:$PATH
d=\${1% }
${CHAT}[ -d "$d" ] || exit 0
${INPUT}${BATCH}sleep 1
for x in "$d/$p".*; do batch "$x" && echo x > "$x"; done
set --
for x in "$d"/*; do
  batch "$x" || continue
  case \${x##*/} in "$p".*) continue ;; esac
  c=
  IFS= read -r c < "$x"
  [ "$c" = x ] && set -- "$@" "$x"
done
[ $# -eq 0 ] || rm -f -- "$@"
exit 0
`;

// Git's sh reads an argument with no space in it as a pattern: ' [ ] { } in a path (O'Brien) would
// change it. With a space it is taken as written; the scripts cut the space off again.
const arg = (path) => `${path} `;

// Any name as a folder name of letters, digits, _ - and ~ only: no two alike, and none a path or a
// pattern to anything that reads it.
const safe = (name) => String(name).replace(/[^A-Za-z0-9_-]/g, (c) => `~${c.charCodeAt(0).toString(16)}~`) || "~";
const root = () => `${home()}/.herdr/bots-stream`.replace(/\\/g, "/");
/** A chat's folder, and in it the settings that have its batches written. */
export function filesOf(b, chat) {
  const dir = `${root()}/${safe(b.slug)}/${safe(chat)}`;
  return { dir, settings: `${dir}/settings.json` };
}

const hook = (sh, script, dir, more) => [{ hooks: [{ type: "command", command: sh, args: ["-c", script, "herdr-stream", arg(dir)], timeout: 5, ...more }] }];
export const settingsFor = (sh, dir) => ({ hooks: { MessageDisplay: hook(sh, HOOK, dir), Stop: hook(sh, STOP, dir, { async: true }) } });

// ---- what is left on disk ----

// A chat's folder: this module's files in it, then the folder if that left it empty.
const REMOVE_ONE = `${BATCH}remove() {
  d=$1
  set --
  for x in "$d"/*; do
    case \${x##*/} in head|settings.json) [ -f "$x" ] && set -- "$@" "$x" ;; *) batch "$x" && set -- "$@" "$x" ;; esac
  done
  [ $# -eq 0 ] || rm -f -- "$@"
  [ ! -d "$d" ] || rmdir "$d" 2>/dev/null
}
`;
const START = `d=\${1% }
${CHAT}${REMOVE_ONE}remove "$d"
d=\${1% }
mkdir -p "$d" && chmod 700 "$d"`;
const REMOVE = `d=\${1% }
${CHAT}${REMOVE_ONE}remove "$d"
exit 0`;
const REMOVE_ALL = `s=\${1% }
case $s in */.herdr/bots-stream/*/*) exit 1 ;; */.herdr/bots-stream/?*) ;; *) exit 1 ;; esac
${REMOVE_ONE}for c in "$s"/*/; do [ -d "$c" ] && remove "\${c%/}"; done
[ ! -d "$s" ] || rmdir "$s" 2>/dev/null
exit 0`;
const EMPTY = `d=\${1% }
${CHAT}${BATCH}shift
for p in "$@"; do
  for x in "$d/$p".*; do
    batch "$x" || continue
    c=
    IFS= read -r c < "$x"
    case $c in '{'*) echo x > "$x" ;; esac
  done
done`;
// A chat that has not written for ten minutes: a turn cut short, or a terminal that was ended, ran no
// Stop. A turn still writing has a new `head` and keeps all it has; one silent for that long loses
// what it wrote, which is saved by then. $1: bots-stream itself.
const STALE = `r=\${1% }
case $r in */.herdr/bots-stream) ;; *) exit 1 ;; esac
find "$r" -mindepth 3 -maxdepth 3 -type f -name head -mmin +10 -exec sh -c '${BATCH}for h; do
  for x in "\${h%/head}"/*; do
    batch "$x" || continue
    c=
    IFS= read -r c < "$x"
    [ "$c" = x ] || echo x > "$x"
  done
done' sh {} +`;

const SWEEP_EVERY = 10 * 60000;
let swept = 0;
/** Empties the batches of chats gone quiet: at the app's start, then every ten minutes it is called in. */
export async function sweep() {
  if (Math.abs(Date.now() - swept) < SWEEP_EVERY) return; // either way: the clock may be set back
  swept = Date.now();
  await exec("sh", ["-c", STALE, "sh", arg(root())]);
}

/** Forgets a chat's reply and removes its files; with no chat, those of all the bot's chats. */
export async function clear(b, chat) {
  if (chat === undefined) await forget(b);
  else await ended(b, chat);
  if (chat === undefined) {
    for (const key of [...chats.keys()]) if (key.startsWith(`${b.slug}/`)) chats.delete(key);
    await exec("sh", ["-c", REMOVE_ALL, "sh", arg(`${root()}/${safe(b.slug)}`)]);
    return;
  }
  chats.delete(keyOf(b, chat));
  await exec("sh", ["-c", REMOVE, "sh", arg(filesOf(b, chat).dir)]);
}

// ---- starting ----

const versions = new Map(); // a claude's path -> [major, minor, patch]
async function versionOf(claude) {
  if (!versions.has(claude)) {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec((await exec(claude, ["--version"], { timeout: 10000 })).stdout);
    if (!m) return null;
    versions.set(claude, m.slice(1).map(Number));
  }
  return versions.get(claude);
}
const atLeast = (v, min) => Boolean(v) && (v[0] - min[0] || v[1] - min[1] || v[2] - min[2]) >= 0;

// Claude Code reads only the last --settings it is given, so ours and one already there become one.
async function together(value, ours, cwd) {
  const inline = value.trim().startsWith("{");
  const path = /^([A-Za-z]:)?[\\/]/.test(value) ? value : `${cwd}/${value}`;
  const had = JSON.parse(inline ? value : await readTextFile(path));
  const hooks = { ...had.hooks };
  for (const [event, list] of Object.entries(ours.hooks)) hooks[event] = [...(hooks[event] ?? []), ...list];
  return { ...had, hooks };
}

/**
 * The command line that starts Claude for a chat, with the reply written as it comes. `argv` as it
 * was when that can't be done; never throws, a chat starts either way.
 */
export async function launchArgs(b, chat, argv) {
  try {
    await sweep();
    const sh = IS_WINDOWS ? await find("sh") : "/bin/sh";
    if (!sh || !atLeast(await versionOf(argv[0]), SINCE)) return argv;
    const { dir, settings: file } = filesOf(b, chat);
    const end = argv.indexOf("--") < 0 ? argv.length : argv.indexOf("--");
    const flags = argv.slice(0, end), rest = argv.slice(end);
    // Claude's permission questions come to the chat too (permits.js); a chat starts without them.
    const own = settingsFor(sh, dir);
    let settings = await withPermits(own, sh, b, chat).catch(() => own);
    const at = flags.findIndex((a) => a === "--settings" || a.startsWith("--settings="));
    if (at >= 0) {
      const joined = flags[at].includes("=");
      settings = await together(joined ? flags[at].slice(flags[at].indexOf("=") + 1) : flags[at + 1], settings, b.home);
      flags.splice(at, joined ? 1 : 2);
    }
    // An empty folder: what an earlier run left is saved by now, or never will be.
    chats.delete(keyOf(b, chat));
    if ((await exec("sh", ["-c", START, "sh", arg(dir)])).code !== 0) return argv;
    const text = JSON.stringify(settings), now = await readTextFile(file);
    if (now !== text) await writeTextFile(file, text, now);
    return [...flags, "--settings", file, ...rest];
  } catch {
    return argv;
  }
}

// ---- reading ----

const chats = new Map(); // "slug/chat" -> what is known of its reply
const keyOf = (b, chat) => `${b.slug}/${chat}`;
let changes = 0; // one count for all chats: a cleared chat's next number is not one a reader has had
const fresh = () => ({ turns: new Map(), messages: new Map(), gone: new Set(), prompts: new Map(), left: false, idle: 0, polled: 0, late: false, said: "[]", version: ++changes });
const keep = (map, most) => { while (map.size > most) map.delete(map.keys().next().value); };
const read = async (path) => { try { return await readTextFile(path); } catch { return null; } };

// The same words, however they are wrapped.
const squash = (s) => String(s ?? "").replace(/\s+/g, "");

function take(state, prompt, line, now) {
  let d;
  try { d = JSON.parse(line); } catch { return; }
  if (typeof d?.message_id !== "string" || typeof d.delta !== "string" || !Number.isInteger(d.index)) return;
  state.left = true;
  if (state.gone.has(d.message_id)) return;
  let m = state.messages.get(d.message_id);
  if (!m) state.messages.set(d.message_id, (m = { id: d.message_id, prompt, session: String(d.transcript_path), parts: [], done: false, first: now, grew: now }));
  if (m.parts[d.index] === undefined) { m.parts[d.index] = d.delta; m.grew = now; }
  if (d.final) m.done = true;
  keep(state.messages, 50);
}
// The turn's batch files, from where the last look got to. One still being written has no line end yet:
// those after it are read now, and all of them again next time.
async function readTurn(state, dir, prompt, now) {
  let at = state.turns.get(prompt) ?? 0, waiting = false;
  for (let i = at; i < MOST; i++) {
    const line = await read(`${dir}/${prompt}.${i}`);
    if (line === null) break;
    if (!line.endsWith("\n")) { waiting = true; continue; }
    take(state, prompt, line, now);
    if (!waiting) at = i + 1;
  }
  state.turns.delete(prompt);
  state.turns.set(prompt, at);
}
// From its first line up to the first batch that is missing.
function textOf(m) {
  let text = "";
  for (let i = 0; i < m.parts.length && m.parts[i] !== undefined; i++) text += m.parts[i];
  return quiet(text).text.trimEnd();
}
function drop(state, id) {
  state.messages.delete(id);
  state.gone.add(id);
  keep(state.gone, 500);
}

// Text alone can't say which saved reply a message is: bots repeat themselves. But one saved above the
// line of the message's own prompt is certainly not it, however late the hook was or the view looked.
// $1: the session file, $2: the prompt. "found", then the replies above its line.
const ABOVE = `awk -v p="\\"promptId\\":\\"$2\\"" 'index($0,p){f=1;exit} /"type":"assistant"/ && match($0,/"uuid":"[^"]*"/){u=u substr($0,RSTART+8,RLENGTH-9) "\\n"} END{if(f)printf "found\\n%s",u}' "\${1% }"`;
async function lookUp(state) {
  for (const m of [...state.messages.values()]) {
    const known = state.prompts.get(m.prompt) ?? { older: null, tries: 0 };
    if (known.older || known.tries >= 10) continue;
    known.tries++;
    state.prompts.set(m.prompt, known);
    const [found, ...ids] = (await exec("sh", ["-c", ABOVE, "sh", arg(m.session), m.prompt], { timeout: 10000 })).stdout.split("\n");
    if (found.trim() === "found") known.older = new Set(ids.map((l) => l.trim()));
  }
  keep(state.prompts, 20);
}

// Whether `items` may hold this message already. When that is in doubt, it does: a preview that is
// missing is better than a reply shown twice.
function held(state, m, words, items) {
  if (words === "Noresponserequested.") return true;
  const older = state.prompts.get(m.prompt)?.older;
  // (Asked from every draw of a chat, so it reads no more of a long one than it has to.)
  const tail = [];
  for (let n = items.length - 1; n >= 0 && tail.length < SAVED; n--) {
    const i = items[n];
    if ((i.kind === "text" || i.kind === "limit" || i.kind === "error") && !older?.has(i.id.replace(/-\d+$/, ""))) tail.push(squash(i.text));
  }
  return tail.reverse().join("").includes(words); // one message may be saved as several blocks
}

// ---- one asking, one place ----

// The items that begin a turn. A message that reached a turn already running (`queued`) begins none.
const ASKS = new Set(["user", "sched", "mail", "worker"]);
const says = (i) => i.kind === "text" || i.kind === "limit";
// Whether the conversation says m's turn was cut off: then it may never have been saved.
function cutOff(m, items) {
  const asked = m.prompt ? items.findIndex((i) => i.prompt === m.prompt) : -1;
  return asked >= 0 && items.slice(asked + 1).some((i) => i.kind === "error" || (i.kind === "note" && i.text === "Interrupted") || (ASKS.has(i.kind) && !i.queued && i.prompt !== m.prompt));
}
// Where m's asking is in a chat: `asked` whether its question has been read, `next` the first asking
// after it (-1: none). A question not among the items is older than what was asked after the reply began
// to show.
function placeOf(m, items) {
  let mine = items.length - 1;
  while (mine >= 0 && items[mine].prompt !== m.prompt) mine--;
  let next = -1;
  for (let n = mine + 1; next < 0 && n < items.length; n++) {
    const i = items[n];
    if (ASKS.has(i.kind) && !i.queued && i.prompt !== m.prompt && (mine >= 0 || i.at > m.first)) next = n;
  }
  return { asked: mine >= 0, next };
}
// Every message with something to show, and `over`: "held" when `items` show it, "gone" when a later
// asking has taken its place, else "". A message cut short may have been saved, or not; it is given up
// only once what would show the saved copy has been read: a later asking in a chat, the end of its own
// turn in a room.
function weigh(state, items, room) {
  const all = [];
  for (const m of state.messages.values()) {
    const text = textOf(m), words = squash(text);
    if (words) all.push({ m, text, words, over: "", asked: false, before: null });
  }
  // Said in a room: by when it was posted as well as by its words (bots repeat themselves). A long
  // reply is posted cut to its end.
  // A turn cut short is posted as what was saved of it, quoted: all that had stopped growing by then
  // is shown there, or never will be.
  const posted = room ? items.filter((p) => !p.line).map((p) => ({ at: p.at, words: squash(p.text), cut: p.partial })) : [];
  const isPost = (x) => posted.some((p) => p.at >= x.m.first - SLACK && p.words && (p.cut ? x.m.grew <= p.at || p.words.includes(x.words) : x.m.done ? p.words.includes(x.words) || x.words.endsWith(p.words) : p.words === x.words));
  let upTo = -1; // in a room, what was said before a posted reply is over with it
  if (room) all.forEach((x, n) => { if (isPost(x)) upTo = n; });
  all.forEach((x, n) => {
    const { m } = x, later = all.slice(n + 1).some((y) => y.m.prompt !== m.prompt); // a later one is being written
    if (room) {
      // Its turn is over when no open one can be its own, and then: the bot is writing again, or at work
      // again after the room said something in place of a reply ("Stopped"). Until the post, it stays.
      if (room.since == null || m.grew < room.since - SLACK) m.ended ||= Date.now(); else m.ended = 0;
      // (A moment is given: the post is written just after its turn comes off the list.)
      const after = later || (room.since != null && items.some((p) => p.line && p.at >= m.grew));
      const over = m.ended > 0 && Date.now() - m.ended >= SLACK && after;
      // Before a posted one there is nothing more to come: posts are made in the order asked.
      x.over = n < upTo ? "gone" : n === upTo ? "held" : !m.done && over ? "gone" : "";
      return;
    }
    const { asked, next } = placeOf(m, items);
    x.asked = asked;
    x.before = next < 0 ? null : items[next].id;
    x.over = held(state, m, x.words, items) ? "held" : next >= 0 && ((later && !m.done) || items.slice(next + 1).some(says)) ? "gone" : "";
  });
  return all;
}

/** What is written and not in `items`, oldest first: [{ id, text, done, at, asked, before }]. */
export function partial(b, chat, items = [], room = null) {
  if (b.agent === "opencode") return ofOpenCode(b, chat, items, room); // its turns are not hooks'
  const state = chats.get(keyOf(b, chat));
  if (!state || state.late || !state.messages.size) return []; // nothing until a late look has sorted them
  const open = weigh(state, items, room).filter((x) => !x.over);
  // In a room only the newest of each asking: what a bot says on the way is not what gets posted.
  const shown = room ? open.filter((x, n) => !open.slice(n + 1).some((y) => y.m.prompt === x.m.prompt)) : open;
  return shown.map((x) => ({ id: x.m.id, text: x.text, done: x.m.done, at: x.m.first, asked: x.asked, before: x.before }));
}

/** Reads what has been written since. A number, another one once partial() may answer differently. */
export async function poll(b, chat, items = [], { busy = false, room = null, closed = false } = {}) {
  const key = keyOf(b, chat), { dir } = filesOf(b, chat), now = Date.now();
  const state = chats.get(key) ?? fresh();
  chats.set(key, state);
  state.late ||= now - state.polled >= AWAY;
  // In a room a reply is nowhere but here until it is posted, which may be a while after it is done: an
  // asking that was on screen before a look away keeps its newest message, to be judged like any other.
  const seen = new Set(room ? [...state.messages.values()].map((m) => m.prompt) : []);
  const head = String((await read(`${dir}/head`)) ?? "").trim();
  if (/^[0-9A-Za-z-]+$/.test(head) && !state.turns.has(head)) state.turns.set(head, 0);
  // The last two turns seen: a late hook of the one before may have set `head` back.
  for (const prompt of [...state.turns.keys()].slice(-2)) await readTurn(state, dir, prompt, now);
  keep(state.turns, 4);
  if (chats.get(key) !== state) return ++changes; // cleared meanwhile
  // What finished while no one looked is saved, maybe further back than `items` reach, and a preview of
  // it would sit under newer steps. Only a message still being written is kept: the newest. (And nothing
  // was found idle while nobody looked.)
  if (state.late) {
    const all = [...state.messages.values()], newest = all.at(-1)?.id;
    const last = new Map(all.map((m) => [m.prompt, m.id])); // of each asking: what a room shows
    for (const m of all) if (!(seen.has(m.prompt) && last.get(m.prompt) === m.id) && (m.done || m.id !== newest)) drop(state, m.id);
    if (room) state.idle = 0;
    state.late = false;
  }
  await lookUp(state);
  // One look that finds the chat idle gives nothing up: the status may flicker in a pause.
  if (busy) state.idle = 0; else state.idle ||= now;
  const rested = state.idle > 0 && now - state.idle >= GONE_AFTER;
  // Let go of what is over: saved for good, or idle so long that it never will be.
  const over = new Map(weigh(state, items, room).map((x) => [x.m.id, x.over]));
  for (const m of [...state.messages.values()]) {
    const how = over.get(m.id);
    // (With its terminal gone nothing more is saved: what was to be is on disk, and read by now.)
    const limit = room || closed ? (m.done ? DONE_GONE_AFTER : GONE_AFTER) : !m.done && cutOff(m, items) ? GONE_AFTER : LOST;
    const never = rested && now - state.idle >= limit && now - m.grew >= limit;
    if (how === "gone" || (how === "held" && (m.done || rested)) || never) drop(state, m.id);
  }
  // A turn cut short has no Stop: once there is nothing left to show from its files, they are emptied.
  if (rested && state.left && !state.messages.size) {
    state.left = false;
    await exec("sh", ["-c", EMPTY, "sh", arg(dir), ...state.turns.keys()]);
  }
  state.polled = Date.now();
  // Not what `items` hide: each reader has its own, and knows when they change.
  const said = JSON.stringify([...state.messages.values()].map((m) => [m.id, textOf(m), m.done, Boolean(state.prompts.get(m.prompt)?.older)]));
  if (said !== state.said) {
    state.said = said;
    state.version = ++changes;
  }
  return state.version;
}

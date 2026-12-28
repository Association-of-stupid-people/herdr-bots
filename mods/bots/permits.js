// What Claude Code asks, as data: its PermissionRequest hook gets every permission prompt, question
// and plan approval as it is shown, and takes a decision back while the dialog in the terminal stays
// usable (checked with 2.1.358). Answered there first, the hook's later words change nothing; refused
// there, Claude ends the hook. So a decision given here can only settle the request it was read from.
//
// A background helper is different: its dialog is drawn only when its hooks are done. So the hook
// holds a request only while somebody can answer it: never a helper's (it carries an agent_id), only
// while an app window that shows cards says it is there (.alive, see `beat`), and for a few minutes
// at most. Then it ends without a word and Claude's own dialog is what there is.
//
// These files are no protection from a bot that may already run commands: it can write an answer
// itself, as it can type into its terminal.
//
// ~/.herdr/bots-asks/<slug>/<chat>/ (names encoded by `safe`):
//   <pid>.<seconds>.req   the hook's input, there for as long as the hook waits
//   <pid>.<seconds>.claim made by whoever answers first, with the time: only that copy writes the .ans
//   <pid>.<seconds>.ans   one line, the decision (the hook takes it only with its newline there)
//   <pid>.<seconds>.took  left by the hook once it has handed that decision to Claude
// Nothing here decides anything by itself: with no .ans the hook ends without a word.

import { home, writeTextFile } from "herdr";
import { exec } from "./win.js";

/** The longest a hook waits for an answer from here (s). */
export const WAIT = 300;
/** How old the window's last `beat` may be (s) for a hook to wait; beat at least every ten. */
export const ALIVE = 30;
// A claim this old with no answer was left by a copy that died.
const CLAIMED = 10;
const MOST = 300000; // of one request that a listing reads

const safe = (name) => String(name).replace(/[^A-Za-z0-9_-]/g, (c) => `~${c.charCodeAt(0).toString(16)}~`) || "~";
const root = () => `${home()}/.herdr/bots-asks`.replace(/\\/g, "/");
export const dirOf = (b, chat) => `${root()}/${safe(b.slug)}/${safe(chat)}`;

// $1: the chat's folder, with a space after it (Git's sh would read a bare path with ' [ ] in it as a
// pattern), $2 WAIT, $3 ALIVE. stdout is the hook's answer to Claude: nothing but the decision may
// reach it.
export const HOOK = `exec 2>/dev/null
PATH=/usr/bin:/bin:$PATH
umask 077
d=\${1% }
wait=$2 fresh=$3
case $d in */.herdr/bots-asks/?*/?*) ;; *) exit 0 ;; esac
[ -d "$d" ] || exit 0
f=$d/$$.$(date +%s)
trap 'rm -f "$f.tmp" "$f.req" "$f.ans" "$f.claim"' 0
trap 'exit 0' HUP INT TERM
cat > "$f.tmp" || exit 0
# An app window that shows cards has said so lately. (Asked twice: on Windows the file can be missing
# for a moment while a window replaces it.)
alive() { said || { sleep 0.3; said; }; }
said() {
  at=
  IFS= read -r at < "\${d%/*/*}/.alive"
  case $at in ''|*[!0-9]*) return 1 ;; esac
  now=$(date +%s)
  [ $((now - at)) -lt "$fresh" ] && [ $((at - now)) -lt "$fresh" ]
}
alive || exit 0
# A helper's: its dialog shows only once its hooks are done.
grep -q '"agent_id":"' "$f.tmp" && exit 0
# What hooks that were ended left behind.
for x in "$d"/*; do
  n=\${x##*/}
  case \${n%%.*} in ''|*[!0-9]*) continue ;; esac
  case $n in *.took) continue ;; esac
  [ "$x" = "$f.tmp" ] || kill -0 "\${n%%.*}" || rm -f -- "$x"
done
mv -f "$f.tmp" "$f.req" || exit 0
start=$(date +%s)
n=0
while [ -f "$f.req" ]; do
  a=
  [ -f "$f.ans" ] && IFS= read -r a < "$f.ans" && { printf '%s\\n' "$a"; : > "$f.took"; exit 0; }
  sleep 0.5
  n=$((n + 1))
  [ $((n % 4)) -ne 0 ] || { alive && [ $(($(date +%s) - start)) -lt "$wait" ] || exit 0; }
done
exit 0
`;

/** Says that an app window that shows cards is there. The hooks wait only while it keeps saying so. */
export async function beat() {
  await exec("sh", ["-c", 'd=${1% }; mkdir -p "$d" && date +%s > "$d/.alive.$$" && mv -f "$d/.alive.$$" "$d/.alive"', "sh", `${root()} `]);
}

/** `settings` (as stream.js builds them) with the hook for a chat added, and the chat's folder made. */
export async function withPermits(settings, sh, b, chat) {
  const dir = dirOf(b, chat);
  await clear(b, chat); // what an earlier run of the chat left
  if ((await exec("sh", ["-c", 'mkdir -p "${1% }" && chmod 700 "${1% }"', "sh", `${dir} `])).code !== 0) return settings;
  const hook = { hooks: [{ type: "command", command: sh, args: ["-c", HOOK, "herdr-asks", `${dir} `, String(WAIT), String(ALIVE)], timeout: WAIT + 60 }] };
  return { ...settings, hooks: { ...settings.hooks, PermissionRequest: [...(settings.hooks?.PermissionRequest ?? []), hook] } };
}

// Every request of a bot whose hook still runs; what hooks that were ended left goes (their requests
// hold the whole of a command or a file). $1: the bot's folder, $3: CLAIMED. Each as
// "\\001<size>\\t<held>\\t<path>" and then its first part; held: somebody answered, or a copy died doing it.
const LIST = `d=\${1% }
case $d in */.herdr/bots-asks/?*) ;; *) exit 0 ;; esac
for x in "$d"/*/*; do
  [ -f "$x" ] || continue
  n=\${x##*/}
  case \${n%%.*} in ''|*[!0-9]*) continue ;; esac
  case $n in *.took) continue ;; esac
  kill -0 "\${n%%.*}" 2>/dev/null || rm -f -- "$x"
done
now=$(date +%s)
for f in "$d"/*/*.req; do
  [ -f "$f" ] || continue
  s=\${f%.req}
  held=0
  if [ -f "$s.ans" ]; then
    held=1
  elif [ -f "$s.claim" ]; then
    t=
    IFS= read -r t < "$s.claim"
    # (One that says no time was left mid-way, or is being made just now: no buttons either way.)
    case $t in ''|*[!0-9]*) held=1 ;; *) [ $((now - t)) -lt "$3" ] || held=1 ;; esac
  fi
  printf '\\001%s\\t%s\\t%s\\n' "$(($(wc -c < "$f")))" "$held" "$f"
  head -c "$2" "$f"
  printf '\\n'
done
true`;

const READ = new Map(); // slug → the requests of its last listing, by file
const parse = (raw) => { try { const d = JSON.parse(raw); return d?.hook_event_name === "PermissionRequest" && typeof d.tool_name === "string" ? d : null; } catch { return null; } };

/**
 * The requests waiting for a bot, oldest first: { file, chat (as encoded), name, pid, at (ms), tool,
 * input, big, held }. `big`: too large to have been read whole here (`input` is then null; `whole`
 * reads it). `held`: it can't be answered from here any more.
 */
export async function requests(b) {
  const r = await exec("sh", ["-c", LIST, "sh", `${root()}/${safe(b.slug)} `, String(MOST), String(CLAIMED)]);
  const out = [], had = READ.get(b.slug), now = new Map();
  READ.set(b.slug, now);
  for (const part of r.stdout.split("\x01").slice(1)) {
    const nl = part.indexOf("\n"), [size, held, file] = part.slice(0, nl).split("\t");
    const [, chat, name, pid, seconds] = /\/([^/]+)\/((\d+)\.(\d+))\.req$/.exec(file ?? "") ?? [];
    if (!name) continue;
    const body = part.slice(nl + 1).replace(/\n$/, ""), big = Number(size) > MOST;
    // A request seen before keeps its objects, so what was made of them isn't made again.
    const d = big ? null : had?.get(file)?.body === body ? had.get(file).d : parse(body);
    if (d) now.set(file, { body, d });
    const tool = d?.tool_name ?? (big ? /"tool_name":"([^"]+)"/.exec(body)?.[1] : null);
    if (!tool) continue;
    out.push({ file, chat, name, pid: Number(pid), at: Number(seconds) * 1000, tool, input: d?.tool_input ?? null, big, held: held === "1" });
  }
  return out.sort((x, y) => x.at - y.at || x.pid - y.pid);
}

/** The whole input of a request, or null when it is gone or too large for one read. */
export async function whole(file) {
  const r = await exec("cat", [file]);
  return r.code === 0 ? parse(r.stdout)?.tool_input ?? null : null;
}

// $1 a request's files without their ending, $2 its hook. 0: it took the answer, 2: it may still, 3: it
// is gone without it.
const TAKEN = 'took() { [ -f "$1.took" ] && rm -f -- "$1.took"; }; took "$1" && exit 0; [ -f "$1.req" ] && kill -0 "$2" 2>/dev/null && exit 2; took "$1" && exit 0; exit 3';

/** What became of the answer given to a request: "taken" | "waiting" | "gone". */
export async function taken(request) {
  const { code } = await exec("sh", ["-c", TAKEN, "sh", request.file.replace(/\.req$/, ""), String(request.pid)]);
  return code === 0 ? "taken" : code === 2 ? "waiting" : "gone";
}

/**
 * Gives a request its decision: { behavior: "allow" | "deny", message?, updatedInput? }. False when
 * another copy answered first. True only says it was written; `taken` tells what became of it.
 */
export async function decide(request, decision) {
  const stem = request.file.replace(/\.req$/, "");
  const text = `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } })}\n`;
  // (writeTextFile looks and then writes, so two copies could both find nothing there: the claim,
  // made only if it isn't there, says who writes.)
  if ((await exec("sh", ["-c", 'set -C; [ -f "$1.req" ] && { date +%s > "$1.claim"; } 2>/dev/null', "sh", stem])).code !== 0) return false;
  try { await writeTextFile(`${stem}.ans`, text, null); return true; }
  catch { await exec("rm", ["-f", `${stem}.claim`]); return false; }
}

/** Drops a request that is settled elsewhere: its hook ends without a word. */
export async function forget(request) {
  await exec("sh", ["-c", 'case $1 in */.herdr/bots-asks/*/*/*.req) rm -f -- "$1" "${1%.req}.ans" "${1%.req}.claim" "${1%.req}.took" ;; esac', "sh", request.file]);
}

/** A chat begun anew, closed or removed (with no chat: the whole bot): its requests go. */
export async function clear(b, chat) {
  const dir = chat === undefined ? `${root()}/${safe(b.slug)}` : dirOf(b, chat);
  await exec("sh", ["-c", 'd=${1% }; case $d in */.herdr/bots-asks/?*) rm -f -- "$d"/*.req "$d"/*.ans "$d"/*.claim "$d"/*.took "$d"/*.tmp "$d"/*/*.req "$d"/*/*.ans "$d"/*/*.claim "$d"/*/*.took "$d"/*/*.tmp ;; esac', "sh", `${dir} `]);
}

// The files and folders an "@" can name, for projects of any size. No drawing here.
//
// The script never holds the list: it is written straight to a file by git or find, and a search is
// one awk over that file that gives back its best few. Both run off the UI thread; what the script
// does for a keystroke is read at most `limit` lines.
//
// In a git work tree the list is `git ls-files`, so .git and ignored files are left out. Elsewhere it
// is find, without .git and the folders that are nearly always generated.

import { exec } from "./win.js";
import { home } from "herdr";

export const MOST = 100000, TTL = 60000;
const PRUNE = [".git", "node_modules", ".venv", "venv", "__pycache__", "target", ".next", ".cache"];

const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; return h.toString(36); };
export const listPath = (root) => `${home()}/.herdr/bots-state/files/${hash(root)}.txt`;

// ---- what counts as the same ----

/**
 * A name as it is matched: without its accents (composed or not), đ as d, in lower case. Only Latin
 * letters lose their marks.
 */
export const fold = (s) => String(s ?? "").normalize("NFD").replace(/([A-Za-z])[\u0300-\u036f]+/g, "$1").normalize("NFC").replace(/[đĐ]/g, "d").toLowerCase();

// The same as sed's rules, for the list: the script has no Unicode tables, so each letter is named.
const SED = (() => {
  const same = { d: ["đ", "Đ"] }, marks = [];
  for (const [from, to] of [[0xc0, 0x24f], [0x1e00, 0x1eff]]) {
    for (let c = from; c <= to; c++) {
      const ch = String.fromCharCode(c), base = fold(ch);
      if (/^[a-z]$/.test(base)) (same[base] ??= []).push(ch);
    }
  }
  for (let c = 0x300; c <= 0x36f; c++) marks.push(String.fromCharCode(c));
  // (A line of plain ASCII, most of them, is left alone at once.)
  return ["/[^ -~]/!b", ...Object.entries(same).map(([base, letters]) => `s/(${letters.join("|")})/${base}/g`), `s/([A-Za-z])(${marks.join("|")})+/\\1/g`].join("\n");
})();

// ---- the list ----

// $1 the folder, $2 the file to write, $3 the most paths, $4 the sed rules of \`fold\`. A line is
// "<folded path>\t<path>"; folders end with "/". Files changed lately come first, then the shortest
// paths, so that of equal matches the likelier one comes first.
const LIST = String.raw`root=$1 out=$2 most=$3 rules=$4 tab=$(printf '\t') tmp=$2.$$
mkdir -p "$(dirname "$out")" || exit 2
cd "$root" 2>/dev/null || exit 3
# (Its own working files go, however it ends.)
trap 'rm -f "$tmp".new "$tmp".paths "$tmp".all "$tmp".[0-9] "$tmp".[0-9].in' 0
trap 'exit 124' HUP INT TERM
git() { command git -c core.quotepath=off "$@"; }
# The files of the repository here, and of those inside it: $1 what to put before each, $2 how deep.
repo() {
  git ls-files -co --exclude-standard > "$tmp.$2" || return
  { git ls-files -d | sed 's/^/D/'; git ls-files -s | grep '^160000 ' | cut -f 2- | sed 's/^/L/'; sed 's/^/F/' "$tmp.$2"; } |
    PRE=$1 INSIDE=$tmp.$2.in awk '
      BEGIN { pre = ENVIRON["PRE"]; inside = ENVIRON["INSIDE"]; printf "" > inside }
      { kind = substr($0, 1, 1); p = substr($0, 2) }
      kind == "D" { no[p] = 1 }
      kind == "L" { no[p] = 1; print p "/" > inside }
      kind == "F" { if (p ~ /\/$/) print p > inside; else if (!(p in no)) print pre p }'
  [ "$2" -ge 3 ] && return
  while IFS= read -r d; do
    ( cd "./$d" 2>/dev/null && [ -e .git ] && repo "$1$d" $(($2 + 1)) ) </dev/null
  done < "$tmp.$2.in"
}
# (What changed lately is written down before the list is read against it.)
if command git rev-parse --is-inside-work-tree >/dev/null 2>&1 && ! command git check-ignore -q . 2>/dev/null; then
  git ls-files -m -o --exclude-standard > "$tmp.new" 2>/dev/null
  list() { repo "" 0; }
else
  walk() { find . \( PRUNE \) -prune -o -type f "$@" -print 2>/dev/null | sed 's|^[.]/||'; }
  walk -mtime -3 > "$tmp.new"
  list() { walk; }
fi
list | head -n "$most" |
  RECENT=$tmp.new awk '
    BEGIN { while ((getline line < ENVIRON["RECENT"]) > 0) lately[line] = 1 }
    {
      print ($0 in lately ? 0 : 1) "\t" length($0) "\t" $0
      n = split($0, p, "/"); d = ""
      for (i = 1; i < n; i++) { d = d p[i] "/"; if (!(d in seen)) { seen[d] = 1; print "1\t" length(d) "\t" d } }
    }' |
  LC_ALL=C sort -t "$tab" -k1,1n -k2,2n | cut -f 3- > "$tmp.paths" || exit 4
LC_ALL=C sed -E "$rules" "$tmp.paths" | paste - "$tmp.paths" > "$tmp.all" || exit 4
mv -f "$tmp.all" "$out" || exit 4
true`.replace("PRUNE", PRUNE.map((n) => `-name ${n}`).join(" -o "));

// Herdr's time limit ends the shell it started and leaves what that started running: the listing gets
// a limit of its own ($0, in seconds) that ends all of it. (macOS has no `timeout`: Herdr's alone there.)
const LIMITED = 'command -v timeout >/dev/null 2>&1 && exec timeout "$0" sh -c "$@"; exec sh -c "$@"';

// $1 the words (folded), $2 the most, $3 their letters as a pattern, then the list files. Prints
// "<rank>\t<file number>\t<path>", best first: 0 the name itself (with or without its ending), 1 its
// start, 2 a word's start, 3 inside it, 4 inside the path, 5 and 6 its letters in order, in the name
// and in the path. Every match has the letters in order, so grep throws out the rest first: it is many
// times as fast as awk at it.
const FIND = String.raw`Q=$1 M=$2 P=$3; shift 3; export Q M
f=0
for list do
  f=$((f + 1)); printf '\001%s\n' "$f"
  if [ -n "$P" ]; then LC_ALL=C grep -a -i -E -e "$P" "$list"; else head -n "$M" "$list"; fi
done | LC_ALL=C awk '
function among(s,   i, at) { for (i = 1; i <= nq; i++) { at = index(s, substr(q, i, 1)); if (!at) return 0; s = substr(s, at + 1) } return 1 }
BEGIN { q = ENVIRON["Q"]; nq = length(q); most = ENVIRON["M"] + 0 }
/^\001/ { f = substr($0, 2); next }
{
  t = index($0, "\t"); if (!t) next
  l = tolower(substr($0, 1, t - 1)); sub(/\/$/, "", l); b = l; sub(/.*\//, "", b); s = b; sub(/[.][^.]*$/, "", s)
  if (nq == 0) r = 0
  else if (b == q || s == q) r = 0
  else if ((i = index(b, q)) == 1) r = 1
  else if (i && substr(b, i - 1, 1) ~ /[^a-z0-9]/) r = 2
  else if (i) r = 3
  else if (index(l, q)) r = 4
  else if (among(b)) r = 5
  else if (among(l)) r = 6
  else next
  if (n[r] < most) hit[r, ++n[r]] = f "\t" substr($0, t + 1)
}
END { c = 0; for (r = 0; r <= 6 && c < most; r++) for (i = 1; i <= n[r] && c < most; i++) { print r "\t" hit[r, i]; c++ } }
'`;

/** The words as grep's pattern: each character taken as itself, anything between. */
const letters = (q) => [...q].map((c) => (/[\^$.|?*+()[\]{}]/.test(c) ? "\\" + c : c)).join(".*");
// Whether accents were typed, and whether a path has just those.
const composed = (s) => String(s).normalize("NFC").toLowerCase();
export const accented = (words) => fold(words) !== composed(words);
export const spells = (text, words) => composed(text).includes(composed(words));

/** One per copy of the mod. */
export function createFileIndex({ now = Date.now, ttl = TTL, limit: seconds = 55 } = {}) {
  const roots = new Map(); // folder -> { at, loading: promise | null, ready, failed }
  const slashes = (p) => String(p).replace(/\\/g, "/").replace(/(?<=[^:])\/+$/, "");

  /** Lists a folder again when its list is old. Resolves when the list is there; never rejects. */
  function refresh(root, { force = false } = {}) {
    root = slashes(root);
    const had = roots.get(root) ?? { at: 0, loading: null, ready: false, failed: false };
    roots.set(root, had);
    if (had.loading) return had.loading;
    if (!force && had.at && now() - had.at < ttl) return Promise.resolve();
    had.loading = exec("sh", ["-c", LIMITED, String(seconds), LIST, "sh", root, listPath(root), String(MOST), SED], { timeout: (seconds + 5) * 1000 }).then((r) => {
      had.at = now(); had.loading = null; had.failed = r.code !== 0;
      if (r.code === 0) had.ready = true;
    });
    return had.loading;
  }

  /**
   * The best matches in these folders: { entries: [{ root, rel, path, dir }], loading, failed }.
   * It does not wait for a listing under way (`loading`, then ask again); an old list is searched
   * while it is made anew.
   */
  async function search(folders, query, { limit = 50 } = {}) {
    const list = folders.map(slashes);
    let loading = false, failed = false;
    for (const root of list) {
      refresh(root);
      const r = roots.get(root);
      if (!r.ready && r.loading) loading = true;
      failed ||= r.failed;
    }
    const ready = list.filter((root) => roots.get(root).ready);
    if (!ready.length) return { entries: [], loading, failed };
    const words = String(query ?? "").replace(/[\r\n]/g, " ").slice(0, 200);
    // (No name has a backslash: one typed means a folder.)
    const typed = words.replace(/\\/g, "/"), plain = fold(typed);
    const out = await exec("sh", ["-c", FIND, "sh", plain, String(limit * 4), letters(plain), ...ready.map(listPath)]);
    const entries = [];
    for (const line of out.stdout.split("\n")) {
      const m = /^(\d+)\t(\d+)\t(.+)$/.exec(line.replace(/\r$/, ""));
      const root = m && ready[Number(m[2]) - 1];
      if (!root) continue;
      const rel = m[3], dir = rel.endsWith("/");
      entries.push({ root, rel, dir, path: `${root}/${dir ? rel.slice(0, -1) : rel}`, rank: Number(m[1]) });
    }
    // Typed with accents: of equal matches, the names that have just those come first.
    if (accented(typed)) entries.sort((x, y) => x.rank - y.rank || Number(!spells(x.rel, typed)) - Number(!spells(y.rel, typed)));
    entries.splice(limit);
    return { entries, loading, failed: failed || out.code !== 0 };
  }

  return { refresh, search };
}

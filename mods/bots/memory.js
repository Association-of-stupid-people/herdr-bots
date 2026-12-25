// What a bot knows: MEMORY.md as fact lines, the record of every change to it (with Undo),
// and the guard that keeps a bot from losing lines its owner did not ask it to forget.
//
// Kept outside the bot's home (store.js `stateDir`), so the bot can't rewrite it:
//   memory.last            MEMORY.md as last recorded
//   memory-history.jsonl   one row per change, oldest first:
//                          { id, at, by, source, added: [line], removed: [line], kept?: [line], of?: id, tidy?: {...} }
//                          by: "chat" (a turn of the bot) | "kept" (a line it took out, put back) | "owner"
//                              | "forget" (the bot, asked by its owner) | "undo" | "tidy"

import { exec } from "./win.js";
import { readTextFile, writeTextFile } from "herdr";
import { put, stateDir } from "./store.js";
import { uuid, MEMORY_CAP } from "./bot.js";

const BULLET = /^(\s*[-*]\s+)(.*)$/s; // "s": a fact may hold U+2028, which a plain "." stops at
const DATE = /^(\d{4}-\d{2}-\d{2})\s+/;
const FROM = /\s+·\s+from:\s+(.*)$/s;
/** How long a change stays in the history, and how many rows it keeps (Orca's limits). */
const KEEP_DAYS = 90, KEEP_ROWS = 1000;

const fold = (s) => String(s).toLowerCase().replace(/\s+/g, " ").trim();

/** The fact lines of a MEMORY.md: [{ index, line, text, date, from, key }]. A fact is a bullet line; `key` is its words without date or source. */
export function parseFacts(text) {
  return String(text ?? "").split(/\r?\n/).map((raw, index) => {
    const m = BULLET.exec(raw);
    if (!m || !m[2].trim()) return null;
    let body = m[2].trim(), date = null, from = "";
    const d = DATE.exec(body);
    if (d) { date = d[1]; body = body.slice(d[0].length); }
    const f = FROM.exec(body);
    if (f) { from = f[1].trim(); body = body.slice(0, f.index); }
    return { index, line: raw.trimEnd(), text: body.trim(), date, from, key: fold(body) };
  }).filter(Boolean);
}
export const keyOf = (line) => parseFacts(line)[0]?.key ?? null;
/** How many lines of MEMORY.md a chat is given: its fact lines. */
export const countFacts = (text) => parseFacts(text).length;

/** A value that reads like a password, key or token: such a line is never shown in full or put back by Undo. */
export const looksSecret = (line) => /\b(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{12,}|\b(pass(word)?|secret|token|api[-_ ]?key)\b\s*[:=]\s*\S{6,}|-----BEGIN [A-Z ]*PRIVATE KEY/i.test(String(line));

/** What changed between two versions, as fact lines: { added: [{ line, after }], removed: [{ line, after }] } (`after`: the fact line it followed, or null). */
export function change(before, after) {
  const a = parseFacts(before), b = parseFacts(after);
  const ka = new Set(a.map((f) => f.key)), kb = new Set(b.map((f) => f.key));
  const placed = (list) => list.map((f, i) => ({ line: f.line, key: f.key, after: i ? list[i - 1].line : null }));
  return { added: placed(b).filter((x) => !ka.has(x.key)), removed: placed(a).filter((x) => !kb.has(x.key)) };
}

/** A MEMORY.md with these fact lines taken out and these put in, each after the line it followed when that is still there, else after the last fact. */
export function apply(text, { added = [], removed = [] }) {
  const out = new Set(removed.map((r) => keyOf(r.line ?? r)).filter(Boolean));
  let lines = String(text ?? "").replace(/\n+$/, "").split("\n").filter((l) => { const k = keyOf(l); return !(k && out.has(k)); });
  for (const add of added) {
    const line = add.line ?? add, key = keyOf(line);
    if (!key || lines.some((l) => keyOf(l) === key)) continue;
    const afterKey = add.after ? keyOf(add.after) : null;
    let at = afterKey ? lines.findIndex((l) => keyOf(l) === afterKey) : -1;
    if (at < 0) for (let i = lines.length - 1; i >= 0; i--) if (keyOf(lines[i])) { at = i; break; }
    lines.splice(at < 0 ? lines.length : at + 1, 0, line);
  }
  return lines.join("\n") + "\n";
}

/** Records MEMORY.md as it stands: what the guard next compares against. */
export async function record(b, text) {
  await exec("mkdir", ["-p", stateDir(b)]);
  await put(`${stateDir(b)}/memory.last`, text);
}

const historyPath = (b) => `${stateDir(b)}/memory-history.jsonl`;

/** The changes to the bot's MEMORY.md, newest first, each with `undone` when a later Undo took it back. */
export async function history(b) {
  const rows = ((await readTextFile(historyPath(b))) ?? "").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const undone = new Set(rows.filter((r) => r.by === "undo" && r.of).map((r) => r.of));
  return rows.reverse().map((r) => ({ ...r, added: r.added ?? [], removed: r.removed ?? [], undone: undone.has(r.id) }));
}

/** Adds a row to the history and returns it. */
export async function log(b, row) {
  const full = { id: uuid().slice(0, 8), at: Date.now(), source: "", added: [], removed: [], ...row };
  await exec("mkdir", ["-p", stateDir(b)]);
  const path = historyPath(b);
  const had = ((await readTextFile(path)) ?? "").split("\n").filter(Boolean);
  const since = Date.now() - KEEP_DAYS * 86400000;
  const kept = had.filter((l) => { try { return JSON.parse(l).at >= since; } catch { return false; } }).slice(-(KEEP_ROWS - 1));
  await put(path, [...kept, JSON.stringify(full)].join("\n") + "\n");
  return full;
}

const forgetKeys = (text) => new Set(String(text ?? "").split("\n").map((l) => keyOf(BULLET.test(l) ? l : `- ${l}`)).filter(Boolean));

/**
 * Compares MEMORY.md with the copy last recorded, when the bot isn't working: fact lines that are
 * gone are put back where they were, unless the bot listed exactly those facts in memory/.forget at
 * its owner's request. `source`: what the bot was doing ("Home Chat", "Automation Morning digest").
 * Returns what the turn changed ({ added, removed, kept, id }), or null when nothing did.
 */
export async function guard(b, source = "") {
  const path = `${b.home}/MEMORY.md`;
  const now = await readTextFile(path);
  if (now == null) return null;
  const last = await readTextFile(`${stateDir(b)}/memory.last`);
  if (last == null) { await record(b, now); return null; }
  const forgetPath = `${b.home}/memory/.forget`;
  const forget = forgetKeys(await readTextFile(forgetPath));
  if (now === last && !forget.size) return null;
  const diff = change(last, now);
  const named = parseFacts(now).filter((f) => forget.has(f.key)).map((f) => ({ line: f.line }));
  const forgotten = [...diff.removed.filter((r) => forget.has(r.key)), ...named];
  const stale = diff.added.length ? await removedByOwner(b, diff.added) : [];
  const lost = diff.removed.filter((r) => !forget.has(r.key));
  let text = now;
  if (named.length || stale.length) text = apply(text, { removed: [...named, ...stale] });
  diff.added = diff.added.filter((x) => !stale.includes(x));
  if (lost.length) text = apply(text, { added: lost });
  if (text !== now) { try { await writeTextFile(path, text, now); } catch { return null; } } // changed meanwhile: next time
  if (forget.size) await exec("rm", ["-f", forgetPath]);
  await record(b, text);
  // A line added from outside the owner's own chat says where it came from (Orca's " · from: ").
  let row = null;
  if (diff.added.length) row = await log(b, { by: "chat", source, added: diff.added.map((x) => x.line) });
  if (forgotten.length) row = await log(b, { by: "forget", source, removed: forgotten.map((x) => x.line) });
  if (lost.length) await log(b, { by: "kept", source, kept: lost.map((x) => x.line) });
  return diff.added.length || forgotten.length || lost.length ? { added: diff.added.length, removed: forgotten.length, kept: lost.length, id: row?.id ?? null } : null;
}

// Of these added lines, the ones the owner took out (or had forgotten) today, word for word, date
// and all: a chat at work since before then wrote its old copy back. Added again later, it stays.
async function removedByOwner(b, added) {
  const rows = await history(b), since = Date.now() - 86400000;
  return added.filter((x) => {
    const line = x.line.trim();
    const last = rows.find((r) => r.at >= since && [...r.added, ...r.removed].some((l) => l.trim() === line));
    return Boolean(last) && (last.by === "owner" || last.by === "forget") && last.removed.some((l) => l.trim() === line);
  });
}

// What isn't a fact line: headings and prose.
const prose = (text) => String(text ?? "").split(/\r?\n/).filter((l) => l.trim() && !keyOf(l)).join("\n");
/**
 * Unsaved words and what the file holds now, in one: `base` is what the words started from. A memory whose
 * other change is in its facts only takes those in; anything else is put under, for the person to sort out.
 */
export function keepBoth(file, base, mine, theirs) {
  if (file === "MEMORY.md" && prose(theirs) === prose(base)) return apply(mine, change(base, theirs));
  return `${mine.replace(/\n*$/, "")}\n\n<!-- The version on disk: -->\n\n${theirs}`;
}

/** The owner's own change to MEMORY.md (the editor, a fact added, edited or forgotten in the list): written, recorded, and it stands. */
export async function ownerWrite(b, text, how = "You, in Settings") {
  const path = `${b.home}/MEMORY.md`;
  const before = (await readTextFile(path)) ?? "";
  const next = text.endsWith("\n") || !text ? text : `${text}\n`;
  if (next === before) return;
  await put(path, next);
  const diff = change(before, next);
  if (diff.added.length || diff.removed.length) await log(b, { by: "owner", source: how, added: diff.added.map((x) => x.line), removed: diff.removed.map((x) => x.line) });
  await record(b, next);
}

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** The owner adds a fact from the list: "- <today> <words>". */
export async function addFact(b, words) {
  const text = String(words).replace(/\s+/g, " ").trim();
  if (!text) return;
  const before = (await readTextFile(`${b.home}/MEMORY.md`)) ?? "";
  if (countFacts(before) >= MEMORY_CAP) throw new Error(`Memory is full (${MEMORY_CAP} lines). Forget something first.`);
  await ownerWrite(b, apply(before, { added: [{ line: `- ${today()} ${text}`, after: null }] }));
}
/** The owner rewrites one fact's words; its date and source stay. */
export async function editFact(b, fact, words) {
  const text = String(words).replace(/\s+/g, " ").trim();
  if (!text || fold(text) === fact.key) return;
  const before = (await readTextFile(`${b.home}/MEMORY.md`)) ?? "";
  const line = `- ${fact.date ? `${fact.date} ` : ""}${text}${fact.from ? ` · from: ${fact.from}` : ""}`;
  await ownerWrite(b, before.split("\n").map((l) => (l.trimEnd() === fact.line ? line : l)).join("\n"));
}
/** The owner forgets one fact. */
export async function forgetFact(b, fact) {
  const before = (await readTextFile(`${b.home}/MEMORY.md`)) ?? "";
  await ownerWrite(b, apply(before, { removed: [{ line: fact.line }] }));
}

/**
 * Takes one change back: the lines it added leave (when they still read the same), the lines it
 * removed return (when nothing says the same now). Lines a later change touched are left alone.
 */
export async function undo(b, id) {
  const row = (await history(b)).find((r) => r.id === id);
  const stale = new Error("Nothing left to undo: those lines changed since.");
  if (!row || row.undone || row.by === "kept") throw stale;
  if ([...row.added, ...row.removed].some(looksSecret)) throw new Error("This change holds something that looks like a secret, so it can't be undone here. Edit the file instead.");
  const path = `${b.home}/MEMORY.md`;
  const now = (await readTextFile(path)) ?? "";
  const facts = parseFacts(now), have = new Set(facts.map((f) => f.key));
  const takeOut = row.added.filter((l) => facts.some((f) => f.line.trim() === l.trim()));
  const putBack = row.removed.filter((l) => { const k = keyOf(l); return k && !have.has(k); });
  if (!takeOut.length && !putBack.length) throw stale;
  const text = apply(now, { added: putBack.map((line) => ({ line, after: null })), removed: takeOut.map((line) => ({ line })) });
  await writeTextFile(path, text, now);
  await record(b, text);
  await log(b, { by: "undo", of: id, source: "You", added: putBack, removed: takeOut });
}

/** The bot's topic files: memory/*.md, without the archive and the journal: [{ name, lines }]. */
export async function topicFiles(b) {
  const r = await exec("sh", ["-c", '[ -e "$1/memory" ] && { ls "$1/memory" >/dev/null || exit 2; }; cd "$1/memory" 2>/dev/null || exit 0; for f in *.md; do [ -f "$f" ] && printf "%s\\t%s\\n" "$f" "$(wc -l < "$f" | tr -d " ")"; done; true', "sh", b.home]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "the memory folder can't be listed");
  return r.stdout.split("\n").filter(Boolean).map((l) => { const [name, lines] = l.split("\t"); return { name, lines: Number(lines) || 0 }; });
}

/** A history row's title, as Orca words it. */
export function titleOf(row) {
  const short = (l) => { const f = parseFacts(l)[0]; const t = looksSecret(l) ? "(a secret-looking line)" : f ? f.text : String(l).trim(); return t.length > 90 ? `${t.slice(0, 89)}…` : t; };
  const a = row.added.length, r = row.removed.length;
  if (row.by === "tidy") return `Tidied ${a + r} ${a + r === 1 ? "line" : "lines"}`;
  if (row.by === "kept") return `Kept ${(row.kept ?? []).length === 1 ? "a line" : `${(row.kept ?? []).length} lines`} a chat took out`;
  if (row.by === "undo") return a + r === 1 ? `Undid: ${short(row.added[0] ?? row.removed[0])}` : `Undid ${a + r} lines`;
  if (a === 1 && r === 1) return `Edited: ${short(row.added[0])}`;
  if (a === 1 && !r) return `Added: ${short(row.added[0])}`;
  if (r === 1 && !a) return `Forgot: ${short(row.removed[0])}`;
  if (a && !r) return `Added ${a} lines`;
  if (r && !a) return `Forgot ${r} lines`;
  return `Changed ${a + r} lines`;
}
/** A history row's second line: who made the change. */
export function sourceOf(row) {
  if (row.by === "tidy") return "Tidy-up · Undo puts back all of its MEMORY.md changes";
  if (row.by === "owner") return row.source || "You, in Settings";
  if (row.by === "forget") return `Forget, from ${row.source || "a chat"}`;
  if (row.by === "undo") return "You, with Undo";
  return row.source ? `Chat "${row.source}"` : "A chat";
}

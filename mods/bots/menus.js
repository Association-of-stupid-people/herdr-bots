// The "@" and "/" menus of the message box: what the text before the caret asks for, what matches,
// in which order, and what picking it puts in the box. No drawing and no keys here.
//
// An entry: { kind, label, detail, insert }, kind "command" | "skill" for "/" and
// "bot" | "item" | "chat" | "file" | "folder" for "@".

import { exec } from "./win.js";
import { home } from "herdr";
import { fold, accented, spells } from "./fileindex.js";

// ---- what is asked for ----

/**
 * { kind: "command" | "skill" | "mention", query, start } for the text before the caret, or null.
 * "command": a "/" that begins the message (commands and skills); "skill": a "/" further on.
 */
export function triggerOf(before) {
  const text = String(before ?? "");
  const lead = /^\/([\w:-]*)$/.exec(text);
  if (lead) return { kind: "command", query: lead[1], start: 0 };
  // (?<=\s) keeps out an address ("a@b") and a path ("a/b").
  const at = /(?:^|(?<=\s))@([^\s@]*)$/.exec(text);
  if (at) return { kind: "mention", query: at[1], start: at.index };
  const mid = /(?<=\s)\/([\w:-]*)$/.exec(text);
  if (mid) return { kind: "skill", query: mid[1], start: mid.index };
  return null;
}

/** The box after picking `entry`: { text, caret }. `caret`: where it was (default: the end). */
export function apply(text, trigger, entry, caret = text.length) {
  const tail = text.slice(caret), put = `${entry.insert}${/^\s/.test(tail) ? "" : " "}`;
  return { text: `${text.slice(0, trigger.start)}${put}${tail}`, caret: trigger.start + put.length + (/^\s/.test(tail) ? 1 : 0) };
}

// ---- order ----

// Every letter of q, in order.
const among = (s, q) => { let at = 0; for (const c of q) { at = s.indexOf(c, at) + 1; if (!at) return false; } return true; };
/** How well `text` matches `query`: 0 (the same) to 5, or -1 for no match. */
export function score(text, query) {
  const s = fold(text), q = fold(query);
  if (!q) return 0;
  if (s === q) return 0;
  const at = s.indexOf(q);
  if (at === 0) return 1;
  if (at > 0) return /[\s/_.:#-]/.test(s[at - 1]) || /[\s/_.:#-]/.test(q[0]) ? 2 : 3;
  return among(s, q) ? 4 : -1;
}
// { entry, best, miss, n } for each that matches, best first: by score, then (accents typed) those that
// have just those, then as given. `rest`: what a match on a later key than the first costs.
function hits(list, query, keys, rest) {
  const out = [], marked = accented(query);
  list.forEach((entry, n) => {
    let best = Infinity, miss = 1;
    keys(entry).forEach((key, k) => {
      let s = score(key, query);
      if (s < 0) return;
      s += k ? rest : 0;
      const off = marked && !spells(key, query) ? 1 : 0;
      if (s < best || (s === best && off < miss)) { best = s; miss = off; }
    });
    if (best < Infinity) out.push({ entry, best, miss, n });
  });
  return out.sort((x, y) => x.best - y.best || x.miss - y.miss || x.n - y.n);
}
/** The entries that match, best first, at most `limit`. `keys(entry)`: what to match, the name first. */
export const rank = (list, query, keys = (e) => [e.label, e.detail], limit = 50) => hits(list, query, keys, 5).slice(0, limit).map((h) => h.entry); // the name beats the rest

// ---- "/" ----

// Claude Code's own commands. `screen`: it opens a dialog only its terminal can work.
const CLAUDE = [["clear", "Clear the conversation"], ["compact", "Summarize and compact the conversation"], ["context", "Show context usage"], ["cost", "Show token usage and cost"],
  ["init", "Write a CLAUDE.md for this folder"], ["review", "Review the current changes"], ["help", "Show available commands", true], ["model", "Choose the model", true], ["effort", "Choose reasoning effort", true],
  ["mcp", "Manage MCP servers", true], ["memory", "Edit memory files", true], ["permissions", "Manage permission rules", true], ["agents", "Manage subagents", true], ["config", "Open settings", true],
  ["status", "Show session status", true], ["resume", "Resume an earlier conversation", true], ["rewind", "Rewind the conversation", true], ["export", "Export the conversation", true], ["add-dir", "Add a working directory", true]];
const OPENCODE = [["models", "Choose the model", true], ["agents", "Choose the agent", true], ["sessions", "Switch sessions", true], ["help", "Show help", true]];
/** The built-in commands of a bot's agent ([] when they aren't known). */
export const builtins = (agent) => (agent === "claude" ? CLAUDE : agent === "opencode" ? OPENCODE : [])
  .map(([name, detail, screen]) => ({ kind: "command", label: `/${name}`, detail, insert: `/${name}`, screen: Boolean(screen), source: "built-in" }));

// Every SKILL.md and command file of the given folders, each with its description, in one process.
const SCAN = `while [ $# -ge 2 ]; do
  kind=$1 dir=$2; shift 2
  [ -d "$dir" ] || continue
  printf '@%s\\t%s\\n' "$kind" "$dir"
  if [ "$kind" = skill ]; then find -L "$dir" -mindepth 2 -maxdepth 2 -name SKILL.md; else find -L "$dir" -maxdepth 3 -name '*.md'; fi 2>/dev/null | head -n 300 |
  while IFS= read -r f; do printf '%s\\0' "$f"; done |
  xargs -0 awk 'FNR == 1 { print FILENAME; front = /^---/; next } front && /^---/ { front = 0 } front && /^description:/ { sub(/^description:[ \\t]*/, ""); print "\\t" substr($0, 1, 300); front = 0 }' /dev/null 2>/dev/null
done
true`;

/** What the lines of that scan say: skills first, the bot's own before the person's of the same name. */
export function parseScan(stdout) {
  const out = [];
  let kind = "", dir = "", last = null;
  for (const raw of String(stdout).split("\n")) {
    const line = raw.replace(/\r$/, "");
    const head = /^@(skill|command)\t(.+)$/.exec(line);
    if (head) { kind = head[1]; dir = head[2]; last = null; continue; }
    if (line.startsWith("\t")) { if (last) last.detail = line.slice(1).trim().replace(/^(["'])(.*)\1$/, "$2").replace(/^[|>]-?$/, ""); continue; }
    if (!line || !dir) continue;
    // Below the folder that was asked for, however the shell writes it.
    const parts = line.split("/"), tail = kind === "skill" ? parts.slice(-2, -1) : parts.slice(parts.lastIndexOf("commands") + 1);
    const name = tail.join(":").replace(/\.md$/i, "");
    last = null;
    if (!name || out.some((e) => e.label === `/${name}`)) continue;
    last = { kind: kind === "skill" ? "skill" : "command", label: `/${name}`, detail: "", insert: `/${name}`, screen: false, source: dir.startsWith(`${home().replace(/\\/g, "/")}/.claude/`) ? "yours" : "bot" };
    out.push(last);
  }
  return out;
}

const scans = new Map(); // bot folder -> { at, entries }
/** The "/" entries of a bot: its agent's commands, then the skills and commands of its folder and of the person's. */
export async function slashEntries(b, agent, { now = Date.now() } = {}) {
  if (agent !== "claude") return builtins(agent);
  let had = scans.get(b.home);
  if (!had || now - had.at > 60000) {
    const own = String(b.home).replace(/\\/g, "/"), person = home().replace(/\\/g, "/");
    const r = await exec("sh", ["-c", SCAN, "sh", "skill", `${own}/.claude/skills`, "command", `${own}/.claude/commands`, "skill", `${person}/.claude/skills`, "command", `${person}/.claude/commands`]);
    had = { at: now, entries: parseScan(r.stdout) };
    scans.set(b.home, had);
  }
  return [...had.entries, ...builtins(agent)];
}
/** Those of them for this trigger, in order. */
export const slashMatches = (entries, trigger, limit = 50) => rank(trigger.kind === "skill" ? entries.filter((e) => e.kind === "skill") : entries, trigger.query, (e) => [e.label.slice(1), e.detail], limit);

// ---- "@" ----

// The forms Claude Code 2.1.358 takes a file from. "#" starts a line range even between quotes, and a
// quote can't be quoted: for those the path is written out, and Claude reads it itself.
const quoted = (path) => (/^[\p{L}\p{M}\p{N}_./-]+$/u.test(path) ? `@${path}` : /[#"\r\n]/.test(path) ? `[File: ${path.replace(/[\r\n]+/g, " ")}]` : `@"${path}"`);
/** A file or folder found by fileindex.js, as the bot would name it: from its own folder when inside. */
export function fileEntry(b, f) {
  const own = `${String(b.home).replace(/\\/g, "/")}/`, path = f.path.startsWith(own) ? f.path.slice(own.length) : f.path;
  const label = f.rel.replace(/\/$/, "").split("/").pop();
  return { kind: f.dir ? "folder" : "file", label: f.dir ? `${label}/` : label, detail: f.rel, path: f.path, insert: quoted(f.dir ? `${path}/` : path) };
}

export const botEntries = (bots, me) => bots.filter((x) => x.slug !== me).map((x) => ({ kind: "bot", label: x.name, detail: x.slug, slug: x.slug, insert: `@${x.name}` }));
export const itemEntries = (items) => (items ?? []).filter((i) => i.status !== "canceled").map((i) => ({ kind: "item", label: `#${i.n} ${i.title}`, detail: String(i.status ?? "").replace(/_/g, " "), n: i.n, insert: `#${i.n}` }));
export const chatEntries = (chats, current) => (chats ?? []).filter((c) => c.id !== current).map((c) => ({ kind: "chat", label: c.title || "Untitled chat", detail: "chat", id: c.id, insert: `[chat: ${String(c.title || c.id).replace(/[\[\]]/g, "")}]` }));

// The strength of a name's score, on the scale the file search ranks by (fileindex.js).
const AS_FILE = [0, 1, 2, 3, 5];

/**
 * The "@" list: bots, chats, items and files together, the strongest matches first whatever they are.
 * At equal strength: a file in `recent` (paths used lately), then bots, chats and items, then the other
 * files as the index gave them. `files`: what the index found. With nothing typed, only a few of each
 * name.
 */
export function mentions(trigger, { b, bots = [], items = [], chats = [], chat = null, files = [], recent = [], limit = 50 }) {
  const q = trigger.query, few = q ? limit : 5;
  const named = (list, keys) => hits(list, q, keys, 0).slice(0, few);
  const names = [...named(botEntries(bots, b.slug), (e) => [e.label, e.detail]), ...named(chatEntries(chats, chat), (e) => [e.label]), ...named(itemEntries(items), (e) => [e.label, String(e.n)])]
    .sort((x, y) => x.best - y.best || x.miss - y.miss).slice(0, q ? 12 : 15);
  const used = new Set(recent.map((p) => String(p).replace(/\\/g, "/")));
  const all = [
    ...names.map((h) => ({ entry: h.entry, tier: q ? AS_FILE[h.best] : 0, group: 1 })),
    ...files.map((f) => ({ entry: fileEntry(b, f), tier: q ? f.rank ?? 0 : 0, group: used.has(f.path) ? 0 : 2 })),
  ];
  return all.sort((x, y) => x.tier - y.tier || x.group - y.group).slice(0, limit).map((h) => h.entry); // (sort keeps the order within)
}

/**
 * Wraps a slow search so that only the newest question is worked on: while one runs, later ones wait
 * and all but the last are dropped. The dropped and the outdated resolve to null.
 */
export function latest(fn) {
  let newest = 0, running = Promise.resolve();
  return (...args) => {
    const mine = ++newest;
    const next = running.then(async () => {
      if (mine !== newest) return null;
      const result = await fn(...args);
      return mine === newest ? result : null;
    });
    running = next.catch(() => {});
    return next;
  };
}

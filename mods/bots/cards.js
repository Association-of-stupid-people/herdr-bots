// A conversation as typed cards: what each step of an agent was, what it did and what came back.
// No drawing here.
//
// A Deck takes a session's lines as they come and keeps one card per thing to show:
//   { id, kind, at, ... }, kind one of
//   "command" | "diff" | "task" | "tool" | "ask" | "plan" | "todos"   steps: they have `status` and `label`
//   "thinking" | "error" | "compact" | "text" | "user"
// A "user" card's `text` is what was said, without what was added on the way; one that is Herdr's own
// (a schedule, mail from a bot, an item's answer) keeps its "[Herdr …]" words and says `raw`. store.js
// draws these as other things: lay the two together (merge) rather than draw a deck's user cards.
// A step's status: "running" | "done" | "failed" | "denied" | "stopped".
// Ids are those of store.js's transcript (<line uuid>-<block>), so the two can be laid together (merge).
// Everything a card holds is bounded; the whole of an output is read from the file on demand (fullOf).
//
// Claude Code is the one agent read so far. Another agent needs only a function (entry, deck) that
// calls deck.say, deck.think, deck.call, deck.result, deck.fail, deck.note and deck.endTurn.

import { exec } from "./win.js";
import { quiet } from "./bot.js";
import { CONTEXT } from "./store.js";

export const LIMITS = { label: 140, input: 4000, output: 4000, thinking: 4000, plan: 8000, text: 16000, diffLines: 400, diffLine: 500, files: 20, cards: 3000, lines: 2000, full: 1000000 };

const STEPS = new Set(["command", "diff", "task", "tool", "ask", "plan", "todos"]);
export const isStep = (card) => STEPS.has(card?.kind);

const base = (p) => String(p ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop();
const clip = (s, n = LIMITS.label) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
/** At most `n` characters of a text: its beginning and its end, and how much is left out. */
export function bound(text, n) {
  const s = String(text ?? "");
  if (s.length <= n) return { text: s, size: s.length, cut: false };
  const head = Math.floor(n * 0.75), tail = n - head;
  return { text: `${s.slice(0, head)}\n… ${s.length - n} characters left out …\n${s.slice(-tail)}`, size: s.length, cut: true };
}

// ---- what a tool call is ----

const COMMANDS = new Set(["bash", "powershell", "shell", "run_command", "exec_command"]);
const EDITS = new Set(["edit", "multiedit", "write", "notebookedit"]);
const KINDS = { agent: "task", task: "task", askuserquestion: "ask", exitplanmode: "plan", todowrite: "todos" };
export const kindOfTool = (name) => { const n = String(name ?? "").toLowerCase(); return COMMANDS.has(n) ? "command" : EDITS.has(n) ? "diff" : KINDS[n] ?? "tool"; };

// The group a step counts under in a run of them: [while running, once done, when it failed, one, many].
const WORDS = {
  read: ["Reading", "Read", "Couldn't read", "file", "files"],
  edit: ["Editing", "Edited", "Couldn't edit", "file", "files"],
  write: ["Writing", "Wrote", "Couldn't write", "file", "files"],
  search: ["Searching for", "Searched for", "Couldn't search for", "search", "searches"],
  run: ["Running", "Ran", "Failed", "command", "commands"],
  fetch: ["Fetching", "Fetched", "Couldn't fetch", "page", "pages"],
  web: ["Searching the web for", "Searched the web for", "Couldn't search the web for", "web search", "web searches"],
  helper: ["Helper working on", "Helper finished", "Helper failed", "helper", "helpers"],
  ask: ["Asking", "Asked", "Couldn't ask", "question", "questions"],
  plan: ["Waiting for the plan to be approved", "Plan approved", "Plan not approved", "plan", "plans"],
  todos: ["Updating the task list", "Updated the task list", "Couldn't update the task list", "task list update", "task list updates"],
  tool: ["Using", "Used", "Failed", "tool", "tools"],
};
const GROUPS = { read: "read", notebookread: "read", grep: "search", glob: "search", webfetch: "fetch", websearch: "web", write: "write", edit: "edit", multiedit: "edit", notebookedit: "edit" };
const groupOf = (name, kind) => (kind === "command" ? "run" : kind === "task" ? "helper" : kind === "ask" || kind === "plan" || kind === "todos" ? kind : GROUPS[String(name ?? "").toLowerCase()] ?? "tool");
/** `mcp__github__get_issue` is "github · get issue". */
export const toolName = (name) => { const n = String(name ?? "tool"), m = /^mcp__(.+?)__(.+)$/.exec(n); return m ? `${m[1]} · ${m[2].replace(/_/g, " ")}` : n; };
const pathOf = (input) => String(input?.file_path ?? input?.notebook_path ?? input?.path ?? "");
// What the label names: the file, the command, the search.
function targetOf(group, name, input) {
  const i = input ?? {};
  if (group === "read" || group === "edit" || group === "write") return base(pathOf(i));
  if (group === "run") return clip(i.description || i.command);
  if (group === "search") return clip(i.pattern, 80);
  if (group === "fetch") return clip(String(i.url ?? "").replace(/^[a-z]+:\/\//i, ""), 80);
  if (group === "web") return clip(i.query, 80);
  if (group === "helper") return clip(i.description || i.prompt, 80);
  if (group === "ask") return clip(i.questions?.[0]?.question, 100);
  if (group === "plan" || group === "todos") return "";
  return toolName(name);
}
function labelOf(card) {
  const w = WORDS[card.group];
  if (card.status === "stopped") return clip(`Stopped: ${w[0].toLowerCase()} ${card.target}`);
  if (card.status === "denied" && card.group !== "plan") return clip(`Not allowed: ${w[0].toLowerCase()} ${card.target}`);
  const verb = w[card.status === "running" ? 0 : card.status === "done" ? 1 : 2];
  return clip(`${verb}${card.group === "run" && card.status === "failed" ? ":" : ""} ${card.target}`);
}

// ---- diffs ----

const cutLine = (l) => (l.length > LIMITS.diffLine ? `${l.slice(0, LIMITS.diffLine - 1)}…` : l);
/** One file's change from hunks of " ", "-" and "+" lines (Claude's structuredPatch): counts over all, lines up to the bound. */
function fileDiff(path, hunks, more = {}) {
  let added = 0, removed = 0, kept = 0;
  const out = [];
  for (const h of hunks ?? []) {
    const lines = [];
    for (const l of h?.lines ?? []) {
      if (l[0] === "+") added++; else if (l[0] === "-") removed++;
      if (kept < LIMITS.diffLines) { lines.push(cutLine(String(l))); kept++; }
    }
    if (lines.length) out.push({ oldStart: h.oldStart ?? 0, newStart: h.newStart ?? 0, lines });
  }
  const total = (hunks ?? []).reduce((n, h) => n + (h?.lines?.length ?? 0), 0);
  return { path: String(path ?? ""), name: base(path), added, removed, hunks: out, truncated: total > kept, ...more };
}
const summed = (files, more = 0) => ({ files: files.slice(0, LIMITS.files), added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0), more: more + Math.max(0, files.length - LIMITS.files) });
// What a change will be, from the call alone (before its result says where it landed): the lines
// that differ, between the ones both sides start and end with.
function roughLines(before, after) {
  const a = before === "" ? [] : String(before).split("\n"), b = after === "" ? [] : String(after).split("\n");
  let s = 0, e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return [...a.slice(Math.max(0, s - 3), s).map((l) => ` ${l}`), ...a.slice(s, a.length - e).map((l) => `-${l}`),
    ...b.slice(s, b.length - e).map((l) => `+${l}`), ...a.slice(a.length - e, a.length - e + 3).map((l) => ` ${l}`)];
}
function diffOfInput(name, input) {
  const i = input ?? {}, n = String(name).toLowerCase(), path = pathOf(i);
  if (n === "write") return summed([fileDiff(path, [{ oldStart: 0, newStart: 1, lines: String(i.content ?? "").replace(/\n$/, "").split("\n").map((l) => `+${l}`) }])]);
  const edits = n === "multiedit" ? i.edits ?? [] : n === "notebookedit" ? [{ old_string: "", new_string: i.new_source ?? "" }] : [i];
  return summed([fileDiff(path, edits.map((x) => ({ lines: roughLines(x.old_string ?? "", x.new_string ?? "") })))]);
}

// ---- the deck ----

const textOf = (content) => (typeof content === "string" ? content : (Array.isArray(content) ? content : [])
  .map((c) => (typeof c === "string" ? c : c?.type === "text" ? String(c.text ?? "") : c?.type === "image" ? "[image]" : "")).filter(Boolean).join("\n"));
// Terminal colour and link codes: a card draws words.
const ANSI = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)?|\[[0-9;:?<=>]*[ -\/]*[@-~]|[@-Z\\-_])/g;
const plain = (s) => String(s ?? "").replace(ANSI, "");
export const REJECTED = /^(The user doesn't want to proceed with this tool use|The user doesn't want to take this action|Permission to use .{1,80} has been denied)/;

export class Deck {
  /** `lines`: how many of a session's last lines a first read takes. `cards`: the most it holds. */
  constructor(read = claudeLine, { lines = LIMITS.lines, cards = LIMITS.cards } = {}) {
    this.read = read; this.lines = lines; this.capacity = cards; this.path = null; this.chain = Promise.resolve(); this.reads = 0; this.error = null;
    this.reset();
  }
  /** Empties it. `rev` only ever grows, so that a view can tell one state from another. */
  reset() {
    this.rev ??= 0;
    this.cards = []; this.offset = 0; this.broken = 0; this.dropped = 0; this.earlier = false; this.again = false;
    this.byId = new Map(); this.byCall = new Map(); this.running = new Set(); this.heard = new Set(); this.lastAt = 0;
  }
  /** While `earlier` says the session began before the first card: the next read takes twice as far back. */
  more() { this.lines *= 2; this.capacity *= 2; this.again = true; }
  /** The agent is gone: nothing still runs, in the background either. */
  ended() {
    for (const card of [...this.running]) { card.status = "stopped"; this.touch(card); }
  }
  get(id) { return this.byId.get(id) ?? null; }
  /** Takes in more of the session: whole lines, as text or a list. True when a card changed. */
  feed(lines) {
    const before = this.rev;
    for (const line of typeof lines === "string" ? lines.split("\n") : lines) {
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        if (entry && typeof entry === "object") this.read(entry, this);
      } catch { this.broken++; } // a broken or half-written line, or a shape not known: it is left out
    }
    this.trim();
    return this.rev !== before;
  }
  add(card) {
    if (this.byId.has(card.id)) return this.byId.get(card.id); // the same line again
    this.cards.push(card); this.byId.set(card.id, card); this.rev++;
    return card;
  }
  touch(card) {
    card.rev = (card.rev ?? 0) + 1; this.rev++;
    if (card.status === "running") this.running.add(card); else this.running.delete(card);
    if (card.group) card.label = labelOf(card);
  }
  trim() {
    const over = this.cards.length - this.capacity;
    if (over <= 0) return;
    this.earlier = true;
    for (const c of this.cards.splice(0, over)) { this.byId.delete(c.id); if (c.callId) this.byCall.delete(c.callId); this.running.delete(c); }
    this.dropped += over;
  }
  get loading() { return this.reads > 0; }
  say(id, text, at) { const b = bound(text, LIMITS.text); this.add({ id, kind: "text", at, text: b.text, cut: b.cut }); }
  user(id, text, at, more = {}) { const b = bound(text, LIMITS.text); this.add({ id, kind: "user", at, text: b.text, cut: b.cut, ...more }); }
  think(id, text, at) {
    const prev = this.cards[this.cards.length - 1], b = bound(text, LIMITS.thinking);
    if (prev?.kind === "thinking" && prev.message === id.slice(0, id.lastIndexOf("-"))) {
      if (text) { prev.text = bound(prev.text ? `${prev.text}\n\n${text}` : text, LIMITS.thinking).text; prev.empty = false; this.touch(prev); }
      return;
    }
    this.add({ id, kind: "thinking", at, message: id.slice(0, id.lastIndexOf("-")), text: b.text, cut: b.cut, empty: !b.text, took: this.lastAt && at ? Math.max(0, at - this.lastAt) : 0 });
  }
  fail(id, text, at) { this.add({ id, kind: "error", at, text: clip(text || "The provider returned an error.", 500) }); }
  note(id, kind, at, more) { this.add({ id, kind, at, ...more }); }
  call(id, callId, name, input, at) {
    if (this.byId.has(id)) return;
    const kind = kindOfTool(name), group = groupOf(name, kind), i = input && typeof input === "object" ? input : {};
    const card = { id, kind, group, name: String(name ?? "tool"), callId, at, status: "running", target: targetOf(group, name, i), label: "", output: null, outputSize: 0, cut: false, rev: 0 };
    if (kind === "command") { card.command = bound(i.command, LIMITS.input).text; card.description = clip(i.description, 200); card.background = Boolean(i.run_in_background); }
    else if (kind === "diff") {
      card.file = pathOf(i); card.diff = diffOfInput(name, i);
      // A write to items/<n>.json is the bot changing its task board (store.js shows a note for it).
      const item = card.file.replace(/\\/g, "/").match(/\/items\/(\d+)\.json$/);
      if (item) card.item = Number(item[1]);
    } else if (kind === "task") { card.description = clip(i.description, 200); card.agent = String(i.subagent_type ?? ""); card.prompt = bound(i.prompt, LIMITS.input).text; }
    else if (kind === "ask") card.questions = questionsOf(i);
    else if (kind === "plan") card.plan = bound(i.plan, LIMITS.plan).text;
    else if (kind === "todos") card.todos = (Array.isArray(i.todos) ? i.todos : []).slice(0, 100).map((t) => ({ text: clip(t?.content, 200), status: String(t?.status ?? "pending") }));
    else { card.file = pathOf(i) || null; card.input = bound(JSON.stringify(i), LIMITS.input).text; }
    if (/^(TaskStop|KillShell|KillBash)$/.test(card.name)) card.stops = String(i.task_id ?? i.shell_id ?? "");
    card.label = labelOf(card);
    this.add(card);
    if (callId) this.byCall.set(callId, card);
    this.running.add(card);
  }
  /** The result of a call: its `content` as the model got it, and `meta`, what the agent kept beside it. */
  result(callId, content, meta, isError, at) {
    const card = this.byCall.get(callId);
    if (!card) return; // its call is older than what is held
    const m = meta && typeof meta === "object" ? meta : {};
    let text = plain(textOf(content));
    card.status = isError ? (REJECTED.test(text) ? "denied" : "failed") : "done";
    card.doneAt = at;
    if (m.interrupted) card.status = "stopped";
    if (card.kind === "command") {
      if (typeof m.stdout === "string") text = plain([m.stdout, m.stderr].filter(Boolean).join("\n")) || text;
      const exit = /^(?:Error: )?Exit code (\d+)/.exec(textOf(content));
      card.exit = exit ? Number(exit[1]) : null;
      if (m.timedOutAfterMs) card.timedOut = m.timedOutAfterMs;
      if (m.backgroundTaskId) { card.background = true; card.taskId = String(m.backgroundTaskId); if (card.status === "done") card.status = "running"; }
      const edit = m.bashEditDiff;
      if (edit?.files?.length) card.diff = summed(edit.files.map((f) => fileDiff(f.filePath, f.hunks, { created: Boolean(f.created), deleted: Boolean(f.deleted) })), Number(edit.moreFiles) || 0);
    } else if (card.kind === "diff") {
      if (card.status !== "done") card.diff = summed([]); // nothing was changed
      else if (m.structuredPatch?.length) card.diff = summed([fileDiff(m.filePath ?? card.file, m.structuredPatch)]);
      if (m.type === "create" && card.diff.files[0]) card.diff.files[0].created = true;
    } else if (card.kind === "task") {
      if (m.agentId) card.agentId = String(m.agentId);
      if (m.isAsync || m.status === "async_launched") { card.background = true; card.status = "running"; }
      else { card.tools = m.totalToolUseCount ?? null; card.took = m.totalDurationMs ?? null; card.tokens = m.totalTokens ?? null; }
    } else if (card.kind === "ask" && m.answers) {
      card.answers = Object.fromEntries(Object.entries(m.answers).slice(0, 8).map(([q, a]) => [q, clip(Array.isArray(a) ? a.join(", ") : a, 500)]));
    }
    const b = bound(text, LIMITS.output);
    card.output = b.text; card.outputSize = b.size; card.cut = b.cut;
    this.touch(card);
    // Ending a background task is all the file says of it: it reports nothing back.
    if (card.stops && card.status === "done") for (const c of [...this.running]) if (c.taskId === card.stops || c.agentId === card.stops) { c.status = "stopped"; c.doneAt = at; this.touch(c); }
  }
  /** A background command or helper reported back. */
  finished({ callId, taskId, status, summary }, at) {
    const card = this.byCall.get(callId) ?? this.cards.find((c) => taskId && (c.agentId === taskId || c.taskId === taskId));
    if (!card) return;
    card.status = status === "completed" ? "done" : status === "failed" ? "failed" : "stopped";
    card.doneAt = at;
    if (summary) card.summary = clip(summary, 500);
    this.touch(card);
  }
  /** The turn is over: what still ran without a result never got one. */
  endTurn() {
    for (const card of [...this.running]) {
      if (card.background) continue;
      card.status = "stopped";
      this.touch(card);
    }
  }
}

const questionsOf = (input) => (Array.isArray(input?.questions) ? input.questions : []).slice(0, 8).map((q) => ({
  question: clip(q?.question, 500), header: clip(q?.header, 60), multi: Boolean(q?.multiSelect),
  options: (Array.isArray(q?.options) ? q.options : []).slice(0, 8).map((o) => ({ label: clip(o?.label, 150), description: clip(o?.description, 500) })),
}));

const tag = (text, name) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() ?? "";
const notification = (text) => (/^<task-notification>/.test(text)
  ? { callId: tag(text, "tool-use-id"), taskId: tag(text, "task-id"), status: tag(text, "status"), summary: tag(text, "summary") } : null);

// A message as said: without the wrapper it was carried in, the time, and what rode along.
const spoken = (sent) => String(sent ?? "")
  .replace(/^\s*<hc[^>]*>([\s\S]*)<\/hc>\s*$/, "$1")
  .replace(/^\s*<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">\s*$/, "$2").trim()
  .replace(/^\[Herdr time: [^\]]*\]\s*/, "").replace(CONTEXT, "").trim();
const asSaid = (text, more = {}) => (text.startsWith("[Herdr ") ? { ...more, raw: true } : more);

/** One line of Claude Code's session file, read into a deck. */
export function claudeLine(d, deck) {
  if (d.isSidechain) return;
  const at = Date.parse(d.timestamp) || 0;
  // One message can be logged twice (as queued while it worked, and again): its lines name each other.
  const twice = (...ids) => {
    const known = ids.filter(Boolean), twin = known.some((id) => deck.heard.has(id));
    for (const id of known) deck.heard.add(id);
    return twin;
  };
  if (d.type === "system") {
    const c = d.compactMetadata ?? {};
    if (d.subtype === "compact_boundary") deck.note(d.uuid, "compact", at, { trigger: c.trigger ?? "", preTokens: c.preTokens ?? null, postTokens: c.postTokens ?? null });
    else if (d.subtype === "api_error") deck.fail(d.uuid, d.error?.message ?? d.content, at);
    else if (d.subtype === "turn_duration") deck.endTurn();
    return;
  }
  if (d.type === "attachment") {
    const a = d.attachment ?? {};
    if (a.type === "task_status") { // said again after a compaction: where a background task stands
      if (a.status && a.status !== "running" && a.status !== "pending") deck.finished({ taskId: a.taskId, status: a.status, summary: a.deltaSummary }, at);
      return;
    }
    if (a.type !== "queued_command" || a.isMeta) return;
    const text = textOf(a.prompt), news = notification(text);
    if (news) deck.finished(news, at);
    else if (a.commandMode === "prompt" && !twice(d.uuid, a.source_uuid, a.delivery_id)) deck.user(d.uuid, spoken(text), at, asSaid(spoken(text), { queued: true }));
    return;
  }
  const m = d.message;
  if (!m || d.isMeta || d.isCompactSummary) return;
  if (d.type === "user") {
    const content = Array.isArray(m.content) ? m.content : [];
    for (const c of content) if (c?.type === "tool_result") deck.result(c.tool_use_id, c.content, d.toolUseResult, c.is_error === true, at);
    const text = typeof m.content === "string" ? m.content : textOf(content.filter((c) => c?.type === "text"));
    const news = notification(text);
    if (news) deck.finished(news, at);
    else if (/^\[Request interrupted/.test(text)) { deck.endTurn(); deck.note(d.uuid, "user", at, { text, stop: true }); }
    else {
      const words = spoken(text); // (a wrapped message starts with "<" until it is unwrapped)
      if (words && !words.startsWith("<") && !twice(d.uuid, d.source_uuid, d.delivery_id)) { deck.endTurn(); deck.user(d.uuid, words, at, asSaid(words)); }
    }
  } else if (d.type === "assistant") {
    const content = Array.isArray(m.content) ? m.content : [];
    content.forEach((c, n) => {
      const id = `${d.uuid}-${n}`;
      if (d.isApiErrorMessage) { if (c?.type === "text") deck.fail(id, c.text, at); }
      else if (c?.type === "thinking" || c?.type === "redacted_thinking") deck.think(id, String(c.thinking ?? ""), at);
      else if (c?.type === "text") {
        const said = quiet(c.text);
        if (said.text.trim() && said.text.trim() !== "No response requested.") deck.say(id, said.text, at);
      } else if (c?.type === "tool_use") deck.call(id, c.id, c.name, c.input, at);
    });
  } else return;
  deck.lastAt = at;
}

// ---- runs of finished steps ----

// How a run says a group, where "<verb> <n> <noun>" reads wrong. (A run is never of one search alone.)
const times = (n) => (n === 1 ? "once" : `${n} times`);
const SAID = { search: (n) => `Searched ${times(n)}`, web: (n) => `Searched the web ${times(n)}`, helper: (n, noun) => `${n} ${noun} finished`, todos: (n, noun, verb) => verb };
/** "Read 3 files, ran 2 commands" for a run's steps (a file is counted once). */
export function summaryOf(steps) {
  const groups = new Map();
  for (const c of steps) {
    const set = groups.get(c.group) ?? new Set();
    set.add(c.group === "read" || c.group === "edit" || c.group === "write" ? c.diff?.files[0]?.path || c.file || c.target : c.id);
    groups.set(c.group, set);
  }
  return [...groups].map(([group, { size }], i) => {
    const w = WORDS[group], noun = w[size === 1 ? 3 : 4];
    const said = SAID[group]?.(size, noun, w[1]) ?? `${w[1]} ${size} ${noun}`;
    return i ? said[0].toLowerCase() + said.slice(1) : said;
  }).join(", ");
}

// The words of most thinking are not written down: an empty one stays in the deck (with how long it
// took) and is no row.
const shown = (c) => !(c.kind === "thinking" && c.empty);

/**
 * The list to draw: two or more finished steps in a row become one
 * { kind: "run", id, cards, steps, label, added, removed }. A step that runs, failed, or asks
 * the person something stays by itself. Thinking between the steps goes in with them. `kept`: ids of
 * cards that stay by themselves though they are done (chatsteps.js: what was opened while it stood
 * alone), so that nothing open is folded away.
 */
export function group(cards, kept = null) {
  const out = [];
  let run = [];
  const flush = () => {
    const steps = run.filter((c) => c.kind !== "thinking");
    if (steps.length < 2) out.push(...run);
    else {
      const diffs = steps.map((c) => c.diff).filter(Boolean);
      out.push({ kind: "run", id: `run-${steps[0].id}`, at: steps[0].at, cards: run, steps: steps.length, label: summaryOf(steps),
        added: diffs.reduce((n, d) => n + d.added, 0), removed: diffs.reduce((n, d) => n + d.removed, 0) });
    }
    run = [];
  };
  for (const c of cards) {
    if (!shown(c)) continue;
    if (!kept?.has(c.id) && (c.kind === "thinking" || (isStep(c) && c.status === "done" && c.kind !== "ask" && c.kind !== "plan"))) run.push(c);
    else { flush(); out.push(c); }
  }
  flush();
  return out;
}

/** Is a chat's agent running, so that what runs in its session still is? (`readDeck`'s `live`.) */
export const isLive = (status) => ["working", "starting", "blocked"].includes(status);

// What only a deck knows about, and is put among store.js's items.
const ONLY = new Set(["thinking", "error", "compact"]);
/**
 * store.js's transcript with a deck's cards in it: each "step" item becomes its card, and thinking,
 * errors and compactions go after what they followed. Everything else is left as it was.
 */
export function merge(items, deck) {
  const known = new Set(items.map((i) => i.id)), after = new Map();
  let last = null;
  for (const c of deck.cards) {
    if (known.has(c.id)) last = c.id;
    else if (ONLY.has(c.kind) && shown(c) && last) (after.get(last) ?? after.set(last, []).get(last)).push(c);
  }
  const out = [];
  for (const i of items) {
    const card = i.kind === "step" ? deck.get(i.id) : null;
    out.push(card ? { ...card, text: i.text } : i);
    if (after.has(i.id)) out.push(...after.get(i.id));
  }
  return out;
}

// ---- reading the file ----

// What of a line is never drawn and can be any size: pictures, and the whole of an edited file.
// (awk rules: sed takes seconds over a few screenshots. The backslashes of its pattern are made here:
// on Windows a script's doubled ones do not all reach Git's sh.)
const STRIP = String.raw`BEGIN { b = sprintf("%c%c", 92, 92); edited = "\"originalFile\":\"[^\"" b "]*(" b ".[^\"" b "]*)*\"" }
length($0) > 1000 {
  gsub(/"data":"[A-Za-z0-9+\/=]+"/, "\"data\":\"\""); gsub(/"base64":"[A-Za-z0-9+\/=]+"/, "\"base64\":\"\"")
  if (index($0, "\"originalFile\":\"")) gsub(edited, "\"originalFile\":null")
}`;
const TURN = '"type":"(user|assistant|system|queued_command|task_status)"';

// $1 the file, $2 the byte read up to, $3 how many lines a read from the start takes (0: all), $4 the
// lines of this range given already, $5 the range's end ("" to find it). Prints "<from> <to> <1 when
// lines were left out before>", then the range's turn lines (a whole API request is hundreds of KB and
// is none), as many as one exec may give back, then "\001<lines given>" when there is more. Only
// finished lines are taken. A line still too large says only which steps it is about.
const SINCE = String.raw`f=$1 off=$2 n=$3 skip=$4 end=$5
size=$(($(wc -c < "$f"))) || exit 2
[ "$size" -ge "$off" ] || off=0
if [ -z "$end" ]; then
  part() { tail -c +$((off + 1)) "$f" | head -c $((size - off)); }
  end=$size
  [ "$size" -eq "$off" ] || [ -z "$(part | tail -c 1)" ] || end=$((size - $(part | tail -n 1 | wc -c)))
fi
earlier=0
if [ "$off" -eq 0 ] && [ "$n" -gt 0 ]; then
  starts=$(head -c "$end" "$f" | grep -b -E "$6" | grep -v '"type":"api-request' | cut -d: -f1 | tail -n $((n + 1)))
  if [ "$(printf '%s\n' "$starts" | wc -l)" -gt "$n" ]; then
    off=$(printf '%s\n' "$starts" | sed -n 2p)
    earlier=1
  fi
fi
printf '%s %s %s\n' "$off" "$end" "$earlier"
tail -c +$((off + 1)) "$f" | head -c $((end - off)) | grep -v '"type":"api-request' | grep -E "$6" | LC_ALL=C awk -v skip="$skip" '
${STRIP}
function field(line, key) { return match(line, "\"" key "\":\"[^\"]*\"") ? substr(line, RSTART + length(key) + 4, RLENGTH - length(key) - 5) : "" }
NR <= skip { next }
{
  len = length($0)
  if (out > 0 && out + len > 4000000) { printf "\001%d\n", NR - 1; exit }
  if (len <= 6000000) { print; out += len + 1; next }
  head = "\"uuid\":\"" field($0, "uuid") "\",\"timestamp\":\"" field($0, "timestamp") "\""
  rest = $0
  while (match(rest, /"tool_use_id":"[^"]+"/)) {
    id = substr(rest, RSTART + 15, RLENGTH - 16); rest = substr(rest, RSTART + RLENGTH)
    printf "{\"type\":\"user\",%s,\"message\":{\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"%s\",\"content\":\"(too large to show here)\"%s}]}}\n", head, id, index($0, "\"is_error\":true") ? ",\"is_error\":true" : ""
  }
  rest = $0
  while (match(rest, /"type":"tool_use","id":"[^"]+","name":"[^"]+"/)) {
    call = substr(rest, RSTART, RLENGTH); rest = substr(rest, RSTART + RLENGTH)
    path = match(rest, /"file_path":"[^"]*"/) ? substr(rest, RSTART, RLENGTH) : ""
    printf "{\"type\":\"assistant\",%s,\"message\":{\"content\":[{%s,\"input\":{%s}}]}}\n", head, call, path
  }
}'
true`;

/**
 * Feeds a deck what the session file has gained since it was last read, however much that is. True
 * when a card changed. Another `path` starts the deck anew. `live`: false when the chat's agent is not
 * running, so nothing in it still is. Reads of one deck go one after another.
 *
 * Nothing has to wait for it (a first read of a long session takes seconds): it never rejects,
 * `deck.loading` is true while a read runs, and `deck.error` says why the last one failed, or null.
 */
export function readDeck(deck, path, opts = {}) {
  deck.reads++;
  const run = deck.chain.then(() => readNow(deck, path, opts)).then(
    (changed) => { deck.error = null; return changed; },
    (e) => { deck.error = String(e?.message ?? e) || "Couldn't read the session."; return false; })
    .finally(() => { deck.reads--; });
  deck.chain = run;
  return run;
}

async function readNow(deck, path, { live = true } = {}) {
  if (!path) return false;
  const before = deck.rev;
  if (deck.path !== path || deck.again) {
    const had = deck.cards.length > 0;
    deck.reset();
    deck.path = path;
    if (had) deck.rev++;
  }
  let off = deck.offset, window = deck.lines, skip = 0, end = "";
  for (;;) {
    const r = await exec("sh", ["-c", SINCE, "sh", path, String(off), String(window), String(skip), end, TURN], { timeout: 120000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `reading ${path} failed (${r.code})`);
    const at = r.stdout.indexOf("\n"), [from, to, earlier] = r.stdout.slice(0, at).split(" ").map(Number);
    if (!(to >= from)) throw new Error(`reading ${path} failed`);
    if (!end && from < deck.offset) { deck.reset(); deck.path = path; deck.rev++; } // the file was written anew
    if (earlier) deck.earlier = true;
    let body = r.stdout.slice(at + 1);
    const more = /\x01(\d+)\n$/.exec(body);
    if (more) body = body.slice(0, more.index);
    deck.feed(body);
    if (!more) { deck.offset = to; break; }
    off = from; window = 0; end = String(to); skip = Number(more[1]);
  }
  if (live === false) deck.ended();
  return deck.rev !== before;
}

// Each at most 3.5 MB, so that both come back in one exec.
const ONE = String.raw`for k in "\"id\":\"$2\"" "\"tool_use_id\":\"$2\""; do
  grep -v '"type":"api-request' "$1" | grep -F -- "$k" | tail -n 1 | LC_ALL=C awk '${STRIP}
length($0) <= 3500000 { print; next } { print "too large" }'
done`;

/** The whole input and output of a step, read from the session file: { input, output, cut } or null. */
export async function fullOf(path, card) {
  if (!path || !/^[\w-]+$/.test(card?.callId ?? "")) return null;
  const r = await exec("sh", ["-c", ONE, "sh", path, card.callId]);
  if (r.code !== 0 && !r.stdout) return null;
  let input = null, output = null, cut = false;
  for (const line of r.stdout.split("\n")) {
    if (line === "too large") { output ??= "(too large to show here)"; cut = true; continue; }
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    for (const c of Array.isArray(d.message?.content) ? d.message.content : []) {
      if (c.type === "tool_use" && c.id === card.callId) input = c.input;
      if (c.type === "tool_result" && c.tool_use_id === card.callId) {
        const t = d.toolUseResult;
        const whole = plain((card.kind === "command" && typeof t?.stdout === "string" && [t.stdout, t.stderr].filter(Boolean).join("\n")) || textOf(c.content));
        cut = whole.length > LIMITS.full;
        output = whole.slice(0, LIMITS.full);
      }
    }
  }
  return input == null && output == null ? null : { input, output, cut };
}

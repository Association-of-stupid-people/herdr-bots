// The bot's conversation, drawn as Orca's native chat draws it (renderer/src/components/native-chat/):
// tool lines and runs, command, diff and task cards, thinking, subagents, the owner's bubbles with
// their pictures and pastes, hover actions, notices; the viewport (follow, Jump to latest, New,
// Load earlier messages, Find in chat, the message rail); what its agents ask (approval and question
// cards, the workers' dock); the usage limit dock; bot request and import cards; the context ring.
//
// panel.js draws the composer and the empty screen; `renderConversation` everything between.
// `renderTranscriptItems(v, b, items, opts)` draws any list of transcript items (store.js `transcript`
// names the kinds), for other views too. State lives in `v.tx` (`initTranscript`, from initPanel).
//
// Cards in a chat that are not the agent's own words come from files next to the bot's state:
//   ${stateDir(b)}/answered.jsonl       the owner's answers to prompts (prompts.js)
//   ${stateDir(b)}/request-cards.jsonl  what the bot asked other bots: { id, at, chat, to, toName,
//       type: question|handoff|status, subject, outcome: sent|running|answered|unanswered|refused|queued,
//       reason?, answer?, answeredAt? }; a later line with the same id replaces the earlier one
//   ${stateDir(b)}/chat-cards.jsonl     import plan and done cards: { id, at, chat, kind: "import-plan",
//       app, name, again?, items: [{ group: comes|changed|already|stays, what, to?, why }] } or
//       { id, at, chat, kind: "import-done", app, name, created: [{ kind, what, detail? }], stayed: [], paused }

import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, TextView, HoverCard } from "gpui-base";
import { home, appHome, settings, shared, setShared, theme, readTextFile } from "herdr";
import { exec, IS_WINDOWS } from "./win.js";
import * as S from "./store.js";
import * as W from "./work.js";
import * as P from "./prompts.js";
import { ICONS, verbOf, toolName, base } from "./readers/common.js";
import { ORANGE, CLEAR, clip, span, hhmm, dayTime, clock, two, ic, button, iconButton, spinner } from "./ui.js";
import { reviewDialog } from "./nav.js";
import { fs, codeFs, colW, ink, zoomKey } from "./appearance.js";
import { selectionHandler } from "./quotes.js";
import { chatContextMenu, chatxKey } from "./chatx.js";
import { handoffDialog } from "./handoff.js";

// ---- small helpers ----

const mono = () => settings().font_family ?? "monospace";
const tint = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? `${c}${a}` : c);
const MATCH = "#facc1566", CURRENT = "#f97316aa";
/** Tokens as Orca writes them: 18.6k, 1M. */
export const tokens = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(n ?? 0));
/** A message's time as Orca's hover shows it: "4:12 PM", "Yesterday 4:12 PM", "Nov 24, 4:12 PM". */
export function stamp(ms) {
  if (!ms) return "";
  const d = new Date(ms), now = new Date(), day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  return diff === 0 ? hhmm(ms) : diff === 1 ? `Yesterday ${hhmm(ms)}` : dayTime(ms);
}
const resetAt = (ms) => (new Date(ms).toDateString() === new Date().toDateString() ? hhmm(ms) : dayTime(ms));
const absPath = (b, p) => (/^([A-Za-z]:)?[\\/]/.test(String(p)) || String(p).startsWith("~") ? String(p).replace(/^~/, home()) : `${b.home}/${p}`);
const openPath = (p) => { exec("open", [p]).catch(() => {}); };
const imagePath = (im) => (im.path ? `${appHome()}/${im.path}` : im.file);

// Markdown that shows the owner's words as typed (TextView draws Markdown; find highlights need one).
const escapeMd = (s) => String(s ?? "").replace(/[\\`*_[\]<>#|~]/g, "\\$&").replace(/^(\s*)([-+]|\d+\.)(\s)/gm, "$1\\$2$3").replace(/\n/g, "  \n");

/** Copies text and says "Copied" on the control for a moment. */
function copy(v, cx, key, text) {
  cx.write_to_clipboard(String(text ?? ""));
  v.tx.copied = key;
  cx.timer.after(1400, (cx) => { if (v.tx.copied === key) { v.tx.copied = null; cx.notify(); } });
  cx.notify();
}
/** Puts a picture on the clipboard (PowerShell on Windows, AppleScript on macOS). */
async function copyImage(path) {
  if (IS_WINDOWS) {
    const p = path.replace(/\//g, "\\").replace(/'/g, "''");
    return (await exec("powershell", ["-NoProfile", "-STA", "-Command", `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; [System.Windows.Forms.Clipboard]::SetImage([System.Drawing.Image]::FromFile('${p}'))`])).code === 0;
  }
  const kind = /\.jpe?g$/i.test(path) ? "JPEG picture" : "«class PNGf»";
  return (await exec("osascript", ["-e", `set the clipboard to (read (POSIX file "${path.replace(/"/g, '\\"')}") as ${kind})`])).code === 0;
}

// ---- state ----

function blank() {
  return { open: {}, hover: null, copied: null, depth: 0, lines: 0, paging: false, pageError: false, pendingScroll: null, follow: true, unseen: 0, newFrom: null,
    width: 0, gallery: null, pastes: {}, subs: {}, picks: {}, qstep: {}, collapsed: {}, sending: {}, leftOut: {}, findOn: false, findAt: 0, findTotal: 0, findJump: false,
    extras: { answered: [], requests: [], cards: [] } };
}
/** The chat view's own state, made once with the view (InputStates can't be made while drawing). */
export function initTranscript(v) {
  const tx = blank();
  tx.find = InputState.new({ placeholder: "Find in chat", value: "" });
  tx.find.on("change", (_e, cx) => { tx.findAt = 0; tx.findJump = true; cx.notify(); });
  tx.find.on("submit", (e, cx) => { findStep(tx, e?.shift ? -1 : 1); cx.notify(); });
  tx.filter = InputState.new({ placeholder: "Filter your messages", value: "" });
  tx.filter.on("change", (_e, cx) => cx.notify());
  tx.answer = InputState.new({ placeholder: "Type your answer", value: "" });
  tx.answer.on("change", (_e, cx) => cx.notify());
  return tx;
}
/** Forgets what belongs to the chat shown before (another chat or bot is shown now). */
export function resetTranscript(v) {
  const tx = v.tx;
  if (!tx) return;
  Object.assign(tx, { open: {}, hover: null, depth: 0, lines: 0, paging: false, pageError: false, pendingScroll: null, follow: true, unseen: 0, newFrom: null, gallery: null, subs: {}, picks: {}, qstep: {}, findAt: 0 });
}

/** What `transcript` is asked for: more lines once earlier messages were loaded. */
export function chatOpts(v, b) {
  const base = S.readerOf(b) === "claude" ? 400 : 600;
  return v.tx?.depth ? { last: base + v.tx.depth } : {};
}
const firstLines = (v, b) => (S.readerOf(b) === "claude" ? 400 : 600) + (v.tx?.depth ?? 0);

/** The cards kept for a bot's chats: answered prompts, request cards and import cards. */
export async function readExtras(b) {
  const lines = async (name) => {
    const byId = new Map();
    for (const l of ((await readTextFile(`${S.stateDir(b)}/${name}`)) ?? "").split("\n")) { try { const x = JSON.parse(l); if (x?.id) byId.set(x.id, { ...(byId.get(x.id) ?? {}), ...x }); } catch {} }
    return [...byId.values()];
  };
  return { answered: await P.answered(b), requests: await lines("request-cards.jsonl"), cards: await lines("chat-cards.jsonl") };
}

/**
 * After the chat was read again: follows the end only when the owner is there; else counts what
 * came and marks where it starts ("New"). Earlier messages keep the reading position.
 */
export function afterLoad(v, before, items, cx) {
  const tx = v.tx;
  if (tx.paging) {
    tx.paging = false;
    tx.pendingScroll = { id: before[0]?.id, stage: 1 };
    cx.timer.after(40, (cx) => { if (tx.pendingScroll) { tx.pendingScroll.stage = 2; cx.notify(); } });
    return;
  }
  const had = new Set(before.map((i) => i.id));
  const fresh = items.filter((i) => !had.has(i.id));
  if (tx.follow || !before.length) v.toBottom = true;
  else if (fresh.length) { tx.unseen += fresh.length; tx.newFrom ??= fresh[0].id; }
}

/** Reads earlier messages: the next page of the session file, above what is shown. */
export function loadEarlier(v, cx) {
  const tx = v.tx;
  tx.depth += 400; tx.paging = true; tx.pageError = false;
  v.loadChat(cx);
  cx.timer.after(8000, (cx) => { if (tx.paging) { tx.paging = false; tx.pageError = true; tx.depth -= 400; cx.notify(); } });
  cx.notify();
}

// ---- the item list ----

const RUN = { read: ["Read {n} file", "Read {n} files", "Reading {n} file", "Reading {n} files"], search: ["Searched {n} time", "Searched {n} times", "Searching {n} time", "Searching {n} times"],
  listFiles: ["Listed {n} directory", "Listed {n} directories", "Listing {n} directory", "Listing {n} directories"], unknown: ["Ran {n} command", "Ran {n} commands", "Running {n} command", "Running {n} commands"],
  fileChange: ["Edited {n} file", "Edited {n} files", "Editing {n} file", "Editing {n} files"], webSearch: ["Searched the web {n} time", "Searched the web {n} times", "Searching the web {n} time", "Searching the web {n} times"],
  mcpToolCall: ["Used {n} integration", "Used {n} integrations", "Using {n} integration", "Using {n} integrations"], subAgentActivity: ["Ran {n} agent", "Ran {n} agents", "Running {n} agent", "Running {n} agents"],
  todoList: ["Updated the plan", "Updated the plan {n} times", "Updating the plan", "Updating the plan {n} times"], other: ["Used {n} tool", "Used {n} tools", "Using {n} tool", "Using {n} tools"] };
// What a run of tool calls did, as one sentence (Orca native-chat tool run copy).
function runSentence(steps, live) {
  const counts = new Map();
  for (const s of steps) counts.set(s.category, (counts.get(s.category) ?? 0) + 1);
  const parts = [...counts].map(([cat, n], k) => {
    const p = (RUN[cat] ?? RUN.other)[(live ? 2 : 0) + (n === 1 ? 0 : 1)].replace("{n}", n);
    return k ? p[0].toLowerCase() + p.slice(1) : p;
  });
  return parts.length <= 1 ? parts[0] ?? "" : parts.length === 2 ? `${parts[0]} and ${parts[1]}` : `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

const NOTE = { added: ["Added", ""], asked: ["Asked you about", ""], done: ["Marked", "done"], canceled: ["Canceled", ""], commented: ["Commented on", ""], linked: ["Linked something to", ""], updated: ["Updated", ""] };
const RANK = ["done", "canceled", "asked", "added", "commented", "moved", "linked", "updated"];
const TURN = new Set(["step", "text", "error", "item", "thinking"]);

// The drawing context of one list: its rows, where each item landed, find matches, the owner's messages.
function context(v, b, opts) {
  const query = opts.nested ? "" : v.tx?.findOn ? String(v.tx.find?.value() ?? "").trim() : "";
  return { v, b, t: opts.t ?? theme(), tx: v.tx, rows: opts.rows ?? [], at: new Map(), matches: [], users: [], query, key: opts.key ?? "", nested: Boolean(opts.nested), tasks: null, chat: opts.chat ?? v.chat };
}
const row = (c, el) => (c.nested ? div().w_full().child(el) : h_flex().w_full().flex_none().justify_center().px(24).child(v_flex().w_full().max_w(colW()).child(el)));
const push = (c, el, id) => { if (id != null && !c.at.has(id)) c.at.set(id, c.rows.length); c.rows.push(row(c, el)); };
const toggle = (c, key) => (_e, cx) => { c.tx.open[key] = !c.tx.open[key]; cx.notify(); };

// Markdown, with find matches painted (offsets are into `src`, as TextView counts them).
// `quotable`: an agent's reply, whose selection offers "Add to chat" (quotes.js); any selection is kept for the right-click menu.
function md(c, id, src, quotable = false) {
  let el = TextView.markdown(`${c.key}${id}`, src).selectable();
  if (!c.nested) el = el.on_selection_change(selectionHandler(c.v, quotable));
  if (!c.query) return el;
  const hay = src.toLowerCase(), q = escapeMd(c.query).toLowerCase().replace(/ {2}\n/g, "\n");
  for (let k = hay.indexOf(q); q && k >= 0; k = hay.indexOf(q, k + q.length)) {
    const n = c.matches.length;
    c.matches.push({ row: c.rows.length });
    el = el.highlight_range(k, k + q.length, n === c.tx.findAt ? CURRENT : MATCH);
  }
  return el;
}

/**
 * Draws transcript items as chat rows (elements, one per row). `opts`: { t, key (id prefix), nested
 * (inside a card: no centering, no hover actions), live (its last turn is still running), pending
 * ([{ text, at }] sent and not yet read back), waiting (a pending message has a live turn), rows
 * (rows to add to), out (receives the drawing context: rows, `at` item id -> row, find matches,
 * the owner's messages) }.
 */
export function renderTranscriptItems(v, b, items, opts = {}) {
  v.tx ??= blank();
  const c = context(v, b, opts), t = c.t, tx = c.tx;
  let turn = null;
  const known = new Set(); // items this conversation has already named
  const flush = (live) => { if (turn) drawTurn(c, turn, live, known); turn = null; };
  let clockAt = 0;
  const all = items.map((i) => ({ ...i, _t: (clockAt = Math.max(clockAt, i.at || 0)) }));
  for (const i of all) {
    if (TURN.has(i.kind)) {
      if (!turn) turn = { id: i.id, start: i.at, end: i.at, entries: [] };
      if (turn.loose && !turn.entries.length) turn.start = i.at; // what follows a note starts when it starts
      turn.entries.push(i);
      if (i.at) turn.end = i.at;
      continue;
    }
    flush(false);
    drawOther(c, i);
    turn = i.kind === "user" || i.kind === "owner-items" || i.kind === "note" ? { id: i.id, start: i.at, end: i.at, entries: [], loose: i.kind !== "user" && i.text !== "Bot created" } : null;
  }
  const pending = opts.pending ?? [];
  if (!pending.length) flush(Boolean(opts.live));
  else {
    flush(false);
    pending.forEach((p, n) => push(c, bubble(c, { id: `p-${n}`, text: p.text, at: p.at, images: [], files: [] }, true), `p-${n}`));
    if (opts.waiting) { turn = { id: "pending", start: pending[0].at, end: 0, entries: [] }; flush(true); }
  }
  if (opts.out) Object.assign(opts.out, c);
  return c.rows;
}

// One turn: what the bot did after one message. Only its last message stays in view once it ends;
// its steps and what it said before them fold under "Worked for" (the mod's own fold, kept).
function drawTurn(c, turn, live, known) {
  const { v, b, t, tx } = c;
  if (!turn.entries.length && !live) return;
  const id = turn.id;
  // One note per item a turn touched, worded by the most telling thing it did to it.
  const verbs = new Map();
  for (const x of turn.entries) if (x.kind === "item") {
    const verb = String(x.verb ?? "updated"), kind = verb.startsWith("moved:") ? "moved" : verb === "added-asked" ? "asked" : verb === "added" && known.has(x.n) ? "updated" : verb;
    const had = verbs.get(x.n);
    if (!had || RANK.indexOf(kind) < RANK.indexOf(had.kind)) verbs.set(x.n, { kind, to: verb.startsWith("moved:") ? verb.slice(6) : "" });
  }
  const seen = new Set();
  const entries = turn.entries.filter((x) => {
    if (x.kind !== "item") return true;
    if (seen.has(x.n)) return false;
    seen.add(x.n); known.add(x.n);
    const w = verbs.get(x.n) ?? { kind: "updated", to: "" };
    x.text = w.kind === "moved" ? "Moved" : (NOTE[w.kind] ?? NOTE.updated)[0];
    x.tail = w.kind === "moved" ? `to ${S.STATUS_NAMES[w.to] ?? w.to}` : (NOTE[w.kind] ?? NOTE.updated)[1];
    return true;
  });
  const texts = entries.filter((x) => x.kind === "text");
  const final = live ? null : texts[texts.length - 1] ?? null;
  const folded = entries.some((x) => x.kind === "step" || x.kind === "thinking" || (x.kind === "text" && x !== final));
  const open = live || v.turns?.[id] || Boolean(c.query);
  const last = entries[entries.length - 1];
  const took = last?.turnTook ?? (turn.end || Date.now()) - (turn.start || Date.now());
  if (!c.nested) push(c, h_flex().id(`${c.key}turn-${id}`).h(30).gap(8).items_center().text_size(13).text_color(t.muted)
    .when(folded && !live, (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { v.turns[id] = !v.turns[id]; cx.notify(); }))
    .child(v.avatar(b, t, 20))
    .when(live, (el) => el.child(spinner(12, t.working)))
    .child(live ? `Working for ${span(took)}` : `Worked for ${span(took)}`)
    .when(folded && !live, (el) => el.child(ic(open ? "chevron-down" : "chevron-right", 13, t.dim))), `turn-${id}`);
  if (open || c.nested) drawEntries(c, entries.filter((x) => x !== final), live);
  else for (const x of entries) if (x.kind === "item" || x.kind === "error") drawEntries(c, [x], false);
  if (final) push(c, assistant(c, final), final.id);
  if (!live && !c.nested) rollup(c, turn.id, entries);
}

// What a turn did, in order, its tool calls grouped into runs.
function drawEntries(c, entries, live) {
  const { t } = c;
  for (let k = 0; k < entries.length; k++) {
    const x = entries[k];
    if (x.kind === "step" && x.category !== "todoList" && x.category !== "subAgentActivity") {
      const run = [x];
      while (entries[k + 1]?.kind === "step" && !["todoList", "subAgentActivity"].includes(entries[k + 1].category)) run.push(entries[++k]);
      const lastRun = live && !entries.slice(k + 1).some((y) => y.kind === "step");
      if (run.length === 1) push(c, stepRow(c, x, live && lastRun), x.id);
      else push(c, runRow(c, run, live && lastRun), x.id);
    }
    else if (x.kind === "step" && x.category === "todoList") push(c, taskCard(c, x), x.id);
    else if (x.kind === "step") push(c, subagentCard(c, x, live), x.id);
    else if (x.kind === "thinking") push(c, thinkingRow(c, x, live && k === entries.length - 1), x.id);
    else if (x.kind === "text") push(c, live ? div().py(5).text_size(fs(13.5)).child(md(c, `m-${x.id}`, x.text, true)) : div().pl(28).py(3).text_size(12.5).text_color(t.muted).child(md(c, `m-${x.id}`, x.text)), x.id);
    else if (x.kind === "item") push(c, itemNote(c, x), x.id);
    else if (x.kind === "error") push(c, errorNotice(c, x), x.id);
  }
}

// ---- tool calls ----

function stateOf(s, live) { return !s.done ? (live ? "running" : "stopped") : s.error ? "failed" : "done"; }
function stepRow(c, s, live) {
  const { t, tx, b } = c, key = `st-${c.key}${s.id}`, state = stateOf(s, live), open = Boolean(tx.open[key]);
  const verb = verbOf(s.name, s.input, s.category, state === "stopped" ? "done" : state) ?? toolName(s.name);
  const named = verbOf(s.name, s.input, s.category, "done") != null;
  const target = s.category === "unknown" ? clip(s.command ?? "", 120) : s.file && (s.category === "read" || s.category === "fileChange") ? null : named ? clip(s.text.replace(/^\S+\s?/, ""), 120) : "";
  const detail = s.category === "unknown" || s.diff || s.output || s.images?.length;
  return v_flex().pl(c.nested ? 0 : 28)
    .child(h_flex().id(key).min_h(24).gap(6).items_center().text_size(12.5).text_color(t.muted)
      .when(Boolean(detail), (el) => el.cursor_pointer().hover((x) => x.text_color(t.foreground)).on_click(toggle(c, key)))
      .tooltip(s.diff && s.file ? `Show diff: ${s.file}` : s.text)
      .child(state === "running" ? spinner(12, t.working) : ic(ICONS[s.category] ?? "wrench", 13, state === "failed" ? t.ansi1 : t.dim))
      .child(div().flex_none().child(verb))
      .when(Boolean(s.file) && (s.category === "read" || s.category === "fileChange"), (el) => el.child(fileChip(c, s.file, `fc-${key}`)))
      .when(Boolean(target), (el) => el.child(div().min_w(0).truncate().text_color(t.dim).when(s.category === "unknown", (x) => x.font_family(mono()).text_size(11.5)).child(target)))
      .when(s.diff != null && (s.diff.added || s.diff.removed), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.ansi2).child(`+${s.diff.added}`)).child(div().flex_none().text_size(11.5).text_color(t.ansi1).child(`−${s.diff.removed}`)))
      .when(s.exit != null && s.exit !== 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`exit ${s.exit}`)))
      .when(state === "stopped", (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("interrupted")))
      .when(Boolean(detail), (el) => el.child(ic(open ? "chevron-down" : "chevron-right", 12, t.dim))))
    .when(open && s.category === "unknown", (el) => el.child(commandCard(c, s, live)))
    .when(open && s.category !== "unknown" && Boolean(s.diff), (el) => el.child(diffCard(c, s)))
    .when(open && s.category !== "unknown" && !s.diff && Boolean(s.output), (el) => el.child(outputCard(c, s)))
    .when(Boolean(s.images?.length), (el) => el.child(thumbs(c, s.images, `si-${key}`, false)));
}
function runRow(c, run, live) {
  const { t, tx } = c, key = `run-${c.key}${run[0].id}`, open = tx.open[key] ?? false;
  const failed = run.filter((s) => s.done && s.error).length, going = live && run.some((s) => !s.done);
  const files = run.reduce((n, s) => n + (s.diff ? 1 : 0), 0);
  return v_flex()
    .child(h_flex().id(key).pl(c.nested ? 0 : 28).min_h(24).gap(6).items_center().cursor_pointer().text_size(12.5).text_color(t.muted)
      .hover((x) => x.text_color(t.foreground)).on_click((_e, cx) => { tx.open[key] = !open; cx.notify(); })
      .child(going ? spinner(12, t.working) : ic(ICONS[run[run.length - 1].category] ?? "wrench", 13, t.dim))
      .child(div().min_w(0).truncate().child(runSentence(run, going)))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${run.length} tool calls`))
      .when(failed > 0, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.ansi1).child(`${failed} failed`)))
      .when(files > 0 && !open, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(files === 1 ? "1 changed file" : `${files} changed files`)))
      .child(ic(open ? "chevron-down" : "chevron-right", 12, t.dim)))
    .when(open, (el) => el.child(v_flex().pl(c.nested ? 12 : 12).children(run.map((s) => stepRow(c, s, live)))))
    .when(!open && going, (el) => el.child(stepRow(c, run[run.length - 1], live)));
}
function fileChip(c, file, id) {
  const { t, b } = c;
  return h_flex().id(`${c.key}${id}`).h(20).max_w(260).px(6).gap(4).flex_none().items_center().rounded(6).bg(t.raised).cursor_pointer()
    .text_size(12).text_color(t.foreground).hover((s) => s.bg(t.hover)).tooltip(file)
    .on_click((_e, cx) => { cx.stop_propagation(); openPath(absPath(b, file)); })
    .child(div().truncate().child(base(file)));
}
const cardBox = (t) => v_flex().mt(4).mb(6).rounded(8).border_1().border_color(t.border).bg(t.surface).overflow_hidden();
const cardHead = (t) => h_flex().h(30).px(10).gap(8).items_center().border_b_1().border_color(t.border).text_size(11.5).text_color(t.dim);
function copyButton(c, key, label, text) {
  const { t, v } = c, done = c.tx.copied === key;
  return h_flex().id(`${c.key}${key}`).size(22).flex_none().items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
    .tooltip(done ? "Copied" : label).on_click((_e, cx) => { cx.stop_propagation(); copy(v, cx, key, typeof text === "function" ? text() : text); })
    .child(ic(done ? "check" : "copy", 13, done ? t.ansi2 : t.muted));
}
// The lines of an output, folded after a screenful.
function outputLines(c, key, text, empty) {
  const { t, tx } = c, lines = String(text ?? "").replace(/\s+$/, "").split("\n"), full = tx.open[`full-${key}`];
  if (!String(text ?? "").trim()) return div().px(10).py(8).text_size(12).text_color(t.dim).child(empty);
  const shown = full ? lines : lines.slice(0, 16);
  return v_flex().px(10).py(8).gap(4)
    .child(div().text_size(11.5).font_family(mono()).text_color(t.muted).child(shown.join("\n")))
    .when(lines.length > 16, (el) => el.child(div().id(`${c.key}full-${key}`).text_size(11.5).text_color(t.accent).cursor_pointer().on_click(toggle(c, `full-${key}`))
      .child(full ? "Show less" : "Show full output")));
}
function commandCard(c, s, live) {
  const { t } = c, key = `cmd-${s.id}`;
  return cardBox(t)
    .child(cardHead(t).child("Command").child(div().flex_1())
      .when(s.exit != null, (el) => el.child(div().text_color(s.exit === 0 ? t.dim : t.ansi1).child(`exit ${s.exit}`)))
      .child(copyButton(c, `cc-${key}`, "Copy command", s.command ?? "")))
    .child(div().px(10).py(8).border_b_1().border_color(t.border).text_size(12).font_family(mono()).text_color(t.foreground).child(s.command ?? ""))
    .child(outputLines(c, key, s.output, !s.done && live ? "No output yet." : "No output."));
}
function outputCard(c, s) {
  const { t } = c;
  return cardBox(t).child(cardHead(t).child("Result").child(div().flex_1()).child(copyButton(c, `co-${s.id}`, "Copy", s.output))).child(outputLines(c, `out-${s.id}`, s.output, "No output."));
}
const diffText = (d) => [`--- a/${d.file ?? ""}`, `+++ b/${d.file ?? ""}`, ...d.lines.map((l) => (l.sign === "@" ? "@@" : `${l.sign}${l.text}`))].join("\n");
function diffCard(c, s) {
  const { t, tx } = c, d = s.diff, key = `diff-${c.key}${s.id}`, all = tx.open[`more-${key}`], lines = all ? d.lines : d.lines.slice(0, 40);
  return cardBox(t)
    .child(cardHead(t).child(ic(d.created ? "plus" : "pencil", 12, t.dim)).when(Boolean(d.file), (el) => el.child(fileChip(c, d.file, `dc-${key}`)))
      .child(div().text_color(t.ansi2).child(`+${d.added}`)).child(div().text_color(t.ansi1).child(`−${d.removed}`))
      .when(Boolean(d.created), (el) => el.child("New file")).child(div().flex_1()).child(copyButton(c, `cd-${key}`, "Copy diff", () => diffText(d))))
    .child(v_flex().py(4).children(lines.map((l) => l.sign === "@"
      ? div().px(10).py(2).text_size(11).text_color(t.dim).child("Lines not shown")
      : h_flex().px(6).gap(6).font_family(mono()).text_size(11.5).bg(l.sign === "+" ? tint(t.ansi2, "22") : l.sign === "-" ? tint(t.ansi1, "22") : CLEAR)
        .child(div().w(10).flex_none().text_color(l.sign === "+" ? t.ansi2 : l.sign === "-" ? t.ansi1 : t.dim).child(l.sign === " " ? "" : l.sign === "-" ? "−" : "+"))
        .child(div().min_w(0).text_color(t.foreground).child(l.text || " ")))))
    .when(d.lines.length > 40, (el) => el.child(div().id(`${c.key}more-${key}`).px(10).py(6).text_size(11.5).text_color(t.accent).cursor_pointer().on_click(toggle(c, `more-${key}`))
      .child(all ? "Show less" : `Show ${d.lines.length - 40} more`)));
}
// The task list a TodoWrite / update_plan call set, with what changed since the last one (Orca's plan card).
function taskCard(c, s) {
  const { t, tx } = c, key = `tasks-${c.key}${s.id}`, now = s.tasks ?? [], was = c.tasks ?? [];
  c.tasks = now;
  const old = new Map(was.map((x) => [x.text, x.status]));
  const changes = [];
  for (const x of now) {
    const before = old.get(x.text);
    if (before == null) changes.push(`Added ${x.text}`);
    else if (before !== x.status) changes.push(x.status === "completed" ? `Completed ${x.text}` : x.status === "in_progress" ? `Started ${x.text}` : `Marked pending: ${x.text}`);
  }
  for (const x of was) if (!now.some((y) => y.text === x.text)) changes.push(`Removed ${x.text}`);
  const done = now.filter((x) => x.status === "completed").length, open = tx.open[key];
  const icon = (st) => (st === "completed" ? ic("circle-check", 13, t.ansi2) : st === "in_progress" ? ic("circle-dashed", 13, t.accent) : ic("circle", 13, t.dim));
  return v_flex().pl(c.nested ? 0 : 28).py(2)
    .child(cardBox(t)
      .child(cardHead(t).child(ic("list-checks", 13, t.dim)).child(div().text_color(t.foreground).font_medium().child("Tasks")).child(div().flex_1()).child(`${done} of ${now.length}`))
      .child(v_flex().px(10).py(6).gap(2)
        .when(!now.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No tasks")))
        .when(now.length > 0 && !changes.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("Tasks unchanged")))
        .children(changes.slice(0, 4).map((line) => div().text_size(12.5).text_color(t.muted).truncate().child(line)))
        .when(changes.length > 4, (el) => el.child(div().text_size(11.5).text_color(t.dim).child(`+${changes.length - 4} more`))))
      .when(now.length > 0, (el) => el.child(h_flex().id(`${c.key}${key}`).px(10).py(5).gap(4).items_center().border_t_1().border_color(t.border).cursor_pointer()
        .text_size(11.5).text_color(t.dim).hover((x) => x.text_color(t.foreground)).on_click(toggle(c, key))
        .child(ic(open ? "chevron-down" : "chevron-right", 12, t.dim)).child("Full task list")))
      .when(Boolean(open), (el) => el.child(v_flex().px(10).pb(8).gap(3).children(now.map((x) => h_flex().gap(6).items_center().text_size(12.5)
        .text_color(x.status === "completed" ? t.dim : t.foreground).child(icon(x.status)).child(div().min_w(0).child(x.text))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(x.status === "completed" ? "Completed" : x.status === "in_progress" ? "In progress" : "Pending")))))));
}
// A subagent's card: what it was asked, what it answered, and its own conversation (Orca native-chat subagent card).
function subagentCard(c, s, live) {
  const { t, tx, v, b } = c, key = `sub-${c.key}${s.id}`, open = tx.open[key], state = stateOf(s, live);
  const prompt = String(s.input?.prompt ?? s.input?.message ?? ""), title = String(s.input?.description ?? clip(prompt, 80) ?? "Subagent");
  const status = state === "running" ? "Running" : state === "failed" ? "Failed" : state === "stopped" ? "Stopped before replying" : !String(s.output ?? "").trim() ? "Ended without a reply" : "";
  const meta = [s.sub?.tools ? (s.sub.tools === 1 ? "1 tool call" : `${s.sub.tools} tool calls`) : "", s.sub?.took ? span(s.sub.took) : ""].filter(Boolean).join(" · ");
  const conv = `conv-${key}`, steps = tx.subs[s.callId];
  return v_flex().pl(c.nested ? 0 : 28).py(2).child(cardBox(t)
    .child(h_flex().id(`${c.key}${key}`).h(34).px(10).gap(8).items_center().cursor_pointer().hover((x) => x.bg(t.hover)).on_click(toggle(c, key))
      .child(state === "running" ? spinner(13, t.working) : ic("bot", 14, state === "failed" ? t.ansi1 : t.muted))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child("Subagent"))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(title))
      .when(Boolean(status), (el) => el.child(div().flex_none().text_size(11.5).text_color(state === "failed" ? t.ansi1 : t.dim).child(status)))
      .when(Boolean(meta), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(meta)))
      .child(ic(open ? "chevron-down" : "chevron-right", 12, t.dim)))
    .when(Boolean(open), (el) => el.child(v_flex().px(10).pb(10).gap(6).border_t_1().border_color(t.border)
      .when(Boolean(prompt), (x) => x.child(div().pt(8).text_size(11).font_semibold().text_color(t.dim).child("Prompt")).child(div().text_size(12.5).text_color(t.muted).child(md(c, `sp-${key}`, clip0(prompt, 3000)))))
      .when(Boolean(String(s.output ?? "").trim()), (x) => x.child(div().pt(4).text_size(11).font_semibold().text_color(t.dim).child("Result")).child(div().text_size(12.5).child(md(c, `sr-${key}`, clip0(s.output, 6000)))))
      .when(S.readerOf(b) === "claude" && Boolean(s.callId), (x) => x.child(h_flex().id(`${c.key}${conv}`).pt(4).gap(4).items_center().cursor_pointer().text_size(11.5).text_color(t.dim)
        .hover((y) => y.text_color(t.foreground))
        .on_click((_e, cx) => {
          tx.open[conv] = !tx.open[conv];
          if (tx.open[conv] && !tx.subs[s.callId]) {
            tx.subs[s.callId] = "loading";
            cx.spawn(async (cx) => { try { tx.subs[s.callId] = await S.subagentTranscript(b, c.chat, s.callId); } catch { tx.subs[s.callId] = []; } cx.notify(); });
          }
          cx.notify();
        })
        .child(ic(tx.open[conv] ? "chevron-down" : "chevron-right", 12, t.dim)).child("Conversation")))
      .when(Boolean(tx.open[conv]), (x) => x.child(steps === "loading" || steps == null ? div().text_size(12).text_color(t.dim).child("Loading…")
        : !steps.length ? div().text_size(12).text_color(t.dim).child("No steps yet")
        : v_flex().pl(8).border_l_2().border_color(t.border).children(renderTranscriptItems(v, b, steps, { t, nested: true, key: `${c.key}sub${s.id}-`, chat: c.chat })))))));
}
const clip0 = (s, n) => { s = String(s ?? ""); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
function thinkingRow(c, x, live) {
  const { t, tx } = c, key = `th-${c.key}${x.id}`, open = tx.open[key], has = Boolean(String(x.text ?? "").trim());
  const label = live ? "Thinking" : x.took >= 1000 ? `Thought for ${span(x.took)}` : "Thought";
  return v_flex().pl(c.nested ? 0 : 28)
    .child(h_flex().id(key).min_h(24).gap(6).items_center().text_size(12.5).text_color(t.dim)
      .when(has, (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(toggle(c, key)))
      .child(live ? spinner(12, t.working) : ic("brain", 13, t.dim)).child(label)
      .when(has, (el) => el.child(ic(open ? "chevron-down" : "chevron-right", 12, t.dim))))
    .when(Boolean(open) && has, (el) => el.child(div().pl(19).pb(4).text_size(12.5).text_color(t.muted).child(md(c, `tht-${x.id}`, x.text))));
}
// The files a finished turn changed, as Orca's turn rollup lists them.
function rollup(c, id, entries) {
  const { t, tx } = c, files = new Map();
  for (const s of entries) if (s.kind === "step" && s.diff && s.done && !s.error) {
    const f = s.diff.file ?? s.file ?? "file", had = files.get(f) ?? { added: 0, removed: 0, steps: [] };
    had.added += s.diff.added; had.removed += s.diff.removed; had.steps.push(s); files.set(f, had);
  }
  if (!files.size) return;
  const key = `roll-${c.key}${id}`, open = tx.open[key];
  push(c, v_flex().py(2)
    .child(h_flex().id(key).h(26).gap(6).items_center().cursor_pointer().text_size(12.5).text_color(t.muted).hover((s) => s.text_color(t.foreground)).on_click(toggle(c, key))
      .child(ic("pencil", 13, t.dim)).child(files.size === 1 ? "1 changed file" : `${files.size} changed files`)
      .child(ic(open ? "chevron-down" : "chevron-right", 12, t.dim)))
    .when(Boolean(open), (el) => el.child(v_flex().pl(19).gap(2).children([...files].map(([f, x]) => {
      const fk = `rf-${key}-${f}`;
      return v_flex().child(h_flex().id(`${c.key}${fk}`).h(24).gap(6).items_center().cursor_pointer().on_click(toggle(c, fk))
        .child(fileChip(c, f, `rc-${fk}`)).child(div().text_size(11.5).text_color(t.ansi2).child(`+${x.added}`)).child(div().text_size(11.5).text_color(t.ansi1).child(`−${x.removed}`))
        .child(ic(tx.open[fk] ? "chevron-down" : "chevron-right", 12, t.dim)))
        .when(Boolean(tx.open[fk]), (y) => y.children(x.steps.map((s) => diffCard(c, s))));
    })))), `roll-${id}`);
}

// ---- messages ----

// Pictures in a row; a press opens them large.
function thumbs(c, images, id, right) {
  const { t, tx } = c, list = images.filter((im) => im.path || im.file);
  return h_flex().pt(4).gap(6).flex_wrap().when(right, (el) => el.justify_end()).children(list.map((im, k) => im.path
    ? div().id(`${c.key}${id}-${k}`).h(120).max_w(220).rounded(8).overflow_hidden().border_1().border_color(t.border).cursor_pointer().tooltip("View image")
      .on_click((_e, cx) => { tx.gallery = { list, at: k }; cx.notify(); }).child(image(im.path).h(120).w(160))
    : h_flex().id(`${c.key}${id}-${k}`).h(28).px(8).gap(6).items_center().rounded(8).border_1().border_color(t.border).text_size(12).text_color(t.dim).cursor_pointer()
      .on_click(() => openPath(im.file)).child(ic("image", 13, t.dim)).child(im.file ? base(im.file) : "Pasted image")));
}
// A long paste kept in a file, shown as an attachment.
function pasteChip(c, f, id) {
  const { t, tx } = c, key = `paste-${c.key}${id}`, open = tx.open[key], body = tx.pastes[f.file];
  return v_flex().items_end().gap(4)
    .child(h_flex().id(`${c.key}${key}`).h(28).px(8).gap(6).items_center().rounded(8).border_1().border_color(t.border).bg(t.raised).cursor_pointer()
      .tooltip("Preview attachment").text_size(12).text_color(t.foreground)
      .on_click((_e, cx) => {
        tx.open[key] = !open;
        if (!open && body == null) cx.spawn(async (cx) => { tx.pastes[f.file] = (await readTextFile(f.file)) ?? ""; cx.notify(); });
        cx.notify();
      })
      .child(ic("file-text", 13, t.muted)).child(f.name ?? "Pasted text"))
    .when(Boolean(open), (el) => el.child(v_flex().w_full().max_w(600).rounded(8).border_1().border_color(t.border).bg(t.surface)
      .child(cardHead(t).child(f.name ?? "Pasted text").child(div().flex_1())
        .child(copyButton(c, `pc-${key}`, tx.copied === `pc-${key}` ? "Copied contents" : "Copy contents", body ?? ""))
        .child(iconButton(`${c.key}po-${key}`, "external-link", t, () => openPath(f.file))))
      .child(body == null ? div().p(10).text_size(12).text_color(t.dim).child("Loading…") : outputLines(c, key, body, ""))));
}
// The owner's message: a bubble folded when long, its pictures and pastes, and its hover actions.
function bubble(c, i, faint) {
  const { t, tx } = c, key = `u-${c.key}${i.id}`, full = tx.open[`full-${key}`];
  const text = i.tag ? `Re ${i.tag}: ${i.text}` : String(i.text ?? "");
  const lines = text.split("\n"), long = lines.length > 12 || text.length > 900;
  const shown = long && !full ? clip0(lines.slice(0, 10).join("\n"), 700) : text;
  if (!faint && !c.nested) c.users.push({ row: c.rows.length, item: i });
  const marks = i.marks ?? [], results = marks.find((m) => m.startsWith("results "));
  const caption = [results ? `Sent with ${results.slice(8) === "1" ? "1 automation result" : `${results.slice(8)} automation results`}` : "", marks.includes("soul") ? "Updated soul applied" : "", marks.includes("memory") ? "Memory edited outside this chat" : ""].filter(Boolean).join(" · ");
  return v_flex().id(key).w_full().items_end().pt(14).pb(2).gap(2)
    .on_hover((on, cx) => { if (on) tx.hover = key; else if (tx.hover === key) tx.hover = null; cx.notify(); })
    .when(Boolean(text.trim()), (el) => el.child(v_flex().max_w(600).px(14).py(10).rounded(12).border_1().border_color(t.border).bg(t.raised).text_size(fs(13.5)).opacity(faint ? 0.55 : 1)
      .child(md(c, `ut-${key}`, escapeMd(shown)))
      .when(long, (x) => x.child(div().id(`${c.key}fold-${key}`).pt(4).text_size(12).text_color(t.accent).cursor_pointer().on_click(toggle(c, `full-${key}`))
        .child(full ? "Show less" : "Show full message")))))
    .when(Boolean(i.images?.length), (el) => el.child(thumbs(c, i.images, `ui-${key}`, true)))
    .children((i.files ?? []).map((f, k) => pasteChip(c, f, `${i.id}-${k}`)))
    .when(Boolean(caption), (el) => el.child(div().text_size(11).text_color(t.dim).child(caption)))
    .when(!faint && !c.nested, (el) => el.child(hoverBar(c, i, key, true)));
}
// The words of a reply, its code blocks framed with their language and a copy button.
function segments(text) {
  const out = [], lines = String(text ?? "").split("\n");
  let prose = [], code = null;
  for (const l of lines) {
    const fence = /^\s*```\s*([\w#+.-]*)\s*$/.exec(l);
    if (code) { if (/^\s*```\s*$/.test(l)) { out.push(code); code = null; } else code.lines.push(l); }
    else if (fence) { if (prose.length) out.push({ text: prose.join("\n") }); prose = []; code = { lang: fence[1], lines: [] }; }
    else prose.push(l);
  }
  if (code) out.push(code);
  if (prose.length) out.push({ text: prose.join("\n") });
  return out.map((s) => (s.lines ? { code: true, lang: s.lang, text: s.lines.join("\n") } : s)).filter((s) => s.code || s.text.trim());
}
function richText(c, id, text, quotable = false) {
  const { t } = c;
  return v_flex().gap(6).children(segments(text).map((s, k) => !s.code ? md(c, `${id}-${k}`, s.text, quotable)
    : v_flex().rounded(8).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
      .child(h_flex().h(28).px(10).gap(6).items_center().border_b_1().border_color(t.border).text_size(11.5).text_color(t.dim)
        .child(ic("code", 12, t.dim)).child(s.lang || "Code").child(div().flex_1()).child(copyButton(c, `code-${id}-${k}`, "Copy code", s.text)))
      .child(div().px(4).text_size(codeFs(12.5)).child(md(c, `${id}-${k}c`, `\`\`\`${s.lang}\n${s.text}\n\`\`\``, quotable)))));
}
function assistant(c, x) {
  const key = `a-${c.key}${x.id}`, { tx } = c;
  return v_flex().id(key).w_full().py(5).gap(2)
    .on_hover((on, cx) => { if (on) tx.hover = key; else if (tx.hover === key) tx.hover = null; cx.notify(); })
    .child(div().text_size(fs(13.5)).when(Boolean(ink(c.t)), (el) => el.text_color(ink(c.t))).child(richText(c, `m-${x.id}`, x.text, true)))
    .when(!c.nested, (el) => el.child(hoverBar(c, x, key, false)));
}
// What a message offers under the pointer: Copy message, its time, Fork from this response, Rewind to here.
function hoverBar(c, i, key, mine) {
  const { t, tx, v, b } = c, on = tx.hover === key, fork = typeof v.forkChat === "function";
  const before = mine ? uuidBefore(v.items, i.id) : null;
  return h_flex().h(22).gap(2).items_center().when(mine, (el) => el.justify_end()).opacity(on ? 1 : 0)
    .when(!mine, (el) => el.child(copyButton(c, `cm-${key}`, "Copy message", i.text)))
    .when(fork && !mine && Boolean(i.uuid), (el) => el.child(h_flex().id(`${c.key}fk-${key}`).size(22).items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .tooltip(tx.forking === key ? "Forking this chat…" : "Fork from this response").on_click((_e, cx) => forkAt(v, b, i.uuid, key, null, cx)).child(ic("git-fork", 13, t.muted))))
    .when(fork && mine, (el) => el.child(h_flex().id(`${c.key}rw-${key}`).size(22).items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .tooltip(before ? "Rewind to here" : "Available after the first reply.").on_click((_e, cx) => { if (before) forkAt(v, b, before, key, i.text, cx); }).child(ic("undo-2", 13, before ? t.muted : t.dim))))
    .when(mine, (el) => el.child(copyButton(c, `cm-${key}`, "Copy message", i.text)))
    .when(Boolean(i.at), (el) => el.child(div().px(4).text_size(11).text_color(t.dim).child(stamp(i.at))));
}
// The last agent message before an owner's message (its uuid: where a rewind forks).
function uuidBefore(items, id) {
  const k = items.findIndex((x) => x.id === id);
  for (let j = k - 1; j >= 0; j--) if (items[j].uuid && items[j].kind !== "user") return items[j].uuid;
  return null;
}
// Fork from a reply (WP3's `v.forkChat`), and for a rewind, put the owner's words back in the box.
function forkAt(v, b, uuid, key, text, cx) {
  if (v.tx.forking) return;
  v.tx.forking = key;
  cx.spawn(async (cx) => {
    try {
      const id = await v.forkChat?.(b, v.chat, uuid);
      if (id && id !== v.chat) v.selectChat(id, cx);
      if (text != null) v.msg?.set_value(text);
    } catch (e) { v.note = `Couldn't fork this chat: ${e?.message ?? e}`; }
    v.tx.forking = null;
    cx.notify();
  });
  cx.notify();
}

// ---- notices and other rows ----

function itemNote(c, x) {
  const { t, v, b } = c;
  return h_flex().id(`${c.key}note-${x.id}`).h(26).gap(6).items_center().cursor_pointer().text_size(13).text_color(t.muted)
    .on_click((_e, cx) => { v.side = "home"; v.narrowPanel = true; v.openTheItem(x.n, cx); })
    .child(ic("list-todo", 14, t.muted)).child(x.text)
    .child(h_flex().h(20).max_w(420).px(6).items_center().rounded(6).bg(t.raised).text_size(12).text_color(t.foreground)
      .child(div().truncate().child(`#${x.n} ${(v.itemsBy?.[b.slug] ?? []).find((i) => i.n === x.n)?.title ?? ""}`)))
    .when(Boolean(x.tail), (el) => el.child(x.tail));
}
function errorNotice(c, x) {
  const { t } = c;
  return h_flex().my(4).px(10).py(8).gap(8).items_start().rounded(8).border_1().border_color(tint(t.ansi1, "66")).bg(tint(t.ansi1, "14"))
    .child(ic("triangle-alert", 14, t.ansi1)).child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(x.text))
    .child(copyButton(c, `ce-${x.id}`, "Copy error", x.text));
}
const centered = (c, icon, text) => h_flex().w_full().justify_center().py(8).gap(6).items_center().text_size(11.5).text_color(c.t.dim).when(Boolean(icon), (el) => el.child(ic(icon, 12, c.t.dim))).child(text);
function divider(c, text, color) {
  const { t } = c;
  return h_flex().w_full().py(8).gap(10).items_center().child(div().h(1).flex_1().bg(color ?? t.border)).child(div().text_size(11.5).text_color(color ?? t.dim).child(text)).child(div().h(1).flex_1().bg(color ?? t.border));
}
const head = (t, icon, text) => h_flex().gap(6).items_center().text_size(13).text_color(t.muted).child(ic(icon, 14, t.muted)).child(div().truncate().child(text));
function limitRow(c, i) {
  const { t, b, tx } = c, agent = S.agentName(S.agentOf(b)), key = `lim-${c.key}${i.id}`, open = tx.open[key];
  return v_flex().my(8).p(12).gap(6).rounded(10).border_1().border_color("#d97706").bg(t.surface)
    .child(h_flex().gap(8).items_center().child(ic("triangle-alert", 14, "#d97706")).child(div().flex_1().text_size(13).font_semibold().child(`${agent} limit hit`))
      .child(h_flex().id(`${c.key}${key}`).gap(4).items_center().cursor_pointer().text_size(11.5).text_color(t.dim).on_click(toggle(c, key)).child(open ? "Hide details" : "Show details"))
      .child(button(`cl-ho-${key}`, "Hand off", c.t, () => handoffDialog(b.slug, c.chat)))
      .child(copyButton(c, `cl-${key}`, "Copy error", i.text)))
    .child(div().text_size(12).text_color(t.muted).child(i.reset ? `Back at ${resetAt(i.reset)}${i.window ? ` · ${i.window} limit` : ""}` : "Reset time unknown."))
    .when(Boolean(open), (el) => el.child(div().p(8).rounded(6).bg(t.background).text_size(12).font_family(mono()).text_color(t.muted).child(i.text)));
}
function drawOther(c, i) {
  const { t, v, b } = c;
  if (i.kind === "user") { push(c, bubble(c, i, false), i.id); return; }
  // The agent changed under the chat (handoff.js): Orca's "Switched from {from} to {to}".
  if (i.kind === "handoff") { push(c, h_flex().w_full().justify_center().py(8).gap(6).items_center().text_size(11.5).text_color(t.dim).child(div().child(`Switched from ${i.r.from} to ${i.r.to}`)).child(ic("arrow-right", 12, t.dim)), i.id); return; }
  if (i.kind === "result") {
    // An automation's result, as the owner sees it; the bot itself reads it with their next message.
    const r = i.r, line = r.text.split("\n")[0];
    push(c, v_flex().pt(12).pb(2).gap(3)
      .child(head(t, "calendar-clock", `${r.name} ${r.outcome === "finished" ? "finished" : "couldn't finish"}${line && r.outcome === "finished" ? `: ${clip(line, 140)}` : ""} · ${clock(r.at)}`))
      .when(r.outcome !== "finished" || r.text.includes("\n") || line.length > 140, (el) => el.child(div().pl(20).text_size(12.5).text_color(r.outcome === "finished" ? t.muted : t.ansi1).child(clip(r.text, 700))))
      .when(!r.seen, (el) => el.child(div().pl(20).text_size(11.5).text_color(t.dim).child(`${b.name} hasn't read this yet. It goes with your next message.`))), i.id);
    return;
  }
  if (i.kind === "memory") {
    const r = i.r, n = r.added.length + r.removed.length;
    const text = r.by === "tidy" ? `Tidied memory · ${n} ${n === 1 ? "change" : "changes"}`
      : r.by === "kept" ? `Kept ${(r.kept ?? []).length === 1 ? "a memory line" : `${(r.kept ?? []).length} memory lines`} it took out`
      : `Memory updated · ${[r.added.length ? `${r.added.length} added` : "", r.removed.length ? `${r.removed.length} removed` : ""].filter(Boolean).join(", ")}`;
    push(c, h_flex().id(`memrow-${r.id}`).h(26).gap(6).items_center().cursor_pointer().text_size(12.5).text_color(t.muted).hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { if (r.by === "tidy") reviewDialog(b.slug); else { v.memTab = "history"; v.narrowPanel = true; v.tab("memory", cx); } })
      .child(ic(r.by === "tidy" ? "archive" : "book-open", 13, t.muted)).child(text).child(div().text_color(t.dim).child(r.by === "tidy" ? "· Review" : "· Open memory")), i.id);
    return;
  }
  if (i.kind === "owner-items") {
    const chip = (n) => h_flex().h(20).max_w(300).px(6).flex_none().items_center().rounded(6).bg(t.raised).text_size(12).text_color(t.foreground)
      .child(div().truncate().child(`#${n} ${(v.itemsBy?.[b.slug] ?? []).find((x) => x.n === n)?.title ?? ""}`));
    const text = i.verb === "done" ? "You marked" : i.verb === "canceled" ? "You canceled" : `You moved ${i.ns.length === 1 ? "" : `${i.ns.length} items`}`.trim();
    push(c, h_flex().pt(10).pb(2).gap(6).flex_wrap().items_center().text_size(12.5).text_color(t.muted)
      .child(ic("list-todo", 13, t.muted)).child(text).children(i.ns.slice(0, 4).map(chip)).when(i.ns.length > 4, (el) => el.child(`+${i.ns.length - 4} more`))
      .child(i.verb === "done" ? "done" : i.verb === "canceled" ? "" : `to ${S.STATUS_NAMES[i.verb] ?? i.verb}`), i.id);
    return;
  }
  if (i.kind === "limit") { push(c, limitRow(c, i), i.id); return; }
  if (i.kind === "compact") { push(c, divider(c, "Context compacted"), i.id); return; }
  if (i.kind === "notice") { push(c, centered(c, i.tone === "fork" ? "git-fork" : "info", i.text), i.id); return; }
  if (i.kind === "sched") {
    push(c, v_flex().pt(14).pb(2).gap(3)
      .child(head(t, "calendar-clock", `${i.result ? "Result" : "Scheduled"} · ${i.text}${i.at ? ` · ${clock(i.at)}` : ""}`))
      .when(Boolean(i.result) && Boolean(i.body), (el) => el.child(div().pl(20).text_size(12.5).text_color(t.dim).child(clip(i.body.replace(/^Result of "[^"]*":\s*/, ""), 500)))), i.id);
    return;
  }
  if (i.kind === "mail") { push(c, v_flex().pt(14).pb(2).gap(3).child(head(t, "mail", `From ${i.from}${i.type ? ` · ${i.type}` : ""}`)).child(div().pl(20).text_size(12.5).text_color(t.dim).child(clip(i.text, 400))), i.id); return; }
  if (i.kind === "worker") {
    push(c, v_flex().id(`wk-${c.key}${i.id}`).pt(14).pb(2).gap(3).cursor_pointer()
      .on_click(() => { const w = W.workerTerm(b, i.n); if (w) v.peek(w.address); })
      .child(head(t, "git-branch", `Worker #${i.n} ${i.type}`)).child(div().pl(20).text_size(12.5).text_color(t.dim).child(clip(i.text, 500))), i.id);
    return;
  }
  if (i.kind === "screen") { push(c, div().my(8).p(10).rounded(8).bg(t.surface).border_1().border_color(t.border).text_size(12).font_family(mono()).child(i.text || "(nothing on its screen yet)"), i.id); return; }
  if (i.kind === "receipt") { push(c, receiptRow(c, i.r), i.id); return; }
  if (i.kind === "request") { push(c, requestCard(c, i.r), i.id); return; }
  if (i.kind === "import-plan") { push(c, importPlanCard(c, i.r), i.id); return; }
  if (i.kind === "import-done") { push(c, importDoneCard(c, i.r), i.id); return; }
  if (i.kind === "note" && i.stop) { push(c, centered(c, "circle-slash", i.text), i.id); return; }
  push(c, centered(c, null, i.text), i.id);
}

// What the owner answered to a prompt, kept in the chat (Orca's resolution receipt).
function receiptRow(c, r) {
  const { t } = c;
  return h_flex().py(4).gap(6).items_center().text_size(12).text_color(t.dim)
    .child(ic(r.kind === "question" ? "message-square-more" : r.answer === "Declined" ? "circle-x" : "shield-check", 13, t.dim))
    .child(div().flex_none().child(r.kind === "question" ? "Answered" : r.answer)).child(div().flex_none().child("·"))
    .child(div().min_w(0).truncate().child(`${r.who ? `${r.who}: ` : ""}${r.title}${r.kind === "question" && r.answer ? ` → ${r.answer}` : ""}`))
    .child(div().flex_none().child(`· ${stamp(r.at)}`));
}
// What the bot asked another bot (WP6's request-cards.jsonl), as Orca's bot request card.
function requestCard(c, r) {
  const { t, tx } = c, key = `req-${c.key}${r.id}`, open = tx.open[key];
  const failed = ["refused", "unanswered"].includes(r.outcome), running = ["sent", "running", "queued"].includes(r.outcome);
  const heading = failed && r.outcome === "refused" ? "Not sent to" : r.type === "handoff" ? "Handed to" : r.type === "status" ? "Told" : "Asked";
  const reason = r.reason === "paused" ? `${r.toName ?? r.to} is paused.` : r.reason === "off" ? "Bots are off." : r.reason ? r.reason : r.outcome === "refused" ? `${r.toName ?? r.to} couldn't take it.` : "";
  return v_flex().my(4).rounded(8).border_1().border_color(failed ? tint(t.ansi1, "66") : t.border).bg(t.surface)
    .child(h_flex().id(key).h(32).px(10).gap(8).items_center().when(Boolean(r.answer || reason), (el) => el.cursor_pointer().on_click(toggle(c, key)))
      .child(ic("send", 13, failed ? t.ansi1 : t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(`${heading} ${r.toName ?? r.to} · ${r.subject ?? ""}`))
      .when(running, (el) => el.child(h_flex().gap(4).items_center().text_size(11.5).text_color(t.dim).child(spinner(10, t.working)).child(r.outcome === "queued" ? "Queued" : "Running")))
      .when(failed, (el) => el.child(div().text_size(11.5).text_color(t.ansi1).child(r.outcome === "refused" ? "Failed" : "No answer")))
      .when(r.outcome === "answered", (el) => el.child(div().text_size(11.5).text_color(t.dim).child(r.answeredAt ? `Answered · ${stamp(r.answeredAt)}` : "Answered")))
      .when(Boolean(r.answer || reason), (el) => el.child(ic(open ? "chevron-down" : "chevron-right", 12, t.dim))))
    .when(Boolean(open), (el) => el.child(div().px(10).pb(10).text_size(12.5).text_color(t.muted).child(r.answer ? md(c, `ra-${key}`, String(r.answer)) : reason)));
}
const GROUPS = [["comes", "Comes over"], ["changed", "Comes over with changes"], ["already", "Already here"], ["stays", "Stays in {app}"]];
// The bot's import plan: what comes over from the old app, with a box per thing that can (Orca bot-import-cards).
function importPlanCard(c, r) {
  const { t, tx, v, b } = c, left = (tx.leftOut[r.id] ??= new Set());
  const items = r.items ?? [], bring = items.map((x, k) => [x, k]).filter(([x]) => x.group === "comes" || x.group === "changed");
  const chosen = bring.filter(([, k]) => !left.has(k)).length, sent = r.answered || tx.sending[`imp-${r.id}`] === "sent";
  return v_flex().my(8).p(12).gap(8).rounded(10).border_1().border_color(t.border).bg(t.surface)
    .child(h_flex().gap(8).items_center().child(ic("download", 14, t.muted)).child(div().text_size(13).font_semibold().child(r.again ? `From ${r.app}, again` : `From ${r.app}`))
      .child(div().text_size(12).text_color(t.dim).child(r.name ?? "")))
    .children(GROUPS.map(([g, title]) => [g, title.replace("{app}", r.app), items.map((x, k) => [x, k]).filter(([x]) => x.group === g)]).filter(([, , list]) => list.length).map(([g, title, list]) => v_flex().gap(4)
      .child(div().text_size(11).font_semibold().text_color(t.dim).child(title))
      .children(list.map(([x, k]) => h_flex().id(`${c.key}imp-${r.id}-${k}`).gap(8).items_start()
        .when((g === "comes" || g === "changed") && !sent, (el) => el.cursor_pointer().on_click((_e, cx) => { if (left.has(k)) left.delete(k); else left.add(k); cx.notify(); }))
        .child(g === "comes" || g === "changed" ? ic(left.has(k) ? "square" : "square-check", 14, left.has(k) ? t.dim : t.accent) : ic(g === "already" ? "check" : "circle-slash", 14, t.dim))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12.5).text_color(t.foreground).child(`${x.what}${x.to ? ` → ${x.to}` : ""}`))
          .child(div().text_size(12).text_color(t.muted).child(x.why ?? "")))))))
    .child(h_flex().gap(8).items_center()
      .child(div().flex_1().text_size(11.5).text_color(t.dim).child(sent ? (chosen === 1 ? "Asked to import 1 item" : `Asked to import ${chosen} items`) : `${chosen} of ${bring.length} selected · keys and logins are never copied`))
      .when(!sent && chosen > 0, (el) => el.child(button(`${c.key}imp-go-${r.id}`, chosen === 1 ? "Import 1 item" : `Import ${chosen} items`, t, (cx) => {
        const dropped = items.filter((_x, k) => left.has(k));
        const text = dropped.length ? `Import ${chosen === 1 ? "it" : "these"}, but leave out: ${dropped.map((x) => x.what).join("; ")}.` : "Import all of it.";
        tx.sending[`imp-${r.id}`] = "sent";
        v.act(cx, async () => { await S.send(b, text, c.chat, { owner: true }); await markCard(b, r.id, { answered: true }); });
      }, true))));
}
function importDoneCard(c, r) {
  const { t, v } = c, stayed = r.stayed ?? [];
  return v_flex().my(8).p(12).gap(6).rounded(10).border_1().border_color(t.border).bg(t.surface)
    .child(h_flex().gap(8).items_center().child(ic("circle-check", 14, t.ansi2)).child(div().text_size(13).font_semibold().child("Import finished")))
    .child(div().text_size(12.5).child(`${r.name} came over from ${r.app}`))
    .children((r.created ?? []).map((x) => h_flex().gap(6).items_center().text_size(12.5).text_color(t.muted).child(ic("check", 12, t.dim)).child(`${x.what}${x.detail ? `: ${x.detail}` : ""}`)))
    .child(div().text_size(12).text_color(t.dim).child(stayed.length ? `Stayed in ${r.app}: ${stayed.join(", ")}. Nothing in ${r.app} was changed.` : `Nothing in ${r.app} was changed.`))
    .when(r.paused > 0, (el) => el.child(div().text_size(12).text_color(t.muted).child(`Automations are paused so nothing runs twice. Turn them on once the old bot is switched off in ${r.app}.`)))
    .child(h_flex().justify_end().child(button(`${c.key}imp-open-${r.id}`, "Open", t, (cx) => { v.side = "home"; v.narrowPanel = true; v.tab?.("home", cx); })));
}
async function markCard(b, id, patch) {
  const file = `${S.stateDir(b)}/chat-cards.jsonl`, had = (await readTextFile(file)) ?? "";
  await S.put(file, `${had}${had && !had.endsWith("\n") ? "\n" : ""}${JSON.stringify({ id, ...patch })}\n`);
}

// ---- what its agents ask ----

// The AskUserQuestion call a blocked Claude Code waits on, from the transcript.
function pendingQuestion(v) {
  for (let k = v.items.length - 1; k >= 0; k--) {
    const x = v.items[k];
    if (x.kind === "user") return null;
    if (x.kind === "step" && /^(AskUserQuestion|ask_user|question)$/i.test(x.name) && !x.done && Array.isArray(x.input?.questions) && x.input.questions.length) return x;
  }
  return null;
}
function whoOf(v, b, x) { return x.labels?.worker ? `Worker #${x.labels.worker}` : x.labels?.run ? `${b.name}'s automation run` : b.name; }
// Sends the owner's choice and keeps a receipt.
function answer(v, b, a, who, title, label, kind, cx, send) {
  const tx = v.tx;
  tx.sending[a] = true;
  cx.spawn(async (cx) => {
    try {
      await send();
      await P.keepAnswer(b, { chat: v.chat, who, title, answer: label, kind });
      delete v.prompts?.[a]; delete v.perms[a];
      tx.extras = await readExtras(b);
      tx.answer.set_value("");
    } catch (e) { v.note = String(e?.message ?? e); }
    delete tx.sending[a];
    cx.notify();
  });
  cx.notify();
}
const ROLE = { once: "Approved", always: "Always allowed", decline: "Declined" };
// Orca's approval card: what it wants to do, its details, and Approve once / Always allow / Decline.
function approvalCard(c, x, p, who) {
  const { t, tx, v, b } = c, a = x.address, collapsed = tx.collapsed[a], sending = tx.sending[a];
  const opt = (role) => p.options.find((o) => o.role === role);
  const detail = String(p.detail ?? ""), long = detail.split("\n").length > 6, showAll = tx.open[`det-${a}`];
  const act = (o, label) => (cx) => answer(v, b, a, who, p.title, label, "approval", cx, () => P.choose(a, o));
  return v_flex().id(`appr-${a}`).p(12).gap(8).rounded(10).border_1().border_color(ORANGE).bg(t.surface)
    .child(h_flex().gap(8).items_center()
      .child(ic("shield-question", 15, ORANGE))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(13).font_semibold().truncate().child(p.title))
        .child(div().text_size(11.5).text_color(t.dim).child(x.labels?.worker ? `Worker · ${who.replace(/^Worker /, "")}` : who)))
      .child(iconButton(`appr-col-${a}`, collapsed ? "chevron-up" : "chevron-down", t, (cx) => { tx.collapsed[a] = !collapsed; cx.notify(); })))
    .when(!collapsed && Boolean(p.question), (el) => el.child(div().text_size(12.5).text_color(t.muted).child(p.question)))
    .when(!collapsed && Boolean(detail), (el) => el.child(div().p(8).rounded(8).bg(t.background).text_size(12).text_color(t.muted).font_family(mono())
      .child(long && !showAll ? detail.split("\n").slice(0, 6).join("\n") : detail))
      .when(long, (y) => y.child(div().id(`det-${a}`).text_size(11.5).text_color(t.accent).cursor_pointer().on_click((_e, cx) => { tx.open[`det-${a}`] = !showAll; cx.notify(); }).child(showAll ? "Show less" : "Details"))))
    .child(h_flex().gap(8).items_center()
      .child(button(`appr-term-${a}`, "Answer in terminal", t, () => v.peek(a)))
      .child(div().flex_1())
      .when(Boolean(sending), (el) => el.child(div().text_size(12).text_color(t.dim).child("Sending…")))
      .when(!sending && Boolean(opt("decline")), (el) => el.child(button(`appr-no-${a}`, "Decline", t, act(opt("decline"), ROLE.decline))))
      .when(!sending && Boolean(opt("always")), (el) => el.child(button(`appr-all-${a}`, "Always allow", t, act(opt("always"), ROLE.always))))
      .when(!sending && Boolean(opt("once")), (el) => el.child(button(`appr-yes-${a}`, "Approve once", t, act(opt("once"), ROLE.once), true))));
}
// A question with numbered answers read off an agent's screen.
function screenQuestionCard(c, x, p, who) {
  const { t, tx, v, b } = c, a = x.address, sending = tx.sending[a];
  const typed = p.options.find((o) => /type something|something else|other|custom|tell .* (what|differently)/i.test(o.label));
  const value = String(tx.answer.value() ?? "").trim();
  return v_flex().id(`ask-${a}`).p(12).gap(8).rounded(10).border_1().border_color(ORANGE).bg(t.surface)
    .child(h_flex().gap(8).items_center().child(ic("message-square-more", 15, ORANGE))
      .child(v_flex().flex_1().min_w(0).child(div().text_size(13).font_semibold().child(p.title)).child(div().text_size(11.5).text_color(t.dim).child(who))))
    .when(Boolean(p.detail), (el) => el.child(div().text_size(12.5).text_color(t.muted).child(p.detail)))
    .children(p.options.filter((o) => o !== typed).map((o) => h_flex().id(`ask-${a}-${o.n}`).px(10).py(6).gap(8).items_start().rounded(8).border_1().border_color(t.border)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { if (!sending) answer(v, b, a, who, p.title, o.label, "question", cx, () => P.choose(a, o)); })
      .child(div().w(16).flex_none().text_size(12).text_color(t.dim).child(`${o.n}.`))
      .child(v_flex().flex_1().min_w(0).child(div().text_size(12.5).child(o.label)).when(Boolean(o.detail), (y) => y.child(div().text_size(12).text_color(t.muted).child(o.detail))))
      .when(Boolean(o.recommended), (y) => y.child(div().flex_none().px(6).rounded(5).bg(t.selected).text_size(11).text_color(t.foreground).child("Recommended")))))
    .when(Boolean(typed), (el) => el.child(h_flex().gap(8).items_center()
      .child(div().flex_1().child(Input.new(tx.answer)))
      .child(button(`ask-send-${a}`, "Send", t, (cx) => { if (value && !sending) answer(v, b, a, who, p.title, value, "question", cx, () => P.chooseWithText(a, typed, value)); }, Boolean(value)))))
    .child(h_flex().gap(8).items_center()
      .child(button(`ask-term-${a}`, "Answer in terminal", t, () => v.peek(a))).child(div().flex_1())
      .when(Boolean(sending), (y) => y.child(div().text_size(12).text_color(t.dim).child("Sending…"))));
}
// Claude Code's structured questions (AskUserQuestion): one at a time, answered with key steps.
function questionCard(c, x, step, who) {
  const { t, tx, v, b } = c, a = x.address, qs = step.input.questions, id = step.id;
  const k = Math.min(tx.qstep[id] ?? 0, qs.length - 1), q = qs[k], picks = (tx.picks[id] ??= []);
  const sending = tx.sending[a], pick = picks[k];
  const options = (q.options ?? []).map((o) => ({ label: String(o.label ?? o).replace(/\s*\(recommended\)\s*$/i, ""), recommended: /\(recommended\)/i.test(String(o.label ?? o)), description: o.description ?? "" }));
  const chosen = (i) => (q.multiSelect ? pick?.options?.includes(i) : pick?.option === i);
  const keepTyped = () => { const text = String(tx.answer.value() ?? "").trim(); if (text) picks[k] = { text }; };
  const go = (d) => (cx) => { keepTyped(); tx.qstep[id] = k + d; const p = picks[k + d]; tx.answer.set_value(p?.text ?? ""); cx.notify(); };
  const submit = (cx) => {
    keepTyped();
    const answers = qs.map((_q, i) => picks[i] ?? null);
    const said = qs.map((qq, i) => { const p = answers[i]; const opts = qq.options ?? []; return p == null ? "Skipped" : p.text != null ? p.text : Array.isArray(p.options) ? p.options.map((n) => opts[n]?.label ?? opts[n]).join(", ") : opts[p.option]?.label ?? opts[p.option]; }).join(" · ");
    answer(v, b, a, who, qs.length === 1 ? q.question : `${qs.length} questions`, said, "question", cx, () => P.answerQuestions(a, S.agentOf(b), qs, answers));
  };
  return v_flex().id(`qcard-${a}`).p(12).gap(8).rounded(10).border_1().border_color(ORANGE).bg(t.surface)
    .child(h_flex().gap(8).items_center().child(ic("message-square-more", 15, ORANGE))
      .child(div().flex_1().text_size(11.5).text_color(t.dim).child(qs.length > 1 ? `${qs.length} questions · ${who}` : who))
      .when(qs.length > 1, (el) => el
        .child(iconButton(`q-prev-${a}`, "chevron-left", t, (cx) => { if (k > 0) go(-1)(cx); }, k > 0 ? t.muted : t.dim).tooltip("Previous question"))
        .child(div().text_size(11.5).text_color(t.dim).child(`${k + 1} of ${qs.length}`))
        .child(iconButton(`q-next-${a}`, "chevron-right", t, (cx) => { if (k < qs.length - 1) go(1)(cx); }, k < qs.length - 1 ? t.muted : t.dim).tooltip("Next question"))))
    .when(Boolean(q.header), (el) => el.child(div().text_size(11).font_semibold().text_color(t.dim).child(String(q.header))))
    .child(div().text_size(13).font_semibold().child(String(q.question ?? "")))
    .children(options.map((o, i) => h_flex().id(`q-${a}-${k}-${i}`).px(10).py(6).gap(8).items_start().rounded(8).border_1().border_color(chosen(i) ? t.accent : t.border)
      .bg(chosen(i) ? t.selected : CLEAR).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        if (q.multiSelect) { const list = new Set(pick?.options ?? []); if (list.has(i)) list.delete(i); else list.add(i); picks[k] = list.size ? { options: [...list].sort() } : null; }
        else picks[k] = { option: i };
        tx.answer.set_value("");
        cx.notify();
      })
      .child(ic(q.multiSelect ? (chosen(i) ? "square-check" : "square") : chosen(i) ? "circle-check" : "circle", 14, chosen(i) ? t.accent : t.dim))
      .child(v_flex().flex_1().min_w(0).child(div().text_size(12.5).child(o.label)).when(Boolean(o.description), (y) => y.child(div().text_size(12).text_color(t.muted).child(o.description))))
      .when(o.recommended, (y) => y.child(div().flex_none().px(6).rounded(5).bg(t.selected).text_size(11).text_color(t.foreground).child("Recommended")))))
    .child(Input.new(tx.answer))
    .child(h_flex().gap(8).items_center()
      .child(button(`q-term-${a}`, "Answer in terminal", t, () => v.peek(a)))
      .child(div().flex_1())
      .when(Boolean(sending), (el) => el.child(div().text_size(12).text_color(t.dim).child("Sending…")))
      .when(!sending && qs.length > 1 && k < qs.length - 1, (el) => el.child(h_flex().id(`q-skip-${a}`).px(6).text_size(12).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => submit(cx)).child("Skip and submit")))
      .when(!sending && k < qs.length - 1, (el) => el.child(button(`q-go-${a}`, "Next question", t, go(1), true)))
      .when(!sending && k === qs.length - 1, (el) => el.child(button(`q-submit-${a}`, "Submit", t, submit, true))));
}
// One card for what the shown chat's own agent asks; workers go to the dock.
function askCard(c, x) {
  const { t, v, b } = c, a = x.address, who = whoOf(v, b, x), st = S.statusAt(x);
  const simple = (title, body, buttons) => v_flex().id(`ask-${a}`).p(12).gap(10).rounded(10).border_1().border_color(ORANGE).bg(t.surface)
    .child(h_flex().gap(8).items_center().child(div().size(8).rounded(8).flex_none().bg(ORANGE)).child(div().text_size(13).font_semibold().child(title)))
    .when(Boolean(body), (el) => el.child(div().text_size(12).text_color(t.muted).child(body)))
    .child(h_flex().gap(8).justify_end().children(buttons));
  if (v.asks[a] === "trust") return simple(`Let ${who} work in its folder?`, `Claude Code asks this once for a new folder. It will be able to read, edit and run files in ${String(x.cwd ?? b.home).replace(home(), "~")}.`,
    [button(`trust-no-${a}`, "Not now", t, (cx) => v.answerTrust(a, false, cx)), button(`trust-yes-${a}`, "Trust and start", t, (cx) => v.answerTrust(a, true, cx), true)]);
  if (v.asks[a] === "other") return simple(`${who} needs you`, `${S.agentName(S.agentOf(b))} is asking something in its terminal before it starts. Answer it there.`, [button(`peek-${a}`, "Answer in terminal", t, () => v.peek(a))]);
  if (st !== "blocked") return null;
  const step = !x.labels?.worker && !x.labels?.run ? pendingQuestion(v) : null;
  if (step && S.readerOf(b) === "claude") return questionCard(c, x, step, who);
  const p = v.prompts?.[a];
  if (p?.kind === "approval") return approvalCard(c, x, p, who);
  if (p?.kind === "question") return screenQuestionCard(c, x, p, who);
  if (v.perms[a]) return approvalCard(c, x, { title: `${who} asks for permission`, detail: v.perms[a], question: "", options: [{ role: "once", keys: [P.acceptKey(S.agentOf(b))] }, { role: "decline", keys: ["esc"] }] }, who);
  return simple(`${who} needs you`, p?.kind === "terminal" ? `${p.title}${p.detail ? `\n${p.detail}` : ""}` : "It is waiting for your answer in its terminal.", [button(`peek-${a}`, "Answer in terminal", t, () => v.peek(a))]);
}
// The workers' prompts, docked over the composer (Orca's worker approvals dock).
function workerDock(c, workers) {
  const { t, v, b, tx } = c;
  const waiting = workers.filter((x) => S.statusAt(x) === "blocked" || v.asks[x.address]);
  if (!waiting.length) return null;
  const open = tx.open["wdock"] ?? true;
  return v_flex().p(10).gap(6).rounded(10).border_1().border_color(ORANGE).bg(t.surface)
    .child(h_flex().id("wdock").gap(8).items_center().cursor_pointer().on_click(toggle(c, "wdock"))
      .child(div().size(8).rounded(8).bg(ORANGE)).child(div().flex_1().text_size(12.5).font_semibold().child(`${waiting.length} waiting on you`))
      .child(ic(open ? "chevron-down" : "chevron-up", 13, t.dim)))
    .when(open, (el) => el.children(waiting.map((x) => {
      const a = x.address, who = whoOf(v, b, x), p = v.prompts?.[a];
      const detail = p ? p.title : v.asks[a] === "trust" ? "Wants to work in its folder" : v.perms[a] ? v.perms[a].split("\n")[0] : "Waiting for your answer";
      const yes = p?.options?.find((o) => o.role === "once"), no = p?.options?.find((o) => o.role === "decline");
      return h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(`${who}: ${detail}`))
        .when(Boolean(tx.sending[a]), (y) => y.child(div().text_size(11.5).text_color(t.dim).child("Sending…")))
        .when(!tx.sending[a] && Boolean(no), (y) => y.child(button(`wd-no-${a}`, "Deny", t, (cx) => answer(v, b, a, who, p.title, ROLE.decline, "approval", cx, () => P.choose(a, no)))))
        .when(!tx.sending[a] && Boolean(yes), (y) => y.child(button(`wd-yes-${a}`, "Allow", t, (cx) => answer(v, b, a, who, p.title, ROLE.once, "approval", cx, () => P.choose(a, yes)), true)))
        .child(button(`wd-show-${a}`, "Show", t, () => v.peek(a)));
    })));
}
// The usage limit, docked over the composer until the chat goes on (Orca's usage limit dock).
function limitDock(c) {
  const { t, v, b, tx } = c, l = (shared("bots.limit") ?? {})[b.slug];
  if (!l || l.chat !== v.chat) return null;
  const agent = S.agentName(S.agentOf(b)), auto = b.autoContinue !== false;
  if (l.continued) {
    if (Date.now() > (l.reset ?? 0) + 600000) return null;
    return h_flex().p(10).gap(8).items_center().rounded(10).border_1().border_color(t.border).bg(t.surface)
      .child(ic("circle-check", 14, t.ansi2)).child(v_flex().flex_1().child(div().text_size(12.5).font_semibold().child(`${agent} is back`)).child(div().text_size(12).text_color(t.muted).child(`${agent} has usage again.`)));
  }
  const said = [...v.items].reverse().find((i) => i.kind === "limit"), open = tx.open["ldock"];
  return v_flex().p(10).gap(6).rounded(10).border_1().border_color("#d97706").bg(t.surface)
    .child(h_flex().gap(8).items_center()
      .child(ic("triangle-alert", 14, "#d97706"))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(12.5).font_semibold().child(`${agent} limit hit`))
        .child(div().text_size(12).text_color(t.muted).child(!l.reset ? "Reset time unknown." : auto && !b.paused ? `Auto at ${resetAt(l.reset)}` : `Back at ${resetAt(l.reset)}`)))
      .child(h_flex().id("ldock-auto").h(22).px(8).gap(4).items_center().rounded(6).border_1().border_color(auto ? t.accent : t.input).cursor_pointer()
        .text_size(11.5).text_color(auto ? t.foreground : t.muted).tooltip("Continue by itself once the limit resets")
        .on_click((_e, cx) => v.act(cx, () => S.saveMeta(b, { autoContinue: !auto }))).child(ic(auto ? "check" : "square", 11, auto ? t.accent : t.dim)).child("Auto-continue"))
      .child(button("ldock-details", open ? "Hide details" : "Details", t, (cx) => { tx.open["ldock"] = !open; cx.notify(); }))
      .when(Boolean(said?.text), (el) => el.child(button("ldock-copy", tx.copied === "ldock-copy" ? "Copied" : "Copy error", t, (cx) => copy(v, cx, "ldock-copy", said.text))))
      .child(button("ldock-handoff", "Hand off", t, () => handoffDialog(b.slug, v.chat)))
      .child(button("ldock-go", "Continue", t, (cx) => v.act(cx, async () => {
        const all = shared("bots.limit") ?? {};
        setShared("bots.limit", { ...all, [b.slug]: { ...l, continued: true, reset: Date.now() } });
        await S.send(b, "[Herdr limit]\nContinue where you left off.", l.chat);
      }), true)))
    .when(Boolean(open), (el) => el.child(div().p(8).rounded(6).bg(t.background).text_size(12).font_family(mono()).text_color(t.muted).child(said?.text ?? `${agent} stopped at its ${l.window ? `${l.window} ` : ""}usage limit.`)));
}

// ---- the context ring ----

/** What a chat's context holds (store.js `contextUsage`), for the ring. */
export const contextUsage = (b, chat) => S.contextUsage(b, chat);
/** Orca's 16 px context ring, with its hover card: "Context", the tokens used of the window, and their rows. */
export function renderContextRing(v, usage, t) {
  if (!usage) return div();
  const step = Math.max(0, Math.min(20, Math.round(usage.percent / 5))), critical = usage.percent >= 90;
  const ring = div().relative().size(16).flex_none()
    .child(svg("mods/bots/icons/ring/track.svg").absolute().top(0).left(0).size(16).text_color(t.muted))
    .child(svg(`mods/bots/icons/ring/p${two(step)}.svg`).absolute().top(0).left(0).size(16).text_color(critical ? t.ansi1 : t.foreground));
  const card = v_flex().w(240).p(12).gap(6).rounded(10).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().child(div().flex_1().text_size(13).font_semibold().child("Context")).child(div().text_size(12).text_color(critical ? t.ansi1 : t.muted).child(`${usage.percent}%`)))
    .child(div().text_size(12).text_color(t.muted).child(`${tokens(usage.used)} / ${tokens(usage.window)} tokens`))
    .child(div().h(4).w_full().rounded(2).bg(t.raised).child(div().h(4).rounded(2).w(Math.round(216 * Math.min(1, usage.percent / 100))).bg(critical ? t.ansi1 : t.accent)))
    .children(usage.rows.map(([name, n]) => h_flex().text_size(12).child(div().flex_1().text_color(t.muted).child(name)).child(div().child(tokens(n)))))
    .when(Boolean(usage.model), (el) => el.child(div().text_size(11).text_color(t.dim).child(usage.model)));
  return HoverCard.new("ctx-ring").trigger(h_flex().id("ctx-ring-t").size(22).items_center().justify_center()
    .tooltip(`Context ${tokens(usage.used)} of ${tokens(usage.window)} tokens, ${usage.percent}% used`).child(ring)).content(card).open_delay(250).close_delay(120).anchor("bottom_right");
}

// ---- the viewport ----

function findStep(tx, d) {
  if (!tx.findTotal) return;
  tx.findAt = (tx.findAt + d + tx.findTotal) % tx.findTotal;
  tx.findJump = true;
}
/** The chat's keys: Ctrl/Cmd+F opens Find in chat, Escape closes it. */
export function chatKeys(v, e, cx) {
  const tx = v.tx, k = String(e?.keystroke ?? "");
  if (chatxKey(v, k, cx)) return;
  if (zoomKey(k)) { cx.stop_propagation(); cx.notify(); return; }
  if (k === "cmd-f" || k === "ctrl-f") { tx.findOn = true; tx.find.focus(); tx.findJump = true; cx.stop_propagation(); cx.notify(); }
  else if (k === "escape" && tx.findOn) { tx.findOn = false; tx.find.set_value(""); v.msg?.focus(); cx.stop_propagation(); cx.notify(); }
  else if (k === "escape" && tx.gallery) { tx.gallery = null; cx.stop_propagation(); cx.notify(); }
}
function findBar(c) {
  const { t, tx, v } = c, total = c.matches.length, q = String(tx.find.value() ?? "").trim();
  return h_flex().w_full().flex_none().justify_center().px(24).pt(6).child(h_flex().w_full().max_w(colW()).h(34).px(8).gap(6).items_center().rounded(8).border_1().border_color(t.border).bg(t.surface)
    .child(ic("search", 13, t.dim)).child(div().flex_1().child(Input.new(tx.find)))
    .child(div().flex_none().text_size(11.5).text_color(t.dim).child(!q ? "" : total ? `${Math.min(tx.findAt + 1, total)} of ${total}` : "No results"))
    .child(iconButton("find-prev", "chevron-up", t, (cx) => { findStep(tx, -1); cx.notify(); }).tooltip("Previous match"))
    .child(iconButton("find-next", "chevron-down", t, (cx) => { findStep(tx, 1); cx.notify(); }).tooltip("Next match"))
    .child(iconButton("find-close", "x", t, (cx) => { tx.findOn = false; tx.find.set_value(""); v.msg?.focus(); cx.notify(); }).tooltip("Close")));
}
// The owner's messages down the side of a wide pane (Orca's message rail).
function rail(c) {
  const { t, tx, v } = c, q = String(tx.filter.value() ?? "").trim().toLowerCase();
  const all = c.users, list = q ? all.filter((u) => String(u.item.text ?? "").toLowerCase().includes(q)) : all;
  return v_flex().w(232).flex_none().min_h(0).py(10).pr(12).gap(6)
    .child(div().px(4).text_size(11).font_semibold().text_color(t.dim).child("Your messages"))
    .child(div().h(28).child(Input.new(tx.filter)))
    .when(Boolean(q), (el) => el.child(div().px(4).text_size(11).text_color(t.dim).child(list.length ? `${list.length} of ${all.length}` : "No messages match")))
    .child(v_flex().id("rail-list").flex_1().min_h(0).overflow_y_scrollbar().gap(1).children(list.map((u) => h_flex().id(`rail-${u.item.id}`).px(6).py(4).rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(() => { v.scroll.scroll_to_item(u.row); })
      .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(String(u.item.text ?? "").trim() ? clip(u.item.text, 80) : "Image attachment")))));
}
// A picture large, with the others of its message (Orca's image gallery).
function gallery(c) {
  const { t, tx } = c, g = tx.gallery, im = g.list[g.at], path = imagePath(im), key = `gal-${g.at}`;
  return v_flex().flex_1().min_h(0).bg(t.background)
    .child(h_flex().h(40).px(12).gap(8).items_center().border_b_1().border_color(t.border)
      .child(div().flex_1().text_size(12.5).text_color(t.muted).child(g.list.length > 1 ? `${g.at + 1} of ${g.list.length}` : im.file ? base(im.file) : "Pasted image"))
      .child(button("gal-copy", tx.copied === key ? "Image copied" : "Copy image", t, (cx) => cx.spawn(async (cx) => { if (await copyImage(path)) { tx.copied = key; } else c.v.note = "Couldn't copy image"; cx.notify(); })))
      .child(button("gal-open", "Open", t, () => openPath(path)))
      .child(iconButton("gal-close", "x", t, (cx) => { tx.gallery = null; cx.notify(); }).tooltip("Close")))
    .child(h_flex().flex_1().min_h(0).items_center().justify_center().gap(12).p(16)
      .child(iconButton("gal-prev", "chevron-left", t, (cx) => { g.at = (g.at - 1 + g.list.length) % g.list.length; cx.notify(); }, g.list.length > 1 ? t.muted : CLEAR))
      .child(div().flex_1().h_full().min_w(0).flex().items_center().justify_center().child(im.path ? image(im.path).size_full() : div().text_size(12).text_color(t.dim).child("Preview unavailable")))
      .child(iconButton("gal-next", "chevron-right", t, (cx) => { g.at = (g.at + 1) % g.list.length; cx.notify(); }, g.list.length > 1 ? t.muted : CLEAR)));
}

/**
 * The chat between the strip and the composer. `s`: { st, busy, stuck, read } as panel.js has them.
 * Returns { el, cards } (cards: how many things ask the owner, so the empty screen stays away).
 */
export function renderConversation(v, b, t, s) {
  const tx = v.tx;
  const title = S.chatsOf(b).find((x) => x.id === v.chat)?.title ?? "Home Chat";
  const ex = tx.extras ?? {};
  const extra = [
    ...(v.chat === S.HOME ? (v.results ?? []).map((r) => ({ kind: "result", id: `res-${r.id}-${r.at}`, at: r.at, r })) : []),
    ...(v.history ?? []).filter((r) => (r.by === "tidy" ? v.chat === S.HOME : ["chat", "forget", "kept"].includes(r.by) && r.source === title)).map((r) => ({ kind: "memory", id: `mem-${r.id}`, at: r.at, r })),
    ...(ex.answered ?? []).filter((r) => r.chat === v.chat).map((r) => ({ kind: "receipt", id: `rcpt-${r.id}`, at: r.at, r })),
    ...(ex.requests ?? []).filter((r) => (r.chat ?? S.HOME) === v.chat).map((r) => ({ kind: "request", id: `rq-${r.id}`, at: r.at, r })),
    ...(ex.cards ?? []).filter((r) => (r.chat ?? S.HOME) === v.chat && (r.kind === "import-plan" || r.kind === "import-done" || r.kind === "handoff")).map((r) => ({ kind: r.kind, id: `cc-${r.id}`, at: r.at, r })),
  ];
  let clockAt = 0;
  const timed = v.items.map((i) => ({ ...i, _t: (clockAt = Math.max(clockAt, i.at || 0)) }));
  const first = timed[0]?._t ?? 0;
  const all = [...timed, ...extra.filter((x) => x.at >= first || !timed.length || x.kind === "handoff").map((x) => ({ ...x, _t: x.at }))].sort((x, y) => x._t - y._t);
  // Earlier messages: a page more of the session file, above.
  const top = [div().h(8).flex_none()];
  const more = tx.lines > firstLines(v, b) && v.items.length > 0;
  if (tx.paging) top.push(h_flex().w_full().justify_center().py(8).gap(6).items_center().text_size(12).text_color(t.dim).child(spinner(11, t.dim)).child("Loading earlier messages…"));
  else if (tx.pageError) top.push(h_flex().w_full().justify_center().py(8).gap(8).items_center().text_size(12).text_color(t.dim).child("Couldn't load earlier messages.").child(button("page-retry", "Retry", t, (cx) => loadEarlier(v, cx))));
  else if (more) top.push(h_flex().w_full().justify_center().py(8).child(button("page-more", "Load earlier messages", t, (cx) => loadEarlier(v, cx))));
  const out = {};
  const sent = v.pending.length > 0;
  const rows = renderTranscriptItems(v, b, all, { t, rows: top, out, live: s.busy, pending: v.pending, waiting: s.st !== "blocked" && !s.stuck });
  const c = out;
  // The "New" marker, before what came while the owner read further up.
  if (tx.newFrom != null && c.at.has(tx.newFrom)) {
    const k = c.at.get(tx.newFrom);
    rows.splice(k, 0, row(c, divider(c, "New", t.accent)));
    for (const [id, n] of c.at) if (n >= k) c.at.set(id, n + 1);
    for (const m of c.matches) if (m.row >= k) m.row++;
    for (const u of c.users) if (u.row >= k) u.row++;
  }
  // Offers of new bots stay in the conversation.
  if (v.chat === S.HOME) for (const o of v.offers ?? []) {
    rows.push(row(c, v_flex().id(`offer-${o.id}`).my(8).p(12).gap(6).rounded(10).border_1().border_color(t.border).bg(t.surface)
      .child(h_flex().gap(8).items_center().child(ic("sparkles", 14, t.muted)).child(div().flex_1().text_size(13).font_semibold().child(`New bot: ${o.name}`)).child(div().text_size(11.5).text_color(t.dim).child(`Proposed by ${b.name}`)))
      .when(Boolean(o.purpose), (el) => el.child(div().text_size(12.5).child(o.purpose)))
      .children([["Watches", o.watches], ["Does", o.does], ["Reports", o.reports]].filter((x) => x[1]).map(([k, text]) => h_flex().gap(8).items_start().child(div().w(60).flex_none().text_size(11.5).text_color(t.dim).child(k)).child(div().flex_1().text_size(12.5).text_color(t.muted).child(text))))
      .child(h_flex().gap(8).justify_end()
        .child(button(`offer-no-${o.id}`, "Not now", t, (cx) => v.takeOffer(b, o, false, cx)))
        .child(button(`offer-yes-${o.id}`, "Create bot", t, (cx) => v.takeOffer(b, o, true, cx), true)))));
  }
  rows.push(div().h(12).flex_none());
  // What its agents ask: the chat's own agent as a card, its workers in the dock.
  const askers = v.askers(b), mine = S.term(b, v.chat);
  const own = mine ? askCard(c, mine) : null;
  const dock = workerDock(c, askers.filter((x) => x.address !== mine?.address));
  const limit = limitDock(c);
  const cards = (own ? 1 : 0) + (dock ? 1 : 0) + (v.chat === S.HOME ? (v.offers ?? []).length : 0);
  // Where the view goes: back to a reading position, to a find match, or to the end when following.
  const ps = tx.pendingScroll;
  if (ps) {
    if (ps.stage === 1) v.scroll.scroll_to_item(rows.length - 1);
    else { const k = c.at.get(ps.id); if (k != null) v.scroll.scroll_to_item(Math.max(0, k)); tx.pendingScroll = null; }
  } else if (tx.findJump && c.matches[tx.findAt]) { tx.findJump = false; v.scroll.scroll_to_item(c.matches[tx.findAt].row); }
  else if (v.toBottom) { v.toBottom = false; tx.unseen = 0; tx.newFrom = null; v.scroll.scroll_to_item(rows.length - 1); }
  tx.findTotal = c.matches.length;
  if (tx.findAt >= tx.findTotal) tx.findAt = 0;
  const o = v.scroll.offset(), vs = v.scroll.viewport_size(), cs = v.scroll.content_size();
  const atEnd = cs.height <= 0 || o.y + vs.height >= cs.height - 30;
  tx.follow = atEnd;
  if (atEnd) tx.unseen = 0;
  const pill = !atEnd && cs.height > vs.height + 40;
  const wide = tx.width >= 1180 && c.users.length >= 3;
  const area = tx.gallery ? gallery(c) : h_flex().flex_1().min_h(0)
    .child(div().relative().flex_1().min_w(0).h_full().flex().flex_col()
      .child(v_flex().id("chat-rows").flex_1().min_h(0).track_scroll(v.scroll).overflow_y_scrollbar().opacity(s.read || sent ? 1 : 0).transition("opacity", { duration: 200, easing: "ease-out" })
        .on_scroll_wheel((_e, cx) => cx.notify()).on_mouse_down("right", () => chatContextMenu(v, b)).children(rows))
      .when(pill, (el) => el.child(h_flex().absolute().bottom(10).left(0).right(0).justify_center()
        .child(h_flex().id("jump").h(32).px(12).gap(6).items_center().rounded(16).border_1().border_color(t.border).bg(t.popover).cursor_pointer().shadow_md()
          .text_size(12).text_color(t.foreground).hover((x) => x.bg(t.hover)).tooltip("Jump to latest")
          .on_click((_e, cx) => { tx.unseen = 0; tx.newFrom = null; v.scroll.scroll_to_item(rows.length - 1); cx.notify(); })
          .child(ic("arrow-down", 13, t.foreground)).child(tx.unseen ? `New · Jump to latest` : "Jump to latest")))))
    .when(wide, (el) => el.child(rail(c)));
  const docked = [limit, own, dock].filter(Boolean);
  return {
    cards,
    el: v_flex().id("conversation").flex_1().min_h(0).on_size_change((size, cx) => { const w = size.width / (settings().zoom || 1); if (Math.abs(w - tx.width) > 4) { tx.width = w; cx.notify(); } })
      .when(tx.findOn, (el) => el.child(findBar(c)))
      .child(area)
      .when(docked.length > 0, (el) => el.child(h_flex().w_full().flex_none().justify_center().px(24).pb(6).child(v_flex().w_full().max_w(colW()).gap(6).children(docked)))),
  };
}

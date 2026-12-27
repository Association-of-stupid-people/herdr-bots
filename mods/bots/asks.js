// What a bot is asking, as one list: permission prompts, questions and plan approvals of its chats'
// terminals, its trust question, and the questions on its items. So each can be answered in the chat,
// from a toast or from the sidebar. No drawing here.
//
// Nothing is read off the screen to be pressed. A permission, a question or a plan is answered only
// when Claude Code itself gave it as data (permits.js), and the answer goes back the same way, to that
// request and no other. A terminal that asks with no such request is answered in its terminal. The
// one exception is the trust question, which store.js already reads and answers itself.
//
// A press names one option by its own key, which holds the ask's id: never a label or a number, so it
// means what its button said or nothing. What a card shows has nothing unseen in it. A permission's or
// a plan's card is a list of `blocks`: the tool's own words are only ever in "code" blocks, and what
// Herdr says about them (a warning, what is left out) in blocks of other kinds, so neither passes for
// the other.

import { exec } from "./win.js";
import { readTextFile } from "herdr";
import * as S from "./store.js";
import * as P from "./permits.js";
import * as O from "./opencode.js";
import { toolName } from "./cards.js";

/** How many characters and lines of a command or file a card carries. */
export const SHOWN = 4000, ROWS = 80;
// A request no terminal is blocked on, this old, was settled in its terminal.
const SETTLED = 10000;
// A dialog's request is written around the moment its terminal is noted as blocked (measured: up to a
// second before). One this much older belongs to an earlier dialog.
const EARLIER = 5000;
// hc says the whole of what a terminal asks (seen to about 330 characters): a request that only begins
// that way is another one. A longer or an ellipsed saying may have been shortened.
const WHOLE = 300;

const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; return h.toString(36); };
const whoOf = (b, t) => (t.labels?.worker ? `Worker #${t.labels.worker}` : t.labels?.run ? "Routine" : b.name);
const safe = (name) => String(name).replace(/[^A-Za-z0-9_-]/g, (c) => `~${c.charCodeAt(0).toString(16)}~`) || "~";

// What is made of a hook's input is made once: it can be 300 KB, and the asks are read every 1.5 s.
// (permits.js hands the same object back for as long as the request is the same.)
const MADE = new WeakMap();
const once = (input, name, make) => {
  if (!input || typeof input !== "object") return make();
  const kept = MADE.get(input) ?? MADE.set(input, new Map()).get(input);
  return kept.get(name) ?? kept.set(name, make()).get(name);
};
const inputHash = (input) => once(input, "hash", () => hash(JSON.stringify(input)));

// ---- what is written on a card ----

// What a card could hide or put in another order: control, zero-width and direction characters, blank
// letters, odd spaces, signs that draw nothing by themselves, halves of characters. (Tab and newline stay.)
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00a0\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890\u0891\u08e2\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\u3164\ud800-\udfff\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\u{110bd}\u{110cd}\u{13430}-\u{1343f}\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/u;
// The same characters where they are part of an emoji: how it is drawn, and the joiner between two.
const EMOJI = /(?<=\p{Extended_Pictographic})[\ufe0e\ufe0f]|(?<=[#*0-9])\ufe0f(?=\u20e3)|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]\ufe0f?)\u200d(?=\p{Extended_Pictographic})/u;
const UNSEEN = new RegExp(`(${EMOJI.source})|${HIDDEN.source}`, "gu");
const NAMES = { 13: "CR", 27: "ESC" };
const mark = (c) => { const n = c.codePointAt(0); return `⟨${NAMES[n] ?? `U+${n.toString(16).toUpperCase().padStart(4, "0")}`}⟩`; };
// The pass that tells an emoji's joiner from a hidden one is slow: only where there is such a character.
const written = (text) => (HIDDEN.test(text) ? text.replace(UNSEEN, (c, emoji) => emoji ?? mark(c)) : text);
/** A text with nothing unseen in it: such characters written out, long blank stretches counted. */
export const visible = (text) => written(String(text ?? ""))
  .replace(/(\p{M}{6})(\p{M}+)/gu, (_, kept, more) => kept + [...more].map(mark).join("")) // marks piled over other lines
  .replace(/(⟨[^⟩\n]{1,8}⟩)\1{3,}/g, (run, one) => `${one}×${run.length / one.length}`)
  .replace(/(^|\n)((?:[ \t]*\n){3,})/g, (_, start, run) => `${start}⟨${run.split("\n").length - 1} blank lines⟩\n`)
  .replace(/[ \t]{25,}/g, (run) => `⟨${run.length} blanks⟩`);

// What a card carries of a long text: its beginning and end, and, in `left`, how much is between.
function ends(text, most = SHOWN, rows = ROWS) {
  const all = text.split("\n");
  let head = text, tail = "", left = "";
  if (all.length > rows) {
    const n = Math.ceil(rows * 0.75);
    head = all.slice(0, n).join("\n");
    tail = all.slice(n - rows).join("\n");
    left = `${all.length - rows} of ${all.length} lines not shown`;
  }
  if (head.length + tail.length > most) {
    const n = Math.ceil(most * 0.6);
    head = text.slice(0, n);
    tail = text.slice(n - most);
    left = `${text.length - most} of ${text.length} characters not shown`;
  }
  return { head, tail, left };
}
// The same as one text, for what isn't a command: a question, a title.
function clipped(text, most, rows) {
  const { head, tail, left } = ends(text, most, rows);
  return { text: left ? `${head}\n⟨CUT: ${left}⟩\n${tail}` : head, cut: Boolean(left) };
}

// Fields that loosen what a tool may do: a line of their own.
const DANGER = /danger|sudo|unsafe|bypass|disable|skip|force|replace_all|root|admin/i;
const MEANS = { dangerouslyDisableSandbox: "runs outside the sandbox", replace_all: "changes every place it is found" };
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const keyName = (k) => (/^[\w.-]+$/.test(k) ? k : JSON.stringify(k));
function field(key, value) {
  const s = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value);
  return s.includes("\n") ? `${keyName(key)}:\n${s.replace(/^/gm, "  ")}` : `${keyName(key)}: ${s}`;
}
const minus = (text, sign) => String(text).split("\n").map((l) => `${sign} ${l}`).join("\n");

// What a tool's input says, in parts: what it does (`main`), the bot's own words for it, the flags that
// loosen it, and every other field as it is. Whatever is in the input is in one of them.
function layout(tool, input) {
  const i = isObject(input) ? input : { input };
  const used = new Set(), warnings = [], extras = [];
  const has = (o, k) => Object.hasOwn(o, k) && typeof o[k] === "string";
  const take = (k) => (has(i, k) ? (used.add(k), i[k]) : null);
  const joined = (parts, by) => parts.filter((p) => p !== null && p !== "").join(by);
  const change = (o) => joined([has(o, "old_string") ? minus(o.old_string, "-") : null, has(o, "new_string") ? minus(o.new_string, "+") : null], "\n");
  const others = (o, done) => {
    // The command first, the words about it last.
    const order = (k) => (k === "command" ? 0 : k === "description" ? 2 : 1);
    for (const [k, v] of Object.entries(o).filter(([k]) => !done.has(k)).sort((a, b) => order(a[0]) - order(b[0]))) {
      if (v === true && DANGER.test(k)) warnings.push(`${keyName(k)}: true${MEANS[k] ? ` (${MEANS[k]})` : ""}`);
      else extras.push(field(k, v));
    }
  };
  let main = "", description = "";
  if (tool === "Bash" || tool === "PowerShell") { main = take("command") ?? ""; description = take("description") ?? ""; }
  else if (tool === "Write") main = joined([take("file_path"), take("content")], "\n\n");
  else if (tool === "Edit") {
    const path = take("file_path"), both = change(i);
    take("old_string"); take("new_string");
    main = joined([path, both], "\n\n");
  } else if (tool === "MultiEdit" && Array.isArray(i.edits) && i.edits.every(isObject)) {
    used.add("edits");
    const path = take("file_path");
    main = joined([path, ...i.edits.map((e) => {
      const before = extras.length;
      others(e, new Set(["old_string", "new_string"].filter((k) => has(e, k))));
      return joined([change(e), ...extras.splice(before)], "\n");
    })], "\n\n");
  } else if (tool === "ExitPlanMode") main = take("plan") ?? "";
  others(i, used);
  return { main, description, warnings, extras };
}

/**
 * What a card says of a tool's input: { blocks, description, descriptionCut, cut, size, full }.
 * `blocks`: [{ kind, text }] in the order to draw them: "code" (the tool's own words, and nothing of
 * Herdr's; `plan` on a plan's own, which the card styles by its lines), "cut" (what is left out between two of them), "warning", "label" (the heading of the other
 * fields). `description`: the bot's own words, their beginning. `full`: the blocks with nothing left out.
 */
export function cardOf(tool, input) {
  const { main, description, warnings, extras } = layout(tool, input);
  const what = visible(main), flags = warnings.map(visible), rest = visible(extras.join("\n")), said = visible(description);
  const blocks = (short) => {
    const out = [];
    const note = (kind, text) => out.push({ kind, text });
    // Each part is cut apart from the others, so that none pushes another's end out.
    const code = (text, most, rows, plan) => {
      if (!text) return;
      const { head, tail, left } = short ? ends(text, most, rows) : { head: text };
      const put = (words) => out.push({ kind: "code", text: words, ...(plan ? { plan } : {}) });
      put(head);
      if (left) { note("cut", left); put(tail); }
    };
    code(what, SHOWN, ROWS, tool === "ExitPlanMode");
    for (const w of flags.slice(0, short ? 12 : undefined)) note("warning", short ? w.slice(0, 200) : w);
    if (short && flags.length > 12) note("cut", `${flags.length - 12} more warnings not shown`);
    if (what && rest) note("label", "Also in this request");
    code(rest, what ? 2000 : SHOWN, what ? 40 : ROWS);
    return out;
  };
  const shown = blocks(true);
  const full = [...blocks(false), ...(said ? [{ kind: "label", text: "The bot's description" }, { kind: "code", text: said }] : [])];
  const brief = said.split("\n").slice(0, 8).join("\n").slice(0, 500);
  const descriptionCut = brief !== said;
  return { blocks: shown, description: brief, descriptionCut, size: full.reduce((n, x) => n + x.text.length, 0), full,
    cut: descriptionCut || shown.some((x) => x.kind === "cut") || flags.some((w) => w.length > 200) };
}

const rawQuestions = (input) => (Array.isArray(input?.questions) ? input.questions : []);
const optionsOf = (q) => (Array.isArray(q?.options) ? q.options : []);
// Claude's questions as a card shows them, each option with its key.
function questionsOf(input, id) {
  let cut = false;
  const short = (text, most) => { const c = clipped(visible(text), most, 20); cut ||= c.cut; return c.text; };
  const unknown = (o, known) => (isObject(o) ? Object.entries(o).filter(([k]) => !known.includes(k)).map(([k, v]) => field(k, v)) : []);
  const extras = unknown(input, ["questions"]);
  const questions = rawQuestions(input).map((q, n) => {
    extras.push(...unknown(q, ["question", "header", "multiSelect", "options"]), ...optionsOf(q).flatMap((o) => unknown(o, ["label", "description"])));
    return { question: short(q?.question, 2000), header: short(q?.header, 100), multi: Boolean(q?.multiSelect),
      options: optionsOf(q).map((o, m) => ({ key: `${id}#${n}.${m}`, label: short(o?.label, 200), description: short(o?.description, 500) })) };
  });
  const detail = short(extras.join("\n"), 2000);
  return { questions, detail, cut };
}

const option = (key, label, scope, does, more = {}) => ({ key, label, scope, does, description: "", ...more });
// The request a terminal is blocked on, as an ask's content; null when it can't be shown or answered.
function ofRequest(r, id) {
  if (r.big || r.held) return null;
  if (r.tool === "AskUserQuestion") {
    const { questions, detail, cut } = questionsOf(r.input, id);
    if (!questions.length || questions.some((q) => !q.question)) return null;
    const one = questions.length === 1 ? questions[0] : null;
    return { kind: "question", title: one ? one.header || "A question" : "Questions", question: one?.question ?? "", detail, cut, options: one?.options ?? [], multi: Boolean(one?.multi), questions };
  }
  const { full, ...content } = once(r.input, `card ${r.tool}`, () => cardOf(r.tool, r.input));
  if (r.tool === "ExitPlanMode") {
    return { kind: "plan", title: "Plan approval", question: "Approve this plan?", ...content,
      options: [option(`${id}#allow`, "Approve plan", "once", "allow", { description: "Claude Code picks the permission mode that follows; its terminal offers the choice." }), option(`${id}#deny`, "Keep planning", "no", "deny")] };
  }
  return { kind: "permission", title: clipped(visible(toolName(r.tool)), 80, 1).text, question: "Allow this?", ...content,
    options: [option(`${id}#allow`, "Allow once", "once", "allow"), option(`${id}#deny`, "Deny", "no", "deny")] };
}

// (Spaces and what draws nothing: hc may write them otherwise.)
const squash = (s) => String(s).replace(/[\s\p{Cc}\p{Cf}]+/gu, "");
const unclipped = (s) => squash(String(s).replace(/(…|\.\.\.)$/, ""));
// Every text a tool's input holds.
const textsOf = (v) => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(textsOf) : []);
// hc says what a blocked terminal asks ("approve Bash: …", "approve plan", "answer: …"): the request
// must be that one, or its card could be a dialog's that was answered in the terminal.
function fits(state, r) {
  if (state.since && r.at < state.since - EARLIER) return false;
  if (state.kind === "question") {
    if (r.tool !== "AskUserQuestion") return false;
    const said = unclipped(state.msg.replace(/^answer:\s*/i, ""));
    // The words of one of its questions, with or without the choices after them.
    return !said || rawQuestions(r.input).some((q) => { const asked = squash(q?.question ?? ""); return asked && (said.startsWith(asked) || asked.startsWith(said)); });
  }
  if (r.tool === "AskUserQuestion") return false;
  if (/^approve plan\b/i.test(state.msg)) return r.tool === "ExitPlanMode";
  const [, tool, said] = /^approve ([\w.-]+)(?::\s*([\s\S]*))?$/.exec(state.msg) ?? [];
  if (tool && tool !== r.tool) return false;
  // What it names besides must be in the request (hc writes it with its spaces run together).
  if (!said) return true;
  const subject = r.input?.command ?? r.input?.file_path, words = unclipped(said);
  const whole = said.length <= WHOLE && words === squash(said);
  const squashed = (t) => once(r.input, `squash ${t}`, () => squash(t));
  return (typeof subject === "string" ? [subject] : textsOf(r.input)).some((t) => (whole ? squashed(t) === words : squashed(t).startsWith(words)));
}

/**
 * The ask of one blocked (or starting) terminal of a bot, or null. `state`: { kind, msg, turn, since }
 * from `hc get`, and `screen` when no request fits. `request`: the newest one of its chat, if any.
 */
export function terminalAsk(b, t, state, request = null) {
  const base = { bot: b.slug, botName: b.name, chat: t.labels?.chat ?? S.HOME, terminal: t.address, who: whoOf(b, t), item: null, since: state.since ?? 0 };
  const make = (kind, how, id, content) => ({ ...base, id, stamp: id, kind, how, title: "", question: "", detail: "", cut: false, options: [], multi: false, ...content });
  // (With what it asks in the id, a button can't come to mean something else.)
  const id = request && `${b.slug}/h/${request.chat}/${request.name}/${inputHash(request.input)}`;
  const content = request && fits(state, request) ? ofRequest(request, id) : null;
  if (content) {
    const { kind, ...rest } = content;
    return make(kind, "hook", id, { ...rest, request: { file: request.file, name: request.name, pid: request.pid, tool: request.tool } });
  }
  const words = (what) => `${b.slug}/t/${t.address}/${hash(JSON.stringify([state.turn ?? 0, state.since ?? 0, what]))}`;
  const screen = state.screen ?? "";
  const trust = !state.turn && S.trustPrompt(screen);
  if (trust && (!state.msg || /^trust this folder$/i.test(state.msg))) {
    // The dialog's own words: it is at the bottom, so the last line that says so is its answer.
    const yes = [...screen.matchAll(/^\s*(?:❯\s*)?(?:\d\.\s*)?(Yes, I trust this folder|Yes, proceed)\s*$/gm)].pop()?.[1];
    const folder = trust.folder.join(""), ask = words(["trust", folder]);
    return make("trust", "trust", ask, { title: "Trust this folder?", question: `Let ${base.who} work in its folder?`, detail: visible(folder), folder,
      options: [option(`${ask}#yes`, yes, "once", "allow"), option(`${ask}#no`, "No, exit", "no", "deny")] });
  }
  const terminal = (title, question, more) => make("terminal", "terminal", words([title, question]), { title, question: clipped(visible(question), 1000, 12).text, ...more });
  if (S.asksBypass(screen)) return terminal("Bypass Permissions warning", "Claude Code asks you to accept Bypass Permissions mode.");
  if (state.kind === "question") return terminal("A question", state.msg ?? "", { isQuestion: true });
  if (state.kind === "permission") return terminal("Wants your approval", state.msg ?? "");
  return null;
}

/** The questions on a bot's open items (store.js `listItems`), one ask each. */
export function itemAsks(b, items) {
  const short = (text, most) => clipped(visible(text), most, 20).text;
  return (items ?? []).filter((i) => i.status === "needs_you" && !i.snoozed).flatMap((item) => item.asks.map((q) => {
    const id = `${b.slug}/item/${item.n}/${hash(JSON.stringify([q.question, q.options.map((o) => o.label)]))}`;
    return { id, stamp: id, bot: b.slug, botName: b.name, kind: "item", how: "item", chat: item.chat ?? S.HOME, terminal: null, item: item.n, itemRef: item, who: b.name,
      title: `#${item.n} ${short(item.title, 200)}`, question: short(q.question, 2000), about: q.question, detail: short(q.context, SHOWN), cut: false, multi: q.multi, since: item.mtime ?? 0,
      options: q.options.map((o, n) => option(`${id}#${n + 1}`, short(o.label, 300), "once", "answer", { raw: o.label, description: short(o.detail, 500), recommended: n === q.recommended })) };
  }));
}

/** What `hc` says of a terminal now, or null when it can't say. */
export async function readState(address) {
  const r = await exec("hc", ["get", address, "--json"]);
  if (r.code !== 0) return null;
  let d;
  try { d = JSON.parse(r.stdout); } catch { return null; }
  return { kind: String(d.status?.kind ?? ""), msg: String(d.status?.msg ?? ""), turn: Number(d.turn) || 0, since: Number(d.status_ms) || 0 };
}

// The request a terminal is blocked on: its chat's newest (Claude shows one dialog at a time, so an
// older one that still waits was answered in the terminal). Workers and routines have no hook.
const requestOf = (t, requests) => (t.labels?.worker || t.labels?.run ? null : requests.filter((r) => r.chat === safe(t.labels?.chat ?? S.HOME)).pop() ?? null);

// What one terminal asks now; undefined when `hc` can't say.
async function look(b, t, requests) {
  const state = await readState(t.address);
  if (!state) return undefined;
  const ask = terminalAsk(b, t, state, requestOf(t, requests));
  if (ask?.how === "hook") return ask;
  return terminalAsk(b, t, { ...state, screen: await S.screenAt(t.address, 60) }, requestOf(t, requests));
}

/**
 * Every ask of a bot: its blocked terminals first, then its items' questions. `items`: its items as
 * listed. A terminal that can't be read just now keeps what `before` had of it.
 */
export async function readAsks(b, items = [], before = []) {
  const claude = S.driverOf(b) === "claude";
  if (claude) await P.beat(); // whoever reads the asks shows them: hooks may wait for an answer
  const looked = Date.now(), terms = S.termsOf(b);
  // (An OpenCode turn's asks come from its service, read by opencode.js, not from its terminal.)
  const asking = terms.filter((t) => !t.labels?.turn && (claude ? ["blocked", "starting"] : ["blocked"]).includes(S.statusAt(t)));
  const requests = claude ? await P.requests(b) : [];
  // What no terminal is blocked on was answered there: its hook is let go. (As old as it was when they
  // were looked at: on a loaded machine the listing comes much later, and by then one may be blocked.)
  const blocked = new Set(asking.filter((t) => !t.labels?.worker && !t.labels?.run).map((t) => safe(t.labels?.chat ?? S.HOME)));
  for (const r of requests) if (!blocked.has(r.chat) && looked - r.at > SETTLED) await P.forget(r);
  const asked = await Promise.all(asking.map(async (t) => {
    if (!claude) return terminalAsk(b, t, { kind: "permission", msg: "" });
    const now = await look(b, t, requests);
    const ask = now === undefined ? before.find((a) => a.terminal === t.address) ?? null : now;
    // Blocked on something hc has no words for: still said, with its terminal.
    return ask ?? (S.statusAt(t) === "blocked" ? terminalAsk(b, t, { kind: "permission", msg: "" }) : null);
  }));
  return asked.filter(Boolean).concat(S.driverOf(b) === "opencode" ? O.cached(b) : [], itemAsks(b, items));
}

/** The asks not seen yet (for a toast each), and what to hand back next time. */
export function news(seen, asks) {
  const had = new Set(seen ?? []);
  return { fresh: asks.filter((a) => !had.has(a.id)), seen: asks.map((a) => a.id) };
}

/** All of what a hook ask is about: { blocks, read } (hand `read` back to allow a cut one), or null. */
export async function fullOfAsk(ask) {
  if (ask?.how === "opencode") return O.fullOf(ask);
  if (ask?.how !== "hook") return null;
  const input = await P.whole(ask.request.file);
  if (!input) return null;
  const blocks = cardOf(ask.request.tool, input).full;
  return { blocks, read: hash(JSON.stringify(blocks)) };
}

// ---- answering ----

/**
 * The hook's decision for a choice, or null when the choice doesn't answer the ask. `choice`: for a
 * permission or a plan { option: an option's key, text? }; for questions { answers: [[key, …] | "own
 * words", …] }, one per question, or { option } | { options } | { text } when there is one;
 * { dismiss: true } refuses.
 */
export function decisionFor(ask, choice, input) {
  const text = String(choice?.text ?? "").trim();
  if (choice?.dismiss) return { behavior: "deny", message: ask.kind === "question" ? "The user declined to answer." : "The user refused this." };
  if (ask.kind !== "question") {
    const picked = ask.options.find((o) => o.key === choice?.option);
    if (picked?.does === "deny") return { behavior: "deny", message: text || (ask.kind === "plan" ? "The user wants to keep planning." : "The user refused this.") };
    if (picked?.does !== "allow") return null;
    return { behavior: "allow", ...(ask.kind === "plan" ? { updatedInput: input } : {}) };
  }
  const raw = rawQuestions(input);
  const given = choice?.answers ?? (raw.length !== 1 ? null : [text || choice?.options || (choice?.option ? [choice.option] : null)]);
  if (!Array.isArray(given) || given.length !== raw.length || ask.questions.length !== raw.length) return null;
  const answers = {};
  for (const [n, q] of ask.questions.entries()) {
    const g = given[n];
    // (A key handed over as words is a mistake, not an answer.)
    let said = typeof g === "string" && !g.includes(`${ask.id}#`) ? g.trim() : "";
    // Where several may be picked, own words may go with the picks: { picks, text }.
    const picks = Array.isArray(g) ? g : q.multi && Array.isArray(g?.picks) ? g.picks : null;
    if (picks) {
      const at = picks.map((key) => q.options.findIndex((o) => o.key === key));
      if (!at.length || at.includes(-1) || (!q.multi && at.length > 1)) return null;
      const own = Array.isArray(g) ? "" : String(g.text ?? "").trim();
      said = [...at.map((m) => String(optionsOf(raw[n])[m]?.label ?? "")), ...(own ? [own] : [])].join(", ");
    }
    if (!said) return null;
    answers[String(raw[n].question)] = said;
  }
  return { behavior: "allow", updatedInput: { ...input, answers } };
}

async function answerHook(b, ask, choice) {
  const t = S.termsOf(b).find((x) => x.address === ask.terminal);
  const requests = await P.requests(b);
  const now = t ? await look(b, t, requests) : null;
  if (now?.id !== ask.id) return { ok: false, stale: true, now: now ?? null };
  const input = await P.whole(now.request.file);
  if (!input) return { ok: false, terminal: true };
  if (!ask.id.endsWith(`/${hash(JSON.stringify(input))}`)) return { ok: false, stale: true };
  const decision = decisionFor(now, choice, input);
  if (!decision) return { ok: false, terminal: true };
  // What is cut is allowed only by someone who was given the whole of it.
  if (decision.behavior === "allow" && now.kind !== "question" && now.cut && choice.read !== hash(JSON.stringify(cardOf(now.request.tool, input).full))) return { ok: false, unread: true };
  if (!(await P.decide(now.request, decision))) return { ok: false, busy: true };
  for (let i = 0; i < 20; i++) {
    const became = await P.taken(now.request);
    if (became === "taken") return { ok: true };
    if (became === "gone") return { ok: false, stale: true };
    await exec("sleep", ["0.3"]);
  }
  return { ok: false, unsure: true };
}

// store.js reads the dialog right before its keys and after them; here it must also be the same one.
async function answerTrust(ask, choice) {
  const does = ask.options.find((o) => o.key === choice?.option)?.does;
  if (!does) return { ok: false, terminal: true };
  const same = async () => S.trustPrompt(await S.screenAt(ask.terminal))?.folder.join("") === ask.folder;
  if (!(await same())) return { ok: false, stale: true };
  if (does === "allow") {
    const did = await S.trustAt(ask.terminal);
    return did === true ? { ok: true } : { ok: false, ...(did === false ? { unsure: true } : { stale: true }) };
  }
  const done = await S.locked(`keys-${ask.terminal}`, async () => {
    if (!(await same())) return { ok: false, stale: true };
    await S.answerAt(ask.terminal, false);
    return { ok: true };
  });
  return done ?? { ok: false, busy: true };
}

// The item as it is now still asks this.
async function stillAsked(b, ask) {
  try {
    const d = JSON.parse((await readTextFile(`${b.home}/items/${ask.itemRef.file}`)) ?? "null");
    return String(d?.status).replace("-", "_") === "needs_you" && [].concat(d.ask ?? []).some((q) => q?.question?.slice(0, S.ITEM_LIMITS.question) === ask.about);
  } catch { return false; }
}

/** One request: the same ask with other content is another. */
export const requestKey = (ask) => `${ask.id}@${ask.stamp ?? ""}`;

/**
 * Answers an ask. `choice.on`: the `requestKey` of the request the person's press was for; one that is
 * not this ask's is refused as stale, whatever handed the two over. Resolves to { ok: true } or { ok: false } with one of `stale` (it asks something
 * else now, or nothing: the answer was not taken), `terminal` (only its terminal can, or the choice is
 * none of the ask's), `unread` (open the whole of a cut one first), `busy` (another copy is at it),
 * `unsure`.
 * Throws when the answer could not be sent.
 */
export async function answer(b, ask, choice) {
  if (choice?.on !== undefined && choice.on !== requestKey(ask)) return { ok: false, stale: true };
  if (ask.how === "hook") return answerHook(b, ask, choice);
  if (ask.how === "trust") return answerTrust(ask, choice);
  if (ask.how === "opencode") return O.answer(b, ask, choice);
  if (ask.how !== "item") return { ok: false, terminal: true };
  const picked = (choice?.options ?? (choice?.option ? [choice.option] : [])).map((key) => ask.options.find((o) => o.key === key));
  const text = picked.includes(undefined) ? "" : String(choice?.text ?? "").trim() || picked.map((o) => o.raw).join(", ");
  if (!text) return { ok: false, terminal: true };
  // Two copies give one question one answer.
  const done = await S.locked(`item-${b.slug}-${ask.item}`, async () => {
    if (!(await stillAsked(b, ask))) return { ok: false, stale: true };
    await S.answerItem(b, ask.itemRef, [{ question: ask.about, answer: text }]);
    return { ok: true };
  });
  return done ?? { ok: false, busy: true };
}

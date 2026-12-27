// What the bot asks, as a card docked above the composer: a permission, a plan, questions, the trust
// question, or "answer in the terminal". The asks are asks.js's; nothing here presses anything itself.
//
// Why a dock and not a row of the conversation: its buttons must never be off screen while a key can
// press them. So only the text scrolls, above them. "Allow" works once the END of that text has been on
// screen, as the scroll area itself reports it, and only for the request it was shown for. What asks.js
// cut has to be opened first: "the whole of it" is one large view, its lines numbered.
//
// An answer belongs to one request. The answer buttons are new ones for each, a press counts only for
// the request that was on the card when it began, the answer carries that request's key to asks.js, and
// what was typed or ticked is kept for the request it was typed for. Another request on the card can be
// refused at once, but not allowed until it has been there a moment. While one of its fields has the
// keyboard or holds unsent words, a request that is replaced or withdrawn stays on the card, saying
// so, with its words: typing never moves to another question.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, ScrollHandle, Button } from "gpui-base";
import { settings } from "herdr";
import * as K from "./kit.js";
import { requestKey as keyOf } from "./asks.js";
import { mono, small } from "./chatparts.js";

/** Claude asks at most four questions at once. */
const MOST_QUESTIONS = 4;
/** How long another request is on the card before it can be allowed (ms). */
const LOCK = 700;
const SAID = {
  stale: "It asks something else now, so that was not sent.",
  terminal: "Only its terminal can take that answer.",
  unread: "Open the whole of it first.",
  busy: "Another window is answering it.",
  unsure: "Not sure it was taken: look in the terminal.",
};
const EARLY = "That press came as the card changed, so it was not counted. Press again.";

/** What a view keeps for its asks. Make it in init(): it holds the text fields and the scroll areas. */
export function askState(cx) {
  const words = Array.from({ length: MOST_QUESTIONS }, () => InputState.new({ placeholder: "Or answer in your own words", value: "" }));
  const reply = InputState.new({ placeholder: "What should change? (optional)", value: "" });
  const state = { at: 0, id: null, shown: null, last: null, n: 0, page: 0, full: new Map(), picked: new Map(), drafts: new Map(), busy: new Set(), said: new Map(), answered: new Set(),
    words, reply, focused: null,
    // Which request can be allowed, the press that is under way, the pointer over the card.
    armed: null, arming: null, armedFrom: 0, arms: 0, press: null, hovered: false, gone: false, scope: undefined,
    // The text of a permission or plan: which view of it is drawn, what has been laid out, seen to its end, opened.
    scroll: ScrollHandle.new(), view: null, turn: 0, laid: null, ended: new Set(), open: new Set(), over: false, down: 0, watching: 0, looked: 0, quiet: 0, where: "",
    // A long text is drawn a window at a time.
    made: null, fresh: true, virtual: false, endDrawn: true, endRun: 0, jump: false, drawn: "", tall: new Map(), width: 0, again: false,
    body: ScrollHandle.new() };
  for (const [n, input] of [...words, reply].entries()) {
    input.on("focus", (_e, cx) => { state.focused = n; cx.notify(); });
    input.on("blur", (_e, cx) => { state.focused = null; cx.notify(); });
    input.on("change", (_e, cx) => {
      const draft = state.shown && draftOf(state, state.shown);
      if (draft) {
        if (n === MOST_QUESTIONS) draft.reply = input.value();
        else { draft.words[n] = input.value(); draft.own[n] = true; }
      }
      cx.notify();
    });
  }
  return state;
}

// What was typed for one request, and where its pager stands.
function draftOf(state, key) {
  let draft = state.drafts.get(key);
  if (!draft) state.drafts.set(key, (draft = { page: 0, words: Array(MOST_QUESTIONS).fill(""), own: Array(MOST_QUESTIONS).fill(false), reply: "", ask: null }));
  return draft;
}

// Another request on the card: it gets its own words, its own page, and is not yet one to allow.
function turnTo(state, ask) {
  state.id = ask.id;
  state.last = ask;
  const key = keyOf(ask), draft = draftOf(state, key);
  draft.ask = ask;
  if (state.shown === key) return;
  Object.assign(state, { shown: key, n: state.n + 1, view: null, laid: null, focused: null, armed: null, arming: null });
  state.body.scroll_to_item(0);
  state.words.forEach((input, n) => input.set_value(draft.words[n]));
  state.reply.set_value(draft.reply);
}

// Is something being written for the request on the card?
function holds(state) {
  const draft = state.shown && !state.answered.has(state.shown) ? state.drafts.get(state.shown) : null;
  return Boolean(draft) && (state.focused !== null || [...draft.words, draft.reply].some((w) => w.trim()));
}

/**
 * Words typed for requests that wait no more: [{ ask, text }], each once, for the view to put in that
 * chat's message box. `asks`: what waits now, as far as was looked, for the bot `bot` (its slug);
 * `ended(ask)`: whether a request that isn't among them was looked for at all. What was given for one
 * that was not (another chat's) stays with it.
 */
export function askLeft(state, asks, bot, ended = () => true) {
  const waiting = new Set((asks ?? []).map(keyOf)), out = [];
  for (const [key, draft] of state.drafts) {
    // Those still on the card stay there until the person moves on.
    if (waiting.has(key) || state.busy.has(key) || (bot !== undefined && draft.ask?.bot !== bot) || (draft.ask && !ended(draft.ask)) || (key === state.shown && holds(state))) continue;
    const text = [...draft.words, draft.reply].map((w) => w.trim()).filter(Boolean).join("\n");
    if (text && draft.ask) out.push({ ask: draft.ask, text });
    for (const map of [state.drafts, state.picked, state.full, state.said]) map.delete(key);
  }
  return out;
}

// The card has been laid out with this request on it: a moment later it can be allowed.
function arm(state, cx) {
  const key = state.shown;
  // (A reload can leave a timer that never runs: one not heard from is replaced.)
  if (!key || state.armed === key || (state.arming === key && Date.now() - state.armedFrom < LOCK + 1000)) return;
  state.arming = key;
  state.armedFrom = Date.now();
  // Only the last wait counts: another request and back starts it anew.
  const mine = ++state.arms;
  cx.timer.after(LOCK, (cx) => {
    if (state.arms !== mine || state.arming !== key || state.shown !== key) return;
    state.armed = key;
    state.arming = null;
    cx.notify();
  });
}

// A press begins: on what, and could it be allowed then.
const began = (state) => { state.press = { key: state.shown, armed: state.armed === state.shown }; };

// Does this press answer the request the button was drawn for? `waits`: one that lets the agent go on.
function counts(state, key, e, cx, waits) {
  const press = state.press;
  state.press = null;
  const early = (e?.click_count ?? 1) > 1 || key !== state.shown || (waits && state.armed !== key) || (press && (press.key !== key || (waits && !press.armed)));
  if (early) { state.said.set(key, EARLY); cx.notify(); }
  return !early;
}

/** The whole of a long request is open: the card takes most of the window, so draw nothing else above the box. */
export const isWhole = (state) => Boolean(state.shown) && state.open.has(state.shown);

// ---- is the end of the text on screen? ----

const LINE = 19, TICK = 150, QUIET = 40;
const OPTION_LINE = 20;
const ONE_ROW = 620; // a card's width that holds every button with its whole words
const windowHigh = () => window.viewport_size().height / (settings().zoom || 1);

// Heights are told in window pixels; the scrolled area counts in its own.
const scripted = (px) => px / (settings().zoom || 1);

function atEnd(state) {
  const view = state.scroll.viewport_size().height, content = state.scroll.content_size().height;
  // Not laid out yet, or "higher than the window": nothing is sure to be seen. An area that holds all of
  // the text needs one line of height; a window onto more of it needs two, or it is a sliver.
  const least = content <= view + 1 ? LINE - 4 : 2 * LINE;
  if (state.laid !== state.view || view < least || view > windowHigh() + 1 || (state.virtual && !state.endDrawn)) return false;
  return state.scroll.offset().y + view >= content - 1;
}

// Looks where the area is until the end has been seen. It rests after a few quiet seconds; whatever
// touches the card (a wheel, the pointer, a resize, a button) sets it looking again. Seen or not, a
// look also says whether the text fits: a narrower or zoomed window needs the ways to its end back.
function watch(state, cx) {
  state.quiet = 0;
  // (A reload can leave a timer that never runs: one not heard from is replaced.)
  if ((state.watching && Date.now() - state.looked < 1000) || !state.view) return;
  const mine = (state.watching = state.turn + Math.random());
  state.looked = Date.now();
  const look = (cx) => {
    if (state.watching !== mine) return;
    state.looked = Date.now();
    state.fresh = false; // laid out since the text changed: where the area stands is about this text
    if (state.view) {
      const view = state.scroll.viewport_size().height;
      const over = state.virtual || (state.laid === state.view && state.scroll.content_size().height > view + 1);
      if (over !== state.over) { state.over = over; cx.notify(); }
      // Scrolled past what is drawn: draw what is there now.
      if (state.virtual && state.made && windowOf(state).key !== state.drawn) cx.notify();
      if (state.ended.has(state.view)) { /* that it was seen stays */ }
      else if (atEnd(state)) { state.ended.add(state.view); cx.notify(); }
      else {
        const where = `${state.scroll.offset().y}/${view}/${state.laid}`;
        state.quiet = where === state.where ? state.quiet + 1 : 0;
        state.where = where;
        if (state.quiet < QUIET) return cx.timer.after(TICK, look);
      }
    }
    state.watching = 0;
  };
  cx.timer.after(TICK, look);
}

// ---- drawing ----

// A warning, what is left out, a heading: Herdr's own words, never in the tool's box.
function said(t, b) {
  const tone = K.tones(t);
  if (b.kind === "cut") return small(t, `… ${b.text} …`, tone.warn);
  if (b.kind === "warning") return small(t, `⚠ ${b.text}`, tone.warn);
  return small(t, b.text);
}

// The text of a request as pieces, made once for a view: a warning or note each, and code in runs of
// lines. A very long line goes in rows of PIECE; only its first carries the number. Past ALL rows only
// the pieces near the view are drawn, with their height held by a gap above and below. A draw makes at
// most MAKE pieces: Herdr gives a view 50 ms, and 300 KB of short lines take longer than that.
const PIECE = 2000, RUN = 40, RUN_CHARS = 4000, ALL = 400, MAKE = 300;
const high = (c) => c.charCodeAt(0) >= 0xd800 && c.charCodeAt(0) < 0xdc00;

function* runsOf(block) {
  const text = block.text;
  let at = 0, first = 1, next = -2;
  do {
    let end = at, lines = 0, breaks = 0;
    const mid = at > 0 && text[at - 1] !== "\n";
    while (lines < RUN && end - at < RUN_CHARS) {
      if (next < end && next !== -1) next = text.indexOf("\n", end);
      const stop = next < 0 ? text.length : next;
      // Only a line too long by itself is cut: the run ends before one that would not fit.
      if (stop - at > RUN_CHARS) {
        if (!lines) { lines = 1; end = at + RUN_CHARS - (high(text[at + RUN_CHARS - 1]) ? 1 : 0); }
        break;
      }
      lines++;
      end = stop + 1;
      if (next >= 0) breaks++;
      if (next < 0) break;
    }
    const chars = Math.min(end, text.length) - at;
    let rows = lines;
    if (chars > PIECE) rows = text.slice(at, at + chars).replace(/\n$/, "").split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / PIECE)), 0);
    yield { block, from: at, to: at + chars, first, mid, rows, chars };
    first += breaks;
    at = end;
  // (A text that ends in a new line has one empty line more.)
  } while (at < text.length || (at === text.length && text[at - 1] === "\n"));
}

// A plan is drawn as it is written, a line a row, like any tool's words: what is approved is on the card,
// every character of it, and no renderer decides what of it shows. Only the lines' look says what they are.
function planStyles(text) {
  let fence = null;
  return text.split("\n").map((line) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) { if (mark?.[1].startsWith(fence)) fence = null; return "code"; }
    if (mark) { fence = mark[1]; return "code"; }
    if (/^ {0,3}#{1,6}(\s|$)/.test(line)) return "head";
    if (/^\s*([-*+]|\d{1,9}[.)])\s/.test(line)) return "list";
    return /^\s*\|/.test(line) ? "code" : ""; // (a table's columns line up)
  });
}

function makeText(blocks, own, plan) {
  const source = (function* () {
    if (own) yield { own, rows: 1, chars: own.length };
    for (const block of blocks) {
      if (block.kind === "code") yield* runsOf(block);
      else yield { said: block, rows: 1, chars: block.text.length };
    }
  })();
  return { source, pieces: [], rows: 0, last: 1, gutter: 40, done: false, plan };
}
function makeMore(made) {
  for (let n = 0; n < MAKE && !made.done; n++) {
    const { value: p, done } = made.source.next();
    if (done) { made.done = true; break; }
    p.row = made.rows;
    made.rows += p.rows;
    made.pieces.push(p);
    if (p.block) made.last = Math.max(made.last, p.first + p.rows);
  }
  // The column of line numbers holds the longest of them.
  made.gutter = Math.max(40, 8 * String(made.last).length + 8);
}

// The pieces to draw for where the area stands: { from, to (exclusive), above, below, key }.
function windowOf(state) {
  const { pieces } = state.made, count = pieces.length;
  const cols = Math.max(20, Math.floor(((state.width || 600) - 56) / 7.2));
  const tall = (i) => {
    const p = pieces[i];
    if (p.tall) return p.tall;
    let sum = 0;
    for (let n = p.row; n < p.row + p.rows; n++) {
      const h = state.tall.get(n);
      if (!h) return Math.max(p.rows, Math.ceil(p.chars / cols)) * LINE;
      sum += h;
    }
    return (p.tall = sum);
  };
  const heights = Array.from({ length: count }, (_, i) => tall(i)), total = heights.reduce((a, b) => a + b, 0);
  const view = state.scroll.viewport_size().height || windowHigh(), y = state.jump ? total - view : state.fresh ? 0 : state.scroll.offset().y;
  let from = 0, above = 0;
  while (from < count - 1 && above + heights[from] <= y - view) above += heights[from++];
  let to = from, down = above;
  while (to < count && down < y + 2 * view) down += heights[to++];
  return { from, to, above, below: total - down, key: `${from}:${to}` };
}

// One piece as its rows.
function drawPiece(t, state, p, numbered) {
  const tone = K.tones(t);
  // (In a plan every row's height is known: "Scroll down" adds them up.)
  const sized = (el) => (state.made.plan ? el.on_size_change((size) => { state.tall.set(p.row, size.height); }) : el);
  if (p.own) return [sized(div().id(`ask-line-own`).w_full().flex_none().pb(K.SPACE.xs).child(small(t, p.own)))];
  if (p.said) return [sized(div().id(`ask-said-${p.row}`).w_full().min_w(0).flex_none().py(K.SPACE.hair).child(said(t, p.said)))];
  const styles = p.block.plan ? (p.block.styles ??= planStyles(p.block.text)) : null;
  const rows = [];
  let n = p.row, line = p.first;
  p.block.text.slice(p.from, p.to).replace(p.to < p.block.text.length || !p.block.text.endsWith("\n") ? /\n$/ : /(?!)/, "").split("\n").forEach((words, i) => {
    for (let at = 0; at === 0 || at < words.length; at += PIECE, n++) {
      const id = n, kind = styles?.[line - 1];
      const row = h_flex().id(`ask-line-${id}`).w_full().min_w(0).flex_none().items_start().px(K.SPACE.sm).bg(t.raised).text_size(K.TEXT.sm).text_color(tone.ink);
      rows.push((styles && kind !== "code" ? row : mono(row))
        .when(kind === "head", (x) => x.text_size(K.TEXT.md).font_semibold())
        .when(state.virtual || state.made.plan, (x) => x.on_size_change((size) => { state.tall.set(id, size.height); }))
        .when(numbered, (x) => x.child(div().flex_none().w(state.made.gutter).text_color(tone.faint).child(at || (i === 0 && p.mid) ? "" : String(line))))
        .child(div().flex_1().min_w(0).when(kind === "list", (x) => x.pl(K.SPACE.md)).child(words.slice(at, at + PIECE) || " ")));
    }
    line++;
  });
  return rows;
}

const prose = (t, text, ink) => div().w_full().min_w(0).flex_none().text_size(K.TEXT.sm).text_color(ink ?? K.tones(t).ink).child(text);

// The card: its title, what is above the text, the text (the only part that scrolls), what is under it,
// and what is pressed. `high`: what the card may take, its parts keeping their heights while the middle
// gives way; null where the middle bounds itself. It never gives way to what is around it.
function frame(t, state, { title, note, over = [], body, under = [], actions, high: most, look }) {
  const key = state.shown, tight = low();
  return v_flex().id("ask-card").w_full().min_w(0).min_h(0).flex_none().when(most !== null, (x) => x.max_h(most ?? Math.round(windowHigh() * 0.6)))
    .p(tight ? K.SPACE.xs : K.SPACE.md).gap(tight ? K.SPACE.xs : K.SPACE.sm).rounded(K.RADIUS.lg).border_1()
    .border_color(K.tones(t).attention).bg(t.surface)
    .role("group").accessibility_label(title)
    .on_mouse_down("left", () => began(state))
    // A press that made no click must not stand for a later key. (The click comes before this runs.)
    .on_mouse_up("left", (_e, cx) => { const mine = state.press; if (mine) cx.timer.after(50, () => { if (state.press === mine) state.press = null; }); })
    .on_key_down((e) => { if ((e.key === "enter" || e.key === "space") && !e.is_held) began(state); })
    .on_hover((inside, cx) => { state.hovered = inside; if (state.gone) cx.notify(); else look?.(cx); })
    .child(h_flex().w_full().flex_none().gap(K.SPACE.sm).items_center()
      // Laid out: the request is on the screen.
      // (Out of the row, or the title would start a gap further in than the text under it.)
      .child(div().id(`ask-drawn-${state.n}-${state.turn}`).absolute().top(0).left(0).w(1).h(1).on_size_change((_size, cx) => { if (state.shown === key) { arm(state, cx); look?.(cx); } }))
      .child(div().flex_1().min_w(0).text_size(K.TEXT.md).font_semibold().child(title))
      .when(Boolean(note), (x) => x.child(note)))
    .children(over)
    .child(body)
    .children(under)
    .child(h_flex().w_full().flex_none().flex_wrap().items_center().justify_end().gap(K.SPACE.sm).children(actions));
}

// "‹ 1 of 3 ›" over the asks themselves.
function which(t, state, list) {
  const count = list.length;
  if (count < 2) return null;
  const go = (by) => (cx) => { state.at = (state.at + by + count) % count; state.id = state.shown = null; cx.notify(); };
  return h_flex().flex_none().items_center().gap(K.SPACE.xs)
    .child(div().text_size(K.TEXT.xs).text_color(K.tones(t).sub).child(`${state.at + 1} of ${count} waiting`))
    .child(K.iconButton("ask-before", "chevron-left", "Previous question", t, go(-1)))
    .child(K.iconButton("ask-after", "chevron-right", "Next question", t, go(1)));
}

function partPager(t, state, count, what) {
  if (count < 2) return null;
  const draft = draftOf(state, state.shown), go = (page) => (cx) => { draft.page = page; cx.notify(); };
  return h_flex().flex_none().items_center().gap(K.SPACE.xs)
    .child(div().flex_none().text_size(K.TEXT.xs).text_color(K.tones(t).sub).child(`${what} ${draft.page + 1} of ${count}`))
    .child(K.iconButton("ask-part-back", "chevron-left", `Previous ${what.toLowerCase()}`, t, go(draft.page - 1), { disabled: draft.page <= 0 }))
    .child(K.iconButton("ask-part-next", "chevron-right", `Next ${what.toLowerCase()}`, t, go(draft.page + 1), { disabled: draft.page >= count - 1 }));
}

const terminalButton = (t, ask, on, kind = "ghost", label = "Open terminal") => (ask.terminal && ask.how !== "opencode" ? K.button("ask-terminal", label, t, () => on.terminal(ask.terminal), { kind, size: "sm" }) : null);
// A window so low that the card has to make itself small.
const low = () => windowHigh() < 300;

// Sends one choice; what did not go is said on the card. One at a time for each request, and one that
// waits doesn't hold back another.
function send(state, ask, choice, on, cx) {
  const key = keyOf(ask);
  if (state.busy.has(key)) return;
  state.busy.add(key);
  state.said.delete(key);
  cx.notify();
  cx.spawn(async (cx) => {
    let result;
    try { result = await on.answer(ask, { ...choice, on: key }, cx); }
    catch (e) { result = { ok: false, error: String(e?.message ?? e) }; }
    state.busy.delete(key);
    if (!result?.ok) state.said.set(key, result?.error ?? SAID[["stale", "terminal", "unread", "busy", "unsure"].find((k) => result?.[k])] ?? "It was not sent.");
    else {
      state.answered.add(key);
      state.full.delete(key);
      // Words typed and then not sent (the question was declined) stay, for askLeft.
      if (!choice.dismiss) state.drafts.delete(key);
    }
    state.open.delete(key);
    cx.notify();
  });
}

// The button of an answer: a new one for each request, and only a press that is this request's counts.
function answers(t, state, ask, on, kind, label, choice, { waits = false, disabled = false, style = "secondary" } = {}) {
  const key = keyOf(ask), busy = state.busy.has(key);
  return K.button(`ask-${kind}-${state.n}`, label, t, (cx, e) => { if (counts(state, key, e, cx, waits)) send(state, ask, choice(), on, cx); },
    { kind: style, disabled: disabled || busy || (waits && state.armed !== key), loading: busy && style === "primary" });
}

function openWhole(state, ask, on, cx) {
  if (state.full.get(keyOf(ask))?.loading) return;
  state.full.set(keyOf(ask), { loading: true });
  cx.notify();
  cx.spawn(async (cx) => {
    let got = null;
    try { got = await on.full(ask); } catch {}
    if (got) { state.full.set(keyOf(ask), got); state.open.add(keyOf(ask)); }
    else { state.full.delete(keyOf(ask)); state.said.set(keyOf(ask), "The whole of it can't be read here: see the terminal."); }
    cx.notify();
  });
}

// A permission or a plan: the tool's words, then Deny / Allow.
function approval(t, ask, state, on, note, most) {
  const plan = ask.kind === "plan", key = keyOf(ask), full = state.full.get(key);
  // What is whole already needs no reading; what asks.js cut is read when opened.
  const whole = ask.cut ? full?.blocks : ask.blocks ?? [];
  const opened = state.open.has(key) && Boolean(whole);
  const view = `${key}|${opened ? "whole" : "short"}`;
  if (state.view !== view) {
    // Another text in the area: from its top, and nothing is seen until this one is laid out.
    Object.assign(state, { view, turn: state.turn + 1, laid: null, over: false, down: 0, made: null, fresh: true, endDrawn: false, endRun: 0, jump: false, drawn: "", tall: new Map() });
    state.scroll.scroll_to_item(0);
  }
  const unopened = ask.cut && !whole;
  const seen = state.ended.has(`${key}|whole`) || (!ask.cut && state.ended.has(`${key}|short`));
  const busy = state.busy.has(key), locked = state.armed !== key;
  const allow = ask.options.find((o) => o.does === "allow"), deny = ask.options.find((o) => o.does === "deny");
  const verb = plan ? "approve" : "allow";
  // The line and the scroll buttons stay once the text is longer than the area: the card doesn't move.
  const why = unopened ? `Open the whole of it to ${verb} it.` : !state.over ? "" : seen ? "Its end has been on screen." : `There is more below: scroll to its end to ${verb} it.`;
  const typed = plan ? state.reply.value().trim() : "";
  const tone = K.tones(t), words = state.said.get(key);
  const all = opened ? whole : ask.blocks ?? [];
  // A warning or two stay above the text; a long list of them scrolls with it.
  const flags = all.filter((b) => b.kind === "warning"), held = flags.length <= 3 ? flags : [];
  state.made ??= makeText(held.length ? all.filter((b) => b.kind !== "warning") : all,
    ask.description && !opened ? `${ask.who}'s own note: ${ask.description}${ask.descriptionCut ? "…" : ""}` : null, plan);
  if (!state.made.done) makeMore(state.made);
  const { pieces, done } = state.made, turn = state.turn;
  state.virtual = state.made.rows > ALL;
  if (state.virtual) state.over = true; // far longer than any area, whether or not its end has been drawn
  const win = state.virtual ? windowOf(state) : { from: 0, to: pieces.length, above: 0, below: 0, key: "" };
  state.drawn = win.key;
  const ends = done && win.to === pieces.length;
  if (ends && !state.endDrawn) state.endRun++;
  if (!ends) state.laid = null;
  state.endDrawn = ends;
  const gap = (id, h) => (h > 0 ? [div().id(id).w_full().h(Math.round(h)).flex_none()] : []);
  const rows = [...gap("ask-above", win.above), ...pieces.slice(win.from, win.to).flatMap((p) => drawPiece(t, state, p, opened)), ...gap("ask-below", win.below)];
  // Once this share is on the screen, the next one is made.
  if (!done) rows.push(div().id(`ask-more-${turn}-${pieces.length}`).w_full().h(2).flex_none().on_size_change((_size, cx) => { if (state.turn === turn) cx.notify(); }));
  // The end of this text has been laid out: from now on the area's numbers are about it.
  if (ends) rows.push(div().id(`ask-end-${turn}-${state.endRun}`).w_full().h(2).flex_none().on_size_change((_size, cx) => {
    if (state.turn !== turn || !state.endDrawn) return;
    state.laid = state.view;
    state.fresh = false;
    watch(state, cx);
  }));
  if (state.jump && done) { state.scroll.scroll_to_item(rows.length - 1); state.jump = false; state.fresh = false; }
  // In a low window the text gives way first: the buttons stay on it.
  const room = Math.max(2 * LINE + 4, windowHigh() - 180 - 20 * held.length - (plan ? 34 : 0));
  const tall = opened ? Math.round(windowHigh() * 0.75) : most ?? Math.round(windowHigh() * 0.55);
  const max = Math.min(room, Math.max(3 * LINE + 4, tall - 150 - 20 * held.length - (plan ? 34 : 0)));
  const look = (cx) => watch(state, cx);
  // A wheel: the window of a long text follows it, once more when the area has moved.
  const wheel = (cx) => {
    state.down = 0;
    state.fresh = false;
    watch(state, cx);
    if (!state.virtual) return;
    cx.notify();
    if (state.again) return;
    state.again = true;
    cx.timer.after(60, (cx) => { state.again = false; cx.notify(); });
  };
  // The place of the row at `y` among the drawn ones (rows are about as high as each other).
  const rowAt = (y) => {
    const height = state.scroll.content_size().height;
    if (!state.virtual) return Math.floor(y / (height / rows.length || LINE));
    let top = win.above, at = win.above > 0 ? 1 : 0;
    for (const p of pieces.slice(win.from, win.to)) for (let n = p.row; n < p.row + p.rows; n++, at++) if ((top += state.tall.get(n) ?? LINE) > y) return at;
    return at;
  };
  // A screenful on from what is at the bottom now, or from the last press where that was further; a
  // wheel forgets the presses.
  const down = (cx) => {
    const view = state.scroll.viewport_size().height;
    state.fresh = false;
    if (state.made.plan && !state.virtual) {
      // A plan's lines wrap: the first row the bottom edge cuts, or that starts after it, is brought in
      // whole, so that none is passed over (and on to the next one where that moved nothing).
      const bottom = state.scroll.offset().y + view + 1;
      let top = 0, at = 0;
      for (const p of pieces) for (let n = p.row; n < p.row + p.rows && top <= bottom; n++) if ((top += scripted(state.tall.get(n) ?? 0) || LINE) <= bottom) at++;
      state.down = Math.min(rows.length, at > state.down ? at : state.down + 1); // (past the last: the end's own mark)
    } else {
      const at = rowAt(state.scroll.offset().y + view);
      state.down = Math.min(rows.length - 1, (state.virtual ? at : Math.max(at, state.down)) + Math.max(2, Math.floor(view / LINE) - 1));
    }
    state.scroll.scroll_to_item(state.down);
    cx.notify();
    watch(state, cx);
  };
  const toEnd = (cx) => {
    state.fresh = false;
    if (state.virtual) state.jump = true;
    else state.scroll.scroll_to_item((state.down = rows.length - 1));
    cx.notify();
    watch(state, cx);
  };
  // In a low window the answers come first, so that they are on it whatever wraps, and words are short.
  const small_ = low();
  // Where the card is too narrow for one row of buttons with all their words, the words are short.
  const brief = small_ || (state.width > 0 && scripted(state.width) < ONE_ROW);
  const tools = [
    opened ? K.button("ask-close", brief ? "Close" : "Close the whole view", t, (cx) => { state.open.delete(key); cx.notify(); }, { size: "sm", kind: "ghost" })
      : unopened || state.over ? K.button("ask-whole", brief ? "All of it" : "Open the whole of it", t, (cx) => { if (ask.cut && !whole) openWhole(state, ask, on, cx); else { state.open.add(key); cx.notify(); } }, { size: "sm", loading: Boolean(full?.loading) }) : null,
    state.over && !unopened ? K.iconButton("ask-down", "arrow-down", "Scroll down", t, down) : null,
    state.over && !unopened ? K.button("ask-to-end", brief ? "End" : "To the end", t, toEnd, { size: "sm", kind: "ghost" }) : null,
  ];
  const terminal = terminalButton(t, ask, on, "ghost", brief ? "Terminal" : "Open terminal");
  const replies = [
    deny ? answers(t, state, ask, on, "deny", deny.label, () => ({ option: deny.key, ...(typed ? { text: typed } : {}) })) : null,
    allow ? answers(t, state, ask, on, "allow", allow.label, () => ({ option: allow.key, ...(ask.cut ? { read: full?.read } : {}) }),
      { waits: true, style: "primary", disabled: unopened || !seen || Boolean(typed) }) : null,
  ];
  return frame(t, state, {
    title: plan ? `${ask.who} has a plan` : `${ask.who} asks for permission · ${ask.title}`,
    note, high: null, look,
    over: held.map((b) => said(t, b)),
    // The area takes what is left once the rest has its own height, and never under three lines (less
    // for less text, or a low window): a card with little room is a bit higher, not a sliver of its text.
    body: v_flex().id("ask-text").w_full().min_w(0).min_h(Math.min(3, rows.length - 1, Math.floor(max / LINE)) * LINE).max_h(max).track_scroll(state.scroll).overflow_y_scroll()
      .on_scroll_wheel((_e, cx) => wheel(cx))
      .on_size_change((size, cx) => { state.width = size.width; watch(state, cx); })
      .children(rows),
    under: [
      why ? small(t, why, seen ? tone.sub : tone.warn) : null,
      locked && seen && !unopened ? small(t, `Just arrived: ${verb === "approve" ? "Approve" : "Allow"} works in a moment.`, tone.sub) : null,
      busy ? small(t, "Sending your answer…", tone.sub) : null,
      plan ? K.textField("ask-reply", state.reply, t, { size: "sm", label: "What should change in the plan", focused: state.focused === MOST_QUESTIONS }) : null,
      typed && deny ? small(t, `Your words go with "${deny.label}". Clear them to approve.`, tone.warn) : null,
      words ? small(t, words, tone.danger) : null,
    ].filter(Boolean),
    actions: (small_ ? [...replies, div().flex_1(), terminal, ...tools] : [...tools, div().flex_1(), terminal, ...replies]).filter(Boolean),
  });
}

// ---- questions ----

const picksOf = (state, ask) => {
  let picks = state.picked.get(keyOf(ask));
  if (!picks) state.picked.set(keyOf(ask), (picks = ask.questions.map(() => new Set())));
  return picks;
};
// The answer to question `n`. Where several may be picked, own words go with the ticks. Where one may,
// the last of the two that was touched is the answer; the other stays, and is shown as not sent.
function answerOf(state, ask, picks, draft, n) {
  const own = (state.words[n]?.value() ?? "").trim(), some = picks[n].size > 0;
  if (ask.questions[n].multi) return own && some ? { picks: [...picks[n]], text: own } : own || (some ? [...picks[n]] : null);
  if (own && (draft.own[n] || !some)) return own;
  return some ? [...picks[n]] : own || null;
}

// The mark of one choice among several: round, where a tick box is square.
function radio(t, id, on, label, set) {
  return Button.new(id).flex_none().flex().items_center().justify_center().size(16).rounded(8).border_1().border_color(on ? t.accent : K.tones(t).faint)
    .role("radio_button").aria_selected(on).accessibility_label(`${label}, ${on ? "chosen" : "not chosen"}`)
    .when(on, (x) => x.child(div().size(8).rounded(4).bg(t.accent)))
    .on_click((_e, cx) => { cx.stop_propagation?.(); set(cx); });
}

function questions(t, ask, state, on, note, most) {
  const key = keyOf(ask), draft = draftOf(state, key), picks = picksOf(state, ask), count = ask.questions.length;
  const at = Math.min(draft.page, count - 1), q = ask.questions[at];
  const given = ask.questions.map((_q, n) => answerOf(state, ask, picks, draft, n));
  const words = state.said.get(key), tone = K.tones(t), busy = state.busy.has(key);
  const own = (state.words[at]?.value() ?? "").trim(), typed = typeof given[at] === "string";
  const pick = (option) => (cx) => {
    const set = picks[at];
    draft.own[at] = false;
    if (q.multi) { if (!set.delete(option)) set.add(option); }
    else { set.clear(); set.add(option); }
    cx.notify();
  };
  const chosen = (option) => picks[at].has(option) && (q.multi || !typed);
  const option = (o, n) => h_flex().id(`ask-opt-${n}`).w_full().min_w(0).flex_none().gap(K.SPACE.sm).items_start().px(K.SPACE.xs).py(K.SPACE.hair).rounded(K.RADIUS.sm)
    .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => pick(o.key)(cx))
    // The mark and the label's first line are as high as each other, so that they are level.
    .child(h_flex().flex_none().h(OPTION_LINE).items_center().child(q.multi ? K.checkbox(`ask-pick-${n}`, chosen(o.key), o.label, t, (_on, cx) => pick(o.key)(cx))
      : radio(t, `ask-pick-${n}`, chosen(o.key), o.label, pick(o.key))))
    .child(v_flex().flex_1().min_w(0).child(h_flex().min_h(OPTION_LINE).min_w(0).items_center().child(div().min_w(0).text_size(K.TEXT.md).child(o.label)))
      .when(Boolean(o.description), (x) => x.child(div().min_w(0).text_size(K.TEXT.sm).text_color(tone.sub).child(o.description))));
  const names = q.options.filter((o) => picks[at].has(o.key)).map((o) => o.label).join(", ");
  const which_ = !own || !names ? "" : q.multi ? "Your words are sent with what you ticked."
    : typed ? "Your own words are the answer. Pick an option to use that instead." : `Your words are not sent: "${names}" is picked. Type again to use them.`;
  const ready = given.every(Boolean);
  const tall = most ?? Math.round(windowHigh() * 0.6);
  // Only what is in sight of the list answers to a key; Tab brings the rest there.
  const list = (children) => v_flex().id("ask-body").w_full().min_w(0).min_h(0).max_h(Math.max(60, tall - 130)).track_scroll(state.body).overflow_y_scroll().children(K.inView("ask-body", state.body, children));
  return frame(t, state, {
    title: `${ask.who} asks${q.header ? ` · ${q.header}` : ""}`,
    note, high: tall,
    body: list([
      prose(t, q.question),
      q.multi ? small(t, "Pick one or more.") : null,
      ...q.options.map(option),
      state.words[at] ? K.textField("ask-own", state.words[at], t, { size: "sm", label: "Your own answer", focused: state.focused === at }) : null,
      which_ ? small(t, which_, tone.warn) : null,
      ask.detail ? small(t, ask.detail) : null,
    ].filter(Boolean)),
    under: [
      state.armed !== key && ready ? small(t, "Just arrived: Send works in a moment.", tone.sub) : null,
      busy ? small(t, "Sending your answer…", tone.sub) : null,
      words ? small(t, words, tone.danger) : null,
    ].filter(Boolean),
    actions: [
      partPager(t, state, count, "Question"),
      div().flex_1(),
      terminalButton(t, ask, on),
      answers(t, state, ask, on, "dismiss", "Don't answer", () => ({ dismiss: true })),
      answers(t, state, ask, on, "send", count > 1 ? `Send ${given.filter(Boolean).length} of ${count}` : "Send", () => ({ answers: given }), { waits: true, style: "primary", disabled: !ready }),
    ].filter(Boolean),
  });
}

// Trust, an item's question shown in a chat, or what only the terminal can answer.
function plain(t, ask, state, on, note, most) {
  const key = keyOf(ask), words = state.said.get(key), trust = ask.kind === "trust";
  return frame(t, state, {
    title: trust ? ask.question : `${ask.who}: ${ask.title}`,
    note, high: most,
    body: v_flex().id("ask-words").w_full().min_w(0).min_h(0).gap(K.SPACE.xs).overflow_y_scroll().children([
      trust ? prose(t, "Claude Code asks this once for a new folder. It will be able to read, edit and run files in:") : ask.question ? prose(t, ask.question) : null,
      ask.detail ? mono(div().w_full().min_w(0).text_size(K.TEXT.sm).child(ask.detail)) : null,
      ask.how === "terminal" ? small(t, "This one is answered in its terminal.") : null,
      words ? small(t, words, K.tones(t).danger) : null,
    ].filter(Boolean)),
    under: state.busy.has(key) ? [small(t, "Sending your answer…", K.tones(t).sub)] : [],
    actions: [
      div().flex_1(),
      terminalButton(t, ask, on, ask.options.length ? "ghost" : "secondary"),
      ...[...ask.options].reverse().map((o) => answers(t, state, ask, on, o.does, o.label, () => ({ option: o.key }), o.does === "allow" ? { waits: true, style: "primary" } : {})),
    ].filter(Boolean),
  });
}

// The one that was on the card went by itself, while the pointer was on it or something was being
// written for it: nothing else takes its place until the person says.
function goneCard(t, state, on, others) {
  const ask = state.last, key = state.shown, draft = draftOf(state, key);
  state.gone = true;
  // The fields that hold words, or have the keyboard: the very same ones, so typing goes on in them.
  const fields = [...state.words.map((input, n) => [n, input, draft.words[n]]), [MOST_QUESTIONS, state.reply, draft.reply]]
    .filter(([n, , text]) => text.trim() || state.focused === n);
  const written = fields.map(([, , text]) => text.trim()).filter(Boolean).join("\n");
  return frame(t, state, {
    title: `${ask.who}: ${ask.title ?? "a question"}`,
    high: null,
    body: v_flex().w_full().min_w(0).gap(K.SPACE.xs)
      .child(small(t, state.busy.has(key) ? "Sending…" : "That one no longer waits here: it was answered elsewhere, or withdrawn.", K.tones(t).warn))
      .when(fields.length > 0, (x) => x.child(small(t, "Your words were not sent:"))
        .children(fields.map(([n, input]) => K.textField(`ask-gone-${n}`, input, t, { focused: state.focused === n, label: "Your words, not sent" })))),
    under: state.said.get(key) ? [small(t, state.said.get(key), K.tones(t).danger)] : [],
    actions: [
      written ? K.button("ask-copy", "Copy", t, (cx) => cx.write_to_clipboard(written), { size: "sm", icon: "copy" }) : null,
      div().flex_1(),
      terminalButton(t, ask, on),
      K.button("ask-next", others ? "Show what waits now" : "Close", t, (cx) => { state.shown = state.id = null; state.focused = null; cx.notify(); }, { size: "sm" }),
    ].filter(Boolean),
  });
}

/**
 * The docked card for `asks` (asks.js `readAsks`: give the ones of this chat), or null. `on`:
 * { answer(ask, choice, cx) → asks.answer's result (hand it `choice` as it is: `choice.on` names the
 * request the press was for), full(ask) → asks.fullOfAsk, terminal(address) }.
 * `opts.high`: what the card may take (`shares`), except while the whole of a request is open.
 * `opts.scope`: the bot and chat on screen ("slug/chat"), so that another chat's card is never held.
 */
export function askDock(t, asks, state, on, { high, scope } = {}) {
  const list = (asks ?? []).filter((a) => a.kind !== "item");
  state.gone = false;
  const moved = scope !== state.scope;
  state.scope = scope;
  if (moved) state.focused = null;
  if (state.shown && !moved && !state.answered.has(state.shown) && !list.some((a) => keyOf(a) === state.shown)
    && ((state.hovered && list.length) || holds(state))) return goneCard(t, state, on, list.length);
  if (!list.length) { Object.assign(state, { shown: null, view: null, hovered: false, armed: null, arming: null }); return null; }
  // The card stays on the ask it shows when others come or go; else it takes the one in its place.
  const held = list.findIndex((a) => a.id === state.id);
  state.at = held >= 0 ? held : Math.min(state.at, list.length - 1);
  const ask = list[state.at];
  turnTo(state, ask);
  const note = which(t, state, list);
  const here = ask.how === "hook" || ask.how === "opencode"; // answered on the card
  if ((ask.kind === "permission" || ask.kind === "plan") && here) return approval(t, ask, state, on, note, high);
  state.view = null;
  if (ask.kind === "question" && here) return questions(t, ask, state, on, note, high);
  return plain(t, ask, state, on, note, high);
}

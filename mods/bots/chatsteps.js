// A turn's steps as cards: a tool call is one line until it is opened; then its command, diff or
// output is under it. Drawn from cards.js's cards (or the runs `group` makes of them). Each part is a
// row of its own, so that a chat keeps the reader's place by rows; nothing above an opened step moves.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import * as K from "./kit.js";
import { fullOf } from "./cards.js";
import { ic, spinner } from "./ui.js";
import { span } from "./time.js";
import { codeBox, mono, pager, pagesOf, small } from "./chatparts.js";

/**
 * What a view keeps for its steps (make one a chat): which are open, which page, what was read whole,
 * and which stay out of runs: draw `group(cards, state.kept)`.
 */
export const stepState = () => ({ open: new Set(), kept: new Set(), page: new Map(), full: new Map() });

export const DIFF_LINES = 100;
/** How many steps of an opened run are drawn at once: a redraw of the chat costs what is drawn. */
export const RUN_STEPS = 40;
const INDENT = 20;
const ICONS = { read: "file-text", edit: "pencil", write: "square-pen", search: "search", run: "terminal", fetch: "link", web: "search", helper: "users", ask: "circle-help", plan: "list-todo", todos: "list-todo", tool: "plug" };

// Shutting a group shuts what was opened in it: opened again, it is a short list. A card opened while
// it stands by itself keeps its place when later steps end.
// `state.changed(cx)`: something was opened, shut or paged by a press, so the view's height changes
// under its reader.
const toggle = (state, card, inRun) => (cx) => {
  if (!state.open.delete(card.id)) { state.open.add(card.id); if (card.kind !== "run" && !inRun) state.kept.add(card.id); }
  else for (const c of card.cards ?? []) state.open.delete(c.id);
  state.changed?.(cx);
  cx.notify();
};
const goPage = (state, key) => (page, cx) => { state.page.set(key, page); state.changed?.(cx); cx.notify(); };

/**
 * Reads the whole input and output of a step from the session file into the state, for `stepRows`'
 * `load`: `load: (card, cx) => loadFull(state, path, card, cx)`.
 */
export function loadFull(state, path, card, cx) {
  if (state.full.get(card.id)?.loading) return;
  state.full.set(card.id, { loading: true });
  cx.notify();
  cx.spawn(async (cx) => {
    let got = null;
    try { got = await fullOf(path, card); } catch {}
    state.full.set(card.id, got ?? { error: "It couldn't be read from the session." });
    cx.notify();
  });
}

// What the header says beside the words: what a change changed, and what the words don't tell of how
// a step ended (they start "Failed", "Not allowed" or "Stopped" themselves; the icon is inked too).
function marks(t, card) {
  const tone = K.tones(t), out = [];
  const word = (text, color) => div().flex_none().text_size(K.TEXT.xs).text_color(color).child(text);
  const counts = card.kind === "run" ? card : card.diff;
  if (counts?.added) out.push(word(`+${counts.added}`, tone.sub));
  if (counts?.removed) out.push(word(`−${counts.removed}`, tone.sub));
  if (card.status === "failed" && card.timedOut) out.push(word("Timed out", tone.danger));
  else if (card.status === "failed" && card.exit != null) out.push(word(`exit ${card.exit}`, tone.danger));
  else if (card.status === "running" && card.background) out.push(word("In the background", tone.sub));
  return out;
}
const took = (card) => (card.kind !== "run" && card.doneAt && card.at && card.doneAt - card.at >= 1000 ? span(card.doneAt - card.at) : undefined);

// ---- what an opened step shows ----

// A long text, a page at a time.
function paged(id, key, text, t, state, ink) {
  const pages = pagesOf(text), at = Math.min(state.page.get(key) ?? 0, pages.length - 1);
  return [codeBox(id, pages[at], t, { ink }), pager(`${id}-pages`, at, pages.length, t, goPage(state, key))].filter(Boolean);
}

// A thought or a plan is words, not code: a page at a time, in the chat's own type.
function prose(id, key, text, t, state, ink) {
  const pages = pagesOf(text, { chars: 4000 }), at = Math.min(state.page.get(key) ?? 0, pages.length - 1);
  return [v_flex().id(id).w_full().min_w(0).flex_none().gap(K.SPACE.hair).pl(K.SPACE.sm).border_l_2().border_color(t.border).text_size(K.TEXT.sm).text_color(ink)
    .children(pages[at].split("\n").map((line) => div().w_full().min_w(0).child(line || " "))), pager(`${id}-pages`, at, pages.length, t, goPage(state, key))].filter(Boolean);
}

// A tool's input as "name: value" lines when it is a flat object, as it is otherwise.
function inputText(input) {
  try {
    const o = JSON.parse(input);
    if (o && typeof o === "object" && !Array.isArray(o)) return Object.entries(o).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n");
  } catch {}
  return input;
}

// The output, cut in the card: the rest is read from the session when asked for.
function output(card, t, state, load) {
  const tone = K.tones(t), full = state.full.get(card.id), id = `out-${card.id}`;
  const whole = full && !full.loading && !full.error && typeof full.output === "string" ? full.output : null;
  const text = whole ?? card.output;
  if (card.status === "running") return [small(t, "Still running.")];
  if (!text) return [small(t, "No output.")];
  const out = [small(t, "Output"), ...paged(id, `${card.id}:out`, text, t, state, card.status === "failed" ? tone.danger : tone.ink)];
  if (full?.error) out.push(small(t, full.error, tone.danger));
  if (card.cut && whole == null && load) out.push(h_flex().w_full().child(K.button(`${id}-all`, `Show all of it (${card.outputSize.toLocaleString("en-US")} characters)`, t, (cx) => load(card, cx),
    { size: "sm", loading: Boolean(full?.loading) })));
  if (full?.cut) out.push(small(t, "The rest is too large to show here: it is in the terminal.", tone.warn));
  return out;
}

// One file's change: its lines, washed by what they are (the sign says it too).
function diffFile(card, file, n, t, state) {
  const tone = K.tones(t), key = `${card.id}:diff:${n}`;
  const lines = file.hunks.flatMap((h, i) => (i ? ["⋯", ...h.lines] : h.lines));
  const count = Math.max(1, Math.ceil(lines.length / DIFF_LINES)), at = Math.min(state.page.get(key) ?? 0, count - 1);
  const wash = { "+": `${t.ansi2 ?? "#2da44e"}26`, "-": `${t.ansi1 ?? "#cf222e"}26` };
  const head = `${file.path}  +${file.added} −${file.removed}${file.created ? "  (new file)" : file.deleted ? "  (deleted)" : ""}`;
  return [
    small(t, head),
    lines.length ? mono(v_flex().id(`diff-${card.id}-${n}`).w_full().min_w(0).flex_none().py(K.SPACE.xs).rounded(K.RADIUS.md).bg(t.raised).text_size(K.TEXT.sm).text_color(tone.ink))
      .children(lines.slice(at * DIFF_LINES, (at + 1) * DIFF_LINES).map((line) => div().w_full().min_w(0).px(K.SPACE.sm)
        .when(Boolean(wash[line[0]]), (x) => x.bg(wash[line[0]])).child(line || " "))) : null,
    pager(`diff-${card.id}-${n}-pages`, at, count, t, goPage(state, key)),
    file.truncated ? small(t, "Only the first lines of this change are kept here.", tone.warn) : null,
  ].filter(Boolean);
}
const diff = (card, t, state) => [
  ...(card.diff?.files ?? []).flatMap((file, n) => diffFile(card, file, n, t, state)),
  ...(card.diff?.more ? [small(t, `${card.diff.more} more files changed.`)] : []),
];

const words = (t, text) => div().w_full().min_w(0).text_size(K.TEXT.sm).text_color(K.tones(t).ink).child(text);
const TODO = { completed: "check", in_progress: "play", pending: "circle" };

// The parts under an opened step's header, in order.
function details(card, t, state, load) {
  const tone = K.tones(t);
  switch (card.kind) {
    case "command": return [...paged(`cmd-${card.id}`, `${card.id}:cmd`, card.command, t, state), ...output(card, t, state, load), ...diff(card, t, state)];
    case "diff": return card.status === "failed" || card.status === "denied" ? output(card, t, state, load) : card.status === "running" ? [...diff(card, t, state), small(t, "Still running.")] : diff(card, t, state);
    case "task": return [small(t, ["Asked of the helper", card.tools != null ? `${card.tools} tool calls` : "", card.summary ?? ""].filter(Boolean).join(" · ")),
      ...paged(`task-${card.id}`, `${card.id}:task`, card.prompt, t, state), ...(card.background ? [] : output(card, t, state, load))];
    case "ask": return (card.questions ?? []).flatMap((q) => [words(t, q.question), small(t, card.answers?.[q.question] ?? (card.status === "running" ? "Not answered yet." : "No answer."))]);
    case "plan": return prose(`plan-${card.id}`, `${card.id}:plan`, card.plan, t, state, tone.ink);
    case "todos": return (card.todos ?? []).map((todo) => h_flex().w_full().min_w(0).gap(K.SPACE.sm).items_center()
      .child(ic(TODO[todo.status] ?? "circle", K.ICON.sm, todo.status === "in_progress" ? tone.accent : tone.sub))
      .child(div().flex_1().min_w(0).text_size(K.TEXT.sm).text_color(todo.status === "completed" ? tone.sub : tone.ink).child(todo.text)));
    case "thinking": return prose(`think-${card.id}`, `${card.id}:think`, card.text, t, state, tone.sub);
    default: return [...(card.input && card.input !== "{}" ? paged(`in-${card.id}`, `${card.id}:in`, inputText(card.input), t, state) : []), ...output(card, t, state, load)];
  }
}

// ---- rows ----

const under = (indent, el) => v_flex().w_full().min_w(0).flex_none().pl(indent).py(K.SPACE.hair).child(el);

function header(card, t, state, indent, inRun) {
  const open = state.open.has(card.id);
  if (card.kind === "thinking") return K.stepRow(`step-${card.id}`, t, { text: card.took >= 1000 ? `Thought for ${span(card.took)}` : "Thought", icon: "lightbulb", open, indent, onPress: toggle(state, card, inRun) });
  const running = card.status === "running", icon = card.kind === "run" ? "check-check" : ICONS[card.group] ?? "plug";
  const ink = card.status === "failed" ? K.tones(t).danger : card.status === "denied" || card.status === "stopped" ? K.tones(t).warn : null;
  return K.stepRow(`step-${card.id}`, t, {
    text: card.label, say: `${card.label}${card.status === "failed" ? ", failed" : running ? ", running" : ""}, ${open ? "open" : "closed"}`,
    ...(running ? { leading: spinner(K.ICON.sm, t.working) } : ink ? { leading: ic(icon, K.ICON.sm, ink) } : { icon }),
    after: marks(t, card), meta: took(card), open, indent, onPress: toggle(state, card, inRun),
  });
}

/**
 * The rows of one card. `opts`: { indent (px), load(card, cx) reads the whole of a cut output:
 * `loadFull` }. A card: a step, "thinking", "error", "compact", or a run of finished steps.
 */
export function stepRows(t, card, state, { indent = INDENT, load, inRun = false } = {}) {
  const tone = K.tones(t);
  if (card.kind === "error") return [under(indent, K.note(`err-${card.id}`, t, { icon: "info", title: "Something went wrong", body: card.text, tone: "danger" }))];
  if (card.kind === "compact") {
    const size = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`);
    return [under(indent, small(t, `Conversation compacted${card.preTokens && card.postTokens ? ` (${size(card.preTokens)} → ${size(card.postTokens)} tokens)` : ""}`, tone.sub))];
  }
  const rows = [header(card, t, state, indent, inRun)];
  if (!state.open.has(card.id)) return rows;
  if (card.kind === "run") {
    const key = `${card.id}:steps`, count = Math.max(1, Math.ceil(card.cards.length / RUN_STEPS)), at = Math.min(state.page.get(key) ?? 0, count - 1);
    const turn = pager(`steps-${card.id}`, at, count, t, goPage(state, key), "Steps");
    return rows.concat(card.cards.slice(at * RUN_STEPS, (at + 1) * RUN_STEPS).flatMap((c) => stepRows(t, c, state, { indent: indent + INDENT, load, inRun: true })), turn ? [under(indent + INDENT, turn)] : []);
  }
  return rows.concat(details(card, t, state, load).map((el) => under(indent + INDENT, el)));
}

export const stepIcons = ICONS;

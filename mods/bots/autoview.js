// A bot's automations: the list, and the editor of one (schedule.js), drawn from plain data.
// docs/DESIGN.md says which kit component each part uses.
//
// The editor changes only its own form; `on` does the rest. "Run now" runs what is saved, so it
// waits while the form holds changes, and after a press until that run is seen or refused. Leaving
// with changes asks first, and what is typed is also kept as it is typed (unsaved.js), because a
// screen can go without asking. A delete is written down at the press and can be undone (undo.js).

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, TextareaState } from "gpui-base";
import { settings } from "herdr";
import * as K from "./kit.js";
import { ic } from "./ui.js";
import { past, span } from "./time.js";
import * as C from "./schedule.js";
import { kept, keepWords } from "./unsaved.js";
import { undoState, undoLines, deleteNow, stamp } from "./undo.js";

const REPEAT = [["daily", "Every day"], ["weekdays", "Monday to Friday"], ["weekly", "Some days of the week"], ["monthly", "Every month"],
  ["hours", "Every few hours"], ["minutes", "Every few minutes"], ["once", "Once"], ["custom", "A cron line"]];
const DAYS = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]];
const OUTCOME = { running: ["spinner", "Running"], finished: ["check", "Finished"], failed: ["circle-slash", "Failed"], skipped: ["circle-dashed", "Skipped"], started: ["send", "Sent to the Home Chat"] };
const ESCAPE = "bots-auto::escape", RUNS = 10;
// The head, the foot and the button above the list.
const CHROME = 160;
let bound = false;

// The one-line fields of the form: [name in the view, where it goes in the form].
const FIELDS = [["name", null, "Name"], ["every", "every", "30"], ["minute", "minute", "0"], ["time", "time", "9:00 AM"], ["date", "date", "2027-01-31"], ["day", "day", "1"], ["cron", "cron", "30 9 * * 1-5"]];

export function autoState(cx, { focus } = {}) {
  if (!bound) { bound = true; cx.bind_keys(["BotsAuto", "BotsAuto > Input"].map((context) => ({ keystroke: "escape", action: ESCAPE, context }))); }
  const prompt = TextareaState.new({ placeholder: "What should the bot do each time?", value: "" });
  prompt.set_auto_grow(3, 8);
  const state = { prompt, form: null, before: "", tried: false, advanced: false, leave: null, busy: "", error: "", open: null, shown: RUNS, focused: "",
    hidden: new Set(), undo: undoState(), sent: new Map(), bot: "", tall: 0, root: cx.focus_handle(), dialog: K.dialogState(cx, { focus }), menu: K.menuState(cx), ahead: null };
  const follow = (name, field) => {
    field.on("focus", (_e, cx) => { state.focused = name; cx.notify(); });
    field.on("blur", (_e, cx) => { if (state.focused === name) state.focused = ""; cx.notify(); });
  };
  for (const [name, into, placeholder] of FIELDS) {
    const field = InputState.new({ placeholder, value: "" });
    state[name] = field;
    follow(name, field);
    field.on("change", (_e, cx) => {
      const form = state.form, value = field.value();
      if (!form) return;
      if (!into) { if (value === form.name) return; form.name = value; }
      // The cron line shows what the other fields make; typing in it makes it the schedule.
      else if (into === "cron") {
        if (value === (C.cronOf(form.when) ?? "")) return;
        form.when = { ...form.when, kind: "custom", cron: value };
      } else { if (value === String(form.when[into] ?? "") || (into === "time" && C.sameTime(value, form.when.time))) return; form.when = { ...form.when, [into]: value }; sync(state); }
      state.error = "";
      edited(state, cx);
    });
  }
  follow("prompt", prompt);
  prompt.on("change", (_e, cx) => { if (!state.form || prompt.value() === state.form.prompt) return; state.form.prompt = prompt.value(); state.error = ""; edited(state, cx); });
  return state;
}

// What is typed and not saved, kept for each automation of each bot ("" is the new one).
const draftId = (state, file) => `auto:${state.bot}:${file}`;
const drop = (state, file) => keepWords(draftId(state, file), null);
const stored = (state, file) => kept(draftId(state, file), state.born);
function edited(state, cx) {
  if (state.form) keepWords(draftId(state, state.form.file), unsaved(state) ? { form: state.form, before: state.before } : null, cx, state.born);
  cx.notify();
}
// A run of this automation; records from before files were noted say only its name.
const isRunOf = (run, auto) => (run.file ? run.file === auto.file : run.name === auto.name);

// The cron field follows the form, unless the cron line is what is being written.
function sync(state) {
  const w = state.form.when;
  const line = w.kind === "custom" ? w.cron : C.cronOf(w) ?? "";
  if (state.cron.value() !== line) state.cron.set_value(line);
}

/** Opens the editor on an automation as runs.js lists it, or on a new one (`auto` null), with what was typed and not saved. */
export function autoEdit(state, auto, cx) {
  const saved = auto ? C.formOf(auto) : C.blank(), typed = stored(state, saved.file);
  const form = typed?.form ?? saved;
  Object.assign(state, { form, before: typed?.before ?? JSON.stringify(saved), tried: false, advanced: form.when.kind === "custom", leave: null, error: "", open: null, shown: RUNS, ahead: null, tall: 0 });
  state.name.set_value(form.name);
  state.prompt.set_value(form.prompt);
  for (const [name, into] of FIELDS) if (into && into !== "cron") state[name].set_value(into === "time" ? C.typed(form.when.time ?? "") : String(form.when[into] ?? ""));
  sync(state);
  state.dialog.scroll.scroll_to_item(0);
  // A new one begins with its name: typing right after the press must not be lost.
  if (!auto) state.name.focus();
  else keep(state);
  cx.notify();
}

/** Does the form hold something that isn't saved? */
export const unsaved = (state) => Boolean(state.form) && JSON.stringify(state.form) !== state.before;

// Back to the list, or out: `then(cx)`. With changes it asks first.
function leaving(state, then, cx) {
  if (unsaved(state) && !state.leave) state.leave = then;
  else { state.leave = null; then(cx); }
  cx.notify();
}
const toList = (state) => () => { state.form = null; state.dialog.scroll.scroll_to_item(0); keep(state); };

// What was pressed is gone: the keyboard stays in the dialog, so Esc and Tab are still heard.
const keep = (state) => state.dialog.start.focus();

// One thing at a time; what went wrong is said in the editor.
function act(state, name, work, cx, done) {
  if (state.busy) return;
  state.busy = name;
  state.error = "";
  cx.notify();
  cx.spawn(async (cx) => {
    try { await work(cx); done?.(cx); }
    catch (e) { state.error = String(e?.message ?? e); }
    state.busy = "";
    cx.notify();
  });
}

// What the two forms say apart from on or off, which is applied by itself.
const said = (form) => { const { enabled: _on, ...rest } = form; return JSON.stringify(rest); };

/** Saves the form, or says what is wrong with it. */
export function autoSave(state, data, on, cx) {
  const form = state.form;
  if (!form || state.busy) return;
  const wrong = C.check(form, { now: data.now ?? Date.now() }).errors[0];
  if (wrong) { state.tried = true; state.error = wrong.text; cx.notify(); return; }
  // The bot may have rewritten the file meanwhile: said once, and the next press goes over it.
  const now = (data.autos ?? []).find((a) => a.file === form.file);
  if (now && said(C.formOf(now)) !== said(JSON.parse(state.before))) {
    state.before = JSON.stringify(C.formOf(now));
    state.error = "This automation was changed while you had it open. Save again to write yours over it.";
    edited(state, cx);
    return;
  }
  act(state, "save", async (cx) => { await state.switching?.done; await on.save({ ...form, when: { ...form.when } }, cx); }, cx, () => {
    // Another one may be open by now.
    if (state.form === form || state.form?.file !== form.file) drop(state, form.file);
    if (state.form === form) toList(state)();
  });
}

function pause(state, auto, enabled, on, cx) {
  keep(state); // the switch's id holds its state: the one that was pressed is replaced
  // Until it is read again the switch shows what was pressed; a Save waits for the write.
  let written;
  const switching = (state.switching = { from: auto, enabled, done: new Promise((done) => { written = done; }) });
  cx.spawn(async (cx) => {
    try { await on.pause(auto, enabled, cx); }
    catch (e) { if (state.switching === switching) state.switching = null; state.error = String(e?.message ?? e); cx.notify(); return; }
    finally { written(); switching.written = true; }
    // The open form and the kept one keep step, so that this is no unsaved change.
    const step = (before) => JSON.stringify({ ...JSON.parse(before), enabled });
    const typed = stored(state, auto.file);
    if (typed) keepWords(draftId(state, auto.file), { form: { ...typed.form, enabled }, before: step(typed.before) }, null, state.born);
    if (state.form?.file === auto.file) { state.form.enabled = enabled; state.before = step(state.before); }
    cx.notify();
  });
}

// What was typed into a deleted one waits beside it, and comes back with Undo (Home's Delete too).
const wordsOf = (bot, file) => `auto:${bot}:${file}`;
export function parkWords(bot, file, at, born) {
  keepWords(wordsOf(bot, `${file}@${at}`), kept(wordsOf(bot, file), born), null, born);
  keepWords(wordsOf(bot, file), null);
}
export function unparkWords(bot, key, at, file, born) {
  const typed = kept(wordsOf(bot, `${key}@${at}`), born);
  // It can come back under another name (one made since has the old one): the words are its, there.
  if (typed && !kept(wordsOf(bot, file), born)) keepWords(wordsOf(bot, file), { form: { ...typed.form, file }, before: JSON.stringify({ ...JSON.parse(typed.before), file }) }, null, born);
  keepWords(wordsOf(bot, `${key}@${at}`), null);
}
// `on.restore` answers with the file's name now (trash.restoreAutomation).
const restore = (state, entry, on, cx) => Promise.resolve(on.restore(entry, cx)).then((file) => unparkWords(state.bot, entry.key, entry.at, file || entry.key, state.born));

function remove(state, auto, on, cx) {
  const at = stamp();
  state.form = null;
  parkWords(state.bot, auto.file, at, state.born);
  keep(state);
  deleteNow(state.undo, state.hidden, { key: auto.file, at, name: auto.name }, () => on.remove(auto, at, cx), cx, (text) => { state.error = text; unparkWords(state.bot, auto.file, at, auto.file, state.born); });
  cx.notify();
}

function run(state, auto, on, cx) {
  if (state.busy || state.sent.has(auto.file)) return;
  state.sent.set(auto.file, Date.now());
  keep(state); // the button is off until the run shows
  act(state, "run", async (cx) => {
    try { await on.run(auto, cx); }
    catch (e) { state.sent.delete(auto.file); throw e; }
  }, cx);
}

const sub = (t, text, ink) => div().w_full().min_w(0).text_size(K.TEXT.xs).text_color(ink ?? K.tones(t).sub).child(text);
const whenOfAuto = (auto) => C.formOf(auto).when;

// The next run of a saved automation, for its row.
function nextOf(auto, now) {
  if (!auto.enabled) return "Paused";
  if (!auto.valid) return "Its schedule can't be read";
  const first = C.preview({ ...C.blank(), when: whenOfAuto(auto) }, now, 1)[0];
  return first ? `next ${first.text}` : "no run to come";
}

function listScreen(t, state, data, on) {
  const tone = K.tones(t), now = data.now ?? Date.now();
  const autos = (data.autos ?? []).filter((a) => !state.hidden.has(a.file));
  const body = [];
  if (data.paused) body.push(sub(t, `${data.name ?? "The bot"} is paused: scheduled runs are skipped until you resume it.`, tone.warn));
  if (state.error) body.push(K.errorBanner("auto-failed", t, state.error, { dismiss: (cx) => { state.error = ""; cx.notify(); } }));
  const fresh = stored(state, "");
  if (fresh) body.push(K.listRow("auto-draft", t, { leading: ic("pencil", K.ICON.md, tone.sub), title: fresh.form.name.trim() || "New automation", sub: "Not saved yet", onPress: (cx) => autoEdit(state, null, cx) }));
  if (data.autos == null) body.push(data.error ? K.errorState("auto-unread", t, data.error, on.retry) : K.loadingState(t, { rows: 3, height: K.HEIGHT.row2 }));
  else if (!autos.length) body.push(K.emptyState(t, { id: "auto-none", icon: "calendar-clock", title: "No automations yet", body: "The bot can do something on its own: every morning, every Friday, once on a day you pick." }));
  else body.push(autos.map((a) => K.listRow(`auto-row-${a.file}`, t, {
    leading: ic(a.atText ? "clock" : "calendar-clock", K.ICON.md, tone.sub),
    title: a.name, muted: !a.enabled,
    // One time only: the summary already says when.
    sub: [stored(state, a.file) ? "Unsaved changes" : "", C.summary(whenOfAuto(a)) || a.cron || a.atText, a.atText && a.valid ? (a.enabled ? "" : "Paused") : nextOf(a, now)].filter(Boolean).join(" · "),
    trailing: K.toggle(`auto-on-${a.file}-${a.enabled}`, a.enabled, `Run “${a.name}” on schedule`, t, (next, cx) => pause(state, a, next, on, cx)),
    onPress: (cx) => autoEdit(state, a, cx),
  })));
  // As high as its rows, at least three of them.
  const fit = K.bodyRoom(CHROME), floor = 3 * (K.HEIGHT.row2 + K.SPACE.hair);
  return K.dialogFrame("auto", t, {
    fit, floor,
    state: state.dialog, title: data.name ? `${data.name}'s automations` : "Automations", body,
    top: K.button("auto-new", "New automation", t, (cx) => autoEdit(state, null, cx), { kind: "primary", size: "sm", icon: "plus" }),
    lead: undoLines("auto", t, state.undo, data.deleted, { restore: (entry, cx) => restore(state, entry, on, cx), failed: (text) => { state.error = text; }, keep: () => keep(state) }),
    onClose: (cx) => on.close(cx), onEscape: (cx) => back(state, on, cx),
  });
}

// The next five runs, made again only when the schedule changed.
function ahead(state, now) {
  const key = `${JSON.stringify(state.form.when)}@${Math.floor(now / 60000)}`;
  if (state.ahead?.key !== key) state.ahead = { key, rows: C.preview(state.form, now, 5) };
  return state.ahead.rows;
}

function textInput(t, state, name, caption, wrong, opts = {}) {
  return K.field(t, caption, K.textField(`auto-${name}`, state[name], t, { focused: state.focused === name, label: caption, error: wrong, ...opts }));
}

// The fields of "when", for the kind that is picked.
function whenFields(t, state, errors) {
  const w = state.form.when;
  const narrow = (el) => div().w(160).flex_none().child(el);
  const pair = (...fields) => h_flex().w_full().flex_wrap().items_start().gap(K.SPACE.md).children(fields.map(narrow));
  const at = () => textInput(t, state, "time", "Time", errors.time);
  if (w.kind === "minutes") return [pair(textInput(t, state, "every", "Every … minutes", errors.every))];
  if (w.kind === "hours") return [pair(textInput(t, state, "every", "Every … hours", errors.every), textInput(t, state, "minute", "At minute", errors.minute))];
  if (w.kind === "daily" || w.kind === "weekdays") return [pair(at())];
  if (w.kind === "monthly") return [pair(textInput(t, state, "day", "Day of month", errors.day), at())];
  if (w.kind === "once") return [pair(textInput(t, state, "date", "Date", errors.date), at())];
  if (w.kind === "custom") return [];
  const days = new Set((w.days ?? []).map(Number));
  return [K.field(t, "Days",
    h_flex().w_full().flex_wrap().gap(K.SPACE.md).children(DAYS.map(([n, label]) => h_flex().flex_none().items_center().gap(K.SPACE.xs)
      .child(K.checkbox(`auto-day-${n}`, days.has(n), label, t, (next, cx) => {
        if (next) days.add(n); else days.delete(n);
        state.form.when = { ...w, days: [...days].sort((a, b) => a - b) };
        sync(state);
        state.error = "";
        edited(state, cx);
      }))
      .child(div().text_size(K.TEXT.sm).child(label)))),
    errors.days ? sub(t, errors.days, K.tones(t).danger) : div()), pair(at())];
}

function runRows(t, state, data, on) {
  const tone = K.tones(t), mine = { file: state.form.file, name: JSON.parse(state.before).name };
  const runs = (data.runs ?? []).filter((r) => isRunOf(r, mine));
  if (!state.form.file) return [];
  const head = K.sectionHeader("auto-history", "History", t, { count: data.runs == null ? undefined : runs.length });
  if (data.runs == null) return [head, K.loadingState(t, { rows: 2, height: K.HEIGHT.row, id: "auto-runs-loading" })];
  if (!runs.length) return [head, sub(t, "It hasn't run yet.")];
  const rows = [head];
  for (const run of runs.slice(0, state.shown)) {
    const key = `${run.at}-${run.outcome}`, open = state.open === key, [icon, word] = OUTCOME[run.outcome] ?? OUTCOME.failed;
    // A skipped run has nothing to open: why it was skipped is said under it.
    if (run.outcome === "skipped") {
      rows.push(K.listRow(`auto-run-${key}`, t, { dense: true, leading: ic(icon, K.ICON.sm, tone.sub), title: `${past(run.at, data.now ?? Date.now())} · ${word}` }),
        div().w_full().min_w(0).flex_none().pl(K.SPACE.xl).text_size(K.TEXT.sm).text_color(tone.sub).child(run.text || "No reason was written down."));
      continue;
    }
    rows.push(K.listRow(`auto-run-${key}`, t, {
      dense: true, hug: true,
      leading: ic(icon, K.ICON.sm, run.outcome === "failed" ? tone.danger : run.outcome === "finished" ? tone.ok : tone.sub),
      title: `${past(run.at, data.now ?? Date.now())} · ${word}`,
      accessory: ic(open ? "chevron-down" : "chevron-right", K.ICON.sm, tone.faint),
      meta: run.took != null ? span(run.took) : "",
      onPress: (cx) => { state.open = open ? null : key; cx.notify(); },
    }));
    if (!open) continue;
    rows.push(v_flex().w_full().min_w(0).flex_none().gap(K.SPACE.xs).pl(K.SPACE.xl)
      .child(div().w_full().min_w(0).text_size(K.TEXT.sm).text_color(run.outcome === "failed" ? tone.danger : tone.ink)
        .children(String(run.text || (run.outcome === "running" ? "Still at it." : "It left no words.")).slice(0, 2000).split("\n").map((line) => div().w_full().min_w(0).child(line || " "))))
      .when(Boolean(run.session || run.chat), (x) => x.child(h_flex().child(K.button(`auto-open-${key}`, "Open the chat", t, (cx) => on.open(run, cx), { size: "sm", icon: "message-square" })))));
  }
  if (runs.length > state.shown) rows.push(K.button("auto-more-runs", `Show older (${runs.length - state.shown})`, t, (cx) => { state.shown += RUNS; if (runs.length <= state.shown) keep(state); cx.notify(); }, { kind: "ghost", size: "sm" }));
  return rows;
}

function editorScreen(t, state, data, on) {
  const tone = K.tones(t), now = data.now ?? Date.now(), form = state.form, w = form.when;
  const saved = (data.autos ?? []).find((a) => a.file === form.file) ?? null;
  const checked = C.check(form, { now, paused: data.paused });
  const errors = {};
  // The schedule's fields say so at once; the name and the words once Save has been tried.
  for (const e of checked.errors) if (state.tried || (e.field !== "name" && e.field !== "prompt")) errors[e.field] ??= e.text;
  const changed = unsaved(state);
  const running = Boolean(saved) && (data.runs ?? []).some((r) => r.outcome === "running" && isRunOf(r, saved));
  // A press of Run now is over once its run is in the record (or after a minute, should none ever be).
  const pressed = saved ? state.sent.get(saved.file) : undefined;
  if (pressed && ((data.runs ?? []).some((r) => r.outcome !== "skipped" && r.at >= pressed && isRunOf(r, saved)) || Date.now() - pressed > 60000)) state.sent.delete(saved.file);
  const starting = Boolean(saved) && state.sent.has(saved.file);
  const runs = ahead(state, now);

  const body = [];
  if (form.file && data.autos && !saved) body.push(sub(t, "This automation is no longer there. Save writes it again.", tone.warn));
  body.push(textInput(t, state, "name", "Name", errors.name));
  body.push(K.field(t, "What to do", K.textField("auto-prompt", state.prompt, t, { area: true, focused: state.focused === "prompt", label: "What to do", error: errors.prompt })));
  body.push(K.field(t, "Repeats", K.dropdown("auto-kind", REPEAT, w.kind, t, (kind, cx) => {
    const cron = kind === "custom" ? (C.cronOf(w) ?? w.cron) || "0 9 * * *" : w.cron;
    // Minutes and hours share one number: one that the new kind refuses gets its usual value.
    const most = kind === "hours" ? 23 : kind === "minutes" ? 59 : 0;
    const every = most && !(Number(w.every) >= 1 && Number(w.every) <= most) ? (kind === "hours" ? 2 : 30) : w.every;
    state.form.when = { ...w, kind, cron, every, days: w.days?.length ? w.days : [1] };
    if (every !== w.every) state.every.set_value(String(every));
    if (kind === "once" && !w.date) {
      const d = new Date(now + 86400000);
      state.form.when.date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      state.date.set_value(state.form.when.date);
    }
    if (kind === "custom") state.advanced = true;
    sync(state);
    state.error = "";
    state.tall = 0;
    edited(state, cx);
  }, { menu: state.menu, label: "Repeats" })));
  const when = whenFields(t, state, errors);
  // Typing a cron line takes the fields above it away: their room stays, so the line doesn't move.
  if (when.length || state.tall) body.push(v_flex().id("auto-when").w_full().min_w(0).flex_none().gap(K.SPACE.md).when(w.kind === "custom", (x) => x.min_h(state.tall))
    // (A size comes in window px.)
    .on_size_change((size) => { if (state.form?.when.kind !== "custom") state.tall = Math.round(size.height / (settings().zoom || 1)); })
    .children(when));
  body.push(K.sectionHeader("auto-advanced", "Advanced", t, { open: state.advanced, onToggle: (cx) => { state.advanced = !state.advanced; cx.notify(); } }));
  if (state.advanced) {
    body.push(textInput(t, state, "cron", "Cron line: minute, hour, day of month, month, day of week", errors.cron));
    body.push(K.field(t, "Runs in", K.segmented("auto-runs-in", [["new", "A chat of its own"], ["home", "The Home Chat"]], form.runsIn, t, (v, cx) => { state.form.runsIn = v; edited(state, cx); }, { label: "Runs in" })));
    if (form.runsIn === "new") body.push(h_flex().w_full().min_w(0).items_center().gap(K.SPACE.sm)
      .child(K.checkbox("auto-react", form.react, "Send the result to the Home Chat", t, (v, cx) => { state.form.react = v; edited(state, cx); }))
      .child(div().flex_1().min_w(0).text_size(K.TEXT.sm).child("Send the result to the Home Chat, for the bot to answer")));
  }
  // Five lines of a fixed height, so that typing a time moves nothing below them.
  body.push(K.field(t, w.kind === "once" ? "Runs" : "Next 5 runs",
    v_flex().id("auto-ahead").w_full().min_w(0).flex_none().gap(K.SPACE.hair).min_h(w.kind === "once" ? 18 : 98)
      .children(runs.length ? runs.map((r) => div().w_full().min_w(0).text_size(K.TEXT.sm).child(r.note ? `${r.text}. ${r.note}` : r.text))
        : [sub(t, checked.errors.length ? "Shown once the schedule is right." : "No run to come.")])));
  body.push(...checked.warnings.map((x) => sub(t, x.text, tone.warn)));
  body.push(...runRows(t, state, data, on));

  // On or off is as the file is, whoever set it last; a new one's is the form's.
  const s = state.switching;
  if (s?.written && saved !== s.from) state.switching = null; // read again since
  const enabled = !saved ? form.enabled : state.switching?.from.file === saved.file ? state.switching.enabled : saved.enabled;
  const toggle = h_flex().flex_none().items_center().gap(K.SPACE.xs)
    .child(div().text_size(K.TEXT.xs).text_color(tone.sub).child(enabled ? "On" : "Paused"))
    .child(K.toggle(`auto-enabled-${form.file}-${enabled}`, enabled, "Run on schedule", t, (next, cx) => {
      if (saved) return pause(state, saved, next, on, cx);
      state.form.enabled = next;
      edited(state, cx);
    }));

  const out = (cx) => on.close(cx);
  const actions = state.leave
    ? [K.button("auto-stay", "Keep editing", t, (cx) => { state.leave = null; keep(state); cx.notify(); }),
      K.button("auto-discard", "Discard changes", t, (cx) => { const then = state.leave; state.leave = null; drop(state, state.form.file); state.before = JSON.stringify(state.form); then(cx); cx.notify(); }, { kind: "destroy" })]
    : [
      saved ? K.button(`auto-delete-${saved.file}`, "Delete", t, (cx) => remove(state, saved, on, cx), { kind: "danger" }) : null,
      saved ? K.button(`auto-now-${saved.file}-${changed}`, running ? "Running…" : starting ? "Starting…" : "Run now", t, (cx) => run(state, saved, on, cx),
        { icon: "play", disabled: changed || running || starting || Boolean(state.busy), loading: state.busy === "run", tip: changed ? "Save the changes first" : undefined }) : null,
      K.button("auto-save", "Save", t, (cx) => autoSave(state, data, on, cx), { kind: "primary", disabled: (!changed && Boolean(form.file)) || Boolean(state.busy), loading: state.busy === "save" }),
    ].filter(Boolean);

  // What Save, Run now or Delete refused is said beside them: the body may be scrolled anywhere, and a
  // line added at its top would move every field under the pointer.
  const failed = state.error && !state.leave ? div().w_full().min_w(0).text_size(K.TEXT.sm).text_color(tone.danger).child(state.error) : null;
  // A form holds all the room, so that nothing moves as it is filled in or its runs are read.
  const fit = K.bodyRoom(CHROME), floor = fit;
  return K.dialogFrame("auto", t, {
    fit, floor,
    hint: failed,
    state: state.dialog, title: form.name.trim() || "New automation", tools: [toggle], body, actions,
    lead: state.leave ? div().text_size(K.TEXT.sm).child("Leave without saving?")
      : K.button("auto-back", "All automations", t, (cx) => leaving(state, toList(state), cx), { kind: "ghost", icon: "chevron-left" }),
    onClose: (cx) => leaving(state, out, cx), onEscape: (cx) => back(state, on, cx),
  });
}

/**
 * The automations of a bot. `data`: { slug, name, paused, autos (runs.listAutomations; null while read),
 * runs (schedule.history; null while read), error, now,
 * deleted (trash.deletedAutomations) }. `on`: { save(form, cx) (schedule.save),
 * run(auto, cx), pause(auto, enabled, cx), remove(auto, at, cx) (trash.deleteAutomation, then data read
 * again), restore({ key, at }, cx), open(run, cx), close(cx), retry(cx) };
 * save, run, pause, remove and restore throw what went wrong. `View.close(cx)`
 * awaits undo.written(state.undo) and
 * calls unsaved.flush(). It fills an overlay of about 560 × 620.
 */
// Esc leaves one step at a time, and asks before it drops what was typed.
function back(state, on, cx) {
  if (state.menu.open) state.menu.open = false;
  else if (state.leave) state.leave = null;
  else if (state.form) return leaving(state, toList(state), cx);
  else return on.close(cx);
  cx.notify();
}

export function autoView(t, state, data, on) {
  state.bot = data.slug ?? data.name ?? "";
  state.born = data.born ?? state.born;
  const screen = state.form ? editorScreen(t, state, data, on) : listScreen(t, state, data, on);
  return v_flex().id("auto-view").w_full().min_h(0).max_h_full().key_context("BotsAuto").track_focus(state.root)
    .on_action(ESCAPE, (_a, cx) => back(state, on, cx))
    .on_key_up((e, cx) => { if (e.key === "tab" && state.root.is_focused()) { state.dialog.start.focus(); window.focus_next(); cx.notify(); } })
    .child(v_flex().flex_shrink_1().min_h(0).w_full().child(screen));
}

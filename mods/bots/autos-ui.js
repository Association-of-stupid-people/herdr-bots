// What the automations views share: how an automation reads (its state, its times, its last run),
// the small controls (a select, a switch, a hover card), the actions on one (run, pause, delete) and
// the launchers of its dialogs. Orca: bots/BotUpcomingRows.tsx, bot-upcoming-copy.ts, bot-wait-copy.ts,
// automations/details/*, authoring/AutomationDeleteDialogs.tsx.

import { div } from "gpui-kit";
import { v_flex, h_flex, Popover, HoverCard } from "gpui-base";
import { openOverlay, notify, shared, setShared } from "herdr";
import * as R from "./runs.js";
import { next as cronNext, describe } from "./cron.js";
import { CLEAR, ORANGE, QUICK, ic, spinner, two } from "./ui.js";

// ---- the dialogs ----

/** The Automations page (Orca's list, an automation, a run): `name` opens that automation, `run` (a run id) its run. */
export const openAutomationPage = (b, name, run) => openOverlay({ mod: "bots", props: { role: "autos", slug: b.slug, name: name ?? null, run: run ?? null }, kind: "dialog", width: 1020, height: 700 });
/** The editor: a new automation (no name), or `name` changed. `template`: a template's id to start from. */
export const openAutomationEditor = (b, name, template) => openOverlay({ mod: "bots", props: { role: "autoedit", slug: b.slug, name: name ?? null, template: template ?? null }, kind: "dialog", width: 980, height: 700 });
/** Asks before an automation is deleted (Orca's Delete dialog). */
export const openAutomationDelete = (b, a) => openOverlay({ mod: "bots", props: { role: "autodelete", slug: b.slug, file: a.file, name: a.name }, kind: "dialog", width: 440, height: 232 });

// ---- how times read ----

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY = 86400000;
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const dayAhead = (at, now) => { const x = new Date(at), y = new Date(now); x.setHours(0, 0, 0, 0); y.setHours(0, 0, 0, 0); return Math.round((x - y) / DAY); };
/** "5 PM" on the hour, else "5:30 PM" (the seconds only when a reminder keeps them). */
export function clockOf(at, seconds = false) {
  const d = new Date(at), h = d.getHours() % 12 || 12, ap = d.getHours() < 12 ? "AM" : "PM";
  if (seconds && d.getSeconds()) return `${h}:${two(d.getMinutes())}:${two(d.getSeconds())} ${ap}`;
  return d.getMinutes() === 0 && !d.getSeconds() ? `${h} ${ap}` : `${h}:${two(d.getMinutes())} ${ap}`;
}
const clock12 = (at) => { const d = new Date(at); return `${d.getHours() % 12 || 12}:${two(d.getMinutes())} ${d.getHours() < 12 ? "AM" : "PM"}`; };
/** A wait's time: "2:14 AM" today, "Fri 5 PM" within the week, "Nov 14, 5 PM" further. */
export function waitTime(at, now = Date.now()) {
  const d = new Date(at), time = clockOf(at, true);
  if (sameDay(at, now)) return time;
  return Math.abs(at - now) < 6 * DAY ? `${WEEK[d.getDay()]} ${time}` : `${MONTHS[d.getMonth()]} ${d.getDate()}, ${time}`;
}
/** "Today at 4:00 PM", "Tomorrow at 9:00 AM", then the day: "Fri 5 PM", "Nov 14, 5 PM". */
export function upcomingAt(at, now = Date.now()) {
  if (sameDay(at, now)) return `Today at ${clock12(at)}`;
  if (dayAhead(at, now) === 1) return `Tomorrow at ${clock12(at)}`;
  return waitTime(at, now);
}
/** A row's next run, short enough for its end: "in 12m", "6:30 PM" or "3 PM" today, "Thu 3 AM" tomorrow, "Fri" within the week, then "Nov 24". */
export function upcomingShort(at, now = Date.now()) {
  const ahead = at - now;
  if (ahead < 3600000) return `in ${Math.min(59, Math.max(1, Math.ceil(ahead / 60000)))}m`;
  const d = new Date(at), days = dayAhead(at, now), hour = d.getMinutes() === 0, time = hour ? clockOf(at) : clock12(at);
  if (days === 0) return time;
  if (days === 1) return `${WEEK[d.getDay()]} ${time}`;
  return days <= 6 ? WEEK[d.getDay()] : `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}
/** "Ran 6:00 PM" today, "Ran yesterday", then "Ran Nov 11". */
export function ranText(at, now = Date.now()) {
  if (sameDay(at, now)) return `Ran ${clock12(at)}`;
  if (dayAhead(now, at) === 1) return "Ran yesterday";
  return `Ran ${MONTHS[new Date(at).getMonth()]} ${new Date(at).getDate()}`;
}
/** "Nov 24, 5:46 PM" (Orca's date and time on the page). */
export const dateTime = (at) => (at ? `${MONTHS[new Date(at).getMonth()]} ${new Date(at).getDate()}, ${clock12(at)}` : "Never");
/** "5m", "3h", "2d" ago or ahead (Orca's narrow relative time); "now" within a minute. */
export function relative(at, now = Date.now()) {
  if (!at) return null;
  const diff = at - now, abs = Math.abs(diff);
  if (abs < 60000) return "now";
  const unit = abs < 3600000 ? [Math.round(abs / 60000), "m"] : abs < DAY ? [Math.round(abs / 3600000), "h"] : [Math.round(abs / DAY), "d"];
  return diff >= 0 ? `in ${unit[0]}${unit[1]}` : `${unit[0]}${unit[1]} ago`;
}
/** "Nov 24, 5:46 PM (3h ago)". */
export const dateTimeRelative = (at, now = Date.now()) => `${dateTime(at)} (${relative(at, now)})`;
/** How long a run took: "42s", "3m 5s". */
export const tookText = (ms) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

/** The grace choices (minutes) and their words, as Orca's select has them. */
export const GRACES = [[0, "No grace"], [30, "30 minutes"], [60, "1 hour"], [180, "3 hours"], [720, "12 hours"], [1440, "24 hours"], [2880, "48 hours"]];
export const graceText = (m) => (GRACES.find(([k]) => k === m)?.[1] ?? (m < 60 ? `${m} minutes` : `${m / 60} hours`));
/** The precheck's timeout choices (seconds). */
export const TIMEOUTS = [[30, "30 sec"], [60, "1 min"], [120, "2 min"], [300, "5 min"], [600, "10 min"]];

// ---- what an automation is, now ----

/** A run's status as the run page words it (Orca's labels), with its tone. */
export function statusOf(r) {
  if (r.outcome === "running") return { label: "Running", tone: "running" };
  if (r.outcome === "completed") return { label: "Done", tone: "succeeded" };
  if (r.outcome === "failed") return { label: "Failed", tone: "failed" };
  if (r.outcome === "skipped") return { label: r.precheck ? "Precheck skipped" : "Skipped", tone: "skipped" };
  return { label: "Launched", tone: "launched" };
}
/** The run of this id is still going on: its terminal is up (or it has only just started). */
export const liveRun = (b, r) => r.outcome === "running" && (Boolean(R.runTerm(b, r.id)) || Date.now() - r.at < 20000);

/**
 * Why an automation won't run, in Orca's "Won’t run: reason" shape, or null. `groups`: the groups
 * (for one that runs in a room); `bot`: its bot.
 */
export function wontFire(b, a, groups) {
  if (!a.valid) return "Won’t run: its time can’t be read";
  if (a.room) {
    const g = (groups ?? []).find((x) => x.id === a.room);
    if (groups && (!g || !g.members.includes(b.slug))) return `Won’t run: ${b.name} is no longer a member of that group room`;
  }
  if (b.paused && a.enabled) return `Won’t run: ${b.name} is paused`;
  return null;
}
/** A "label: reason" line as a state and its reason. */
export const wontState = (line) => { const i = line.indexOf(": "); return i < 0 ? { kind: "alert", label: line } : { kind: "alert", label: line.slice(0, i), reason: line.slice(i + 2).replace(/^./, (c) => c.toUpperCase()) }; };

/** Everything the views say of one automation: its next run, its newest run, its state. `records`: its runs, newest first. */
export function factsOf(b, a, records, groups, now = Date.now()) {
  const mine = records.filter((r) => r.name === a.name);
  const live = mine.find((r) => liveRun(b, r)) ?? null;
  const last = mine.find((r) => r.outcome !== "running") ?? null;
  const tone = last ? statusOf(last).tone : "never";
  const failed = !live && tone === "failed";
  const nextAt = !a.valid || !a.enabled ? null : a.at != null ? a.at : cronNext(a.cron, now);
  const wont = wontFire(b, a, groups);
  const state = !a.enabled && !live ? { kind: "paused", label: "Paused" } : failed ? { kind: "failed", label: "Failed" } : live ? { kind: "running", label: "Running" } : wont ? wontState(wont) : null;
  return { mine, live, last, tone, failed, nextAt, wont, state, mark: failed ? "failed" : live ? "running" : a.enabled && last && (tone === "succeeded" || tone === "launched") ? "ran" : null };
}

/** An automation's cadence in words: its schedule, or "Once" and when. */
export const cadenceOf = (a) => (a.at != null ? `Once · ${dateTime(a.at)}` : a.valid ? describe(a.cron) : "Invalid schedule");

// ---- the controls ----

/** A state's icon, in a 16 px box: failed, alert, running, paused, deleting; `kind` (an icon name) when it has none. */
export function stateIcon(state, kind, t) {
  const box = (el) => h_flex().w(16).h(20).flex_none().items_center().justify_center().child(el);
  if (state?.kind === "failed") return box(ic("circle-x", 14, t.ansi1));
  if (state?.kind === "alert") return box(ic("circle-alert", 14, ORANGE));
  if (state?.kind === "running" || state?.kind === "deleting") return box(spinner(12, t.working));
  if (state?.kind === "paused") return box(ic("pause", 14, t.muted));
  return box(ic(kind, 14, t.muted));
}

/** A switch (Orca's): on is the solid colour. */
export const toggle = (id, on, t, set, disabled = false) => h_flex().id(id).w(34).h(20).px(2).flex_none().items_center().rounded(20).bg(on ? t.solid : t.input)
  .when(!disabled, (el) => el.cursor_pointer().on_click((_e, cx) => set(!on, cx))).when(disabled, (el) => el.opacity(0.5))
  .child(div().relative().size(16).rounded(16).bg(on ? t.solid_foreground : t.surface).left(on ? 14 : 0).transition("left", QUICK));

/**
 * A select: the chosen option's label on a bordered field, opening a list under it.
 * `options`: [[key, label, detail?]]; `v.openSel` names the one open (the view re-draws on open and close).
 */
export function selectBox(v, id, value, options, t, pick, o = {}) {
  const cur = options.find(([k]) => k === value), w = o.w ?? 280;
  const trigger = h_flex().id(`${id}-t`).h(o.h ?? 36).px(12).gap(8).items_center().rounded(8).border_1().border_color(t.input).bg(t.raised).when(!o.disabled, (el) => el.cursor_pointer())
    .when(Boolean(o.disabled), (el) => el.opacity(0.55)).text_size(o.size ?? 13).when(Boolean(o.fit), (el) => el.flex_none()).when(!o.fit, (el) => el.w_full())
    .child(div().flex_1().min_w(0).truncate().child(cur?.[1] ?? o.empty ?? ""))
    .child(ic("chevrons-up-down", 12, t.dim));
  if (o.disabled) return trigger;
  const list = v_flex().w(o.fit ? Math.max(w, 140) : w).max_h(280).overflow_y_scrollbar().p(4).gap(1).rounded(8).border_1().border_color(t.border).bg(t.popover)
    .children(options.map(([key, text, detail]) => h_flex().id(`${id}-${key}`).min_h(30).px(8).py(4).gap(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { v.openSel = null; pick(key, cx); cx.notify(); })
      .child(div().w(14).flex_none().child(key === value ? ic("check", 12, t.foreground) : div()))
      .child(v_flex().flex_1().min_w(0).child(div().text_size(13).truncate().child(text)).when(Boolean(detail), (el) => el.child(div().text_size(11.5).text_color(t.dim).truncate().child(detail))))));
  return Popover.new(id).open(v.openSel === id).anchor("bottom_left").on_open_change((open, cx) => { v.openSel = open ? id : v.openSel === id ? null : v.openSel; cx.notify(); })
    .trigger(trigger).content(list);
}

/** A card on hover: its state (with its reason), then its facts [{ label?, text }] (Orca's row-details card). */
export function hoverCard(id, trigger, card, t) {
  const body = v_flex().w(260).p(10).gap(4).rounded(8).border_1().border_color(t.border).bg(t.popover).text_size(12).text_color(t.foreground)
    .when(Boolean(card.state), (el) => el.child(h_flex().gap(6).items_start()
      .when(card.state.kind !== "note", (x) => x.child(stateIcon(card.state, "circle", t)))
      .child(div().flex_1().min_w(0).child(div().font_medium().child(card.state.label)).when(Boolean(card.state.reason), (x) => x.child(div().text_color(t.muted).child(card.state.reason))))))
    .children(card.facts.map((f) => h_flex().gap(4).child(f.label ? div().flex_none().text_color(t.muted).child(f.label) : div()).child(div().flex_1().min_w(0).child(f.text))));
  return HoverCard.new(id).trigger(trigger).content(body).open_delay(400).close_delay(80).anchor("top_right");
}

/** A small uppercase heading (Orca's editor section label). */
export const cap = (text, t) => div().text_size(11).font_semibold().text_color(t.muted).child(text.toUpperCase());
/** A labelled field of the editor. */
export const fieldOf = (label, child, t, hint) => v_flex().gap(6).child(typeof label === "string" ? cap(label, t) : label).child(child).when(Boolean(hint), (el) => el.child(div().text_size(12).text_color(t.muted).child(hint)));

// ---- what one does ----

/** Says why an action failed, as a toast. */
export const failedToast = (e) => notify({ title: String(e?.message ?? e), level: "error" });

/** Runs it now ("Automation run queued."). Resolves true when it started. */
export async function runNow(b, a) {
  try { await R.runAutomation(b, a, "manual"); notify({ title: "Automation run queued." }); return true; } catch (e) { failedToast(e); return false; }
}
/** Pauses or resumes it. */
export async function setEnabled(b, a, enabled) {
  try { await R.saveAutomation(b, { ...a, enabled }); return true; } catch (e) { failedToast(e); return false; }
}

const SKIP = "bots.autoSkipDelete";
/** The owner chose "Don't ask again" for deleting automations. */
export const skipsDeleteAsk = () => { try { return localStorage.getItem(SKIP) === "1"; } catch { return false; } };
export const skipDeleteAsk = () => { try { localStorage.setItem(SKIP, "1"); } catch {} };
/** The automations being deleted, as "slug/file" (their rows say "Deleting…"). */
export const deleting = () => shared("bots.autoDeleting") ?? [];
/** Deletes it and its run history. A wait is only cancelled (`keepRuns`). */
export async function deleteNow(b, a, keepRuns = false) {
  const key = `${b.slug}/${a.file}`;
  setShared("bots.autoDeleting", [...deleting(), key]);
  try { await R.removeAutomation(b, a); if (!keepRuns) await R.forgetRuns(b, a.name); }
  catch (e) { failedToast(e); }
  setShared("bots.autoDeleting", deleting().filter((k) => k !== key));
}
/** Delete: asks first, unless the owner said not to. */
export function requestDelete(b, a) {
  if (a.at != null) { deleteNow(b, a, true); return; }
  if (skipsDeleteAsk()) { deleteNow(b, a); return; }
  openAutomationDelete(b, a);
}

export { CLEAR };

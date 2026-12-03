// The automation editor, a dialog (role "autoedit"): create one or change one. Orca:
// automations/authoring/AutomationEditorDialog*.tsx, AutomationSchedulePicker.tsx, AutomationCustomCronPanel.tsx,
// AutomationTimeField.tsx, AutomationBotTargetFields.tsx, AutomationMissedRunGraceField.tsx,
// AutomationPrecheckFields.tsx, automation-templates.ts. The prompt and name are on the left, the settings on the right.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, Popover } from "gpui-base";
import { props, closeOverlay, checking } from "herdr";
import * as S from "./store.js";
import * as R from "./runs.js";
import * as G from "./groups.js";
import { PRESETS, build, presetOf, fieldsOf, FIELD_NAMES, check, WEEKDAYS } from "./cron.js";
import { CLEAR, ic, picture, button, iconButton, lookOf, two } from "./ui.js";
import { GRACES, TIMEOUTS, selectBox, toggle, cap, fieldOf } from "./autos-ui.js";
import { openPanel } from "./nav.js";

const close = () => closeOverlay(props()?.overlay);
const NEW_DRAFT = "Set up an automation that ";

/** Orca's four starting points (automation-templates.ts). */
export const TEMPLATES = [
  { id: "repo-health-weekday", category: "Repo health", label: "Weekday repo audit", description: "Check dependencies, failing tests, and risky open changes each weekday.", name: "Weekday repo audit",
    prompt: "Review the repository health. Check dependency updates, failing tests, lint/typecheck status, and risky open changes. Summarize findings and suggest the next action.", preset: "weekdays", time: "09:00", grace: 720 },
  { id: "release-prep-weekly", category: "Release prep", label: "Release readiness", description: "Prepare a weekly release risk summary from the current project state.", name: "Release readiness review",
    prompt: "Prepare a release readiness summary. Look for blockers, unmerged risky changes, missing validation, and documentation gaps. End with a concise release/no-release recommendation.", preset: "weekly", time: "14:00", dow: 4, grace: 720 },
  { id: "daily-review", category: "Recurring review", label: "Daily change review", description: "Scan recent work and call out correctness, UX, and test coverage risks.", name: "Daily change review",
    prompt: "Review recent changes in this workspace. Focus on correctness risks, UX regressions, missing tests, and follow-up tasks. Keep the report short and actionable.", preset: "daily", time: "16:30", grace: 720 },
  { id: "hourly-maintenance", category: "Maintenance", label: "Hourly queue check", description: "Look for stuck work, stale generated files, and failed local validation.", name: "Hourly maintenance check",
    prompt: "Check for stuck work, stale generated files, failing validation, and anything that needs human attention. Report only actionable issues.", preset: "hourly", time: "00:15", grace: 720 },
];

const INFO = "If Herdr or this computer was unavailable at the scheduled time, Herdr runs one missed occurrence when it is back within this window. Older missed runs are skipped.";

// ---- starting ----

export function initEdit(v, cx) {
  const p = props() ?? {};
  v.who = null; v.rooms = []; v.all = []; v.orig = null; v.busy = false; v.note = null; v.openSel = null; v.tplOpen = false; v.edited = false;
  v.d = { preset: "weekdays", pm: false, dow: 1, once: false, runsIn: "new", react: false, agent: "", grace: 720, timeout: 60, enabled: true };
  const touch = (_e, cx) => { v.edited = true; cx.notify(); };
  v.eName = InputState.new({ placeholder: "Weekday repo audit", value: "" });
  v.ePrompt = TextareaState.new({ placeholder: "Run the weekly dependency audit and summarize risky changes.", value: "" });
  v.ePrompt.set_auto_grow(12, 22);
  v.eCron = InputState.new({ placeholder: "0 9 * * 1-5", value: "" });
  v.eHour = InputState.new({ placeholder: "9", value: "9" });
  v.eMin = InputState.new({ placeholder: "00", value: "00" });
  v.eDate = InputState.new({ placeholder: "YYYY-MM-DD", value: "" });
  v.ePre = TextareaState.new({ placeholder: "gh pr list --json number -q '.[0].number'", value: "" });
  v.ePre.set_auto_grow(2, 5);
  for (const s of [v.eName, v.ePrompt, v.eCron, v.eHour, v.eMin, v.eDate, v.ePre]) s.on("change", touch);
  v.eHour.on("blur", (_e, cx) => { fixDigits(v.eHour, 1, 12, false); cx.notify(); });
  v.eMin.on("blur", (_e, cx) => { fixDigits(v.eMin, 0, 59, true); cx.notify(); });
  setDay(v, 1);
  if (checking()) return;
  cx.timer.after(250, () => v.eName.focus());
  cx.spawn(async (cx) => {
    try { v.who = (await S.listBots()).find((b) => b.slug === p.slug) ?? null; } catch {}
    if (v.who) {
      try { v.rooms = (await G.listGroups()).filter((g) => g.members.includes(v.who.slug)); } catch {}
      try { v.all = await R.listAutomations(v.who); } catch {}
      const a = p.name ? v.all.find((x) => x.name === p.name) : null;
      if (a) fill(v, a);
      else if (p.template) apply(v, TEMPLATES.find((x) => x.id === p.template));
    }
    v.edited = false;
    cx.notify();
  });
}

function setDay(v, dow) { v.d.dow = dow; }
// A digit box holds a number within its range; on leaving it, anything else is put right.
function fixDigits(state, lo, hi, pad) {
  const n = Math.min(hi, Math.max(lo, Number.parseInt(state.value(), 10) || lo));
  state.set_value(pad ? two(n) : String(n));
}

/** The editor's fields from a saved automation. */
function fill(v, a) {
  v.orig = a;
  v.eName.set_value(a.name); v.ePrompt.set_value(a.prompt);
  const d = v.d;
  d.enabled = a.enabled; d.react = a.react; d.agent = a.agent; d.grace = a.grace; d.timeout = a.precheckTimeout;
  d.runsIn = a.room ? a.room : a.runsIn;
  v.ePre.set_value(a.precheck);
  if (a.at != null || a.atText) {
    d.once = true;
    const at = new Date(a.at ?? Date.now());
    v.eDate.set_value(`${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`);
    setTime(v, at.getHours(), at.getMinutes());
  } else {
    const s = presetOf(a.cron);
    d.preset = s.preset; d.dow = s.dow;
    setTime(v, s.hour, s.minute);
    v.eCron.set_value(s.preset === "custom" ? a.cron : "");
  }
}
function setTime(v, hour, minute) {
  v.d.pm = hour >= 12;
  v.eHour.set_value(String(hour % 12 || 12)); v.eMin.set_value(two(minute));
}
/** The 24-hour hour and the minute typed. */
function timeOf(v) {
  const h = Math.min(12, Math.max(1, Number.parseInt(v.eHour.value(), 10) || 12)), m = Math.min(59, Math.max(0, Number.parseInt(v.eMin.value(), 10) || 0));
  return { hour: (h % 12) + (v.d.pm ? 12 : 0), minute: m };
}
function apply(v, tpl) {
  if (!tpl) return;
  v.eName.set_value(tpl.name); v.ePrompt.set_value(tpl.prompt);
  v.d.once = false; v.d.preset = tpl.preset; v.d.dow = tpl.dow ?? 1; v.d.grace = tpl.grace;
  const [h, m] = tpl.time.split(":").map(Number);
  setTime(v, h, m);
  v.eCron.set_value("");
  v.edited = true;
}

// ---- what is typed, as an automation ----

const isoDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s.trim()) ? s.trim() : null;
/** When a one-time automation fires, from its date and time: { at } (ms) or { error }. */
function onceAt(v) {
  const date = isoDate(v.eDate.value());
  if (!date) return { error: "Enter a date like 2026-12-01." };
  const { hour, minute } = timeOf(v), text = `${date}T${two(hour)}:${two(minute)}:00`, at = Date.parse(text);
  return Number.isFinite(at) ? { at, text } : { error: "Enter a date like 2026-12-01." };
}
// The room it runs in is gone, or the bot left it.
const roomGone = (v) => v.d.runsIn !== "new" && v.d.runsIn !== "home" && Boolean(v.who) && !v.rooms.some((g) => g.id === v.d.runsIn);
/** What is wrong with the draft, in words, or null (the Save button waits for this to be null). */
function problem(v) {
  if (!v.eName.value().trim()) return "Name the automation.";
  if (!v.ePrompt.value().trim()) return "Write what it should do.";
  if (roomGone(v)) return R.leftRoom(v.who.name);
  if (v.d.once) { const o = onceAt(v); return o.error ?? (o.at <= Date.now() && !v.orig ? "Pick a time in the future." : null); }
  if (v.d.preset === "custom" && check(v.eCron.value()).kind !== "valid") return check(v.eCron.value()).kind === "empty" ? "Enter a five-field cron." : "Enter a valid five-field cron before saving.";
  return null;
}
function draft(v) {
  const d = v.d, { hour, minute } = timeOf(v), room = d.runsIn !== "new" && d.runsIn !== "home" ? d.runsIn : "";
  const when = d.once ? { atText: onceAt(v).text } : { cron: d.preset === "custom" ? v.eCron.value().trim() : build(d.preset, hour, minute, d.dow) };
  return { file: v.orig?.file, extra: v.orig?.extra, name: v.eName.value().trim(), prompt: v.ePrompt.value().trim(), enabled: d.enabled, ...when,
    runsIn: d.runsIn === "home" ? "home" : "new", room, react: d.react && d.runsIn === "new", agent: d.agent, precheck: d.once ? "" : v.ePre.value().trim(), precheckTimeout: d.timeout, grace: d.grace };
}

function save(v, cx) {
  const b = v.who, why = problem(v);
  if (!b || v.busy) return;
  if (why) { v.note = why; cx.notify(); return; }
  const a = draft(v);
  const clash = v.all.find((x) => x.file !== v.orig?.file && (x.name.toLowerCase() === a.name.toLowerCase() || (!v.orig && x.file === R.fileOf(a.name))));
  if (clash) { v.note = `An automation named “${clash.name}” already exists.`; cx.notify(); return; }
  v.busy = true; v.note = null; cx.notify();
  cx.spawn(async (cx) => {
    try {
      await R.saveAutomation(b, a); // the file is rewritten whole, so a schedule that became a one-time run leaves nothing of the old one
      if (v.orig && v.orig.name !== a.name) await R.renameRuns(b, v.orig.name, a.name);
      close();
      return;
    } catch (e) { v.note = `Couldn't save the automation: ${e?.message ?? e}`; }
    v.busy = false;
    cx.notify();
  });
}

// ---- drawing ----

/** A bordered box around a bare input. */
const box = (child, t, h = 36) => div().h(h).px(10).flex().items_center().rounded(8).border_1().border_color(t.input).bg(t.raised).child(child);

/** Hour and minute boxes with AM/PM (Orca's time field); `minuteOnly` for an hourly schedule. */
function timeField(v, t, minuteOnly) {
  const digit = (state, id) => div().w(52).h(36).px(8).flex().items_center().rounded(8).border_1().border_color(t.input).bg(t.raised).child(Input.new(state).h_full().w_full().text_size(13));
  const seg = (label, on) => h_flex().id(`ap-${label}`).h(28).px(10).items_center().rounded(6).cursor_pointer().text_size(12).font_medium().bg(on ? t.selected : CLEAR).text_color(on ? t.foreground : t.muted)
    .hover((s) => s.bg(on ? t.selected : t.hover)).on_click((_e, cx) => { v.d.pm = label === "PM"; v.edited = true; cx.notify(); }).child(label);
  return h_flex().gap(8).items_center()
    .when(!minuteOnly, (el) => el.child(digit(v.eHour, "hh")).child(div().text_color(t.dim).child(":")))
    .child(digit(v.eMin, "mm"))
    .when(!minuteOnly, (el) => el.child(h_flex().p(2).gap(2).rounded(8).border_1().border_color(t.input).child(seg("AM", !v.d.pm)).child(seg("PM", v.d.pm))));
}

function scheduleFields(v, t) {
  const d = v.d, cur = d.once ? "once" : d.preset;
  const pick = (key, cx) => {
    v.edited = true;
    if (key === "once") {
      d.once = true; d.react = false;
      if (!isoDate(v.eDate.value())) { const n = new Date(Date.now() + 86400000); v.eDate.set_value(`${n.getFullYear()}-${two(n.getMonth() + 1)}-${two(n.getDate())}`); }
      return;
    }
    // Leaving a preset for Custom seeds the box with that preset's cron line.
    if (key === "custom" && !v.eCron.value().trim() && !d.once) { const { hour, minute } = timeOf(v); v.eCron.set_value(build(d.preset, hour, minute, d.dow)); }
    if (key === "custom" && d.once) v.eCron.set_value("");
    d.once = false; d.preset = key;
  };
  const status = check(v.eCron.value());
  return v_flex().gap(12)
    .child(selectBox(v, "sch", cur, [...PRESETS, ["once", "Once"]], t, pick, { w: 280 }))
    .when(d.once, (el) => el
      .child(fieldOf("Date", box(Input.new(v.eDate).h_full().w_full().text_size(13), t), t))
      .child(fieldOf("Time", timeField(v, t, false), t)))
    .when(!d.once && d.preset === "custom", (el) => el.child(fieldOf("Cron expression", v_flex().gap(8)
      .child(box(Input.new(v.eCron).h_full().w_full().text_size(13).font_family("monospace"), t))
      .child(h_flex().gap(6).children(fieldsOf(v.eCron.value()).map((val, i) => v_flex().id(`cf-${i}`).flex_1().min_w(0).px(6).py(4).items_center().rounded(6).border_1().border_color(t.border).bg(t.raised)
        .child(div().text_size(10).font_medium().text_color(t.muted).truncate().child(FIELD_NAMES[i]))
        .child(div().text_size(11).truncate().font_family("monospace").child(val)))))
      .child(h_flex().min_h(32).px(8).py(6).gap(8).items_center().rounded(6).border_1().border_color(status.kind === "invalid" ? t.ansi1 : t.border).bg(t.raised)
        .text_size(12).text_color(status.kind === "invalid" ? t.ansi1 : t.muted)
        .child(ic(status.kind === "invalid" ? "circle-alert" : "circle-check", 14, status.kind === "invalid" ? t.ansi1 : t.muted))
        .child(div().flex_1().min_w(0).truncate().child(status.label))), t)))
    .when(!d.once && d.preset !== "custom", (el) => el
      .when(d.preset === "weekly", (x) => x.child(fieldOf("Day", selectBox(v, "dow", String(d.dow), WEEKDAYS.map((n, i) => [String(i), n]), t, (key, cx) => { d.dow = Number(key); v.edited = true; cx.notify(); }), t)))
      .child(fieldOf(d.preset === "hourly" ? "Minute" : "Time", timeField(v, t, d.preset === "hourly"), t)));
}

/** "Runs in": a new conversation each time, the bot's Home Chat, or a group room it is in. */
function runsInOptions(v, b) {
  const own = v.orig?.room && !v.rooms.some((g) => g.id === v.orig.room) ? [[v.orig.room, "A group room (no longer available)"]] : [];
  return [["new", "A new conversation each time"], ["home", `${b.name}’s Chat`], ...v.rooms.map((g) => [g.id, `${g.name} (group room)`]), ...own];
}

function sidebar(v, b, t) {
  const d = v.d, inChat = d.runsIn !== "new", gone = d.runsIn !== "new" && d.runsIn !== "home" && !v.rooms.some((g) => g.id === d.runsIn);
  const agents = [["", `Same as ${b.name}`, S.agentName(S.agentOf(b))], ...(S.driverOf(b) !== "claude" ? [["claude", "Claude Code", "Runs in a conversation of its own"]] : [])];
  return v_flex().id("auto-side").w(320).flex_none().h_full().overflow_y_scrollbar().px(20).py(20).gap(18).border_l(1).border_color(t.border).bg(t.chrome)
    .child(fieldOf("Bot", h_flex().h(36).px(10).gap(8).items_center().rounded(8).border_1().border_color(t.input).bg(t.raised)
      .child(picture(lookOf(b), 18)).child(div().flex_1().min_w(0).truncate().text_size(13).child(`Bot · ${b.name}`)), t))
    .child(fieldOf("Schedule", scheduleFields(v, t), t))
    .child(fieldOf("Runs in", selectBox(v, "runs", d.runsIn, runsInOptions(v, b), t, (key, cx) => { d.runsIn = key; if (key !== "new") d.react = false; v.edited = true; cx.notify(); }), t,
      gone ? "That group room is gone or this bot left it. Pick somewhere else to save." : d.once && d.runsIn === "new" ? "A one-time run happens in the Home Chat." : null))
    .child(fieldOf("Agent", selectBox(v, "agent", inChat ? "chat" : d.agent, inChat ? [["chat", "This chat’s agent"]] : agents, t, (key, cx) => { d.agent = key; v.edited = true; cx.notify(); }, { disabled: inChat }), t,
      inChat ? "A run in a chat continues on that chat’s agent." : null))
    .when(d.runsIn === "new" && !d.once, (el) => el.child(h_flex().gap(12).items_start()
      .child(v_flex().flex_1().min_w(0).gap(2).child(div().text_size(13).child(`Let ${b.name} react`)).child(div().text_size(12).text_color(t.muted).child(`Each result starts a turn so ${b.name} can act on it.`)))
      .child(toggle("auto-react", d.react, t, (on, cx) => { d.react = on; v.edited = true; cx.notify(); }))))
    .when(!d.once, (el) => el
      .child(fieldOf(h_flex().gap(4).items_center().child(cap("Grace", t)).child(div().id("grace-info").tooltip(INFO).child(ic("info", 13, t.muted))),
        selectBox(v, "grace", String(d.grace), GRACES.map(([k, l]) => [String(k), l]), t, (key, cx) => { d.grace = Number(key); v.edited = true; cx.notify(); }), t))
      .child(fieldOf(h_flex().gap(8).items_center().child(div().flex_1().child(cap("Precheck", t))).child(cap("Timeout", t))
        .child(selectBox(v, "timeout", String(d.timeout), TIMEOUTS.map(([k, l]) => [String(k), l]), t, (key, cx) => { d.timeout = Number(key); v.edited = true; cx.notify(); }, { fit: true, h: 28, size: 12, w: 140 })),
        div().p(10).rounded(8).border_1().border_color(t.input).bg(t.raised).child(Textarea.new(v.ePre).w_full().text_size(12).font_family("monospace")), t,
        "Run in the bot’s folder before each scheduled run; if it fails or times out, that run is skipped.")))
    .child(h_flex().gap(12).items_center()
      .child(v_flex().flex_1().min_w(0).gap(2).child(div().text_size(13).child("Enabled")).child(div().text_size(12).text_color(t.muted).child("A paused automation doesn’t run.")))
      .child(toggle("auto-enabled", d.enabled, t, (on, cx) => { d.enabled = on; v.edited = true; cx.notify(); })));
}

function templates(v, t) {
  const cards = v_flex().w(384).p(12).gap(8).rounded(8).border_1().border_color(t.border).bg(t.popover)
    .children(TEMPLATES.map((x) => v_flex().id(`tpl-${x.id}`).px(12).py(8).gap(4).rounded(6).border_1().border_color(t.border).bg(t.background).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { apply(v, x); v.tplOpen = false; cx.notify(); })
      .child(div().text_size(11).font_medium().text_color(t.muted).child(x.category.toUpperCase()))
      .child(div().text_size(14).font_medium().child(x.label))
      .child(div().text_size(12).text_color(t.muted).max_h(32).overflow_hidden().child(x.description))));
  return Popover.new("auto-tpl").open(v.tplOpen).anchor("bottom_right").on_open_change((open, cx) => { v.tplOpen = open; cx.notify(); })
    .trigger(h_flex().id("auto-tpl-t").h(28).px(10).gap(6).items_center().rounded(6).cursor_pointer().text_size(13).hover((s) => s.bg(t.hover))
      .child(ic("sparkles", 14, t.foreground)).child("Use template")).content(cards);
}

export function renderEdit(v, t) {
  const b = v.who, editing = Boolean(props()?.name), why = problem(v), canSave = !why && !v.busy && Boolean(b);
  if (!b) return v_flex().id("auto-edit").size_full().bg(t.surface).text_color(t.foreground).text_size(13);
  return v_flex().id("auto-edit").size_full().bg(t.surface).text_color(t.foreground).text_size(13)
    .on_key_down((e, cx) => { if (e.key === "enter" && (e.modifiers?.control || e.modifiers?.platform) && canSave) save(v, cx); })
    .child(h_flex().h(44).pl(20).pr(12).gap(12).flex_none().items_center().border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(14).font_medium().child(editing ? "Edit automation" : "Create automation"))
      .when(!editing, (el) => el.child(templates(v, t)))
      .child(iconButton("auto-edit-x", "x", t, () => close())))
    .child(h_flex().flex_1().min_h(0)
      .child(v_flex().flex_1().min_w(0).h_full().px(32).py(24)
        .child(div().pb(20).child(Input.new(v.eName).w_full().text_size(28).font_semibold()))
        .child(div().pb(8).child(cap("What should it do?", t)))
        .child(v_flex().id("auto-prompt").flex_1().min_h(0).overflow_y_scrollbar().p(12).rounded(8).border_1().border_color(t.input).bg(t.raised).child(Textarea.new(v.ePrompt).w_full().text_size(13)))
        .child(h_flex().pt(8).gap(4).text_size(12).text_color(t.muted).child("Supports skills, file paths, and built-in commands like")
          .child(div().px(4).rounded(4).bg(t.hover).text_size(11).font_family("monospace").child("/goal")).child(".")))
      .child(sidebar(v, b, t)))
    .when(Boolean(v.note ?? (roomGone(v) && why)), (el) => el.child(div().mx(20).mb(4).px(10).py(6).rounded(6).border_1().border_color(t.ansi1).text_size(12).text_color(t.ansi1).child(v.note ?? why)))
    .child(h_flex().px(20).py(12).gap(12).flex_none().items_center().border_t(1).border_color(t.border)
      .child(h_flex().flex_1().min_w(0).gap(8).items_center().text_size(12).text_color(t.muted)
        .child(ic("sparkles", 14, t.muted)).child(div().truncate().child("Once saved, runs automatically until paused."))
        .when(!editing, (el) => el.child(div().id("auto-chat").px(6).py(2).rounded(6).cursor_pointer().text_color(t.foreground).hover((s) => s.bg(t.hover)).flex_none()
          .on_click(() => { close(); openPanel({ slug: b.slug, chat: S.HOME, draft: NEW_DRAFT }, b.name); }).child(`Ask ${b.name} in chat instead`))))
      .child(button("auto-cancel", "Cancel", t, () => close()))
      .child(h_flex().id("auto-save").h(26).px(10).flex_none().items_center().rounded(7).border_1().border_color(t.solid).bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium()
        .when(canSave, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => save(v, cx))).when(!canSave, (el) => el.opacity(0.45))
        .child(editing ? "Save Changes" : v.busy ? "Save" : "Create")));
}

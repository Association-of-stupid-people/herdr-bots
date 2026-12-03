// The Automations page, a dialog (role "autos"): the bot's automations as a list with search and
// filters, one automation (health, recent runs, prompt, settings), its runs, and one run with its output.
// Orca: automations/AutomationsPage*.tsx, listing/*, details/*, runs/AutomationRunDetailsPage.tsx.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView, Popover } from "gpui-base";
import { props, closeOverlay, checking, notify } from "herdr";
import { exec } from "./win.js";
import * as S from "./store.js";
import * as R from "./runs.js";
import * as G from "./groups.js";
import { CLEAR, ORANGE, ic, spinner, button, iconButton } from "./ui.js";
import { openAutomationEditor, factsOf, statusOf, cadenceOf, upcomingShort, dateTime, dateTimeRelative, relative, tookText, graceText, wontFire,
  stateIcon, selectBox, cap, runNow, setEnabled, requestDelete, deleting } from "./autos-ui.js";
import { TEMPLATES } from "./autos-edit.js";

const close = () => closeOverlay(props()?.overlay);
const RAIL = 8, PROMPT_CLAMP = 8 * 21;

export function initPage(v, cx) {
  const p = props() ?? {};
  v.who = null; v.autos = []; v.recs = []; v.rooms = []; v.loaded = false; v.openSel = null; v.menuFor = null;
  v.pg = { view: "list", file: null, run: null }; v.start = { name: p.name ?? null, run: p.run ?? null };
  v.sort = { field: "name", dir: 1 }; v.filter = { status: "all", last: "all" }; v.fOpen = false;
  v.busy = {}; v.copied = false; v.fullPrompt = false;
  v.q = InputState.new({ placeholder: "Search...", value: "" });
  v.q.on("change", (_e, cx) => cx.notify());
  if (checking()) return;
  v.fh = cx.focus_handle();
  cx.spawn(async (cx) => { await loadPage(v); cx.notify(); });
  cx.timer.every(2000, (cx) => { if (v.loaded) cx.spawn(async (cx) => { await loadPage(v); cx.notify(); }); });
}

async function loadPage(v) {
  const slug = props()?.slug;
  try {
    v.who = (await S.listBots()).find((b) => b.slug === slug) ?? v.who;
    if (!v.who) return;
    v.autos = await R.listAutomations(v.who);
    v.recs = await R.runRecords(v.who);
    v.rooms = await G.listGroups();
  } catch {}
  if (!v.loaded) {
    v.loaded = true;
    const a = v.start.name ? v.autos.find((x) => x.name === v.start.name) : null;
    const r = a && v.start.run ? v.recs.find((x) => x.name === a.name && x.id === v.start.run) : null;
    v.pg = r ? { view: "run", file: a.file, run: r.id } : a ? { view: "detail", file: a.file, run: null } : v.pg;
  }
  // What was open is gone (deleted): back to the list.
  if (v.pg.file && !v.autos.some((x) => x.file === v.pg.file)) v.pg = { view: "list", file: null, run: null };
}

const go = (v, pg, cx) => { v.pg = pg; v.openSel = null; v.menuFor = null; v.fullPrompt = false; if (cx) cx.notify(); };
const current = (v) => v.autos.find((x) => x.file === v.pg.file) ?? null;
const runsOf = (v, a) => v.recs.filter((r) => r.name === a.name);
const runLabel = (r) => (r.n != null ? `Run #${r.n}` : dateTime(r.at));
/** One action at a time per name: shows its own busy mark. */
function act(v, key, work, cx) {
  if (v.busy[key]) return;
  v.busy[key] = true; cx.notify();
  cx.spawn(async (cx) => { try { await work(); await loadPage(v); } finally { delete v.busy[key]; } cx.notify(); });
}

// ---- the bands ----

const pageBand = (t, ...kids) => h_flex().h(52).px(24).gap(10).flex_none().items_center().border_b(1).border_color(t.border).children(kids);
function crumbs(v, t, items) {
  return h_flex().flex_1().min_w(0).gap(6).items_center().text_size(13).children(items.flatMap((it, i) => [
    ...(i ? [ic("chevron-right", 12, t.dim)] : []),
    it.go ? h_flex().id(`crumb-${i}`).h(24).px(6).items_center().rounded(6).cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => go(v, it.go, cx)).child(it.label)
      : div().min_w(0).truncate().px(6).font_medium().child(it.label)]));
}

// ---- the row menu: Run Now, Edit, Pause or Resume, Delete ----

function rowMenu(v, b, a, t, where) {
  const id = `m-${where}-${a.file}`, item = (key, icon, label, run, danger) => h_flex().id(`${id}-${key}`).h(30).px(8).gap(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
    .text_size(13).text_color(danger ? t.ansi1 : t.foreground).on_click((_e, cx) => { v.menuFor = null; run(cx); cx.notify(); }).child(ic(icon, 14, danger ? t.ansi1 : t.muted)).child(label);
  const list = v_flex().w(190).p(4).gap(1).rounded(8).border_1().border_color(t.border).bg(t.popover)
    .child(item("run", "play", "Run Now", (cx) => act(v, `run-${a.file}`, () => runNow(b, a), cx)))
    .child(item("edit", "pencil", "Edit", () => openAutomationEditor(b, a.name)))
    .when(a.at == null, (el) => el.child(item("toggle", a.enabled ? "pause" : "play", a.enabled ? "Pause" : "Resume", (cx) => act(v, `en-${a.file}`, () => setEnabled(b, a, !a.enabled), cx))))
    .child(div().h(1).my(3).bg(t.border))
    .child(item("del", "trash", a.at != null ? "Cancel this wait" : "Delete automation", () => requestDelete(b, a), true));
  return Popover.new(id).open(v.menuFor === id).anchor("bottom_right").on_open_change((open, cx) => { v.menuFor = open ? id : v.menuFor === id ? null : v.menuFor; cx.notify(); })
    .trigger(h_flex().id(`${id}-t`).size(26).items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Automation actions").child(ic("ellipsis", 15, t.muted))).content(list);
}

// ---- the list ----

const COLS = { name: 0, cadence: 190, next: 130, last: 140, status: 88, act: 36 };
const cell = (w, el) => (w ? el.w(w).flex_none() : el.flex_1().min_w(200));

function listView(v, b, t) {
  const q = v.q.value().trim().toLowerCase(), now = Date.now();
  const rows = v.autos.map((a) => ({ a, f: factsOf(b, a, v.recs, v.rooms, now) }));
  const hit = rows.filter(({ a, f }) => (!q || `${a.name} ${a.prompt} ${cadenceOf(a)}`.toLowerCase().includes(q))
    && (v.filter.status === "all" || (v.filter.status === "enabled") === a.enabled)
    && (v.filter.last === "all" || (v.filter.last === "failed" && f.tone === "failed") || (v.filter.last === "succeeded" && (f.tone === "succeeded" || f.tone === "launched")) || (v.filter.last === "never" && !f.last)));
  const s = v.sort;
  hit.sort((x, y) => s.dir * (s.field === "last" ? (x.f.last?.at ?? 0) - (y.f.last?.at ?? 0) : x.a.name.localeCompare(y.a.name)));
  const active = v.filter.status !== "all" || v.filter.last !== "all";
  const pill = (id, text, clear) => h_flex().id(id).h(24).pl(8).pr(4).gap(4).items_center().rounded(12).bg(t.selected).text_size(12).cursor_pointer().on_click((_e, cx) => { clear(); cx.notify(); }).tooltip("Remove filter").child(text).child(ic("x", 11, t.muted));
  const head = (label, w, field) => cell(w, h_flex().h(32).items_center().gap(4).text_size(11).font_medium().text_color(t.muted)
    .when(Boolean(field), (el) => el.id(`h-${field}`).cursor_pointer().on_click((_e, cx) => { v.sort = { field, dir: v.sort.field === field ? -v.sort.dir : 1 }; cx.notify(); }))
    .child(label.toUpperCase()).when(Boolean(field) && v.sort.field === field, (el) => el.child(ic(v.sort.dir > 0 ? "arrow-up" : "arrow-down", 10, t.muted))));
  return v_flex().flex_1().min_h(0)
    .child(pageBand(t, div().flex_1().child(h_flex().gap(8).items_center().child(div().text_size(15).font_semibold().child("Automations"))
      .when(v.autos.length > 0, (el) => el.child(div().text_size(12).text_color(t.dim).child(String(v.autos.length))))),
      iconButton("auto-refresh", "refresh-cw", t, (cx) => { act(v, "refresh", () => loadPage(v), cx); }).tooltip("Refresh automations"),
      h_flex().id("auto-new").h(28).px(10).gap(6).items_center().rounded(7).cursor_pointer().bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium().hover((s) => s.opacity(0.85))
        .on_click(() => openAutomationEditor(b)).child(ic("plus", 14, t.solid_foreground)).child("New Automation"),
      iconButton("auto-x", "x", t, () => close())))
    .when(v.autos.length > 0, (el) => el.child(h_flex().px(24).py(10).gap(8).flex_none().items_center()
      .child(filterMenu(v, t))
      .child(h_flex().w(260).h(30).px(8).gap(6).items_center().rounded(7).border_1().border_color(t.input).bg(t.raised)
        .child(ic("search", 13, t.dim)).child(div().flex_1().min_w(0).child(Input.new(v.q).h_full().w_full().text_size(12.5)))
        .when(Boolean(q), (x) => x.child(div().id("q-clear").cursor_pointer().tooltip("Clear search").on_click((_e, cx) => { v.q.set_value(""); cx.notify(); }).child(ic("x", 12, t.dim)))))))
    .when(active, (el) => el.child(h_flex().px(24).pb(8).gap(6).flex_none().items_center()
      .when(v.filter.status !== "all", (x) => x.child(pill("fp-status", `Status: ${v.filter.status === "enabled" ? "Enabled" : "Paused"}`, () => { v.filter = { ...v.filter, status: "all" }; })))
      .when(v.filter.last !== "all", (x) => x.child(pill("fp-last", `Last run: ${{ failed: "Failed", succeeded: "Succeeded", never: "Never ran" }[v.filter.last]}`, () => { v.filter = { ...v.filter, last: "all" }; })))
      .child(h_flex().id("fp-clear").h(24).px(6).items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted).hover((x) => x.bg(t.hover)).on_click((_e, cx) => { v.filter = { status: "all", last: "all" }; cx.notify(); }).child("Clear filters"))))
    .child(v_flex().id("auto-list").flex_1().min_h(0).overflow_y_scrollbar()
      .when(!v.loaded, (el) => el.child(skeleton(t)))
      .when(v.loaded && hit.length > 0, (el) => el
        .child(h_flex().px(24).gap(12).h(32).flex_none().items_center().border_b(1).border_color(t.border)
          .child(head("Name", COLS.name, "name")).child(head("Cadence", COLS.cadence)).child(head("Next run", COLS.next)).child(head("Last run", COLS.last, "last")).child(head("Status", COLS.status)).child(div().w(COLS.act).flex_none()))
        .children(hit.map(({ a, f }) => listRow(v, b, t, a, f, now))))
      .when(v.loaded && hit.length === 0, (el) => el.child(empty(v, b, t, v.autos.length > 0, q))));
}

function skeleton(t) {
  const bar = (w) => div().h(10).w(w).rounded(5).bg(t.raised);
  return v_flex().px(24).py(12).gap(18).children([0, 1, 2, 3].map(() => h_flex().gap(12).items_center().child(bar(220)).child(div().flex_1()).child(bar(120)).child(bar(80))));
}

/** Nothing to list: no automations (with the templates), or nothing that fits the search or filters. */
function empty(v, b, t, any, q) {
  if (any) return v_flex().px(24).py(40).gap(6).items_center()
    .child(div().text_size(14).child(q ? "No automations match your search" : "No automations match your filters"));
  return v_flex().px(24).py(32).gap(8).items_center()
    .child(div().text_size(14).child("No automations"))
    .child(div().text_size(12).text_color(t.muted).child(`Ask ${b.name} in chat to run something on a schedule or when something happens.`))
    .child(v_flex().w(560).pt(16).gap(8)
      .child(div().px(4).pb(2).text_size(14).font_medium().child("Start from a template"))
      .children(TEMPLATES.map((x) => v_flex().id(`et-${x.id}`).px(12).py(8).gap(4).rounded(6).border_1().border_color(t.border).bg(t.background).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => openAutomationEditor(b, null, x.id))
        .child(div().text_size(11).font_medium().text_color(t.muted).child(x.category.toUpperCase())).child(div().text_size(14).font_medium().child(x.label))
        .child(div().text_size(12).text_color(t.muted).child(x.description))))
      .child(h_flex().id("et-add").h(36).px(12).gap(8).items_center().rounded(8).border_1().border_color(t.input).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(13)
        .on_click(() => openAutomationEditor(b)).child(ic("plus", 14, t.foreground)).child("Add new")));
}

function filterMenu(v, t) {
  const n = (v.filter.status !== "all" ? 1 : 0) + (v.filter.last !== "all" ? 1 : 0);
  const radio = (key, field, value, label) => h_flex().id(`fl-${field}-${value}`).h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(13)
    .on_click((_e, cx) => { v.filter = { ...v.filter, [field]: value }; cx.notify(); }).child(div().w(14).child(v.filter[field] === value ? ic("check", 12, t.foreground) : div())).child(label);
  const list = v_flex().w(210).p(4).gap(1).rounded(8).border_1().border_color(t.border).bg(t.popover)
    .child(div().px(8).py(4).text_size(11).font_semibold().text_color(t.dim).child("Status"))
    .child(radio("a", "status", "all", "All")).child(radio("e", "status", "enabled", "Enabled")).child(radio("p", "status", "paused", "Paused"))
    .child(div().h(1).my(3).bg(t.border))
    .child(div().px(8).py(4).text_size(11).font_semibold().text_color(t.dim).child("Last run"))
    .child(radio("a", "last", "all", "All")).child(radio("f", "last", "failed", "Failed")).child(radio("s", "last", "succeeded", "Succeeded")).child(radio("n", "last", "never", "Never ran"))
    .when(n > 0, (el) => el.child(div().h(1).my(3).bg(t.border)).child(h_flex().id("fl-clear").h(28).px(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(13)
      .on_click((_e, cx) => { v.filter = { status: "all", last: "all" }; cx.notify(); }).child("Clear filters")));
  return Popover.new("auto-filter").open(v.fOpen).anchor("bottom_left").on_open_change((open, cx) => { v.fOpen = open; cx.notify(); })
    .trigger(h_flex().id("auto-filter-t").h(30).px(10).gap(6).items_center().rounded(7).border_1().border_color(n ? t.accent : t.input).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(12.5)
      .child(ic("filter", 13, n ? t.foreground : t.muted)).child("Filters").when(n > 0, (el) => el.child(div().text_size(11).text_color(t.muted).child(String(n))))).content(list);
}

function listRow(v, b, t, a, f, now) {
  const hover = v.hoverRow === a.file, pending = deleting().includes(`${b.slug}/${a.file}`);
  const lastText = !f.last ? "Never" : `${statusOf(f.last).label} ${relative(f.last.at, now)}`;
  const state = pending ? { kind: "deleting", label: "Deleting…" } : f.state;
  return h_flex().id(`row-${a.file}`).px(24).gap(12).h(40).flex_none().items_center().cursor_pointer().border_b(1).border_color(t.border)
    .bg(hover ? t.hover : CLEAR)
    .on_hover((inside, cx) => { if (inside) v.hoverRow = a.file; else if (v.hoverRow === a.file) v.hoverRow = null; cx.notify(); })
    .on_click((_e, cx) => go(v, { view: "detail", file: a.file, run: null }, cx))
    .child(cell(COLS.name, h_flex().gap(8).items_center().child(stateIcon(state, a.at != null ? "hourglass" : "calendar-clock", t))
      .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(a.enabled ? t.foreground : t.muted).child(a.name))
      .when(Boolean(f.wont), (el) => el.child(div().id(`wf-${a.file}`).tooltip(f.wont).child(ic("circle-alert", 12, ORANGE))))))
    .child(cell(COLS.cadence, div().truncate().text_size(12.5).text_color(t.muted).child(cadenceOf(a))))
    .child(cell(COLS.next, h_flex().gap(6).items_center().text_size(12.5).text_color(t.muted)
      .child(a.enabled ? div().truncate().child(f.nextAt ? upcomingShort(f.nextAt, now) : "—") : h_flex().gap(6).items_center().child(div().size(6).rounded(6).border_1().border_color(t.muted)).child("Paused"))))
    .child(cell(COLS.last, h_flex().gap(6).items_center().text_size(12.5).text_color(f.tone === "failed" ? t.ansi1 : t.muted)
      .when(Boolean(f.last), (el) => el.child(div().size(6).flex_none().rounded(6).bg(f.tone === "failed" ? t.ansi1 : t.dim))).child(div().truncate().child(lastText))))
    .child(cell(COLS.status, div().text_size(12.5).text_color(t.muted).child(f.live ? "Running" : a.enabled ? "Active" : "Paused")))
    .child(cell(COLS.act, div().on_click((_e, cx) => { cx.stop_propagation?.(); }).child(rowMenu(v, b, a, t, "list"))));
}

// ---- one automation ----

function health(v, b, t, a, f, now) {
  const failed = f.tone === "failed", runs = runsOf(v, a), done = runs.filter((r) => r.outcome === "completed").length;
  const cellOf = (id, label, value, detail, o = {}) => (o.go ? h_flex() : v_flex()).id(id).flex_1().min_w(0).px(16).py(12).gap(2).bg(t.background)
    .when(Boolean(o.go), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => o.go(cx)).flex_col())
    .child(div().text_size(12).text_color(t.muted).child(label))
    .child(h_flex().gap(8).items_center().text_size(16).font_semibold().text_color(failed && o.fail ? t.ansi1 : t.foreground)
      .when(Boolean(o.dot), (el) => el.child(div().size(8).flex_none().rounded(8).bg(o.dot))).child(div().min_w(0).truncate().child(value)))
    .when(Boolean(detail), (el) => el.child(div().text_size(12).text_color(t.muted).truncate().child(detail)));
  const last = f.live ? { value: "Running", detail: dateTimeRelative(f.live.at, now), dot: t.working } : f.last ? { value: statusOf(f.last).label, detail: dateTimeRelative(f.last.at, now), dot: failed ? t.ansi1 : f.tone === "succeeded" ? t.ansi2 : t.dim } : { value: "Not run yet" };
  const nextValue = !a.enabled ? "Paused" : f.nextAt ? relative(f.nextAt, now) : "—";
  return h_flex().rounded(8).border_1().border_color(t.border).overflow_hidden().gap(1).bg(t.border)
    .child(cellOf("hl-last", "Last run", last.value, last.detail, { dot: last.dot, fail: true, go: f.last || f.live ? (cx) => go(v, { view: "run", file: a.file, run: (f.live ?? f.last).id }, cx) : null }))
    .child(cellOf("hl-next", "Next run", nextValue, a.enabled && f.nextAt ? dateTime(f.nextAt) : null))
    .child(cellOf("hl-runs", "Runs", runs.length ? `${runs.length}` : "No runs", runs.length ? `${runs.length === 1 ? "1 run" : `${runs.length} runs`} · ${done} completed` : null));
}

const section = (title, t, ...kids) => v_flex().min_w(0).rounded(8).border_1().border_color(t.border)
  .child(h_flex().px(16).py(10).items_center().border_b(1).border_color(t.border).text_color(t.muted).child(cap(title, t))).children(kids);
const props_ = (rows, t) => div().px(16).py(12).flex().flex_col().gap(10).text_size(13)
  .children(rows.map(([k, val, tip]) => h_flex().gap(24).items_start().child(div().w(120).flex_none().text_color(t.muted).child(k)).child(div().flex_1().min_w(0).when(Boolean(tip), (el) => el.id(`pp-${k}`).tooltip(tip)).child(val))));

function recentRail(v, b, t, a, f) {
  const runs = runsOf(v, a);
  return section("Recent runs", t, ...(runs.length === 0 ? [div().px(16).py(12).text_size(13).text_color(t.muted).child("No runs yet.")] : [
    ...runs.slice(0, RAIL).map((r) => { const st = statusOf(r);
      return h_flex().id(`rr-${r.id}`).px(16).py(8).gap(8).items_center().border_b(1).border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(13)
        .on_click((_e, cx) => go(v, { view: "run", file: a.file, run: r.id }, cx))
        .child(runDot(st.tone, t))
        .child(div().flex_1().min_w(0).truncate().child(runLabel(r)).when(r.outcome !== "completed", (el) => el.child(div().ml(6).text_color(st.tone === "failed" ? t.ansi1 : t.muted).child(st.label))))
        .child(div().flex_none().text_size(12).text_color(t.muted).child(dateTime(r.at))); }),
    h_flex().id("rr-all").px(16).py(8).gap(4).items_center().cursor_pointer().hover((s) => s.bg(t.hover)).text_size(12).text_color(t.muted)
      .on_click((_e, cx) => go(v, { view: "runs", file: a.file, run: null }, cx)).child(`All ${runs.length} ${runs.length === 1 ? "run" : "runs"}`).child(ic("chevron-right", 13, t.muted))]));
}
const runDot = (tone, t) => (tone === "running" ? spinner(10, t.working) : div().size(8).flex_none().rounded(8).bg(tone === "failed" ? t.ansi1 : tone === "succeeded" ? t.ansi2 : tone === "skipped" ? ORANGE : t.dim));

function promptBox(v, t, a) {
  const long = a.prompt.length > 480 || a.prompt.split("\n").length > 8, open = v.fullPrompt;
  return section("Prompt", t, h_flex().px(16).py(12).child(div().flex_1().min_w(0).text_size(14)
    .when(long && !open, (el) => el.max_h(PROMPT_CLAMP).overflow_hidden()).child(a.prompt)),
    h_flex().px(8).py(6).gap(12).items_center().border_t(1).border_color(t.border).text_size(12).text_color(t.muted)
      .when(long, (el) => el.child(h_flex().id("pr-more").gap(4).items_center().cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { v.fullPrompt = !open; cx.notify(); }).child(open ? "Show less" : "Show more").child(ic(open ? "chevron-down" : "chevron-right", 12, t.muted))))
      .child(div().flex_1())
      .child(h_flex().id("pr-copy").gap(4).items_center().cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => copyPrompt(v, a, cx))
        .child(ic(v.copied ? "check" : "copy", 12, t.muted)).child(v.copied ? "Copied" : "Copy prompt")));
}

function copyPrompt(v, a, cx) {
  exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", a.prompt]).catch(() => {});
  v.copied = true; cx.notify();
  cx.timer.after(1600, (cx) => { v.copied = false; cx.notify(); });
}

function detailView(v, b, t, a) {
  const now = Date.now(), f = factsOf(b, a, v.recs, v.rooms, now), runs = runsOf(v, a), pending = deleting().includes(`${b.slug}/${a.file}`);
  const room = a.room ? v.rooms.find((g) => g.id === a.room) : null;
  const runsIn = a.room ? (room ? `${room.name} (group room)` : "A group room (no longer available)") : a.at != null || a.runsIn === "home" ? `${b.name}’s Chat` : "A new conversation each time";
  const agent = a.agent === "claude" ? "Claude Code" : S.agentName(S.agentOf(b));
  const results = a.room ? "Posted in the room, where the bot answers" : a.runsIn === "home" || a.at != null ? `The run happens in ${b.name}’s Chat` : a.react ? `A note in ${b.name}’s Chat, and ${b.name} reacts to it` : `A note in ${b.name}’s Chat`;
  const sched = a.at != null ? [["Runs once", dateTime(a.at)]] : [["Repeats", cadenceOf(a)], ["Missed-run grace", graceText(a.grace)],
    ["Precheck", a.precheck ? `Enabled, ${a.precheckTimeout}s` : "None", a.precheck || null]];
  const err = f.failed && f.last ? f.last.note : null;
  const btn = (id, icon, label, run, busy) => h_flex().id(id).h(30).px(10).gap(6).items_center().rounded(7).border_1().border_color(t.input).bg(t.raised).cursor_pointer().text_size(13).hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => run(cx)).child(ic(icon, 14, t.foreground)).child(label);
  return v_flex().flex_1().min_h(0)
    .child(pageBand(t, crumbs(v, t, [{ label: "Automations", go: { view: "list", file: null, run: null } }, { label: a.name }]), iconButton("auto-x", "x", t, () => close())))
    .child(v_flex().id("auto-detail").flex_1().min_h(0).overflow_y_scrollbar().px(24).pt(20).pb(24).gap(18)
      .child(h_flex().gap(12).items_start()
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(h_flex().gap(10).items_center().child(div().min_w(0).truncate().text_size(22).font_semibold().child(a.name))
            .child(h_flex().h(22).px(8).gap(6).flex_none().items_center().rounded(11).bg(a.enabled ? t.selected : CLEAR).border_1().border_color(a.enabled ? t.selected : t.input).text_size(12)
              .when(a.enabled && !f.wont, (el) => el.child(div().size(6).rounded(6).bg(t.ansi2))).child(pending ? "Deleting…" : a.enabled ? "Active" : "Paused")))
          .child(div().text_size(13).text_color(t.muted).child(`${cadenceOf(a)} · Bot · ${b.name}`))
          .when(Boolean(f.wont), (el) => el.child(h_flex().gap(6).items_center().text_size(12).text_color(t.muted).child(div().size(6).rounded(6).bg(ORANGE)).child(div().min_w(0).truncate().child(f.wont)))))
        .child(h_flex().gap(8).flex_none().items_center()
          .when(a.at == null, (el) => el.child(btn("d-toggle", a.enabled ? "pause" : "play", a.enabled ? "Pause" : "Resume", (cx) => act(v, `en-${a.file}`, () => setEnabled(b, a, !a.enabled), cx))))
          .child(btn("d-edit", "pencil", "Edit", () => openAutomationEditor(b, a.name)))
          .child(h_flex().id("d-run").h(30).px(10).gap(6).items_center().rounded(7).bg(t.solid).text_color(t.solid_foreground).text_size(13).font_medium().when(!v.busy[`run-${a.file}`], (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)))
            .when(Boolean(v.busy[`run-${a.file}`]), (el) => el.opacity(0.6)).on_click((_e, cx) => act(v, `run-${a.file}`, () => runNow(b, a), cx))
            .child(v.busy[`run-${a.file}`] ? spinner(14, t.solid_foreground) : ic("play", 14, t.solid_foreground)).child(v.busy[`run-${a.file}`] ? "Starting…" : "Run Now"))
          .child(rowMenu(v, b, a, t, "detail"))))
      .when(Boolean(err), (el) => el.child(v_flex().px(12).py(8).gap(2).rounded(8).border_1().border_color(t.ansi1).text_size(13).text_color(t.ansi1)
        .child(div().font_medium().child("Last run failed.")).child(div().child(err))))
      .child(health(v, b, t, a, f, now))
      .child(h_flex().gap(18).items_start()
        .child(v_flex().flex_1().min_w(0).gap(18)
          .child(promptBox(v, t, a))
          .child(h_flex().gap(16).items_start().child(div().flex_1().min_w(0).child(section("Schedule", t, props_(sched, t))))
            .child(div().flex_1().min_w(0).child(section("Execution", t, props_([["Agent", agent], ["Runs in", runsIn], ["Session", a.runsIn === "new" && !a.room && a.at == null ? "Fresh each run" : "Its chat’s session"], ["Results", results]], t))))))
        .child(div().w(300).flex_none().child(recentRail(v, b, t, a, f)))));
}

// ---- its runs ----

function runsView(v, b, t, a) {
  const runs = runsOf(v, a), done = runs.filter((r) => r.outcome === "completed").length;
  const head = (label, w) => (w ? div().w(w).flex_none() : div().flex_1().min_w(160)).text_size(11).font_medium().text_color(t.muted).child(label.toUpperCase());
  return v_flex().flex_1().min_h(0)
    .child(pageBand(t, crumbs(v, t, [{ label: "Automations", go: { view: "list", file: null, run: null } }, { label: a.name, go: { view: "detail", file: a.file, run: null } }, { label: "Runs" }]), iconButton("auto-x", "x", t, () => close())))
    .child(v_flex().flex_1().min_h(0).px(24).pt(20).pb(24).gap(12)
      .child(v_flex().gap(2).child(div().text_size(22).font_semibold().child("Runs")).child(div().text_size(13).text_color(t.muted).child(`${runs.length} ${runs.length === 1 ? "run" : "runs"} · ${done} completed`)))
      .child(v_flex().flex_1().min_h(0).rounded(8).border_1().border_color(t.border).overflow_hidden()
        .child(h_flex().px(12).py(6).gap(12).border_b(1).border_color(t.border).child(head("Run")).child(head("Result", 130)).child(head("Started", 160)).child(head("Took", 80)))
        .child(v_flex().id("auto-runs").flex_1().min_h(0).overflow_y_scrollbar()
          .when(runs.length === 0, (el) => el.child(div().px(12).py(24).text_size(13).text_color(t.muted).child("No runs yet.")))
          .children(runs.map((r) => { const st = statusOf(r);
            return h_flex().id(`run-${r.id}`).px(12).py(10).gap(12).items_center().border_b(1).border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(13)
              .on_click((_e, cx) => go(v, { view: "run", file: a.file, run: r.id }, cx))
              .child(div().flex_1().min_w(160).truncate().child(runLabel(r)))
              .child(h_flex().w(130).flex_none().gap(8).items_center().child(runDot(st.tone, t)).child(div().text_color(st.tone === "failed" ? t.ansi1 : t.foreground).child(st.label)))
              .child(div().w(160).flex_none().text_size(12).text_color(t.muted).child(dateTime(r.at)))
              .child(div().w(80).flex_none().text_size(12).text_color(t.muted).child(r.took ? tookText(r.took) : "—")); })))));
}

// ---- one run ----

function runView(v, b, t, a) {
  const runs = runsOf(v, a), i = runs.findIndex((r) => r.id === v.pg.run), r = runs[i] ?? null;
  const crumb = [{ label: "Automations", go: { view: "list", file: null, run: null } }, { label: a.name, go: { view: "detail", file: a.file, run: null } }];
  if (!r) return v_flex().flex_1().min_h(0).child(pageBand(t, crumbs(v, t, [...crumb, { label: "Run not found" }]), iconButton("auto-x", "x", t, () => close())))
    .child(v_flex().px(24).py(60).gap(8).items_center().child(div().text_size(16).font_semibold().child("This run no longer exists"))
      .child(div().text_size(13).text_color(t.muted).child("It was deleted or dropped from the retained run history."))
      .child(h_flex().gap(8).pt(8).child(button("rn-open", "Open automation", t, (cx) => go(v, { view: "detail", file: a.file, run: null }, cx), true)).child(button("rn-list", "Go to Automations", t, (cx) => go(v, { view: "list", file: null, run: null }, cx)))));
  const st = statusOf(r), newer = runs[i - 1] ?? null, older = runs[i + 1] ?? null, failed = st.tone === "failed", now = Date.now();
  const trigger = r.trigger === "scheduled" ? "Scheduled" : r.trigger === "once" ? "Wait over" : "Run now";
  const agent = a.agent === "claude" ? "Claude Code" : S.agentName(S.agentOf(b));
  const pending = Boolean(v.busy[`run-${a.file}`]);
  const step = (id, icon, label, target) => h_flex().id(id).size(28).items_center().justify_center().rounded(6).tooltip(label).when(Boolean(target), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => go(v, { view: "run", file: a.file, run: target.id }, cx))).when(!target, (el) => el.opacity(0.35)).child(ic(icon, 16, t.foreground));
  const output = r.output?.trim() ? r.output : r.outcome === "running" ? "The run is going on. Its output shows here when it ends." : r.note && !failed ? r.note : "No output content available.";
  const meta = [dateTimeRelative(r.at, now), agent, ...(r.truncated ? ["Latest saved output"] : []), trigger, ...(r.took ? [tookText(r.took)] : [])];
  return v_flex().flex_1().min_h(0)
    .on_key_down((e) => { if (e.modifiers?.control || e.modifiers?.platform || e.modifiers?.alt) return; if (e.key === "k" && newer) go(v, { view: "run", file: a.file, run: newer.id }); else if (e.key === "j" && older) go(v, { view: "run", file: a.file, run: older.id }); })
    .when(Boolean(v.fh), (el) => el.track_focus(v.fh))
    .child(pageBand(t, crumbs(v, t, [...crumb, { label: runLabel(r) }]), iconButton("auto-x", "x", t, () => close())))
    .child(v_flex().id("auto-run").flex_1().min_h(0).overflow_y_scrollbar().px(24).pt(20).pb(24).gap(16)
      .child(v_flex().gap(4)
        .child(h_flex().gap(10).items_center().child(div().min_w(0).truncate().text_size(22).font_semibold().child(runLabel(r)))
          .child(h_flex().h(22).px(8).gap(6).items_center().rounded(11).border_1().border_color(failed ? t.ansi1 : t.input).text_size(12).text_color(failed ? t.ansi1 : t.foreground).child(runDot(st.tone, t)).child(st.label))
          .child(div().flex_1())
          .child(h_flex().id("rn-rerun").h(30).px(10).gap(6).items_center().rounded(7).border_1().border_color(t.input).bg(t.raised).text_size(13).when(!pending, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
            .when(pending, (el) => el.opacity(0.6)).on_click((_e, cx) => act(v, `run-${a.file}`, () => runNow(b, a), cx)).child(pending ? spinner(14, t.foreground) : ic("refresh-cw", 14, t.foreground)).child("Rerun"))
          .child(step("rn-older", "chevron-left", "Older run", older)).child(step("rn-newer", "chevron-right", "Newer run", newer)))
        .child(div().text_size(13).text_color(t.muted).child(meta.join(" · "))))
      .when(failed || st.tone === "skipped", (el) => el.child(v_flex().px(12).py(8).gap(2).rounded(8).border_1().border_color(failed ? t.ansi1 : t.border).bg(failed ? CLEAR : t.raised).text_size(13).text_color(failed ? t.ansi1 : t.muted)
        .child(div().font_medium().child(failed ? "Run failed." : st.label)).child(div().child(r.note?.trim() || (failed ? "This run did not start, and no reason was recorded." : "No reason was recorded.")))))
      .when(r.outcome === "started", (el) => el.child(div().text_size(13).text_color(t.muted).child(r.note || "Launched.")))
      .child(section("Output", t, div().px(16).py(12).text_size(14).child(TextView.markdown(`run-out-${r.id}`, output).selectable()))));
}

// ---- the page ----

export function renderPage(v, t) {
  const b = v.who, a = current(v);
  const body = !b ? v_flex().flex_1() : v.pg.view === "list" || !a ? listView(v, b, t) : v.pg.view === "detail" ? detailView(v, b, t, a) : v.pg.view === "runs" ? runsView(v, b, t, a) : runView(v, b, t, a);
  return v_flex().id("auto-page").size_full().bg(t.surface).text_color(t.foreground).text_size(13).child(body);
}

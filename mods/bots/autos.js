// Automations on a bot's Home (Orca: bots/BotUpcomingRows.tsx, BotAutomationRowMenu.tsx), the delete
// question (role "autodelete") and the way into the page (`openAutomation`). The page itself is
// autos-page.js, the editor autos-edit.js, what they share autos-ui.js.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, checking } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import * as R from "./runs.js";
import { ORANGE, CLEAR, ic, button, spinner, iconButton } from "./ui.js";
import { menu, reviewDialog } from "./nav.js";
import { openAutomationPage, openAutomationEditor, factsOf, cadenceOf, upcomingShort, upcomingAt, waitTime, ranText, dateTime, relative, statusOf,
  hoverCard, stateIcon, runNow, setEnabled, requestDelete, deleteNow, deleting, skipDeleteAsk } from "./autos-ui.js";

export { initPage, renderPage } from "./autos-page.js";
export { initEdit, renderEdit } from "./autos-edit.js";

const CAP = 5;

/**
 * Opens the Automations page of bot `b`: its list, or (with `name`) that automation, at its failed
 * run when its newest run failed. `v`: the view that draws Home (it knows the runs).
 */
export function openAutomation(v, b, name) {
  const a = name ? (v?.autos ?? []).find((x) => x.name === name) : null;
  if (!a) { openAutomationPage(b, null, null); return; }
  const f = factsOf(b, a, v.records ?? [], v.groups ?? []);
  openAutomationPage(b, a.name, f.failed && f.last ? f.last.id : null);
}

// ---- the commands of an automation's menu ----

/** Answers `bots.auto-*` (a menu's pick) for the automation that menu was opened on (`v.autoMenu`). True when it was one. */
export function autoCommand(v, c, cx) {
  if (!c.startsWith("auto-")) return false;
  const m = v.autoMenu, b = v.bots?.find((x) => x.slug === m?.slug), a = b && (v.autos ?? []).find((x) => x.file === m.file);
  if (!b || !a) return true;
  const verb = c.slice(5);
  if (verb === "run") v.act(cx, () => runNow(b, a));
  else if (verb === "toggle") v.act(cx, () => setEnabled(b, a, !a.enabled));
  else if (verb === "open") openAutomation(v, b, a.name);
  else if (verb === "edit") openAutomationEditor(b, a.name);
  else if (verb === "delete") requestDelete(b, a);
  return true;
}

function openMenu(v, b, a) {
  v.autoMenu = { slug: b.slug, file: a.file };
  menu([["Run now", "auto-run"], [a.enabled ? "Pause" : "Resume", "auto-toggle"], ["Open on Automations page", "auto-open"], ["Delete", "auto-delete", true]]);
}

// ---- Home ----

/** What the hover card tells of an automation. */
function cardOf(b, a, f, now) {
  const facts = [{ label: "Cadence", text: cadenceOf(a) }];
  if (a.enabled && f.nextAt) facts.push({ label: "Next", text: upcomingAt(f.nextAt, now) });
  facts.push({ label: "Last run", text: f.last ? `${statusOf(f.last).label}, ${dateTime(f.last.at)} (${relative(f.last.at, now)})` : "Never" });
  facts.push({ label: "Runs in", text: a.room ? "A group room" : a.runsIn === "home" || a.at != null ? `${b.name}’s Chat` : "A new conversation each time" });
  return { state: f.state, facts };
}

/** The Automations section of a bot's Home: its header, then its rows (an array of elements). */
export function autosSection(v, b, t) {
  const now = Date.now(), look = W.lookOf(b), autos = v.autos ?? [], recs = v.records ?? [], groups = v.groups ?? [];
  const folded = v.foldOf(b, "autos"), hover = v.hoverAuto;
  const rows = [];
  // Memory upkeep and Look around come first, then schedules, then what it waits for.
  if (b.tidy && b.tidy !== "off") {
    const busy = v.running?.[b.slug] === "tidy";
    rows.push({ key: "tidy", name: "Tidy memory", icon: "archive", rank: 2, always: true, state: busy ? { kind: "running", label: "Tidying…" } : null,
      trail: busy ? "Tidying…" : v.tidy?.last ? `last ${ranText(v.tidy.last, now).replace(/^Ran /, "")}` : (b.tidy === "weekly" ? "Weekly" : "Nightly"),
      card: { state: busy ? { kind: "running", label: "Tidying…" } : null, facts: [{ label: "Cadence", text: `${b.tidy === "weekly" ? "Once a week" : "Each night"}, after 3 AM` }, { label: "Last", text: v.tidy?.last ? dateTime(v.tidy.last) : "Never" }] },
      actions: [["tidy-run", "play", "Tidy now", (cx) => v.background(b, "tidy", cx)], ...(v.tidy?.historyId ? [["tidy-review", "history", "Review the last tidy-up", () => reviewDialog(b.slug)]] : [])] });
  }
  if (look.on) {
    const busy = v.running?.[b.slug] === "look", due = W.nextLook(b), failedLook = Boolean(v.sugg?.lastFailure) && (v.sugg?.failures ?? 0) > 0;
    const state = busy ? { kind: "running", label: "Looking…" } : b.paused ? { kind: "alert", label: "Stopped", reason: `${b.name} is paused` }
      : failedLook ? { kind: "failed", label: "Failed", reason: v.sugg.lastFailure } : due && due - now < 120000 ? { kind: "alert", label: "Due now" } : null;
    rows.push({ key: "look", name: "Look around", icon: "eye", rank: 2, always: true, state, trouble: Boolean(state && state.kind !== "running"),
      trail: busy ? "Looking…" : state ? state.label : due ? upcomingShort(due, now) : "Paused",
      card: { state, facts: [{ label: "Cadence", text: `${W.LOOK_PRESETS.find((p) => p[0] === look.every)?.[1] ?? "Every few hours"}${look.weekdays ? ", weekdays" : ""}` }, ...(due ? [{ label: "Next", text: upcomingAt(due, now) }] : []),
        { label: "Last look", text: v.sugg?.looked ? dateTime(v.sugg.looked) : "Never" }] },
      actions: [["look-run", "play", "Look now", (cx) => (b.paused ? v.tell("Turn the bot on to look around.", cx) : v.background(b, "look", cx))], ["look-set", "sliders", "Look around settings", (cx) => v.tab("settings", cx)]] });
  }
  for (const a of autos) {
    const f = factsOf(b, a, recs, groups, now), wait = a.at != null, pending = deleting().includes(`${b.slug}/${a.file}`);
    const state = pending ? { kind: "deleting", label: "Deleting…" } : f.state;
    const rank = f.failed ? 0 : f.live ? 1 : !a.enabled ? 9 : wait ? 5 : 3;
    rows.push({ key: a.file, a, f, name: a.name, wait, rank, at: f.nextAt ?? a.at ?? Infinity, state, pending, trouble: f.failed || f.state?.kind === "alert",
      icon: wait ? "hourglass" : "calendar-clock", mark: f.mark,
      trail: wait ? waitTime(a.at, now) : !a.enabled ? "Paused" : f.live ? "Running" : f.nextAt ? upcomingShort(f.nextAt, now) : "—" });
  }
  rows.sort((x, y) => x.rank - y.rank || (x.at ?? 0) - (y.at ?? 0));

  const out = [];
  out.push(h_flex().id("sec-autos").h(28).px(8).mt(6).gap(6).flex_none().items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
    .on_hover((inside, cx) => { v.hoverAuto = inside ? "header" : v.hoverAuto === "header" ? null : v.hoverAuto; cx.notify(); })
    .on_click((_e, cx) => { v.setFold(b, "autos", !folded, cx); cx.notify(); })
    .child(ic(folded ? "chevron-right" : "chevron-down", 12, t.dim))
    .child(div().text_size(12).font_semibold().text_color(t.muted).child("Automations"))
    .child(div().flex_1())
    .child(iconButton("auto-add", "plus", t, () => openAutomationEditor(b)).tooltip("New automation")));

  const shown = rows.filter((r) => !folded || r.trouble || r.wait);
  const fixed = shown.filter((r) => r.always || r.wait), others = shown.filter((r) => !r.always && !r.wait);
  const cap = v.more?.autos ?? CAP, room = Math.max(0, cap - 0);
  const keep = new Set([...fixed, ...others.slice(0, folded ? others.length : room)]);
  const list = shown.filter((r) => keep.has(r));
  if (!folded && !rows.length) out.push(div().px(8).pb(4).text_size(12).text_color(t.dim).child(`No automations yet. Ask ${b.name} to set one up, or press + to add one.`));
  for (const r of list) out.push(rowOf(v, b, t, r, hover === r.key, now));
  if (!folded && others.length > room) {
    const paused = others.filter((r) => r.a && !r.a.enabled).length;
    out.push(h_flex().id("more-autos").h(26).pl(30).flex_none().items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { v.more = { ...(v.more ?? {}), autos: 100 }; cx.notify(); }).child(`All ${others.length} automations${paused ? ` · ${paused} paused` : ""}`));
  }
  return out;
}

function rowOf(v, b, t, r, hovered, now) {
  const a = r.a, card = r.card ?? cardOf(b, a, r.f, now);
  const sub = r.state?.kind === "alert" && a ? r.state.label : null;
  const hoverBtn = (id, icon, tip, run) => iconButton(id, icon, t, (cx) => { run(cx); }).tooltip(tip);
  const actions = a
    ? [r.wait ? hoverBtn(`auto-cancel-${r.key}`, "x", `Cancel waiting for ${a.name}`, () => deleteNow(b, a, true))
        : hoverBtn(`auto-toggle-${r.key}`, a.enabled ? "pause" : "play", a.enabled ? "Pause" : "Resume", (cx) => v.act(cx, () => setEnabled(b, a, !a.enabled))),
      ...(r.wait ? [] : [hoverBtn(`auto-more-${r.key}`, "ellipsis", "More", () => openMenu(v, b, a))])]
    : r.actions.map(([id, icon, tip, run]) => hoverBtn(`auto-${id}`, icon, tip, run));
  const body = h_flex().id(`auto-${r.key}`).h(28).px(8).gap(8).flex_none().items_center().rounded(6).cursor_pointer().bg(hovered ? t.hover : CLEAR)
    .on_hover((inside, cx) => { v.hoverAuto = inside ? r.key : v.hoverAuto === r.key ? null : v.hoverAuto; cx.notify(); })
    .on_click((_e, cx) => { if (a && !r.pending) openAutomation(v, b, a.name); else if (!a && r.key === "look") v.tab("settings", cx); })
    .when(Boolean(a), (el) => el.on_mouse_down("right", () => { if (!r.pending) openMenu(v, b, a); }))
    .child(stateIcon(r.state, r.mark === "ran" ? "circle-check" : r.icon, t))
    .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(a && !a.enabled ? t.muted : t.foreground).child(r.pending ? `${r.name}` : r.name))
    .when(Boolean(sub) && !hovered, (el) => el.child(ic("circle-alert", 12, ORANGE)))
    .when(!hovered && !r.pending, (el) => el.child(div().flex_none().text_size(11.5).text_color(r.state?.kind === "failed" ? t.ansi1 : t.dim).child(r.state?.kind === "failed" ? "Failed" : r.trail)))
    .when(r.pending, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child("Deleting…")))
    .when(hovered && !r.pending, (el) => el.children(actions));
  return r.pending ? body : hoverCard(`hc-${r.key}`, body, card, t);
}

// ---- the delete question ----

export function initAuto(v, cx) {
  const p = props() ?? {};
  v.who = null; v.a = null; v.never = false; v.busy = false;
  if (checking()) return;
  cx.spawn(async (cx) => {
    try { v.who = (await S.listBots()).find((b) => b.slug === p.slug) ?? null; v.a = v.who ? (await R.listAutomations(v.who)).find((x) => x.file === p.file) ?? null : null; } catch {}
    cx.notify();
  });
}

export function renderAuto(v, t) {
  const p = props() ?? {}, close = () => closeOverlay(p.overlay);
  const go = (_e, cx) => {
    if (v.busy) return;
    v.busy = true; cx.notify();
    if (v.never) skipDeleteAsk();
    cx.spawn(async (cx) => {
      if (v.who && v.a) await deleteNow(v.who, v.a);
      close();
    });
  };
  return v_flex().id("auto-del").size_full().bg(t.surface).text_color(t.foreground).text_size(13)
    .child(v_flex().px(20).pt(18).pb(4).gap(6).flex_none()
      .child(div().text_size(15).font_semibold().child("Delete automation?"))
      .child(div().text_size(12.5).text_color(t.muted).child(`“${p.name}” and its run history will be deleted. This can’t be undone.`)))
    .child(h_flex().id("auto-del-never").px(20).pt(10).gap(8).flex_1().items_start().cursor_pointer().on_click((_e, cx) => { v.never = !v.never; cx.notify(); })
      .child(div().mt(1).size(16).flex_none().rounded(4).border_1().border_color(t.input).bg(v.never ? t.solid : CLEAR).flex().items_center().justify_center().child(v.never ? ic("check", 12, t.solid_foreground) : div()))
      .child(div().text_size(12.5).child("Don’t ask again")))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().justify_end()
      .child(button("auto-del-no", "Cancel", t, () => { if (!v.busy) close(); }))
      .child(h_flex().id("auto-del-yes").h(26).px(10).gap(6).flex_none().items_center().rounded(7).border_1().border_color(t.ansi1).bg(t.ansi1).text_color("#ffffff").text_size(12).font_medium()
        .when(!v.busy, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click(go)).when(v.busy, (el) => el.opacity(0.6))
        .when(v.busy, (el) => el.child(spinner(12, "#ffffff"))).child(v.busy ? "Deleting…" : "Delete")));
}

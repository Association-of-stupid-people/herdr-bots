// The mod's dialogs and its popup menu, each a copy of the view opened as an overlay (nav.js):
// New bot, Bot templates, a menu, a question (one or several lines), Snooze until, a group's
// members, the last tidy-up's review, handing a space to a bot, and bringing a bot from another app.
// `v` is that copy (main.js); its state lives on it.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { home, props, run, shared, setShared, closeOverlay, checking, knownAgents, spaces, panes, terminals, pickFolder, notify } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import * as M from "./memory.js";
import * as G from "./groups.js";
import { mail } from "./mail.js";
import { slugify, templateSoul, proposalSoul } from "./bot.js";
import { createBot, importExport, EXPORT_PROMPT, nameFromExport } from "./create.js";
import { CLEAR, MASCOTS, TILES, QUICK, ic, picture, button, iconButton, small, pills, label, lookOf, isDark, dayTime, copyWorked, setupCard } from "./ui.js";
import { openPanel, openRoom, newBotDialog, templatesDialog } from "./nav.js";
import { faces } from "./side.js";
import { picker } from "./pictures.js";
import * as H from "./harness.js";
import { initPicker, look, pickerFrame, modelsIn } from "./harnessview.js";

export const DIALOGS = ["new", "templates", "menu", "ask", "snooze", "group", "review", "hand", "importapp", "harness"];
const close = () => closeOverlay(props()?.overlay);
/** Hands a dialog's answer back to the copy that asked (main.js `ask`). */
const answer = (value) => { setShared("bots.answer", { id: props()?.id, value, n: Date.now() }); close(); };
const field = (state, t, h = 34) => div().h(h).px(10).flex().items_center().rounded(8).border_1().border_color(t.input).bg(t.background).child(Input.new(state).h_full().w_full().text_size(13));
const frame = (id, t) => v_flex().id(id).size_full().bg(t.surface).text_color(t.foreground).text_size(13);
const head = (title, t, detail) => v_flex().px(20).pt(18).pb(4).gap(4).flex_none()
  .child(div().text_size(15).font_semibold().child(title)).when(Boolean(detail), (el) => el.child(div().text_size(12.5).text_color(t.muted).child(detail)));

// ---- snooze times (Orca: bot-item-snooze.ts) ----

const two = (n) => String(n).padStart(2, "0");
const clock = (d) => `${d.getHours() % 12 || 12}:${two(d.getMinutes())} ${d.getHours() < 12 ? "AM" : "PM"}`;
/** A snooze time as its menu shows it: "6:00 PM" today, "Thu 9:00 AM" within six days, else "Nov 30, 9:00 AM". */
export function whenLabel(ms, now = Date.now()) {
  const d = new Date(ms), n = new Date(now);
  if (d.toDateString() === n.toDateString()) return clock(d);
  if (ms - now < 6 * 86400000) return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${clock(d)}`;
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} ${d.getDate()}, ${clock(d)}`;
}
/** The snooze choices: [{ key, label, at }]. After 5 PM, "Later today" becomes "In 3 hours" (on the hour). `week`: with "In a week". */
export function snoozePresets(now = new Date(), week = false) {
  const at = (days, h) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d.getTime(); };
  const later = now.getHours() >= 17
    ? { key: "later", label: "In 3 hours", at: (() => { const d = new Date(now.getTime() + 3 * 3600000); if (d.getMinutes() || d.getSeconds()) d.setHours(d.getHours() + 1, 0, 0, 0); return d.getTime(); })() }
    : { key: "later", label: "Later today", at: at(0, 18) };
  const toMonday = ((8 - now.getDay()) % 7) || 7; // on a Monday: the next one
  return [later, { key: "tomorrow", label: "Tomorrow", at: at(1, 9) }, { key: "monday", label: "Monday", at: at(toMonday, 9) }, ...(week ? [{ key: "week", label: "In a week", at: at(7, 9) }] : [])];
}

// ---- starting each role ----

export function initDialog(v, cx) {
  const role = v.role, p = props() ?? {};
  // Its content fades in a moment after the overlay itself is there.
  v.arrived = checking();
  if (!checking()) cx.timer.after(20, (cx) => { v.arrived = true; cx.notify(); });
  if (role === "new") initNew(v, cx);
  else if (role === "harness") initHarness(v, cx);
  else if (role === "templates") {
    v.list = []; v.category = "all"; v.at = null;
    v.search = InputState.new({ placeholder: "Search templates", value: "" });
    v.search.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    v.loading = true;
    cx.spawn(async (cx) => {
      try { v.list = (await v.templates()).templates; v.at = v.list[0]?.id ?? null; }
      finally { v.loading = false; cx.notify(); }
    });
    cx.timer.after(400, (cx) => cx.notify()); cx.timer.after(1200, (cx) => cx.notify());
  } else if (role === "ask") {
    v.text = p.lines ? TextareaState.new({ placeholder: p.placeholder ?? "", value: p.value ?? "" }) : InputState.new({ placeholder: p.placeholder ?? "", value: p.value ?? "" });
    if (p.lines) v.text.set_auto_grow(p.lines, p.lines + 4);
    v.text.on("change", (_e, cx) => cx.notify());
    if (!p.lines) v.text.on("submit", () => { const value = v.text.value().trim(); if (value || !p.required) answer(value); });
    if (checking()) return;
    v.text.focus(); cx.timer.after(300, () => v.text.focus());
  } else if (role === "snooze") {
    const t = new Date(Date.now() + 86400000);
    v.date = InputState.new({ placeholder: "YYYY-MM-DD", value: `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())}` });
    v.time = InputState.new({ placeholder: "HH:MM", value: "09:00" });
    v.date.on("change", (_e, cx) => cx.notify()); v.time.on("change", (_e, cx) => cx.notify());
  } else if (role === "group") {
    v.picked = []; v.group = null; v.busy = false; v.all = [];
    v.gName = InputState.new({ placeholder: "Name your group", value: "" });
    v.gName.on("change", (_e, cx) => { v.named = true; cx.notify(); });
    v.gFilter = InputState.new({ placeholder: "Filter bots", value: "" });
    v.gFilter.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    v.loading = true;
    cx.spawn(async (cx) => {
      try {
        v.all = await S.listBots(); for (const b of v.all) v.purpose[b.slug] = await S.purposeOf(b);
        if (p.group) {
          v.group = (await G.listGroups()).find((g) => g.id === p.group) ?? null;
          if (v.group) { v.picked = v.group.members.filter((s) => v.all.some((b) => b.slug === s)); v.gName.set_value(v.group.name); v.named = true; }
          else v.note = "This group is gone. Close this and pick another.";
        }
      } catch (e) { v.note = `Couldn't read your bots: ${e?.message ?? e}`; }
      v.loading = false;
      cx.notify();
    });
    cx.timer.after(400, (cx) => cx.notify()); cx.timer.after(1200, (cx) => cx.notify());
  } else if (role === "review") {
    v.tidy = null; v.row = null; v.who = null; // `bot` is the view's own getter
    if (checking()) return;
    v.loading = true;
    cx.spawn(async (cx) => {
      try {
        v.who = (await S.listBots()).find((b) => b.slug === p.slug) ?? null;
        if (v.who) { v.tidy = await W.tidyState(v.who); v.row = (await M.history(v.who)).find((r) => r.id === v.tidy?.historyId) ?? null; }
      } catch (e) { v.note = `Couldn't read the tidy-up: ${e?.message ?? e}`; }
      v.loading = false;
      cx.notify();
    });
  } else if (role === "hand") {
    v.all = []; v.to = p.space?.bot ?? null; v.space = spaces().find((s) => s.active)?.id ?? spaces()[0]?.id ?? null; v.busy = false;
    v.goal = InputState.new({ placeholder: "e.g. get it merged by Friday", value: "" });
    if (checking()) return;
    v.loading = true;
    cx.spawn(async (cx) => {
      try { v.all = await S.listBots(); } catch (e) { v.note = `Couldn't read your bots: ${e?.message ?? e}`; }
      v.loading = false;
      if (!v.to) v.to = v.all[0]?.slug ?? null;
      cx.notify();
    });
    cx.timer.after(400, (cx) => cx.notify());
  } else if (role === "importapp") {
    v.folder = null; v.busy = false; v.copied = false;
    v.iName = InputState.new({ placeholder: "Name", value: "" });
    v.iName.on("change", (_e, cx) => cx.notify());
    v.iReply = TextareaState.new({ placeholder: "Paste what the old bot replied (optional)", value: "" });
    v.iReply.set_auto_grow(3, 6);
  }
}

export function renderDialog(v, t) {
  const drawn = { new: renderNew, templates: renderTemplates, menu: renderMenu, ask: renderAsk, snooze: renderSnooze, group: renderGroup, review: renderReview, hand: renderHand, importapp: renderImport, harness: renderHarness }[v.role](v, t);
  return drawn.opacity(v.arrived ? 1 : 0).transition("opacity", QUICK);
}

// ---- Harness and model ----

/** A bot's harness and model, picked from its settings or its composer; the panel takes the answer. */
function initHarness(v, cx) {
  v.picks = null; // the bot it is for
  const slug = props()?.slug; // read now: after a wait the props may be another copy's
  initPicker(v, cx);
  if (checking()) return;
  cx.spawn(async (cx) => {
    try { v.picks = (await S.listBots()).find((b) => b.slug === slug) ?? null; } catch {}
    cx.notify();
  });
}
function renderHarness(v, t) {
  const b = v.picks;
  return pickerFrame(v, t, {
    agent: b ? S.agentOf(b) : null, model: b?.model ?? "",
    detail: b ? `Another harness starts new conversations: those so far stay with ${S.agentName(S.agentOf(b))}. Soul, memory, items and automations carry over.` : null,
    onPick: (pick) => answer(pick), onClose: close,
  });
}

// ---- New bot ----

function initNew(v, cx) {
  const p = props() ?? {};
  v.agents = ["claude"]; v.busy = false; v.template = null; v.offer = p.offer ?? null; v.models = {}; v.picking = false; v.pic = {};
  v.form = { agent: "claude", model: "", effort: "", permission: "", mascot: MASCOTS[Math.floor(Math.random() * MASCOTS.length)], color: TILES[0][1], outfit: "", image: null };
  v.skillsOff = new Set();
  v.fName = InputState.new({ placeholder: "Name", value: v.offer?.name ?? "" });
  v.fName.on("change", (_e, cx) => cx.notify());
  v.fName.on("submit", (_e, cx) => create(v, cx));
  v.fAbout = TextareaState.new({ placeholder: "Who it is and what it does", value: v.offer ? proposalSoul({ ...v.offer, from: `Proposed by ${v.offer.byName}` }) : "" });
  v.fAbout.set_auto_grow(4, 10);
  v.fAbout.on("change", (_e, cx) => cx.notify());
  v.pic.hex = InputState.new({ placeholder: "#rrggbb", value: "" });
  v.pic.hex.on("change", (_e, cx) => cx.notify());
  v.harnessPage = false;
  initPicker(v, cx, { look: false });
  if (checking()) return;
  v.fName.focus();
  // The picture is drawn once it has loaded: look again shortly after opening.
  cx.timer.after(250, (cx) => { v.fName.focus(); cx.notify(); }); cx.timer.after(900, (cx) => cx.notify());
  cx.spawn(async (cx) => {
    try { v.bots = await S.listBots(); } catch {}
    try {
      const known = await knownAgents();
      S.registerAgents(known);
      const found = known.filter((a) => a.installed).map((a) => a.key);
      if (found.length) { v.agents = found; if (!found.includes(v.form.agent)) v.form.agent = found[0]; }
    } catch {}
    if (p.template) {
      v.template = (await v.templates()).templates.find((x) => x.id === p.template) ?? null;
      if (v.template) {
        v.fName.set_value(v.template.name);
        v.fAbout.set_value(templateSoul(v.template));
        if (MASCOTS.includes(v.template.mascot)) v.form.mascot = v.template.mascot;
      }
    }
    cx.notify();
  });
}

// What the person says the bot is: one line of at most 200 characters (the rest of the text is its soul).
const tooLong = (v) => (v.fAbout.value().split("\n")[0] ?? "").trim().length > 200;

function create(v, cx) {
  if (v.busy) return;
  if (!v.fName.value().trim()) { v.note = "Add a name"; cx.notify(); return; }
  if (tooLong(v)) { v.note = "Too long: keep what it is for to one line of 200 characters, and put the rest below it."; cx.notify(); return; }
  v.busy = true; v.note = null;
  cx.spawn(async (cx) => {
    try {
      const f = v.form, tp = v.template, all = tp ? await v.templates() : null;
      const slug = await createBot({ name: v.fName.value(), about: v.fAbout.value(), agent: f.agent, model: f.model, effort: f.effort, permission: savedMode(f),
        mascot: f.mascot, color: f.color, outfit: f.outfit, picture: f.image, template: tp, templates: all, skills: tp ? (tp.skills ?? []).filter((s) => !v.skillsOff.has(s)) : [] }, v.bots);
      if (v.offer) { const by = v.bots.find((b) => b.slug === v.offer.by); if (by) { try { await W.dropOffer(by, v.offer.id); } catch {} } }
      await H.remember(f.agent, f.model, S.put).catch(() => {});
      openPanel({ slug }, v.fName.value().trim()); // its view starts it: a bot marked `first` greets when first shown
      close();
      return;
    } catch (e) { v.note = `Couldn't create the bot: ${e?.message ?? e}`; }
    v.busy = false;
    cx.notify();
  });
}

// Claude's own default is left unsaid, as before. Elsewhere what the form showed is written down.
const savedMode = (f) => (f.agent === "claude" ? (f.permission === "edits" ? "" : f.permission) : H.modeOf(f, f.agent) ?? "");

function renderNew(v, t) {
  if (v.harnessPage) return pickerFrame(v, t, {
    agent: v.form.agent, model: v.form.model, fit: 440,
    onClose: (cx) => { v.harnessPage = false; cx.notify(); },
    onPick: ({ agent, model }, cx) => {
      if (agent !== v.form.agent) Object.assign(v.form, { effort: "", permission: "" });
      Object.assign(v.form, { agent, model });
      v.harnessPage = false;
      cx.notify();
    },
  });
  const f = v.form, name = v.fName.value().trim(), tp = v.template;
  const efforts = S.AGENTS[f.agent]?.efforts ?? null;
  const row = v.hrows.find((r) => r.key === f.agent);
  const picked = [S.agentName(f.agent), (row ? modelsIn(row) : S.AGENTS[f.agent]?.models ?? [["", "Default"]]).find(([id]) => id === f.model)?.[1] ?? (f.model || "Default")].join(" · ");
  const mode = H.modeOf(f, f.agent), words = H.modeWords(f.agent, mode, S.agentName(f.agent));
  const skills = tp?.skills ?? [], on = skills.filter((s) => !v.skillsOff.has(s)).length;
  const chip = (text) => h_flex().h(20).px(7).flex_none().items_center().rounded(20).bg(t.background).border_1().border_color(t.border).text_size(11).text_color(t.muted).child(text);
  return v_flex().id("new-bot").w_full().bg(t.surface).text_color(t.foreground).text_size(13)
    .child(h_flex().h(84).px(20).items_center().bg(f.color)
      .child(div().text_size(15).font_semibold().text_color(isDark(f.color) ? "#fafafa" : "#18181b").child(tp ? `New bot · ${tp.name}` : v.offer ? `New bot · Proposed by ${v.offer.byName}` : "New bot")))
    .child(v_flex().px(20).pb(20)
      .child(h_flex().mt(-28).gap(10).items_end()
        .child(div().id("new-face").p(3).flex_none().rounded(21).bg(t.surface).cursor_pointer().on_click((_e, cx) => { v.picking = !v.picking; cx.notify(); }).child(picture(f, 64)))
        .child(h_flex().pb(4).child(small("new-pic", v.picking ? "Done" : "Change picture", t, (cx) => { v.picking = !v.picking; cx.timer.after(300, (cx) => cx.notify()); cx.notify(); }))))
      .when(v.picking, (el) => el.child(div().pt(10).child(picker("new", f, t, (patch, cx) => { Object.assign(f, patch); cx.notify(); }, v.pic, name || "new"))))
      .child(label("NAME", t))
      .child(field(v.fName, t))
      .child(label("IDENTITY", t))
      .child(div().p(10).rounded(8).border_1().border_color(tooLong(v) ? t.ansi1 : t.input).bg(t.background).child(Textarea.new(v.fAbout).w_full().text_size(13)))
      .when(tooLong(v), (el) => el.child(div().pt(4).text_size(11.5).text_color(t.ansi1).child("Too long: the first line says what it is for, in up to 200 characters.")))
      .when(Boolean(tp), (el) => el.child(h_flex().pt(8).flex_wrap().gap(6)
        .when(skills.length > 0, (x) => x.child(chip(on === skills.length ? `${skills.length} ${skills.length === 1 ? "skill" : "skills"}` : `${on}/${skills.length} skills`)))
        .when((tp.schedules ?? []).length > 0, (x) => x.child(chip(`${tp.schedules.length} ${tp.schedules.length === 1 ? "schedule" : "schedules"}, turned off`)))
        .children((tp.connectors ?? []).map((c) => chip(`Needs ${{ github: "GitHub", slack: "Slack", linear: "Linear", google: "Google" }[c] ?? c}`)))
        .child(chip("Set up in first chat"))))
      .when(skills.length > 0, (el) => el.child(h_flex().pt(6).flex_wrap().gap(4).children(skills.map((s) => h_flex().id(`skill-${s}`).h(22).px(8).gap(4).items_center().rounded(6).cursor_pointer()
        .border_1().border_color(v.skillsOff.has(s) ? t.input : t.accent).text_size(11.5).text_color(v.skillsOff.has(s) ? t.dim : t.foreground)
        .on_click((_e, cx) => { if (v.skillsOff.has(s)) v.skillsOff.delete(s); else v.skillsOff.add(s); cx.notify(); })
        .child(ic(v.skillsOff.has(s) ? "circle" : "check", 11, v.skillsOff.has(s) ? t.dim : t.accent)).child(s)))))
      .child(label("RUNS ON THIS COMPUTER WITH", t))
      .child(h_flex().child(button("new-harness", `${picked}  ›`, t, (cx) => { v.harnessPage = true; look(v, cx); cx.notify(); })))
      .when(Boolean(efforts), (el) => el.child(div().pt(6).child(pills("new-effort", efforts, f.effort, t, (key, cx) => { f.effort = key; cx.notify(); }))))
      .when(mode != null, (el) => el.child(div().pt(6).child(pills("new-perm", S.PERMISSIONS.filter(([key]) => H.modesOf(f.agent).includes(key)).map(([key, text]) => [key, text]), mode, t, (key, cx) => { f.permission = key; cx.notify(); }))))
      .when(f.agent !== "claude", (el) => el.child(div().pt(5).text_size(11.5).text_color(t.dim).child(words)))
      .child(div().pt(12).text_size(11.5).text_color(t.dim).child(`Folder: ~/.herdr/bots/${name ? slugify(name) : "{name}"}`))
      .when(Boolean(v.note), (el) => el.child(div().pt(10).text_size(12).text_color(t.ansi1).child(v.note)))
      .children(setupCard(v, t, "new", f.agent).map((card) => div().pt(10).child(card)))
      .child(h_flex().pt(16).gap(8).items_center()
        .child(h_flex().id("to-templates").h(26).px(6).items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover))
          .on_click(() => { close(); templatesDialog(); }).child("Template"))
        .child(div().flex_1())
        .child(button("cancel", "Cancel", t, () => close()))
        .child(button("create", v.busy ? "Creating…" : "Create", t, (cx) => create(v, cx), true))));
}

// ---- Bot templates ----

function renderTemplates(v, t) {
  const CATS = [["all", "All"], ["coding", "Coding"], ["releases", "Releases & CI"], ["support", "Support & triage"], ["planning", "Planning & docs"], ["ops", "Ops"], ["personal", "Personal assistant"]];
  const typed = v.search.value().trim(), q = typed.toLowerCase();
  const list = v.list.filter((x) => (v.category === "all" || x.category === v.category) && (!q || x.name.toLowerCase().includes(q) || x.line.toLowerCase().includes(q)));
  const cur = list.find((x) => x.id === v.at) ?? list[0] ?? null;
  const use = (x) => { close(); newBotDialog(x.id); };
  const face = (x, size) => picture(MASCOTS.includes(x.mascot) ? x.mascot : MASCOTS[0], TILES[Math.max(0, MASCOTS.indexOf(x.mascot)) % 8][1], size);
  const part = (title, text) => v_flex().gap(2).child(div().text_size(10.5).font_semibold().text_color(t.dim).child(title)).child(div().text_size(12.5).child(text));
  return frame("templates", t)
    .child(h_flex().h(48).px(16).gap(8).flex_none().items_center().border_b(1).border_color(t.border)
      .child(div().flex_1().text_size(15).font_semibold().child("Bot templates"))
      .child(button("tpl-blank", "Blank bot", t, () => { close(); newBotDialog(); }))
      .child(iconButton("tpl-close", "x", t, () => close())))
    .child(h_flex().px(16).py(10).gap(8).flex_none().items_center()
      .child(div().w(220).h(30).px(8).flex().flex_none().items_center().rounded(7).border_1().border_color(t.input).child(Input.new(v.search).h_full().w_full().text_size(12.5)))
      .child(pills("tpl-cat", CATS, v.category, t, (key, cx) => { v.category = key; cx.notify(); })))
    .child(h_flex().flex_1().min_h(0)
      .child(v_flex().flex_1().min_w(0).h_full().overflow_y_scrollbar().px(10).pb(10).gap(2)
        .when(!list.length && Boolean(v.loading), (el) => el.child(div().p(12).text_size(13).text_color(t.muted).child("Loading…")))
        .when(!list.length && !v.loading, (el) => el.child(v_flex().p(12).gap(10).items_start()
          .child(div().text_size(13).text_color(t.muted).child(typed ? `No templates match “${typed}”` : "No templates here."))
          .when(Boolean(typed), (x) => x.child(h_flex().gap(8)
            .child(button("tpl-blank-for", `Blank bot for “${typed.slice(0, 30)}”`, t, () => { close(); newBotDialog(); }, true))
            .child(button("tpl-clear", "Clear search", t, (cx) => { v.search.set_value(""); cx.notify(); }))))))
        .children(list.map((x) => h_flex().id(`tpl-${x.id}`).px(8).py(7).gap(10).flex_none().items_center().rounded(8).cursor_pointer()
          .bg(cur?.id === x.id ? t.selected : CLEAR).hover((s) => s.bg(cur?.id === x.id ? t.selected : t.hover))
          .on_click((_e, cx) => { v.at = x.id; cx.notify(); })
          .child(face(x, 32))
          .child(v_flex().flex_1().min_w(0)
            .child(div().text_size(13).font_medium().truncate().child(x.name))
            .child(div().text_size(12).text_color(t.muted).truncate().child(x.line))))))
      .when(Boolean(cur), (el) => el.child(v_flex().w(330).flex_none().h_full().overflow_y_scrollbar().p(16).gap(12).border_l(1).border_color(t.border)
        .child(h_flex().gap(10).items_center().child(face(cur, 44)).child(div().flex_1().min_w(0).text_size(15).font_semibold().child(cur.name)))
        .child(div().text_size(12.5).text_color(t.muted).child(cur.firstChat))
        .child(part("WATCHES", cur.watches)).child(part("DOES", cur.does)).child(part("REPORTS", cur.reports))
        .when(cur.schedules.length > 0, (x) => x.child(part("SCHEDULES (TURNED OFF)", cur.schedules.map((s) => `${s.when}: ${s.what}`).join("\n"))))
        .when(cur.events.length > 0, (x) => x.child(part("NEEDS EVENTS HERDR DOESN'T HAVE", cur.events.map((e) => e.name).join("\n"))))
        .when(cur.skills.length > 0, (x) => x.child(part("SKILLS", cur.skills.join(", "))))
        .child(v_flex().p(10).gap(4).rounded(8).bg(t.background).text_size(12).text_color(t.muted).children(cur.example.map((line) => div().child(line))))
        .child(h_flex().child(button("tpl-use", "Use template", t, () => use(cur), true))))));
}

// ---- a popup menu: items = [[label, command, danger?, hint?]]; a null command is greyed out ----

function renderMenu(v, t) {
  const p = props() ?? {};
  return v_flex().id("bots-menu").w_full().p(6).bg(t.popover).text_color(t.foreground).text_size(12.5)
    .children((p.items ?? []).map(([text, command, danger, hint], n) => v_flex().id(`menu-${n}`).h(hint ? 46 : 30).px(9).justify_center().rounded(6)
      .text_color(!command ? t.dim : danger ? t.ansi1 : t.foreground)
      .when(Boolean(command), (el) => el.cursor_pointer().hover((s) => s.bg(t.selected)).on_click(() => { close(); run(`bots.${command}`); }))
      .child(div().truncate().child(text))
      .when(Boolean(hint), (el) => el.child(div().pl(14).text_size(11).text_color(t.dim).truncate().child(hint)))));
}

// ---- a question: one line or several ----

function renderAsk(v, t) {
  const p = props() ?? {}, value = v.text.value().trim();
  const over = p.max && value.length > p.max, ok = (value || !p.required) && !over;
  return frame("bots-ask", t)
    .child(head(p.title ?? "", t, p.detail))
    .child(v_flex().px(20).pt(8).flex_1().min_h(0)
      .when(Boolean(p.label), (el) => el.child(div().pb(5).text_size(11.5).text_color(t.dim).child(p.label)))
      .child(p.lines ? div().p(10).rounded(8).border_1().border_color(over ? t.ansi1 : t.input).bg(t.background).child(Textarea.new(v.text).w_full().text_size(13)) : field(v.text, t))
      .when(Boolean(p.hint) || over, (el) => el.child(div().pt(6).text_size(11.5).text_color(over ? t.ansi1 : t.dim).child(over ? `Keep it to ${p.max} characters.` : p.hint))))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().justify_end()
      .child(button("ask-no", p.cancel ?? "Cancel", t, () => close()))
      .child(h_flex().id("ask-yes").h(26).px(10).flex_none().items_center().rounded(7).border_1().border_color(p.danger ? t.ansi1 : t.solid).bg(p.danger ? t.ansi1 : t.solid)
        .text_color(p.danger ? "#ffffff" : t.solid_foreground).text_size(12).font_medium().when(ok, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click(() => answer(value)))
        .when(!ok, (el) => el.opacity(0.45)).child(p.ok ?? "Save")));
}

// ---- Snooze until ----

function renderSnooze(v, t) {
  const p = props() ?? {}, now = new Date();
  const typed = Date.parse(`${v.date.value().trim()}T${v.time.value().trim()}:00`);
  let at = Number.isFinite(typed) ? typed : NaN;
  if (Number.isFinite(at) && at <= Date.now()) at += 86400000 * Math.ceil((Date.now() - at) / 86400000 + 0.0001); // a time already past rolls forward
  const ok = Number.isFinite(at) && at - Date.now() <= 366 * 86400000;
  return frame("bots-snooze", t)
    .child(head("Snooze until", t, p.title))
    .child(v_flex().px(14).pt(6).gap(2).flex_1().min_h(0)
      .children(snoozePresets(now, true).map((s) => h_flex().id(`snooze-${s.key}`).h(34).px(8).gap(8).flex_none().items_center().rounded(7).cursor_pointer().hover((x) => x.bg(t.hover))
        .on_click(() => answer(s.at)).child(ic("clock", 13, t.muted)).child(div().flex_1().child(s.label)).child(div().text_size(12).text_color(t.dim).child(whenLabel(s.at)))))
      .child(div().px(8).pt(12).pb(5).text_size(11.5).text_color(t.dim).child("Custom time"))
      .child(h_flex().px(8).gap(8).items_center()
        .child(div().w(130).child(field(v.date, t, 30))).child(div().w(84).child(field(v.time, t, 30)))
        .child(div().flex_1().text_size(12).text_color(ok ? t.muted : t.ansi1).child(ok ? whenLabel(at) : Number.isFinite(at) ? "At most a year from now." : "A date and a time, like 2026-12-01 09:00.")))
      .child(div().px(8).pt(6).text_size(11.5).text_color(t.dim).child("Snoozing hides the item until then. The bot is not told.")))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().justify_end()
      .child(button("snooze-no", "Cancel", t, () => close()))
      .child(button("snooze-yes", "Snooze", t, () => { if (ok) answer(at); }, true)));
}

// ---- a group's members ----

function renderGroup(v, t) {
  const edit = Boolean(v.group), q = v.gFilter.value().trim().toLowerCase();
  const picked = v.picked.map((s) => v.all.find((b) => b.slug === s)).filter(Boolean);
  const suggestion = picked.length >= 2 ? G.suggestName(picked) : "", name = v.gName.value().trim();
  // Saved members first, then new picks in the order they were picked.
  const rows = [...v.all].filter((b) => !q || b.name.toLowerCase().includes(q)).sort((a, b) => (edit ? Number(v.group.members.includes(b.slug)) - Number(v.group.members.includes(a.slug)) : 0));
  const changed = !edit || name !== v.group.name || picked.length !== v.group.members.length || picked.some((b) => !v.group.members.includes(b.slug));
  const hint = picked.length < (edit ? 1 : 2) ? (edit ? "Pick a bot" : "Pick 2 or more bots") : !name ? "Name the group" : "";
  const lost = edit && v.group.reply?.kind === "bot" && !v.picked.includes(v.group.reply.bot) ? v.all.find((b) => b.slug === v.group.reply.bot) : null;
  const save = (cx) => {
    if (hint || v.busy || !changed) return;
    v.busy = true; v.note = null;
    cx.spawn(async (cx) => {
      try {
        if (edit) { await G.setMembers(v.group, name, picked, v.all); close(); return; }
        const g = await G.createGroup(name, picked);
        close(); openRoom(g.id, g.name);
        return;
      } catch (e) { v.note = String(e?.message ?? e); }
      v.busy = false; cx.notify();
    });
    cx.notify();
  };
  return frame("bots-group", t)
    .on_key_down((e, cx) => { if (e.key === "tab" && suggestion && !name) { v.gName.set_value(suggestion); cx.notify(); } })
    .child(head(edit ? "Manage members" : "New group", t, "Bots in a group share one room."))
    .child(h_flex().py(8).flex_none().justify_center().child(picked.length ? faces(picked, 112, t, t.surface) : div().size(112).rounded(24).bg(t.background)))
    .child(v_flex().px(20).flex_none()
      .child(field(v.gName, t))
      .when(Boolean(suggestion) && name !== suggestion, (el) => el.child(h_flex().id("group-suggest").pt(5).gap(6).items_center().cursor_pointer().text_size(11.5).text_color(t.muted)
        .on_click((_e, cx) => { v.gName.set_value(suggestion); cx.notify(); }).child(`Use “${suggestion}”`).child(div().px(4).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.dim).child("Tab"))))
      .child(h_flex().pt(12).pb(5).items_center().child(div().flex_1().text_size(11.5).font_semibold().text_color(t.dim).child("Members")).child(div().text_size(11.5).text_color(t.dim).child(`${picked.length} picked`)))
      .when(v.all.length > 10, (el) => el.child(div().pb(6).child(field(v.gFilter, t, 28)))))
    .child(v_flex().px(14).flex_1().min_h(0).overflow_y_scrollbar().gap(2)
      .when(Boolean(v.loading), (el) => el.child(div().px(6).py(8).text_size(12.5).text_color(t.muted).child("Loading…")))
      .children(rows.map((b) => {
        const on = v.picked.includes(b.slug);
        return h_flex().id(`group-${b.slug}`).h(44).px(6).gap(10).flex_none().items_center().rounded(8).cursor_pointer().bg(on ? t.selected : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
          .on_click((_e, cx) => { v.picked = on ? v.picked.filter((s) => s !== b.slug) : [...v.picked, b.slug]; cx.timer.after(300, (cx) => cx.notify()); cx.notify(); })
          .child(picture(lookOf(b), 30))
          .child(v_flex().flex_1().min_w(0).child(div().text_size(13).font_medium().truncate().child(b.name)).child(div().text_size(12).text_color(t.muted).truncate().child(v.purpose[b.slug] || " ")))
          .when(on, (el) => el.child(ic("check", 14, t.accent)));
      })))
    .when(Boolean(lost), (el) => el.child(div().px(20).pt(6).text_size(11.5).text_color(t.muted).child(`Removing ${lost.name} changes Replies to Only when mentioned.`)))
    .when(Boolean(v.note), (el) => el.child(div().px(20).pt(6).text_size(12).text_color(t.ansi1).child(v.note)))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().items_center()
      .when(edit, (el) => el.child(h_flex().id("group-delete").h(26).px(8).items_center().rounded(7).cursor_pointer().text_size(12).text_color(t.ansi1).hover((s) => s.bg(t.hover))
        .on_click(() => { close(); run(`bots.gdelete-${v.group.id}`); }).child("Delete group")))
      .child(div().flex_1().text_size(12).text_color(t.dim).child(hint))
      .child(button("group-no", "Cancel", t, () => close()))
      .child(button("group-yes", v.busy ? "Saving…" : edit ? "Save" : "Create", t, save, true).when(Boolean(hint) || !changed, (el) => el.opacity(0.45))));
}

// ---- the last tidy-up, reviewed ----

function renderReview(v, t) {
  const s = v.tidy?.summary, b = v.who;
  const group = (title, lines) => (lines.length ? v_flex().gap(4).child(div().text_size(11.5).font_semibold().text_color(t.dim).child(title))
    .children(lines.map((l) => div().pl(8).text_size(12.5).text_color(t.foreground).child(l))) : div());
  const strip = (l) => (M.looksSecret(l) ? "(a secret-looking line)" : String(l).replace(/^\s*[-*]\s+/, ""));
  const tidied = s ? [
    ...s.replaced.map((l) => `Marked replaced: ${strip(l)}`),
    ...Object.entries(s.filed ?? {}).map(([file, n]) => `Filed ${n} ${n === 1 ? "line" : "lines"} into ${file}`),
    ...(s.archived ? [`Moved ${s.archived} old ${s.archived === 1 ? "line" : "lines"} to memory/archive.md`] : []),
  ] : [];
  const undo = (cx) => {
    if (v.busy) return;
    v.busy = true;
    cx.spawn(async (cx) => {
      try { await M.undo(b, v.tidy.historyId); v.note = "Undone: MEMORY.md has its lines back."; v.row = { ...v.row, undone: true }; }
      catch (e) { v.note = String(e?.message ?? e); }
      v.busy = false;
      cx.notify();
    });
  };
  return frame("bots-review", t)
    .child(head("Last night’s tidy-up", t, v.loading ? "Loading…" : v.tidy?.last ? `${b?.name ?? ""} · ${dayTime(v.tidy.last)} · ${v.tidy.changes ?? 0} ${v.tidy.changes === 1 ? "change" : "changes"}` : "It hasn’t tidied yet."))
    .child(v_flex().px(20).pt(10).gap(14).flex_1().min_h(0).overflow_y_scrollbar()
      .when(Boolean(s), (el) => el.child(group("Learned from chats", (s?.learned ?? []).map(strip))).child(group("Tidied", tidied)))
      .when(Boolean(s) && !(s.learned ?? []).length && !tidied.length, (el) => el.child(div().text_size(12.5).text_color(t.muted).child("Nothing needed changing.")))
      .when(Boolean(v.tidy?.note), (el) => el.child(div().text_size(12).text_color(t.muted).child(v.tidy.note)))
      .when(Boolean(v.note), (el) => el.child(div().text_size(12).text_color(t.muted).child(v.note))))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().items_center()
      .when(Boolean(v.row) && !v.row.undone, (el) => el.child(button("review-undo", "Undo tidy-up", t, undo)))
      .child(button("review-history", "Open history", t, () => { close(); if (b) openPanel({ slug: b.slug, side: "memory", memory: "history" }, b.name); }))
      .child(div().flex_1())
      .child(button("review-done", "Done", t, () => close(), true)));
}

// ---- handing a space to a bot ----

// The space being handed over, as the dialog and the message describe it.
function handed(v) {
  const space = spaces().find((s) => s.id === v.space) ?? null;
  const tabs = new Set((space?.tabs ?? []).map((c) => c.id));
  const agents = panes().filter((p) => tabs.has(p.tab) && p.program?.agent).map((p) => ({ name: p.program.name, address: p.terminal, title: String(p.title ?? "").replace(/^[^\p{L}\p{N}]+/u, ""), status: terminals().find((x) => x.address === p.terminal)?.status ?? "open" }));
  return { space, agents, folder: panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space?.folder || "" };
}

/** Hands the picked space to the picked bot: the bot is told what it now looks after, and its view opens. */
export function handOver(v, cx) {
  const { space, agents, folder } = handed(v), to = v.all.find((b) => b.slug === v.to) ?? null;
  if (!space || !to || v.busy) return;
  v.busy = true;
  cx.spawn(async (cx) => {
    try {
      const goal = v.goal.value().trim();
      const list = agents.map((a) => `- ${a.name}${a.title ? ` "${a.title.slice(0, 80)}"` : ""} (${a.status}), terminal ${a.address}`).join("\n");
      await mail(to, `[Herdr handed over] ${space.name}\n[Herdr: your owner just handed you the workspace ${JSON.stringify(space.name)}${folder ? ` (folder ${folder}${space.machine ? `, on the machine ${space.machine}` : ""})` : ""}. It stays where it is; it is yours to look after now.${agents.length ? ` Its agents keep running:\n${list}\nTo see what one is doing, run \`hc read <terminal> --lines 80\`; to tell it something, \`hc send -- <terminal> "<your message>"\`.` : " It has no agents running."} Add an item for it.]\n\n${goal ? `Your owner's words:\n\n${goal}` : `Reply exactly: "I've taken over ${space.name} (${agents.length} ${agents.length === 1 ? "agent" : "agents"}). What should I do with it?"`}`);
      close(); openPanel({ slug: to.slug }, to.name);
      return;
    } catch (e) { v.note = String(e?.message ?? e); }
    v.busy = false; cx.notify();
  });
  cx.notify();
}

function renderHand(v, t) {
  const { space, agents } = handed(v);
  const about = !agents.length ? "It has no agents running." : agents.length === 1 ? "Its agent keeps running and works for the bot." : `Its ${agents.length} agents keep running and work for the bot.`;
  return frame("bots-hand", t)
    .child(head(space ? `Hand ${space.name} to a bot` : "Hand a space to a bot", t, about))
    .child(v_flex().px(20).pt(8).gap(4).flex_1().min_h(0).overflow_y_scrollbar()
      .child(div().pb(2).text_size(11.5).text_color(t.dim).child("Space"))
      .child(pills("hand-space", spaces().slice(0, 12).map((s) => [s.id, s.name]), v.space ?? "", t, (key, cx) => { v.space = key; cx.notify(); }))
      .child(div().pt(10).pb(2).text_size(11.5).text_color(t.dim).child(v.loading ? "Bot · Loading…" : "Bot"))
      .children(v.all.map((b) => h_flex().id(`hand-${b.slug}`).h(40).px(6).gap(10).flex_none().items_center().rounded(8).cursor_pointer().bg(v.to === b.slug ? t.selected : CLEAR)
        .hover((s) => s.bg(v.to === b.slug ? t.selected : t.hover)).on_click((_e, cx) => { v.to = b.slug; cx.notify(); })
        .child(picture(lookOf(b), 26)).child(div().flex_1().min_w(0).truncate().child(b.name)).when(v.to === b.slug, (el) => el.child(ic("check", 14, t.accent)))))
      .child(div().pt(10).pb(5).text_size(11.5).text_color(t.dim).child("What should it do with this? (optional)"))
      .child(field(v.goal, t))
      .when(Boolean(v.note), (el) => el.child(div().pt(6).text_size(12).text_color(t.ansi1).child(v.note))))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().justify_end()
      .child(button("hand-no", "Cancel", t, () => close()))
      .child(button("hand-yes", v.busy ? "Handing over…" : "Hand over", t, (cx) => handOver(v, cx), true)));
}

// ---- a bot from another app ----

function renderImport(v, t) {
  const name = v.iName.value().trim();
  const go = (cx) => {
    if (!v.folder || !name || v.busy) return;
    v.busy = true; v.note = null;
    cx.spawn(async (cx) => {
      try { const slug = await importExport(v.folder, v.iReply.value(), name, await S.listBots()); close(); openPanel({ slug }, name); return; }
      catch (e) { v.note = String(e?.message ?? e); }
      v.busy = false; cx.notify();
    });
    cx.notify();
  };
  const step = (n, title) => h_flex().gap(8).items_center().child(h_flex().size(18).rounded(18).flex_none().items_center().justify_center().bg(t.background).text_size(10.5).text_color(t.muted).child(String(n))).child(div().text_size(12.5).font_semibold().child(title));
  return frame("bots-import", t)
    .child(head("Bring a bot from another app", t, "The new bot reads the old one's files itself in its first turn, and tells you what it brought over."))
    .child(v_flex().px(20).pt(10).gap(8).flex_1().min_h(0).overflow_y_scrollbar()
      .child(step(1, "Paste this message into the old bot"))
      .child(div().p(10).rounded(8).bg(t.background).text_size(12).text_color(t.muted).child(EXPORT_PROMPT))
      .child(h_flex().child(button("import-copy", v.copied ? "Copied" : "Copy message", t, (cx) => cx.spawn(async (cx) => { v.copied = await copyWorked(EXPORT_PROMPT); cx.notify(); }))))
      .child(step(2, "Choose the folder it made, and paste its reply"))
      .child(h_flex().gap(8).items_center()
        .child(button("import-folder", v.folder ? "Change folder…" : "Choose folder…", t, (cx) => {
          if (v.picking) return; // one folder dialog at a time
          v.picking = true;
          cx.spawn(async (cx) => {
            try {
              const from = await pickFolder({ prompt: "Choose the old bot's export folder" });
              if (from) { v.folder = from; if (!v.iName.value().trim()) v.iName.set_value(nameFromExport(from)); }
            } catch (e) { v.note = `Couldn't choose a folder: ${e?.message ?? e}`; }
            v.picking = false;
            cx.notify();
          });
        }))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(v.folder ? v.folder.replace(home(), "~") : "~/Downloads/<its name>-export")))
      .child(div().p(10).rounded(8).border_1().border_color(t.input).bg(t.background).child(Textarea.new(v.iReply).w_full().text_size(12.5)))
      .child(div().pt(2).text_size(11.5).text_color(t.dim).child("Name of the new bot"))
      .child(field(v.iName, t))
      .when(Boolean(v.note), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(v.note))))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().justify_end()
      .child(button("import-no", "Cancel", t, () => close()))
      .child(button("import-yes", v.busy ? "Bringing it over…" : "Create bot", t, go, true).when(!v.folder || !name, (el) => el.opacity(0.45))));
}

export { notify };

// The mod's dialogs and its popup menu, each a copy of the view opened as an overlay (nav.js):
// New bot, Bot templates, a menu, a question (one or several lines), Snooze until, a group's
// members, the last tidy-up's review, handing a space to a bot, and bringing a bot from another app.
// `v` is that copy (main.js); its state lives on it.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { exec } from "./win.js";
import { home, props, run, shared, setShared, closeOverlay, checking, knownAgents, spaces, panes, terminals, pickFolder, notify } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import * as M from "./memory.js";
import * as G from "./groups.js";
import { mail } from "./mail.js";
import { slugify, templateSoul, proposalSoul } from "./bot.js";
import { createBot, importExport, EXPORT_PROMPT, nameFromExport } from "./create.js";
import { CLEAR, MASCOTS, TILES, QUICK, ic, picture, button, iconButton, small, pills, label, lookOf, isDark, dayTime } from "./ui.js";
import { openPanel, openRoom, newBotDialog, templatesDialog, renderMenu } from "./nav.js";
import { initHistory, renderHistory } from "./chats.js";
import { initTip, renderTip } from "./tips.js";
import { faces } from "./side.js";
import { initPage, renderPage, initEdit, renderEdit, initAuto, renderAuto } from "./autos.js";
import { picker } from "./pictures.js";
import { initSnooze, renderSnooze, whenLabel, snoozePresets } from "./snooze.js";
import { initHand, renderHand } from "./hand.js";

export { whenLabel, snoozePresets };

export const DIALOGS = ["new", "templates", "menu", "ask", "snooze", "group", "review", "hand", "importapp", "history", "tip", "autos", "autoedit", "autodelete"];
const close = () => closeOverlay(props()?.overlay);
/** Hands a dialog's answer back to the copy that asked (main.js `ask`). */
const answer = (value) => { setShared("bots.answer", { id: props()?.id, value, n: Date.now() }); close(); };
const field = (state, t, h = 34) => div().h(h).px(10).flex().items_center().rounded(8).border_1().border_color(t.input).bg(t.background).child(Input.new(state).h_full().w_full().text_size(13));
const frame = (id, t) => v_flex().id(id).size_full().bg(t.surface).text_color(t.foreground).text_size(13);
const head = (title, t, detail) => v_flex().px(20).pt(18).pb(4).gap(4).flex_none()
  .child(div().text_size(15).font_semibold().child(title)).when(Boolean(detail), (el) => el.child(div().text_size(12.5).text_color(t.muted).child(detail)));

// ---- starting each role ----

export function initDialog(v, cx) {
  const role = v.role, p = props() ?? {};
  // Its content fades in a moment after the overlay itself is there.
  v.arrived = checking();
  if (!checking()) cx.timer.after(20, (cx) => { v.arrived = true; cx.notify(); });
  if (role === "new") initNew(v, cx);
  else if (role === "history") initHistory(v, cx);
  else if (role === "tip") initTip(v, cx);
  else if (role === "autos") initPage(v, cx);
  else if (role === "autoedit") initEdit(v, cx);
  else if (role === "autodelete") initAuto(v, cx);
  else if (role === "templates") {
    v.list = []; v.category = "all"; v.at = null;
    v.search = InputState.new({ placeholder: "Search templates", value: "" });
    v.search.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    cx.spawn(async (cx) => { v.list = (await v.templates()).templates; v.at = v.list[0]?.id ?? null; cx.notify(); });
    cx.timer.after(400, (cx) => cx.notify()); cx.timer.after(1200, (cx) => cx.notify());
  } else if (role === "ask") {
    v.text = p.lines ? TextareaState.new({ placeholder: p.placeholder ?? "", value: p.value ?? "" }) : InputState.new({ placeholder: p.placeholder ?? "", value: p.value ?? "" });
    if (p.lines) v.text.set_auto_grow(p.lines, p.lines + 4);
    v.text.on("change", (_e, cx) => cx.notify());
    if (!p.lines) v.text.on("submit", () => { const value = v.text.value().trim(); if (value || !p.required) answer(value); });
    if (checking()) return;
    v.text.focus(); cx.timer.after(300, () => v.text.focus());
  } else if (role === "snooze") {
    initSnooze(v);
  } else if (role === "group") {
    v.picked = []; v.group = null; v.busy = false; v.all = [];
    v.gName = InputState.new({ placeholder: "Name your group", value: "" });
    v.gName.on("change", (_e, cx) => { v.named = true; cx.notify(); });
    v.gFilter = InputState.new({ placeholder: "Filter bots", value: "" });
    v.gFilter.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    cx.spawn(async (cx) => {
      try { v.all = await S.listBots(); for (const b of v.all) v.purpose[b.slug] = await S.purposeOf(b); } catch {}
      if (p.group) {
        v.group = (await G.listGroups()).find((g) => g.id === p.group) ?? null;
        if (v.group) { v.picked = v.group.members.filter((s) => v.all.some((b) => b.slug === s)); v.gName.set_value(v.group.name); v.named = true; }
      }
      cx.notify();
    });
    cx.timer.after(400, (cx) => cx.notify()); cx.timer.after(1200, (cx) => cx.notify());
  } else if (role === "review") {
    v.tidy = null; v.row = null; v.who = null; // `bot` is the view's own getter
    if (checking()) return;
    cx.spawn(async (cx) => {
      v.who = (await S.listBots()).find((b) => b.slug === p.slug) ?? null;
      if (v.who) { v.tidy = await W.tidyState(v.who); v.row = (await M.history(v.who)).find((r) => r.id === v.tidy?.historyId) ?? null; }
      cx.notify();
    });
  } else if (role === "hand") {
    initHand(v, cx, p);
  } else if (role === "importapp") {
    v.folder = null; v.busy = false; v.copied = false;
    v.iName = InputState.new({ placeholder: "Name", value: "" });
    v.iName.on("change", (_e, cx) => cx.notify());
    v.iReply = TextareaState.new({ placeholder: "Paste what the old bot replied (optional)", value: "" });
    v.iReply.set_auto_grow(3, 6);
  }
}

export function renderDialog(v, t) {
  const drawn = { new: renderNew, templates: renderTemplates, menu: renderMenu, ask: renderAsk, snooze: (v, t) => renderSnooze(v, t, { frame, head, answer, close, props }), group: renderGroup, review: renderReview, hand: (v, t) => renderHand(v, t, { frame, head, close, open: openPanel }), importapp: renderImport, history: renderHistory, tip: renderTip, autos: renderPage, autoedit: renderEdit, autodelete: renderAuto }[v.role](v, t);
  return drawn.opacity(v.arrived ? 1 : 0).transition("opacity", QUICK);
}

// ---- New bot ----

function initNew(v, cx) {
  const p = props() ?? {};
  v.agents = ["claude"]; v.busy = false; v.template = null; v.offer = p.offer ?? null; v.models = {}; v.picking = false; v.pic = {};
  v.form = { agent: "claude", model: "", effort: "", permission: "edits", mascot: MASCOTS[Math.floor(Math.random() * MASCOTS.length)], color: TILES[0][1], outfit: "", image: null };
  v.skillsOff = new Set();
  v.fName = InputState.new({ placeholder: "Name", value: v.offer?.name ?? "" });
  v.fName.on("change", (_e, cx) => cx.notify());
  v.fName.on("submit", (_e, cx) => create(v, cx));
  v.fAbout = TextareaState.new({ placeholder: "Who it is and what it does", value: v.offer ? proposalSoul({ ...v.offer, from: `Proposed by ${v.offer.byName}` }) : "" });
  v.fAbout.set_auto_grow(4, 10);
  v.fAbout.on("change", (_e, cx) => cx.notify());
  v.pic.hex = InputState.new({ placeholder: "#rrggbb", value: "" });
  v.pic.hex.on("change", (_e, cx) => cx.notify());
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
      const slug = await createBot({ name: v.fName.value(), about: v.fAbout.value(), agent: f.agent, model: f.model, effort: f.effort, permission: f.permission === "edits" ? "" : f.permission,
        mascot: f.mascot, color: f.color, outfit: f.outfit, picture: f.image, template: tp, templates: all, skills: tp ? (tp.skills ?? []).filter((s) => !v.skillsOff.has(s)) : [] }, v.bots);
      if (v.offer) { const by = v.bots.find((b) => b.slug === v.offer.by); if (by) { try { await W.dropOffer(by, v.offer.id); } catch {} } }
      openPanel({ slug }, v.fName.value().trim()); // its view starts it: a bot marked `first` greets when first shown
      close();
      return;
    } catch (e) { v.note = `Couldn't create the bot: ${e?.message ?? e}`; }
    v.busy = false;
    cx.notify();
  });
}

function renderNew(v, t) {
  const f = v.form, name = v.fName.value().trim(), tp = v.template;
  const models = v.models[f.agent] ?? S.AGENTS[f.agent]?.models ?? [["", "Default"]], efforts = S.AGENTS[f.agent]?.efforts ?? null;
  const skills = tp?.skills ?? [], on = skills.filter((s) => !v.skillsOff.has(s)).length;
  const chip = (text) => h_flex().h(20).px(7).flex_none().items_center().rounded(20).bg(t.background).border_1().border_color(t.border).text_size(11).text_color(t.muted).child(text);
  const pickAgent = (key, cx) => {
    f.agent = key; f.model = ""; f.effort = "";
    if (!v.models[key]) cx.spawn(async (cx) => { try { v.models[key] = await S.modelsOf(key); } catch {} cx.notify(); });
    cx.notify();
  };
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
      .child(pills("new-agent", v.agents.map((key) => [key, S.agentName(key)]), f.agent, t, pickAgent))
      .when(S.AGENTS[f.agent] != null, (el) => el.child(div().pt(6).child(pills("new-model", models, f.model, t, (key, cx) => { f.model = key; cx.notify(); }))))
      .when(Boolean(efforts), (el) => el.child(div().pt(6).child(pills("new-effort", efforts, f.effort, t, (key, cx) => { f.effort = key; cx.notify(); }))))
      .child(div().pt(6).child(pills("new-perm", S.PERMISSIONS.map(([key, text]) => [key, text]), f.permission, t, (key, cx) => { f.permission = key; cx.notify(); })))
      .child(div().pt(12).text_size(11.5).text_color(t.dim).child(`Folder: ~/.herdr/bots/${name ? slugify(name) : "{name}"}`))
      .when(Boolean(v.note), (el) => el.child(div().pt(10).text_size(12).text_color(t.ansi1).child(v.note)))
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
        .when(!list.length, (el) => el.child(v_flex().p(12).gap(10).items_start()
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

// ---- a popup menu: nav.js `menu` and `renderMenu` ----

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
        // A group that was made but could not be opened is kept: Retry opens it, it does not make another.
        const g = v.created ?? (v.created = await G.createGroup(name, picked));
        try { if (!(await G.readGroup(g))) throw new Error("gone"); close(); openRoom(g.id, g.name); return; }
        catch { v.note = `Created “${g.name}”, but couldn’t open it.`; }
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
      .child(button("group-yes", v.busy ? "Saving…" : v.created ? "Retry" : edit ? "Save" : "Create", t, save, true).when(Boolean(hint) || !changed, (el) => el.opacity(0.45))));
}

// ---- the last tidy-up, reviewed ----

function renderReview(v, t) {
  const s = v.tidy?.summary, b = v.who;
  const group = (title, lines) => (lines.length ? v_flex().gap(4).child(div().text_size(11.5).font_semibold().text_color(t.dim).child(title))
    .children(lines.map((l) => div().pl(8).text_size(12.5).text_color(t.foreground).child(l))) : div());
  const strip = (l) => (M.looksSecret(l) ? "(a secret-looking line)" : String(l).replace(/^\s*[-*]\s+/, ""));
  // Orca's BotTidyUpReview.tsx: merged first, then replaced, filed and moved.
  const tidied = s ? [
    ...(s.merged ? [`Merged ${s.merged} repeated ${s.merged === 1 ? "line" : "lines"}`] : []),
    ...s.replaced.map((l) => `Marked replaced: ${strip(l)}`),
    ...Object.entries(s.filed ?? {}).map(([file, n]) => `Filed ${n} ${n === 1 ? "line" : "lines"} into ${file}`),
    ...(s.archived ? [`Moved ${s.archived} old ${s.archived === 1 ? "line" : "lines"} to memory/archive.md`] : []),
  ] : [];
  const mins = Math.max(1, Math.round((s?.took ?? v.tidy?.took ?? 0) / 60000)), n = s?.chats ?? 0;
  const changes = v.tidy?.changes ?? 0;
  const meta = v.tidy?.last ? [dayTime(v.tidy.last), ...(s?.chats != null ? [`read ${n} ${n === 1 ? "chat" : "chats"}`] : []), `took ${mins} min`, `${changes} ${changes === 1 ? "change" : "changes"}`].join(" · ") : "It hasn’t tidied yet.";
  // A nightly run reads as last night's; one from Tidy now during the day doesn't.
  const title = v.tidy?.last && new Date(v.tidy.last).getHours() >= 9 ? "Last tidy-up" : "Last night’s tidy-up";
  const undo = (cx) => cx.spawn(async (cx) => {
    try { await M.undo(b, v.tidy.historyId); v.note = "Undone: MEMORY.md is back as it was before this tidy-up."; v.row = { ...v.row, undone: true }; }
    catch (e) { v.note = String(e?.message ?? e); }
    cx.notify();
  });
  // Done is the default action: Enter or Escape closes.
  return frame("bots-review", t).on_key_down((e, cx) => { if (e.key === "enter" || e.key === "escape") { cx.stop_propagation(); close(); } })
    .child(head(title, t, meta))
    .child(v_flex().px(20).pt(10).gap(14).flex_1().min_h(0).overflow_y_scrollbar()
      .when(Boolean(s), (el) => el.child(group("Learned from chats", (s?.learned ?? []).map(strip))).child(group("Tidied", tidied)))
      .when(Boolean(s) && !(s.learned ?? []).length && !tidied.length, (el) => el.child(div().text_size(12.5).text_color(t.muted).child("Nothing needed changing.")))
      .when(Boolean(v.row) && !v.row.undone, (el) => el.child(div().text_size(11.5).text_color(t.muted).child("Undo puts MEMORY.md back as it was before this tidy-up, all at once. The copies in topic files and the archive stay.")))
      .when(Boolean(v.tidy?.note), (el) => el.child(div().text_size(12).text_color(t.muted).child(v.tidy.note)))
      .when(Boolean(v.note), (el) => el.child(div().text_size(12).text_color(t.muted).child(v.note))))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().items_center()
      .when(Boolean(v.row) && !v.row.undone, (el) => el.child(button("review-undo", "Undo tidy-up", t, undo)))
      .child(button("review-history", "Open history", t, () => { close(); if (b) openPanel({ slug: b.slug, side: "memory", memory: "history" }, b.name); }))
      .child(div().flex_1())
      .child(button("review-done", "Done", t, () => close(), true)));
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
      .child(h_flex().child(button("import-copy", v.copied ? "Copied" : "Copy message", t, (cx) => { exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", EXPORT_PROMPT]).catch(() => {}); v.copied = true; cx.notify(); })))
      .child(step(2, "Choose the folder it made, and paste its reply"))
      .child(h_flex().gap(8).items_center()
        .child(button("import-folder", v.folder ? "Change folder…" : "Choose folder…", t, (cx) => cx.spawn(async (cx) => {
          const from = await pickFolder({ prompt: "Choose the old bot's export folder" });
          if (from) { v.folder = from; if (!v.iName.value().trim()) v.iName.set_value(nameFromExport(from)); }
          cx.notify();
        })))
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

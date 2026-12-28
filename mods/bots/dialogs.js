// The mod's dialogs and its popup menu, each a copy of the view opened as an overlay (nav.js):
// New bot, Bot templates, a menu, a question (one or several lines), Snooze until, a group's
// members, the last tidy-up's review, handing a space to a bot, and bringing a bot from another app.
// `v` is that copy (main.js); its state lives on it.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, TextareaState } from "gpui-base";
import { home, props, run, setShared, closeOverlay, checking, knownAgents, spaces, panes, terminals, pickFolder, notify } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import * as M from "./memory.js";
import * as G from "./groups.js";
import { mail } from "./mail.js";
import { templateSoul, proposalSoul } from "./bot.js";
import { createBot, importExport, EXPORT_PROMPT, nameFromExport, takenFolders, folderFor } from "./create.js";
import { MASCOTS, TILES, QUICK, ic, picture, lookOf, isDark, copyWorked, setupCard } from "./ui.js";
import { TEXT, SPACE, RADIUS, HEIGHT, tones, button, textField, dropdown, listRow, field, chip, menuState, menuList, dialogState, dialogFrame, loadingState, emptyState, windowSize } from "./kit.js";
import { openPanel, openRoom, menuRows } from "./nav.js";
import { faces } from "./side.js";
import * as H from "./harness.js";
import { initPicker, look, pickerFrame, modelsIn } from "./harnessview.js";
import { pickerRows } from "./pictures.js";
import { dayTime, upcoming } from "./time.js";
import { SCREENS, initScreen, drawScreen } from "./screens.js";

export const DIALOGS = ["new", "templates", "menu", "ask", "snooze", "group", "review", "hand", "importapp", "confirm", "harness", ...SCREENS];
const close = () => closeOverlay(props()?.overlay);
// Closed with nothing else taking over: the view that opened it takes the keyboard back. A dialog that
// leads somewhere (a new bot's chat, a room, the next dialog) uses `close`.
const dismiss = () => { close(); run("bots.back"); };
// Another dialog in this one's place is opened by the copy that lasts (main.js): one that a dialog opens
// itself never finishes reading its files once that dialog closes.
const replaceWith = (command) => { close(); run(`bots.${command}`); };
/** Hands a dialog's answer back to the copy that asked (main.js `ask`). */
const answer = (value) => { setShared("bots.answer", { id: props()?.id, value, n: Date.now() }); dismiss(); };
/** A field's ring needs to know where the keyboard is: note it on the view. */
function watch(v, state) {
  state.on("focus", (_e, cx) => { v.focused = state; cx.notify(); });
  state.on("blur", (_e, cx) => { if (v.focused === state) v.focused = null; cx.notify(); });
}
/** A one-line or (`opts.area`) several-line field of this dialog. */
const entry = (v, id, state, t, opts = {}) => textField(id, state, t, { ...opts, focused: v.focused === state });
const words = (t, text, more) => div().w_full().min_w(0).text_size(TEXT.sm).text_color(tones(t).sub).child(text).when(Boolean(more), more);
const problem = (t, text) => div().w_full().min_w(0).text_size(TEXT.sm).text_color(tones(t).danger).child(text);
const cancel = (id, t, text = "Cancel") => button(id, text, t, () => dismiss(), { kind: "ghost" });
/** Every dialog's frame: its own keyboard state, the close button, and Esc (the app's). */
const frame = (v, id, t, spec) => dialogFrame(id, t, { state: v.dlg, onClose: () => dismiss(), ...spec });

// ---- snooze times (Orca: bot-item-snooze.ts) ----

const two = (n) => String(n).padStart(2, "0");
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

// Where the keyboard starts: a field's state, else nowhere in particular.
const FIRST = { new: "fName", templates: "search", ask: "text", group: "gName", harness: "hq" };

export function initDialog(v, cx) {
  const role = v.role, p = props() ?? {};
  // Its content fades in a moment after the overlay itself is there.
  v.arrived = checking();
  if (!checking()) cx.timer.after(20, (cx) => { v.arrived = true; cx.notify(); });
  v.focused = null;
  if (role === "menu") {
    v.menu = menuState(cx, { resizes: false });
    if (!checking()) cx.timer.after(30, () => v.menu.focus.focus());
    return;
  }
  if (SCREENS.includes(role)) return initScreen(v, cx, () => v.templates());
  initFields(v, cx, role, p);
  const first = v[FIRST[role]];
  v.dlg = dialogState(cx, { focus: role === "confirm" ? "frame" : first });
  for (const x of [v.fName, v.fAbout, v.pic?.hex, v.hq, v.search, v.text, v.date, v.time, v.gName, v.gFilter, v.goal, v.iName, v.iReply]) if (x?.on) watch(v, x);
}

function initFields(v, cx, role, p) {
  if (role === "new") initNew(v, cx);
  else if (role === "harness") initHarness(v, cx);
  else if (role === "templates") {
    v.list = []; v.category = "all"; v.tplAt = null; v.catMenu = menuState(cx);
    v.search = InputState.new({ placeholder: "Search templates", value: "" });
    v.search.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    v.listing = true;
    cx.spawn(async (cx) => {
      try { v.list = (await v.templates()).templates; v.tplAt = (v.list.find((x) => x.id === p.at) ?? v.list[0])?.id ?? null; }
      finally { v.listing = false; cx.notify(); }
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
    v.members = []; v.group = null; v.busy = false; v.all = [];
    v.gName = InputState.new({ placeholder: "Name your group", value: "" });
    v.gName.on("change", (_e, cx) => { v.named = true; cx.notify(); });
    v.gFilter = InputState.new({ placeholder: "Filter bots", value: "" });
    v.gFilter.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    v.listing = true;
    cx.spawn(async (cx) => {
      try {
        v.all = await S.listBots(); for (const b of v.all) v.purpose[b.slug] = await S.purposeOf(b);
        if (p.group) {
          v.group = (await G.listGroups()).find((g) => g.id === p.group) ?? null;
          if (v.group) { v.members = v.group.members.filter((s) => v.all.some((b) => b.slug === s)); v.gName.set_value(v.group.name); v.named = true; }
          else v.note = "This group is gone. Close this and pick another.";
        }
      } catch (e) { v.note = `Couldn't read your bots: ${e?.message ?? e}`; }
      v.listing = false;
      cx.notify();
    });
    cx.timer.after(400, (cx) => cx.notify()); cx.timer.after(1200, (cx) => cx.notify());
  } else if (role === "review") {
    v.tidy = null; v.row = null; v.who = null; // `bot` is the view's own getter
    if (checking()) return;
    v.listing = true;
    cx.spawn(async (cx) => {
      try {
        v.who = (await S.listBots()).find((b) => b.slug === p.slug) ?? null;
        if (v.who) { v.tidy = await W.tidyState(v.who); v.row = (await M.history(v.who)).find((r) => r.id === v.tidy?.historyId) ?? null; }
      } catch (e) { v.note = `Couldn't read the tidy-up: ${e?.message ?? e}`; }
      v.listing = false;
      cx.notify();
    });
  } else if (role === "hand") {
    v.all = []; v.to = p.space?.bot ?? null; v.space = spaces().find((s) => s.active)?.id ?? spaces()[0]?.id ?? null; v.busy = false; v.spaceMenu = menuState(cx);
    v.goal = InputState.new({ placeholder: "e.g. get it merged by Friday", value: "" });
    if (checking()) return;
    v.listing = true;
    cx.spawn(async (cx) => {
      try { v.all = await S.listBots(); } catch (e) { v.note = `Couldn't read your bots: ${e?.message ?? e}`; }
      v.listing = false;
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

// Asks before something destructive. The app has one of its own, which says nothing when it is cancelled.
function renderConfirm(v, t) {
  const p = props() ?? {};
  const yes = () => { close(); run(p.command.name, p.command.args ?? {}); run("bots.back"); };
  // Enter confirms, as in the app's own, while the ring says so. On another button, Enter is that button's.
  return frame(v, "confirm", t, { title: p.title, body: [words(t, p.detail)],
    onKey: (e, cx) => { if (e.key === "enter" && !e.is_held) { cx.stop_propagation(); yes(); } },
    actions: [cancel("confirm-no", t), button("confirm-ok", "Confirm", t, yes, { kind: "primary", show: v.dlg.self.is_focused() ? "focus" : undefined })] });
}

export function renderDialog(v, t) {
  const drawn = { confirm: renderConfirm, new: renderNew, templates: renderTemplates, menu: renderMenu, ask: renderAsk, snooze: renderSnooze, group: renderGroup, review: renderReview, hand: renderHand, importapp: renderImport, harness: renderHarness, find: drawScreen, automations: drawScreen, chats: drawScreen }[v.role](v, t);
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
    onPick: (pick) => answer(pick), onClose: () => dismiss(), state: v.dlg, focused: v.focused === v.hq,
  });
}

// ---- New bot ----

function initNew(v, cx) {
  if (!checking()) cx.spawn(async (cx) => { v.taken = await takenFolders(); cx.notify(); });
  const p = props() ?? {};
  v.agents = ["claude"]; v.busy = false; v.template = null; v.offer = p.offer ?? null; v.models = {}; v.picking = false; v.pic = {};
  v.form = { agent: "claude", model: "", effort: "", permission: "", mascot: MASCOTS[Math.floor(Math.random() * MASCOTS.length)], color: TILES[0][1], outfit: "", image: null };
  v.skillsOff = new Set();
  v.menus = { agent: menuState(cx), model: menuState(cx), effort: menuState(cx), perm: menuState(cx) };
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

// The harness page takes the form's place, and hands the keyboard back when it goes.
function harnessPage(v, cx) { v.harnessPage = true; look(v, cx); v.hq.focus(); cx.notify(); }
function formAgain(v, cx) { v.harnessPage = false; v.fName.focus(); cx.notify(); }

function renderNew(v, t) {
  if (v.harnessPage) return pickerFrame(v, t, {
    agent: v.form.agent, model: v.form.model, fit: 440, state: v.dlg, focused: v.focused === v.hq,
    onClose: (cx) => formAgain(v, cx),
    onPick: ({ agent, model }, cx) => {
      if (agent !== v.form.agent) Object.assign(v.form, { effort: "", permission: "" });
      Object.assign(v.form, { agent, model });
      formAgain(v, cx);
    },
  });
  const f = v.form, name = v.fName.value().trim(), tp = v.template;
  const efforts = S.AGENTS[f.agent]?.efforts ?? null;
  const row = v.hrows.find((r) => r.key === f.agent);
  const picked = [S.agentName(f.agent), (row ? modelsIn(row) : S.AGENTS[f.agent]?.models ?? [["", "Default"]]).find(([id]) => id === f.model)?.[1] ?? (f.model || "Default")].join(" · ");
  const mode = H.modeOf(f, f.agent);
  const skills = tp?.skills ?? [], on = skills.filter((s) => !v.skillsOff.has(s)).length;
  const change = (cx) => { v.picking = !v.picking; cx.timer.after(300, (cx) => cx.notify()); cx.notify(); };
  const choose = (id, caption, menu, options, value, pick) => div().flex_1().min_w(160)
    .child(field(t, caption, dropdown(id, options, value, t, pick, { menu, fill: true, label: caption })));
  const set = (key) => (value, cx) => { f[key] = value; cx.notify(); };
  const pair = (...children) => h_flex().w_full().flex_wrap().gap(SPACE.sm).items_start().children(children);
  const title = tp ? `New bot · ${tp.name}` : v.offer ? `New bot · Proposed by ${v.offer.byName}` : "New bot";
  const ink = isDark(f.color) ? "#fafafa" : "#18181b";
  // The bot's own colour heads the dialog, with its face: what it will look like.
  const hero = h_flex().w_full().flex_wrap().gap(SPACE.md).pl(SPACE.lg).pr(48).py(SPACE.md).items_center().bg(f.color)
    .child(div().id("new-face").flex_none().cursor_pointer().on_click((_e, cx) => change(cx)).child(picture(f, 56)))
    .child(v_flex().flex_1().min_w(140).gap(SPACE.xs).items_start()
      .child(div().min_w(0).text_size(TEXT.lg).font_semibold().text_color(ink).child(title))
      .child(button("new-pic", v.picking ? "Done" : "Change picture", t, change, { size: "sm" })));
  const connectors = { github: "GitHub", slack: "Slack", linear: "Linear", google: "Google" };
  return frame(v, "new-bot", t, {
    title, hero, fit: 620,
    body: [
      ...(v.picking ? pickerRows("new", f, t, (patch, cx) => { Object.assign(f, patch); cx.notify(); }, v.pic, name || "new") : []),
      field(t, "Name", entry(v, "new-name", v.fName, t, { label: "Name" })),
      field(t, "Identity", entry(v, "new-about", v.fAbout, t, { area: true, label: "Identity",
        error: tooLong(v) ? "Too long: the first line says what it is for, in up to 200 characters." : undefined })),
      ...(tp ? [h_flex().w_full().flex_wrap().gap(SPACE.xs)
        .when(skills.length > 0, (x) => x.child(chip(t, on === skills.length ? `${skills.length} ${skills.length === 1 ? "skill" : "skills"}` : `${on}/${skills.length} skills`)))
        .when((tp.schedules ?? []).length > 0, (x) => x.child(chip(t, `${tp.schedules.length} ${tp.schedules.length === 1 ? "schedule" : "schedules"}, turned off`)))
        .children((tp.connectors ?? []).map((c) => chip(t, `Needs ${connectors[c] ?? c}`)))
        .child(chip(t, "Set up in first chat"))] : []),
      ...(skills.length > 0 ? [h_flex().w_full().flex_wrap().gap(SPACE.xs).children(skills.map((s) => {
        const off = v.skillsOff.has(s);
        return button(`skill-${s}`, s, t, (cx) => { if (off) v.skillsOff.delete(s); else v.skillsOff.add(s); cx.notify(); },
          { size: "sm", icon: off ? "circle" : "check", selected: !off, say: `Skill ${s}, ${off ? "off" : "on"}` });
      }))] : []),
      // The harness and its model are picked from what this computer has; only the modes that can be held are offered.
      pair(div().flex_1().min_w(160).child(field(t, "Harness and model",
        button("new-harness", picked, t, (cx) => harnessPage(v, cx), { say: `Harness and model: ${picked}` }))),
        ...(efforts ? [choose("new-effort", "Effort", v.menus.effort, efforts, f.effort, set("effort"))] : [])),
      ...(mode != null ? [pair(choose("new-perm", "Permission", v.menus.perm,
        S.PERMISSIONS.filter(([key]) => H.modesOf(f.agent).includes(key)).map(([key, text, hint]) => [key, text, f.agent === "claude" ? hint : undefined]), mode, set("permission")))] : []),
      ...(f.agent !== "claude" ? [words(t, H.modeWords(f.agent, mode, S.agentName(f.agent)))] : []),
      words(t, `Runs on this computer. Folder: ~/.herdr/bots/${name ? folderFor(name, v.taken) : "{name}"}`),
      ...(v.note ? [problem(t, v.note)] : []),
      ...setupCard(v, t, "new", f.agent),
    ],
    lead: button("to-templates", "Template", t, () => replaceWith("templates"), { kind: "ghost" }),
    actions: [cancel("cancel", t), button("create", "Create", t, (cx) => create(v, cx), { kind: "primary", loading: v.busy })],
  });
}

// ---- Bot templates ----

function renderTemplates(v, t) {
  const CATS = [["all", "All"], ["coding", "Coding"], ["releases", "Releases & CI"], ["support", "Support & triage"], ["planning", "Planning & docs"], ["ops", "Ops"], ["personal", "Personal assistant"]];
  const typed = v.search.value().trim(), q = typed.toLowerCase();
  const list = v.list.filter((x) => (v.category === "all" || x.category === v.category) && (!q || x.name.toLowerCase().includes(q) || x.line.toLowerCase().includes(q)));
  const cur = list.find((x) => x.id === v.tplAt) ?? list[0] ?? null;
  const use = (x) => replaceWith(`newfrom-${x.id}`);
  const blank = () => replaceWith("new");
  const face = (x, size) => picture(MASCOTS.includes(x.mascot) ? x.mascot : MASCOTS[0], TILES[Math.max(0, MASCOTS.indexOf(x.mascot)) % 8][1], size);
  const part = (title, text) => v_flex().w_full().gap(SPACE.hair).child(div().text_size(TEXT.xs).font_semibold().text_color(tones(t).sub).child(title)).child(div().w_full().min_w(0).text_size(TEXT.sm).child(text));
  const nothing = v.listing ? loadingState(t, { rows: 6, height: 44, id: "tpl-loading" })
    : emptyState(t, { id: "tpl-none", icon: "search", title: typed ? `No templates match “${typed}”` : "No templates here.",
      actions: typed ? [button("tpl-blank-for", `Blank bot for “${typed.slice(0, 30)}”`, t, blank, { kind: "primary" }),
        button("tpl-clear", "Clear search", t, (cx) => { v.search.set_value(""); v.search.focus(); cx.notify(); })] : [] });
  return frame(v, "templates", t, {
    title: "Bot templates",
    tools: [button("tpl-blank", "Blank bot", t, blank)],
    top: [div().flex_1().min_w(180).child(entry(v, "tpl-search", v.search, t, { icon: "search", label: "Search templates" })),
      div().w(200).flex_none().child(dropdown("tpl-cat", CATS, v.category, t, (key, cx) => { v.category = key; cx.notify(); }, { menu: v.catMenu, fill: true, label: "Category" }))],
    body: list.length ? list.map((x) => listRow(`tpl-${x.id}`, t, { leading: face(x, 32), title: x.name, sub: x.line, selected: cur?.id === x.id, onPress: (cx) => { v.tplAt = x.id; cx.notify(); } })) : [nothing],
    aside: cur ? { width: Math.min(320, Math.floor(windowSize().width * 0.42)), children: [
      h_flex().w_full().gap(SPACE.sm).items_center().child(face(cur, 44)).child(div().flex_1().min_w(0).text_size(TEXT.lg).font_semibold().child(cur.name)),
      words(t, cur.firstChat),
      part("Watches", cur.watches), part("Does", cur.does), part("Reports", cur.reports),
      ...(cur.schedules.length ? [part("Schedules (turned off)", cur.schedules.map((s) => `${s.when}: ${s.what}`).join("\n"))] : []),
      ...(cur.events.length ? [part("Needs events Herdr doesn’t have", cur.events.map((e) => e.name).join("\n"))] : []),
      ...(cur.skills.length ? [part("Skills", cur.skills.join(", "))] : []),
      v_flex().w_full().p(SPACE.sm).gap(SPACE.xs).rounded(RADIUS.md).bg(t.background).text_size(TEXT.sm).text_color(tones(t).sub).children(cur.example.map((line) => div().w_full().min_w(0).child(line))),
    ] } : undefined,
    actions: cur ? [button("tpl-use", "Use template", t, () => use(cur), { kind: "primary" })] : [],
  });
}

// ---- a popup menu: items = [[label, command, danger?, hint?]]; a null command is greyed out (the first line: a heading) ----

function renderMenu(v, t) {
  const items = menuRows(props()?.items);
  return menuList("bots-menu", items, t, { menu: v.menu, frameless: true, fill: true, maxHeight: 2000, onClose: () => close(),
    onPick: (x) => { close(); run(`bots.${x.key}`); } });
}

// ---- a question: one line or several ----

function renderAsk(v, t) {
  const p = props() ?? {}, value = v.text.value().trim();
  const over = p.max && value.length > p.max, ok = (value || !p.required) && !over;
  const input = entry(v, "ask-text", v.text, t, { area: Boolean(p.lines), label: p.label ?? p.title, error: over ? `Keep it to ${p.max} characters.` : undefined });
  return frame(v, "bots-ask", t, {
    title: p.title ?? "", detail: p.detail, fit: 400,
    body: [p.label ? field(t, p.label, input) : input, ...(p.hint && !over ? [words(t, p.hint)] : [])],
    actions: [cancel("ask-no", t, p.cancel ?? "Cancel"), button("ask-yes", p.ok ?? "Save", t, () => { if (ok) answer(value); }, { kind: p.danger ? "destroy" : "primary", disabled: !ok })],
  });
}

// ---- Snooze until ----

function renderSnooze(v, t) {
  const p = props() ?? {}, now = new Date();
  const typed = Date.parse(`${v.date.value().trim()}T${v.time.value().trim()}:00`);
  let at = Number.isFinite(typed) ? typed : NaN;
  if (Number.isFinite(at) && at <= Date.now()) at += 86400000 * Math.ceil((Date.now() - at) / 86400000 + 0.0001); // a time already past rolls forward
  const ok = Number.isFinite(at) && at - Date.now() <= 366 * 86400000;
  const says = ok ? upcoming(at) : Number.isFinite(at) ? "At most a year from now." : "A date and a time, like 2026-12-01 09:00.";
  return frame(v, "bots-snooze", t, {
    title: "Snooze until", detail: p.title, fit: 420,
    body: [
      snoozePresets(now, true).map((s) => listRow(`snooze-${s.key}`, t, { leading: ic("clock", 14, t.muted), title: s.label, meta: upcoming(s.at), say: `${s.label}, ${upcoming(s.at)}`, onPress: () => answer(s.at) })),
      field(t, "Custom time", h_flex().w_full().flex_wrap().gap(SPACE.sm).items_center()
        .child(div().w(140).child(entry(v, "snooze-date", v.date, t, { label: "Date" })))
        .child(div().w(96).child(entry(v, "snooze-time", v.time, t, { label: "Time" })))
        .child(div().flex_1().min_w(120).text_size(TEXT.sm).text_color(ok ? tones(t).sub : tones(t).danger).child(says))),
      words(t, "Snoozing hides the item until then. The bot is not told."),
    ],
    actions: [cancel("snooze-no", t), button("snooze-yes", "Snooze", t, () => { if (ok) answer(at); }, { kind: "primary", disabled: !ok })],
  });
}

// ---- a group's members ----

function renderGroup(v, t) {
  const edit = Boolean(v.group), q = v.gFilter.value().trim().toLowerCase();
  const picked = v.members.map((s) => v.all.find((b) => b.slug === s)).filter(Boolean);
  const suggestion = picked.length >= 2 ? G.suggestName(picked) : "", name = v.gName.value().trim();
  // Saved members first, then new picks in the order they were picked.
  const rows = [...v.all].filter((b) => !q || b.name.toLowerCase().includes(q)).sort((a, b) => (edit ? Number(v.group.members.includes(b.slug)) - Number(v.group.members.includes(a.slug)) : 0));
  const changed = !edit || name !== v.group.name || picked.length !== v.group.members.length || picked.some((b) => !v.group.members.includes(b.slug));
  const hint = picked.length < (edit ? 1 : 2) ? (edit ? "Pick a bot" : "Pick 2 or more bots") : !name ? "Name the group" : "";
  const lost = edit && v.group.reply?.kind === "bot" && !v.members.includes(v.group.reply.bot) ? v.all.find((b) => b.slug === v.group.reply.bot) : null;
  const save = (cx) => {
    if (hint || v.busy || !changed) return;
    v.busy = true; v.note = null;
    cx.spawn(async (cx) => {
      try {
        if (edit) { await G.setMembers(v.group, name, picked, v.all); dismiss(); return; }
        const g = await G.createGroup(name, picked);
        close(); openRoom(g.id, g.name);
        return;
      } catch (e) { v.note = String(e?.message ?? e); }
      v.busy = false; cx.notify();
    });
    cx.notify();
  };
  const suggest = suggestion && name !== suggestion;
  // The picture gives way first: in a short window the members need the room.
  const face = windowSize().height < 640 ? 48 : 88;
  return frame(v, "bots-group", t, {
    title: edit ? "Manage members" : "New group", detail: "Bots in a group share one room.",
    onTab: (cx) => { if (suggestion && !v.gName.value().trim()) { v.gName.set_value(suggestion); cx.notify(); } },
    top: [v_flex().w_full().gap(SPACE.sm)
      .child(h_flex().w_full().justify_center().child(picked.length ? faces(picked, face, t, t.surface) : h_flex().size(face).items_center().justify_center().rounded(RADIUS.lg).bg(t.raised).child(ic("users", 28, t.dim))))
      .child(entry(v, "group-name", v.gName, t, { label: "Group name" }))
      // Its place is kept before there is a name to suggest: the members under it don't move.
      .child(h_flex().id("group-suggest-slot").w_full().h(HEIGHT.sm).flex_none().gap(SPACE.sm).items_center()
        .when(Boolean(suggest), (x) => x.child(button("group-suggest", `Use “${suggestion}”`, t, (cx) => { v.gName.set_value(suggestion); v.gName.focus(); cx.notify(); }, { kind: "ghost", size: "sm" })))
        .when(Boolean(suggest) && !name, (x) => x.child(chip(t, "Tab"))))
      .child(h_flex().w_full().items_center().text_size(TEXT.xs).font_semibold().text_color(tones(t).sub)
        .child(div().flex_1().child("Members")).child(div().child(`${picked.length} picked`)))
      .when(v.all.length > 10, (el) => el.child(entry(v, "group-filter", v.gFilter, t, { icon: "search", label: "Filter bots" })))],
    body: [
      ...(v.listing ? [loadingState(t, { rows: 3, height: 44, id: "group-loading" })] : []),
      rows.map((b) => {
        const on = v.members.includes(b.slug);
        return listRow(`group-${b.slug}`, t, { leading: picture(lookOf(b), 30), title: b.name, sub: v.purpose[b.slug] || " ", selected: on,
          trailing: on ? ic("check", 14, t.accent) : undefined, reserve: 20, say: `${b.name}, ${on ? "picked" : "not picked"}`,
          onPress: (cx) => { v.members = on ? v.members.filter((s) => s !== b.slug) : [...v.members, b.slug]; cx.timer.after(300, (cx) => cx.notify()); cx.notify(); } });
      }),
      ...(lost ? [words(t, `Removing ${lost.name} changes Replies to Only when mentioned.`)] : []),
      ...(v.note ? [problem(t, v.note)] : []),
    ],
    lead: edit ? button("group-delete", "Delete group", t, () => { close(); run(`bots.gdelete-${v.group.id}`); }, { kind: "danger" }) : undefined,
    hint: hint || undefined,
    actions: [cancel("group-no", t), button("group-yes", edit ? "Save" : "Create", t, save, { kind: "primary", loading: v.busy, disabled: Boolean(hint) || !changed })],
  });
}

// ---- the last tidy-up, reviewed ----

function renderReview(v, t) {
  const s = v.tidy?.summary, b = v.who;
  const group = (title, lines) => (lines.length ? [v_flex().w_full().gap(SPACE.xs).child(div().text_size(TEXT.xs).font_semibold().text_color(tones(t).sub).child(title))
    .children(lines.map((l) => div().w_full().min_w(0).pl(SPACE.sm).text_size(TEXT.sm).child(l)))] : []);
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
      try { await M.undo(b, v.tidy.historyId); v.note = "Undone: MEMORY.md has its lines back."; v.row = { ...v.row, undone: true }; v.dlg.start.focus(); }
      catch (e) { v.note = String(e?.message ?? e); }
      v.busy = false;
      cx.notify();
    });
    cx.notify();
  };
  return frame(v, "bots-review", t, {
    title: "Last night’s tidy-up", fit: 360,
    detail: v.listing ? "Loading…" : v.tidy?.last ? `${b?.name ?? ""} · ${dayTime(v.tidy.last)} · ${v.tidy.changes ?? 0} ${v.tidy.changes === 1 ? "change" : "changes"}` : "It hasn’t tidied yet.",
    body: [
      ...(s ? [...group("Learned from chats", (s.learned ?? []).map(strip)), ...group("Tidied", tidied)] : []),
      ...(s && !(s.learned ?? []).length && !tidied.length ? [words(t, "Nothing needed changing.")] : []),
      ...(v.tidy?.note ? [words(t, v.tidy.note)] : []),
      ...(v.note ? [words(t, v.note)] : []),
    ],
    lead: h_flex().gap(SPACE.sm)
      .when(Boolean(v.row) && !v.row.undone, (el) => el.child(button("review-undo", "Undo tidy-up", t, undo, { loading: v.busy })))
      .child(button("review-history", "Open history", t, () => { close(); if (b) openPanel({ slug: b.slug, side: "memory", memory: "history" }, b.name); }, { kind: "ghost" })),
    actions: [button("review-done", "Done", t, () => dismiss(), { kind: "primary" })],
  });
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
  const all = spaces();
  return frame(v, "bots-hand", t, {
    title: space ? `Hand ${space.name} to a bot` : "Hand a space to a bot", detail: about, fit: 380,
    body: [
      field(t, "Space", all.length ? dropdown("hand-space", all.map((s) => [s.id, s.name]), v.space ?? "", t, (key, cx) => { v.space = key; cx.notify(); }, { menu: v.spaceMenu, fill: true, label: "Space" })
        : words(t, "No space is open.")),
      div().text_size(TEXT.xs).font_semibold().text_color(tones(t).sub).child(v.listing ? "Bot · Loading…" : "Bot"),
      v.all.map((b) => listRow(`hand-${b.slug}`, t, { leading: picture(lookOf(b), 24), title: b.name, selected: v.to === b.slug, reserve: 20,
        trailing: v.to === b.slug ? ic("check", 14, t.accent) : undefined, say: `${b.name}, ${v.to === b.slug ? "picked" : "not picked"}`,
        onPress: (cx) => { v.to = b.slug; cx.notify(); } })),
      field(t, "What should it do with this? (optional)", entry(v, "hand-goal", v.goal, t, { label: "What should it do with this?" })),
      ...(v.note ? [problem(t, v.note)] : []),
    ],
    actions: [cancel("hand-no", t), button("hand-yes", "Hand over", t, (cx) => handOver(v, cx), { kind: "primary", loading: v.busy, disabled: !space || !v.to })],
  });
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
  const step = (n, title) => h_flex().w_full().gap(SPACE.sm).items_center().child(h_flex().size(18).rounded(18).flex_none().items_center().justify_center().bg(t.background).text_size(TEXT.xs).text_color(tones(t).sub).child(String(n))).child(div().flex_1().min_w(0).text_size(TEXT.md).font_semibold().child(title));
  const choose = (cx) => {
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
  };
  return frame(v, "bots-import", t, {
    title: "Bring a bot from another app", detail: "The new bot reads the old one's files itself in its first turn, and tells you what it brought over.", fit: 460,
    body: [
      step(1, "Paste this message into the old bot"),
      div().w_full().min_w(0).p(SPACE.sm).rounded(RADIUS.md).bg(t.background).text_size(TEXT.sm).text_color(tones(t).sub).child(EXPORT_PROMPT),
      h_flex().w_full().child(button("import-copy", v.copied ? "Copied" : "Copy message", t, (cx) => cx.spawn(async (cx) => { v.copied = await copyWorked(EXPORT_PROMPT); cx.notify(); }), { icon: "copy" })),
      step(2, "Choose the folder it made, and paste its reply"),
      h_flex().w_full().flex_wrap().gap(SPACE.sm).items_center()
        .child(button("import-folder", v.folder ? "Change folder…" : "Choose folder…", t, choose, { icon: "folder" }))
        .child(div().flex_1().min_w(160).text_size(TEXT.sm).text_color(tones(t).sub).child(v.folder ? v.folder.replace(home(), "~") : "~/Downloads/<its name>-export")),
      entry(v, "import-reply", v.iReply, t, { area: true, label: "What the old bot replied" }),
      field(t, "Name of the new bot", entry(v, "import-name", v.iName, t, { label: "Name of the new bot" })),
      ...(v.note ? [problem(t, v.note)] : []),
    ],
    actions: [cancel("import-no", t), button("import-yes", "Create bot", t, go, { kind: "primary", loading: v.busy, disabled: !v.folder || !name })],
  });
}

export { notify };

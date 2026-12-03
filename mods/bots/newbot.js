// The New bot dialog (Orca: NewBotDialog): a band in the bot's tile color, its picture beside a bare heading
// name, what it is for, the agent it runs on, the parts a template brings, and Create (Ctrl/Cmd+Enter).
// Closing with the X asks before throwing a draft away. `v.nb` holds its state.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { props, closeOverlay, checking, shared, setShared } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import { proposalSoul, templateSoul } from "./bot.js";
import { createBot, freeName } from "./create.js";
import { MASCOTS, TILES, ic, picture, spinner, isDark } from "./ui.js";
import { openPanel, templatesDialog, importDialog } from "./nav.js";
import { picker, pickerState } from "./pictures.js";
import { agentState, loadAgents, agentField, computerField } from "./agentpick.js";
import { findImportSources, importNudge } from "./importsrc.js";
import { popover, toggle, partsChip, partRow, fieldLabel, SUBMIT_HINT, isSubmit } from "./widgets.js";

export const NAME_MAX = 64, IDENTITY_MAX = 1000, COUNTER_FROM = 800;
const close = () => closeOverlay(props()?.overlay);
const CONNECTORS = { github: "GitHub", slack: "Slack", linear: "Linear", google: "Google" };
const oneLine = (s) => String(s).replace(/\s+/g, " ").trim();
const sentence = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);
const lower = (s) => (/^(GitHub|Slack|Linear|Google|Herdr)\b/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));

/** What a template's bot watches, does and reports, as the sentences the identity box shows (Orca: proposalIdentity). */
export const identityOf = (p) => [p.watches ? `Watches ${lower(oneLine(p.watches))}` : null, p.does ? oneLine(p.does) : null, p.reports ? `Reports ${lower(oneLine(p.reports))}` : null]
  .filter(Boolean).map(sentence).join(" ");
/** The skill's one-line description, from its SKILL.md front matter. */
export const skillLine = (text) => /^description:\s*(.+)$/m.exec(String(text ?? ""))?.[1]?.trim() ?? "";

export function initNew(v, cx) {
  const p = props() ?? {};
  const offer = p.offer ?? null;
  const nb = v.nb = { busy: false, template: null, offer, bots: [], note: null, form: { agent: "claude", model: "", effort: "", permission: "edits", pinned: false,
    mascot: MASCOTS[Math.floor(Math.random() * MASCOTS.length)], color: TILES[0][1], outfit: "", image: null },
    skillsOff: new Set(), all: null, sources: [], tplText: null, ag: agentState(), leaving: false, picking: false };
  nb.name = InputState.new({ placeholder: "Name your bot", value: offer?.name ?? "" });
  nb.name.on("change", (_e, cx) => { if (nb.name.value().length > NAME_MAX) nb.name.set_value(nb.name.value().slice(0, NAME_MAX)); cx.notify(); });
  nb.name.on("submit", (_e, cx) => create(v, cx));
  nb.about = TextareaState.new({ placeholder: "What should it do? Describe its job, how it talks and what it must never do.", value: offer ? identityOf(offer) || offer.purpose : "" });
  nb.about.set_auto_grow(4, 9);
  nb.about.on("change", (_e, cx) => cx.notify());
  nb.opened = { name: offer?.name ?? "", about: nb.about.value() };
  if (checking()) return;
  nb.pic = pickerState(cx);
  nb.name.focus();
  cx.timer.after(250, (cx) => { nb.name.focus(); cx.notify(); }); cx.timer.after(900, (cx) => cx.notify());
  loadAgents(nb.ag, nb.form, cx);
  cx.spawn(async (cx) => {
    try { nb.bots = await S.listBots(); } catch {}
    nb.all = await v.templates();
    if (p.template) {
      nb.template = nb.all.templates.find((x) => x.id === p.template) ?? null;
      if (nb.template) {
        const tp = nb.template, text = identityOf(tp) || tp.line;
        nb.name.set_value(tp.name); nb.about.set_value(text);
        nb.opened = { name: tp.name, about: text };
        if (MASCOTS.includes(tp.mascot)) nb.form.mascot = tp.mascot;
      }
    }
    if (!nb.bots.length && shared("bots.nudge") !== "off") {
      try { nb.sources = await findImportSources(nb.bots); } catch {}
    }
    cx.notify();
  });
}

const dirty = (nb) => {
  const tp = nb.template, f = nb.form;
  return nb.name.value() !== nb.opened.name || nb.about.value() !== nb.opened.about || nb.skillsOff.size > 0 || Boolean(f.image) || f.pinned || f.model !== "" || f.effort !== "" || f.permission !== "edits" || (!tp && f.outfit !== "");
};

export function create(v, cx) {
  const nb = v.nb;
  if (nb.busy) return;
  const name = nb.name.value().trim(), text = nb.about.value().trim(), tp = nb.template, f = nb.form;
  if (!name) { nb.note = "Add a name"; cx.notify(); return; }
  if (text.length > IDENTITY_MAX) { nb.note = `Too long: keep what it is for to ${IDENTITY_MAX} characters.`; cx.notify(); return; }
  nb.busy = true; nb.note = null;
  cx.spawn(async (cx) => {
    try {
      // Untouched, a template's own lines seed SOUL.md; edited, the owner's text does.
      const same = tp && text === identityOf(tp);
      const offer = nb.offer, offered = offer && text === (identityOf(offer) || offer.purpose);
      const about = same ? templateSoul(tp) : offered ? proposalSoul({ ...offer, from: `Proposed by ${offer.byName}` }) : text;
      const slug = await createBot({ name: freeName(name, nb.bots), about, agent: f.agent, model: f.model, effort: f.effort, permission: f.permission === "edits" ? "" : f.permission,
        mascot: f.mascot, color: f.color, outfit: f.outfit, picture: f.image, template: tp, templates: nb.all, skills: tp ? (tp.skills ?? []).filter((s) => !nb.skillsOff.has(s)) : [] }, nb.bots);
      if (offer) { const by = nb.bots.find((b) => b.slug === offer.by); if (by) { try { await W.dropOffer(by, offer.id); } catch {} } }
      openPanel({ slug }, name); // its view starts it: a bot marked `first` greets when first shown
      close();
      return;
    } catch (e) { nb.note = `Couldn't create the bot: ${e?.message ?? e}`; }
    nb.busy = false; cx.notify();
  });
  cx.notify();
}

// The band: the tile's color, fading out toward the bottom (stacked strips: an element has no gradient).
const band = (color, t) => v_flex().w_full().h(88).flex_none().children(Array.from({ length: 22 }, (_, i) => {
  const a = Math.round(255 * (0.95 - 0.95 * (i / 21) ** 1.4)).toString(16).padStart(2, "0");
  return div().w_full().h(4).bg(`${color}${a}`);
}));

function partsRow(v, t) {
  const nb = v.nb, tp = nb.template;
  if (!tp) return div();
  const skills = tp.skills ?? [], on = skills.filter((s) => !nb.skillsOff.has(s)), sched = tp.schedules ?? [], events = tp.events ?? [], conn = tp.connectors ?? [];
  const open = (key) => (cx) => { nb[key] = !nb[key]; cx.notify(); };
  const chip = (id, key, icon, label, tone, rows) => popover(`nb-${id}`, nb, key, t, partsChip(`nb-${id}-chip`, icon, label, tone, t, open(key)), v_flex().p(6).gap(2).children(rows), 340);
  return h_flex().flex_wrap().gap(6)
    .when(skills.length > 0, (el) => el.child(chip("skills", "skillsOpen", "wrench", on.length === skills.length ? `${skills.length} ${skills.length === 1 ? "skill" : "skills"}` : `${on.length}/${skills.length} skills`, on.length < skills.length ? "partial" : "plain",
      skills.map((s) => h_flex().px(8).py(6).gap(10).items_start().rounded(4)
        .child(v_flex().flex_1().min_w(0).child(div().text_size(13).font_family("monospace").child(s)).child(div().text_size(12).text_color(t.muted).child(skillLine(nb.all?.skills?.[s]))))
        .child(div().pt(2).child(toggle(`nb-skill-${s}`, !nb.skillsOff.has(s), t, (next, cx) => { if (next) nb.skillsOff.delete(s); else nb.skillsOff.add(s); cx.notify(); }, s)))))))
    .when(sched.length > 0, (el) => el.child(chip("sched", "schedOpen", "calendar-clock", `${sched.length} ${sched.length === 1 ? "schedule" : "schedules"}`, "plain",
      [div().px(8).py(4).text_size(12).text_color(t.muted).child("Made with the bot, turned off. It asks in its first chat whether to turn each on."), ...sched.map((s) => partRow("alarm", s.what, s.when, "Off", t))])))
    .when(events.length > 0, (el) => el.child(chip("events", "eventsOpen", "zap", `${events.length} ${events.length === 1 ? "event" : "events"}`, "needs",
      [div().px(8).py(4).text_size(12).text_color(t.muted).child("Herdr has times and schedules, not events. The bot offers the closest schedule."), ...events.map((e) => partRow("zap", e.name, "", "Needs setup", t))])))
    .when(conn.length > 0, (el) => el.child(chip("conn", "connOpen", "plug", `Needs ${conn.map((c) => CONNECTORS[c] ?? c).join(", ")}`, "needs",
      [div().px(8).py(4).text_size(12).text_color(t.muted).child("GitHub is reached with gh when it is installed. The others aren't connected here, so the bot says what it can't reach."), ...conn.map((c) => partRow("plug", CONNECTORS[c] ?? c, "", c === "github" ? "Uses gh" : "Not connected", t))])));
}

export function renderNew(v, t) {
  const nb = v.nb, f = nb.form, tp = nb.template, name = nb.name.value(), text = nb.about.value(), len = text.length, empty = !name.trim() && !text.trim();
  const over = len > IDENTITY_MAX, ready = name.trim() && !over && !nb.busy;
  const fg = isDark(f.color) ? "#fafafa" : "#18181b";
  const nudge = !tp && !nb.offer && empty ? importNudge(nb.sources) : null;
  const leave = (cx) => { if (dirty(nb)) { nb.leaving = true; cx.notify(); } else close(); };
  const tile = div().id("nb-face").relative().flex_none().size(72).p(4).rounded(22).bg(t.surface).cursor_pointer()
    .child(picture(f, 64))
    .child(div().absolute().right(0).bottom(0).size(22).rounded(22).flex().items_center().justify_center().bg(t.surface).border_1().border_color(t.border).child(ic("pencil", 12, t.muted)));
  const pickerBody = v_flex().p(12).w(330).child(picker("nb", f, t, (patch, cx) => { Object.assign(f, patch); cx.notify(); }, nb.pic, name.trim() || "new"));
  return v_flex().id("new-bot").w_full().relative().bg(t.surface).text_color(t.foreground).text_size(13)
    .on_key_down((e, cx) => { if (isSubmit(e)) { create(v, cx); cx.stop_propagation?.(); } })
    .child(div().relative().w_full().h(88).flex_none().child(band(f.color, t))
      .child(div().id("nb-x").absolute().top(10).right(10).size(26).rounded(6).flex().items_center().justify_center().cursor_pointer().hover((s) => s.opacity(0.7)).on_click((_e, cx) => leave(cx)).child(ic("x", 16, fg))))
    .child(v_flex().px(20).pb(16).gap(14)
      .child(h_flex().mt(-36).gap(12).items_end()
        .child(popover("nb-pic", nb, "picking", t, tile, pickerBody, 354))
        .child(div().flex_1().min_w(0).pb(6).child(Input.new(nb.name).w_full().text_size(22).font_semibold())))
      .when(Boolean(tp) || Boolean(nb.offer), (el) => el.child(div().text_size(12).text_color(t.muted).child(tp ? `From the ${tp.name} template` : `Proposed by ${nb.offer.byName}`)))
      .child(v_flex().child(fieldLabel("Identity", t))
        .child(div().p(10).rounded(6).border_1().border_color(over ? t.ansi1 : t.input).bg(t.background).child(Textarea.new(nb.about).w_full().text_size(13)))
        .when(len >= COUNTER_FROM, (el) => el.child(div().pt(4).flex().justify_end().text_size(11.5).text_color(over ? t.ansi1 : t.muted).child(`${len}/${IDENTITY_MAX}`))))
      .when(Boolean(tp), (el) => el.child(partsRow(v, t)))
      .child(h_flex().gap(10).items_start().child(div().flex_1().min_w(0).child(agentField("nb", f, nb.ag, t))).child(div().flex_1().min_w(0).child(computerField(t))))
      .when(Boolean(nudge), (el) => el.child(h_flex().gap(8).px(10).py(8).items_center().rounded(8).border_1().border_color(t.border).bg(t.background)
        .child(ic("arrow-down-to-line", 14, t.muted)).child(div().flex_1().min_w(0).text_size(12.5).child(`We found ${nudge.count} ${nudge.count === 1 ? "bot" : "bots"} in ${nudge.label}`))
        .child(h_flex().id("nb-nudge-go").h(24).px(10).items_center().rounded(6).border_1().border_color(t.input).text_size(12).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => { close(); importDialog(nudge.app); }).child("Import"))
        .child(div().id("nb-nudge-x").size(22).flex().items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Don't show again")
          .on_click((_e, cx) => { setShared("bots.nudge", "off"); nb.sources = []; cx.notify(); }).child(ic("x", 13, t.muted)))))
      .when(Boolean(nb.note), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(nb.note)))
      .child(nb.leaving
        ? h_flex().gap(8).items_center().child(div().flex_1().text_size(12.5).text_color(t.muted).child("Discard this draft?"))
          .child(h_flex().id("nb-keep").h(28).px(12).items_center().rounded(6).border_1().border_color(t.input).text_size(12).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { nb.leaving = false; cx.notify(); }).child("Keep editing"))
          .child(h_flex().id("nb-discard").h(28).px(12).items_center().rounded(6).bg(t.ansi1).text_color("#ffffff").text_size(12).font_medium().cursor_pointer().on_click(() => close()).child("Discard"))
        : h_flex().gap(8).items_center()
          .when(empty, (el) => el.child(h_flex().id("nb-templates").h(28).px(8).gap(6).items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover))
            .on_click(() => { close(); templatesDialog(); }).child(ic("layout-template", 14, t.muted)).child("Template")))
          .child(div().flex_1())
          .child(h_flex().id("nb-create").h(28).px(12).gap(8).items_center().rounded(6).bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium()
            .when(ready, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => create(v, cx))).when(!ready, (el) => el.opacity(0.45))
            .when(nb.busy, (el) => el.child(spinner(12, t.solid_foreground))).child("Create bot")
            .child(div().text_size(10.5).opacity(0.7).child(SUBMIT_HINT)))))
    .bg(t.surface);
}


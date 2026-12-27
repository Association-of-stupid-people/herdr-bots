// The Soul, Memory and Settings tabs of a bot's right panel. Drawn from the state main.js
// keeps (`v`); everything a control does is one of its methods or a call into the stores.

import { div } from "gpui-kit";
import { v_flex, h_flex, Input, Textarea, TextView } from "gpui-base";
import { home, shared, setShared } from "herdr";
import * as S from "./store.js";
import * as H from "./harness.js";
import * as W from "./work.js";
import * as M from "./memory.js";
import { MEMORY_CAP } from "./bot.js";
import { ORANGE, CLEAR, ago, ic, picture, button, iconButton, small, pills, label, lookOf, openPath, awaited } from "./ui.js";
import { picker } from "./pictures.js";
import { setPicture } from "./create.js";
import { reviewDialog } from "./nav.js";

const HINT = "Who it is, what it is for, how it talks, what it must never do. Loaded into every chat.";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayOf = (ms) => {
  const d = new Date(ms), n = new Date(), y = new Date(Date.now() - 86400000);
  return d.toDateString() === n.toDateString() ? "Today" : d.toDateString() === y.toDateString() ? "Yesterday" : `${MONTHS[d.getMonth()]} ${d.getDate()}`;
};
const hhmm = (ms) => { const d = new Date(ms), h = d.getHours(); return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };

// The editor over a file: its text, what changed underneath it, Save and Revert.
function editor(v, t, file) {
  return v_flex().flex_1().min_h(0)
    .when(Boolean(v.theirs != null && v.dirty), (el) => el.child(h_flex().mx(14).mb(6).px(10).py(6).gap(8).items_center().rounded(8).border_1().border_color(ORANGE).text_size(12)
      .child(div().flex_1().child(`${file} changed on disk.`))
      .child(small("keep-mine", "Keep mine", t, (cx) => { v.disk = v.theirs; v.theirs = null; cx.notify(); }))
      .child(small("use-theirs", "Use theirs", t, (cx) => { v.editor.set_value(v.theirs); v.disk = v.theirs; v.theirs = null; cx.notify(); }))))
    .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().mx(14).mb(8).p(10).rounded(8).border_1().border_color(t.input).bg(t.surface)
      .child(Textarea.new(v.editor).w_full().text_size(12.5)))
    .child(h_flex().h(40).px(14).gap(8).flex_none().items_center()
      .child(div().flex_1().truncate().text_size(11.5).text_color(v.note ? t.ansi1 : t.dim).child(v.note ?? (v.dirty ? "Not saved" : "")))
      .when(v.dirty, (el) => el.child(button("file-revert", "Revert", t, (cx) => { v.editor.set_value(v.disk); cx.notify(); }))
        .child(button("file-save", "Save", t, (cx) => v.save(cx), true))));
}

// Until the shown bot's file is read, what the editor holds is another's: nothing of it is shown.
const fileRead = (v, b, side) => v.shownFile === `${b.slug}/${side}`;
const unread = (v, b, t, side) => {
  const why = v.fileError?.key === `${b.slug}/${side}` ? v.fileError.text : null;
  return awaited(t, why, why ? (cx) => { v.fileError = null; v.tab(side, cx); } : null);
};

/** What Settings draws of what is typed in it: the new name, and which values differ from the saved ones. */
export function settingsSays(v, b) {
  const name = v.sName.value().trim(), renamed = Boolean(name) && name !== b.name;
  return {
    taken: renamed && v.bots.some((x) => x !== b && x.name.toLowerCase() === name.toLowerCase()), renamed,
    focus: v.sFocus.value().trim() !== W.lookOf(b).focus, tidyAt: v.sTidyAt.value().trim() !== (W.tidyAt?.(b) ?? "03:00"),
  };
}

// ---- Soul: read it, or edit it ----

export function soulTab(v, b, t) {
  if (!fileRead(v, b, "soul")) return v_flex().flex_1().min_h(0).child(unread(v, b, t, "soul"));
  const text = v.dirty ? v.editor.value() : v.disk ?? "";
  const lines = text.trim() ? text.trim().split("\n").length : 0, words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const head = h_flex().px(14).pb(8).gap(8).flex_none().items_center()
    .child(div().flex_1().text_size(11.5).text_color(t.dim).child(v.soulEdit ? HINT : `${lines} ${lines === 1 ? "line" : "lines"} · ${words} ${words === 1 ? "word" : "words"}`))
    .child(small("soul-mode", v.soulEdit ? "Done" : "Edit", t, (cx) => { if (v.soulEdit && v.dirty) v.save(cx); v.soulEdit = !v.soulEdit; cx.notify(); }));
  if (v.soulEdit) return v_flex().flex_1().min_h(0).child(head).child(editor(v, t, "SOUL.md"));
  return v_flex().flex_1().min_h(0).child(head)
    .child(v_flex().id("soul-read").flex_1().min_h(0).overflow_y_scrollbar().mx(14).mb(10).p(12).rounded(8).border_1().border_color(t.border).bg(t.surface)
      // A double-click starts editing, as the button does.
      .on_click((e, cx) => { if (e?.click_count === 2) { v.soulEdit = true; cx.notify(); } })
      .child(text.trim() ? div().text_size(13).child(TextView.markdown(`soul-${b.slug}`, text).selectable())
        : div().text_size(12.5).text_color(t.dim).child("No instructions yet. Double-click or select Edit to write.")));
}

// ---- Memory: what it knows, how that changed, the file itself ----

export function memoryTab(v, b, t) {
  const tab = v.memTab ?? "knows";
  const read = fileRead(v, b, "memory");
  const facts = read ? M.parseFacts(v.disk ?? "") : [];
  const tabs = h_flex().px(14).pb(8).gap(4).flex_none().items_center()
    .child(pills("mem-tab", [["knows", "What it knows"], ["history", "History"], ["file", "Open as file"]], tab, t, (key, cx) => { v.memTab = key; v.note = null; v.factEdit = null; cx.notify(); }))
    .child(div().flex_1())
    .child(div().text_size(11).text_color(facts.length > MEMORY_CAP ? ORANGE : t.dim).tooltip("A session loads the first 200 lines.").child(read ? `${facts.length} / ${MEMORY_CAP} lines` : ""));
  if (tab !== "history" && !read) return v_flex().flex_1().min_h(0).child(tabs).child(unread(v, b, t, "memory"));
  if (tab === "history" && v.history == null) return v_flex().flex_1().min_h(0).child(tabs)
    .child(awaited(t, v.unreadable?.history, v.unreadable?.history ? (cx) => { v.reloadPanel(cx).then(() => cx.notify()); } : null));
  if (tab === "file") return v_flex().flex_1().min_h(0).child(tabs).child(editor(v, t, "MEMORY.md"));
  if (tab === "history") {
    const all = v.history ?? [], limit = v.historyLimit ?? 60, rows = all.slice(0, limit);
    const out = [];
    let day = "";
    for (const r of rows) {
      if (dayOf(r.at) !== day) { day = dayOf(r.at); out.push(div().px(4).pt(8).pb(2).text_size(11).font_semibold().text_color(t.dim).child(day)); }
      const secret = [...r.added, ...r.removed].some(M.looksSecret);
      out.push(h_flex().id(`hist-${r.id}`).px(4).py(6).gap(8).flex_none().items_start().rounded(6).hover((s) => s.bg(t.hover)).when(r.undone, (el) => el.opacity(0.5))
        .child(div().pt(2).child(ic(r.by === "tidy" ? "archive" : r.by === "undo" ? "rotate-ccw" : r.by === "kept" ? "info" : r.removed.length && !r.added.length ? "trash" : "pencil", 13, t.muted)))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12.5).child(M.titleOf(r)))
          .child(div().text_size(11.5).text_color(t.dim).truncate().child(`${M.sourceOf(r)} · ${hhmm(r.at)}${r.undone ? " · undone" : ""}`)))
        .when(!r.undone && r.by !== "kept" && r.by !== "undo" && !secret, (el) => el.child(small(`undo-${r.id}`, "Undo", t, (cx) => v.act(cx, () => M.undo(b, r.id), `undo-${r.id}`)))));
    }
    return v_flex().flex_1().min_h(0).child(tabs)
      .when(Boolean(v.note), (el) => el.child(div().px(14).pb(6).text_size(12).text_color(t.ansi1).child(v.note)))
      .child(v_flex().id("mem-history").flex_1().min_h(0).overflow_y_scrollbar().px(10).pb(10)
        .when(!rows.length, (el) => el.child(div().px(4).py(8).text_size(12.5).text_color(t.dim).child("No changes yet. Every change to MEMORY.md is kept here for 90 days, and can be undone.")))
        .children(out)
        .when(all.length > limit, (el) => el.child(small("hist-more", `Show ${Math.min(60, all.length - limit)} more`, t, (cx) => { v.historyLimit = limit + 60; cx.notify(); }))));
  }
  const add = (cx) => { const text = v.memAdd.value().trim(); if (!text) return; v.memAdd.set_value(""); v.act(cx, () => M.addFact(b, text)); };
  return v_flex().flex_1().min_h(0).child(tabs)
    .child(h_flex().mx(14).mb(8).h(32).pl(10).pr(4).gap(6).flex_none().items_center().rounded(8).border_1().border_color(t.input).bg(t.surface)
      .child(Input.new(v.memAdd).h_full().flex_1().text_size(12.5))
      .when(Boolean(v.memAdd.value().trim()), (el) => el.child(small("mem-add", "Remember", t, add))))
    .when(Boolean(v.note), (el) => el.child(div().px(14).pb(6).text_size(12).text_color(t.ansi1).child(v.note)))
    .child(v_flex().id("mem-facts").flex_1().min_h(0).overflow_y_scrollbar().px(10).pb(10).gap(1)
      .when(!facts.length, (el) => el.child(div().px(4).py(8).text_size(12.5).text_color(t.dim).child("No facts saved yet.")))
      .children(facts.map((f, n) => {
        const editing = v.factEdit === f.key;
        return h_flex().id(`fact-${n}`).px(4).py(5).gap(6).flex_none().items_start().rounded(6).hover((s) => s.bg(t.hover))
          .on_hover((inside, cx) => { if (inside) v.hoverFact = f.key; else if (v.hoverFact === f.key) v.hoverFact = null; cx.notify(); })
          .child(v_flex().flex_1().min_w(0)
            .child(editing ? div().h(26).px(6).flex().items_center().rounded(6).border_1().border_color(t.accent).bg(t.background).child(Input.new(v.factInput).h_full().w_full().text_size(12.5))
              : div().text_size(12.5).child(M.looksSecret(f.line) ? "(a line that looks like a secret; open the file to see it)" : f.text))
            .child(h_flex().gap(6).text_size(11).text_color(t.dim).child(f.date ?? "no date").when(Boolean(f.from), (x) => x.child(`· From ${f.from}`))))
          .child(editing ? small(`fact-save-${n}`, "Save", t, (cx) => { const text = v.factInput.value(); v.factEdit = null; v.act(cx, () => M.editFact(b, f, text)); })
            : h_flex().gap(0).when(v.hoverFact !== f.key, (x) => x.opacity(0.35))
              .child(iconButton(`fact-edit-${n}`, "pencil", t, (cx) => { v.factEdit = f.key; v.factInput.set_value(f.text); v.factInput.focus(); cx.notify(); }).tooltip("Edit"))
              .child(iconButton(`fact-forget-${n}`, "trash", t, (cx) => v.act(cx, () => M.forgetFact(b, f))).tooltip("Forget")));
      }))
      .when(Boolean(v.unreadable?.["topic files"]), (el) => el.child(div().px(4).pt(8).text_size(12).text_color(t.ansi1).child(v.unreadable["topic files"])))
      .when((v.topics ?? []).length > 0, (el) => el
        .child(div().px(4).pt(12).pb(2).text_size(11).font_semibold().text_color(t.dim).child(`TOPIC FILES · ${v.topics.length} ${v.topics.length === 1 ? "file" : "files"}`))
        .children(v.topics.map((f) => h_flex().id(`topic-${f.name}`).h(28).px(4).gap(8).flex_none().items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click(() => openPath(`${b.home}/memory/${f.name}`))
          .child(ic("file-text", 13, t.muted)).child(div().flex_1().truncate().text_size(12.5).child(`memory/${f.name}`)).child(div().text_size(11).text_color(t.dim).child(`${f.lines} lines`))))));
}

// ---- Settings ----

export function settingsTab(v, b, t) {
  const agent = S.agentOf(b);
  const models = v.models[agent] ?? S.AGENTS[agent]?.models ?? [["", "Default"]];
  const efforts = S.AGENTS[agent]?.efforts ?? null;
  const mode = H.modeOf(b, agent), picked = [S.agentName(agent), models.find(([id]) => id === (b.model ?? ""))?.[1] ?? (b.model || "Default")].join(" · ");
  const meta = (patch) => (cx) => v.act(cx, () => S.saveMeta(b, patch));
  const perm = S.permissionOf(b), look = W.lookOf(b), tidy = b.tidy ?? "off";
  const running = v.running?.[b.slug];
  const tidyAt = W.tidyAt?.(b) ?? "03:00", tidyLabel = W.tidyAtLabel?.(b) ?? "3 AM";
  const name = v.sName.value().trim(), says = settingsSays(v, b), taken = says.taken;
  const onOff = (id, on, set) => pills(id, [["off", "Off"], ["on", "On"]], on ? "on" : "off", t, (key, cx) => set(key === "on")(cx));
  const row = (text, control, hint) => v_flex().pt(6).gap(3).child(h_flex().gap(8).items_center().child(div().flex_1().min_w(0).text_size(12.5).child(text)).child(div().flex_none().child(control)))
    .when(Boolean(hint), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(hint)));
  const hint = (text, color) => div().pt(5).text_size(11.5).text_color(color ?? t.dim).child(text);
  const sugg = v.sugg ?? {};
  const looked = sugg.looked ? `Last looked: ${dayOf(sugg.looked)}, ${hhmm(sugg.looked)}${sugg.took ? ` · took ${Math.max(1, Math.round(sugg.took / 1000))} s` : ""}${sugg.found != null ? ` · ${sugg.found} ${sugg.found === 1 ? "suggestion" : "suggestions"}` : ""}` : "The first look comes one interval after you turn it on.";
  return v_flex().flex_1().min_h(0).overflow_y_scrollbar().px(14).pb(16)
    .when(Boolean(v.note), (el) => el.child(div().pt(8).text_size(12).text_color(t.ansi1).child(v.note)))
    .when(Boolean(v.said), (el) => el.child(div().pt(8).text_size(12).text_color(t.muted).child(v.said)))
    // The card: its picture and its name.
    .child(h_flex().pt(10).gap(10).items_center()
      .child(div().id("set-face").cursor_pointer().on_click((_e, cx) => { v.picking = !v.picking; cx.timer.after(300, (cx) => cx.notify()); cx.notify(); }).child(picture(lookOf(b), 48)))
      .child(v_flex().flex_1().min_w(0).gap(4)
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().h(30).px(8).flex().items_center().rounded(7).border_1().border_color(taken ? t.ansi1 : t.input).bg(t.surface).child(Input.new(v.sName).h_full().w_full().text_size(13)))
          .when(says.renamed && !taken, (el) => el.child(button("name-save", "Rename", t, (cx) => v.act(cx, async () => { await S.saveMeta(b, { name }); await S.brief(b); }), true))))
        .child(h_flex().child(small("set-pic", v.picking ? "Done" : "Change picture", t, (cx) => { v.picking = !v.picking; cx.timer.after(300, (cx) => cx.notify()); cx.notify(); })))))
    .when(taken, (el) => el.child(hint("Another bot already has that name.", t.ansi1)))
    .when(Boolean(v.picking), (el) => el.child(div().pt(10).child(picker("set", lookOf(b), t, (patch, cx) => v.act(cx, async () => {
      if ("image" in patch) {
        if (patch.image) await S.saveMeta(b, { avatar: "image", picture: patch.image, mascotWas: lookOf(b).mascot });
        else await S.saveMeta(b, { avatar: `mascot:${patch.mascot ?? lookOf(b).mascot}`, picture: null });
      } else if (patch.mascot) await S.saveMeta(b, { avatar: `mascot:${patch.mascot}`, picture: null });
      if (patch.color) await S.saveMeta(b, { color: patch.color });
      if ("outfit" in patch) await S.saveMeta(b, { outfit: patch.outfit || null });
    }), v.pic, b.slug))))
    .child(label("HARNESS AND MODEL", t))
    .child(h_flex().child(button("set-harness", `${picked}  ›`, t, (cx) => v.pickHarness(b, cx))))
    .when(Boolean(efforts), (el) => el.child(div().pt(6).child(pills("set-effort", efforts, b.effort ?? "", t, (key, cx) => v.configure(b, { effort: key }, cx)))))
    .child(hint(S.driverOf(b) === "screen" ? "A new model is used the next time it opens a terminal; one that is running keeps its model. A new harness or permission ends it, and the next message starts a new conversation." : `A new model or effort applies from the bot's next message; its conversations carry on.${agent === "opencode" ? " Going back to Default takes effect in a new chat." : ""}`))
    .child(label("PERMISSIONS", t))
    .when(mode != null, (el) => el.child(pills("set-perm", S.PERMISSIONS.filter(([key]) => H.modesOf(agent).includes(key)).map(([key, text]) => [key, text]), mode, t, (key, cx) => v.configure(b, { permission: key }, cx))))
    .child(hint(agent === "claude" ? `${perm[2]} The starting permission for its conversations and workers; anything beyond it asks in the chat.` : H.modeWords(agent, mode, S.agentName(agent)), mode === "full" ? ORANGE : t.dim))
    .child(label("ACTIVE", t))
    .child(row(b.paused ? "Paused" : "On", onOff("set-active", !b.paused, (on) => meta({ paused: !on })),
      b.paused ? "Nothing runs for you until you turn it back on: no schedules or memory upkeep, and its mail waits." : "Its schedules and memory upkeep run. Turn it off to pause all of that; you can still chat with it."))
    .when(W.LOOK_AROUND, (el) => el.child(label("LOOK AROUND", t))
    .child(row(`A separate read-only run of ${b.name} that suggests next steps.`, onOff("set-look", look.on, (on) => meta({ look: { ...(b.look ?? {}), on } }))))
    .child(div().pt(6).text_size(11.5).text_color(t.dim).child("How often"))
    .child(div().pt(3).child(pills("set-look-every", W.LOOK_PRESETS.map(([key, text]) => [key, text]), look.every, t, (key, cx) => meta({ look: { ...(b.look ?? {}), every: key } })(cx))))
    .child(row("Weekdays only", onOff("set-look-weekdays", look.weekdays, (on) => meta({ look: { ...(b.look ?? {}), weekdays: on } }))))
    .child(div().pt(6).text_size(11.5).text_color(t.dim).child("Look for"))
    .child(h_flex().pt(3).gap(6).items_center()
      .child(div().flex_1().h(28).px(8).flex().items_center().rounded(7).border_1().border_color(t.input).bg(t.surface).child(Input.new(v.sFocus).h_full().w_full().text_size(12.5)))
      .when(says.focus, (el) => el.child(button("focus-save", "Save", t, meta({ look: { ...(b.look ?? {}), focus: v.sFocus.value().trim() } }), true))))
    .child(h_flex().pt(6).gap(8).items_center().child(div().flex_1().text_size(11.5).text_color(sugg.lastFailure ? t.ansi1 : t.dim).child(sugg.lastFailure ? `The last look didn't finish: ${sugg.lastFailure}` : looked))
      .child(running === "look" ? div().text_size(11.5).text_color(t.muted).child("Looking…") : small("set-look-now", "Look now", t, (cx) => (b.paused ? v.tell("Turn the bot on to look around.", cx) : v.background(b, "look", cx)))))
    .child(hint("Each look is a run of your agent, so it uses your plan. It is off until you turn it on.")))
    .child(label("MEMORY UPKEEP", t))
    .child(pills("set-tidy", [["off", "Off"], ["nightly", `Each night after ${tidyLabel}`], ["weekly", `Once a week, after ${tidyLabel}`]], tidy, t, (key, cx) => meta({ tidy: key })(cx)))
    .when(tidy !== "off", (el) => el.child(h_flex().pt(6).gap(8).items_center().child(div().text_size(11.5).text_color(t.dim).child("Not before (HH:MM)"))
      .child(div().w(72).h(28).px(8).flex().items_center().rounded(7).border_1().border_color(t.input).bg(t.surface).child(Input.new(v.sTidyAt).h_full().w_full().text_size(12.5)))
      .when(says.tidyAt, (x) => x.child(button("tidy-at-save", "Save", t, (cx) => v.saveTidyAt(cx), true)))))
    .child(hint(`${b.name} reads its chats since the last tidy-up, adds what you told it, merges repeated lines and files details into topic files. Lines without a date are never taken out, and nothing is erased.`))
    .child(h_flex().pt(6).gap(8).items_center()
      .child(div().flex_1().text_size(11.5).text_color(v.tidy?.note && !v.tidy?.last ? t.ansi1 : t.dim)
        .child(!v.tidy ? "" : v.tidy.last ? `Last tidied ${dayOf(v.tidy.last)}, ${hhmm(v.tidy.last)} · ${v.tidy.changes ?? 0} ${v.tidy.changes === 1 ? "change" : "changes"}` : v.tidy.note || "It hasn't tidied yet."))
      .when(Boolean(v.tidy?.last), (el) => el.child(small("set-tidy-review", "Review", t, () => reviewDialog(b.slug))))
      .child(running === "tidy" ? div().text_size(11.5).text_color(t.muted).child("Tidying…") : small("set-tidy-now", "Tidy now", t, (cx) => v.background(b, "tidy", cx))))
    .child(label("ITEMS", t))
    .child(div().text_size(11.5).text_color(t.dim).child("Stale after"))
    .child(div().pt(3).child(pills("set-stale", S.STALE_CHOICES.map((d) => [String(d), d ? `${d} days` : "Never"]), String(S.staleDays(b)), t, (key, cx) => meta({ stale: Number(key) })(cx))))
    .child(label("TOOLS", t))
    .child(hint("MCP servers only this bot has, on top of your own. Herdr keeps them outside its folder, so only you change them: put no password or key there."))
    .children((v.tools ?? []).map((x) => h_flex().id(`tool-${x.name}`).pt(4).gap(8).items_center()
      .child(ic("plug", 13, t.muted)).child(div().flex_none().text_size(12.5).child(x.name)).child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(x.what))
      .child(iconButton(`tool-del-${x.name}`, "trash", t, (cx) => v.act(cx, () => S.setTool(b, x.name, null))))))
    .child(h_flex().pt(6).gap(6).items_center()
      .child(div().flex_1().h(28).px(8).flex().items_center().rounded(7).border_1().border_color(t.input).bg(t.surface).child(Input.new(v.toolIn).h_full().w_full().text_size(12.5)))
      .when(Boolean(v.toolIn.value().trim()), (el) => el.child(button("tool-add", "Add", t, (cx) => { const text = v.toolIn.value().trim(); v.toolIn.set_value(""); v.act(cx, () => S.addTool(b, text)); }, true))))
    .child(label("SKILLS", t))
    .when(Boolean(v.unreadable?.skills), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(v.unreadable.skills)))
    .when(v.skills != null && !v.skills.length, (el) => el.child(hint(`${b.name} has no skills of its own yet. It writes one when you ask it to remember how to do a job.`)))
    .children((v.skills ?? []).map((x) => h_flex().id(`skill-${x.name}`).pt(4).gap(8).items_center().cursor_pointer()
      .on_click(() => openPath(`${b.home}/.claude/skills/${x.name}/SKILL.md`))
      .child(ic("sparkles", 13, t.muted)).child(div().flex_none().text_size(12.5).child(x.name)).child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(x.about))))
    .child(label("NOTIFICATIONS", t))
    .child(row("Needs you", onOff("set-n-needs", b.notify?.needs !== false, (on) => meta({ notify: { ...(b.notify ?? {}), needs: on } })), "It asks you something, or an agent of its waits for your approval."))
    .child(row("Finished", onOff("set-n-done", b.notify?.done !== false, (on) => meta({ notify: { ...(b.notify ?? {}), done: on } })), "It answers while you look elsewhere, or an automation has a result."))
    .child(row("Couldn't finish", onOff("set-n-failed", b.notify?.failed !== false, (on) => meta({ notify: { ...(b.notify ?? {}), failed: on } })), "An automation run or worker fails."))
    .child(label("CHATS", t))
    .child(row("Ask before a new Home Chat", onOff("set-asknew", shared("bots.askNewChat") !== false, (on) => () => setShared("bots.askNewChat", on)), "For all bots. The conversation it replaces stays in the list as a chat of its own."))
    .child(label("FOLDER", t))
    .child(h_flex().gap(6)
      .child(button("set-folder", "Open folder", t, () => openPath(b.home)))
      .child(button("set-export", "Export…", t, (cx) => v.act(cx, async () => { v.said = `Exported to ${(await W.exportBot(b, v.purpose[b.slug] ?? "")).replace(home(), "~")}: its soul, picture, skills, notes and schedules (no memory, items or chats).`; }, "export"))))
    .child(label("DELETE", t))
    .child(h_flex().child(h_flex().id("set-delete").h(26).px(10).gap(6).items_center().rounded(7).border_1().border_color(t.ansi1).text_size(12).text_color(t.ansi1).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(() => v.confirm(b, `Delete ${b.name}?`, `Its folder is moved to ${S.removedDir().replace(home(), "~")}, with its soul and memory. Nothing is erased.`, "deleteyes"))
      .child(ic("trash", 13, t.ansi1)).child("Delete bot…")));
}

export { setPicture, CLEAR, ago };

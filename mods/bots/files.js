// The Soul, Memory and Settings tabs of a bot's right panel. Drawn from the state main.js
// keeps (`v`); everything a control does is one of its methods or a call into the stores.
// What scrolls with controls in it is laid out by the kit's `column`, so that no key runs what is out
// of sight; a control that takes itself away hands the keyboard on first.

import { div } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextView } from "gpui-base";
import { home, readTextFile, shared, setShared, writeTextFile } from "herdr";
import { exec } from "./win.js";
import * as S from "./store.js";
import * as H from "./harness.js";
import * as W from "./work.js";
import * as M from "./memory.js";
import { MEMORY_CAP } from "./bot.js";
import { ic, picture, lookOf, openPath, awaited } from "./ui.js";
import { TEXT, SPACE, RADIUS, HEIGHT, tones, column, cut, button, iconButton, textField, toggle, dropdown, segmented, listRow, sectionHeader, card } from "./kit.js";
import { pickerRows } from "./pictures.js";
import { setPicture } from "./create.js";
import { reviewDialog } from "./nav.js";
import { dayName, time } from "./time.js";
import { keepWords, PAUSE } from "./unsaved.js";

// Unsaved words of Soul and Memory, word for word, in the bot's run state: not in its folder, so the
// bot doesn't come upon what was not saved, and in a directory only this user opens (where the system
// can). `shared` only notes that there are some.
const wordsDir = (b) => `${S.stateDir(b)}/unsaved`;
const wordsPath = (b, side) => `${wordsDir(b)}/${side}.json`;
const pending = new Map(); // path -> { b, value: what to write, or null to drop }
let writing = Promise.resolve(), turn = 0;

/** Keeps what is typed over `disk`; the same words drop it. With `cx` (typing) it is written after a pause. */
export function keepFile(b, side, text, disk, cx) {
  const value = text === disk ? null : { born: b.created ?? null, text, disk };
  keepWords(`file:${b.slug}/${side}`, value && true, cx, b.created);
  pending.set(wordsPath(b, side), { b, value });
  if (!cx || !value) return flushFiles();
  const mine = ++turn;
  cx.timer.after(PAUSE, () => { if (mine === turn) flushFiles(); });
  return writing;
}
/** Writes down what is waiting, one write after another. */
export function flushFiles() {
  const now = [...pending];
  pending.clear();
  writing = writing.then(async () => {
    for (const [path, { b, value }] of now) {
      try {
        if (!value) { await exec("rm", ["-f", "--", path]); continue; }
        await exec("sh", ["-c", 'mkdir -p "$1" && chmod 700 "$1"', "sh", wordsDir(b)]);
        await writeTextFile(path, JSON.stringify(value), await readTextFile(path));
      } catch {}
    }
  });
  return writing;
}
/** What was kept for this very bot's file, against the file as it is `now`: { text, disk } or null. */
export async function keptFile(b, side, now) {
  const path = wordsPath(b, side);
  await writing;
  let k = pending.has(path) ? pending.get(path).value : undefined;
  if (k === undefined) { try { k = JSON.parse((await readTextFile(path)) ?? "null"); } catch { k = null; } }
  if (!k || k.born !== (b.created ?? null) || k.text === k.disk || k.text === now) return null;
  return { text: k.text, disk: k.disk };
}

const HINT = "Who it is, what it is for, how it talks, what it must never do. Loaded into every chat.";

// A line of words in a scrolling part, in the column its controls keep to.
const words = (text, ink) => div().w_full().min_w(0).px(SPACE.sm).text_size(TEXT.sm).text_color(ink).child(text);
const line = () => h_flex().w_full().min_w(0).px(SPACE.sm).gap(SPACE.sm).items_center();
// A field of the panel's: its border says it has the keyboard (`v.writing`, which main.js keeps).
const field = (v, t, id, name, opts = {}) => textField(id, v[name], t, { ...opts, focused: v.writing === name });
// The area a `column` is drawn into. It adds no room of its own above or below the rows.
const area = (id, scroll, out) => v_flex().id(id).flex_1().min_h(0).overflow_y_scrollbar().track_scroll(scroll).px(SPACE.xs).children(out.draw(id, scroll));

// The editor over a file: its text, what changed underneath it, Save and Revert.
function editor(v, t, file) {
  const ink = tones(t);
  // What these press goes away with the press: the keyboard goes to the text.
  const then = (run) => (cx) => { v.editor.focus(); run(cx); v.noteFile(cx); cx.notify(); };
  return v_flex().flex_1().min_h(0).px(SPACE.md).pb(SPACE.sm).gap(SPACE.sm)
    .when(Boolean(v.theirs != null && v.dirty), (el) => el.child(card("file-changed", t, {
      tone: "attention", children: [div().w_full().min_w(0).text_size(TEXT.sm).child(`${file} changed on disk.`)],
      actions: [button("keep-both", "Keep both", t, then(() => { v.editor.set_value(M.keepBoth(file, v.disk, v.editor.value(), v.theirs)); v.disk = v.theirs; v.theirs = null; v.note = null; }), { size: "sm", kind: "primary" }),
        button("keep-mine", "Keep mine", t, then(() => { v.disk = v.theirs; v.theirs = null; v.note = null; }), { size: "sm" }),
        button("use-theirs", "Use theirs", t, then(() => { v.editor.set_value(v.theirs); v.disk = v.theirs; v.theirs = null; v.note = null; }), { size: "sm" })],
    })))
    .child(v_flex().id("file-box").flex_1().min_h(0).overflow_y_scrollbar().p(SPACE.sm).rounded(RADIUS.md)
      .border_1().border_color(v.writing === "editor" ? ink.accent : t.input).bg(t.surface)
      .child(Textarea.new(v.editor).w_full().text_size(TEXT.md))
      // The text is only as high as its lines: a press on the room under them puts the keyboard at its end.
      .child(div().id("file-room").w_full().flex_1().min_h(SPACE.xl).on_click(() => {
        const end = v.editor.value().length;
        v.editor.focus(); v.editor.set_selected_range({ start: end, end });
      })))
    .child(h_flex().h(HEIGHT.lg).gap(SPACE.sm).flex_none().items_center()
      .child(cut(div()).flex_1().text_size(TEXT.sm).text_color(v.note ? ink.danger : ink.sub).child(v.note ?? (v.dirty ? "Not saved" : "")))
      .when(v.dirty, (el) => el.child(button("file-revert", "Revert", t, then(() => { const now = v.onDisk; v.editor.set_value(now); v.disk = now; v.theirs = null; v.note = null; })))
        .child(button("file-save", "Save", t, then((cx) => v.save(cx)), { kind: "primary" }))));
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
  const ink = tones(t), text = v.dirty ? v.editor.value() : v.disk ?? "";
  const lines = text.trim() ? text.trim().split("\n").length : 0, count = text.trim() ? text.trim().split(/\s+/).length : 0;
  const head = line().px(SPACE.md).pb(SPACE.sm).flex_none()
    .child(div().flex_1().min_w(0).text_size(TEXT.sm).text_color(ink.sub).child(v.soulEdit ? HINT : `${lines} ${lines === 1 ? "line" : "lines"} · ${count} ${count === 1 ? "word" : "words"}`))
    .child(button("soul-mode", v.soulEdit ? "Done" : "Edit", t, (cx) => {
      // Done saves first, and stays in the editor when there is a choice to make.
      if (v.soulEdit && v.dirty) { v.save(cx, (cx) => { v.soulEdit = false; cx.notify(); }); return; }
      v.soulEdit = !v.soulEdit; cx.notify();
    }, { size: "sm" }));
  if (v.soulEdit) return v_flex().flex_1().min_h(0).child(head).child(editor(v, t, "SOUL.md"));
  return v_flex().flex_1().min_h(0).child(head)
    .child(v_flex().id("soul-read").flex_1().min_h(0).overflow_y_scrollbar().mx(SPACE.md).mb(SPACE.sm).p(SPACE.md).rounded(RADIUS.md).border_1().border_color(t.border).bg(t.surface)
      // A double-click starts editing, as the button does.
      .on_click((e, cx) => { if (e?.click_count === 2) { v.soulEdit = true; cx.notify(); } })
      .child(text.trim() ? div().text_size(TEXT.md).child(TextView.markdown(`soul-${b.slug}`, text).selectable())
        : div().text_size(TEXT.sm).text_color(ink.sub).child("No instructions yet. Double-click or select Edit to write.")));
}

// ---- Memory: what it knows, how that changed, the file itself ----

const TABS = [["knows", "What it knows"], ["history", "History"], ["file", "Open as file"]];

export function memoryTab(v, b, t) {
  const tab = v.memTab ?? "knows", ink = tones(t);
  const read = fileRead(v, b, "memory");
  const facts = read ? M.parseFacts(v.onDisk ?? "") : [];
  const tabs = v_flex().px(SPACE.md).pb(SPACE.sm).gap(SPACE.xs).flex_none()
    .child(segmented("mem-tab", TABS, tab, t, (key, cx) => { v.memTab = key; v.note = null; v.factEdit = null; cx.notify(); }, { fill: true, label: "Memory" }))
    .child(h_flex().id("mem-count").justify_end().tooltip("A session loads the first 200 lines.")
      .child(div().text_size(TEXT.xs).text_color(facts.length > MEMORY_CAP ? ink.warn : ink.sub).child(read ? `${facts.length} / ${MEMORY_CAP} lines` : " ")));
  const page = () => v_flex().flex_1().min_h(0).child(tabs);
  const failed = () => words(v.note, ink.danger).px(SPACE.md).pb(SPACE.sm).flex_none();
  if (tab !== "history" && !read) return page().child(unread(v, b, t, "memory"));
  if (tab === "history" && v.history == null) return page()
    .child(awaited(t, v.unreadable?.history, v.unreadable?.history ? (cx) => { v.reloadPanel(cx).then(() => cx.notify()); } : null));
  if (tab === "file") return page().child(editor(v, t, "MEMORY.md"));
  return page()
    .when(tab === "knows", (el) => el.child(h_flex().px(SPACE.md).pb(SPACE.sm).flex_none().child(field(v, t, "mem-add-box", "memAdd", {
      label: "Remember something new",
      trailing: v.memAdd.value().trim() ? button("mem-add", "Remember", t, (cx) => {
        const text = v.memAdd.value().trim();
        if (!text) return;
        v.memAdd.focus(); v.memAdd.set_value(""); v.factPage = Infinity; v.act(cx, () => M.addFact(b, text));
      }, { size: "sm" }) : undefined,
    }))))
    .when(Boolean(v.note), (el) => el.child(failed()))
    .child(tab === "history" ? historyRows(v, b, t) : factRows(v, b, t, facts));
}

function historyRows(v, b, t) {
  const ink = tones(t), all = v.history ?? [], limit = v.historyLimit ?? 60, rows = all.slice(0, limit), out = column();
  if (!rows.length) out.add("none", words("No changes yet. Every change to MEMORY.md is kept here for 90 days, and can be undone.", ink.sub).py(SPACE.sm));
  let day = "";
  for (const r of rows) {
    if (dayName(r.at) !== day) { day = dayName(r.at); out.add(`day-${r.id}`, words(day, ink.sub).text_size(TEXT.xs).font_semibold(), undefined, SPACE.sm); }
    const secret = [...r.added, ...r.removed].some(M.looksSecret);
    const icon = r.by === "tidy" ? "archive" : r.by === "undo" ? "rotate-ccw" : r.by === "kept" ? "info" : r.removed.length && !r.added.length ? "trash" : "pencil";
    out.add(`hist-${r.id}`, line().id(`hist-${r.id}`).py(SPACE.xs).items_start().when(Boolean(r.undone), (el) => el.opacity(0.55))
      .child(div().pt(2).flex_none().child(ic(icon, 14, ink.sub)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(TEXT.sm).child(M.titleOf(r)))
        .child(cut(div()).text_size(TEXT.xs).text_color(ink.sub).child(`${M.sourceOf(r)} · ${time(r.at)}${r.undone ? " · undone" : ""}`)))
      .when(!r.undone && r.by !== "kept" && r.by !== "undo" && !secret, (el) => el.child(button(`undo-${r.id}`, "Undo", t,
        (cx) => { v.bodyFocus.focus(); v.act(cx, () => M.undo(b, r.id), `undo-${r.id}`); }, { size: "sm" }))));
  }
  if (all.length > limit) out.add("more", line().child(button("hist-more", `Show ${Math.min(60, all.length - limit)} more`, t,
    (cx) => { if (all.length <= limit + 60) v.bodyFocus.focus(); v.historyLimit = limit + 60; cx.notify(); }, { size: "sm", kind: "ghost" })));
  out.add("end", div().h(SPACE.sm), SPACE.sm, 0);
  return area("mem-history", v.histScroll, out);
}

const FACTS = 60;
function factRows(v, b, t, facts) {
  const ink = tones(t), out = column(), seen = new Map();
  const last = Math.max(0, Math.ceil(facts.length / FACTS) - 1), page = Math.min(v.factPage ?? 0, last), from = page * FACTS;
  const turn = (to) => (cx) => {
    v.factPage = to; v.factEdit = null; v.factScroll.scroll_to_item(0);
    if (to === 0 || to === last) v.bodyFocus.focus(); // the button pressed goes grey
    cx.notify();
  };
  if (!facts.length) out.add("none", words("No facts saved yet.", ink.sub).py(SPACE.sm));
  facts.forEach((f, n) => {
    const editing = v.factEdit === f.key, nth = seen.get(f.key) ?? 0;
    seen.set(f.key, nth + 1);
    if (n < from || n >= from + FACTS) return;
    const save = (cx) => { const text = v.factInput.value(); v.factEdit = null; v.bodyFocus.focus(); v.act(cx, () => M.editFact(b, f, text)); };
    out.add(`fact-${nth}-${f.key}`, line().id(`fact-${n}`).gap(SPACE.xs).items_start()
      .child(v_flex().flex_1().min_w(0).py(SPACE.hair).gap(SPACE.hair)
        .child(editing ? field(v, t, `fact-box-${n}`, "factInput", { size: "sm", label: "The fact" })
          : div().text_size(TEXT.sm).child(M.looksSecret(f.line) ? "(a line that looks like a secret; open the file to see it)" : f.text))
        .child(h_flex().gap(SPACE.xs).text_size(TEXT.xs).text_color(ink.sub).child(div().flex_none().child(f.date ?? "no date")).when(Boolean(f.from), (x) => x.child(cut(div()).flex_1().child(`· From ${f.from}`)))))
      .child(editing ? button(`fact-save-${n}`, "Save", t, save, { size: "sm" })
        : h_flex().flex_none()
          .child(iconButton(`fact-edit-${n}`, "pencil", "Edit", t, (cx) => { v.factEdit = f.key; v.factInput.set_value(f.text); v.factInput.focus(); cx.notify(); }))
          .child(iconButton(`fact-forget-${n}`, "trash", "Forget", t, (cx) => { v.bodyFocus.focus(); v.act(cx, () => M.forgetFact(b, f)); }))));
  });
  if (last) out.add("pages", line().py(SPACE.xs)
    .child(div().flex_1().min_w(0).text_size(TEXT.sm).text_color(ink.sub).child(`${from + 1}–${Math.min(from + FACTS, facts.length)} of ${facts.length}`))
    .child(button("fact-prev", "Previous", t, turn(page - 1), { size: "sm", disabled: page === 0 }))
    .child(button("fact-next", "Next", t, turn(page + 1), { size: "sm", disabled: page === last })));
  if (v.unreadable?.["topic files"]) out.add("topics-failed", words(v.unreadable["topic files"], ink.danger).pt(SPACE.sm));
  if ((v.topics ?? []).length) {
    out.add("topics", sectionHeader("mem-topics", "Topic files", t, { count: v.topics.length }), HEIGHT.md, SPACE.md);
    for (const f of v.topics) out.add(`topic-${f.name}`, listRow(`topic-${f.name}`, t, {
      leading: ic("file-text", 14, ink.sub), title: `memory/${f.name}`, meta: `${f.lines} lines`, onPress: () => openPath(`${b.home}/memory/${f.name}`),
    }), HEIGHT.row);
  }
  out.add("end", div().h(SPACE.sm), SPACE.sm, 0);
  return area("mem-facts", v.factScroll, out);
}

// ---- Settings ----
// Harness and model first, then what it may do, what it says, what runs by itself, what it has, and what
// deletes it last.

export function settingsTab(v, b, t) {
  const ink = tones(t), agent = S.agentOf(b);
  const models = v.models[agent] ?? S.AGENTS[agent]?.models ?? [["", "Default"]];
  const efforts = S.AGENTS[agent]?.efforts ?? null;
  const mode = H.modeOf(b, agent), picked = [S.agentName(agent), models.find(([id]) => id === (b.model ?? ""))?.[1] ?? (b.model || "Default")].join(" · ");
  const meta = (patch) => (cx) => v.act(cx, () => S.saveMeta(b, patch));
  const perm = S.permissionOf(b), look = W.lookOf(b), tidy = b.tidy ?? "off";
  const running = v.running?.[b.slug];
  const tidyAt = W.tidyAt?.(b) ?? "03:00", tidyLabel = W.tidyAtLabel?.(b) ?? "3 AM";
  const name = v.sName.value().trim(), says = settingsSays(v, b), taken = says.taken;
  const picking = (cx) => { v.picking = !v.picking; cx.timer.after(300, (cx) => cx.notify()); cx.notify(); };
  const sugg = v.sugg ?? {};
  const looked = sugg.looked ? `Last looked: ${dayName(sugg.looked)}, ${time(sugg.looked)}${sugg.took ? ` · took ${Math.max(1, Math.round(sugg.took / 1000))} s` : ""}${sugg.found != null ? ` · ${sugg.found} ${sugg.found === 1 ? "suggestion" : "suggestions"}` : ""}` : "The first look comes one interval after you turn it on.";

  const out = column();
  const part = (id, title) => out.add(`h-${id}`, sectionHeader(`set-h-${id}`, title, t), HEIGHT.md, SPACE.md);
  const sub = (id, text) => out.add(id, words(text, ink.sub).font_semibold(), undefined, SPACE.sm);
  const hint = (id, text, color) => out.add(id, words(text, color ?? ink.sub), undefined, SPACE.xs);
  const labelled = (id, text, control) => out.add(id, line().child(div().flex_1().min_w(0).text_size(TEXT.md).child(text)).child(control), undefined, SPACE.xs);
  const choose = (id, text, options, value, pick) => labelled(id, text,
    div().w(190).flex_none().child(dropdown(id, options, value, t, pick, { menu: v.setMenus[id], fill: true, label: text })));
  // On or off, with what that means under its name. It flips what was last pressed, not what was last drawn.
  const flip = (id, text, [now, set], about) => out.add(id, line().py(SPACE.hair).items_start()
    .child(v_flex().flex_1().min_w(0)
      .child(div().text_size(TEXT.md).child(text))
      .when(Boolean(about), (x) => x.child(div().text_size(TEXT.sm).text_color(ink.sub).child(about))))
    .child(toggle(id, now(), text, t, (_next, cx) => set(!now(), cx))), undefined, SPACE.xs);
  // A switch kept in the bot's file: `saved(bot)` reads it, `patch(on, meta)` writes it.
  const kept = (key, saved, patch) => [() => v.shows(b, key, saved(v.bots.find((x) => x.slug === b.slug) ?? b)), (on, cx) => v.flip(b, key, on, patch, cx)];

  if (v.note) hint("note", v.note, ink.danger);
  if (v.said) hint("said", v.said);
  // The card: its picture and its name.
  out.add("card", line().items_start().pt(SPACE.sm)
    .child(iconButton("set-face", "user-round", "Change picture", t, picking, { size: "row2", face: picture(lookOf(b), 40), press: false }))
    .child(v_flex().flex_1().min_w(0).gap(SPACE.xs)
      .child(h_flex().gap(SPACE.xs).items_start()
        .child(div().flex_1().min_w(0).child(field(v, t, "set-name", "sName", { label: "Name", error: taken ? "Another bot already has that name." : undefined })))
        .when(says.renamed && !taken, (el) => el.child(button("name-save", "Rename", t,
          (cx) => { v.bodyFocus.focus(); v.act(cx, async () => { await S.saveMeta(b, { name }); await S.brief(b); }); }, { kind: "primary" }))))
      .child(h_flex().child(button("set-pic", v.picking ? "Done" : "Change picture", t, picking, { size: "sm", kind: "ghost" })))));
  if (v.picking) pickerRows("set", lookOf(b), t, (patch, cx) => v.act(cx, async () => {
    if ("image" in patch) {
      if (patch.image) await S.saveMeta(b, { avatar: "image", picture: patch.image, mascotWas: lookOf(b).mascot });
      else await S.saveMeta(b, { avatar: `mascot:${patch.mascot ?? lookOf(b).mascot}`, picture: null });
    } else if (patch.mascot) await S.saveMeta(b, { avatar: `mascot:${patch.mascot}`, picture: null });
    if (patch.color) await S.saveMeta(b, { color: patch.color });
    if ("outfit" in patch) await S.saveMeta(b, { outfit: patch.outfit || null });
  }), v.pic, b.slug).forEach((row, n) => out.add(`pick-${n}`, div().w_full().min_w(0).px(SPACE.sm).child(row), undefined, SPACE.sm));

  part("agent", "Harness and model");
  // The harness and its model are picked from what this computer has (harnessview.js).
  labelled("set-harness", "Runs with", h_flex().max_w(230).min_w(0).flex_none().justify_end()
    .child(button("set-harness", picked, t, (cx) => v.pickHarness(b, cx), { size: "sm", say: `Harness and model: ${picked}` })));
  if (efforts) choose("set-effort", "Effort", efforts, b.effort ?? "", (key, cx) => v.configure(b, { effort: key }, cx));
  hint("agent-hint", S.driverOf(b) === "screen"
    ? "A new model is used the next time it opens a terminal; one that is running keeps its model. A new harness or permission ends it, and the next message starts a new conversation."
    : `A new model or effort applies from the bot's next message; its conversations carry on.${agent === "opencode" ? " Going back to Default takes effect in a new chat." : ""}`);

  part("perm", "Permissions");
  // Only the modes its harness can be held to; none: it goes by its own settings, and that is said.
  if (mode != null) choose("set-perm", "Permission", S.PERMISSIONS.filter(([key]) => H.modesOf(agent).includes(key)).map(([key, text]) => [key, text]), mode, (key, cx) => v.configure(b, { permission: key }, cx));
  hint("perm-hint", agent === "claude" ? `${perm[2]} The starting permission for its conversations and workers; anything beyond it asks in the chat.` : H.modeWords(agent, mode, S.agentName(agent)),
    mode === "full" ? ink.warn : ink.sub);

  part("notify", "Notifications");
  const notify = (key) => kept(key, (b) => b.notify?.[key] !== false, (on, meta) => ({ notify: { ...(meta.notify ?? {}), [key]: on } }));
  flip("set-n-needs", "Needs you", notify("needs"), "It asks you something, or an agent of its waits for your approval.");
  flip("set-n-done", "Finished", notify("done"), "It answers while you look elsewhere, or an automation has a result.");
  flip("set-n-failed", "Couldn't finish", notify("failed"), "An automation run or worker fails.");

  part("auto", "Automations");
  const active = kept("active", (b) => !b.paused, (on) => ({ paused: !on }));
  flip("set-active", "Active", active,
    active[0]() ? "Its schedules and memory upkeep run. Turn it off to pause all of that; you can still chat with it." : "Paused. Nothing runs for you until you turn it back on: no schedules or memory upkeep, and its mail waits.");
  if (W.LOOK_AROUND) {
    const patch = (more) => meta({ look: { ...(b.look ?? {}), ...more } });
    sub("look", "Look around");
    const around = (key, field) => kept(key, (b) => W.lookOf(b)[field], (on, meta) => ({ look: { ...(meta.look ?? {}), [field]: on } }));
    flip("set-look", "Look around", around("look", "on"), `A separate read-only run of ${b.name} that suggests next steps.`);
    choose("set-look-every", "How often", W.LOOK_PRESETS.map(([key, text]) => [key, text]), look.every, (key, cx) => patch({ every: key })(cx));
    flip("set-look-weekdays", "Weekdays only", around("weekdays", "weekdays"));
    labelled("look-for", "Look for", h_flex().w(220).flex_none().gap(SPACE.xs)
      .child(div().flex_1().min_w(0).child(field(v, t, "set-focus", "sFocus", { label: "Look for" })))
      .when(says.focus, (el) => el.child(button("focus-save", "Save", t, (cx) => { v.bodyFocus.focus(); patch({ focus: v.sFocus.value().trim() })(cx); }, { kind: "primary" }))));
    out.add("look-now", line()
      .child(div().flex_1().min_w(0).text_size(TEXT.sm).text_color(sugg.lastFailure ? ink.danger : ink.sub).child(sugg.lastFailure ? `The last look didn't finish: ${sugg.lastFailure}` : looked))
      .child(button("set-look-now", running === "look" ? "Looking…" : "Look now", t, (cx) => {
        if (running === "look") return;
        if (b.paused) v.tell("Turn the bot on to look around.", cx); else v.background(b, "look", cx);
      }, { size: "sm" })), undefined, SPACE.xs);
    hint("look-hint", "Each look is a run of your agent, so it uses your plan. It is off until you turn it on.");
  }
  choose("set-tidy", "Memory upkeep", [["off", "Off"], ["nightly", `Each night after ${tidyLabel}`], ["weekly", `Once a week, after ${tidyLabel}`]], tidy, (key, cx) => meta({ tidy: key })(cx));
  if (tidy !== "off") labelled("tidy-at", "Not before (HH:MM)", h_flex().flex_none().gap(SPACE.xs)
    .child(div().w(80).child(field(v, t, "set-tidy-at", "sTidyAt", { label: "Not before, hours and minutes" })))
    .when(says.tidyAt, (x) => x.child(button("tidy-at-save", "Save", t, (cx) => { v.bodyFocus.focus(); v.saveTidyAt(cx); }, { kind: "primary" }))));
  hint("tidy-hint", `${b.name} reads its chats since the last tidy-up, adds what you told it, merges repeated lines and files details into topic files. Lines without a date are never taken out, and nothing is erased.`);
  out.add("tidy-last", line()
    .child(div().flex_1().min_w(0).text_size(TEXT.sm).text_color(v.tidy?.note && !v.tidy?.last ? ink.danger : ink.sub)
      .child(!v.tidy ? "" : v.tidy.last ? `Last tidied ${dayName(v.tidy.last)}, ${time(v.tidy.last)} · ${v.tidy.changes ?? 0} ${v.tidy.changes === 1 ? "change" : "changes"}` : v.tidy.note || "It hasn't tidied yet."))
    .when(Boolean(v.tidy?.last), (el) => el.child(button("set-tidy-review", "Review", t, () => reviewDialog(b.slug), { size: "sm" })))
    .child(button("set-tidy-now", running === "tidy" ? "Tidying…" : "Tidy now", t, (cx) => { if (running !== "tidy") v.background(b, "tidy", cx); }, { size: "sm" })), undefined, SPACE.xs);
  choose("set-stale", "Items go stale after", S.STALE_CHOICES.map((d) => [String(d), d ? `${d} days` : "Never"]), String(S.staleDays(b)), (key, cx) => meta({ stale: Number(key) })(cx));

  part("tools", "Tools and skills");
  sub("tools", "Tools");
  hint("tools-hint", "MCP servers only this bot has, on top of your own. Herdr keeps them outside its folder, so only you change them: put no password or key there.");
  for (const x of v.tools ?? []) out.add(`tool-${x.name}`, line().id(`tool-${x.name}`).h(HEIGHT.row)
    .child(ic("plug", 14, ink.sub)).child(cut(div()).max_w(150).text_size(TEXT.md).child(x.name))
    .child(cut(div()).flex_1().text_size(TEXT.sm).text_color(ink.sub).child(x.what))
    .child(iconButton(`tool-del-${x.name}`, "trash", `Remove ${x.name}`, t, (cx) => { v.bodyFocus.focus(); v.act(cx, () => S.setTool(b, x.name, null)); })), HEIGHT.row);
  out.add("tool-new", line()
    .child(div().flex_1().min_w(0).child(field(v, t, "tool-box", "toolIn", { label: "A tool to add" })))
    .when(Boolean(v.toolIn.value().trim()), (el) => el.child(button("tool-add", "Add", t, (cx) => {
      const text = v.toolIn.value().trim();
      v.toolIn.focus(); v.toolIn.set_value(""); v.act(cx, () => S.addTool(b, text));
    }, { kind: "primary" }))), undefined, SPACE.xs);
  sub("skills", "Skills");
  if (v.unreadable?.skills) hint("skills-failed", v.unreadable.skills, ink.danger);
  if (v.skills != null && !v.skills.length) hint("skills-none", `${b.name} has no skills of its own yet. It writes one when you ask it to remember how to do a job.`);
  for (const x of v.skills ?? []) out.add(`skill-${x.name}`, listRow(`skill-${x.name}`, t, {
    leading: ic("sparkles", 14, ink.sub), title: x.name, sub: x.about, tip: x.about,
    onPress: () => openPath(`${b.home}/.claude/skills/${x.name}/SKILL.md`),
  }), HEIGHT.row2);

  part("chats", "Chats");
  flip("set-asknew", "Ask before a new Home Chat", [() => shared("bots.askNewChat") !== false, (on) => setShared("bots.askNewChat", on)],
    "For all bots. The conversation it replaces stays in the list as a chat of its own.");

  part("folder", "Folder");
  out.add("folder", line()
    .child(button("set-folder", "Open folder", t, () => openPath(b.home)))
    .child(button("set-export", "Export…", t, (cx) => v.act(cx, async () => { v.said = `Exported to ${(await W.exportBot(b, v.purpose[b.slug] ?? "")).replace(home(), "~")}: its soul, picture, skills, notes and schedules (no memory, items or chats).`; }, "export"))), undefined, SPACE.xs);

  part("danger", "Danger zone");
  out.add("delete", line().child(button("set-delete", "Delete bot…", t,
    () => v.confirm(b, `Delete ${b.name}?`, `Its folder is moved to ${S.removedDir().replace(home(), "~")}, with its soul and memory. Nothing is erased, and it can be undone for a minute.`, "deleteyes"),
    { kind: "danger", icon: "trash" })), undefined, SPACE.xs);
  out.add("end", div().h(SPACE.lg), SPACE.lg, 0);
  return area("set-rows", v.setScroll, out);
}

export { setPicture };

// The Memory page: what the bot knows (MEMORY.md as one fact per row, with a quick-add field above), and its
// history of changes with Undo. After Orca's BotMemoryPanel.tsx, BotMemoryList.tsx, BotMemoryHistory.tsx and
// settings-view/BotMemoryTopicFiles.tsx. The data and the edits are in memory.js.

import { div } from "gpui-kit";
import { v_flex, h_flex, Input, Textarea } from "gpui-base";
import { exec } from "./win.js";
import * as M from "./memory.js";
import { MEMORY_CAP } from "./bot.js";
import { ic, iconButton, small, hhmm } from "./ui.js";
import { tint, group, row } from "./controls.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2025-11-24" as "Nov 24". */
const shortDate = (date) => { const [, m, d] = String(date).split("-").map(Number); return m ? `${MONTHS[m - 1]} ${d}` : date; };
/** A history day: Today, Yesterday, then "Nov 24". */
function dayOf(ms) {
  const d = new Date(ms), n = new Date(), y = new Date(Date.now() - 86400000);
  return d.toDateString() === n.toDateString() ? "Today" : d.toDateString() === y.toDateString() ? "Yesterday" : `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}
const bulletless = (line) => String(line).replace(/^\s*[-*]\s+/, "").trim();
const openFile = (path) => { exec("open", [path]).catch(() => {}); };

/** Adds what the quick-add field holds as a fact; a fact memory already has says so (Orca's toast). */
export function addFactNow(v, b, cx) {
  const text = v.memAdd.value().trim();
  if (!text) return;
  v.memAdd.set_value("");
  v.act(cx, async () => { const r = await M.addFact(b, text); if (r?.already) v.tell("That fact is already in memory.", cx); });
}
/** The open edit of a fact: saved as it stands. */
export function saveFactEdit(v, b, cx) {
  const f = M.parseFacts(v.disk ?? "").find((x) => x.key === v.factEdit);
  const text = v.factInput.value();
  v.factEdit = null;
  if (f && text.trim()) v.act(cx, () => M.editFact(b, f, text));
}
/** Leaving the page saves what was being typed, as Soul's editor does (Orca's useSaveOnClose). */
export function saveMemoryDrafts(v, b, cx) {
  if (!b) return;
  const f = v.factEdit && M.parseFacts(v.disk ?? "").find((x) => x.key === v.factEdit);
  if (f && v.factInput.value().trim() && v.factInput.value().trim() !== f.text) saveFactEdit(v, b, cx);
  v.factEdit = null;
  if (v.memAdd.value().trim()) addFactNow(v, b, cx);
}

// ---- What it knows ----

function factRows(v, b, t, facts) {
  const edit = (f) => (cx) => { v.factEdit = f.key; v.factInput.set_value(f.text); v.factInput.focus(); cx.notify(); };
  const editor = () => v_flex().gap(8).p(10).bg(t.background)
    .child(div().px(8).py(6).rounded(6).border_1().border_color(t.accent).child(Textarea.new(v.factInput).w_full().text_size(13)))
    .child(h_flex().gap(4).justify_end().child(small("fact-cancel", "Cancel", t, (cx) => { v.factEdit = null; cx.notify(); }))
      .child(small("fact-save", "Save", t, (cx) => saveFactEdit(v, b, cx))));
  const source = (f) => {
    const { text, url } = M.sourceLink(f.from);
    return url ? h_flex().id(`fact-src-${f.key}`).gap(2).items_center().min_w(0).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(() => openFile(url))
      .child(div().truncate().child(`From ${text}`)).child(ic("external-link", 10, t.dim)) : div().truncate().child(`From ${text}`);
  };
  return facts.map((f, n) => {
    if (v.factEdit === f.key) return editor();
    const on = v.hoverFact === f.key;
    return v_flex().id(`fact-${n}`).relative().px(12).py(8).gap(4).when(on, (el) => el.bg(tint(t.foreground, 0.04)))
      .on_hover((inside, cx) => { if (inside) v.hoverFact = f.key; else if (v.hoverFact === f.key) v.hoverFact = null; cx.notify(); })
      .child(div().id(`fact-text-${n}`).cursor_pointer().text_size(13).on_click((_e, cx) => edit(f)(cx))
        .child(M.looksSecret(f.line) ? "(a line that looks like a secret; open the file to see it)" : f.text))
      .when(Boolean(f.date || f.from), (el) => el.child(h_flex().gap(6).items_center().min_w(0).text_size(10.5).text_color(t.dim)
        .when(Boolean(f.date), (x) => x.child(div().flex_none().child(shortDate(f.date))))
        .when(Boolean(f.date && f.from), (x) => x.child("·"))
        .when(Boolean(f.from), (x) => x.child(source(f)))))
      .when(on, (el) => el.child(h_flex().absolute().top(6).right(8).pl(6).gap(0).rounded(6).bg(t.chrome)
        .child(iconButton(`fact-edit-${n}`, "pencil", t, (cx) => edit(f)(cx)).tooltip("Edit"))
        .child(iconButton(`fact-forget-${n}`, "trash", t, (cx) => v.act(cx, () => M.forgetFact(b, f)), t.ansi1).tooltip("Forget"))));
  });
}

function topicGroups(v, b, t) {
  const files = v.topics ?? [];
  const topics = files.filter((f) => f.name !== "archive.md"), archive = files.find((f) => f.name === "archive.md");
  const lines = (f) => `${f.lines} ${f.lines === 1 ? "line" : "lines"}`;
  const open = (f) => () => openFile(`${b.home}/memory/${f.name}`);
  const link = ic("external-link", 14, t.muted);
  return [
    topics.length ? group(t, { title: "Topic files", id: "topics" }, topics.map((f) => row(t, { id: `topic-${f.name}`, icon: "file-text", title: f.name, detail: lines(f), end: link, onOpen: open(f), wrap: false }))) : null,
    archive ? group(t, { id: "archive" }, [row(t, { id: "topic-archive", icon: "history", title: "archive.md", detail: lines(archive), end: link, onOpen: open(archive), wrap: false })]) : null,
  ].filter(Boolean);
}

function factsTab(v, b, t) {
  const facts = M.parseFacts(v.disk ?? "");
  const count = facts.length, pct = Math.min(100, (count / MEMORY_CAP) * 100), words = Boolean(v.memAdd.value().trim());
  const quick = h_flex().id("mem-quick").h(36).px(12).gap(8).flex_none().items_center().rounded(8).border_1().border_color(t.input).bg(t.background)
    .on_key_down((e, cx) => { if (e.key === "escape" && words) { cx.stop_propagation(); v.memAdd.set_value(""); v.memAdd.blur(); cx.notify(); } })
    .child(ic("plus", 14, t.muted)).child(Input.new(v.memAdd).flex_1().min_w(0).h_full().text_size(13))
    .when(words, (el) => el.child(small("mem-add", "Save", t, (cx) => addFactNow(v, b, cx))));
  const title = h_flex().gap(4).items_center().child(div().text_size(11).font_family("monospace").child("MEMORY.md"))
    .child(iconButton("mem-file", "external-link", t, () => openFile(`${b.home}/MEMORY.md`)).tooltip("Open as file"));
  const meter = h_flex().gap(8).items_center().text_size(10.5).text_color(count > MEMORY_CAP ? "#f97316" : t.muted)
    .child(div().tooltip("A session loads the first 200 lines.").child(`${count} / ${MEMORY_CAP} lines`))
    .child(div().w(40).h(4).overflow_hidden().rounded(2).bg(tint(t.foreground, 0.1)).child(div().h_full().w(40 * pct / 100).rounded(2).bg(tint(t.foreground, 0.6))));
  const list = factRows(v, b, t, facts);
  return v_flex().gap(14).flex_none().child(quick)
    .child(group(t, { title, action: meter, id: "facts" }, list.length ? list : [div().px(12).py(12).text_size(12).text_color(t.muted).child("No facts saved yet.")]))
    .children(topicGroups(v, b, t));
}

// ---- History ----

function historyRow(v, b, t, r) {
  const open = v.histOpen === r.id, secret = [...r.added, ...r.removed].some(M.looksSecret), kind = M.kindOf(r);
  const icon = { tidy: "sparkles", undo: "rotate-ccw", edit: "pencil", forget: "minus", add: "plus" }[kind];
  const undoable = !r.undone && !secret && r.by !== "kept" && r.by !== "undo";
  const minus = r.removed, plus = r.by === "kept" ? r.kept ?? [] : r.added;
  const line = (sign, l, color) => h_flex().gap(6).items_start().text_color(color).child(div().flex_none().child(sign)).child(div().min_w(0).child(M.looksSecret(l) ? "(a secret-looking line)" : bulletless(l)));
  return v_flex().id(`hist-${r.id}`).px(12).py(10).gap(8).when(r.undone, (el) => el.opacity(0.55))
    .child(h_flex().id(`hist-head-${r.id}`).gap(10).items_start().cursor_pointer().on_click((_e, cx) => { v.histOpen = open ? null : r.id; cx.notify(); })
      .child(div().mt(2).size(16).flex_none().flex().items_center().justify_center().rounded(4).bg(tint(t.foreground, 0.07)).child(ic(icon, 10, t.muted)))
      .child(v_flex().flex_1().min_w(0).child(div().text_size(13).child(M.titleOf(r)))
        .child(h_flex().gap(6).mt(2).text_size(10.5).text_color(t.muted).child(div().flex_1().min_w(0).truncate().child(`${M.sourceOf(r)}${r.undone ? " · undone" : ""}`)).child(div().flex_none().child(hhmm(r.at)))))
      .child(div().mt(2).flex_none().child(ic(open ? "chevron-down" : "chevron-right", 14, t.dim))))
    .when(open, (el) => el.child(v_flex().ml(26).gap(8)
      .child(v_flex().gap(4).p(8).rounded(6).bg(tint(t.foreground, 0.045)).text_size(11).font_family("monospace")
        .children(minus.map((l) => line("−", l, t.muted))).children(plus.map((l) => line("+", l, t.foreground))))
      .when(undoable, (x) => x.child(h_flex().justify_end().child(h_flex().id(`undo-${r.id}`).h(22).px(8).gap(4).items_center().rounded(6).text_size(11.5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => v.act(cx, () => M.undo(b, r.id))).child(ic("undo-2", 12, t.muted)).child("Undo"))))));
}

function historyTab(v, b, t) {
  const rows = v.history ?? [];
  if (!rows.length) return div().px(4).text_size(12).text_color(t.muted).child("No changes yet.");
  const days = [];
  for (const r of rows) {
    const d = dayOf(r.at);
    if (days.at(-1)?.day === d) days.at(-1).rows.push(r); else days.push({ day: d, rows: [r] });
  }
  return v_flex().gap(14).flex_none().children(days.map(({ day, rows: list }) => group(t, { title: day, id: `hist-day-${day}` }, list.map((r) => historyRow(v, b, t, r)))));
}

/** The Memory page: its two tabs, then what they show. */
export function memoryBody(v, b, t) {
  const tab = v.memTab === "history" ? "history" : "facts";
  const count = M.parseFacts(v.disk ?? "").length;
  const seg = (key, label, badge) => h_flex().id(`mem-tab-${key}`).flex_1().h(24).gap(4).items_center().justify_center().rounded(5).text_size(12).font_medium().cursor_pointer()
    .bg(tab === key ? t.background : tint(t.foreground, 0)).text_color(tab === key ? t.foreground : t.muted)
    .on_click((_e, cx) => { if (v.memTab !== key) { saveMemoryDrafts(v, b, cx); v.memTab = key; v.histOpen = null; cx.notify(); } })
    .child(label).when(Boolean(badge), (el) => el.child(div().px(6).rounded(8).bg(tint(t.foreground, 0.08)).text_size(10).text_color(t.muted).child(String(badge))));
  return v_flex().id("mem-body").flex_1().min_h(0).overflow_y_scrollbar().gap(10)
    .child(h_flex().p(2).gap(2).flex_none().rounded(8).bg(tint(t.foreground, 0.07)).child(seg("facts", "What it knows", count)).child(seg("history", "History")))
    .child(tab === "facts" ? factsTab(v, b, t) : historyTab(v, b, t));
}

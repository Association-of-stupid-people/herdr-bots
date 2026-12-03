// A group's right panel (Orca: BotGroupPanelHeader.tsx, BotGroupItemsPanel.tsx): the group's picture opening its
// members, its name and a counts line, the filter, group settings and more, then the Items of every member merged:
// per-bot filter, "Needs you only", the sections of a bot's Home, and one item opened with a way back.
// Drawn from the state main.js keeps: `v.group`, `v.gFilter` { bots: [slug], needs }, `v.gOpen`, `v.gMore`, `v.roomNext`.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { shared } from "herdr";
import * as S from "./store.js";
import { CLEAR, ic, picture, lookOf, small, iconButton } from "./ui.js";
import { glyph, sectionOf, FOLDED, itemTab } from "./home.js";
import { faces, lineOf } from "./side.js";
import { whenLabel } from "./dialogs.js";
import { groupDialog, menu } from "./nav.js";

const SECTIONS = [["needs_you", "Needs you"], ["working", "In progress"], ["waiting", "Waiting"], ["planned", "Planned"], ["snoozed", "Snoozed"], ["stale", "Stale"], ["closed", "Closed"]];
const PAGE = { open: 5, closed: 50 };
const NAMED = 3; // names the picture's label lists before "and N more"

/** "Ana", "Ana or Bo", "Ana, Bo or Cy". */
const orNames = (bots) => { const n = bots.map((b) => b.name), last = n.pop(); return n.length ? `${n.join(", ")} or ${last}` : last ?? ""; };

/** The members' items merged, with the filter applied: [{ b, i }]. */
export function merged(v, members) {
  const f = v.gFilter ?? { bots: [], needs: false };
  const bots = f.bots.filter((s) => members.some((b) => b.slug === s));
  const out = [];
  for (const b of members) {
    if (bots.length && !bots.includes(b.slug)) continue;
    for (const i of v.itemsBy[b.slug] ?? []) if (!f.needs || (i.status === "needs_you" && !i.snoozed)) out.push({ b, i });
  }
  return out;
}

/** What the header's second line says: who needs you, who works, else when the next scheduled run is. */
function countsLine(v, members) {
  const needs = members.reduce((n, b) => n + v.needs(b), 0);
  const working = members.filter((b) => ["working", "starting"].includes(S.overall(b))).length;
  const parts = [needs ? (needs === 1 ? "1 needs you" : `${needs} need you`) : null, working ? `${working} working` : null].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  const next = v.roomNext;
  return next ? `Idle · next ${whenLabel(next.at)} · ${next.name}` : "Idle";
}

function header(v, g, members, t) {
  const names = members.slice(0, NAMED).map((b) => b.name);
  const label = members.length > NAMED ? `Members: ${names.join(", ")} and ${members.length - NAMED} more` : `Members: ${names.join(", ")}`;
  const f = v.gFilter ?? { bots: [], needs: false }, active = f.bots.length > 0 || f.needs;
  return h_flex().px(8).pt(10).pb(6).gap(10).flex_none().items_center()
    // Its picture opens the member list: each member with its sidebar line.
    .child(div().id("grp-face").size(36).flex_none().rounded(9).cursor_pointer().tooltip(members.length ? label : "Members")
      .on_click(() => menu([[`Members ${members.length}`, null], ...members.map((b) => [b.name, `gmember-${b.slug}`, false, lineOf(v, b)[0] || " "])]))
      .child(members.length ? faces(members, 36, t, t.chrome)
        : h_flex().size(36).items_center().justify_center().rounded(36).border_1().border_color(t.input).child(ic("users", 16, t.muted))))
    .child(v_flex().flex_1().min_w(0)
      .child(div().text_size(14).font_semibold().truncate().child(g.name))
      .child(div().text_size(12).text_color(t.muted).truncate().child(members.length ? countsLine(v, members) : "No bots in this group")))
    .when(members.length > 0, (el) => el.child(h_flex().id("grp-filter").size(22).flex_none().items_center().justify_center().rounded(6).cursor_pointer().tooltip("Filter")
      .bg(active ? t.selected : CLEAR).hover((s) => s.bg(t.hover)).on_click(() => filterMenu(v, members)).child(ic("filter", 14, active ? t.foreground : t.muted))))
    .child(iconButton("grp-settings", "settings", t, () => groupDialog(g.id)).tooltip("Group settings…"))
    .child(iconButton("grp-more", "ellipsis", t, () => menu([["Manage members…", `gmembers-${g.id}`], ["Delete group…", `gdelete-${g.id}`, true]])).tooltip("More"));
}

function filterMenu(v, members) {
  const f = v.gFilter ?? { bots: [], needs: false }, on = (x) => (x ? "✓ " : "   ");
  const counts = (b) => (v.itemsBy[b.slug] ?? []).filter((i) => !["done", "canceled"].includes(i.status)).length;
  menu([["Filter", null], ...members.map((b) => [`${on(f.bots.includes(b.slug))}${b.name} · ${counts(b)}`, `gf-bot-${b.slug}`]),
    [`${on(f.needs)}Needs you only`, "gf-needs"], ...(f.bots.length || f.needs ? [["Clear filters", "gf-clear"]] : [])]);
}

// The filters in force, each with a way to remove it.
function chips(v, members, t) {
  const f = v.gFilter ?? { bots: [], needs: false };
  const chip = (id, text, drop) => h_flex().id(id).h(22).pl(8).pr(5).gap(5).flex_none().items_center().rounded(11).bg(t.raised).border_1().border_color(t.border).cursor_pointer()
    .text_size(11.5).text_color(t.foreground).hover((s) => s.bg(t.hover)).tooltip("Remove filter").on_click((_e, cx) => drop(cx)).child(text).child(ic("x", 11, t.dim));
  const shown = f.bots.map((s) => members.find((b) => b.slug === s)).filter(Boolean);
  if (!shown.length && !f.needs) return null;
  return h_flex().px(14).pb(6).gap(6).flex_wrap().items_center()
    .children(shown.map((b) => chip(`gchip-${b.slug}`, b.name, (cx) => v.groupFilter(`bot-${b.slug}`, cx))))
    .when(f.needs, (el) => el.child(chip("gchip-needs", "Needs you only", (cx) => v.groupFilter("needs", cx))))
    .child(small("gchip-clear", "Clear filters", t, (cx) => v.groupFilter("clear", cx)));
}

// One row: the item's mark, its number and title, and the member it is from.
function itemRow(v, { b, i }, t) {
  const ask = i.status === "needs_you" && !i.snoozed ? i.asks?.[0]?.question : "";
  return h_flex().id(`gi-${b.slug}-${i.n}`).min_h(30).px(8).py(4).gap(8).flex_none().items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => v.openGroupItem(b.slug, i.n, cx))
    .child(glyph(i, t, S.statusOf(b, i.chat) === "working"))
    .child(v_flex().flex_1().min_w(0)
      .child(h_flex().gap(6).min_w(0).child(div().flex_none().text_size(12).text_color(t.dim).child(`#${i.n}`))
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(i.status === "needs_you" && !i.snoozed ? t.foreground : t.muted).child(i.title)))
      .when(Boolean(ask), (el) => el.child(div().truncate().text_size(11.5).text_color(t.dim).child(ask))))
    .child(div().flex_none().tooltip(b.name).child(picture(lookOf(b), 18)));
}

function section(v, key, label, rows, t, seen) {
  const open = FOLDED[key] ? Boolean((v.gOpen ?? {})[key]) : (v.gOpen ?? {})[key] !== false;
  const fresh = rows.filter((r) => (r.i.mtime ?? 0) > seen).length;
  const cap = (v.gMore ?? {})[key] ?? (key === "closed" ? PAGE.closed : PAGE.open);
  // What asks for an answer is never folded away behind "Show more".
  const shown = key === "needs_you" ? rows : rows.slice(0, cap);
  return v_flex().flex_none().gap(1)
    .child(h_flex().id(`gsec-${key}`).h(28).px(8).gap(4).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { v.gOpen = { ...(v.gOpen ?? {}), [key]: !open }; cx.notify(); })
      .child(div().text_size(12).font_semibold().child(label)).child(ic(open ? "chevron-down" : "chevron-right", 12, t.dim))
      .child(div().flex_1())
      .child(div().text_size(11.5).text_color(t.dim).child(fresh ? `${rows.length} · ${fresh} new` : String(rows.length))))
    .when(open, (el) => el.children(shown.map((r) => itemRow(v, r, t)))
      .when(shown.length < rows.length, (x) => x.child(h_flex().px(8).pt(2).child(small(`gmore-${key}`, `Show ${Math.min(rows.length - shown.length, PAGE.closed)} more`, t,
        (cx) => { v.gMore = { ...(v.gMore ?? {}), [key]: cap + (key === "closed" ? PAGE.closed : PAGE.open * 4) }; cx.notify(); })))));
}

// What the list says when it is empty: nothing yet, or nothing under the filter.
function empty(v, members, t) {
  const f = v.gFilter ?? { bots: [], needs: false };
  const picked = members.filter((b) => f.bots.includes(b.slug));
  const title = picked.length ? (f.needs ? `Nothing from ${orNames(picked)} needs you` : `No items from ${orNames(picked)}`)
    : f.needs ? "Nothing needs you." : f.bots.length ? "No items match." : "No items from this group yet";
  return v_flex().px(24).py(48).gap(8).items_center().text_size(12).text_color(t.muted)
    .child(ic("list-checks", 20, t.muted)).child(div().text_size(13).font_medium().text_color(t.foreground).child(title))
    .when(picked.length > 0 || f.needs, (el) => el.child(small("gempty-clear", "Clear filters", t, (cx) => v.groupFilter("clear", cx))));
}

/** The panel: the header over the merged Items, or one item opened (its Back returns to the list). */
export function groupPanel(v, g, members, t, wide) {
  const item = v.openItem;
  const body = (() => {
    if (item && v.bot) return itemTab(v, v.bot, item, t, wide);
    const all = merged(v, members), seen = v.gSeenWas ?? Date.now();
    const f = v.gFilter ?? { bots: [], needs: false };
    const by = new Map(SECTIONS.map(([k]) => [k, []]));
    for (const r of all.sort((x, y) => y.i.mtime - x.i.mtime)) by.get(sectionOf(r.i))?.push(r);
    const asking = by.get("needs_you").length > 0;
    return v_flex().id("grp-body").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(14).gap(8)
      .child(chips(v, members, t) ?? div())
      // Nothing waits on the owner: said once, at the top, unless every member is paused.
      .when(all.length > 0 && !asking && !f.needs && members.some((b) => !b.paused), (el) => el.child(div().px(8).py(2).text_size(13).text_color(t.muted).child("Nothing needs you")))
      .children(SECTIONS.filter(([k]) => by.get(k).length).map(([k, label]) => section(v, k, label, by.get(k), t, seen)))
      .when(all.length === 0 && members.length > 0, () => empty(v, members, t));
  })();
  return v_flex().h_full().flex_none().bg(t.chrome).when(wide, (el) => el.w(340).border_l(1).border_color(t.border)).when(!wide, (el) => el.flex_1().min_w(0))
    .when(!(item && v.bot), (el) => el.child(header(v, g, members, t)))
    .child(body);
}

// Drawing helpers shared by the mod's views: icons, buttons, pictures, small text helpers.

import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";

export const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const CLEAR = "#00000000";
export const ORANGE = "#f97316"; // needs you
// Orca's mascots (mascots/NOTICE.md) and the tile colors its picture picker offers.
export const MASCOTS = ["A1", "B1", "D1", "E1", "F1", "G1", "H1", "H2", "I1", "J1", "K2", "L2", "M1", "N1", "O1", "P3", "Q1", "R3", "T1"];
/** A mascot Orca no longer offers in its picker; a bot or template that has it keeps it. */
export const RETIRED = ["S2"];
export const TILES = [["Sky", "#b3dbf4"], ["White", "#ffffff"], ["Lavender", "#c9b8e8"], ["Pink", "#f4c4cf"], ["Peach", "#f8cfa8"], ["Butter", "#f6e3a1"],
  ["Sage", "#c5dfb5"], ["Mint", "#b5e3d8"], ["Slate", "#8fa3b8"], ["Graphite", "#3a3f4b"], ["Ink", "#1f2126"]];
/** What a mascot can wear (Orca's outfits; their art is in mascots/outfits/). */
export const OUTFITS = [["", "No outfit"], ["tie", "Tie"], ["detective", "Detective"], ["hard-hat", "Hard hat"], ["reviewer", "Reviewer"], ["night-shift", "Night shift"],
  ["artist", "Artist"], ["scientist", "Scientist"], ["party", "Party"], ["security", "Security"]];

export const clip = (s, n) => { s = String(s ?? "").replace(/[#*`>_]/g, "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
export const labelOf = (list, key) => (list.find(([k]) => k === (key ?? "")) ?? [key, key || list[0][1]])[1];
export const hash = (text) => { let h = 0; for (const c of text) h = (h * 31 + c.charCodeAt(0)) % 9973; return h; };
export const span = (ms) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };
export const ago = (ms) => { const s = (Date.now() - ms) / 1000; return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; };
export const two = (n) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A time as people write it: "5:46 PM", and with its day, "Nov 24, 5:46 PM". */
export const hhmm = (ms) => { const d = new Date(ms), h = d.getHours(); return `${h % 12 || 12}:${two(d.getMinutes())} ${h < 12 ? "AM" : "PM"}`; };
export const dayTime = (ms) => { const d = new Date(ms); return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${hhmm(ms)}`; };
export const clock = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}`; };

export const mascotOf = (b) => { const id = b.avatar === "image" ? String(b.mascotWas ?? "") : String(b.avatar ?? "").replace("mascot:", ""); return MASCOTS.includes(id) || RETIRED.includes(id) ? id : MASCOTS[hash(b.slug) % MASCOTS.length]; };
export const tileOf = (b) => (/^#[0-9a-f]{6}$/i.test(b.color ?? "") ? b.color : TILES[0][1]);
/** How a bot is drawn: its mascot (or its owner's own picture), tile color and outfit. */
export const lookOf = (b) => ({ mascot: mascotOf(b), color: tileOf(b), outfit: OUTFITS.some(([key]) => key && key === b.outfit) ? b.outfit : "",
  image: b.avatar === "image" && b.picture ? String(b.picture) : null });

// A color dark enough that the mascot needs its light rim (Orca: relative luminance under 0.18).
const linear = (c) => { const x = parseInt(c, 16) / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
export const isDark = (color) => /^#[0-9a-f]{6}$/i.test(color ?? "") && 0.2126 * linear(color.slice(1, 3)) + 0.7152 * linear(color.slice(3, 5)) + 0.0722 * linear(color.slice(5, 7)) < 0.18;

let outfitAt = null; // outfit -> mascot -> [x, y, w, h] on a 128 px tile
/** Where each outfit sits on each mascot (mascots/outfits.json), given once it is read. */
export const setOutfits = (table) => { outfitAt = table; };

/** Herdr's own ring spinner (as its tab bar draws it), turning natively. */
export const spinner = (size, color) => svg("mods/bots/icons/spinner.svg").size(size).flex_none().text_color(color).spin(900);
/** How the mod's own fades and slides move: short, and slowing as they arrive. */
export const FADE = { duration: 200, easing: "ease-out" };
export const QUICK = { duration: 130, easing: "ease-out" };

/** A line icon (Lucide, icons/), drawn in `color`. */
export const ic = (name, size, color) => svg(`mods/bots/icons/${name}.svg`).size(size).flex_none().text_color(color);

/**
 * A bot's picture: its mascot on its colored tile (with a light rim on a dark tile, and its
 * outfit over it), or its owner's own image. `look`: `lookOf(b)`, or a mascot's id with a color.
 */
export function picture(look, colorOrSize, maybeSize) {
  const l = typeof look === "string" ? { mascot: look, color: colorOrSize, outfit: "", image: null } : look;
  const size = typeof look === "string" ? maybeSize : colorOrSize;
  const layer = (path) => image(path).absolute().top(0).left(0).size(size);
  const tile = div().relative().size(size).flex_none().rounded(size * 0.19).bg(l.color).overflow_hidden();
  if (l.image) return tile.child(layer(l.image));
  const at = l.outfit && outfitAt?.[l.outfit]?.[l.mascot], k = size / 128;
  return tile
    .when(isDark(l.color), (el) => el.child(layer(`mods/bots/mascots/${l.mascot}-rim.webp`)))
    // One outfit redraws the face (the eyes look down at what it reads).
    .child(layer(l.outfit === "reviewer" ? `mods/bots/mascots/outfits/reviewer-face-${l.mascot}.webp` : `mods/bots/mascots/${l.mascot}.webp`))
    .when(Boolean(at), (el) => el.child(image(`mods/bots/mascots/outfits/${l.outfit}-${l.mascot}.webp`).absolute().left(at[0] * k).top(at[1] * k).w(at[2] * k).h(at[3] * k)));
}

export function button(id, label, t, action, solid = false) {
  return h_flex().id(id).h(26).px(10).flex_none().items_center().rounded(7).border_1()
    .border_color(solid ? t.solid : t.input).bg(solid ? t.solid : t.raised)
    .text_color(solid ? t.solid_foreground : t.foreground).text_size(12).font_medium().cursor_pointer()
    .hover((s) => s.opacity(0.85)).on_click((_e, cx) => action(cx)).child(label);
}

/** A small square button holding one icon. */
export function iconButton(id, name, t, action, color) {
  return h_flex().id(id).size(22).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
    .hover((s) => s.bg(t.hover)).on_click((e, cx) => action(cx, e)).child(ic(name, 14, color ?? t.muted));
}

/** A small bordered text button, for rows. */
export const small = (id, label, t, action) => h_flex().id(id).h(22).px(8).flex_none().items_center().rounded(6).border_1().border_color(t.input)
  .text_size(11.5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => action(cx)).child(label);

/** A row of choices, one chosen: [[key, label]]. */
export function pills(id, options, value, t, pick) {
  return h_flex().flex_wrap().gap(4).children(options.map(([key, text]) => {
    const on = (value ?? "") === key;
    return h_flex().id(`${id}-${key || "default"}`).h(24).px(10).items_center().rounded(7).cursor_pointer()
      .border_1().border_color(on ? t.accent : t.input).bg(on ? t.selected : CLEAR)
      .text_size(11.5).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => pick(key, cx)).child(text);
  }));
}

/** A small heading over a group of controls. */
export const label = (text, t) => div().pt(12).pb(5).text_size(10.5).font_semibold().text_color(t.dim).child(text);

/** A node of a layout tree by id. */
export function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const hit = find(child, id); if (hit) return hit; }
  return null;
}

// A tab's name as Herdr's own tab bar shows it (mods/tabs): one nobody named follows its agent's live title.
const cleanTitle = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
export function tabLabel(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = cleanTitle(lead.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

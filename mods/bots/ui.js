// Drawing helpers shared by the mod's views: icons, buttons, pictures, small text helpers.

import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { notify, shared, terminals } from "herdr";
import * as Win from "./win.js";
import * as Env from "./env.js";
import { button as kitButton } from "./kit.js";
import { press, release } from "./reading.js";

export const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const CLEAR = "#00000000";
export const ORANGE = "#f97316"; // needs you
// Orca's mascots (mascots/NOTICE.md) and the tile colors its picture picker offers.
export const MASCOTS = ["A1", "B1", "D1", "E1", "F1", "G1", "H1", "H2", "I1", "J1", "K2", "L2", "M1", "N1", "O1", "P3", "Q1", "R3", "T1"];
export const TILES = [["Sky", "#b3dbf4"], ["White", "#ffffff"], ["Lavender", "#c9b8e8"], ["Pink", "#f4c4cf"], ["Peach", "#f8cfa8"], ["Butter", "#f6e3a1"],
  ["Sage", "#c5dfb5"], ["Mint", "#b5e3d8"], ["Slate", "#8fa3b8"], ["Graphite", "#3a3f4b"], ["Ink", "#1f2126"]];
/** What a mascot can wear (Orca's outfits; their art is in mascots/outfits/). */
export const OUTFITS = [["", "No outfit"], ["tie", "Tie"], ["detective", "Detective"], ["hard-hat", "Hard hat"], ["reviewer", "Reviewer"], ["night-shift", "Night shift"],
  ["artist", "Artist"], ["scientist", "Scientist"], ["party", "Party"], ["security", "Security"]];

export const clip = (s, n) => { s = String(s ?? "").replace(/[#*`>_]/g, "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1).replace(/[\ud800-\udbff]$/, "") + "…" : s; }; // not through an emoji
export const labelOf = (list, key) => (list.find(([k]) => k === (key ?? "")) ?? [key, key || list[0][1]])[1];
export const hash = (text) => { let h = 0; for (const c of text) h = (h * 31 + c.charCodeAt(0)) % 9973; return h; };
// Times are written in time.js; these are the names the views already use.
export { two, ago, span, clock, dayTime, time as hhmm } from "./time.js";

export const mascotOf = (b) => { const id = b.avatar === "image" ? String(b.mascotWas ?? "") : String(b.avatar ?? "").replace("mascot:", ""); return MASCOTS.includes(id) ? id : MASCOTS[hash(b.slug) % MASCOTS.length]; };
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

/** A part of a view that may fail: a line saying which, instead of the whole view going. */
export function guard(draw, t, what) {
  try { return draw(); }
  catch (e) { return div().px(12).py(6).flex_none().text_size(12).text_color(t.ansi1).child(`Couldn’t draw ${what}: ${e?.message ?? e}`); }
}

/** Where something is not read yet: a quiet spinner, or why it couldn't be read. */
export function awaited(t, error, retry) {
  const box = v_flex().flex_1().w_full().min_h(0).py(24).px(24).gap(8).items_center().justify_center();
  if (!error) return box.child(div().id("reading").child(spinner(16, t.dim)));
  return box.child(div().id("read-error").max_w(460).text_size(12.5).text_color(t.ansi1).child(error))
    .when(Boolean(retry), (el) => el.child(button("read-retry", "Try again", t, retry)));
}

// A conversation starts with a spacer of LEAD and ends with one of FOOT; where it stops short, of
// FOOT_SHORT, so that "Show newer" clears the pill over the foot. The row over or under the drawn ones
// ("Show earlier", "Show newer") is EARLIER tall.
export const LEAD = 8, EARLIER = 40, FOOT = 12, FOOT_SHORT = 36;
/**
 * After "Show earlier" or "Show newer" the rows above the reader changed, and what they were looking
 * at is put back. A scroll handle can only reveal a direct child by the smallest scroll, so a marker
 * one view tall is laid where the view should be, taking no room, and revealed. The app draws one
 * frame of the new rows before it scrolls.
 * `at.anchor`: { id, down, index }: the row of item `id`, at `index` in this draw, was `down` pixels
 * under the view's top.
 */
export function holdPlace(rows, at) {
  const anchor = at.anchor;
  if (anchor?.index == null) return;
  const { index, down } = anchor, view = at.handle.viewport_size().height;
  rows.splice(index, 0, div().id("held-place").h(view).flex_none().mt(-down).mb(down - view));
  if (!anchor.asked) { anchor.asked = true; at.handle.scroll_to_item(index); }
}

/**
 * A conversation come back to (`at.place`, reading.js `turnTo`): a marker one view tall, laid where
 * the reader was and taking no room, keeps the first frames from pulling them up, and is revealed
 * should one have.
 */
export function holdOffset(rows, at) {
  const p = at.place;
  if (!p) return;
  rows.unshift(div().id("held-offset").h(p.view).flex_none().mt(p.y).mb(-(p.y + p.view)));
  if (Math.abs(at.handle.offset().y - p.y) > 1) at.handle.scroll_to_item(0);
}

/**
 * Tells `at` (reading.js) when the button is held over a conversation: its scrollbar, a selection
 * dragged. The scrollbar keeps a press on it to itself, but every press is told to an element it is
 * outside of, as one of no height always is: that one lies along the conversation's top edge.
 */
export const hand = (el, at) => el.on_window_mouse_up("left", (_e, cx) => { if (release(at)) cx.notify(); })
  .child(div().id("press").absolute().top(0).left(0).right(0).h(0).on_mouse_down_out((e) => {
    const box = e.bounds, p = e.position, tall = at.handle.viewport_size?.().height ?? 0;
    if (e.button === "left" && box && p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + tall) press(at);
  }));

/** Over the foot of a conversation the reader is up in: the way to its end. `asking`: something there waits for an answer. */
export const latest = (id, asking, t, action) => h_flex().absolute().left(0).right(0).bottom(6).justify_center()
  .child(h_flex().id(id).h(26).px(12).flex_none().items_center().rounded(26).border_1().border_color(asking ? ORANGE : t.border).bg(t.popover)
    .text_size(12).font_medium().cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => action(cx)).child(asking ? "Needs your answer ↓" : "Latest ↓"));

/** Puts a text on the clipboard. True only when it got there. */
export async function copyWorked(text) {
  try {
    const r = await Win.copyText(text);
    if (r !== false && !r?.code) return true;
  } catch {}
  notify({ title: "Couldn't copy", body: "The clipboard didn't take it. Select the text and copy it by hand.", level: "error" });
  return false;
}

/** Opens a file, folder or link with the computer's own app, and says when that failed. */
export async function openPath(target) {
  let why;
  try {
    const r = await Win.exec("open", [target]);
    if (!r?.code) return;
    why = (r.stderr ?? "").trim();
  } catch (e) { why = String(e?.message ?? e); }
  notify({ title: "Couldn't open it", body: `${target}${why ? `: ${why}` : ""}`, level: "error" });
}

// ---- what is missing before bots can run (env.js) ----

/** What stands between the owner and a running bot: required tools that are missing, and Claude Code signed out. */
export function setupProblems(v) {
  let env = null;
  try { env = Env.envNow(); } catch {}
  if (!env) return [];
  const out = (env.missing ?? []).map((key) => ({ key, name: key, ...env.tools?.[key] })).filter((x) => x.required !== false && x.ok !== true);
  // Signed out matters only if something runs on Claude Code.
  const needed = env.tools?.claude?.required !== false || (v?.bots ?? []).some((b) => (b.agent ?? "claude") === "claude");
  if (env.signedIn === false && needed && !out.some((x) => x.key === "claude")) out.push({ key: "signin", signIn: true });
  return out;
}

const SETUP_ROW = 62, PROBLEMS_ROW = 40;
/** What the sidebar's setup cards add to its height. */
export const setupHeight = (v) => setupProblems(v).length * SETUP_ROW + (v.problems?.length ? PROBLEMS_ROW : 0);

/**
 * The cards for what is missing, as a list (empty when all is well). `where`: "side" (one compact
 * card of a fixed height each), "rail" (a mark), else the full card of the bot view and New bot.
 * `v` (main.js) does what the buttons say.
 */
export function setupCard(v, t, where, agent = "claude") {
  // A bot on another harness needs neither Claude Code nor its sign-in.
  const problems = setupProblems(v).filter((x) => agent === "claude" || (x.key !== "claude" && !x.signIn)), state = v.setup ?? {};
  // Over a bot's chat there is no word of other bots that can't be read: the sidebar keeps it.
  const unread = where === "view" && shared("bots.sidebar") === shared("layout") && v.bot ? [] : v.problems ?? [];
  if (!problems.length && !unread.length) return [];
  const title = (x) => (x.signIn ? "Claude Code isn't signed in" : x.path ? `${x.name} needs an update` : `${x.name} is missing`);
  const why = (x) => state.errors?.[x.key] ?? (x.signIn ? "Bots can't answer until you sign in." : x.why ?? "Bots can't run without it.");
  const small = (id, label, t, action) => kitButton(id, label, t, action, { size: "sm" });
  const buttons = (x) => (x.signIn
    ? [small("setup-signin", state.busy === "signin" ? "Opening…" : "Sign in to Claude Code", t, (cx) => v.signIn(cx))]
    : [small(`setup-install-${x.key}`, state.busy === x.key ? "Opening…" : x.fix?.label ?? "Install", t, (cx) => v.installSetup(x.key, cx)),
      ...(x.fix?.command ? [small(`setup-copy-${x.key}`, state.copied === x.key ? "Copied" : "Copy command", t, (cx) => v.copySetup(x.key, x.fix.command, cx))] : [])])
    .concat(small(`setup-check-${x.key}`, state.busy === "check" ? "Checking…" : "Check again", t, (cx) => v.recheck(cx)));
  const unreadText = !unread.length ? "" : unread[0].slug === "" ? unread[0].error
    : `Couldn't read ${unread.length === 1 ? `the bot “${unread[0].slug}”` : `${unread.length} bots`}: ${unread[0].error}`;
  // The sidebar's row holds a few words: the rest is on the bot's page and on hover.
  const unreadShort = !unread.length ? "" : unread[0].slug === "" ? unreadText : `Can't read ${unread.length === 1 ? `“${unread[0].slug}”` : `${unread.length} bots`}`;
  if (where === "rail") return [h_flex().id("setup-rail").h(24).flex_none().items_center().justify_center().cursor_pointer().text_color(ORANGE).font_bold()
    .tooltip([...problems.map(title), unreadText].filter(Boolean).join("\n")).on_click((_e, cx) => v.recheck(cx)).child("!")];
  const side = where === "side";
  const cards = problems.map((x) => v_flex().id(`setup-${x.key}`).flex_none().mx(side ? 8 : 0).mb(6).px(10).gap(side ? 4 : 8).rounded(10).border_1().border_color(ORANGE).bg(t.surface)
    .when(side, (el) => el.h(SETUP_ROW - 6).justify_center().overflow_hidden().tooltip(`${title(x)}. ${why(x)}`))
    .when(!side, (el) => el.py(10))
    .child(div().text_size(side ? 12 : 13).font_semibold().truncate().child(title(x)))
    .when(!side, (el) => el.child(div().text_size(12).text_color(state.errors?.[x.key] ? t.ansi1 : t.muted).child(why(x))))
    .child(h_flex().gap(6).when(!side, (el) => el.flex_wrap()).children(buttons(x))));
  // Pressed in the sidebar, it opens the page that says it all.
  // Such a bot has no row, so what it runs is stopped from here.
  const running = unread.filter((p) => p.slug && terminals().some((x) => x.state === "live" && x.labels?.bot === p.slug));
  if (unread.length) cards.push(h_flex().id("setup-unread").when(side && Boolean(unread[0].slug), (el) => el.cursor_pointer().on_click((_e, cx) => v.showBroken(unread[0].slug, cx))).flex_none().mx(side ? 8 : 0).mb(6).px(10).gap(6).h(PROBLEMS_ROW - 6).items_center().rounded(10).border_1().border_color(t.ansi1)
    .text_size(11.5).text_color(t.ansi1).tooltip(unread.map((p) => `${p.slug}: ${p.error}`).join("\n")).child(div().flex_1().min_w(0).truncate().child(side ? unreadShort : unreadText))
    .children(running.map((p) => kitButton(`setup-stop-${p.slug}`, running.length > 1 ? `Stop ${p.slug}` : "Stop", t, (cx) => v.stopUnread(p.slug, cx), { size: "sm" }))));
  return cards;
}

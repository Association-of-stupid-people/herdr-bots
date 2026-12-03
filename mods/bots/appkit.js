// The pieces the Add apps dialog and the Google and Composio steps are drawn from, after Orca's renderer/.../bots/apps/BotAppRow.tsx
// (BotAppLogo, BotAppRow, BotAppRowButton, BotAppCaption), BotAppStepParts.tsx (header, heading, logo badge, outcome) and BotAppBrandLogo.tsx.
// Sizes follow Orca's Tailwind: a catalog tile 40 px (rounded 8), a step heading's 44 px (rounded 12), a row's 32 px, a face in a stack 20 px.

import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { ic, spinner, hash } from "./ui.js";
import { tint } from "./controls.js";
import { TILE, markOf } from "./appdata.js";

export const SIZES = { sm: [20, 4, 14], md: [32, 8, 20], catalog: [40, 8, 20], lg: [44, 12, 26] };
const LETTER = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6"];

/** A brand's mark (brands/<id>.svg) on its tile: white unless the brand sits on a colour, with a hairline on white. */
export function logo(t, id, size = "catalog") {
  const [box, radius, mark] = SIZES[size], tile = TILE[id] ?? "#ffffff";
  return div().size(box).flex_none().flex().items_center().justify_center().rounded(radius).overflow_hidden().bg(tile).border_1().border_color(tile === "#ffffff" ? "#00000014" : tile)
    .child(image(`mods/bots/brands/${id}.svg`).size(mark));
}
/** A tile with an icon from icons/, muted (Add by URL, a tool with no known mark). */
export function iconTile(t, name, size = "catalog", plain = true) {
  const [box, radius, mark] = SIZES[size];
  return div().size(box).flex_none().flex().items_center().justify_center().rounded(radius).bg(plain ? tint(t.foreground, 0.08) : t.surface).child(ic(name, Math.round(mark * 0.8), t.muted));
}
/** The first letter on a colour picked from the name: an app with no mark bundled (Composio's own logos are web images, which a mod can't load). */
export function letterTile(t, name, size = "catalog") {
  const [box, radius] = SIZES[size], c = LETTER[hash(String(name)) % LETTER.length];
  return div().size(box).flex_none().flex().items_center().justify_center().rounded(radius).bg(c).text_color("#ffffff").text_size(box * 0.42).font_semibold()
    .child(Array.from(String(name).trim())[0]?.toUpperCase() ?? "?");
}
/** A tool's or app's tile by its name (and server address): its brand mark, else its first letter. */
export function toolLogo(t, name, detail, size = "md") { const id = markOf(name, detail); return id ? logo(t, id, size) : letterTile(t, name, size); }

/** The badge on a logo: a check once added (green), a cross when sign-in failed, a spinner while waiting. */
export function badge(t, kind, small = false) {
  const box = small ? 16 : 20;
  return div().absolute().right(small ? -4 : -6).bottom(small ? -4 : -6).size(box).flex().items_center().justify_center().rounded(box / 2).bg(t.popover)
    .child(kind === "waiting" ? spinner(small ? 12 : 14, t.foreground)
      : div().size(16).flex().items_center().justify_center().rounded(8).bg(kind === "added" ? "#16a34a" : t.foreground).child(ic(kind === "failed" ? "x" : "check", small ? 9 : 10, t.background)));
}
export const withBadge = (el, kind, t, small) => div().relative().flex_none().child(el).when(Boolean(kind), (x) => x.child(badge(t, kind, small)));

/** A row's pill action: Add, Manage, Set up. */
export function pill(t, id, label, action, { solid = false, disabled = false, w } = {}) {
  return h_flex().id(id).h(28).px(12).flex_none().items_center().justify_center().rounded(14).text_size(12.5).font_medium().when(Boolean(w), (el) => el.w(w))
    .bg(solid ? t.solid : tint(t.foreground, 0.08)).text_color(solid ? t.solid_foreground : t.foreground)
    .when(disabled, (el) => el.opacity(0.5)).when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.8)).on_click((_e, cx) => action(cx))).child(label);
}
/** A step's button: Back, Close, Done (Orca's size sm). */
export function stepButton(t, id, label, action, { solid = false, outline = false, disabled = false, icon } = {}) {
  return h_flex().id(id).h(30).px(12).gap(6).flex_none().items_center().rounded(7).text_size(12.5).font_medium()
    .border_1().border_color(solid ? t.solid : outline ? t.input : "#00000000").bg(solid ? t.solid : "#00000000").text_color(solid ? t.solid_foreground : t.foreground)
    .when(disabled, (el) => el.opacity(0.5)).when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(solid ? t.solid : t.hover)).on_click((_e, cx) => action(cx)))
    .when(Boolean(icon), (el) => el.child(ic(icon, 14, solid ? t.solid_foreground : t.muted))).child(label);
}

/** Back to the list (or the step before), and Close. */
export function stepHeader(t, { back, backLabel, close }) {
  return h_flex().h(44).px(12).gap(8).flex_none().items_center()
    .when(Boolean(back), (el) => el.child(h_flex().id("step-back").h(26).px(8).gap(2).items_center().rounded(6).text_size(12.5).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => back(cx))
      .child(ic("chevron-left", 14, t.muted)).child(backLabel ?? "Back")))
    .child(div().flex_1())
    .child(h_flex().id("step-close").size(26).items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Close").on_click((_e, cx) => close(cx)).child(ic("x", 14, t.muted)));
}
/** A form step's heading: the app's mark, its title and a line under it. */
export const heading = (t, mark, title, line) => h_flex().gap(12).items_center().pb(18).child(mark)
  .child(v_flex().flex_1().min_w(0).child(div().truncate().text_size(15).font_semibold().child(title)).when(Boolean(line), (el) => el.child(div().pt(2).text_size(13).text_color(t.muted).child(line))));
/** A centred outcome: the app's mark, what happened, what to do, and its buttons. */
export function outcome(t, { mark, badge: kind, title, line, actions, footer }) {
  return v_flex().items_center().px(24).pt(24).pb(24).text_center()
    .child(withBadge(mark, kind, t))
    .child(div().pt(14).max_w_full().truncate().text_size(15).font_semibold().child(title))
    .when(Boolean(line), (el) => el.child(div().pt(6).max_w(340).text_size(13).text_color(t.muted).child(line)))
    .when(Boolean(actions), (el) => el.child(h_flex().pt(18).gap(8).items_center().justify_center().children(actions)))
    .when(Boolean(footer), (el) => el.child(div().pt(14).text_size(12).text_color(t.muted).child(footer)));
}
/** A bordered input frame. */
export const inputBox = (t, state, w, mono = false) => h_flex().min_h(34).px(10).items_center().rounded(8).border_1().border_color(t.input).bg(t.background).when(Boolean(w), (el) => el.w(w)).when(!w, (el) => el.w_full())
  .child(Input.new(state).w_full().text_size(13).when(mono, (el) => el.font_family("monospace")));
/** A list's caption with its count (Orca's BotAppCaption). */
export const caption = (t, title, count) => h_flex().min_h(24).px(8).pt(16).pb(4).gap(6).items_center().text_size(11).text_color(t.muted)
  .child(div().min_w(0).truncate().font_semibold().child(title)).when(count !== undefined, (el) => el.child(div().flex_none().font_medium().child(String(count))));
/** A row of text with a link-looking action (a small underlined word). */
export const link = (t, id, text, action) => div().id(id).cursor_pointer().text_color(t.muted).underline().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => action(cx)).child(text);
export { svg };

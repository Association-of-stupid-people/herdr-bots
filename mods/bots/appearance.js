// Chat appearance, after Orca's Settings > Appearance > Chat UI (settings/appearance/chat/*): text size,
// code text size, width and contrast of the native chat. The chat view (transcript.js, composer.js,
// panel.js) reads them through `fs`, `codeFs`, `colW` and `ink`.
//
// State: ~/.herdr/bots-state/chat-appearance.json
//   { fontSize: 12-20 (13), codeFontSize: 10-18 (12), width: "comfortable" | "wide" | "full", contrast: 50-150 (100) }
// It is read once into shared("bots.chatAppearance") so every copy of the mod draws the same; a change
// is saved, shared and announced with the command "bots.appearance".

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { home, readTextFile, shared, setShared, run, props, closeOverlay, openOverlay } from "herdr";
import { exec } from "./win.js";
import * as S from "./store.js";
import { ic } from "./ui.js";

export const DEFAULTS = { fontSize: 13, codeFontSize: 12, width: "comfortable", contrast: 100 };
// Orca's widths: 46rem, 60rem and the whole pane.
export const WIDTHS = [["comfortable", "Comfortable", 736], ["wide", "Wide", 960], ["full", "Full", 100000]];
const FILE = () => `${home()}/.herdr/bots-state/chat-appearance.json`;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(n) || 0)));

/** A saved or shared value made valid. */
export function clean(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return { fontSize: clamp(r.fontSize ?? DEFAULTS.fontSize, 12, 20), codeFontSize: clamp(r.codeFontSize ?? DEFAULTS.codeFontSize, 10, 18),
    width: WIDTHS.some(([k]) => k === r.width) ? r.width : DEFAULTS.width, contrast: clamp(r.contrast ?? DEFAULTS.contrast, 50, 150) };
}
export const prefs = () => clean(shared("bots.chatAppearance"));
/** Reads the file once (a copy that finds it already shared leaves it). */
export async function loadAppearance() {
  if (shared("bots.chatAppearance")) return;
  let saved = null;
  try { saved = JSON.parse((await readTextFile(FILE())) ?? "null"); } catch {}
  setShared("bots.chatAppearance", clean(saved));
}
async function save(next) {
  setShared("bots.chatAppearance", next);
  try { await exec("mkdir", ["-p", `${home()}/.herdr/bots-state`]); await S.put(FILE(), JSON.stringify(next)); } catch {}
  run("bots.appearance");
}
export const change = (patch) => save(clean({ ...prefs(), ...patch }));

/** A text size scaled by the chat's text size setting (`base` is its size at the default 13). */
export const fs = (base) => Math.round(base * (prefs().fontSize / DEFAULTS.fontSize) * 10) / 10;
/** A code text size scaled by the code size setting (`base` is its size at the default 12). */
export const codeFs = (base) => Math.round(base * (prefs().codeFontSize / DEFAULTS.codeFontSize) * 10) / 10;
/** The widest the conversation and the message box grow. */
export const colW = () => WIDTHS.find(([k]) => k === prefs().width)?.[2] ?? 736;

const rgb = (hex) => (/^#[0-9a-f]{6}/i.test(String(hex)) ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) : null);
/** The reading color for the chat's text under the contrast setting: the theme's text, softened toward the background below 100 (null at 100 and above: the theme's own). */
export function ink(t) {
  const c = prefs().contrast;
  const fg = rgb(t.foreground), bg = rgb(t.background);
  if (c >= 100 || !fg || !bg) return null;
  const k = 0.55 + 0.45 * (c / 100);
  return `#${fg.map((x, i) => Math.round(bg[i] + (x - bg[i]) * k).toString(16).padStart(2, "0")).join("")}`;
}

/** Zoom keys in the chat: bigger, smaller, reset (Orca's zoom.in, zoom.out, zoom.reset). True when it was one. */
export function zoomKey(k) {
  if (/^(cmd|ctrl)-(=|plus|shift-=)$/.test(k)) change({ fontSize: prefs().fontSize + 1 });
  else if (/^(cmd|ctrl)--$/.test(k)) change({ fontSize: prefs().fontSize - 1 });
  else if (k === "cmd-0" || k === "ctrl-0") change({ fontSize: DEFAULTS.fontSize });
  else return false;
  return true;
}

/** The Chat settings popup: opened from the gear in the chat bar. */
export const appearanceMenu = () => openOverlay({ mod: "bots", props: { role: "chatprefs" }, kind: "popup", width: 300, height: 400 });

const stepper = (id, label, value, unit, lo, hi, step, set, t, note) => v_flex().gap(4)
  .child(h_flex().items_center().child(div().flex_1().text_size(12.5).font_medium().child(label)).child(div().text_size(12).text_color(t.muted).child(`${value}${unit}`)))
  .child(h_flex().gap(6).items_center()
    .child(h_flex().id(`${id}-dn`).size(24).items_center().justify_center().rounded(6).border_1().border_color(t.input).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => set(Math.max(lo, value - step))).child(ic("minus", 12, t.muted)))
    .child(div().flex_1().h(4).rounded(2).bg(t.raised).child(div().h(4).rounded(2).bg(t.accent).w(`${Math.round(((value - lo) / (hi - lo)) * 100)}%`)))
    .child(h_flex().id(`${id}-up`).size(24).items_center().justify_center().rounded(6).border_1().border_color(t.input).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => set(Math.min(hi, value + step))).child(ic("plus", 12, t.muted))))
  .when(Boolean(note), (el) => el.child(div().flex().justify_between().text_size(10.5).text_color(t.dim).child(div().child(note[0])).child(div().child(note[1]))));

/** The popup's drawing (dialogs.js, role "chatprefs"). */
export function renderAppearance(_v, t) {
  const p = prefs();
  return v_flex().id("bots-chatprefs").size_full().p(14).gap(12).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().child(div().flex_1().text_size(13).font_semibold().child("Chat settings"))
      .child(h_flex().id("cp-reset").h(22).px(8).items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.muted).hover((s) => s.bg(t.hover)).on_click(() => change(DEFAULTS)).child("Reset")))
    .child(stepper("cp-size", "Text size", p.fontSize, " px", 12, 20, 1, (n) => change({ fontSize: n }), t))
    .child(stepper("cp-code", "Code text size", p.codeFontSize, " px", 10, 18, 1, (n) => change({ codeFontSize: n }), t))
    .child(v_flex().gap(4).child(div().text_size(12.5).font_medium().child("Width"))
      .child(h_flex().gap(4).children(WIDTHS.map(([key, label]) => { const on = p.width === key;
        return h_flex().id(`cp-w-${key}`).h(26).px(10).flex_1().items_center().justify_center().rounded(6).cursor_pointer().border_1().border_color(on ? t.accent : t.input).bg(on ? t.selected : "#00000000")
          .text_size(11.5).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover)).on_click(() => change({ width: key })).child(label); }))))
    .child(stepper("cp-contrast", "Contrast", p.contrast, "%", 50, 150, 10, (n) => change({ contrast: n }), t, ["Softer", "Sharper"]))
    .child(div().text_size(10.5).text_color(t.dim).child("Text size also changes with Ctrl or Cmd plus + and -, and 0 resets it."));
}

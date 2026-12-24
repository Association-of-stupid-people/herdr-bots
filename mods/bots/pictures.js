// The picture picker, shared by the New bot dialog and a bot's settings: a carousel of mascots,
// what the mascot wears, the tile's color, and the owner's own image (chosen, dropped or pasted).
// Orca also draws pictures with an image-making agent (codex, grok or agy); the picker says so
// and offers it only when one of them is installed.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { MASCOTS, TILES, OUTFITS, ic, picture } from "./ui.js";
import { TEXT, SPACE, RADIUS, tones, button, iconButton, swatch, textField, field } from "./kit.js";
import { chooseImage, clipboardImage, makePicture } from "./create.js";

/**
 * `look`: { mascot, color, outfit, image }. `set(patch, cx)`: the owner changed it ({ mascot } | { color } |
 * { outfit } | { image: path-or-null }). `state`: an object the picker keeps its own bits in
 * ({ hex: InputState, note, busy }); `key`: a word for an uploaded file's name.
 * The picker's rows: one control row each, so that a dialog can bring any of them into view.
 */
export function pickerRows(id, look, t, set, state, key) {
  const at = Math.max(0, MASCOTS.indexOf(look.mascot)), n = MASCOTS.length;
  const near = (by) => MASCOTS[(at + by + n) % n];
  // A picture not shown before is drawn once it has loaded: look again shortly after choosing one.
  const again = (cx) => { cx.timer.after(250, (cx) => cx.notify()); cx.timer.after(900, (cx) => cx.notify()); cx.notify(); };
  const step = (by) => (cx) => { set({ mascot: near(by), image: null }, cx); again(cx); };
  const take = (file, cx) => {
    if (!file || state.busy) return;
    state.busy = true; state.note = null;
    cx.spawn(async (cx) => {
      try { set({ image: await makePicture(file, key) }, cx); state.note = "Picture updated"; }
      catch (e) { state.note = String(e?.message ?? e); }
      state.busy = false; again(cx);
    });
    cx.notify();
  };
  const custom = !TILES.some(([, c]) => c === look.color);
  const hex = state.hex?.value().trim().toLowerCase() ?? "";
  const small = (name, label, action, opts) => button(`${id}-${name}`, label, t, action, { size: "sm", ...opts });
  const side = (name, by) => div().id(`${id}-${name}`).flex_none().opacity(0.4).cursor_pointer().on_click((_e, cx) => step(by)(cx)).child(picture({ ...look, mascot: near(by), image: null, outfit: "" }, 56));
  const rows = [
    h_flex().w_full().gap(SPACE.sm).items_center().justify_center()
      .child(iconButton(`${id}-prev`, "arrow-left", "Previous mascot", t, step(-1)))
      .child(side("left", -1))
      .child(div().flex_none().p(3).rounded(20).border(2).border_color(tones(t).accent).child(picture(look, 96)))
      .child(side("right", 1))
      .child(iconButton(`${id}-next`, "arrow-right", "Next mascot", t, step(1))),
    h_flex().w_full().flex_wrap().gap(SPACE.sm).items_center().justify_center()
      .child(div().text_size(TEXT.xs).text_color(tones(t).sub).child(look.image ? "Your picture" : `Mascot ${at + 1} of ${n}`))
      .child(small("upload", "Upload…", (cx) => cx.spawn(async (cx) => { try { take(await chooseImage(), cx); } catch (e) { state.note = String(e?.message ?? e); cx.notify(); } }), { icon: "upload", loading: Boolean(state.busy) }))
      .child(small("paste", "Paste", (cx) => cx.spawn(async (cx) => { try { const f = await clipboardImage(); if (f) take(f, cx); else { state.note = "There is no image on the clipboard."; cx.notify(); } } catch (e) { state.note = String(e?.message ?? e); cx.notify(); } })))
      .when(Boolean(look.image), (el) => el.child(small("remove", "Use a mascot", (cx) => { set({ image: null }, cx); state.note = null; again(cx); }))),
    ...(state.note ? [div().w_full().min_w(0).text_size(TEXT.sm).text_color(state.note === "Picture updated" ? tones(t).sub : tones(t).danger).child(state.note)] : []),
    ...(look.image ? [] : [field(t, "Outfit", h_flex().w_full().flex_wrap().gap(SPACE.xs).children(OUTFITS.map(([k, name]) => {
      const on = (look.outfit ?? "") === k;
      return small(`outfit-${k || "default"}`, name, (cx) => { set({ outfit: k }, cx); again(cx); }, { selected: on, say: `Outfit ${name}${on ? ", on" : ""}` });
    })))]),
    field(t, "Background colour", h_flex().w_full().flex_wrap().gap(SPACE.sm).items_center()
      .children(TILES.map(([title, color]) => swatch(`${id}-tile-${title}`, color, title, t, look.color === color, (cx) => { set({ color }, cx); again(cx); })))
      .when(Boolean(state.hex), (x) => x
        .child(div().w(96).flex_none().rounded(RADIUS.md).when(custom, (w) => w.bg(t.selected)).child(textField(`${id}-hex`, state.hex, t, { size: "sm", label: "Own colour, as #rrggbb" })))
        .when(/^#[0-9a-f]{6}$/.test(hex) && hex !== look.color, (y) => y.child(small("hex-use", "Use", (cx) => { set({ color: hex }, cx); again(cx); }))))),
    h_flex().w_full().gap(SPACE.xs).items_start().text_size(TEXT.xs).text_color(tones(t).sub).child(div().pt(2).flex_none().child(ic("sparkles", 12, t.dim)))
      .child(div().flex_1().min_w(0).child(state.generators?.length ? `Drawing a picture with ${state.generators.join(" or ")} is not built into this mod yet.` : "Generated pictures need an image-making agent (codex, grok or agy). No installed agent can make images.")),
  ];
  // An image dropped anywhere on the picker is taken.
  return rows.map((row) => row.on_drop((e, cx) => take(e.paths?.[0], cx)));
}

/** The picker as one block, for a page that scrolls by itself. */
export const picker = (id, look, t, set, state, key) => v_flex().id(`${id}-picker`).w_full().min_w(0).gap(SPACE.sm).children(pickerRows(id, look, t, set, state, key));

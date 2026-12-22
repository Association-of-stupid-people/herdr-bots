// The picture picker, shared by the New bot dialog and a bot's settings: a carousel of mascots,
// what the mascot wears, the tile's color, and the owner's own image (chosen, dropped or pasted).
// Orca also draws pictures with an image-making agent (codex, grok or agy); the picker says so
// and offers it only when one of them is installed.

import { div } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { MASCOTS, TILES, OUTFITS, CLEAR, ic, picture, iconButton, small, pills } from "./ui.js";
import { chooseImage, clipboardImage, makePicture } from "./create.js";

/**
 * `look`: { mascot, color, outfit, image }. `set(patch, cx)`: the owner changed it ({ mascot } | { color } |
 * { outfit } | { image: path-or-null }). `state`: an object the picker keeps its own bits in
 * ({ hex: InputState, note, busy }); `key`: a word for an uploaded file's name.
 */
export function picker(id, look, t, set, state, key) {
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
  return v_flex().id(`${id}-picker`).gap(8)
    .on_drop((e, cx) => take(e.paths?.[0], cx))
    .child(h_flex().gap(10).items_center().justify_center()
      .child(iconButton(`${id}-prev`, "arrow-left", t, step(-1)))
      .child(div().id(`${id}-left`).flex_none().opacity(0.4).cursor_pointer().on_click((_e, cx) => step(-1)(cx)).child(picture({ ...look, mascot: near(-1), image: null, outfit: "" }, 72)))
      .child(div().flex_none().p(3).rounded(24).border(2).border_color(t.accent).child(picture(look, 112)))
      .child(div().id(`${id}-right`).flex_none().opacity(0.4).cursor_pointer().on_click((_e, cx) => step(1)(cx)).child(picture({ ...look, mascot: near(1), image: null, outfit: "" }, 72)))
      .child(iconButton(`${id}-next`, "arrow-right", t, step(1))))
    .child(h_flex().gap(8).items_center().justify_center().text_size(11).text_color(t.dim)
      .child(look.image ? "Your picture" : `Mascot ${at + 1} of ${n}`)
      .child(small(`${id}-upload`, state.busy ? "Reading…" : "Upload…", t, (cx) => cx.spawn(async (cx) => { try { take(await chooseImage(), cx); } catch (e) { state.note = String(e?.message ?? e); cx.notify(); } })))
      .child(small(`${id}-paste`, "Paste", t, (cx) => cx.spawn(async (cx) => { try { const f = await clipboardImage(); if (f) take(f, cx); else { state.note = "There is no image on the clipboard."; cx.notify(); } } catch (e) { state.note = String(e?.message ?? e); cx.notify(); } })))
      .when(Boolean(look.image), (el) => el.child(small(`${id}-remove`, "Use a mascot", t, (cx) => { set({ image: null }, cx); state.note = null; again(cx); }))))
    .when(Boolean(state.note), (el) => el.child(div().text_size(11.5).text_color(state.note === "Picture updated" ? t.muted : t.ansi1).child(state.note)))
    .when(!look.image, (el) => el.child(v_flex().gap(4)
      .child(div().text_size(10.5).font_semibold().text_color(t.dim).child("OUTFIT"))
      .child(pills(`${id}-outfit`, OUTFITS, look.outfit ?? "", t, (k, cx) => { set({ outfit: k }, cx); again(cx); }))))
    .child(v_flex().gap(4)
      .child(div().text_size(10.5).font_semibold().text_color(t.dim).child("BACKGROUND COLOR"))
      .child(h_flex().flex_wrap().gap(6).items_center()
        .children(TILES.map(([title, color]) => div().id(`${id}-tile-${title}`).size(22).rounded(22).flex_none().cursor_pointer().tooltip(title)
          .bg(color).border(2).border_color(look.color === color ? t.accent : t.border).on_click((_e, cx) => { set({ color }, cx); again(cx); })))
        .when(Boolean(state.hex), (x) => x
          .child(div().w(84).h(24).px(6).flex().flex_none().items_center().rounded(6).border_1().border_color(custom ? t.accent : t.input).child(Input.new(state.hex).h_full().w_full().text_size(11.5)))
          .when(/^#[0-9a-f]{6}$/.test(hex) && hex !== look.color, (y) => y.child(small(`${id}-hex-use`, "Use", t, (cx) => { set({ color: hex }, cx); again(cx); }))))))
    .child(h_flex().gap(6).items_start().text_size(11.5).text_color(t.dim).child(div().pt(2).child(ic("sparkles", 12, t.dim)))
      .child(div().flex_1().min_w(0).child(state.generators?.length ? `Drawing a picture with ${state.generators.join(" or ")} is not built into this mod yet.` : "Generated pictures need an image-making agent (codex, grok or agy). No installed agent can make images.")))
    .bg(CLEAR);
}

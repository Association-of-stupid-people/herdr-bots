// The picture picker, shared by the New bot dialog, the import dialog and a bot's settings (Orca:
// BotPicturePicker): a carousel of mascots (a 112 px face, 48 px neighbours, a 300 ms slide, the arrow keys),
// swatches for the tile's color with a custom-color popover, an outfit grid behind a hanger badge, the owner's
// own picture (chosen, dropped or pasted, with Undo), and a picture drawn by codex, grok or Antigravity.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { MASCOTS, TILES, OUTFITS, CLEAR, ic, picture, spinner } from "./ui.js";
import { chooseImage, clipboardImage, makePicture } from "./create.js";
import { probe, generate, done, failureText, agentLabel, MAX_DESCRIPTION } from "./avatargen.js";
import { popover } from "./widgets.js";

const SLOT = 84, WIDTH = 300;

/** The bits a picker keeps between renders; make it in `init` or an event handler, never in `render`. */
export function pickerState(cx) {
  const state = { hex: InputState.new({ placeholder: "#rrggbb", value: "" }), desc: InputState.new({ placeholder: "Describe your bot's look…", value: "" }), focus: cx.focus_handle(), gens: [], shift: 0 };
  state.hex.on("change", (_e, cx) => cx.notify());
  state.desc.on("change", (_e, cx) => cx.notify());
  probe().then((list) => { state.gens = list; cx.notify(); }).catch(() => {});
  return state;
}

/**
 * `look`: { mascot, color, outfit, image }. `set(patch, cx)`: the owner changed it ({ mascot, image: null } |
 * { color } | { outfit } | { image: path-or-null }). `state`: `pickerState()`'s object (a bare object still works,
 * without the keys, the custom color field and Generate); `key`: a word for an uploaded file's name.
 */
export function picker(id, look, t, set, state, key) {
  const n = MASCOTS.length, at = Math.max(0, MASCOTS.indexOf(look.mascot));
  const mascotAt = (by) => MASCOTS[(at + by + n) % n];
  // A picture not shown before is drawn once it has loaded: look again shortly after changing one.
  const again = (cx) => { cx.timer.after(250, (cx) => cx.notify()); cx.timer.after(900, (cx) => cx.notify()); cx.notify(); };
  const step = (by) => (cx) => {
    set({ mascot: mascotAt(by), image: null }, cx);
    // Two phases: drawn at once where the old face was, then let go to slide to its place.
    state.shift = by * SLOT; state.undo = null; state.note = null; cx.notify();
    cx.timer.after(30, (cx) => { state.shift = 0; cx.notify(); });
    again(cx); state.focus?.focus();
  };
  const take = (file, cx, fromGenerate = false) => {
    if (!file || state.busy) return;
    state.busy = true; state.note = null; state.undo = null;
    const was = look.image ?? null;
    cx.spawn(async (cx) => {
      try { set({ image: await makePicture(file, key) }, cx); state.undo = { image: was }; }
      catch (e) { state.note = String(e?.message ?? e); }
      state.busy = false; again(cx);
    });
    cx.notify();
  };
  const custom = !TILES.some(([, c]) => c === look.color);
  const hex = state.hex?.value().trim().toLowerCase() ?? "";
  const gens = state.gens ?? [];
  const gen = state.genAgent && gens.some((g) => g.agent === state.genAgent) ? state.genAgent : gens[0]?.agent;
  const draw = (cx) => {
    const text = state.desc?.value().replace(/\s+/g, " ").trim();
    if (!text || state.drawing || !gen) return;
    state.drawing = true; state.note = null; state.genFail = null; cx.notify();
    cx.spawn(async (cx) => {
      const r = await generate(gen, text.slice(0, MAX_DESCRIPTION));
      if (r.ok) {
        try { set({ image: await makePicture(r.file, key) }, cx); state.undo = { image: look.image ?? null }; state.genOpen = false; }
        catch (e) { state.genFail = String(e?.message ?? e); }
        done(r.dir);
      } else state.genFail = failureText(r.error, gen);
      state.drawing = false; again(cx);
    });
  };
  const face = (slot) => {
    const m = mascotAt(slot), center = slot === 0 && !look.image;
    return div().id(`${id}-slot${slot}`).absolute().top(0).left(150 - SLOT / 2 + slot * SLOT).w(SLOT).h(112).flex().items_center().justify_center()
      .opacity(Math.abs(slot) === 0 ? 1 : Math.abs(slot) === 1 ? 0.4 : 0.15).transition("opacity", { duration: 300, easing: "ease-out" })
      .when(slot !== 0, (el) => el.cursor_pointer().on_click((_e, cx) => step(slot)(cx)))
      .child(slot === 0 ? picture(look, 112) : picture({ ...look, mascot: m, image: null, outfit: "" }, 48));
  };
  const swatch = (title, color) => div().id(`${id}-tile-${title}`).size(16).rounded(16).flex_none().cursor_pointer().tooltip(title)
    .bg(color).border(look.color === color ? 2 : 1).border_color(look.color === color ? t.accent : t.border).on_click((_e, cx) => { set({ color }, cx); again(cx); });
  const customSwatch = div().id(`${id}-tile-custom`).size(16).rounded(16).flex_none().cursor_pointer().tooltip("Custom color")
    .bg(custom ? look.color : t.background).border(custom ? 2 : 1).border_color(custom ? t.accent : t.border).flex().items_center().justify_center()
    .child(custom ? div() : ic("plus", 10, t.muted)).on_click((_e, cx) => { state.colorOpen = !state.colorOpen; cx.notify(); });
  const intake = state.busy ? h_flex().gap(6).items_center().text_color(t.muted).child(spinner(12, t.muted)).child("Reading the picture…")
    : state.note ? h_flex().gap(6).items_center().text_color(t.ansi1).child(ic("circle-alert", 13, t.ansi1)).child(div().flex_1().min_w(0).child(state.note))
    : state.undo ? h_flex().gap(6).items_center().text_color(t.muted).child(ic("circle-check", 13, t.muted)).child("Picture updated")
      .child(div().text_color(t.dim).child("·")).child(div().id(`${id}-undo`).cursor_pointer().text_color(t.foreground).hover((s) => s.opacity(0.7))
        .on_click((_e, cx) => { set({ image: state.undo.image }, cx); state.undo = null; again(cx); }).child("Undo"))
    : h_flex().gap(6).items_center().text_color(t.dim).child(ic("image-up", 13, t.dim)).child("Upload, paste or drop a picture");
  const action = (name, icon, label, run) => h_flex().id(`${id}-${name}`).h(24).px(8).gap(5).flex_none().items_center().rounded(6).border_1().border_color(t.input)
    .text_size(11.5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => run(cx)).child(ic(icon, 12, t.muted)).child(label);
  const outfitCell = ([k, title]) => div().id(`${id}-outfit-${k || "none"}`).size(36).rounded(8).flex_none().cursor_pointer().tooltip(title)
    .border(look.outfit === k ? 2 : 1).border_color(look.outfit === k ? t.accent : t.border).overflow_hidden().on_click((_e, cx) => { set({ outfit: k }, cx); again(cx); })
    .child(picture({ ...look, image: null, outfit: k }, look.outfit === k ? 32 : 34));
  return v_flex().id(`${id}-picker`).gap(10).items_center().w_full()
    .on_drop((e, cx) => take(e.paths?.[0], cx))
    .on_key_down((e, cx) => { if (e.key === "left") step(-1)(cx); else if (e.key === "right") step(1)(cx); })
    .when(Boolean(state.focus), (el) => el.track_focus(state.focus))
    .child(h_flex().gap(0).items_center().justify_center().w_full()
      .child(div().id(`${id}-strip`).relative().w(WIDTH).h(112).flex_none().overflow_hidden()
        .on_click(() => state.focus?.focus())
        .child(div().absolute().top(0).left(state.shift ?? 0).w(WIDTH).h(112).transition("left", { duration: 300, easing: "ease-out" })
          .children([-2, -1, 0, 1, 2].map(face))
          .when(!look.image, (el) => el.child(div().id(`${id}-hanger`).absolute().top(82).left(WIDTH / 2 + 28).size(28).rounded(28).flex().items_center().justify_center().cursor_pointer()
            .bg(t.surface).border_1().border_color(state.outfits || look.outfit ? t.accent : t.border).tooltip("Outfit")
            .on_click((_e, cx) => { state.outfits = !state.outfits; cx.notify(); }).child(ic("hanger", 14, state.outfits || look.outfit ? t.accent : t.muted))))))
    )
    .when(Boolean(state.outfits) && !look.image, (el) => el.child(h_flex().flex_wrap().gap(6).justify_center().w(5 * 36 + 4 * 6).children(OUTFITS.map(outfitCell))))
    .child(h_flex().gap(6).items_center().justify_center().flex_wrap()
      .children(TILES.map(([title, color]) => swatch(title, color)))
      .child(state.hex
        ? popover(`${id}-custom`, state, "colorOpen", t, customSwatch, v_flex().p(8).gap(6)
          .child(div().text_size(11.5).text_color(t.muted).child("Custom color"))
          .child(h_flex().gap(6).items_center()
            .child(div().w(100).h(26).px(8).flex().items_center().rounded(6).border_1().border_color(t.input).child(Input.new(state.hex).h_full().w_full().text_size(12)))
            .child(h_flex().id(`${id}-hex-use`).h(26).px(10).items_center().rounded(6).bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium()
              .when(/^#[0-9a-f]{6}$/.test(hex), (x) => x.cursor_pointer().on_click((_e, cx) => { set({ color: hex }, cx); state.colorOpen = false; again(cx); }))
              .when(!/^#[0-9a-f]{6}$/.test(hex), (x) => x.opacity(0.45)).child("Use"))), 190)
        : div()))
    .child(h_flex().gap(8).items_center().justify_center().w_full().text_size(11.5)
      .child(div().flex_1().min_w(0).child(intake))
      .child(action("upload", "image-up", "Upload", (cx) => cx.spawn(async (cx) => take(await chooseImage(), cx))))
      .child(action("paste", "arrow-down-to-line", "Paste", (cx) => cx.spawn(async (cx) => {
        const f = await clipboardImage();
        if (f) take(f, cx); else { state.note = "There is no picture on the clipboard."; state.undo = null; cx.notify(); }
      })))
      .when(gens.length > 0, (el) => el.child(action("generate", "sparkles", "Generate", (cx) => { state.genOpen = !state.genOpen; cx.notify(); }))))
    .when(Boolean(state.genOpen) && gens.length > 0, (el) => el.child(v_flex().gap(6).w_full().p(10).rounded(8).border_1().border_color(t.border).bg(t.background)
      .child(div().h(30).px(8).flex().items_center().rounded(6).border_1().border_color(t.input).child(Input.new(state.desc).h_full().w_full().text_size(12.5)))
      .child(h_flex().gap(8).items_center()
        .child(h_flex().gap(4).flex_1().min_w(0).children(gens.map((g) => h_flex().id(`${id}-gen-${g.agent}`).h(22).px(8).items_center().rounded(6).border_1()
          .border_color(g.agent === gen ? t.accent : t.input).text_size(11.5).text_color(g.agent === gen ? t.foreground : t.muted).cursor_pointer()
          .on_click((_e, cx) => { state.genAgent = g.agent; cx.notify(); }).child(agentLabel(g.agent)))))
        .child(h_flex().id(`${id}-gen-go`).h(24).px(10).gap(6).items_center().rounded(6).bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium()
          .when(Boolean(state.desc?.value().trim()) && !state.drawing, (x) => x.cursor_pointer().on_click((_e, cx) => draw(cx)))
          .when(!state.desc?.value().trim() || state.drawing, (x) => x.opacity(0.45))
          .when(state.drawing, (x) => x.child(spinner(12, t.solid_foreground))).child(state.drawing ? "Drawing…" : "Generate")))
      .when(Boolean(state.genFail), (x) => x.child(div().text_size(11.5).text_color(t.ansi1).child(state.genFail)))
      .when(gens.find((g) => g.agent === gen)?.status === "signed-out", (x) => x.child(div().text_size(11.5).text_color(t.dim).child(`${agentLabel(gen)} is installed but not signed in.`)))))
    .bg(CLEAR);
}


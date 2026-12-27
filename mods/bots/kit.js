// The mod's design system: tokens and the components every screen is built from. docs/DESIGN.md says
// which to use when. Colors are Herdr's theme() (`t`), so light and dark follow the person's theme;
// where a theme's own color would not read, it is moved toward the text color until it does.
//
// One rule for the keyboard: no key runs something the person can't see marked. It holds for a control
// whose ring is hidden (the pointer focused it), one out of sight (asked when the key arrives: "in
// sight" below), and a menu (one light, and only the lit item runs).
//
// Every control reacts the same way: hover, pressed, a focus ring for the keyboard, disabled, and
// where it starts something slow, loading. `show: "hover" | "active" | "focus"` draws one of those
// as if it were on; only the gallery (tests/gallery) passes it.

import { div } from "gpui-kit";
import { v_flex, h_flex, Input, Textarea, Button, Popover, Popup, ScrollHandle } from "gpui-base";
import { settings, checking } from "herdr";
import { ORANGE, CLEAR, ic, spinner } from "./ui.js";
import { over, contrast, readable, deeper, mix } from "./color.js";

export { over, contrast };

// ---- tokens ----

/** Four sizes: meta, secondary, body, title. */
export const TEXT = { xs: 11, sm: 12, md: 13, lg: 15 };
/** The 4 px grid. `hair` only parts stacked rows, so two filled ones don't merge. */
export const SPACE = { hair: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24 };
/** sm: rows and chips. md: buttons, fields, menus. lg: cards and popovers. full: pills and round buttons. */
export const RADIUS = { sm: 6, md: 8, lg: 12, full: 999 };
/** Controls are sm or md (lg: a composer's field); rows hold one line of text or two (sm: a dense, nested row). */
export const HEIGHT = { sm: 24, md: 28, lg: 32, row: 32, row2: 44 };
export const ICON = { sm: 12, md: 14, lg: 16 };
/** `fast`: a control changing (a switch). `slow`: something arriving or folding. Nothing else moves. */
export const MOTION = { fast: { duration: 120, easing: "ease-out" }, slow: { duration: 180, easing: "ease-out" } };
/** A menu taller than this scrolls. */
export const MENU_MAX = 320;
const DIM = 0.45; // what can't be pressed

const palettes = new Map(), byTheme = new WeakMap();
/** The inks worked out from a theme, once per theme. */
function palette(t) {
  let p = byTheme.get(t);
  if (p) return p;
  const key = [t.background, t.surface, t.popover, t.raised, t.hover, t.selected, t.foreground, t.muted, t.dim, t.accent, t.ansi1, t.ansi3, t.working].join();
  p = palettes.get(key);
  if (!p) {
    const ink = t.foreground;
    const flat = [t.background, t.surface, t.popover, t.raised].map((c) => over(c, t.background));
    const lit = [t.selected, t.hover, deeper(t.selected, 1.4, ink)].flatMap((wash) => flat.map((g) => over(wash, g)));
    const washed = [...flat, ...flat.map((g) => over(t.selected, g))];
    const all = [...flat, ...lit];
    const ground = over(t.surface, t.background), soft = (c) => mix(ground, c, 0.55);
    p = {
      sub: readable(t.muted, all, 4.5, ink), danger: readable(t.ansi1, all, 4.5, ink), warn: readable(t.ansi3, all, 4.5, ink),
      accent: readable(t.accent, washed, 3, ink), icon: readable(t.dim, washed, 3, ink), attention: readable(ORANGE, flat, 3, ink),
      onOrange: contrast(ink, ORANGE) > contrast(t.background, ORANGE) ? ink : t.background,
      // The washes of a press and of the pointer on something already marked: worked out here, not per row.
      press: deeper(t.selected, 1.4, ink), onMarked: deeper(t.selected, 1.2, ink),
      // Lines around a block are softer than the words of their tone; work going on is not focus.
      warnLine: soft(readable(t.ansi3, all, 4.5, ink)), dangerLine: soft(readable(t.ansi1, all, 4.5, ink)), busyLine: soft(t.working),
    };
    palettes.set(key, p);
  }
  byTheme.set(t, p);
  return p;
}

/** Text in three inks (`ink`, `sub`, `faint`, all readable) and the tones that mean something. */
export function tones(t) {
  const p = palette(t);
  return { ink: t.foreground, sub: p.sub, faint: p.sub, accent: p.accent, attention: p.attention, warn: p.warn, danger: p.danger, ok: t.done ?? t.ansi2, busy: t.working };
}

/** One line that ends in "…". It does not clip: gpui's `truncate()` cuts the accents off letters inside a Button. */
export const cut = (el) => el.min_w(0).whitespace_nowrap().text_ellipsis();

/** A slot takes one element or several. */
const many = (x) => (Array.isArray(x) ? x : [x]);

// ---- how a control reacts ----

// The ring is for the keyboard. gpui-shell has no focus-visible, so the control the pointer pressed
// is remembered and drawn without it, until Tab lands on it again. Such a control has the keyboard
// unmarked: its first key only draws the ring.
const TAB = "bots-kit::tab", BACK = "bots-kit::back", OPEN = "bots-kit::open", CLOSE = "bots-kit::close";
let pressed = null, taken = null, veto = null, bound = false;
/** Binds Tab and Escape inside a menu and a dialog, and Enter and Space on a menu's trigger, once. Never for the whole app. */
function bindKeys(cx) {
  if (bound) return;
  bound = true;
  cx.bind_keys([...["BotsMenu", "BotsDialog"].flatMap((context) => [{ keystroke: "tab", action: TAB, context }, { keystroke: "shift-tab", action: BACK, context }, { keystroke: "escape", action: CLOSE, context }]),
    ...["enter", "space"].map((keystroke) => ({ keystroke, action: OPEN, context: "BotsTrigger" }))]);
}

/** A press into a field ends the pointer's hold on the control pressed before, so Tab back shows its ring. */
const forget = (_e, cx) => { if (pressed != null) { pressed = null; cx.notify(); } };
// The focus style of a control the pointer holds. Declared, not left out: gpui drops the click of an
// element whose focus style comes or goes between the press and the release.
const unringed = (s) => s;

// ---- in sight ----
// Asked when a key arrives, from what the last layout reported: nothing is remembered about whether a
// control was visible. What can't be worked out counts as out of sight.

// Which part of a dialog or scrolling area each control is in: id -> { region, i }. Noted as the control
// takes the keyboard (the pointer, or Tab), when what holds it hears the same event.
const home = new Map();
let arriving = [];
function arrive(id, cx) {
  home.delete(id);
  if (!arriving.length) cx.timer.after(0, () => { arriving = []; });
  arriving.push(id);
}
function claim(region, i) {
  for (const id of arriving) home.set(id, { region, i });
  arriving = [];
}
// gpui answers sizes and places in window px; lists are sized and scrolled in the pixels a script
// writes, which are `zoom` window px each. Everything here is compared in the latter.
const scripted = (px) => px / (settings().zoom || 1);
const tallness = (size) => scripted(size.height);
/** The window in the pixels a script writes. */
export const windowSize = () => { const { width, height } = window.viewport_size(); return { width: scripted(width), height: scripted(height) }; };
/** The most a `dialogFrame`'s body may take in an overlay sized by its content; `chrome`: its head and foot. */
export const bodyRoom = (chrome) => Math.max(120, Math.round(windowSize().height * 0.92) - chrome);

/** Whether `top`..`top + tall` of a scrolling area's `total` high content is on screen. */
function within(scroll, top, tall, total) {
  const view = scroll.viewport_size().height, from = scroll.offset().y;
  if (!view || view > windowSize().height + 1) return false;
  // Content that isn't as high as its parts say was laid out before they were measured, or is not ours.
  if (Math.abs(Math.max(total, view) - scroll.content_size().height) > 2) return false;
  return top >= from - 1 && top + tall <= from + view + 1;
}

// gpui reports a size for an element it hasn't measured yet, or one that changed. A region made anew
// (another scroll handle, another dialog state) knows no sizes, so it puts its number into the ids of
// what it measures: they are new elements, and report.
let regions = 0;

// A scrolling area's parts, by the handle it tracks: how high each is, and how many there are.
const areas = new WeakMap();
function areaOf(scroll) {
  let area = areas.get(scroll);
  if (area) return area;
  area = {
    n: ++regions, tall: new Map(), keys: [],
    sees(key) {
      const i = area.keys.indexOf(key);
      let top = 0, total = 0;
      for (let n = 0; n < area.keys.length; n++) {
        const tall = area.tall.get(area.keys[n]);
        if (tall === undefined) return false;
        if (n < i) top += tall;
        total += tall;
      }
      return i >= 0 && within(scroll, top, area.tall.get(key), total);
    },
    show(key, cx) { const i = area.keys.indexOf(key); if (i >= 0) scroll.scroll_to_item(i); cx.notify(); },
  };
  areas.set(scroll, area);
  return area;
}

/** A dialog's parts that don't scroll: on screen while head, top row and foot fit in it, and it in the window. */
function fixedRegion() {
  const region = {
    n: ++regions, frame: undefined, tall: {}, drawn: [],
    sees() {
      if (region.frame === undefined || region.frame > windowSize().height + 1) return false;
      if (region.drawn.some((name) => region.tall[name] === undefined)) return false;
      return region.drawn.reduce((sum, name) => sum + region.tall[name], 0) <= region.frame + 1;
    },
    show() {},
  };
  return region;
}

/** `el` holds controls that are `i` of `region`: it notes which arrive in it. Tab also scrolls there. */
const holds = (el, region, i, size) => {
  if (size) el.on_size_change(size);
  return el.on_mouse_down("left", () => claim(region, i))
    .on_key_up((e, cx) => { if (e.key !== "tab") return; claim(region, i); region.show(i, cx); });
};

/**
 * Asked by a key that would run something: true when the control is marked and on screen. When it isn't
 * (no ring, or out of sight now), it is marked and scrolled to, and nothing runs. A control that no
 * dialog or `inView` holds is taken to be on screen: the view must not let it be pushed off.
 */
function marked(id, cx) {
  const at = home.get(id);
  const sight = !at || at.region.sees(at.i);
  if (pressed !== id && sight) return true;
  pressed = null;
  if (!sight) at.region.show(at.i, cx);
  cx.notify();
  return false;
}

/** A click handler. Enter and Space click too: one that came before the control was marked is dropped. */
const tap = (id, run) => {
  const view = hung;
  return (e, cx) => {
    if (veto === id) { veto = null; cx.stop_propagation?.(); return; }
    acting(view, id, cx, () => run(e, cx));
  };
};

// ---- a control's menu ----
// The host's popup leaves the keyboard nowhere when it closes. A view draws its own instead: it hangs
// from the control whose action asked for it, and the keyboard goes back to that control.

// `hung`: the menu of the view being drawn or heard from. Every view of the window shares this module,
// so a control keeps its own view's and puts it back when it acts. `actor`: the control that acts.
let hung = null, actor = null;
/**
 * What a view keeps for the menu its controls open. Make it in init(). `spare`: a handle of the view's
 * own, which takes the keyboard when the control it was to go back to is no longer drawn.
 */
export function hangState(cx, spare) {
  const h = { spare, menu: menuState(cx), back: cx.focus_handle(), open: false, owner: null, chain: null, drawn: false, seen: false, had: false, list: null, rows: [], order: null,
    later: (fn) => cx.timer.after(30, fn) };
  // gpui lets go of the keyboard the moment its element goes, so whether it was there is noted beforehand.
  if (!checking()) cx.timer.every(200, (cx) => {
    if (h.seen) h.had = h.back.is_focused();
    else if (h.had) {
      h.had = false;
      // After a dialog, a row that went gives way to the one beside it.
      const next = beside(h);
      if (next) takeBack(h, next, cx); else spare?.focus();
    }
  });
  return h;
}
/** A view that opens a menu with no control acting (a command it hears) says so first. */
export const menuIn = (h) => { hung = h ?? null; };
/** The view moved the keyboard itself (a name field): nothing goes back to the control whose menu it was. */
export function hangLet(h) { if (h) Object.assign(h, { had: false, open: false, owner: null, chain: null }); }
/** First thing in the view's render(): the controls drawn after it are this view's. */
export function hangIn(h) {
  menuIn(h);
  if (!h) return;
  h.rows = [];
  // A menu whose control went away is gone with it.
  if (h.open && h.drawn && !h.seen) h.open = false;
  h.seen = false;
}
function acting(view, id, cx, run) {
  hung = view;
  actor = id;
  // What the person does now outdates the way back from a dialog. A dialog's own controls have no view.
  if (view) { last = { h: view, id, at: Date.now() }; away = null; }
  if (view) view.chain = null;
  try { run(); } finally { actor = null; }
  if (view?.fresh) { view.fresh = false; cx.notify(); }
}
const shutHung = (h, cx) => { h.open = false; h.had = true; h.back.focus(); cx.notify(); };

// ---- the way back from a dialog ----
// A dialog is a copy of its own, and the host says nothing when it closes. So ours say so, and the view
// that opened one gives the keyboard back to the control it came from. A click beside one says nothing.

let last = null, away = null, held = null;
// The control the keyboard arrived at last, and its view: where it is while no field has it.
let at = null;
/**
 * A key, not a press, is about to open a dialog from the view `h`: the keyboard is in `field`, or
 * else on the control it arrived at last, or somewhere in the view. It goes back there.
 */
export function holdPlace(h, field) {
  held = h ? { h, field, id: at?.h === h ? at.id : null } : null;
}
/** Before a dialog is opened: note the control that asked. None that can be told: the last note stands. */
export function stepOut() {
  if (held) { away = { ...held, rows: held.h.rows.slice() }; held = null; return; }
  const from = actor && hung ? { h: hung, id: actor } : last && Date.now() - last.at < 2000 ? last : null;
  if (from) away = { h: from.h, id: from.id, rows: from.h.rows.slice() };
}
/** A dialog closed: the view that hears it takes the keyboard back to where the dialog came from. */
export function comeBack(cx) {
  const a = away;
  if (!a || a.h !== hung) return false;
  away = null;
  a.h.order = a.rows;
  if (a.field) a.h.later(() => a.field.focus());
  else if (a.id) takeBack(a.h, a.id, cx);
  else a.h.later(() => a.h.spare?.focus());
  return true;
}
/** The keyboard to the control `id` of this view, which a field or a dialog had taken it from. */
export function handBack(h, id, cx) {
  if (!h) return;
  h.order = h.rows.slice();
  takeBack(h, id, cx);
}
function takeBack(h, id, cx) {
  Object.assign(h, { owner: id, open: false, fresh: false, chain: null, seen: false, had: false });
  cx.notify(); // the control takes the handle when it is next drawn
  h.later(() => { h.back.focus(); h.had = true; });
}
// The row after the one that went, else the nearest before it: of those still drawn.
function beside(h) {
  const at = h.order?.indexOf(h.owner) ?? -1;
  if (at < 0) return null;
  return [...h.order.slice(at + 1), ...h.order.slice(0, at).reverse()].find((id) => h.rows.includes(id)) ?? null;
}
/**
 * Opens a menu on the control whose action is running (or `from`, an id): items as `menuList`.
 * A pick may open the next menu in the same place. False when no control asked: the caller's popup then.
 */
export function hangMenu(items, pick, { width, from } = {}) {
  const h = hung, owner = from ?? actor ?? h?.chain;
  if (!h || !owner) return false;
  h.chain = null; h.order = null;
  if (h.toggled === owner) { h.toggled = null; return true; } // a second press on its control closes it
  const rows = menuItems(items), keys = pressed !== (actor ?? owner), checked = rows.findIndex((x) => x.checked);
  Object.assign(h, { owner, open: true, fresh: true, drawn: false, seen: false, had: false, list: { items: rows, pick, width } });
  h.menu.at = checked >= 0 ? checked : keys ? rows.findIndex(pickable) : -1;
  h.menu.keys = true;
  h.menu.all = undefined;
  h.later(() => h.menu.focus.focus()); // the list takes the keyboard once it is drawn
  return true;
}
/** A control as it is returned: with the view's menu under it while it is the one that opened it. */
function hang(id, el, t, wide = false) {
  const h = hung;
  if (wide) h?.rows.push(id);
  if (!h || h.owner !== id) return el;
  el.track_focus(h.back);
  h.seen = h.drawn = true;
  if (!h.open) return el;
  const { items, pick, width } = h.list;
  const list = menuList("bots-menu", items, t, { menu: h.menu, width, maxHeight: 2000, onClose: (cx) => shutHung(h, cx),
    onPick: (x, cx) => {
      shutHung(h, cx);
      // The next menu of a pick hangs here. Only for what the pick sets off: not a command much later.
      menuIn(h); h.chain = id; cx.timer.after(2000, () => { if (h.chain === id) h.chain = null; });
      last = { h, id, at: Date.now() };
      pick(x, cx);
    } })
    .on_mouse_down_out((_e, cx) => { h.toggled = id; h.open = false; cx.timer.after(400, () => { h.toggled = null; }); cx.notify(); });
  return Popup.new(`${id}-menu`, el).anchor("top_left").flex_none().when(wide, (x) => x.w_full()).content(list);
}

const menuChord = (e) => e.key === "menu" || (e.key === "f10" && Boolean(e.modifiers?.shift));

/** `own(e)`: what a key of the control's own would do, or nothing when the key isn't its own. */
function ringed(el, id, focus, press, own) {
  const view = hung, here = (cx) => { at = { h: view, id }; arrive(id, cx); };
  el.on_mouse_down("left", (e, cx) => {
    here(cx); veto = null;
    // A press reaches the control and then whatever holds it (a row): the control under the pointer has it.
    const at = e?.position;
    if (at && taken && taken.id !== id && taken.x === at.x && taken.y === at.y) return;
    taken = at && { id, x: at.x, y: at.y };
    if (at) cx.timer.after(0, () => { taken = null; }); // for this press only: what is here at the next one is its own
    press?.(e);
    if (pressed !== id) { pressed = id; cx.notify(); }
  });
  // gpui hands a key to this before it turns Enter or Space into a click.
  el.on_key_down((e, cx) => {
    const run = own?.(e);
    if (run) { cx.stop_propagation(); if (marked(id, cx)) run(cx); }
    else if (e.key === "enter" || e.key === "space") {
      // This control's to answer: a row around it must not, nor find it marked because this one just was.
      cx.stop_propagation();
      if (!e.is_held) veto = marked(id, cx) ? null : id;
    } else if (menuChord(e) && !marked(id, cx)) cx.stop_propagation();
  });
  // Tab lands here: the keyboard is in use, so the ring shows.
  el.on_key_up((e, cx) => {
    if (e.key !== "tab") return;
    here(cx);
    if (pressed === id) { pressed = null; cx.notify(); }
  });
  return focus ? el.focus(pressed !== id ? focus : unringed) : el;
}

/** A disabled or busy control takes no press; a disabled one is also dimmed. */
function react(el, look, { id, disabled, dim = true, busy, show, press, own }) {
  if (disabled || busy) return el.disabled(true).cursor_default().when(Boolean(disabled) && dim, (x) => x.opacity(DIM));
  if (show) look[show]?.(el);
  el.cursor_pointer().hover(look.hover);
  if (look.active) el.active(look.active);
  return ringed(el, id, look.focus, press, own);
}

/**
 * The children of a scrolling area (`scroll` is the handle it tracks), each still its direct child, so
 * that Tab scrolls to the one it lands in and a key on a control out of sight only brings it back.
 * `dialogFrame` does this itself. One control row per child: the area can't be scrolled to part of one,
 * and a child higher than the area never runs by key. A list among the children is rows that sit
 * together, a hair apart. The space between and around the children is given here (`gap`, `pad`: each
 * child carries its own), and the area adds none: with a `gap` or vertical padding of its own its height
 * doesn't add up, and no key runs in it. The area shrinks with the window (`flex_1().min_h(0)`).
 * `id` names the area: a wrapper that listens needs one, or gpui drops its control's focus on a redraw.
 * A list whose rows come, go or move gives `keys`, one name per row: a row then keeps its element, and
 * with it its focus and its measured height, wherever it lands. Without them rows are known by place.
 * `gap` may be a function of the row's place. `tall(i)` gives the height of a row that is styled to it
 * (its gap included), which then isn't measured; undefined: measured.
 */
export function inView(id, scroll, children, { gap = SPACE.hair, pad = 0, keys, tall } = {}) {
  const area = areaOf(scroll);
  const rows = children.flatMap((child) => many(child).map((row, n) => [row, n > 0]));
  area.keys = rows.map((_row, i) => keys?.[i] ?? i);
  return rows.map(([row, joined], i) => {
    const key = area.keys[i], known = tall?.(i);
    if (known !== undefined) area.tall.set(key, known);
    // A column stretches what it holds: the wrapper needs no width of its own.
    const wrapper = v_flex().id(`${id}-at-${key}~${area.n}`).flex_none()
      .pt(i === 0 ? pad : joined ? SPACE.hair : typeof gap === "function" ? gap(i) : gap).pb(i === rows.length - 1 ? pad : 0);
    return holds(wrapper, area, key, known === undefined ? (size) => { area.tall.set(key, tallness(size)); } : null).child(row);
  });
}

/**
 * The rows of a scrolling part, one control row each, so that no key runs what is out of sight. `add`:
 * a row, its height when it is styled to one (else it is measured) and the space over it.
 */
export function column() {
  const names = [], rows = [], tall = [], gaps = [];
  return {
    add(name, el, height, gap = 1) { names.push(name); rows.push(el); tall.push(height); gaps.push(gap); },
    draw: (id, scroll) => inView(id, scroll, rows, { keys: names, gap: (i) => gaps[i], tall: (i) => (tall[i] === undefined ? undefined : tall[i] + (i ? gaps[i] : 0)) }),
  };
}

// A list redraws many controls of the same look: its styles are made once for a theme object, not per
// control (the interpreter pays dearly for each closure and object). Nobody writes into a look.
const looks = new WeakMap();
function once(t, key, make) {
  let kept = looks.get(t);
  if (!kept) looks.set(t, (kept = {}));
  return (kept[key] ??= make());
}

/**
 * The look of a quiet control or row: nothing at rest, a wash under the pointer, the accent ring with the
 * keyboard, and a deeper wash while pressed (`press: false`: not for what opens at once).
 */
function quiet(t, on, press = true) {
  return once(t, `quiet${on ? 1 : 0}${press ? 1 : 0}`, () => {
    const p = palette(t);
    return {
      hover: (s) => s.bg(on ? p.onMarked : t.hover),
      active: press ? (s) => s.bg(p.press) : null,
      focus: (s) => s.border_color(p.accent),
    };
  });
}

// A filled control can't wear its ring on its own edge: accent on red or on black is not seen. The
// Button is a little larger than what it draws, clear at rest, and the ring stands outside a gap.
const ringAround = (el, radius) => el.flex().flex_none().p(1).m(-3).border_2().border_color(CLEAR).rounded(radius + 3);

// ---- buttons ----

const lookFor = (kind, t) => once(t, kind, () => makeLook(kind, t));
function makeLook(kind, t) {
  const p = palette(t), ink = t.foreground, ring = (s) => s.border_color(p.accent);
  const wash = (base) => ({ hover: (s) => s.bg(base ? over(t.hover, base) : t.hover), active: (s) => s.bg(base ? over(p.press, base) : p.press), focus: ring });
  // (A filled button lies inside the room of its ring (ringAround), so what changes under the pointer
  // is a halo of its color there. Dimming the whole button reads the same, but a style of opacity has
  // the whole view built again on every frame of a spinner.)
  const solid = (ground) => ({ filled: true, hover: (s) => s.bg(mix(ground, t.background, 0.7)), active: (s) => s.bg(mix(ground, t.background, 0.45)), focus: ring });
  return {
    primary: () => ({ ...solid(t.solid), bg: t.solid, line: t.solid, ink: t.solid_foreground }),
    secondary: () => ({ ...wash(over(t.raised, t.background)), bg: t.raised, line: t.input, ink }),
    ghost: () => ({ ...wash(), bg: CLEAR, line: CLEAR, ink: p.sub }),
    // `danger` opens a destructive step; `destroy` is the button that does it.
    danger: () => ({ ...wash(), bg: CLEAR, line: p.danger, ink: p.danger }),
    destroy: () => ({ ...solid(t.ansi1), bg: t.ansi1, line: t.ansi1, ink: t.background }),
    attention: () => ({ ...solid(ORANGE), bg: ORANGE, line: ORANGE, ink: p.onOrange }),
  }[kind]();
}

const spinnerOver = (color) => h_flex().absolute().top(0).left(0).size_full().items_center().justify_center().child(spinner(ICON.sm, color));

/**
 * A button with words. opts: { kind: "primary" | "secondary" | "ghost" | "danger" | "destroy" |
 * "attention", size: "sm" | "md", icon, round, disabled, loading, tip, selected (one of several that is
 * on), say (for a screen reader, when the label alone doesn't tell the state), lead and trail (elements
 * before and after the words: a status mark, a chevron) }. While loading it keeps its
 * width. Its press stays its own. Without an `action` it has no handler: a popover's trigger.
 */
export function button(id, label, t, action, opts = {}) {
  const { kind = "secondary", size = "md", icon, lead, trail, round = false, disabled = false, loading = false, tip, selected, say } = opts;
  const chosen = selected ? { bg: t.selected, line: palette(t).accent } : null;
  const made = { ...lookFor(kind, t), ...chosen }, radius = round ? RADIUS.full : RADIUS.md;
  // A filled button that is off still says what it will do: plain ground and a quiet ink that reads,
  // not the whole of it faded (white on black at half strength is grey on grey).
  const off = disabled && made.filled, look = off ? { ...made, bg: t.raised, line: t.input, ink: palette(t).sub } : made;
  const words = h_flex().min_w(0).gap(SPACE.xs).items_center()
    .when(Boolean(lead), (x) => x.child(lead))
    .when(Boolean(icon), (x) => x.child(ic(icon, ICON.sm, look.ink)))
    .child(cut(div()).child(label))
    .when(Boolean(trail), (x) => x.child(trail))
    .when(loading, (x) => x.opacity(0));
  const face = (el) => el.relative().flex().items_center().justify_center().min_w(0).h(HEIGHT[size]).px(size === "sm" ? SPACE.sm : SPACE.md)
    .rounded(radius).border_1().border_color(look.line).bg(look.bg).child(words).when(loading, (x) => x.child(spinnerOver(look.ink)));
  const el = Button.new(id).flex_none().max_w(280).text_color(look.ink).text_size(TEXT.sm).font_medium().accessibility_label(say ?? label)
    .when(Boolean(tip), (x) => x.tooltip(tip));
  if (selected) el.selected(true);
  if (look.filled) ringAround(el, radius).child(face(div())); else face(el);
  if (action && !disabled && !loading) el.on_click(tap(id, (e, cx) => { cx.stop_propagation(); action(cx, e); }));
  return hang(id, react(el, look, { id, disabled, dim: !off, busy: loading, show: opts.show }), t);
}

/** A floating or inline round button: "Latest ↓". `attention`: something there asks for the person. */
export const pill = (id, label, t, action, { icon, attention = false, show } = {}) =>
  button(id, label, t, action, { kind: attention ? "attention" : "secondary", size: "sm", round: true, icon, show });

/**
 * A square button holding one icon. `label` says what it does: its tooltip, and what a screen
 * reader says. opts: { size, kind (as `button`; default "ghost"), round, selected, color, disabled, loading,
 * face (an element drawn in place of the icon: a picture, a mark), press (false: no pressed wash) }.
 */
export function iconButton(id, icon, label, t, action, opts = {}) {
  const { kind = "ghost", size = "sm", round = false, selected = false, disabled = false, loading = false, color, face: drawn, press = true } = opts;
  const made = lookFor(kind, t), look = press ? made : once(t, `${kind}-still`, () => ({ ...made, active: null })), ink = color ?? (selected ? palette(t).accent : look.ink), radius = round ? RADIUS.full : RADIUS.sm;
  const face = (el) => el.flex().items_center().justify_center().size(HEIGHT[size]).rounded(radius).border_1().border_color(look.line)
    .bg(selected ? t.selected : look.bg).child(drawn ?? (loading ? spinner(ICON.md, ink) : ic(icon, ICON.md, ink)));
  const el = Button.new(id).flex_none().tooltip(label).accessibility_label(label);
  if (look.filled) ringAround(el, radius).child(face(div())); else face(el);
  if (selected) el.selected(true);
  if (action && !disabled && !loading) el.on_click(tap(id, (e, cx) => { cx.stop_propagation(); action(cx, e); }));
  return hang(id, react(el, look, { id, disabled, busy: loading, show: opts.show }), t);
}

/** A round patch of colour to pick: `name` is its tooltip and what a screen reader says. opts: { show }. */
export function swatch(id, color, name, t, on, pick, opts = {}) {
  const el = ringAround(Button.new(id), RADIUS.full).tooltip(name).accessibility_label(on ? `${name}, chosen` : name)
    .child(div().size(22).rounded(RADIUS.full).bg(color).border(2).border_color(on ? palette(t).accent : t.border));
  if (on) el.selected(true);
  el.on_click(tap(id, (e, cx) => { cx.stop_propagation(); pick(cx, e); }));
  return react(el, lookFor("primary", t), { id, show: opts.show });
}

// ---- fields ----

/**
 * A text field over an InputState (or, with `area`, a TextareaState). opts: { area, size (one line
 * only), icon, trailing, error (text, shown under it), disabled, focused (draws the ring: the view
 * knows from the state's focus and blur events), label }. For writing a message use `composer`.
 */
export function textField(id, state, t, opts = {}) {
  const { area = false, size = "md", icon, trailing, error, disabled = false, focused = false, label } = opts;
  const p = palette(t), line = error ? p.danger : focused || opts.show === "focus" ? p.accent : t.input;
  const box = h_flex().id(id).w_full().min_w(0).gap(SPACE.sm).px(SPACE.sm).rounded(RADIUS.md).border_1().border_color(line).bg(t.background).text_size(TEXT.md)
    .when(!area, (x) => x.h(HEIGHT[size]).items_center())
    .when(area, (x) => x.py(SPACE.sm).items_start())
    .when(Boolean(label), (x) => x.role("group").accessibility_label(label))
    .when(Boolean(icon), (x) => x.child(ic(icon, ICON.md, p.icon)));
  // Disabled: the words only, so nothing can be typed into it.
  const still = div().flex_1().min_w(0).text_color(t.dim).child(state.value() || " ");
  const editor = disabled ? (area ? still : cut(still))
    : div().flex_1().min_w(0).when(!area, (x) => x.h_full()).on_mouse_down("left", forget)
      .child(area ? Textarea.new(state).w_full().text_size(TEXT.md) : Input.new(state).h_full().w_full().text_size(TEXT.md));
  box.child(editor).when(Boolean(trailing), (x) => x.children(many(trailing))).when(disabled, (x) => x.opacity(DIM));
  if (!error) return box;
  return v_flex().w_full().min_w(0).gap(SPACE.xs).child(box).child(div().min_w(0).text_size(TEXT.xs).text_color(p.danger).child(error));
}

/**
 * Where a message is written: a textarea with a toolbar under it in one box. `toolbar` is a list of
 * elements (put a `div().flex_1()` between the left and the right ones). opts: { toolbar, focused,
 * glow (something is arriving or running), label }. Chain `.on_drop(..)` on what it returns.
 */
export function composer(id, state, t, { toolbar = [], focused = false, glow = false, label, show } = {}) {
  return v_flex().id(id).w_full().min_w(0).flex_none().p(SPACE.xs).gap(SPACE.xs).rounded(RADIUS.lg).border_1()
    .border_color(focused || show === "focus" ? palette(t).accent : glow ? palette(t).busyLine : t.input).bg(t.surface)
    .when(Boolean(label), (x) => x.role("group").accessibility_label(label))
    // The inset puts the words where a field's are, over the toolbar's first icon.
    .child(div().w_full().min_w(0).px(SPACE.xs).pt(SPACE.xs).on_mouse_down("left", forget).child(Textarea.new(state).w_full().text_size(TEXT.md)))
    .child(h_flex().w_full().min_w(0).flex_wrap().gap(SPACE.xs).items_center().children(toolbar));
}

/**
 * On or off. `label` names what is switched; write the visible words beside it. opts: { disabled,
 * loading }. (A Button with the switch role: base's Switch ignores hover, press and focus styles.)
 */
export function toggle(id, on, label, t, set, opts = {}) {
  const { disabled = false, loading = false } = opts;
  const p = palette(t), look = lookFor("primary", t);
  const knob = on ? t.accent_foreground : p.sub;
  const track = div().relative().w(34).h(20).rounded(RADIUS.full).border_1().border_color(on ? p.accent : p.icon).bg(on ? p.accent : t.raised)
    .child(loading
      // The spinner takes the thumb's place, so nothing moves.
      ? div().absolute().top(2).left(on ? 16 : 2).size(14).child(spinner(14, knob))
      : div().id(`${id}-thumb`).absolute().top(2).left(on ? 16 : 2).size(14).rounded(RADIUS.full).bg(knob).transition("left", MOTION.fast));
  const el = ringAround(Button.new(id), RADIUS.full).role("switch").selected(on).accessibility_label(`${label}, ${on ? "on" : "off"}`).child(track);
  if (!disabled && !loading) el.on_click(tap(id, (e, cx) => { cx.stop_propagation(); set(!on, cx, e); }));
  return react(el, look, { id, disabled, busy: loading, show: opts.show });
}

/** A tick box for picking things in a list. `label` names the thing; `set(on, cx, event)`. opts: { disabled, show }. */
export function checkbox(id, on, label, t, set, opts = {}) {
  const { disabled = false } = opts;
  const p = palette(t);
  const box = div().flex().items_center().justify_center().size(16).rounded(SPACE.xs).border_1().border_color(on ? p.accent : p.icon).bg(on ? p.accent : CLEAR)
    .when(on, (x) => x.child(ic("check", ICON.sm, t.accent_foreground)));
  const el = ringAround(Button.new(id), SPACE.xs).role("check_box").selected(on).accessibility_label(`${label}, ${on ? "checked" : "not checked"}`).child(box);
  if (!disabled) el.on_click(tap(id, (e, cx) => { cx.stop_propagation(); set(!on, cx, e); }));
  return react(el, lookFor("primary", t), { id, disabled, show: opts.show });
}

/** What the arrow keys do in a row of choices: the neighbour's key, or null. */
export function stepKey(options, value, key) {
  const by = key === "right" || key === "down" ? 1 : key === "left" || key === "up" ? -1 : 0;
  const at = options.findIndex(([k]) => k === (value ?? ""));
  if (!by) return null;
  return options[at + by]?.[0] ?? null;
}

/**
 * One of a few short choices, all in view: [[key, label, badge?]]. opts: { fill (share the width),
 * disabled, label }. Over four, or long words: use `dropdown`.
 */
export function segmented(id, options, value, t, pick, opts = {}) {
  const { fill = false, disabled = false, label } = opts;
  const p = palette(t);
  // A radio group: the group is the one Tab stop and wears the ring; the arrows move the choice.
  const group = h_flex().id(id).h(HEIGHT.md).p(SPACE.hair).gap(SPACE.hair).items_center().min_w(0).rounded(RADIUS.md).bg(t.raised).border_1().border_color(CLEAR)
    .role("radio_group")
    .when(fill, (x) => x.w_full()).when(!fill, (x) => x.flex_none())
    .when(Boolean(label), (x) => x.accessibility_label(label))
    .children(options.map(([key, text, badge], n) => {
      const on = (value ?? "") === key, sid = `${id}-${n}`;
      // The chosen one doesn't wash under the pointer.
      const look = on ? { ...quiet(t, on), hover: once(t, "chosen", () => (s) => s.bg(t.background)) } : quiet(t, on);
      // Not a Button: one takes the keyboard when pressed, and Enter would then pick it without a mark.
      const seg = h_flex().id(sid).items_center().justify_center().gap(SPACE.xs).h_full().min_w(0).px(SPACE.sm)
        .rounded(RADIUS.sm).border_1().border_color(on ? t.border : CLEAR).bg(on ? t.background : CLEAR).text_color(on ? t.foreground : p.sub).text_size(TEXT.sm).font_medium()
        .role("radio_button").aria_selected(on).accessibility_label(text).when(fill, (x) => x.flex_1())
        .child(cut(div()).child(text)).when(Boolean(badge), (x) => x.child(count(badge, t, true)));
      if (disabled) return seg.cursor_default().opacity(DIM);
      if (!on && opts.show !== "focus") look[opts.show]?.(seg);
      return seg.cursor_pointer().hover(look.hover).active(look.active).on_click((_e, cx) => { cx.stop_propagation(); pick(key, cx); });
    }));
  if (opts.show === "focus") group.border_color(p.accent);
  if (disabled) return group;
  group.tab_index(0);
  return ringed(group, id, (s) => s.border_color(p.accent), undefined, (e) => {
    const next = stepKey(options, value, e.key);
    return next == null ? undefined : (cx) => pick(next, cx);
  });
}

/** A number on a pill. `loud`: it asks for the person. */
export const count = (n, t, loud = false) => h_flex().h(16).min_w(16).px(SPACE.xs).flex_none().items_center().justify_center().rounded(RADIUS.full)
  .bg(loud ? ORANGE : t.selected).text_color(loud ? palette(t).onOrange : palette(t).sub).text_size(TEXT.xs).font_semibold().child(String(n));

// ---- menus ----

/**
 * What a menu keeps between renders. Make it in init() or an event handler, never in render.
 * `open` for one that drops from a button, `at` the highlighted item.
 */
export function menuState(cx, { resizes = true } = {}) {
  bindKeys(cx);
  const menu = { open: false, at: -1, keys: false, up: false, focus: cx.focus_handle(), trigger: cx.focus_handle(), scroll: ScrollHandle.new() };
  // gpui redraws a window that changed size without running the view again, so a list on screen keeps
  // the height it was built with. `drawn` is the window it was built for. Not in a popup (`resizes:
  // false`): it is sized for its list, and a timer still running when it closes is left stranded.
  // (A check of the mod only loads it.)
  if (resizes && !checking()) cx.timer.every(200, (cx) => {
    if (menu.drawn === undefined || menu.drawn === windowKey()) return;
    menu.drawn = undefined;
    if (menu.at >= 0) menu.scroll.scroll_to_item(menu.at); // the lit item stays on screen in the new height
    cx.notify();
  });
  return menu;
}
const windowKey = () => { const { width, height } = windowSize(); return `${width}x${height}`; };

const pickable = (x) => !x.header && !x.separator && !x.disabled;
/**
 * What a key does in a menu whose highlight is at `at`: { at } to move it, { at, pick } to choose,
 * { at, close } to shut the menu, null when the key isn't the menu's. Arrows go round, and pass over
 * headings, separators and greyed items.
 */
export function menuKey(items, at, key) {
  if (key === "escape" || key === "tab") return { at, close: true };
  const ok = [];
  items.forEach((x, n) => { if (pickable(x)) ok.push(n); });
  if (key === "down") return { at: ok.find((n) => n > at) ?? ok[0] ?? -1 };
  if (key === "up") return { at: ok.findLast((n) => n < at) ?? ok.at(-1) ?? -1 };
  if (key === "home") return { at: ok[0] ?? -1 };
  if (key === "end") return { at: ok.at(-1) ?? -1 };
  if (key === "enter" || key === "space") return ok.includes(at) ? { at, pick: items[at] } : { at };
  return null;
}

/** A menu's items as they are shown: what destroys comes last, behind a rule of its own. */
export function menuItems(items) {
  const harm = items.filter((x) => x.danger);
  if (!harm.length) return items;
  const rest = [];
  for (const x of items) {
    if (x.danger) continue;
    // A heading or a rule with nothing left under it goes with what was moved away.
    if (x.header || x.separator) while (rest.length && (rest.at(-1).header || (x.separator && rest.at(-1).separator))) rest.pop();
    if (!x.separator || rest.length) rest.push(x);
  }
  while (rest.length && (rest.at(-1).header || rest.at(-1).separator)) rest.pop();
  return rest.length ? [...rest, { separator: true }, ...harm] : harm;
}

// A menu's scrolling list has no vertical padding: gpui counts it twice in what the list says it holds, and
// then no item is in sight. The first and last rows are wrapped in that room instead.
const MENU_ROW = 28, MENU_HINT_ROW = 44, MENU_HEADER = 24, MENU_RULE = 9;
const menuRowHeight = (x) => (x.separator ? MENU_RULE : x.header ? MENU_HEADER : x.hint ? MENU_HINT_ROW : MENU_ROW);
/** The height a menu of these items takes, for an overlay sized before it is drawn. */
export const menuHeight = (items, max = MENU_MAX) => Math.min(max, menuItems(items).reduce((sum, x) => sum + menuRowHeight(x), 2 * SPACE.xs + 2));

/** Whether the item at `at` is on screen now. */
function onScreen(items, at, scroll) {
  const top = items.slice(0, at).reduce((sum, x) => sum + menuRowHeight(x), SPACE.xs);
  return within(scroll, top, menuRowHeight(items[at]), items.reduce((sum, x) => sum + menuRowHeight(x), 2 * SPACE.xs));
}

/** The light stays with its item when the items around it change between two draws. */
function follow(menu, items) {
  const names = items.map((x) => (x.header || x.separator ? "" : `${x.key}\u0000${x.label}`)), all = names.join("\u0001");
  if (menu.all !== undefined && menu.all !== all && menu.at >= 0 && menu.at === menu.litAt) menu.at = names.indexOf(menu.litName);
  menu.all = all; menu.litAt = menu.at; menu.litName = names[menu.at];
}

/**
 * A menu's list (an item's id is `id-` and its place, so equal keys are fine). Items: { key, label, hint?, icon?, checked?, danger?, disabled? } | { header } |
 * { separator: true }. opts: { menu (menuState), onPick(item, cx), onClose(cx), width, fill, maxHeight }.
 * Arrows, Home, End, Enter, Space, Esc and Tab work while `menu.focus` holds the keyboard: in a popup
 * overlay the view calls `menu.focus.focus()` once it shows.
 *
 * One item at most is lit (`menu.at`), and Enter and Space run only that one, only while it is on screen.
 * A list is never higher than the window; after the window changes it is drawn again before a key runs.
 * The pointer leaving puts the light out. `danger` items are drawn last (`menuItems`). A view that hides
 * a bare list after a pick sets `menu.at = -1` before it shows it again.
 */
export function menuList(id, given, t, { menu, onPick, onClose, width, fill = false, maxHeight = MENU_MAX, frameless = false }) {
  const items = menuItems(given);
  const p = palette(t), marks = items.some((x) => x.icon || x.checked !== undefined);
  // Tab is taken by focus traversal before a key handler sees it, so a menu binds its own.
  const tabbed = (_e, cx) => { onClose?.(cx); cx.notify(); };
  follow(menu, items);
  menu.drawn = windowKey();
  const high = Math.min(maxHeight, windowSize().height - SPACE.lg);
  const list = v_flex().id(id).px(SPACE.xs).min_h(0).max_h(high).overflow_y_scroll().track_scroll(menu.scroll)
    .when(!frameless, (x) => x.rounded(RADIUS.lg).border_1().border_color(t.border)).bg(t.popover).text_color(t.foreground).text_size(TEXT.sm)
    .when(fill, (x) => x.w_full()).when(!fill, (x) => x.w(width ?? (items.some((i) => i.hint) ? 300 : 216)))
    .role("menu").track_focus(menu.focus).key_context("BotsMenu").on_action(TAB, tabbed).on_action(BACK, tabbed).on_action(CLOSE, tabbed)
    .on_key_down((e, cx) => {
      const did = menuKey(items, menu.at, e.key);
      if (!did) return;
      cx.stop_propagation();
      menu.at = did.close ? -1 : did.at;
      if (did.close) onClose?.(cx);
      else if (did.pick && menu.drawn === windowKey() && onScreen(items, did.at, menu.scroll)) onPick(did.pick, cx);
      else { menu.keys = true; if (did.at >= 0) menu.scroll.scroll_to_item(did.at); }
      cx.notify();
    });
  const rows = items.map((x, n) => {
    if (x.separator) return div().flex_none().h(1).my(SPACE.xs).mx(SPACE.sm).bg(t.border);
    if (x.header) return h_flex().h(MENU_HEADER).px(SPACE.sm).flex_none().items_center().text_size(TEXT.xs).font_semibold().text_color(p.sub).child(cut(div()).child(x.header));
    const ink = x.disabled ? p.icon : x.danger ? p.danger : t.foreground;
    const row = h_flex().id(`${id}-${n}`).h(menuRowHeight(x)).px(SPACE.sm).gap(SPACE.sm).flex_none().items_center().rounded(RADIUS.sm)
      .bg(menu.at === n && !x.disabled ? t.selected : CLEAR).text_color(ink).role("menu_item").accessibility_label(x.label)
      .when(marks, (r) => r.child(h_flex().w(ICON.md).flex_none().justify_center()
        .when(Boolean(x.checked), (c) => c.child(ic("check", ICON.md, ink)))
        .when(!x.checked && Boolean(x.icon), (c) => c.child(ic(x.icon, ICON.md, x.danger ? p.danger : p.sub)))))
      .child(v_flex().flex_1().min_w(0).gap(SPACE.xs)
        .child(cut(div()).child(x.label))
        .when(Boolean(x.hint), (c) => c.child(cut(div()).text_size(TEXT.xs).text_color(p.sub).child(x.hint))));
    if (x.disabled) return row;
    // No hover style: a second light beside the keys' one would not be the item Enter runs.
    return row.cursor_pointer().active((s) => s.bg(p.press))
      .on_hover((inside, cx) => {
        if (inside) { if (menu.at === n && !menu.keys) return; menu.at = n; menu.keys = false; }
        else if (menu.at === n && !menu.keys) menu.at = -1;
        else return;
        cx.notify();
      })
      .on_click((_e, cx) => { cx.stop_propagation(); onPick(x, cx); });
  });
  const last = rows.length - 1;
  return list.children(rows.map((row, n) => (n > 0 && n < last ? row
    : div().flex_none().pt(n === 0 ? SPACE.xs : 0).pb(n === last ? SPACE.xs : 0).child(row))));
}

/**
 * A button that opens a menu: grouped choices (a `header` per group, `checked` on each group's pick),
 * or actions. opts: { items (as `menuList`), menu (menuState), onPick(item, cx), anchor, disabled,
 * fill, width (the menu's), maxHeight, keepOpen (more than one thing is chosen in it), say (for a screen
 * reader), show }. It opens upward when pressed
 * near the window's foot; a trigger that lives there passes `anchor: "bottom_left"`, for the keyboard.
 */
export function popMenu(id, label, t, opts) {
  const { menu, onPick, anchor, disabled = false, fill = false, width, maxHeight, say = label } = opts;
  const items = menuItems(opts.items), look = lookFor("secondary", t);
  const trigger = Button.new(id).flex().items_center().gap(SPACE.xs).h(HEIGHT.md).px(SPACE.sm).min_w(0).rounded(RADIUS.md)
    .border_1().border_color(menu.open ? palette(t).accent : look.line).bg(look.bg).text_color(look.ink).text_size(TEXT.sm)
    .accessibility_label(say).when(fill, (x) => x.w_full())
    .child(cut(div()).flex_1().child(label)).child(ic("chevron-down", ICON.sm, palette(t).icon));
  const place = (e) => {
    if (!e?.bounds) return;
    const top = scripted(e.bounds.y), below = windowSize().height - top - scripted(e.bounds.height);
    menu.up = below < menuHeight(items, maxHeight) && top > below;
    // A long list stops at the window's edge on the side it opens to.
    menu.room = Math.max(96, ((anchor ? anchor.startsWith("bottom") : menu.up) ? top : below) - SPACE.md);
  };
  // The keyboard goes back to the control, unless it has already gone elsewhere.
  const back = () => { if (menu.focus.is_focused()) menu.trigger.focus(); };
  const show = (open, cx) => {
    if (open) opts.onOpen?.(cx);
    else back();
    menu.open = open;
    menu.at = open ? items.findIndex((x) => x.checked) : -1;
    menu.keys = true;
    if (menu.at >= 0) menu.scroll.scroll_to_item(menu.at);
    cx.notify();
  };
  // A Popover opens on Enter and Space by a binding of its own, before any key_down: this one is deeper.
  if (!disabled) trigger.key_context("BotsTrigger").on_action(OPEN, (_e, cx) => { if (marked(id, cx)) show(!menu.open, cx); });
  const control = react(trigger.track_focus(menu.trigger), look, { id, disabled, show: opts.show, press: place });
  if (disabled) return control;
  const shut = (cx) => { back(); menu.open = false; cx.notify(); };
  // Shut, it is the control alone: a Popover that is only mounted has the whole view built again on
  // every frame of a spinner.
  if (!menu.open) return control.on_click((_e, cx) => show(true, cx));
  return Popover.new(`${id}-popover`).anchor(anchor ?? (menu.up ? "bottom_left" : "top_left")).open(menu.open).track_focus(menu.focus)
    .on_open_change(show)
    .trigger(control)
    .content(menuList(`${id}-menu`, items, t, { menu, width, maxHeight: Math.min(maxHeight ?? MENU_MAX, menu.room ?? Infinity), onClose: shut, onPick: (x, cx) => { if (!opts.keepOpen) shut(cx); onPick(x, cx); cx.notify(); } }));
}

/**
 * One of many choices: a button showing the current one, opening a menu. [[key, label, hint?]], with
 * { header } or { separator: true } between them to group. opts: as `popMenu`, and `label` (what is
 * chosen, for a screen reader).
 */
export function dropdown(id, options, value, t, pick, opts) {
  const chosen = value ?? "";
  const items = options.map((o) => (Array.isArray(o) ? { key: o[0], label: o[1], hint: o[2], checked: o[0] === chosen } : o));
  const text = items.find((x) => x.checked)?.label ?? String(chosen);
  return popMenu(id, text, t, { ...opts, items, say: opts.label ? `${opts.label}: ${text}` : text, onPick: (x, cx) => pick(x.key, cx) });
}

// ---- rows, headers, cards ----

/**
 * A list's row: 32 px for one line, 44 with `sub` under it, 24 `dense` (nested, or a step). A title
 * or sub never pushes what is beside it. With neither `onPress` nor `onMenu` it is a plain element: no
 * Tab stop, no pointer, no states, a third of the cost. opts: { leading, title, sub, meta (a time: on
 * the title's line, so it takes no width from the sub), accessory (beside the title), trailing, reserve
 * (px kept at the end, so times stay in one column), hug (marks right after the words, the time at the
 * end), indent (px), selected, strong, muted, subColor, disabled, dense, onPress(cx, event),
 * onMenu(cx), onDown(event) (the pointer went down: a drag may start), passive (`trailing` is a mark, part
 * of the row's press; it stops its own click), tip, say, press (false: no pressed wash, for a row that
 * opens at once), inset ([left, right] in place of the usual room at its ends), keys ({ right: fn(cx) }:
 * keys of the row's own, by gpui's name, run while the row is marked) }. `title` may be an element; then `say` names the row for a screen reader.
 * `leading` and `trailing` are elements; a press on a kit control in either stays its own, and the
 * whole of `trailing` does not press the row. A row with a menu opens it on right click, on the menu
 * key and on Shift+F10.
 */
export function listRow(id, t, opts) {
  const { leading, title, sub, meta, accessory, trailing, reserve, hug = false, indent = 0, selected = false, strong = false, muted = false, subColor, disabled = false, dense = false, onPress, onMenu, onDown, passive = false, tip, say, press = true, inset, keys } = opts;
  const p = palette(t), two = sub != null && !dense, pressable = Boolean(onPress || onMenu);
  const row = (pressable ? Button.new(id).flex().justify_start() : h_flex().id(id))
    .items_center().gap(SPACE.sm).w_full().h(two ? HEIGHT.row2 : dense ? HEIGHT.sm : HEIGHT.row).flex_none()
    .rounded(RADIUS.sm).text_color(muted ? p.sub : t.foreground);
  // The pressable row has a ring's room around it; the plain one keeps the same inset.
  const [left, right] = inset ?? [SPACE.sm, SPACE.sm];
  if (pressable) row.pl(left + indent).pr(right).border_1().border_color(CLEAR).bg(selected ? t.selected : CLEAR)
    .accessibility_label(say ?? (two ? `${title}, ${sub}` : String(title)));
  else {
    row.pl(left + 1 + indent).pr(right + 1);
    if (selected) row.bg(t.selected);
    if (say) row.accessibility_label(say);
  }
  if (tip && !(hung?.open && hung.owner === id)) row.tooltip(tip);
  if (leading) row.children(many(leading));
  const name = cut(div()).text_size(dense ? TEXT.sm : TEXT.md).child(title);
  if (!hug) name.flex_1();
  if (strong) name.font_semibold();
  const marks = accessory ? [...many(accessory)] : [];
  if (meta != null && meta !== "") {
    if (hug) marks.push(div().flex_1());
    marks.push(div().flex_none().text_size(TEXT.xs).text_color(p.sub).child(meta));
  }
  // One line needs no column around it; a list redraws often.
  if (!two) row.children([name, ...marks]);
  // gpui sets a Button's lines one em apart and other text far wider: the gap evens them out.
  // A line_height would do it too, but it cuts accents.
  else row.child(v_flex().flex_1().min_w(0).gap(pressable ? SPACE.xs + SPACE.hair : 0)
    .child(marks.length ? h_flex().w_full().min_w(0).gap(SPACE.sm).items_center().children([name, ...marks]) : name)
    .child(cut(div()).text_size(TEXT.sm).text_color(subColor ?? p.sub).child(sub)));
  // A part of the row's press that holds no room of its own needs nothing around it.
  if (passive && !reserve) { if (trailing) row.children(many(trailing)); }
  else if (trailing || reserve) {
    const end = h_flex().id(`${id}-trailing`).flex_none().items_center().gap(SPACE.hair).children(trailing ? many(trailing) : []);
    if (reserve) end.min_w(reserve).justify_end();
    if (pressable && !passive) end.on_click((_e, cx) => cx.stop_propagation());
    row.child(end);
  }
  if (!pressable) return disabled ? row.opacity(DIM) : row;
  if (selected) row.selected(true);
  if (onPress && !disabled) row.on_click(tap(id, (e, cx) => onPress(cx, e)));
  // A list draws many rows: what a menu needs is made when it is asked for, not per row per redraw.
  const view = hung;
  const own = (onMenu || keys) && ((e) => (menuChord(e) ? onMenu && ((cx) => acting(view, id, cx, () => onMenu(cx))) : keys?.[e.key]));
  react(row, quiet(t, selected, press), { id, disabled, show: opts.show, own, press: onDown });
  // A right press is the pointer too: no item starts lit, and no ring comes back with the keyboard.
  if (onMenu && !disabled) row.on_mouse_down("right", (_e, cx) => { pressed = id; acting(view, id, cx, () => onMenu(cx)); });
  return hang(id, row, t, true);
}

/** Stacked rows, parted by a hair, where nothing scrolls under them. In a dialog's body hand the list itself. */
export const stack = (children) => v_flex().w_full().min_w(0).flex_none().gap(SPACE.hair).children(children);

/**
 * One line of a chat: a turn's header, a tool call. The words hug: a chevron (`open` true or false)
 * and anything in `after` sit right beside them, the time at the end. opts: { text (or an element,
 * with `say`), icon, leading (a face, a spinner), after, meta, open, onPress, indent, say }.
 */
export function stepRow(id, t, { text, icon, leading = [], after = [], meta, open, onPress, indent, say }) {
  const p = palette(t);
  const front = [...many(leading), ...(icon ? [ic(icon, ICON.sm, p.icon)] : [])];
  const beside = [...(open !== undefined ? [ic(open ? "chevron-down" : "chevron-right", ICON.sm, p.icon)] : []), ...many(after)];
  return listRow(id, t, { dense: true, muted: true, hug: true, leading: front, title: text, accessory: beside, meta, onPress, indent, say });
}

/** A short name in a box inside a line: an item, a skill. */
export const chip = (t, text, { max = 300 } = {}) => h_flex().h(20).max_w(max).min_w(0).px(SPACE.xs + SPACE.hair).flex_none().items_center()
  .rounded(RADIUS.sm).bg(t.raised).text_size(TEXT.sm).text_color(t.foreground).child(cut(div()).child(text));

/**
 * A quiet block in a chat: a header line, wrapped text under it, a footnote. Mail, a scheduled run, an
 * automation's result, an error. opts: { icon, title (a string: one line; or a list of words and
 * elements, which wraps), body, footer, tone ("danger"), indent, onPress(cx), say }. With `onPress`
 * the header is the button and the whole block takes the pointer.
 */
export function note(id, t, { icon, title, body, footer, tone, indent = 0, onPress, say }) {
  const p = palette(t), headed = Boolean(icon || title);
  // 1 is the head's clear border, so every line of the block starts in one column.
  const under = headed && icon ? ICON.md + SPACE.xs + SPACE.hair + 1 : 1;
  const line = (el) => el.w_full().min_w(0).gap(SPACE.xs + SPACE.hair).items_center();
  const words = [...(icon ? [ic(icon, ICON.md, p.icon)] : []), ...(title == null ? [] : Array.isArray(title) ? title : [cut(div()).flex_1().child(title)])];
  let head = null;
  if (onPress) {
    // gpui sets a Button's lines one em apart, so only this one line goes in it.
    head = line(Button.new(`${id}-go`).flex().justify_start()).rounded(RADIUS.sm).border_1().border_color(CLEAR).children(words);
    if (say || typeof title === "string") head.accessibility_label(say ?? title);
    head.on_click(tap(`${id}-go`, (_e, cx) => { cx.stop_propagation(); onPress(cx); }));
    react(head, { ...quiet(t, false), hover: (s) => s }, { id: `${id}-go` });
  } else if (headed) head = line(h_flex()).border_1().border_color(CLEAR).children(words);
  if (Array.isArray(title)) head?.flex_wrap();
  else head?.h(20);
  const box = v_flex().id(id).w_full().min_w(0).flex_none().gap(SPACE.hair).py(SPACE.hair).pr(SPACE.sm).pl(SPACE.sm + indent).rounded(RADIUS.sm)
    .text_size(TEXT.md).text_color(tone === "danger" && !body ? p.danger : p.sub)
    .when(Boolean(head), (x) => x.child(head))
    .when(Boolean(body), (x) => x.child(div().w_full().min_w(0).pl(under).text_size(TEXT.sm).text_color(tone === "danger" ? p.danger : p.sub).child(body)))
    .when(Boolean(footer), (x) => x.child(div().w_full().min_w(0).pl(under).text_size(TEXT.xs).text_color(p.sub).child(footer)));
  if (onPress) box.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onPress(cx));
  return box;
}

/**
 * A chat message as one block: a room's answer, or what the person said. A turn drawn part by part
 * (so the reader's place can be kept) does not go in one: draw its parts as rows. `own`: a bubble at
 * the right, with `caption` under it, `faint` while it is still being sent. Else a face, a name line
 * with `action` at its end, and the words. opts: { own, face, name, meta, action, caption, faint, children, actions }.
 */
export function message(id, t, { own = false, face, name, meta, action, caption, faint = false, children = [], actions = [] } = {}) {
  const acts = actions.length ? h_flex().flex_wrap().gap(SPACE.xs).children(actions) : null;
  // A column, not a row: in a row gpui can size the bubble at one letter and wrap every letter.
  if (own) return v_flex().w_full().min_w(0).flex_none().items_end().gap(SPACE.xs).pl(SPACE.xl * 2)
    .child(v_flex().id(id).max_w_full().px(SPACE.md).py(SPACE.sm).gap(SPACE.xs).rounded(RADIUS.lg).bg(t.raised).text_size(TEXT.md)
      .when(faint, (x) => x.opacity(0.55)).children(children).when(Boolean(acts), (x) => x.child(acts)))
    .when(Boolean(caption), (x) => x.child(div().max_w_full().text_size(TEXT.xs).text_color(palette(t).sub).child(caption)));
  return h_flex().id(id).w_full().min_w(0).flex_none().items_start().gap(SPACE.sm)
    .when(Boolean(face), (x) => x.child(div().flex_none().child(face)))
    .child(v_flex().flex_1().min_w(0).gap(SPACE.xs)
      .when(Boolean(name || meta || action), (x) => x.child(h_flex().w_full().min_w(0).gap(SPACE.sm).items_center()
        .child(cut(div()).text_size(TEXT.sm).font_semibold().child(name ?? ""))
        .when(Boolean(meta), (h) => h.child(div().flex_none().text_size(TEXT.xs).text_color(palette(t).sub).child(meta)))
        .when(Boolean(action), (h) => h.child(div().flex_1()).child(h_flex().flex_none().gap(SPACE.hair).children(many(action))))))
      .children(children)
      .when(Boolean(acts), (x) => x.child(acts)));
}

/** A chat's tab, with its close button while selected. opts: { selected, badge, onPress(cx), onClose(cx), show }. */
export function tab(id, label, t, { selected = false, badge, onPress, onClose, show } = {}) {
  const main = Button.new(id).flex().items_center().gap(SPACE.xs).h(HEIGHT.md).px(SPACE.sm).max_w(180).min_w(0).rounded(RADIUS.md)
    .border_1().border_color(CLEAR).bg(selected ? t.selected : CLEAR).text_color(selected ? t.foreground : palette(t).sub).text_size(TEXT.sm).font_medium()
    .role("tab").selected(selected).accessibility_label(label)
    .child(cut(div()).child(label)).when(Boolean(badge), (x) => x.child(count(badge, t, true)));
  if (onPress) main.on_click(tap(id, (e, cx) => { cx.stop_propagation(); onPress(cx, e); }));
  react(main, quiet(t, selected), { id, show });
  return h_flex().flex_none().min_w(0).items_center().gap(SPACE.hair).child(main)
    .when(selected && Boolean(onClose), (x) => x.child(iconButton(`${id}-close`, "x", `Close ${label}`, t, onClose)));
}

/**
 * The heading over a part of a list. opts: { open (true or false makes it fold), onToggle(cx),
 * count, note, action (an element at its end), show }.
 */
export function sectionHeader(id, title, t, opts = {}) {
  const { open, onToggle, count: n, note, action } = opts;
  const folds = open !== undefined, p = palette(t);
  const words = [
    ...(folds ? [ic(open ? "chevron-down" : "chevron-right", ICON.sm, p.icon)] : []),
    cut(div()).text_size(TEXT.sm).font_semibold().text_color(p.sub).child(title),
    ...(n != null ? [div().flex_none().text_size(TEXT.xs).text_color(p.sub).child(String(n))] : []),
    // The note takes only what is left over, so it is cut before the title is.
    ...(note ? [cut(div()).flex_1().text_size(TEXT.xs).text_color(p.sub).child(note)] : []),
  ];
  // A Button centres what it holds unless told otherwise.
  const base = (el) => el.flex().items_center().justify_start().gap(SPACE.xs).h(HEIGHT.md).flex_1().min_w(0).px(SPACE.sm);
  let head;
  if (folds) {
    head = base(Button.new(id)).rounded(RADIUS.sm).border_1().border_color(CLEAR).accessibility_label(`${title}, ${open ? "open" : "folded"}`).children(words);
    head.on_click(tap(id, (_e, cx) => onToggle(cx)));
    head = react(head, quiet(t, false), { id, show: opts.show });
  } else head = base(div().id(id)).children(words);
  return h_flex().w_full().flex_none().items_center().gap(SPACE.xs).child(head).when(Boolean(action), (x) => x.child(h_flex().flex_none().items_center().gap(SPACE.xs).pr(SPACE.xs).children(many(action))));
}

const TONE_LINE = { plain: (t) => t.border, attention: (t) => palette(t).attention, warn: (t) => palette(t).warnLine, danger: (t) => palette(t).dangerLine, info: (t) => t.input };
/**
 * A bordered block for one thing: a question, a proposal, a result, a limit. opts: { tone: "plain" |
 * "attention" | "warn" | "danger" | "info", title, leading, note (at the title's end), children, actions }.
 */
export function card(id, t, { tone = "plain", title, leading, note, children = [], actions = [] }) {
  return v_flex().id(id).w_full().min_w(0).flex_none().p(SPACE.md).gap(SPACE.sm).rounded(RADIUS.lg).border_1().border_color(TONE_LINE[tone](t)).bg(t.surface)
    .when(Boolean(title), (x) => x.child(h_flex().w_full().gap(SPACE.sm).items_center()
      .when(Boolean(leading), (h) => h.child(leading))
      .child(div().flex_1().min_w(0).text_size(TEXT.md).font_semibold().child(title))
      .when(Boolean(note), (h) => h.child(div().flex_none().text_size(TEXT.xs).text_color(palette(t).sub).child(note)))))
    .children(children)
    .when(actions.length > 0, (x) => x.child(h_flex().w_full().flex_wrap().justify_end().gap(SPACE.sm).children(actions)));
}

// ---- nothing to show yet ----

/** What a list is in: "loading", "error", "empty", "ready", or "stale" (shown, but the last read failed). */
export function stateOf(data, error) {
  if (data == null) return error ? "error" : "loading";
  if (!data.length) return error ? "error" : "empty";
  return error ? "stale" : "ready";
}

/** Not read yet: a spinner, or with `rows`, that many still bars where rows of `height` will be. */
export function loadingState(t, { rows = 0, height = HEIGHT.row, id = "loading" } = {}) {
  if (!rows) return v_flex().id(id).w_full().py(SPACE.xl).items_center().accessibility_label("Loading").child(spinner(ICON.lg, palette(t).icon));
  const widths = ["62%", "44%", "70%", "52%"];
  return v_flex().id(id).w_full().gap(SPACE.hair).accessibility_label("Loading")
    .children(Array.from({ length: rows }, (_, n) => h_flex().h(height).w_full().flex_none().items_center().gap(SPACE.sm).px(SPACE.sm)
      .child(div().size(14).flex_none().rounded(RADIUS.full).bg(t.hover)).child(div().h(8).w(widths[n % widths.length]).rounded(RADIUS.full).bg(t.hover))));
}

/** Read, and there is nothing. opts: { art (an element: a face), icon, title, body, actions }. */
export function emptyState(t, { art, icon, title, body, actions = [], id = "empty" }) {
  return v_flex().id(id).w_full().min_w(0).py(SPACE.xl).px(SPACE.lg).gap(SPACE.sm).items_center()
    .when(Boolean(art), (x) => x.child(art))
    .when(!art && Boolean(icon), (x) => x.child(ic(icon, 24, palette(t).icon)))
    .when(Boolean(title), (x) => x.child(div().max_w_full().min_w(0).text_center().text_size(TEXT.lg).font_semibold().child(title)))
    .when(Boolean(body), (x) => x.child(div().max_w(420).min_w(0).text_center().text_size(TEXT.sm).text_color(palette(t).sub).child(body)))
    .when(actions.length > 0, (x) => x.child(h_flex().flex_wrap().justify_center().gap(SPACE.sm).pt(SPACE.xs).children(actions)));
}

/** It couldn't be read: why, and a way to try again. */
export function errorState(id, t, message, retry) {
  return v_flex().id(id).w_full().min_w(0).py(SPACE.xl).px(SPACE.lg).gap(SPACE.sm).items_center()
    .child(div().max_w(420).min_w(0).text_center().text_size(TEXT.sm).text_color(palette(t).danger).child(message))
    .when(Boolean(retry), (x) => x.child(button(`${id}-retry`, "Try again", t, retry, { icon: "refresh-cw" })));
}

/** An error over content that stays: one line or more, with Retry and a way to put it away. */
export function errorBanner(id, t, message, { retry, dismiss } = {}) {
  const ink = palette(t).danger;
  return h_flex().id(id).w_full().min_w(0).flex_none().px(SPACE.sm).py(SPACE.xs).gap(SPACE.sm).items_center().rounded(RADIUS.md).border_1().border_color(palette(t).dangerLine)
    .child(div().flex_1().min_w(0).text_size(TEXT.sm).text_color(ink).child(message))
    .when(Boolean(retry), (x) => x.child(button(`${id}-retry`, "Retry", t, retry, { size: "sm" })))
    .when(Boolean(dismiss), (x) => x.child(iconButton(`${id}-close`, "x", "Dismiss", t, dismiss)));
}

// ---- toast ----

export const TOAST_MS = 6000;
let toasts = 0;
/** What a view keeps for its toast; one shows at a time, the newest. */
export const toastState = () => ({ id: `toast${++toasts}`, now: null, n: 0 });
function endToast(state, cx) {
  const shown = state.now;
  state.now = null;
  shown?.onGone?.(cx);
}
/**
 * Says what was just done, with Undo when `undo(cx)` is given. It goes by itself after `ms`, later if
 * the pointer is on it. `onGone(cx)` runs when it goes without Undo (time, the ×, a newer toast):
 * commit a delayed delete there.
 */
export function showToast(state, cx, { text, undo, ms = TOAST_MS, onGone }) {
  endToast(state, cx);
  const n = ++state.n;
  state.now = { n, text, undo, onGone, held: false };
  const wait = (cx) => cx.timer.after(ms, (cx) => {
    if (state.now?.n !== n) return;
    if (state.now.held) return wait(cx);
    endToast(state, cx);
    cx.notify();
  });
  wait(cx);
  cx.notify();
}
export function closeToast(state, cx) { endToast(state, cx); cx.notify(); }
/** Runs the shown toast's undo, once. */
export function undoToast(state, cx) {
  const shown = state.now;
  state.now = null;
  shown?.undo?.(cx);
  cx.notify();
}
/**
 * The toast, a row of its own at the foot of a column: `.children(toastRow(t, state))`. Empty without
 * one. It is not laid over anything: a toast on top of a focused control would hide its ring.
 */
export function toastRow(t, state) {
  const x = state.now, id = state.id ?? "toast";
  if (!x) return [];
  return [h_flex().w_full().min_w(0).flex_none().px(SPACE.md).py(SPACE.xs).justify_center()
    .child(h_flex().id(`${id}-${x.n}`).max_w(420).min_w(0).h(36).pl(SPACE.md).pr(SPACE.xs).gap(SPACE.sm).items_center()
      .rounded(RADIUS.md).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground).role("status").accessibility_label(x.text)
      .on_hover((inside) => { x.held = inside; })
      .child(cut(div()).text_size(TEXT.sm).child(x.text))
      .when(Boolean(x.undo), (el) => el.child(button(`${id}-undo`, "Undo", t, (cx) => undoToast(state, cx), { size: "sm" })))
      .child(iconButton(`${id}-close`, "x", "Dismiss", t, (cx) => closeToast(state, cx))))];
}

// ---- dialog ----

/** A form field: its caption over the control (the control keeps its own `label` for a screen reader). */
export const field = (t, label, ...controls) => v_flex().w_full().min_w(0).flex_none().gap(SPACE.xs)
  .child(div().text_size(TEXT.xs).font_semibold().text_color(palette(t).sub).child(label))
  .children(controls);

/**
 * What a view keeps for its dialog: where the panes are scrolled, and the two ends Tab turns around at.
 * Make it in init(). The dialog takes the keyboard when it opens: on `focus` (a field's state) or on
 * nothing in particular ("frame": on the frame itself, whose `onKey` then hears it); `focus: false` for
 * a frame that is not an overlay.
 */
export function dialogState(cx, { focus } = {}) {
  bindKeys(cx);
  const state = { scroll: ScrollHandle.new(), aside: ScrollHandle.new(), start: cx.focus_handle(), end: cx.focus_handle(), self: cx.focus_handle(), fixed: fixedRegion() };
  if (focus !== false) cx.timer.after(50, (cx) => { (focus === "frame" ? state.self : focus ?? state.start).focus(); if (focus === "frame") cx.notify(); });
  return state;
}

/** Tab inside a dialog. It goes round: `forward` turns at the end, back turns at the start. */
function turn(state, forward, cx) {
  const [edge, other, step] = forward ? [state.end, state.start, "focus_next"] : [state.start, state.end, "focus_prev"];
  if (!edge.is_focused()) window[step]();
  if (edge.is_focused()) { other.focus(); window[step](); }
  cx.notify();
}

/**
 * A dialog: a head, a body that scrolls, and a foot that stays. opts: { title, detail, hero (an element
 * that is the head instead: a colored band with a face), tools (at the head's end), top (a row that
 * stays under the head: a search), body: [], aside: { width, children } (a second pane beside the
 * body, each scrolling), actions: [], lead (at the foot's start), hint, onClose(cx), fit (the overlay is
 * sized by its content, so the body takes its own height up to `fit` px), floor (with `fit`: and at least
 * this much, so what comes later doesn't move the dialog), onTab(cx) (Tab was pressed; the
 * focus moves after), state (`dialogState(cx)`), onEscape(cx) (what Esc does, when that is not closing) }.
 * In a short window the body gives up height and the head and foot stay. Each of `body` and of the
 * aside's `children` is one control row, or a list of rows that sit together (`inView`) — not a `stack`. The foot wraps when it is narrow. `title` always
 * names the dialog for a screen reader.
 */
export function dialogFrame(id, t, { state, title, detail, hero, tools = [], top, body = [], aside, actions = [], lead, hint, onClose, onEscape = onClose, fit, floor, onTab, onKey }) {
  if (!state) throw new Error(`dialogFrame "${id}" needs state: dialogState(cx), made in init()`);
  const p = palette(t);
  const pane = (name, scroll, children) => v_flex().id(`${id}-${name}`).min_w(0).min_h(0).px(SPACE.lg).track_scroll(scroll).children(inView(`${id}-${name}`, scroll, children, { gap: SPACE.md, pad: SPACE.sm }));
  // The parts that don't scroll, noted as they are drawn.
  const fixed = state.fixed;
  fixed.drawn = [];
  const still = (name, el) => { fixed.drawn.push(name); return holds(el.id(`${id}-${name}~${fixed.n}`), fixed, 0, (size) => { fixed.tall[name] = tallness(size); }); };
  // Under a max_h only the plain variant scrolls; a pane that fills its overlay gets the scrollbar.
  const scrolls = (el) => (fit ? el.overflow_y_scroll() : el.overflow_y_scrollbar());
  // Takes what is left: its own height up to `fit`, or all of it.
  const rest = (el) => (fit ? el.flex_shrink_1().max_h(fit).when(Boolean(floor), (x) => x.min_h(Math.min(floor, fit))) : el.flex_1());
  const content = scrolls(pane("body", state.scroll, body));
  let panes;
  if (aside) panes = rest(h_flex().w_full().min_h(0).items_stretch()).child(content.flex_1())
    .child(scrolls(pane("aside", state.aside, aside.children)).w(aside.width).flex_none().border_l(1).border_color(t.border));
  else panes = rest(content.w_full());
  const close = (kind) => iconButton(`${id}-close`, "x", "Close", t, onClose, { kind });
  const head = hero
    // Over a band of any color, the close button brings its own ground.
    ? v_flex().relative().w_full().flex_none().child(hero).when(Boolean(onClose), (x) => x.child(div().absolute().top(SPACE.sm).right(SPACE.sm).child(close("secondary"))))
    : h_flex().w_full().flex_none().items_start().gap(SPACE.sm).pl(SPACE.lg).pr(SPACE.sm).pt(SPACE.md).pb(SPACE.xs)
      .child(v_flex().flex_1().min_w(0).gap(SPACE.xs)
        .child(div().min_w(0).text_size(TEXT.lg).font_semibold().child(title))
        .when(Boolean(detail), (x) => x.child(div().min_w(0).text_size(TEXT.sm).text_color(p.sub).child(detail))))
      .when(tools.length > 0, (x) => x.child(h_flex().flex_none().gap(SPACE.sm).children(tools)))
      .when(Boolean(onClose), (x) => x.child(close("ghost")));
  const headed = still("head", head);
  const under = top ? still("top", h_flex().w_full().flex_none().flex_wrap().items_center().gap(SPACE.sm).px(SPACE.lg).py(SPACE.sm).children(many(top))) : null;
  const foot = actions.length > 0 || lead ? still("foot", h_flex().w_full().flex_none().flex_wrap().items_center().justify_end().gap(SPACE.sm).px(SPACE.lg).py(SPACE.md).border_t(1).border_color(t.border)
    .when(Boolean(lead), (f) => f.child(lead))
    // The hint takes a line of its own once there is no room beside the buttons.
    .when(Boolean(hint), (f) => f.child(div().flex_1().min_w(140).text_size(TEXT.sm).text_color(p.sub).child(hint)))
    .when(!hint && Boolean(lead), (f) => f.child(div().flex_1()))
    // The actions move to a line of their own together, not one by one.
    .when(actions.length > 0, (f) => f.child(h_flex().flex_wrap().max_w_full().justify_end().gap(SPACE.sm).children(actions)))) : null;
  // A stop at each end, of no size. A field that moves the focus itself can land on one.
  const fence = (name, handle) => div().id(`${id}-${name}`).h(0).w(0).flex_none().track_focus(handle).tab_index(0)
    .on_key_up((e, cx) => { if (e.key === "tab") turn(state, !e.modifiers?.shift, cx); });
  // Never taller than what the overlay gives: a short window takes it from the body.
  return v_flex().id(`${id}~${fixed.n}`).w_full().min_h(0).max_h_full().when(!fit, (x) => x.h_full()).bg(t.surface).text_color(t.foreground).text_size(TEXT.md).role("dialog").accessibility_label(title)
    .key_context("BotsDialog").on_action(TAB, (_e, cx) => { onTab?.(cx); turn(state, true, cx); }).on_action(BACK, (_e, cx) => { onTab?.(cx); turn(state, false, cx); }).on_action(CLOSE, (_e, cx) => onEscape?.(cx))
    .on_size_change((size) => { fixed.frame = tallness(size); })
    // A press on blank room leaves the keyboard here, inside the context Escape is bound in.
    .track_focus(state.self).when(Boolean(onKey), (x) => x.on_key_down(onKey))
    .child(fence("first", state.start))
    .child(headed)
    .when(Boolean(under), (x) => x.child(under))
    .child(panes)
    .when(Boolean(foot), (x) => x.child(foot))
    .child(fence("last", state.end));
}

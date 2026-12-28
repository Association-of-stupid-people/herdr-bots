// A stand-in for "gpui-kit" and "gpui-base": every method chains, event handlers are kept and can be
// fired, and every method call counts into renderOps(), so tests can measure what a render costs.

let ops = 0;
export const renderOps = () => ops;
export const resetOps = () => { ops = 0; };

const isElement = (x) => Boolean(x?.$tag);

function element(tag, ...args) {
  const el = { $tag: tag, $args: args, $kids: [], $calls: [], $on: {}, $styles: {} };
  const proxy = new Proxy(el, {
    get(target, name) {
      if (typeof name === "symbol" || name in target || name === "then") return target[name];
      return (...a) => {
        ops++;
        target.$calls.push([name, a]);
        if (name === "child") add(target, a[0]);
        else if (name === "children") for (const c of a[0]) add(target, c);
        else if (name === "trigger" || name === "content") add(target, typeof a[0] === "function" ? a[0]() : a[0]);
        else if (name === "when") { if (a[0]) return must(a[1](proxy), "when"); }
        else if (name === "map") return must(a[0](proxy), "map");
        // What a state looks like is kept, so a test can read its colors.
        else if (name === "hover" || name === "active" || name === "focus") { if (typeof a[0] === "function") a[0](target.$styles[name] = element("style")); }
        // An action or a mouse button is also kept under its name: "on_action:tab", "on_mouse_down:right".
        else if (name.startsWith("on_")) { target.$on[name] = a.at(-1); if (typeof a[0] === "string") target.$on[`${name}:${a[0]}`] = a.at(-1); }
        return proxy;
      };
    },
  });
  return proxy;
}
function add(el, child) {
  if (child === undefined || child === null || Number.isNaN(child)) throw new Error(`${el.$tag}: child is ${child}`);
  // gpui takes one element here; a list goes to .children().
  if (Array.isArray(child)) throw new Error(`${el.$tag}: child is an array`);
  el.$kids.push(child);
}
function must(result, from) {
  if (!isElement(result)) throw new Error(`.${from}() callback returned ${result}, not an element`);
  return result;
}

/** Every element of a drawn tree, the root first. */
export function walk(el, out = []) {
  if (isElement(el)) { out.push(el); for (const c of el.$kids) walk(c, out); }
  return out;
}
/** Everything written in a tree, in order. */
export const texts = (el) => walk(el).flatMap((e) => [...(e.$tag === "markdown" ? [e.$args[1]] : []), ...e.$kids.filter((c) => !isElement(c)).map(String)]);
/** The element given .id(id). */
export const byId = (el, id) => walk(el).find((e) => e.$calls.some(([n, a]) => n === "id" && a[0] === id));
// As the host does: the context a handler is given is good only while the handler runs. (What it
// spawns gets the context itself, as a task's does.)
const EXPIRES = new Set(["notify", "spawn", "timer", "stop_propagation", "focus_handle", "write_to_clipboard", "bind_keys"]);
export function during(args, run) {
  let live = true;
  const given = args.map((a) => (a?.spawn && a?.notify ? new Proxy(a, { get: (cx, key) => {
    if (!live && EXPIRES.has(key)) {
      const e = new Error("cx is no longer valid: it was captured during an earlier call and used later.");
      cx.failures.push(e); // caught or not, the test can see it
      console.error(e.stack);
      throw e;
    }
    return cx[key];
  }, set: (cx, key, value) => { cx[key] = value; return true; } }) : a));
  try { return run(...given); } finally { live = false; }
}
/** Calls a recorded handler: fire(el, "on_click", event, cx). */
export function fire(el, name, ...args) {
  if (!el?.$on[name]) throw new Error(`no ${name} handler on ${el?.$tag}`);
  return during(args, el.$on[name]);
}

export const div = () => element("div");
export const h_flex = () => element("h_flex");
export const v_flex = () => element("v_flex");
export const svg = (path) => element("svg", path);
export const image = (path) => element("image", path);
export const Input = { new: (state) => element("input", state) };
export const Textarea = { new: (state) => element("textarea", state) };
export const HoverCard = { new: (id) => element("hovercard", id) };
// Base components are named by their id, so byId finds them as it finds a div given one.
const component = (tag) => ({ new: (id) => { const el = element(tag, id); el.$calls.push(["id", [id]]); return el; } });
export const Button = component("button");
export const Popover = component("popover");
// A Popup is made of its id and the element it hangs from; its content is a slot.
export const Popup = { new: (id, trigger) => { const el = element("popup", id); el.$calls.push(["id", [id]]); el.$kids.push(trigger); return el; } };
export const TextView = { markdown: (id, text) => element("markdown", id, text) };

function state(kind, options = {}) {
  const on = {};
  let value = options.value ?? "";
  return {
    $kind: kind, $options: options, focused: false,
    value: () => value,
    set_value: (v) => { value = String(v); },
    // The app keeps one handler an event: a second replaces the first, and what the first did is lost.
    on: (event, fn) => {
      if (on[event] && on[event] !== fn) throw new Error(`a second on("${event}") on this ${kind} replaces the first handler`);
      on[event] = fn;
    },
    focus() { this.focused = true; },
    set_auto_grow() {},
    set_selected_range() {},
    selected_range: () => ({ start: value.length, end: value.length }), // the caret at the end, where typing leaves it
    /** What a person does: fire("change" | "submit" | "blur" | ..., event, cx). */
    fire: (event, ...args) => (on[event] ? during(args, on[event]) : undefined),
  };
}
export const InputState = { new: (options) => state("input", options) };
export const TextareaState = { new: (options) => state("textarea", options) };
// The host's window global: a plain screen. A test that needs another size sets its own.
globalThis.window ??= { viewport_size: () => ({ width: 1280, height: 800 }), focus_next() {}, focus_prev() {} };
// Where the area is (`y`, `view`, `content`, all zero before the first frame) is what a test says it is.
// A released handle throws, as the app's does.
const held = (handle) => { if (handle.released) throw new Error("scroll handle has been released"); return handle; };
export const ScrollHandle = { new: () => ({ scrolled: [], y: 0, view: 0, content: 0, released: false,
  offset() { return { x: 0, y: held(this).y }; }, viewport_size() { return { width: 600, height: held(this).view }; }, content_size() { return { width: 600, height: held(this).content }; },
  release() { this.released = true; return true; },
  scroll_to_item(i) { held(this).scrolled.push(i); }, scroll_to_bottom() { held(this).scrolled.push("bottom"); } }) };

export class View {}
// The window's size, which gpui gives every script (a test may set another).
globalThis.window ??= { viewport_size: () => ({ width: 1200, height: 900 }) };

/** A view context. Timers run only when a test says so; spawned work starts at once. */
const BOUND = [];
export function createContext() {
  const cx = {
    notified: 0, stopped: 0, clipboard: null, spawned: [], failures: [], timers: [],
    notify() { cx.notified++; },
    spawn(fn) {
      const p = Promise.resolve().then(() => fn(cx)).catch((e) => { cx.failures.push(e); });
      cx.spawned.push(p);
      return p;
    },
    timer: {
      after: (ms, fn) => { cx.timers.push({ ms, fn, every: false }); },
      every: (ms, fn) => { cx.timers.push({ ms, fn, every: true }); },
    },
    /** Runs the timers set for `ms` (all when left out) once; one-shot ones are then gone. */
    tick(ms) {
      const due = cx.timers.filter((t) => ms === undefined || t.ms === ms);
      cx.timers = cx.timers.filter((t) => t.every || !due.includes(t));
      for (const t of due) during([cx], t.fn); // its context too is good only while it runs
    },
    sleep: () => Promise.resolve(), // the host's pause (a test may hold it: a script cut there)
    stop_propagation() { cx.stopped++; },
    focus_handle: () => ({ focused: false, focus() { this.focused = true; }, is_focused() { return this.focused; }, release: () => true }),
    write_to_clipboard(text) { cx.clipboard = text; },
    bound: BOUND, // bindings are the app's, not one context's
    bind_keys(bindings) { cx.bound.push(...bindings); return bindings.length; },
  };
  return cx;
}

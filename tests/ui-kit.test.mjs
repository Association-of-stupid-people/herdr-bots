// The design system's logic: keys, states, what a control does when it can't be pressed, the time formats.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod, walk, byId, fire, texts, createContext, div, v_flex } from "./support/harness.mjs";

const K = await mod("bots/kit.js");
const T = await mod("bots/time.js");
const U = await mod("bots/ui.js");

// theme() as Herdr 0.1.23 answers it, light and dark.
const LIGHT = { accent: "#1f62d0", accent_foreground: "#ffffff", ansi1: "#c62a2a", ansi3: "#8f5d00", background: "#ffffff", border: "#00000017", dim: "#7f7f81",
  done: "#2f6fe4", foreground: "#1b1b1e", hover: "#0000000c", input: "#00000026", muted: "#69696b", popover: "#ffffff", raised: "#f6f6f6", selected: "#00000012",
  solid: "#1b1b1e", solid_foreground: "#ffffff", surface: "#ffffff", working: "#9a6700" };
const DARK = { accent: "#96b2d7", accent_foreground: "#17191d", ansi1: "#dc8c95", ansi3: "#d8be87", background: "#17191d", border: "#ffffff18", dim: "#696a6d",
  done: "#76a8ff", foreground: "#eeeeef", hover: "#ffffff0e", input: "#ffffff24", muted: "#98999b", popover: "#25272b", raised: "#2c2e31", selected: "#ffffff17",
  solid: "#eeeeef", solid_foreground: "#111215", surface: "#17191d", working: "#e5c07b" };
const t = LIGHT;
const calls = (el, name) => el.$calls.filter(([n]) => n === name).map(([, a]) => a);
const called = (el, name) => calls(el, name).length > 0;
// A control wears its ring when its focus style declares something: the style itself is always there.
const marked = (el) => (el.$styles.focus?.$calls.length ?? 0) > 0;

// ---- tokens ----

test("spacing keeps the 4 px grid and there are four text sizes", () => {
  const { hair, ...grid } = K.SPACE;
  assert.equal(hair, 2);
  assert.ok(Object.values(grid).every((n) => n % 4 === 0));
  assert.equal(Object.keys(K.TEXT).length, 4);
  assert.ok(Object.values(K.HEIGHT).every((n) => n % 4 === 0));
});

test("inks and tones come from the theme", () => {
  const tones = K.tones(DARK);
  // An ink that already reads is the theme's own.
  assert.deepEqual([tones.ink, tones.warn], [DARK.foreground, DARK.ansi3]);
  assert.equal(K.tones({ ...DARK, done: undefined, ansi2: "#00ff00" }).ok, "#00ff00");
});

// ---- controls ----

const controls = {
  button: (act, o) => K.button("c", "Save", t, act, o),
  iconButton: (act, o) => K.iconButton("c", "search", "Search", t, act, o),
  toggle: (act, o) => K.toggle("c", false, "Active", t, act, o),
};

test("a control at rest takes a press and reacts to the pointer and the keyboard", () => {
  for (const [name, make] of Object.entries(controls)) {
    const el = byId(make(() => {}), "c");
    for (const state of ["on_click", "hover", "active", "focus", "cursor_pointer"]) assert.ok(called(el, state), `${name} ${state}`);
    assert.ok(called(el, "accessibility_label"), `${name} label`);
  }
});

test("a disabled or loading control takes no press; only the disabled one dims", () => {
  for (const [name, make] of Object.entries(controls)) {
    for (const state of ["disabled", "loading"]) {
      const el = byId(make(() => assert.fail("pressed"), { [state]: true }), "c");
      assert.ok(!el.$on.on_click, `${name} ${state} has no handler`);
      assert.deepEqual(calls(el, "disabled"), [[true]]);
      assert.equal(called(el, "opacity"), state === "disabled", `${name} ${state} dim`);
    }
  }
});

test("an icon button says what it does, in its tooltip and to a screen reader", () => {
  const el = byId(K.iconButton("c", "trash", "Delete chat", t, () => {}), "c");
  assert.deepEqual(calls(el, "accessibility_label"), [["Delete chat"]]);
  assert.deepEqual(calls(el, "tooltip"), [["Delete chat"]]);
});

test("a switch says its state and asks for the other one", () => {
  const asked = [];
  for (const on of [false, true]) {
    const el = byId(K.toggle("sw", on, "Active", t, (next) => asked.push(next)), "sw");
    assert.deepEqual(calls(el, "role"), [["switch"]]);
    assert.deepEqual(calls(el, "accessibility_label"), [[`Active, ${on ? "on" : "off"}`]]);
    fire(el, "on_click", {}, createContext());
  }
  assert.deepEqual(asked, [true, false]);
});

// ---- segmented choice ----

const OPTS = [["", "Default"], ["opus", "Opus"], ["sonnet", "Sonnet"]];

test("arrows step through a segmented choice and stop at its ends", () => {
  assert.equal(K.stepKey(OPTS, "", "right"), "opus");
  assert.equal(K.stepKey(OPTS, undefined, "down"), "opus");
  assert.equal(K.stepKey(OPTS, "sonnet", "left"), "opus");
  assert.equal(K.stepKey(OPTS, "opus", "up"), "");
  assert.equal(K.stepKey(OPTS, "sonnet", "right"), null);
  assert.equal(K.stepKey(OPTS, "", "left"), null);
  assert.equal(K.stepKey(OPTS, "", "enter"), null);
});

test("a segmented choice is one Tab stop that moves the choice with arrows", () => {
  const picked = [], cx = createContext();
  const group = K.segmented("seg", OPTS, "opus", t, (key) => picked.push(key));
  assert.deepEqual(calls(group, "tab_index"), [[0]]);
  // A segment can't hold the keyboard: a Button could, unmarked, and Enter would pick it.
  for (const id of ["seg-0", "seg-1", "seg-2"]) assert.equal(byId(group, id).$tag, "h_flex");
  fire(group, "on_key_down", { key: "right" }, cx);
  fire(group, "on_key_down", { key: "a" }, cx);
  fire(byId(group, "seg-0"), "on_click", {}, cx);
  assert.deepEqual(picked, ["sonnet", ""]);
  assert.equal(cx.stopped, 2); // the arrow and the press stay in the group
  const off = K.segmented("seg", OPTS, "opus", t, () => assert.fail("picked"), { disabled: true });
  assert.ok(!off.$on.on_key_down && !byId(off, "seg-0").$on.on_click && !called(off, "tab_index"));
});

// ---- menu ----

const ITEMS = [{ header: "Scout" }, { key: "a", label: "Rename" }, { key: "b", label: "Pause", disabled: true }, { separator: true },
  { key: "c", label: "New chat", hint: "Same memory" }, { key: "d", label: "Delete", danger: true }];

test("menu keys go round and pass over headings, rules and greyed items", () => {
  const at = (from, key) => K.menuKey(ITEMS, from, key).at;
  assert.deepEqual([at(-1, "down"), at(1, "down"), at(4, "down"), at(5, "down")], [1, 4, 5, 1]);
  assert.deepEqual([at(-1, "up"), at(4, "up"), at(1, "up")], [5, 1, 5]);
  assert.deepEqual([at(4, "home"), at(1, "end")], [1, 5]);
  assert.equal(K.menuKey(ITEMS, 4, "enter").pick, ITEMS[4]);
  assert.equal(K.menuKey(ITEMS, 4, "space").pick, ITEMS[4]);
  assert.equal(K.menuKey(ITEMS, -1, "enter").pick, undefined);
  assert.equal(K.menuKey(ITEMS, 2, "enter").pick, undefined);
  assert.ok(K.menuKey(ITEMS, 1, "escape").close && K.menuKey(ITEMS, 1, "tab").close);
  assert.equal(K.menuKey(ITEMS, 1, "x"), null);
  assert.equal(K.menuKey([{ header: "Empty" }], -1, "down").at, -1);
});

// A menu's list as laid out in full: its rows and the padding.
const shown = (menu, items) => { const h = K.menuHeight(items, Infinity) - 2; Object.assign(menu.scroll, { view: h, content: h, y: 0 }); };

test("a menu picks with the keyboard or the pointer, and its height is known before it is drawn", () => {
  const cx = createContext(), menu = K.menuState(cx), picked = [];
  let closed = 0;
  const draw = () => K.menuList("m", ITEMS, t, { menu, onPick: (x) => picked.push(x.key), onClose: () => closed++ });
  fire(draw(), "on_key_down", { key: "down" }, cx);
  assert.equal(menu.at, 1);
  shown(menu, ITEMS);
  fire(draw(), "on_key_down", { key: "enter" }, cx);
  fire(byId(draw(), "m-6"), "on_click", {}, cx);
  assert.ok(!byId(draw(), "m-2").$on.on_click);
  fire(draw(), "on_key_down", { key: "escape" }, cx);
  assert.deepEqual([picked, closed], [["a", "d"], 1]);
  // two rules of 9 (one of them before Delete), heading 24, three rows of 28, one with a hint 44, padding 4 + 4 and the border.
  assert.equal(K.menuHeight(ITEMS), 2 * 9 + 24 + 3 * 28 + 44 + 10);
});

test("a dropdown shows the choice, and its menu only while open", () => {
  const cx = createContext(), menu = K.menuState(cx), picked = [];
  const draw = () => K.dropdown("d", OPTS, "opus", t, (key) => picked.push(key), { menu, label: "Model" });
  assert.ok(texts(draw()).includes("Opus"));
  assert.ok(!byId(draw(), "d-popover-menu") && !texts(draw()).includes("Sonnet"));
  menu.open = true;
  const el = draw();
  assert.ok(texts(el).includes("Sonnet"));
  const rows = walk(el).filter((x) => x.$calls.some(([n, a]) => n === "role" && a[0] === "menu_item"));
  assert.equal(rows.length, 3);
  fire(rows[2], "on_click", {}, cx);
  assert.deepEqual(picked, ["sonnet"]);
  assert.equal(menu.open, false);
});

// ---- rows ----

test("a row presses, opens its menu, and its own buttons don't press it", () => {
  const cx = createContext(), did = [];
  const row = K.listRow("r", t, { title: "Fix it", sub: "Replying", meta: "5m", onPress: () => did.push("row"), onMenu: () => did.push("menu"),
    trailing: [K.iconButton("r-done", "check", "Done", t, () => did.push("done"))] });
  assert.deepEqual(calls(row, "accessibility_label"), [["Fix it, Replying"]]);
  fire(row, "on_click", {}, cx);
  fire(row, "on_mouse_down:right", {}, cx);
  fire(byId(row, "r-done"), "on_click", {}, cx);
  fire(byId(row, "r-trailing"), "on_click", {}, cx);
  assert.deepEqual(did, ["row", "menu", "done"]);
  assert.equal(cx.stopped, 2); // the button keeps its press, and so does the slot around it
  const off = K.listRow("r", t, { title: "Fix it", disabled: true, onPress: () => {}, onMenu: () => {} });
  assert.ok(!off.$on.on_click && !off.$on.on_mouse_down);
});

test("a slot takes one element or several", () => {
  const two = () => [div().child("one"), div().child("two")];
  for (const el of [K.listRow("r", t, { title: "T", leading: two(), trailing: two() }),
    K.sectionHeader("s", "Items", t, { action: two() })]) assert.deepEqual(texts(el).filter((x) => x === "one" || x === "two").length >= 2, true);
});

test("no truncated text sets a line height: gpui then leaves the first rows of a list blank", () => {
  const cx = createContext(), menu = K.menuState(cx);
  const drawn = [K.listRow("r", t, { title: "T", sub: "S", meta: "5m", strong: true }), K.button("b", "Save", t, () => {}),
    K.sectionHeader("s", "Items", t, { note: "3 new", count: 2, onToggle: () => {} }), K.menuList("m", ITEMS, t, { menu }),
    K.dialogFrame("f", t, { state: K.dialogState(createContext()), title: "New", detail: "What it is", body: [], actions: [], hint: "Pick one", onClose: () => {} })];
  for (const el of drawn.flatMap((x) => walk(x))) assert.ok(!(called(el, "truncate") && called(el, "line_height")), el.$tag);
});

// ---- loading, empty, error ----

test("a list is loading, empty, in error, ready, or stale", () => {
  assert.equal(K.stateOf(null), "loading");
  assert.equal(K.stateOf(undefined, "no"), "error");
  assert.equal(K.stateOf([]), "empty");
  assert.equal(K.stateOf([], "no"), "error");
  assert.equal(K.stateOf([1]), "ready");
  assert.equal(K.stateOf([1], "no"), "stale");
});

test("an error offers a retry", () => {
  let tried = 0;
  const el = K.errorState("e", t, "Couldn't read it.", () => tried++);
  assert.ok(texts(el).includes("Couldn't read it."));
  fire(walk(el).find((x) => x.$on.on_click), "on_click", {}, createContext());
  assert.equal(tried, 1);
});

// ---- toast ----

test("a toast goes by itself, a newer one outlives the older timer, and undo runs once", () => {
  const cx = createContext(), state = K.toastState();
  assert.deepEqual(K.toastRow(t, state), []);
  let undone = 0;
  K.showToast(state, cx, { text: "Deleted A", undo: () => undone++ });
  K.showToast(state, cx, { text: "Deleted B", undo: () => undone++, ms: 100 });
  assert.equal(cx.timers[0].ms, K.TOAST_MS);
  cx.tick(K.TOAST_MS); // the first one's timer
  assert.equal(state.now.text, "Deleted B");
  const [layer] = K.toastRow(t, state);
  assert.ok(texts(layer).includes("Deleted B"));
  const undo = byId(layer, `${state.id}-undo`);
  fire(undo, "on_click", {}, cx);
  fire(undo, "on_click", {}, cx);
  assert.equal(undone, 1);
  assert.equal(state.now, null);
  K.showToast(state, cx, { text: "Saved", ms: 100 });
  assert.ok(!byId(K.toastRow(t, state)[0], `${state.id}-undo`));
  cx.tick(100);
  assert.equal(state.now, null);
});

// ---- time ----

const at = (...a) => new Date(2026, ...a).getTime();
const NOW = at(10, 24, 17, 46);

test("one formatter writes every kind of time", () => {
  assert.deepEqual([0, 59, 60, 3599, 3600, 86399, 86400, 12 * 86400].map((s) => T.ago(NOW - s * 1000, NOW)),
    ["now", "now", "1m", "59m", "1h", "23h", "1d", "12d"]);
  assert.deepEqual([0, 42000, 125000].map(T.span), ["1s", "42s", "2m 5s"]);
  assert.deepEqual([at(0, 1, 0, 5), at(0, 1, 12, 0), NOW].map(T.time), ["12:05 AM", "12:00 PM", "5:46 PM"]);
  assert.equal(T.clock(NOW), "17:46");
  assert.equal(T.dayTime(NOW), "Nov 24, 5:46 PM");
  assert.deepEqual([NOW, NOW - 86400000, at(9, 29, 8, 0)].map((ms) => T.dayName(ms, NOW)), ["Today", "Yesterday", "Oct 29"]);
  assert.deepEqual([NOW, NOW - 86400000, at(9, 29, 8, 0)].map((ms) => T.past(ms, NOW)), ["5:46 PM", "yesterday 5:46 PM", "Oct 29"]);
  assert.deepEqual([at(10, 24, 18, 0), at(10, 26, 9, 0), at(11, 1, 9, 0)].map((ms) => T.upcoming(ms, NOW)),
    ["6:00 PM", "Thu 9:00 AM", "Dec 1, 9:00 AM"]);
  // Just under six days away is a weekday; six days or more is a date.
  assert.deepEqual([T.upcoming(NOW + 6 * 86400000 - 60000, NOW), T.upcoming(NOW + 6 * 86400000, NOW)].map((s) => s.split(" ")[0]), ["Mon", "Nov"]);
});

test("the names the views already use still write the same", async () => {
  assert.deepEqual([U.ago, U.span, U.clock, U.dayTime, U.hhmm, U.two], [T.ago, T.span, T.clock, T.dayTime, T.time, T.two]);
});

// ---- what review 2c asked for ----

const THEMES = [["light", LIGHT], ["dark", DARK]];
const grounds = (th) => {
  const flat = [th.background, th.surface, th.popover, th.raised].map((c) => K.over(c, th.background));
  return { flat, picked: flat.map((g) => K.over(th.selected, g)), hovered: flat.map((g) => K.over(th.hover, g)) };
};
const win = { next: 0, prev: 0, height: 600, focus_next() { this.next++; }, focus_prev() { this.prev++; }, viewport_size() { return { width: 800, height: this.height }; } };
globalThis.window = win;
const bg = (style) => style.$calls.find(([n]) => n === "bg")?.[1][0];
const inside = (el, tag) => walk(el).some((e) => e.$tag === tag);
const everything = () => {
  const cx = createContext(), menu = K.menuState(cx);
  menu.open = true;
  return [K.button("b", "Đặng", t, () => {}), K.iconButton("i", "x", "Close", t, () => {}), K.toggle("s", true, "On", t, () => {}), K.checkbox("c", true, "Pick", t, () => {}),
    K.textField("f", { value: () => "Đặng" }, t, { disabled: true }), K.segmented("g", OPTS, "", t, () => {}), K.menuList("m", ITEMS, t, { menu }),
    K.dropdown("d", OPTS, "", t, () => {}, { menu }), K.listRow("r", t, { title: "Quỳnh", sub: "ngưỡng", meta: "5m" }), K.listRow("r1", t, { title: "Quỳnh", meta: "5m" }),
    K.sectionHeader("h", "Items", t, { note: "3 new", count: 1, open: true, onToggle: () => {} }), K.tab("tab", "Chat", t, { selected: true, onPress: () => {}, onClose: () => {} }),
    K.pill("p", "Latest", t, () => {}), K.stepRow("st", t, { text: "Read a file", icon: "file" }), K.message("msg", t, { name: "Scout", face: div(), children: [div().child("Chào")] }),
    K.composer("co", {}, t, { toolbar: [K.button("send", "Send", t, () => {})] }),
    K.dialogFrame("dlg", t, { state: K.dialogState(createContext()), title: "Đặng", detail: "ngưỡng", body: [], actions: [], hint: "Quỳnh", onClose: () => {} })];
};

test("F1: no kit text sits in a box that cuts its accents", () => {
  for (const el of everything().flatMap((x) => walk(x))) {
    for (const cuts of ["truncate", "overflow_hidden", "overflow_x_hidden", "line_height"]) assert.ok(!called(el, cuts), `${el.$tag} ${calls(el, "id")} ${cuts}`);
    if (called(el, "text_ellipsis")) assert.ok(called(el, "whitespace_nowrap"), "an ellipsis needs one line");
  }
  assert.ok(walk(K.button("b", "A long label", t, () => {})).some((e) => called(e, "text_ellipsis")));
});

test("F2: a dialog sized by its content scrolls too", () => {
  const body = (fit) => byId(K.dialogFrame("f", t, { state: K.dialogState(createContext()), title: "T", body: [div()], fit }), "f-body");
  assert.ok(called(body(120), "overflow_y_scroll") && !called(body(120), "overflow_y_scrollbar"));
  assert.deepEqual(calls(body(120), "max_h"), [[120]]);
  assert.ok(called(body(), "overflow_y_scrollbar"));
});

test("F3: a dialog's foot wraps, so no action leaves the window", () => {
  const foot = walk(K.dialogFrame("f", t, { state: K.dialogState(createContext()), title: "T", actions: [K.button("a", "A", t, () => {})], hint: "Pick one" })).find((e) => called(e, "border_t"));
  assert.ok(called(foot, "flex_wrap"));
});

test("F4: Tab shuts a menu, through a binding of its own", () => {
  const cx = createContext(), menu = K.menuState(cx);
  let closed = 0;
  const el = K.menuList("m", ITEMS, t, { menu, onClose: () => closed++ });
  assert.deepEqual(calls(el, "key_context"), [["BotsMenu"]]);
  fire(el, "on_action:bots-kit::tab", {}, cx);
  fire(el, "on_action:bots-kit::back", {}, cx);
  assert.equal(closed, 2);
});

test("F5: a long menu stops at a height, scrolls, and follows the highlight", () => {
  const cx = createContext(), menu = K.menuState(cx);
  const many = Array.from({ length: 30 }, (_, n) => ({ key: `k${n}`, label: `Option ${n}` }));
  const el = K.menuList("m", many, t, { menu });
  assert.deepEqual(calls(el, "max_h"), [[K.MENU_MAX]]);
  assert.ok(called(el, "overflow_y_scroll"));
  assert.deepEqual(calls(el, "track_scroll"), [[menu.scroll]]);
  fire(el, "on_key_down", { key: "end" }, cx);
  assert.deepEqual(menu.scroll.scrolled, [29]);
  assert.equal(K.menuHeight(many), K.MENU_MAX);
  assert.equal(K.menuHeight(many, 100), 100);
});

test("F6: a menu opens upward when told to, or when pressed near the window's foot", () => {
  const cx = createContext(), menu = K.menuState(cx);
  const anchor = (opts) => { menu.open = true; const at = calls(byId(K.dropdown("d", OPTS, "", t, () => {}, { menu, ...opts }), "d-popover"), "anchor")[0][0]; menu.open = false; return at; };
  const press = (y) => fire(byId(K.dropdown("d", OPTS, "", t, () => {}, { menu }), "d"), "on_mouse_down:left", { bounds: { x: 0, y, width: 80, height: 28 } }, cx);
  assert.equal(anchor(), "top_left");
  assert.equal(anchor({ anchor: "bottom_left" }), "bottom_left");
  press(560);
  assert.equal(anchor(), "bottom_left");
  press(100);
  assert.equal(anchor(), "top_left");
});

test("F7: the ring is for the keyboard: a pressed control goes without until Tab lands on it", () => {
  const cx = createContext(), draw = () => byId(K.button("ring-a", "A", t, () => {}), "ring-a");
  assert.ok(marked(draw()));
  fire(draw(), "on_mouse_down:left", {}, cx);
  assert.ok(cx.notified > 0 && !marked(draw()));
  // Tab itself is left to whoever moves the focus: the control only listens for it arriving.
  assert.ok(!called(draw(), "key_context"));
  fire(draw(), "on_key_up", { key: "a", modifiers: {} }, cx);
  assert.ok(!marked(draw()));
  fire(draw(), "on_key_up", { key: "tab", modifiers: {} }, cx);
  assert.ok(marked(draw()));
});

test("F7: a filled button's ring stands outside it, 3:1 or more against what is around", () => {
  for (const [name, th] of THEMES) for (const kind of ["primary", "destroy"]) {
    const el = byId(K.button(`o-${kind}`, "Save", th, () => {}, { kind }), `o-${kind}`);
    const ring = el.$styles.focus.$calls.find(([n]) => n === "border_color")[1][0];
    for (const g of grounds(th).flat) assert.ok(K.contrast(ring, g) >= 3, `${name} ${kind} ring ${ring} on ${g}`);
    assert.ok(called(el, "p") && walk(el).slice(1).some((x) => calls(x, "bg").length), "the fill is a box inside the ring");
  }
});

test("F8: text reads at 4.5:1 or better on every ground, in both of Herdr's themes", () => {
  for (const [name, th] of THEMES) {
    const { flat, picked, hovered } = grounds(th), tones = K.tones(th);
    for (const g of [...flat, ...picked, ...hovered]) for (const ink of ["ink", "sub", "faint", "danger", "warn"]) assert.ok(K.contrast(tones[ink], g) >= 4.5, `${name} ${ink} ${tones[ink]} on ${g}: ${K.contrast(tones[ink], g).toFixed(2)}`);
    for (const g of [...flat, ...picked]) assert.ok(K.contrast(tones.accent, g) >= 3, `${name} accent on ${g}`);
  }
});

test("F8: rest, pointer and press all look different", () => {
  for (const [name, th] of THEMES) for (const kind of ["secondary", "ghost", "danger"]) {
    const el = byId(K.button(`k-${kind}`, "Save", th, () => {}, { kind }), `k-${kind}`);
    const looks = [calls(el, "bg")[0][0], bg(el.$styles.hover), bg(el.$styles.active)].map((c) => K.over(c, th.background));
    assert.equal(new Set(looks).size, 3, `${name} ${kind}: ${looks}`);
  }
});

test("a filled button's hover and press change its ground, not its opacity", () => {
  // (A style of opacity has the whole view built again on every frame of a spinner.)
  for (const [name, th] of THEMES) for (const kind of ["primary", "destroy", "attention"]) {
    const el = byId(K.button(`k-${kind}`, "Send", th, () => {}, { kind }), `k-${kind}`);
    // At rest the halo's room is bare.
    const looks = [th.background, bg(el.$styles.hover), bg(el.$styles.active)].map((c) => K.over(c, th.background));
    for (const style of [el.$styles.hover, el.$styles.active]) assert.equal(calls(style, "opacity").length, 0, `${name} ${kind}`);
    assert.equal(new Set(looks).size, 3, `${name} ${kind}: ${looks}`);
  }
});

test("a shut menu mounts no popover, and a press on its control opens it", () => {
  // (A popover that is only mounted has the whole view built again on every frame of a spinner.)
  const cx = createContext(), menu = K.menuState(cx);
  let opened = 0;
  const draw = () => K.popMenu("pm", "Claude", t, { items: [{ key: "a", label: "A" }], menu, onPick: () => {}, onOpen: () => opened++ });
  const shut = draw();
  assert.equal(byId(shut, "pm-popover"), undefined);
  assert.equal(shut, byId(shut, "pm"), "the control alone");
  fire(shut, "on_click", {}, cx);
  assert.deepEqual([menu.open, opened], [true, 1]);
  assert.ok(byId(draw(), "pm-popover") && byId(draw(), "pm-menu"));
  assert.ok(!byId(draw(), "pm").$on.on_click, "open, the popover takes the press");
});

test("a menu shut from the keyboard hands it back to its control", () => {
  const cx = createContext(), menu = K.menuState(cx);
  const draw = () => K.popMenu("pm", "Claude", t, { items: [{ key: "a", label: "A" }], menu, onPick: () => {} });
  // (The popover that would give it back is gone with the list.)
  const tracked = () => calls(byId(draw(), "pm"), "track_focus")[0][0];
  assert.equal(tracked(), menu.trigger, "shut");
  menu.open = true;
  assert.equal(tracked(), menu.trigger, "open: the same handle, so it is one element to the host");
  for (const shut of [() => fire(byId(draw(), "pm-menu"), "on_key_down", { key: "escape" }, cx), () => fire(byId(draw(), "pm-popover"), "on_open_change", false, cx), () => fire(byId(draw(), "pm-menu-0"), "on_click", {}, cx)]) {
    menu.open = true; menu.trigger.focused = false; menu.focus.focused = true;
    shut();
    assert.deepEqual([menu.open, menu.trigger.focused], [false, true]);
    // The keyboard had gone elsewhere (a press into a field): it stays there.
    menu.open = true; menu.trigger.focused = false; menu.focus.focused = false;
    shut();
    assert.deepEqual([menu.open, menu.trigger.focused], [false, false]);
  }
});

test("F9: loading keeps the width: the spinner goes over the label, and into the switch's thumb", () => {
  const el = byId(K.button("l", "Save", t, () => {}, { loading: true }), "l");
  const hidden = walk(el).find((e) => calls(e, "opacity").some(([n]) => n === 0));
  assert.ok(hidden && texts(hidden).includes("Save"), "the label keeps its room");
  assert.ok(walk(el).some((e) => called(e, "absolute") && inside(e, "svg")));
  const sw = K.toggle("w", false, "Active", t, () => {}, { loading: true });
  assert.deepEqual([sw.$tag, calls(sw, "id")], ["button", [["w"]]]);
  assert.ok(inside(sw, "svg") && !byId(sw, "w-thumb"));
});

test("F10: a kit control inside a row keeps its press to itself", () => {
  const cx = createContext();
  let pressed = 0;
  fire(byId(K.iconButton("x", "x", "Close", t, () => pressed++), "x"), "on_click", {}, cx);
  fire(byId(K.checkbox("y", false, "Pick", t, (on) => { assert.equal(on, true); pressed++; }), "y"), "on_click", {}, cx);
  assert.deepEqual([pressed, cx.stopped], [2, 2]);
  assert.ok(!byId(K.button("trigger", "Open", t), "trigger").$on.on_click, "without an action it is free to be a popover's trigger");
});

test("F11: a row's time shares the title's line, and a mark sits beside the title", () => {
  const row = K.listRow("r", t, { title: "Scout", sub: "Replying", meta: "5m", accessory: K.count(2, t, true), onPress: () => {} });
  const line = walk(row).find((e) => e.$tag === "h_flex" && texts(e).includes("Scout"));
  assert.ok(texts(line).includes("5m") && texts(line).includes("2") && !texts(line).includes("Replying"));
  assert.deepEqual(calls(K.listRow("n", t, { title: "Sub chat", dense: true, indent: 24 }), "h"), [[K.HEIGHT.sm]]);
  assert.deepEqual(calls(K.listRow("m", t, { title: div(), say: "Scout, match" }), "accessibility_label"), [["Scout, match"]]);
});

test("F11: a composer, a grouped menu, a message, a step, a pill and a tab", () => {
  const cx = createContext(), menu = K.menuState(cx), did = [];
  const comp = K.composer("c", {}, t, { toolbar: [K.button("send", "Send", t, () => {})] });
  assert.ok(inside(comp, "textarea") && texts(comp).includes("Send"));
  const items = [{ header: "Agent" }, { key: "claude", label: "Claude", checked: true }, { separator: true }, { header: "Effort" }, { key: "high", label: "High" }];
  menu.open = true;
  const pop = K.popMenu("pm", "Claude · High", t, { items, menu, onPick: (x) => did.push(x.key) });
  assert.ok(["Agent", "Effort", "High"].every((w) => texts(pop).includes(w)));
  fire(byId(pop, "pm-menu-4"), "on_click", {}, cx);
  assert.equal(menu.open, false);
  assert.ok(texts(K.message("m", t, { name: "Scout", meta: "5:46 PM", face: div(), children: [div().child("Chào")] })).includes("Scout"));
  const own = K.message("o", t, { own: true, children: [div()] });
  assert.ok(own.$tag === "v_flex" && called(own, "items_end"), "in a row, gpui wraps the bubble letter by letter");
  fire(byId(K.stepRow("s", t, { text: "Ran tests", icon: "check", onPress: () => did.push("step") }), "s"), "on_click", {}, cx);
  fire(byId(K.pill("p", "Latest", t, () => did.push("pill")), "p"), "on_click", {}, cx);
  const tab = K.tab("tb", "Chat", t, { selected: true, onPress: () => did.push("tab"), onClose: () => did.push("shut") });
  assert.deepEqual(calls(byId(tab, "tb-close"), "accessibility_label"), [["Close Chat"]]);
  fire(byId(tab, "tb-close"), "on_click", {}, cx);
  fire(byId(tab, "tb"), "on_click", {}, cx);
  assert.deepEqual(did, ["high", "step", "pill", "shut", "tab"]);
});

test("F13: a toast tells when it is over, and waits while the pointer is on it", () => {
  const cx = createContext(), state = K.toastState(), gone = [];
  const say = (text) => K.showToast(state, cx, { text, ms: 100, undo: () => gone.push(`undid ${text}`), onGone: () => gone.push(text) });
  say("A"); say("B");
  assert.deepEqual(gone, ["A"], "a newer one ends the older");
  fire(byId(K.toastRow(t, state)[0], `${state.id}-2`), "on_hover", true, cx);
  cx.tick(100);
  assert.equal(state.now?.text, "B", "held by the pointer");
  fire(byId(K.toastRow(t, state)[0], `${state.id}-2`), "on_hover", false, cx);
  cx.tick(100);
  assert.equal(state.now, null);
  say("C"); K.undoToast(state, cx);
  say("D"); K.closeToast(state, cx);
  assert.deepEqual(gone, ["A", "B", "undid C", "D"]);
});

test("F14: a row's menu opens from the keyboard, and a choice is announced as radio buttons", () => {
  const cx = createContext();
  let opened = 0;
  const row = K.listRow("r", t, { title: "T", onPress: () => {}, onMenu: () => opened++ });
  fire(row, "on_key_down", { key: "menu", modifiers: {} }, cx);
  fire(row, "on_key_down", { key: "f10", modifiers: { shift: true } }, cx);
  fire(row, "on_key_down", { key: "f10", modifiers: {} }, cx);
  assert.equal(opened, 2);
  const group = K.segmented("g", OPTS, "", t, () => {});
  assert.deepEqual(calls(group, "role"), [["radio_group"]]);
  assert.deepEqual(calls(byId(group, "g-1"), "role"), [["radio_button"]]);
});

test("F15: the number on orange reads", () => {
  for (const [name, th] of THEMES) assert.ok(K.contrast(calls(K.count(3, th, true), "text_color")[0][0], "#f97316") >= 4.5, name);
});

// ---- what the second review asked for ----

const ids = (el) => walk(el).flatMap((e) => calls(e, "id").map((a) => a[0]));
const unique = (list) => assert.deepEqual(list.filter((id, n) => list.indexOf(id) !== n), [], "an id used twice");

test("N1: two items with one key and one label are still two", () => {
  const cx = createContext(), menu = K.menuState(cx), picked = [];
  const items = [{ header: "Model" }, { key: "", label: "Default", field: "model" }, { header: "Effort" }, { key: "", label: "Default", field: "effort" }];
  menu.open = true;
  const el = K.popMenu("pm", "Claude", t, { items, menu, onPick: (x) => picked.push(x.field) });
  unique(ids(el));
  const rows = walk(el).filter((x) => calls(x, "role").some(([r]) => r === "menu_item"));
  fire(rows[1], "on_click", {}, cx);
  assert.deepEqual(picked, ["effort"]);
  menu.open = true;
  unique(ids(K.dropdown("d", [["", "Default"], ["", "Default"], { header: "h" }, ["", "Default"]], "", t, () => {}, { menu })));
  unique(ids(K.segmented("s", [["", "A"], ["default", "B"], ["", "A"]], "", t, () => {})));
});

test("N1: two toasts, a field and its error, or a row and its trailing part never share an id", () => {
  const cx = createContext(), a = K.toastState(), b = K.toastState();
  for (const state of [a, b]) K.showToast(state, cx, { text: "Saved", undo: () => {} });
  unique([...ids(K.toastRow(t, a)[0]), ...ids(K.toastRow(t, b)[0])]);
});

test("N2: a row with nothing to press is a plain element: no Tab stop, no pointer, no states", () => {
  for (const el of [K.listRow("r", t, { title: "Working", sub: "Scout", meta: "1m" }), K.stepRow("s", t, { text: "Read a file", icon: "file-text" }), K.listRow("r2", t, { title: "Off", disabled: true })]) {
    assert.equal(el.$tag, "h_flex");
    for (const state of ["hover", "active", "focus", "cursor_pointer", "tab_index", "key_context", "border_1"]) assert.ok(!called(el, state), state);
    assert.deepEqual(Object.keys(el.$on), []);
  }
  assert.equal(K.listRow("r3", t, { title: "T", onPress: () => {} }).$tag, "button");
  assert.equal(K.listRow("r4", t, { title: "T", onMenu: () => {} }).$tag, "button");
});

test("N3: a turn's header keeps its chevron beside the words, and takes a face in front", () => {
  const face = div(), el = K.stepRow("turn", t, { leading: [face], text: "Worked for 1s", open: false, meta: "now", onPress: () => {} });
  assert.ok(walk(el).includes(face));
  const at = (pick) => el.$kids.findIndex(pick);
  const words = at((k) => texts(k).includes("Worked for 1s")), chevron = at((k) => k.$tag === "svg" && k.$args[0].includes("chevron-right")), time = at((k) => texts(k).includes("now"));
  assert.ok(chevron === words + 1 && time > chevron + 1, "words, chevron, room, time");
  assert.ok(!called(el.$kids[words], "flex_1"));
  const named = K.stepRow("n", t, { text: div(), say: "Moved item 3", after: [K.chip(t, "#3 Fix")], onPress: () => {} });
  assert.deepEqual(calls(named, "accessibility_label"), [["Moved item 3"]]);
  assert.ok(texts(named).includes("#3 Fix"));
});

test("N3: a note is a header line with wrapped text under it, pressed only when it leads somewhere", () => {
  let went = 0;
  const still = K.note("n", t, { icon: "mail", title: "From Clerk", body: "A long body ".repeat(30), footer: "Not read yet" });
  assert.equal(still.$tag, "v_flex");
  assert.ok(!still.$on.on_click);
  const body = walk(still).find((e) => e.$kids.includes("A long body ".repeat(30)));
  assert.ok(!called(body, "whitespace_nowrap"), "the body wraps");
  assert.ok(texts(still).includes("Not read yet"));
  const goes = K.note("g", t, { title: ["You marked", K.chip(t, "#1"), "done"], onPress: () => went++ });
  fire(byId(goes, "g-go"), "on_click", {}, createContext());
  assert.equal(went, 1);
});

test("N3: an own bubble has a caption under it, a room's answer an action in its header", () => {
  const own = K.message("o", t, { own: true, caption: "Updated soul applied", faint: true, children: [div()] });
  assert.ok(texts(own).includes("Updated soul applied"));
  assert.ok(walk(own).some((e) => calls(e, "opacity").some(([n]) => n < 1)));
  const reply = K.button("reply", "Reply", t, () => {}), bot = K.message("b", t, { name: "Scout", action: reply, children: [div()] });
  const header = walk(bot).find((e) => e.$tag === "h_flex" && texts(e).includes("Scout"));
  assert.ok(walk(header).includes(reply));
});

test("N3: a tick box hands on the press, so Shift can pick a range", () => {
  const got = [], event = { modifiers: { shift: true } };
  for (const make of [(set) => K.checkbox("c", false, "Item", t, set), (set) => K.toggle("c", false, "Item", t, set)]) {
    fire(byId(make((on, _cx, e) => got.push([on, e])), "c"), "on_click", event, createContext());
  }
  assert.deepEqual(got, [[true, event], [true, event]]);
});

test("N3: a menu can stay open while more than one thing is chosen in it", () => {
  const cx = createContext(), menu = K.menuState(cx), picked = [];
  menu.open = true;
  const draw = () => K.popMenu("pm", "Claude", t, { items: [{ key: "a", label: "A" }], menu, keepOpen: true, onPick: (x) => picked.push(x.key) });
  fire(byId(draw(), "pm-menu-0"), "on_click", {}, cx);
  assert.deepEqual([picked, menu.open], [["a"], true]);
});

test("N3: a dialog takes a header of its own, a fixed row under it, and a second pane", () => {
  const hero = div(), filter = div(), detail = div();
  const el = K.dialogFrame("d", t, { state: K.dialogState(createContext()), title: "Bot templates", hero, top: filter, body: [div()], aside: { width: 330, children: [detail] }, onClose: () => {} });
  assert.ok(walk(el).includes(hero) && walk(el).includes(filter) && !texts(el).includes("Bot templates"));
  assert.deepEqual(calls(el, "accessibility_label"), [["Bot templates"]]);
  assert.ok(byId(el, "d-close"), "still closable");
  const panes = [byId(el, "d-body"), byId(el, "d-aside")];
  assert.ok(panes.every((p) => called(p, "overflow_y_scrollbar") && called(p, "track_scroll")));
  assert.ok(walk(panes[1]).includes(detail) && calls(panes[1], "w").some(([w]) => w === 330));
});

test("a long note gives way before a header's title does", () => {
  const el = K.sectionHeader("h", "Items", t, { note: "a very long note ".repeat(5), count: 3 });
  const has = (word) => walk(el).find((e) => e.$kids.includes(word));
  assert.ok(called(has("a very long note ".repeat(5)), "flex_1"));
  assert.ok(!called(has("Items"), "flex_1"));
});

test("a press into a field gives the keyboard its ring back on the control pressed before", () => {
  const cx = createContext(), draw = () => byId(K.button("ring-b", "B", t, () => {}), "ring-b");
  for (const box of [K.textField("f", { value: () => "" }, t), K.composer("c", {}, t)]) {
    fire(draw(), "on_mouse_down:left", {}, cx);
    assert.ok(!marked(draw()));
    fire(walk(box).find((e) => e.$on["on_mouse_down:left"]), "on_mouse_down:left", {}, cx);
    assert.ok(marked(draw()));
  }
});

test("the focus color marks focus only: not a result card, not a composer at work", () => {
  const focus = K.tones(LIGHT).accent;
  const line = (el) => calls(el, "border_color")[0][0];
  assert.notEqual(line(K.card("c", t, { tone: "info", title: "Done" })), focus);
  assert.notEqual(line(K.composer("c", {}, t, { glow: true })), focus);
  assert.equal(line(K.composer("c", {}, t, { focused: true })), focus);
});

test("the composer's words start where a field's do, and a time keeps its column", () => {
  const box = K.composer("c", {}, t);
  const wrap = walk(box).find((e) => e.$kids.some((k) => k?.$tag === "textarea"));
  assert.deepEqual(calls(wrap, "px"), [[K.SPACE.xs]]);
  const row = K.listRow("r", t, { title: "T", meta: "1m", reserve: 24, onPress: () => {} });
  assert.deepEqual(calls(byId(row, "r-trailing"), "min_w"), [[24]]);
});

test("N3: a note may be text alone; one that leads somewhere keeps its text out of the button", () => {
  const bare = K.note("e", t, { body: "A tool failed", tone: "danger" });
  assert.deepEqual(texts(bare), ["A tool failed"]);
  assert.ok(walk(bare).every((e) => e.$kids.every((k) => k !== undefined)));
  let went = 0;
  const cx = createContext(), goes = K.note("w", t, { title: "Worker #3", body: "Long words", onPress: () => went++ });
  // gpui sets a Button's lines one em apart, so wrapped text stays outside it.
  assert.equal(goes.$tag, "v_flex");
  const head = byId(goes, "w-go");
  assert.ok(head.$tag === "button" && !texts(head).includes("Long words"));
  fire(head, "on_click", {}, cx);
  fire(goes, "on_click", {}, cx);
  assert.deepEqual([went, cx.stopped], [2, 1]);
});

test("N3: a menu takes what room the window has on the side it opens, and no more than asked", () => {
  const cx = createContext(), menu = K.menuState(cx);
  const items = Array.from({ length: 30 }, (_, n) => ({ key: `k${n}`, label: `Item ${n}` }));
  const draw = () => K.popMenu("pm", "Model", t, { items, menu, maxHeight: 640, anchor: "bottom_left", onPick: () => {} });
  const tallest = () => walk(draw()).flatMap((e) => calls(e, "max_h").map(([h]) => h));
  menu.open = true;
  win.height = 900;
  assert.deepEqual(tallest(), [640]);
  // Opened by the keyboard nothing measured the room: never taller than the window.
  win.height = 300;
  assert.deepEqual(tallest(), [300 - K.SPACE.lg]);
  win.height = 600;
  fire(byId(draw(), "pm"), "on_mouse_down:left", { bounds: { y: 500, height: 28 } }, cx);
  menu.open = true;
  assert.deepEqual(tallest(), [488]);
});

test("N3: a field has a caption over it, for the eye as well as a screen reader", () => {
  const control = K.textField("f", { value: () => "" }, t, { label: "Name" });
  const el = K.field(t, "Name", control);
  assert.equal(el.$tag, "v_flex");
  assert.ok(texts(el).includes("Name") && walk(el).includes(control));
});

test("a two-line row looks the same whether it can be pressed or not", () => {
  // gpui sets a Button's lines one em apart and anything else's far wider, so the gap between differs.
  const gap = (opts) => calls(walk(K.listRow("r", t, { title: "Scout", sub: "Idle", ...opts })).find((e) => e.$tag === "v_flex"), "gap");
  assert.deepEqual(gap({}), [[0]]);
  assert.deepEqual(gap({ onPress: () => {} }), [[K.SPACE.xs + K.SPACE.hair]]);
});

// ---- no key runs what the person can't see marked ----

// Enter and Space on the control that has the keyboard, as gpui does it: its key handler, then a click.
const key = (el, cx, name = "enter") => {
  el.$on.on_key_down?.({ key: name, modifiers: {} }, cx);
  if (name === "enter" || name === "space") el.$on.on_click?.({ click_count: 1, modifiers: {} }, cx);
};
// The pointer went down on it and left: it has the keyboard and, by the kit's rule, no ring.
const leave = (el, cx) => fire(el, "on_mouse_down:left", {}, cx);

const runners = {
  button: (run) => () => byId(K.button("k", "Delete", t, run, { kind: "danger" }), "k"),
  "icon button": (run) => () => byId(K.iconButton("k", "trash", "Delete", t, run), "k"),
  switch: (run) => () => byId(K.toggle("k", false, "Active", t, run), "k"),
  "tick box": (run) => () => byId(K.checkbox("k", false, "Pick", t, run), "k"),
  row: (run) => () => K.listRow("k", t, { title: "Scout", onPress: run }),
  "step row": (run) => () => K.stepRow("k", t, { text: "Ran a tool", onPress: run }),
  "note head": (run) => () => byId(K.note("n", t, { title: "Mail", onPress: run }), "n-go"),
  "section header": (run) => () => byId(K.sectionHeader("k", "Items", t, { open: true, onToggle: run }), "k"),
  tab: (run) => () => byId(K.tab("k", "Chat", t, { onPress: run }), "k"),
  "toast button": (run) => {
    const state = K.toastState(), cx = createContext();
    K.showToast(state, cx, { text: "Deleted", undo: run });
    return () => byId(K.toastRow(t, state)[0], `${state.id}-undo`);
  },
  "dialog close": (run) => () => byId(K.dialogFrame("d", t, { state: K.dialogState(createContext()), title: "T", onClose: run }), "d-close"),
};

for (const [name, make] of Object.entries(runners)) {
  test(`marked: a first key on a ${name} the pointer left only shows the ring`, () => {
    for (const k of ["enter", "space"]) {
      const cx = createContext();
      let ran = 0;
      const draw = make(() => ran++);
      leave(draw(), cx);
      assert.ok(!marked(draw()), "no ring after the pointer");
      key(draw(), cx, k);
      assert.equal(ran, 0, "nothing runs unmarked");
      assert.ok(marked(draw()), "and now it is marked");
      key(draw(), cx, k);
      assert.equal(ran, 1);
    }
  });
}

test("marked: a click still runs at once, and Tab onto the control shows its ring", () => {
  const cx = createContext();
  let ran = 0;
  const draw = () => byId(K.button("k", "A", t, () => ran++), "k");
  leave(draw(), cx);
  fire(draw(), "on_click", {}, cx);
  assert.equal(ran, 1);
  // Focus came back by Tab from something that isn't the kit's.
  fire(draw(), "on_key_up", { key: "tab", modifiers: {} }, cx);
  assert.ok(marked(draw()));
  key(draw(), cx);
  assert.equal(ran, 2);
});

test("marked: a row's menu key and Shift+F10 show the ring first", () => {
  for (const chord of [{ key: "menu", modifiers: {} }, { key: "f10", modifiers: { shift: true } }]) {
    const cx = createContext();
    let opened = 0;
    const draw = () => K.listRow("k", t, { title: "Scout", onPress: () => assert.fail("pressed"), onMenu: () => opened++ });
    leave(draw(), cx);
    fire(draw(), "on_key_down", chord, cx);
    assert.equal(opened, 0);
    assert.ok(marked(draw()));
    fire(draw(), "on_key_down", chord, cx);
    assert.equal(opened, 1);
  }
});

test("marked: a segmented choice's arrows show the group's ring first", () => {
  const cx = createContext(), picked = [];
  const draw = () => K.segmented("seg", OPTS, "opus", t, (k) => picked.push(k));
  // A segment holds no focus of its own: the press is the group's.
  leave(draw(), cx);
  assert.ok(!marked(draw()));
  fire(draw(), "on_key_down", { key: "right", modifiers: {} }, cx);
  assert.deepEqual(picked, []);
  assert.ok(marked(draw()));
  fire(draw(), "on_key_down", { key: "right", modifiers: {} }, cx);
  assert.deepEqual(picked, ["sonnet"]);
});

// ---- menus ----

const items = (el) => walk(el).filter((x) => calls(x, "role").some(([r]) => r === "menu_item"));
const lit = (el) => items(el).filter((x) => calls(x, "bg").at(-1)?.[0] === t.selected).map((x) => calls(x, "accessibility_label")[0][0]);
const MENU = [{ key: "a", label: "Rename" }, { key: "d", label: "Delete", danger: true }, { key: "c", label: "New chat" }];
const openMenus = {
  menuList: (menu, onPick) => () => K.menuList("m", MENU, t, { menu, onPick }),
  popMenu: (menu, onPick) => { menu.open = true; return () => byId(K.popMenu("pm", "More", t, { items: MENU, menu, onPick }), "pm-menu"); },
  dropdown: (menu, onPick) => { menu.open = true; return () => byId(K.dropdown("dd", [["a", "Rename"], ["d", "Delete"], ["c", "New chat"]], "", t, (k) => onPick({ key: k }), { menu }), "dd-menu"); },
};

for (const [name, open] of Object.entries(openMenus)) {
  test(`marked: a ${name} runs only the item that is lit, and the pointer leaving puts the light out`, () => {
    const cx = createContext(), menu = K.menuState(cx), picked = [];
    const draw = open(menu, (x) => picked.push(x.key));
    shown(menu, name === "dropdown" ? MENU.map(({ key, label }) => ({ key, label })) : MENU);
    const at = (label) => items(draw()).find((x) => calls(x, "accessibility_label")[0][0] === label);
    assert.ok(items(draw()).every((x) => !called(x, "hover")), "one light, drawn from the state");
    fire(at("Delete"), "on_hover", true, cx);
    assert.deepEqual(lit(draw()), ["Delete"]);
    fire(at("Delete"), "on_hover", false, cx);
    assert.deepEqual(lit(draw()), []);
    for (const k of ["enter", "space"]) fire(draw(), "on_key_down", { key: k }, cx);
    assert.deepEqual(picked, [], "nothing lit, nothing runs");
    // A key lights one; the pointer leaving another doesn't put it out.
    fire(draw(), "on_key_down", { key: "down" }, cx);
    fire(at("New chat"), "on_hover", false, cx);
    assert.deepEqual(lit(draw()), ["Rename"]);
    // The pointer takes the light over, and only one item has it.
    fire(at("New chat"), "on_hover", true, cx);
    fire(at("Rename"), "on_hover", false, cx);
    assert.deepEqual(lit(draw()), ["New chat"]);
    fire(draw(), "on_key_down", { key: "enter" }, cx);
    assert.deepEqual(picked, ["c"]);
  });
}

test("marked: a menu shut by a key starts with nothing lit", () => {
  for (const k of ["escape", "tab"]) {
    const cx = createContext(), menu = K.menuState(cx);
    const draw = () => K.menuList("m", MENU, t, { menu, onClose: () => {} });
    fire(draw(), "on_key_down", { key: "down" }, cx);
    fire(draw(), "on_key_down", { key: k }, cx);
    assert.deepEqual([menu.at, lit(draw())], [-1, []]);
  }
});

test("what destroys comes last in a menu, behind a rule of its own", () => {
  const shape = (list) => list.map((x) => (x.separator ? "-" : x.header ? `[${x.header}]` : x.label));
  const mixed = [{ header: "Chat" }, { key: "x", label: "Delete chat", danger: true }, { separator: true }, { header: "Bot" }, { key: "r", label: "Rename" },
    { separator: true }, { key: "y", label: "Delete bot", danger: true }];
  assert.deepEqual(shape(K.menuItems(mixed)), ["[Bot]", "Rename", "-", "Delete chat", "Delete bot"]);
  assert.deepEqual(shape(K.menuItems(K.menuItems(mixed))), shape(K.menuItems(mixed)));
  assert.deepEqual(shape(K.menuItems([mixed[1]])), ["Delete chat"]);
  assert.deepEqual(K.menuItems(ITEMS.slice(0, 3)), ITEMS.slice(0, 3));
  const cx = createContext(), menu = K.menuState(cx);
  assert.deepEqual(items(K.menuList("m", MENU, t, { menu })).map((x) => calls(x, "accessibility_label")[0][0]), ["Rename", "New chat", "Delete"]);
  // The highlight a popMenu opens with follows the items as shown.
  const pop = K.popMenu("pm", "More", t, { items: [MENU[1], { key: "c", label: "New chat", checked: true }], menu, onPick: () => {} });
  fire(byId(pop, "pm"), "on_click", {}, cx);
  assert.equal(menu.at, 0);
});

// ---- dialogs and lists that scroll ----

test("marked: a dialog gives up body height, never its foot, to a short window", () => {
  const draw = (more) => K.dialogFrame("d", t, { state: K.dialogState(createContext()), title: "T", body: [div()], actions: [K.button("a", "A", t, () => {})], ...more });
  for (const height of [900, 300]) {
    win.height = height;
    const el = draw({ fit: 360 });
    assert.ok(called(el, "max_h_full"), "never taller than what the overlay gives");
    assert.deepEqual(calls(el, "min_h"), [[0]]);
    const body = byId(el, "d-body");
    assert.ok(called(body, "flex_shrink_1") && !called(body, "flex_none"));
    assert.deepEqual(calls(body, "min_h"), [[0]]);
    assert.deepEqual(calls(body, "max_h"), [[360]], "the layout shrinks it: no sum of window heights");
    assert.ok(called(walk(el).find((e) => called(e, "border_t")), "flex_none"));
  }
  win.height = 600;
  assert.throws(() => K.dialogFrame("d", t, { title: "T" }), /dialogState/);
});

test("a dialog sized by its content shows its second pane", () => {
  const el = K.dialogFrame("d", t, { state: K.dialogState(createContext()), title: "T", body: [div()], fit: 360, aside: { width: 200, children: [div()] } });
  assert.ok(called(byId(el, "d-body"), "flex_1"));
  for (const id of ["d-body", "d-aside"]) assert.ok(called(byId(el, id), "overflow_y_scroll") && called(byId(el, id), "track_scroll"), id);
});

test("marked: a toast takes a row of its own and covers nothing", () => {
  const cx = createContext(), state = K.toastState();
  K.showToast(state, cx, { text: "Saved" });
  const [row] = K.toastRow(t, state);
  assert.ok(walk(row).every((e) => !called(e, "absolute")) && called(row, "flex_none"));
});

// gpui knows an element from one draw to the next by the ids around it. One with a handler and no id
// is new each time, and a control inside it loses the keyboard at the next redraw.
test("marked: whatever wraps a control and listens has an id, so a redraw keeps the focus", () => {
  const cx = createContext(), state = K.toastState(), act = () => {};
  K.showToast(state, cx, { text: "Saved", undo: act });
  const control = () => K.button("in", "A", t, act);
  const trees = [
    K.dialogFrame("d", t, { state: K.dialogState(createContext()), title: "T", body: [control()], aside: { width: 200, children: [K.iconButton("side", "x", "Close", t, act)] }, onClose: act }),
    v_flex().children(K.inView("list", K.dialogState(createContext()).scroll, [control()])),
    K.listRow("r", t, { title: "Fix", onPress: act, trailing: control() }),
    K.note("n", t, { title: "Mail", onPress: act }),
    ...K.toastRow(t, state),
    K.composer("c", {}, t, { toolbar: [control()] }),
    K.sectionHeader("h", "Items", t, { open: true, onToggle: act, action: control() }),
  ];
  for (const el of trees.flatMap((tree) => walk(tree))) {
    const listens = Object.keys(el.$on).length > 0, holds = walk(el).slice(1).some((e) => e.$tag === "button");
    if (listens && holds) assert.ok(called(el, "id"), `${el.$tag} listening around a control has no id`);
  }
});

test("marked: Tab goes round inside a dialog, never to what it covers", () => {
  // The window's tab order with a page behind: the dialog's two fences, its controls, then the page.
  const order = ["first", "a", "b", "last", "page"];
  let now = "page";
  const handle = (name) => ({ focus: () => { now = name; }, is_focused: () => now === name });
  const go = (by) => () => { now = order[(order.indexOf(now) + by + order.length) % order.length]; };
  const real = [win.focus_next, win.focus_prev];
  win.focus_next = go(1); win.focus_prev = go(-1);
  try {
    const cx = createContext(), state = { ...K.dialogState(cx), start: handle("first"), end: handle("last") };
    const draw = () => K.dialogFrame("d", t, { state, title: "T", body: [div()] });
    const press = (from, action) => { now = from; fire(draw(), `on_action:bots-kit::${action}`, {}, cx); return now; };
    assert.deepEqual(calls(draw(), "key_context"), [["BotsDialog"]]);
    assert.ok(cx.bound.some((b) => b.keystroke === "tab" && b.context === "BotsDialog"));
    assert.ok(cx.bound.every((b) => b.context), "never a binding for the whole app");
    assert.deepEqual([press("a", "tab"), press("b", "tab"), press("first", "tab")], ["b", "a", "a"]);
    assert.deepEqual([press("b", "back"), press("a", "back"), press("first", "back")], ["a", "b", "b"]);
    // A field moves the focus itself and can land on a fence: the fence sends it on.
    for (const [id, shift, to] of [["d-last", false, "a"], ["d-first", true, "b"]]) {
      now = id === "d-last" ? "last" : "first";
      fire(byId(draw(), id), "on_key_up", { key: "tab", modifiers: { shift } }, cx);
      assert.equal(now, to);
    }
    for (const id of ["d-first", "d-last"]) assert.deepEqual(calls(byId(draw(), id), "tab_index"), [[0]]);
  } finally {
    [win.focus_next, win.focus_prev] = real;
  }
});

test("marked: a dialog takes the keyboard when it opens, so the first Tab is inside it", () => {
  const cx = createContext(), state = K.dialogState(cx);
  cx.tick();
  assert.ok(state.start.is_focused());
  const field = { focused: false, focus() { this.focused = true; } };
  const other = createContext(), own = K.dialogState(other, { focus: field });
  other.tick();
  assert.ok(field.focused && !own.start.is_focused());
  const none = createContext(), embedded = K.dialogState(none, { focus: false });
  none.tick();
  assert.ok(!embedded.start.is_focused());
});

test("rows handed to a dialog as a list sit together, each still a child of its own", () => {
  const rows = [div(), div(), div()], field = div();
  const body = byId(K.dialogFrame("d", t, { state: K.dialogState(createContext()), title: "T", body: [field, rows] }), "d-body");
  assert.deepEqual(body.$kids.map((c) => c.$kids[0]), [field, ...rows]);
  // Each child carries the space above it (and the last one the space under all), so their heights add up.
  assert.deepEqual(body.$kids.map((c) => calls(c, "pt")[0][0]), [K.SPACE.sm, K.SPACE.md, K.SPACE.hair, K.SPACE.hair]);
  assert.deepEqual(body.$kids.map((c) => calls(c, "pb")[0][0]), [0, 0, 0, K.SPACE.sm]);
  assert.ok(!called(body, "gap") && !called(body, "py"));
  unique(ids(body));
});

test("marked: a key on a button inside a row is the button's to answer, not the row's", () => {
  const cx = createContext();
  let ran = 0, menus = 0;
  const draw = () => {
    const inner = K.iconButton("in", "trash", "Delete", t, () => ran++);
    return [K.listRow("r", t, { title: "Fix", onPress: () => assert.fail("row"), onMenu: () => menus++, trailing: inner }), inner];
  };
  // gpui: the focused element's handler, then what holds it unless one stopped the key; then the click.
  const down = (name) => {
    const [row, inner] = draw(), e = { key: name, modifiers: {} }, before = cx.stopped;
    fire(inner, "on_key_down", e, cx);
    if (cx.stopped === before) fire(row, "on_key_down", e, cx);
    if (name === "enter") fire(inner, "on_click", {}, cx);
  };
  for (const [name, after] of [["enter", [1, 0]], ["menu", [1, 1]]]) {
    // The press reaches the button, then the row around it.
    const press = { position: { x: 700, y: name.length } };
    for (const el of [draw()[1], draw()[0]]) fire(el, "on_mouse_down:left", press, cx);
    assert.ok(!marked(draw()[1]), "the button under the pointer is the one without a ring");
    const was = [ran, menus];
    down(name);
    assert.deepEqual([ran, menus], was, `${name}: nothing while unmarked`);
    down(name);
    assert.deepEqual([ran, menus], after);
  }
});

// ---- in sight is asked when the key arrives ----

// From `root` down to `el`: gpui hands a key to `el` first, then to what holds it.
const path = (root, el) => {
  if (root === el) return [el];
  for (const kid of root.$kids) { const p = typeof kid === "object" && path(kid, el); if (p) return [...p, root]; }
  return null;
};
const bubble = (root, el, name, ...args) => { for (const x of path(root, el)) x.$on[name]?.(...args); };
const tabTo = (root, el, cx) => bubble(root, el, "on_key_up", { key: "tab", modifiers: {} }, cx);
const pressOn = (root, el, cx) => bubble(root, el, "on_mouse_down:left", {}, cx);
// What gpui reports after a layout: each child's height, and where the area is.
const lay = (box, scroll, { view, y = 0, heights, content }) => {
  box.$kids.forEach((kid, n) => { if (heights[n] != null) fire(kid, "on_size_change", { width: 600, height: heights[n] }, createContext()); });
  Object.assign(scroll, { view, y, content: content ?? Math.max(view, heights.reduce((a, b) => a + (b ?? 0), 0)) });
};

// Each part: the child it is in, the control that has the keyboard, and the key that runs it.
const enter = (el, cx) => key(el, cx);
const PARTS = {
  ...Object.fromEntries(Object.entries(runners).filter(([name]) => name !== "toast button" && name !== "dialog close").map(([name, make]) => [name, (run) => {
    const el = make(run)();
    return { child: el, el, press: enter };
  }])),
  tab: (run) => { const child = K.tab("k", "Chat", t, { onPress: run }); return { child, el: byId(child, "k"), press: enter }; },
  "note head": (run) => { const child = K.note("n", t, { title: "Mail", onPress: run }); return { child, el: byId(child, "n-go"), press: enter }; },
  "row's own button": (run) => {
    const el = K.iconButton("k", "trash", "Delete", t, run);
    return { child: K.listRow("r", t, { title: "Fix", onPress: () => assert.fail("row"), trailing: el }), el, press: enter };
  },
  "row's menu key": (run) => {
    const el = K.listRow("k", t, { title: "Scout", onPress: () => assert.fail("row"), onMenu: run });
    return { child: el, el, press: (x, cx) => fire(x, "on_key_down", { key: "menu", modifiers: {} }, cx) };
  },
  "segmented arrows": (run) => {
    const el = K.segmented("k", OPTS, "opus", t, run);
    return { child: el, el, press: (x, cx) => fire(x, "on_key_down", { key: "right", modifiers: {} }, cx) };
  },
  "popMenu trigger": (run) => {
    const menu = K.menuState(createContext());
    const child = K.popMenu("k", "More", t, { items: ITEMS, menu, onPick: () => {} });
    // gpui: the Popover binds Enter and Space itself, so no key_down arrives. The trigger's own binding, deeper, wins.
    return { child, el: byId(child, "k"), press: (x, cx) => {
      menu.open = false;
      fire(x, "on_action:bots-kit::open", {}, cx);
      if (menu.open) run();
    } };
  },
};

// The part is the middle child: 30 above it, 32 of its own, 300 below, in an area 100 high.
const AT = { view: 100, heights: [30, 32, 300] };
const CHANGES = {
  "the window shrinks": [AT, { ...AT, view: 50 }],
  "a toast takes room at the foot": [AT, { ...AT, view: 56 }],
  "content above grows": [AT, { ...AT, heights: [150, 32, 300] }],
  "content above grows and content below shrinks as much": [AT, { ...AT, heights: [150, 32, 180] }],
  "content above is removed": [{ view: 100, y: 180, heights: [200, 32, 300] }, { view: 100, y: 180, heights: [20, 32, 300] }],
  "the wheel scrolls it away": [AT, { ...AT, y: 200 }],
  "the area is higher than the window": [AT, AT, 80],
  "the content changed and its sizes are not in yet": [AT, { ...AT, content: 500 }],
  "the area is not laid out": [AT, { ...AT, view: 0 }],
};
const AREAS = {
  "list": (scroll, child) => v_flex().children(K.inView("list", scroll, [div(), child, div()])),
  "dialog body": (scroll, child) => byId(K.dialogFrame("d", t, { state: { ...K.dialogState(createContext()), scroll }, title: "T", body: [div(), child, div()] }), "d-body"),
  "dialog second pane": (scroll, child) => byId(K.dialogFrame("d", t, { state: { ...K.dialogState(createContext()), aside: scroll }, title: "T", body: [], aside: { width: 200, children: [div(), child, div()] } }), "d-aside"),
};

for (const [name, part] of Object.entries(PARTS)) {
  test(`marked: a ${name} runs only while it is in sight when the key arrives`, () => {
    for (const [where, area] of Object.entries(AREAS)) {
      for (const [change, [before, after, height = 600]] of Object.entries(CHANGES)) {
        const cx = createContext(), scroll = K.dialogState(createContext()).scroll, say = `${where}: ${change}`;
        let ran = 0;
        const { child, el, press } = part(() => ran++);
        const box = area(scroll, child);
        win.height = 600;
        lay(box, scroll, before);
        tabTo(box, el, cx);
        press(el, cx);
        assert.equal(ran, 1, `${say}: in sight, it runs`);
        win.height = height;
        lay(box, scroll, after);
        scroll.scrolled.length = 0;
        press(el, cx);
        assert.deepEqual([ran, scroll.scrolled], [1, [1]], `${say}: out of sight, the key only brings it back`);
        win.height = 600;
        lay(box, scroll, before);
        press(el, cx);
        assert.equal(ran, 2, `${say}: in sight again`);
      }
    }
  });
}

test("marked: a menu's trigger answers Enter and Space itself, and shows its ring before it opens", () => {
  const cx = createContext(), menu = K.menuState(cx);
  const draw = () => byId(K.popMenu("pm", "More", t, { items: ITEMS, menu, onPick: () => {} }), "pm");
  assert.deepEqual(calls(draw(), "key_context"), [["BotsTrigger"]]);
  for (const keystroke of ["enter", "space"]) assert.ok(cx.bound.some((b) => b.context === "BotsTrigger" && b.keystroke === keystroke && b.action === "bots-kit::open"), keystroke);
  leave(draw(), cx);
  fire(draw(), "on_action:bots-kit::open", {}, cx);
  assert.equal(menu.open, false);
  assert.ok(marked(draw()));
  fire(draw(), "on_action:bots-kit::open", {}, cx);
  assert.equal(menu.open, true);
});

// gpui answers the window's size and a press's place in window px; a list is sized and scrolled in the
// pixels a script writes, which are `zoom` window px each.
test("marked: at a zoom, the window is measured in the pixels a list scrolls in", () => {
  fake.settings.zoom = 1.25;
  try {
    const cx = createContext(), menu = K.menuState(cx), picked = [];
    win.height = 375; // 300 of a script's
    const draw = () => K.menuList("m", many, t, { menu, onPick: (x) => picked.push(x.key) });
    assert.deepEqual(calls(draw(), "max_h"), [[300 - K.SPACE.lg]]);
    fire(draw(), "on_key_down", { key: "down" }, cx);
    laidMenu(menu, 30, { view: 312 }); // higher than the window: 390 px of its 375
    fire(draw(), "on_key_down", { key: "enter" }, cx);
    assert.deepEqual(picked, []);
    laidMenu(menu, 30, { view: 284 });
    fire(draw(), "on_key_down", { key: "enter" }, cx);
    assert.deepEqual(picked, ["k0"]);
    // Pressed low in the window: the room above it, in a script's pixels.
    win.height = 750;
    const pop = () => K.popMenu("pm", "More", t, { items: many, menu, onPick: () => {} });
    fire(byId(pop(), "pm"), "on_mouse_down:left", { bounds: { x: 0, y: 250, width: 100, height: 35 } }, cx);
    assert.equal(menu.room, (750 - 250 - 35) / 1.25 - K.SPACE.md);
  } finally {
    fake.settings.zoom = 1;
    win.height = 600;
  }
});

test("marked: a menu's list gives way to a host lower than itself", () => {
  const list = K.menuList("m", many, t, { menu: K.menuState(createContext()) });
  assert.ok(!called(list, "flex_none"));
  assert.deepEqual(calls(list, "min_h"), [[0]]);
});

test("marked: the pointer's control is asked the same, and a child with no size yet never runs", () => {
  const scroll = K.dialogState(createContext()).scroll, cx = createContext();
  let ran = 0;
  const el = K.button("k", "Delete", t, () => ran++), box = AREAS.list(scroll, el);
  lay(box, scroll, { ...AT, heights: [30, null, 300] });
  tabTo(box, el, cx);
  key(el, cx);
  assert.equal(ran, 0, "unknown");
  lay(box, scroll, AT);
  pressOn(box, el, cx);
  lay(box, scroll, { ...AT, view: 50 });
  key(el, cx);
  key(el, cx);
  assert.equal(ran, 0);
});

test("marked: sizes reported at a zoom are compared in the pixels the area scrolls in", () => {
  fake.settings.zoom = 1.25;
  try {
    const scroll = K.dialogState(createContext()).scroll, cx = createContext();
    let ran = 0;
    const el = K.button("k", "Delete", t, () => ran++), box = AREAS.list(scroll, el);
    box.$kids.forEach((kid, n) => fire(kid, "on_size_change", { width: 750, height: AT.heights[n] * 1.25 }, cx));
    Object.assign(scroll, { view: 100, content: 362 });
    tabTo(box, el, cx);
    key(el, cx);
    assert.equal(ran, 1);
  } finally {
    fake.settings.zoom = 1;
  }
});

// A dialog's head, its row under the head and its foot do not scroll: they are in sight while they fit.
const FIXED = { "d-head": 60, "d-top": 40, "d-foot": 50 };
for (const id of ["d-close", "tool", "search", "lead", "act"]) {
  test(`marked: the dialog's ${id} runs only while the head and foot fit what is on screen`, () => {
    const cx = createContext(), state = K.dialogState(createContext());
    let ran = 0;
    const b = (name) => K.button(name, name, t, () => ran++);
    const frame = K.dialogFrame("d", t, { state, title: "T", tools: [b("tool")], top: b("search"), body: [div()], lead: b("lead"), actions: [b("act")], onClose: () => ran++ });
    const size = (heights) => { for (const [part, h] of Object.entries(heights)) fire(walk(frame).find((e) => String(calls(e, "id")[0]?.[0]).split("~")[0] === part), "on_size_change", { width: 400, height: h }, cx); };
    const el = byId(frame, id);
    win.height = 600;
    tabTo(frame, el, cx);
    key(el, cx);
    assert.equal(ran, 0, "nothing is known yet");
    size({ d: 300, ...FIXED });
    key(el, cx);
    assert.equal(ran, 1);
    for (const [change, sizes, height = 600] of [["the window shrinks", { d: 140 }], ["the head grows", { "d-head": 260 }], ["the window is lower than the dialog", {}, 280]]) {
      win.height = height;
      size(sizes);
      key(el, cx);
      assert.equal(ran, 1, change);
      win.height = 600;
      size({ d: 300, ...FIXED });
    }
    state.scroll.y = 500; // the body scrolled: not this control's concern
    key(el, cx);
    assert.equal(ran, 2);
  });
}

// ---- a menu fits the window ----

const many = Array.from({ length: 30 }, (_, n) => ({ key: `k${n}`, label: `Option ${n}` }));
const MENUS = {
  menuList: (menu, list, onPick) => K.menuList("m", list, t, { menu, onPick }),
  popMenu: (menu, list, onPick) => byId(K.popMenu("pm", "More", t, { items: list, menu, onPick }), "pm-menu"),
  dropdown: (menu, list, onPick) => byId(K.dropdown("dd", list.map((x) => [x.key, x.label]), "", t, (k) => onPick({ key: k }), { menu }), "dd-menu"),
};
// The list as laid out: as tall as its rows, up to `view`.
const laidMenu = (menu, rows, { view = 310, y = 0 } = {}) => Object.assign(menu.scroll, { view: Math.min(view, rows * 28 + 8), content: rows * 28 + 8, y });

for (const [name, make] of Object.entries(MENUS)) {
  test(`marked: a ${name} runs the lit item only while it is in sight when the key arrives`, () => {
    const cx = createContext(), menu = K.menuState(cx), picked = [];
    let list = many;
    menu.open = true;
    win.height = 600;
    const draw = () => make(menu, list, (x) => picked.push(x.key));
    const press = () => fire(draw(), "on_key_down", { key: "enter" }, cx);
    const nothing = (change) => { press(); assert.deepEqual(picked, [], change); };
    fire(draw(), "on_key_down", { key: "down" }, cx);
    for (let n = 0; n < 5; n++) fire(draw(), "on_key_down", { key: "down" }, cx); // Option 5, at 144..172
    laidMenu(menu, 30, { view: 0 });
    nothing("not laid out");
    laidMenu(menu, 30);
    menu.scroll.content = 2000;
    nothing("its rows and its size disagree");
    laidMenu(menu, 30, { y: 300 });
    menu.scroll.scrolled.length = 0;
    nothing("the wheel scrolled it away");
    assert.deepEqual(menu.scroll.scrolled, [5]);
    laidMenu(menu, 30);
    draw();
    win.height = 200; // the window shrinks: the list on screen was built for a taller one
    const before = cx.notified;
    nothing("the window shrank");
    assert.ok(cx.notified > before, "and it is drawn again");
    laidMenu(menu, 30, { view: 310 });
    nothing("still higher than the window");
    win.height = 600;
    // A toast or anything else drawing the view again changes nothing in the list.
    draw();
    laidMenu(menu, 30);
    press();
    assert.deepEqual(picked, ["k5"]);
    picked.length = 0;
    // Items come and go above the lit one: the light stays with the item.
    menu.open = true;
    list = [{ key: "new", label: "Inserted" }, ...many];
    draw();
    assert.equal(menu.at, 6);
    list = many.slice(3);
    draw();
    assert.equal(menu.at, 2);
    laidMenu(menu, 27);
    press();
    assert.deepEqual(picked, ["k5"]);
    picked.length = 0;
    menu.open = true;
    list = many.filter((x) => x.key !== "k5"); // the lit item itself goes
    draw();
    assert.equal(menu.at, -1);
    laidMenu(menu, 29);
    nothing("nothing is lit");
    // Pushed out of sight by what was put above it.
    list = many;
    menu.at = -1;
    fire(draw(), "on_key_down", { key: "home" }, cx);
    draw();
    list = [...Array.from({ length: 20 }, (_, n) => ({ key: `x${n}`, label: `Extra ${n}` })), ...many];
    draw();
    laidMenu(menu, 50);
    nothing("moved below the list's foot");
  });
}

test("marked: a menu is never taller than the window, and is drawn again when the window changes", () => {
  const cx = createContext(), menu = K.menuState(cx);
  win.height = 200;
  const el = K.menuList("m", many, t, { menu });
  assert.deepEqual(calls(el, "max_h"), [[200 - K.SPACE.lg]]);
  cx.tick(200);
  assert.equal(cx.notified, 0, "nothing changed");
  win.height = 500;
  cx.tick(200);
  cx.tick(200);
  assert.equal(cx.notified, 1, "once per change");
  assert.deepEqual(menu.scroll.scrolled, [], "nothing was lit");
  menu.at = 25;
  K.menuList("m", many, t, { menu });
  win.height = 250;
  cx.tick(200);
  assert.deepEqual(menu.scroll.scrolled, [25], "the lit item stays on screen in the shorter list");
  win.height = 600;
  assert.deepEqual(calls(K.menuList("m", many, t, { menu }), "max_h"), [[K.MENU_MAX]]);
});

// gpui reports a size for an element id it hasn't measured, and after that only when the size changes.
// A view that takes a new handle (a chat's own scroll, a dialog opened again) keeps its ids, unless the
// kit changes them with the handle.
test("marked: a new scroll handle or dialog state under the same ids doesn't kill its keys", () => {
  const measured = new Map();
  const report = (tree, heights) => {
    for (const el of walk(tree)) {
      const id = calls(el, "id")[0]?.[0];
      if (!el.$on.on_size_change) continue;
      const h = heights(String(id).split("~")[0]);
      if (measured.get(id) === h) continue;
      measured.set(id, h);
      fire(el, "on_size_change", { width: 600, height: h }, createContext());
    }
  };
  const heights = (id) => ({ d: 300, "d-head": 40, "d-foot": 40, "list-at-0": 30, "list-at-1": 32 }[id] ?? 32);
  win.height = 600;
  let ran = 0;
  for (const round of [1, 2]) {
    const cx = createContext(), scroll = K.dialogState(createContext()).scroll;
    Object.assign(scroll, { view: 200, content: 200 });
    const el = K.button("k", "Delete", t, () => ran++);
    const box = v_flex().children(K.inView("list", scroll, [div(), el]));
    report(box, heights);
    tabTo(box, el, cx);
    key(el, cx);
    assert.equal(ran, round, `list, handle ${round}`);
  }
  ran = 0;
  for (const round of [1, 2]) {
    const cx = createContext(), state = K.dialogState(createContext());
    Object.assign(state.scroll, { view: 200, content: 200 });
    const body = K.button("in", "Delete", t, () => ran++), foot = K.button("ok", "Save", t, () => ran++);
    const frame = K.dialogFrame("d", t, { state, title: "T", body: [body], actions: [foot] });
    report(frame, heights);
    for (const el of [body, foot]) {
      tabTo(frame, el, cx);
      key(el, cx);
    }
    assert.equal(ran, 2 * round, `dialog, state ${round}`);
  }
});

// ---- what the dialogs, the sidebar and Home need ----

test("a long dialog title wraps: nothing of a question is cut off", () => {
  const long = "What is “Ship the release notes to every customer on the list” waiting on?";
  const el = K.dialogFrame("d", t, { state: K.dialogState(createContext()), title: long });
  const holder = walk(el).find((e) => e.$kids.includes(long));
  assert.ok(!called(holder, "text_ellipsis") && !called(holder, "whitespace_nowrap"));
});

test("a dialog can act on Tab before the focus moves on", () => {
  const cx = createContext(), seen = [];
  const el = K.dialogFrame("d", t, { state: K.dialogState(createContext()), title: "T", onTab: () => seen.push("tab") });
  const before = win.next + win.prev;
  fire(el, "on_action:bots-kit::tab", {}, cx);
  assert.deepEqual(seen, ["tab"]);
  assert.ok(win.next + win.prev > before, "and the focus still moves");
});

test("a chosen button says so, to the eye and to a screen reader", () => {
  const on = byId(K.button("k", "Tie", t, () => {}, { selected: true, say: "Outfit Tie, on" }), "k");
  assert.deepEqual([calls(on, "selected"), calls(on, "accessibility_label")], [[[true]], [["Outfit Tie, on"]]]);
  assert.ok(walk(on).some((e) => calls(e, "bg").some(([c]) => c === t.selected)));
  assert.ok(!called(byId(K.button("k", "Tie", t, () => {}), "k"), "selected"));
});

test("a colour swatch is a control with a name, a ring and the keyboard", () => {
  const cx = createContext();
  let picked = 0;
  const draw = (on) => byId(K.swatch("s", "#b3dbf4", "Sky", t, on, () => picked++), "s");
  assert.equal(draw(true).$tag, "button");
  assert.deepEqual(calls(draw(true), "accessibility_label"), [["Sky, chosen"]]);
  assert.deepEqual(calls(draw(false), "accessibility_label"), [["Sky"]]);
  assert.ok(called(draw(false), "tooltip") && called(draw(false), "focus"));
  key(draw(false), cx);
  assert.equal(picked, 1);
});

test("a menu inside a popup draws no card of its own", () => {
  const menu = K.menuState(createContext());
  const el = K.menuList("m", ITEMS, t, { menu, frameless: true });
  assert.ok(!called(el, "border_1") && !called(el, "rounded"));
  assert.ok(called(K.menuList("m", ITEMS, t, { menu }), "border_1"));
});

// A list whose rows come and go (the sidebar) names them: a row keeps its element, its focus and its height.
test("marked: rows put above a named row don't let a key run on it where it can't be seen", () => {
  const measured = new Map();
  const report = (tree) => {
    for (const el of walk(tree)) {
      const id = String(calls(el, "id")[0]?.[0]);
      if (!el.$on.on_size_change || measured.has(id)) continue;
      measured.set(id, 40);
      fire(el, "on_size_change", { width: 600, height: 40 }, createContext());
    }
  };
  win.height = 600;
  const cx = createContext(), scroll = K.dialogState(createContext()).scroll;
  let ran = 0;
  const control = K.button("mine", "Delete", t, () => ran++);
  const draw = (names) => v_flex().children(K.inView("people", scroll, names.map((n) => (n === "b" ? control : div())), { gap: 0, keys: names }));
  Object.assign(scroll, { view: 100, content: 100 });
  let box = draw(["a", "b"]);
  const id = (b) => calls(walk(b).find((e) => e.$kids.includes(control)), "id")[0][0];
  report(box);
  const before = id(box);
  tabTo(box, control, cx);
  key(control, cx);
  assert.equal(ran, 1);
  box = draw(["x", "y", "a", "b"]);
  assert.equal(id(box), before, "the row is the same element, so it keeps the keyboard");
  report(box);
  Object.assign(scroll, { content: 160 });
  key(control, cx);
  assert.equal(ran, 1, "below the view now: brought into sight, not run");
  assert.equal(scroll.scrolled.at(-1), 3);
});

test("an icon button can draw a face, a row can be told of a press, and keep a mark at its end", () => {
  const face = div().child("face");
  const icon = K.iconButton("f", "x", "Scout", t, () => {}, { face });
  assert.ok(walk(icon).includes(face) && !walk(icon).some((e) => e.$tag === "svg"));
  const downs = [];
  const mark = div(), row = K.listRow("r", t, { title: "Scout", onPress: () => {}, onDown: (e) => downs.push(e), trailing: mark, passive: true });
  fire(row, "on_mouse_down:left", { position: { x: 1, y: 2 } }, createContext());
  assert.equal(downs.length, 1);
  assert.ok(!mark.$on.on_click, "the mark is part of the row's press");
  assert.ok(byId(K.listRow("r", t, { title: "Scout", onPress: () => {}, trailing: div() }), "r-trailing").$on.on_click);
});

// Every list and screen redraws these: what is the same from row to row is made once, and a row asks for no
// element or style it doesn't need.
test("the styles of a control's states are made once per theme, not per control", () => {
  const style = (el, state) => calls(el, state)[0][0];
  for (const state of ["hover", "active", "focus"]) {
    assert.equal(style(K.iconButton("a", "x", "A", t, () => {}), state), style(K.iconButton("b", "x", "B", t, () => {}), state), `button ${state}`);
    const row = (id) => K.listRow(id, t, { title: id, onPress: () => {} });
    assert.equal(style(row("c"), state), style(row("d"), state), `row ${state}`);
  }
  const chosen = K.segmented("s", [["a", "A"], ["b", "B"]], "a", t, () => {});
  const hover = (el, id) => calls(byId(el, id), "hover")[0][0];
  assert.notEqual(hover(chosen, "s-0"), hover(chosen, "s-1"), "the chosen one keeps its own hover");
});

test("a row that opens at once draws no pressed wash, and a part of the press needs no wrapper", () => {
  const row = K.listRow("lean", t, { title: "T", onPress: () => {}, press: false });
  assert.ok(!called(row, "active") && called(row, "hover") && called(row, "focus"));
  assert.ok(!called(K.iconButton("i", "x", "I", t, () => {}, { press: false }), "active"));
  const mark = div(), kept = K.listRow("r", t, { title: "T", onPress: () => {}, trailing: mark, passive: true });
  assert.ok(kept.$kids.includes(mark) && !byId(kept, "r-trailing"));
  const inset = K.listRow("r", t, { title: "T", onPress: () => {}, inset: [5, 0], indent: 14 });
  assert.deepEqual([calls(inset, "pl")[0][0], calls(inset, "pr")[0][0]], [19, 0]);
});

test("rows of a known height aren't measured, and their keys still run only when in sight", () => {
  win.height = 600;
  const cx = createContext(), scroll = K.dialogState(createContext()).scroll;
  let ran = 0;
  const control = K.button("mine", "Delete", t, () => ran++);
  Object.assign(scroll, { view: 60, content: 89 });
  const box = v_flex().children(K.inView("known", scroll, [div(), control], { gap: (i) => (i ? 9 : 0), tall: (i) => (i ? 49 : 40) }));
  assert.ok(box.$kids.every((w) => !w.$on.on_size_change));
  assert.deepEqual(box.$kids.map((w) => calls(w, "pt")[0][0]), [0, 9]);
  tabTo(box, control, cx);
  key(control, cx);
  assert.equal(ran, 0, "below the view: scrolled to first");
  assert.equal(scroll.scrolled.at(-1), 1);
  Object.assign(scroll, { view: 89 });
  tabTo(box, control, cx);
  key(control, cx);
  assert.equal(ran, 1);
});

test("a row's own keys run like its press: only while it is marked", () => {
  const cx = createContext();
  let opened = 0;
  const row = K.listRow("tree", t, { title: "Scout", onPress: () => {}, keys: { right: () => opened++ } });
  key(row, cx, "right");
  assert.equal(opened, 1);
  fire(row, "on_mouse_down:left", {}, cx);
  key(row, cx, "right");
  assert.equal(opened, 1, "pressed with the pointer: no ring, so the key only draws it");
  key(row, cx, "right");
  assert.equal(opened, 2);
  key(row, cx, "left");
  assert.equal(opened, 2);
});

test("a button can show a mark before its words and one after them", () => {
  const lead = div(), trail = div();
  const el = byId(K.button("s", "Needs you", t, () => {}, { lead, trail }), "s");
  const words = walk(el).find((e) => e.$kids.includes(lead));
  assert.ok(words && words.$kids.includes(trail));
  assert.ok(words.$kids.indexOf(lead) < words.$kids.indexOf(trail));
  assert.deepEqual(calls(el, "accessibility_label"), [["Needs you"]]);
});

// ---- a control's menu, drawn by the view ----

const hung = () => {
  const cx = createContext(), spare = cx.focus_handle(), h = K.hangState(cx, spare), did = [];
  const draw = (rows = ["r"]) => { K.hangIn(h); return K.stack(rows.map((id) => K.listRow(id, t, { title: id, onPress: () => {}, onMenu: () => K.hangMenu([{ key: "a", label: "Alpha" }], (x) => did.push(x.key)) }))); };
  const open = () => { fire(byId(draw(), "r"), "on_key_down", { key: "menu", modifiers: {} }, cx); cx.tick(30); return byId(draw(), "bots-menu"); };
  return { cx, spare, h, draw, open, did };
};

test("a row's menu hangs from it, takes the keyboard, and gives it back", () => {
  const { cx, h, draw, open } = hung();
  const list = open();
  assert.equal(byId(draw(), "r-menu").$tag, "popup");
  assert.ok(h.menu.focus.is_focused(), "the list has the keyboard");
  fire(list, "on_key_down", { key: "escape" }, cx);
  assert.equal(byId(draw(), "bots-menu"), undefined);
  assert.ok(h.back.is_focused());
  assert.ok(byId(draw(), "r").$calls.some(([n, a]) => n === "track_focus" && a[0] === h.back), "the row is what it goes to");
});

test("a control that went away with its menu's pick hands the keyboard to the view", () => {
  const { cx, spare, h, draw, open, did } = hung();
  const list = open();
  fire(walk(list).find((e) => e.$calls.some(([n]) => n === "on_click")), "on_click", { stop_propagation() {} }, cx);
  assert.deepEqual(did, ["a"]);
  draw([]); // the row is gone, and gpui has let go of the keyboard with it
  h.back.focused = false;
  cx.tick(200);
  assert.ok(spare.is_focused());
  spare.focused = false;
  cx.tick(200);
  assert.ok(!spare.is_focused(), "once");
});

test("a control that goes after the keyboard has moved on takes nothing with it", () => {
  const { cx, spare, h, draw, open } = hung();
  fire(open(), "on_key_down", { key: "escape" }, cx);
  draw();
  h.back.focused = false; // Tab went on
  cx.tick(200);
  draw([]);
  cx.tick(200);
  assert.ok(!spare.is_focused());
});

test("with no control to hang from, the caller opens its popup", () => {
  const { draw } = hung();
  draw();
  assert.equal(K.hangMenu([{ key: "a", label: "A" }], () => {}), false);
});

test("a menu belongs to the view its control was drawn in, not to the one drawn last", () => {
  const cx = createContext(), a = K.hangState(cx, cx.focus_handle()), b = K.hangState(cx, cx.focus_handle());
  const open = () => K.hangMenu([{ key: "a", label: "Alpha" }], () => {});
  K.hangIn(a);
  const row = K.listRow("mine", t, { title: "Mine", onPress: () => {}, onMenu: open });
  const more = K.button("more", "More", t, open);
  const ways = { "right press": () => fire(row, "on_mouse_down:right", {}, cx),
    "menu key": () => { fire(row, "on_key_up", { key: "tab", modifiers: {} }, cx); fire(row, "on_key_down", { key: "menu", modifiers: {} }, cx); },
    click: () => fire(more, "on_click", { stop_propagation() {} }, cx) };
  for (const [way, run] of Object.entries(ways)) {
    a.open = b.open = false;
    K.hangIn(b); // another view has drawn since
    run();
    assert.deepEqual([a.open, b.open], [true, false], way);
  }
});

test("every control takes a click from every focus state: a press changes nothing in what it is made of", () => {
  const shape = (el) => walk(el).map((e) => `${e.$tag}:${e.$calls.map(([n]) => n).filter((n) => n !== "border_color").join()}`);
  const menu = K.menuState(createContext());
  const all = {
    button: ["p1", () => K.button("p1", "Go", t, () => {})],
    filled: ["p2", () => K.button("p2", "Go", t, () => {}, { kind: "primary" })],
    icon: ["p3", () => K.iconButton("p3", "x", "Close", t, () => {})],
    swatch: ["p4", () => K.swatch("p4", "#f00", "Red", t, false, () => {})],
    toggle: ["p5", () => K.toggle("p5", false, "On", t, () => {})],
    checkbox: ["p6", () => K.checkbox("p6", false, "Pick", t, () => {})],
    segmented: ["p7", () => K.segmented("p7", [["a", "A"], ["b", "B"]], "a", t, () => {})],
    row: ["p8", () => K.listRow("p8", t, { title: "Row", onPress: () => {} })],
    dropdown: ["p9", () => K.dropdown("p9", [["a", "A"]], "a", t, () => {}, { menu })],
    "step row": ["p10", () => K.stepRow("p10", t, { text: "Ran", onPress: () => {} })],
    header: ["p11", () => K.sectionHeader("p11", "Items", t, { open: true, onToggle: () => {} })],
  };
  for (const [name, [id, draw]] of Object.entries(all)) {
    const cx = createContext(), before = draw();
    fire(byId(before, id), "on_mouse_down:left", { position: { x: name.length, y: id.length * 7 } }, cx);
    assert.deepEqual(shape(draw()), shape(before), name);
  }
});

test("a press on a control in a row is the control's: the row's own press is not told", () => {
  const cx = createContext();
  let down = 0;
  const inner = K.iconButton("in-row", "x", "Close", t, () => {});
  const row = K.listRow("holds", t, { title: "Row", trailing: inner, onPress: () => {}, onDown: () => down++ });
  bubble(row, byId(row, "in-row"), "on_mouse_down:left", { position: { x: 3, y: 4 } }, cx);
  assert.equal(down, 0);
  cx.tick(0);
  bubble(row, row, "on_mouse_down:left", { position: { x: 3, y: 4 } }, cx);
  assert.equal(down, 1, "and a later press on the row itself, at the same place, is the row's");
});

// ---- the way back from a dialog ----

const fromDialog = () => {
  const cx = createContext(), spare = cx.focus_handle(), h = K.hangState(cx, spare);
  const draw = (rows = ["a", "b", "c"]) => { K.hangIn(h); return K.stack(rows.map((id) => K.listRow(id, t, { title: id, onPress: () => K.stepOut(), onMenu: () => {} }))); };
  const press = (id) => fire(byId(draw(), id), "on_click", { stop_propagation() {} }, cx);
  const back = () => { K.menuIn(h); K.comeBack(cx); cx.tick(30); };
  const holds = (el, id) => byId(el, id).$calls.some(([n, a]) => n === "track_focus" && a[0] === h.back);
  return { cx, spare, h, draw, press, back, holds };
};

test("a dialog hands the keyboard back to the control that opened it, once", () => {
  const { h, draw, press, back, holds } = fromDialog();
  press("b");
  back();
  assert.ok(holds(draw(), "b"));
  assert.ok(h.back.is_focused());
  h.back.focused = false;
  back();
  assert.ok(!h.back.is_focused());
});

test("when the row a dialog came from is gone, the row beside it takes the keyboard", () => {
  for (const [left, next] of [[["a", "c"], "c"], [["a"], "a"]]) {
    const { cx, spare, h, draw, press, back, holds } = fromDialog();
    press("b");
    back();
    draw(left); h.back.focused = false; // gone, and gpui has let go of the keyboard with it
    cx.tick(200);
    const after = draw(left);
    cx.tick(30);
    assert.ok(holds(after, next), next);
    assert.ok(h.back.is_focused() && !spare.is_focused(), next);
  }
});

test("a dialog's way back is its opener's view's, and a later action drops it", () => {
  const { cx, h, draw, press, back } = fromDialog();
  press("b");
  K.menuIn(K.hangState(cx, cx.focus_handle()));
  K.comeBack(cx); cx.tick(30);
  assert.ok(!h.back.is_focused(), "another view's");
  draw();
  K.button("other", "Other", t, () => {});
  press("a"); // a press that opens a dialog of its own: the way back is now this one's
  back();
  assert.ok(byId(draw(), "a").$calls.some(([n, at]) => n === "track_focus" && at[0] === h.back));
});

test("Escape inside a dialog and its menus is the kit's to close with", () => {
  const cx = createContext();
  let closed = 0;
  const frame = K.dialogFrame("d", t, { state: K.dialogState(cx), title: "T", onClose: () => closed++ });
  fire(frame, "on_action:bots-kit::close", {}, cx);
  assert.equal(closed, 1);
});

test("a filled button that is off reads at 4.5:1 or better, not faded", () => {
  for (const [name, th] of THEMES) {
    const el = byId(K.button("off", "Send", th, () => {}, { kind: "primary", disabled: true }), "off");
    assert.ok(!called(el, "opacity"), `${name}: not faded`);
    const ink = calls(el, "text_color")[0][0], face = walk(el).flatMap((x) => calls(x, "bg")).map((a) => a[0]).at(-1);
    assert.ok(K.contrast(ink, face) >= 4.5, `${name}: ${ink} on ${face}`);
  }
});

// The gallery of the design system: every component of kit.js in every state. It runs only in a
// throwaway Herdr (tests/gallery/setup.mjs) and is never part of the package.
// props(): { page: "controls" | "lists" | "states" | "overlays" | "chat" | "accents" | "live" | "perf",
//            rows?: "<kind>-<count>" (perf), "1" | "2" | "3" (accents) }. "open" opens "modal" (one
//            of the dialogs, by `kind`) in a real overlay.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, TextareaState, Button } from "gpui-base";
import { theme, props, openOverlay, closeOverlay } from "herdr";
import * as K from "./kit.js";
import { picture, ic, spinner, TILES, ORANGE, CLEAR, clip, ago } from "./ui.js";

const LONG = "A very long name that must be cut off before it reaches whatever sits beside it on the row";
const nothing = () => {};

const caption = (t, text) => div().w_full().pt(K.SPACE.sm).text_size(K.TEXT.xs).font_semibold().text_color(t.dim).child(text);
const line = (...kids) => h_flex().w_full().min_w(0).flex_wrap().items_center().gap(K.SPACE.sm).children(kids);
const tagged = (t, text, el) => v_flex().gap(2).items_start().flex_none().child(el).child(div().text_size(K.TEXT.xs).text_color(t.dim).child(text));
const face = (n, size = 20) => picture(["A1", "E1", "M1", "H2"][n % 4], TILES[(n * 3) % TILES.length][1], size);

function controls(v, t) {
  const states = [["rest", {}], ["hover", { show: "hover" }], ["active", { show: "active" }], ["focus", { show: "focus" }], ["disabled", { disabled: true }], ["loading", { loading: true }]];
  const out = [];
  for (const kind of ["primary", "secondary", "ghost", "danger", "destroy"]) {
    out.push(caption(t, `button · ${kind}`), line(...states.map(([name, o]) => tagged(t, name, K.button(`b-${kind}-${name}`, "Save", t, nothing, { kind, ...o })))));
  }
  out.push(caption(t, "button · small, icon, long label"), line(K.button("b-sm", "Small", t, nothing, { size: "sm" }), K.button("b-icon", "New bot", t, nothing, { icon: "plus", kind: "primary" }), K.button("b-long", LONG, t, nothing)));
  out.push(caption(t, "icon button"), line(...[...states, ["selected", { selected: true }]].map(([name, o]) => tagged(t, name, K.iconButton(`i-${name}`, "search", "Search items", t, nothing, o)))));
  out.push(caption(t, "icon button · round, primary (send, stop)"), line(
    K.iconButton("send", "arrow-up", "Send", t, nothing, { kind: "primary", round: true }),
    K.iconButton("send-off", "arrow-up", "Send", t, nothing, { kind: "primary", round: true, disabled: true }),
    K.iconButton("stop", "square", "Stop", t, nothing, { kind: "primary", round: true }),
    K.iconButton("md", "plus", "New chat", t, nothing, { size: "md", kind: "secondary" })));
  out.push(caption(t, "text field · rest, focus, error, disabled, icon, area"),
    K.textField("f-rest", v.f1, t, { label: "Name" }),
    K.textField("f-focus", v.f2, t, { focused: true, label: "Name" }),
    K.textField("f-error", v.f3, t, { error: "Another bot already has that name." }),
    K.textField("f-off", v.f4, t, { disabled: true }),
    K.textField("f-icon", v.f5, t, { icon: "search", trailing: K.iconButton("f-clear", "x", "Clear", t, nothing) }),
    K.textField("f-area", v.area, t, { area: true }));
  out.push(caption(t, "switch"), line(...[["off", false, {}], ["on", true, {}], ["hover", true, { show: "hover" }], ["focus", true, { show: "focus" }], ["disabled", true, { disabled: true }], ["loading", false, { loading: true }]]
    .map(([name, on, o]) => tagged(t, name, K.toggle(`sw-${name}`, on, "Active", t, nothing, o)))));
  const MEM = [["knows", "What it knows"], ["history", "History"], ["file", "Open as file"]];
  out.push(caption(t, "segmented · rest, badge and fill, disabled"),
    line(K.segmented("s1", MEM, "knows", t, nothing)),
    K.segmented("s2", [["home", "Home", 3], ["soul", "Soul"], ["memory", "Memory"], ["settings", "Settings"]], "home", t, nothing, { fill: true }),
    line(K.segmented("s3", [["off", "Off"], ["on", "On"]], "on", t, nothing, { disabled: true })));
  const MODELS = [["", "Default"], ["opus", "Opus"], ["long", LONG]];
  out.push(caption(t, "dropdown · rest, hover, focus, disabled, long"),
    line(K.dropdown("d1", MODELS, "", t, nothing, { menu: v.shut, label: "Model" }), K.dropdown("d2", MODELS, "opus", t, nothing, { menu: v.shut, show: "hover" }),
      K.dropdown("d3", MODELS, "opus", t, nothing, { menu: v.shut, show: "focus" }), K.dropdown("d4", MODELS, "opus", t, nothing, { menu: v.shut, disabled: true })),
    K.dropdown("d5", MODELS, "long", t, nothing, { menu: v.shut, fill: true }));
  out.push(caption(t, "loading keeps the width · rest, loading, rest"), line(K.button("w1", "Save changes", t, nothing), K.button("w2", "Save changes", t, nothing, { loading: true }), K.button("w3", "Save changes", t, nothing),
    K.toggle("w4", true, "Active", t, nothing), K.toggle("w5", true, "Active", t, nothing, { loading: true }), K.toggle("w6", true, "Active", t, nothing)));
  out.push(caption(t, "pill · checkbox"), line(K.pill("p1", "Latest", t, nothing, { icon: "chevron-down" }), K.pill("p2", "1 needs you", t, nothing, { attention: true }), K.pill("p3", "Focus", t, nothing, { show: "focus" }),
    K.checkbox("c-off", false, "Item 1", t, nothing), K.checkbox("c-on", true, "Item 2", t, nothing), K.checkbox("c-focus", true, "Item 3", t, nothing, { show: "focus" }), K.checkbox("c-dis", true, "Item 4", t, nothing, { disabled: true })));
  out.push(caption(t, "Vietnamese"), line(K.button("vi-b", VI, t, nothing), K.button("vi-p", VI, t, nothing, { kind: "primary" })),
    K.segmented("vi-s", [["a", "Ngưỡng"], ["b", "Đặng Quỳnh"], ["c", "Ồ Ẵ Ự Ễ gỹ"]], "a", t, nothing), K.textField("vi-f", v.vi, t, { label: VI }),
    K.dropdown("vi-d", [["a", VI]], "a", t, nothing, { menu: v.shut, fill: true }));
  return out;
}

const VI = "Ồ Ẵ Ự Ễ gỹ ngưỡng Đặng Quỳnh";

function lists(v, t) {
  const trailing = (id) => [K.iconButton(`${id}-done`, "check", "Done", t, nothing), K.iconButton(`${id}-more`, "ellipsis", "More", t, nothing)];
  const rows = [
    ["rest", { leading: face(0), title: "Fix the login redirect", meta: "5m" }],
    ["hover", { leading: face(1), title: "Hover", meta: "5m", show: "hover" }],
    ["active", { leading: face(1), title: "Pressed", show: "active" }],
    ["focus", { leading: face(2), title: "Keyboard focus", show: "focus" }],
    ["selected", { leading: face(2), title: "Selected", selected: true, meta: "1h" }],
    ["strong", { leading: face(3), title: "Unread", strong: true, meta: "now" }],
    ["disabled", { leading: face(3), title: "Disabled", disabled: true }],
    ["long", { leading: face(0), title: LONG, meta: "12d", trailing: trailing("r-long") }],
    ["two", { leading: face(1, 32), title: "Scout", sub: "Replying", meta: "3m" }],
    ["two-long", { leading: face(2, 32), title: LONG, sub: LONG, meta: "3m", trailing: trailing("r-two") }],
    ["two-attention", { leading: face(3, 32), title: "Clerk", sub: "1 needs you", strong: true, subColor: t.foreground, meta: div().size(7).rounded(7).bg(ORANGE) }],
  ];
  return [
    caption(t, "section header · open, folded, hover, plain"),
    K.sectionHeader("h1", "Needs you", t, { open: true, onToggle: nothing, count: 2 }),
    K.sectionHeader("h2", "Closed", t, { open: false, onToggle: nothing, count: 14, note: "3 new" }),
    K.sectionHeader("h2b", "Items", t, { open: true, onToggle: nothing, count: 9, note: "a long note that gives way first, so the title stays whole" }),
    K.sectionHeader("h3", LONG, t, { open: true, onToggle: nothing, show: "hover", action: K.button("h3-all", "Cancel all", t, nothing, { size: "sm" }) }),
    K.sectionHeader("h4", "Automations", t, { action: K.iconButton("h4-add", "plus", "New automation", t, nothing) }),
    caption(t, "list row"),
    v_flex().w_full().gap(K.SPACE.hair).children(rows.map(([name, o]) => (o.meta && typeof o.meta !== "string"
      ? K.listRow(`r-${name}`, t, { ...o, meta: undefined, trailing: o.meta }) : K.listRow(`r-${name}`, t, { onPress: nothing, ...o })))),
    caption(t, "sidebar rows · suggestion mark, unread dot, time on the title's line, nested"),
    v_flex().w_full().gap(K.SPACE.hair).children([
      K.listRow("s-scout", t, { leading: face(0, 32), title: "Scout", sub: "Fixed the redirect and opened a pull request", meta: "5m", accessory: K.count(2, t), trailing: K.iconButton("s-scout-fold", "chevron-down", "Fold Scout", t, nothing), onPress: nothing, selected: true }),
      K.listRow("s-chat", t, { dense: true, indent: 40, muted: true, leading: ic("message-square", K.ICON.sm, t.muted), title: "Release notes", meta: "3h", onPress: nothing }),
      K.listRow("s-worker", t, { dense: true, indent: 40, muted: true, leading: spinner(10, t.working), title: "Worker: run the tests", meta: "2m", onPress: nothing }),
      K.listRow("s-clerk", t, { leading: face(1, 32), title: LONG, sub: LONG, meta: "Yesterday", strong: true, accessory: div().size(6).rounded(6).flex_none().bg(t.foreground), onPress: nothing }),
      K.listRow("s-pick", t, { leading: K.checkbox("s-pick-box", true, "Pick item 12", t, nothing), title: "#12 A row that is picked by its box", meta: "1d", onPress: nothing }),
      K.listRow("s-vi", t, { leading: face(2, 32), title: VI, sub: VI, meta: "Thứ Bảy", onPress: nothing }),
    ]),
    caption(t, "nothing to press · plain elements, no Tab stop"),
    v_flex().w_full().gap(K.SPACE.hair).children([
      K.listRow("x-one", t, { leading: face(0), title: "A row that only says something", meta: "5m" }),
      K.listRow("x-two", t, { leading: face(1, 32), title: "Scout", sub: VI, meta: "3m" }),
      K.stepRow("x-step", t, { text: "Read a file", icon: "file-text" }),
    ]),
    caption(t, "reserve · times stay in one column beside rows with and without a button"),
    v_flex().w_full().gap(K.SPACE.hair).children([
      K.listRow("v-with", t, { title: "With a button", meta: "5m", reserve: K.HEIGHT.sm, trailing: K.iconButton("v-with-more", "ellipsis", "More", t, nothing), onPress: nothing }),
      K.listRow("v-without", t, { title: "Without one", meta: "12d", reserve: K.HEIGHT.sm, onPress: nothing }),
    ]),
    K.sectionHeader("h-vi", "Việc đang chờ Đặng Quỳnh", t, { open: true, onToggle: nothing, count: 3, note: "Ự Ễ mới" }),
    caption(t, "card · plain, attention, warn, danger"),
    K.card("c1", t, { title: "New bot: Releaser", leading: ic("sparkles", K.ICON.md, t.muted), note: "Proposed by Scout",
      children: [div().min_w(0).text_size(K.TEXT.sm).text_color(t.muted).child("Watches the CI of your projects and says when a release is ready.")],
      actions: [K.button("c1-no", "Not now", t, nothing, { kind: "ghost" }), K.button("c1-yes", "Create bot", t, nothing, { kind: "primary" })] }),
    K.card("c2", t, { tone: "attention", title: "Scout asks for permission",
      children: [div().min_w(0).p(K.SPACE.sm).rounded(K.RADIUS.md).bg(t.background).text_size(K.TEXT.sm).text_color(t.muted).child("Bash: npm test -- --watch")],
      actions: [K.button("c2-open", "Open terminal", t, nothing), K.button("c2-no", "Deny", t, nothing), K.button("c2-yes", "Allow once", t, nothing, { kind: "primary" })] }),
    K.card("c3", t, { tone: "warn", title: "Claude Code hit its usage limit. It resets at 5:00 PM.", children: [div().min_w(0).text_size(K.TEXT.sm).text_color(t.muted).child("Scout continues by itself then.")] }),
    K.card("c-vi", t, { title: VI, note: "Ễ gỹ", children: [div().min_w(0).text_size(K.TEXT.sm).child(VI)], actions: [K.button("c-vi-ok", "Đồng ý", t, nothing, { kind: "primary" })] }),
    K.card("c4", t, { tone: "danger", title: LONG, actions: [K.button("c4-del", "Delete bot…", t, nothing, { kind: "danger", icon: "trash" })] }),
  ];
}

const MENU = [{ header: "Scout" }, { key: "rename", label: "Rename", icon: "pencil" }, { key: "pause", label: "Pause", icon: "pause" },
  { key: "sorted", label: "Sort by name", checked: true }, { key: "off", label: "Move to folder…", disabled: true }, { separator: true },
  { key: "chat", label: "New chat", hint: "A separate topic with the same memory" }, { key: "del", label: "Delete…", icon: "trash", danger: true }];

function states(v, t) {
  const box = (...kids) => v_flex().w_full().min_w(0).flex_none().rounded(K.RADIUS.lg).border_1().border_color(t.border).children(kids);
  return [
    caption(t, "loading · spinner, skeleton rows"), box(K.loadingState(t)), box(K.loadingState(t, { rows: 3 })),
    caption(t, "empty"), box(K.emptyState(t, { icon: "book-open", title: "No facts saved yet", body: "What the bot learns about you and your work is kept here.", actions: [K.button("e-add", "Add one", t, nothing)] })),
    caption(t, "error · state, banner"), box(K.errorState("err", t, "Couldn't read MEMORY.md: permission denied.", nothing)),
    K.errorBanner("banner", t, "Upkeep didn't finish: the agent stopped before it answered.", { retry: nothing, dismiss: nothing }),
    box(K.emptyState(t, { title: VI, body: VI })), box(K.errorState("err-vi", t, VI, nothing)), K.errorBanner("banner-vi", t, VI, { retry: nothing }),
    caption(t, "toast"),
    v_flex().w_full().flex_none().children(K.toastRow(t, { now: { n: 3, text: VI, undo: nothing } })),
    v_flex().w_full().flex_none().children(K.toastRow(t, { now: { n: 1, text: "Deleted “Nightly digest”", undo: nothing } })),
    v_flex().w_full().flex_none().children(K.toastRow(t, { now: { n: 2, text: `Moved ${LONG} to Done` } })),
    caption(t, "popup menu · highlight on Pause"), K.menuList("m", MENU, t, { menu: v.shown, onPick: nothing }),
    caption(t, "dialog frame · body scrolls, foot stays"),
    div().w_full().h(240).flex_none().rounded(K.RADIUS.lg).border_1().border_color(t.border).overflow_hidden().child(K.dialogFrame("dlg", t, {
      state: v.dialog.group, title: "New group", detail: "Bots in a group share one room.", onClose: nothing, hint: "Pick 2 or more bots",
      body: [K.field(t, "Members"), ["Scout", "Clerk", "Smith", "Releaser", "Planner"].map((name, n) => K.listRow(`dlg-${name}`, t, { leading: face(n), title: name, selected: n === 1, onPress: nothing }))],
      actions: [K.button("dlg-no", "Cancel", t, nothing), K.button("dlg-yes", "Create", t, nothing, { kind: "primary", disabled: true })] })),
  ];
}

// ---- menus and dialogs that have to fit ----

const THIRTY = Array.from({ length: 30 }, (_, n) => ({ key: `o${n}`, label: `Option ${n + 1}${n === 2 ? " " + VI : ""}` }));
const GROUPS = [{ header: "Agent" }, { key: "a-claude", label: "Claude Code", checked: true }, { key: "a-codex", label: "Codex" }, { separator: true },
  { header: "Model" }, { key: "m-default", label: "Default", checked: true }, { key: "m-opus", label: "Opus", hint: VI }, { separator: true },
  { header: "Effort" }, { key: "e-low", label: "Low" }, { key: "e-high", label: "High", checked: true }];

function overlays(v, t) {
  const frame = (h, el) => div().w_full().when(h > 0, (x) => x.h(h)).flex_none().rounded(K.RADIUS.lg).border_1().border_color(t.border).overflow_hidden().child(el);
  const names = (id, n) => Array.from({ length: n }, (_, i) => K.listRow(`${id}-${i}`, t, { leading: face(i), title: i === 1 ? VI : `Template ${i + 1}`, onPress: nothing }));
  return [
    caption(t, "dialog sized by its content (fit 160) · scrolls"),
    frame(0, K.dialogFrame("fit", t, { state: v.dialog.fit, title: "New bot", detail: VI, onClose: nothing, fit: 160, body: [names("fit", 12)],
      actions: [K.button("fit-no", "Cancel", t, nothing), K.button("fit-yes", "Create", t, nothing, { kind: "primary" })] })),
    caption(t, "dialog foot · lead, hint and two actions wrap"),
    frame(230, K.dialogFrame("three", t, { title: "Edit “Nightly digest”", onClose: nothing, hint: "Runs every day at 21:00", state: v.dialog.three, body: [names("three", 2)],
      lead: K.button("three-del", "Delete…", t, nothing, { kind: "danger", icon: "trash" }),
      actions: [K.button("three-no", "Cancel", t, nothing), K.button("three-run", "Save and run now", t, nothing), K.button("three-yes", "Save", t, nothing, { kind: "primary" })] })),
    caption(t, "dialog with a header of its own"),
    frame(300, K.dialogFrame("hero", t, { state: v.dialog.hero, title: "New bot", onClose: nothing,
      hero: v_flex().w_full().flex_none()
        .child(h_flex().h(64).px(K.SPACE.lg).items_center().bg(TILES[0][1]).child(div().text_size(K.TEXT.lg).font_semibold().text_color("#18181b").child("New bot")))
        .child(h_flex().mt(-20).px(K.SPACE.lg).gap(K.SPACE.sm).items_end().child(div().p(3).rounded(K.RADIUS.lg).bg(t.surface).child(face(2, 48)))
          .child(K.button("hero-pic", "Change picture", t, nothing, { kind: "ghost", size: "sm" }))),
      body: [K.field(t, "Name", K.textField("hero-name", v.f1, t, { label: "Name" }))], actions: [K.button("hero-ok", "Create", t, nothing, { kind: "primary" })] })),
    caption(t, "dialog with tools, a fixed row and a second pane"),
    frame(300, K.dialogFrame("two", t, { state: v.dialog.two, title: "Bot templates", onClose: nothing, tools: [K.button("two-blank", "Blank bot", t, nothing)],
      top: div().flex_1().min_w(0).child(K.textField("two-search", v.f5, t, { icon: "search", label: "Search templates" })),
      body: [names("two", 8)], aside: { width: 150, children: [K.field(t, "Watches", div().min_w(0).text_size(K.TEXT.sm).child(VI)),
        K.field(t, "Does", div().min_w(0).text_size(K.TEXT.sm).child("Reviews each pull request and lists the risky changes."))] } })),
    caption(t, "grouped menu"), line(K.popMenu("model", "Claude · Default · High", t, { items: GROUPS, menu: v.shut, onPick: nothing })),
    K.menuList("groups", GROUPS, t, { menu: v.rest, onPick: nothing }),
    caption(t, "30 options · stops at 320 and scrolls"), K.menuList("thirty", THIRTY, t, { menu: v.shown, onPick: nothing }),
  ];
}

// ---- a chat ----

function chat(v, t) {
  return [
    line(K.tab("t-main", "Chat", t, { selected: true, onPress: nothing }), K.tab("t-two", "Release notes", t, { badge: 1, onPress: nothing })),
    line(K.tab("t-vi", VI, t, { selected: true, onPress: nothing, onClose: nothing }), K.tab("t-three", "Ngưỡng", t, { onPress: nothing })),
    K.message("m-own", t, { own: true, caption: "Updated soul applied", children: [div().min_w(0).child("Sửa lỗi đăng nhập giúp mình: Ồ Ẵ Ự Ễ gỹ ngưỡng Đặng Quỳnh.")] }),
    K.message("m-pending", t, { own: true, faint: true, children: [div().min_w(0).child("Still being sent")] }),
    caption(t, "a turn, part by part"),
    v_flex().w_full().min_w(0).children([
      K.stepRow("st-live", t, { leading: [face(0), spinner(12, t.working)], text: "Working for 12s" }),
      K.stepRow("st-head", t, { leading: face(0), text: "Worked for 2m 14s", open: true, onPress: nothing }),
      K.stepRow("st-read", t, { text: "Read auth/redirect.ts", icon: "file-text", meta: "1s", indent: 20, onPress: nothing }),
      K.stepRow("st-long", t, { text: LONG, icon: "check", indent: 20 }),
      K.stepRow("st-vi", t, { text: VI, icon: "lightbulb", indent: 20 }),
      K.stepRow("st-item", t, { text: "Added", say: "Added item 3", icon: "list-todo", after: [K.chip(t, "#3 Fix the login redirect"), div().flex_none().child("to Done")], onPress: nothing }),
      K.note("nt-mail", t, { icon: "mail", title: "From Clerk · question", body: "Bạn có muốn mình gộp các thay đổi này vào bản phát hành thứ Bảy không? Ngưỡng Đặng Quỳnh." }),
      K.note("nt-worker", t, { icon: "git-branch", title: "Worker #3 finished", body: "Ran the whole suite on the branch. Everything passed except two tests that need a network.", onPress: nothing }),
      K.note("nt-failed", t, { icon: "calendar-clock", title: "Backup couldn't finish · 21:30", body: "The disk is full.", tone: "danger", footer: "Scout hasn't read this yet. It goes with your next message." }),
      K.note("nt-marked", t, { icon: "list-todo", title: ["You marked", K.chip(t, "#1 Redirect"), K.chip(t, "#2 Release notes"), "done"] }),
      K.note("nt-error", t, { body: "A tool failed: npm test exited with code 1.", tone: "danger" }),
    ]),
    caption(t, "a room's answer"),
    K.message("m-bot", t, { face: face(0, 24), name: "Scout", meta: "5:46 PM", action: K.button("m-reply", "Reply", t, nothing, { kind: "ghost", size: "sm", icon: "corner-up-left" }), children: [
      div().min_w(0).child("Lỗi nằm ở chỗ chuyển hướng sau khi đăng xuất. Đã sửa và thêm kiểm thử."),
      K.card("m-result", t, { tone: "info", title: "Pull request #128", children: [div().min_w(0).text_size(K.TEXT.sm).child(VI)], actions: [K.button("m-open", "Open", t, nothing)] }),
    ], actions: [K.button("m-again", "Try again", t, nothing, { size: "sm", kind: "ghost", icon: "refresh-cw" })] }),
    h_flex().w_full().justify_center().child(K.pill("latest", "Latest", t, nothing, { icon: "chevron-down" })),
    K.composer("comp", v.msg, t, { label: "Message Scout", toolbar: [K.iconButton("comp-add", "plus", "Attach a file", t, nothing),
      K.popMenu("comp-model", "Claude · High", t, { items: GROUPS, menu: v.shut, onPick: nothing }), div().flex_1(),
      K.iconButton("comp-send", "arrow-up", "Send", t, nothing, { kind: "primary", round: true })] }),
    K.composer("comp-glow", v.msg2, t, { glow: true, toolbar: [div().flex_1(), K.iconButton("comp-stop", "square", "Stop", t, nothing, { kind: "primary", round: true })] }),
  ];
}

// ---- Vietnamese, pixel by pixel: tests/gallery/accents.mjs reads the screenshot ----

// Text black and everything behind it white, so the only dark pixels are letters.
const inked = (t) => ({ ...t, background: "#ffffff", canvas: "#ffffff", surface: "#ffffff", popover: "#ffffff", raised: "#ffffff", hover: "#ffffff00", selected: "#ffffff00",
  border: "#ffffff00", input: "#ffffff00", solid: "#ffffff", solid_foreground: "#000000", foreground: "#000000", muted: "#000000", dim: "#000000", accent: "#000000", accent_foreground: "#000000", ansi1: "#000000", ansi3: "#000000" });
const LONGVI = `${VI} · ${VI}`;
// [name, the text's size and weight, the component, band height, which run of ink to read]
function cases(v, t) {
  const one = (items) => K.menuList(`vm-${items[0].key ?? "h"}`, items, t, { menu: v.rest, onPick: nothing, width: 240 });
  const row = (id, o) => K.listRow(id, t, o);
  const frame = (o) => K.dialogFrame(`vd-${o.id}`, t, { state: v.dialog[o.id], title: " ", ...o });
  const toast = () => v_flex().w_full().children(K.toastRow(t, { now: { n: 9, text: VI } }));
  return [
    ["control: truncate() in a Button", 13, "normal", Button.new("v-bad").flex().items_center().h(28).text_size(13).child(div().truncate().child(VI))],
    ["button", 12, "medium", K.button("v-b", VI, t, nothing).max_w(230)],
    ["button small", 12, "medium", K.button("v-bs", VI, t, nothing, { size: "sm" }).max_w(230)],
    ["button long", 12, "medium", K.button("v-bl", LONGVI, t, nothing).max_w(230)],
    ["button primary", 12, "medium", K.button("v-bp", VI, t, nothing, { kind: "primary" }).max_w(230)],
    ["pill", 12, "medium", K.pill("v-p", VI, t, nothing).max_w(230)],
    ["segmented", 12, "medium", K.segmented("v-s", [["a", VI]], "a", t, nothing)],
    ["dropdown", 12, "normal", K.dropdown("v-d", [["a", VI]], "a", t, nothing, { menu: v.shut, fill: true })],
    ["dropdown long", 12, "normal", K.dropdown("v-dl", [["a", LONGVI]], "a", t, nothing, { menu: v.shut, fill: true })],
    ["menu item", 12, "normal", one([{ key: "i", label: VI }])],
    ["menu item long", 12, "normal", one([{ key: "il", label: LONGVI }])],
    ["menu header", 11, "semibold", one([{ header: VI }])],
    ["menu hint", 11, "normal", one([{ key: "n", label: " ", hint: LONGVI }])],
    ["row title", 13, "normal", row("v-r", { title: VI, onPress: nothing })],
    ["row title long", 13, "normal", row("v-rl", { title: LONGVI, onPress: nothing })],
    ["row strong", 13, "semibold", row("v-rs", { title: VI, strong: true, onPress: nothing })],
    ["row two, title", 13, "normal", row("v-rt", { title: LONGVI, sub: " ", onPress: nothing }), 56],
    ["row two, sub", 12, "normal", row("v-ru", { title: " ", sub: LONGVI, onPress: nothing }), 56],
    ["row meta", 11, "normal", row("v-rm", { title: " ", meta: VI, onPress: nothing })],
    ["row dense", 12, "normal", row("v-rd", { title: LONGVI, dense: true, onPress: nothing })],
    ["section header", 12, "semibold", K.sectionHeader("v-h", LONGVI, t, { open: true, onToggle: nothing })],
    ["section note", 11, "normal", K.sectionHeader("v-hn", " ", t, { note: LONGVI })],
    ["step", 12, "normal", K.stepRow("v-st", t, { text: LONGVI, onPress: nothing })],
    ["tab", 12, "medium", K.tab("v-tab", LONGVI, t, { selected: true, onPress: nothing })],
    ["card title", 13, "semibold", K.card("v-c", t, { title: VI }), 64],
    ["card note", 11, "normal", K.card("v-cn", t, { title: " ", note: VI }), 64],
    ["message name", 12, "semibold", K.message("v-mn", t, { name: LONGVI })],
    ["message meta", 11, "normal", K.message("v-mm", t, { name: " ", meta: VI })],
    ["message own", 13, "normal", K.message("v-mo", t, { own: true, children: [div().min_w(0).child("Ồ Ẵ Ự Ễ gỹ ngưỡng")] }), 56],
    ["dialog title", 15, "semibold", frame({ id: "t", title: "Ồ Ẵ Ự Ễ gỹ ngưỡng" }), 60],
    ["dialog detail", 12, "normal", frame({ id: "d", detail: VI }), 90],
    ["dialog hint", 12, "normal", frame({ id: "h", hint: VI, lead: div() }), 110],
    ["empty title", 15, "semibold", K.emptyState(t, { title: VI }), 84, "first"],
    ["empty body", 12, "normal", K.emptyState(t, { body: VI }), 84],
    ["error state", 12, "normal", K.errorState("v-es", t, VI), 84],
    ["error banner", 12, "normal", K.errorBanner("v-eb", t, VI).border_color("#ffffff00")],
    ["toast", 12, "normal", toast(), 56],
    ["field", 13, "normal", K.textField("v-f", v.vi, t)],
    ["field disabled", 13, "normal", K.textField("v-fd", v.vi2, t, { disabled: true })],
    ["field area", 13, "normal", K.textField("v-fa", v.viArea, t, { area: true }), 96],
    ["field error", 11, "normal", K.textField("v-fe", v.blank, t, { error: VI }), 76, "last"],
    ["composer", 13, "normal", K.composer("v-co", v.viComp, t), 96],
    ["row plain title", 13, "normal", row("v-xr", { title: VI })],
    ["row plain two, sub", 12, "normal", row("v-xs", { title: " ", sub: LONGVI }), 56],
    ["row beside a mark", 13, "normal", row("v-xh", { title: LONGVI, accessory: div(), hug: true, onPress: nothing })],
    ["turn header", 12, "normal", K.stepRow("v-th", t, { text: LONGVI, open: true, onPress: nothing })],
    ["chip", 12, "normal", K.chip(t, LONGVI, { max: 220 })],
    ["note title", 13, "normal", K.note("v-nt", t, { title: LONGVI })],
    ["note title, pressed", 13, "normal", K.note("v-np", t, { title: LONGVI, onPress: nothing })],
    ["note body", 12, "normal", K.note("v-nb", t, { body: VI })],
    ["note footer", 11, "normal", K.note("v-nf", t, { footer: VI })],
    ["own caption", 11, "normal", K.message("v-mc", t, { own: true, caption: VI })],
    ["field caption", 11, "semibold", K.field(t, VI)],
  ];
}

function accents(v, t) {
  const all = cases(v, t), part = Number(props()?.rows) || 1, per = Math.ceil(all.length / 3);
  const from = (part - 1) * per, mine = all.slice(from, from + per);
  // The reader takes the list from the log; the colored strip tells it where each band is.
  if (props()?.block === "wide") console.log(`GALLERY accents ${JSON.stringify(mine.map(([name, , , , , pick]) => [name, pick ?? "all"]))}`);
  const weight = { normal: (x) => x, medium: (x) => x.font_medium(), semibold: (x) => x.font_semibold() };
  return [v_flex().w_full().flex_none().children(mine.map(([name, size, bold, el, h = 48], i) =>
    h_flex().w_full().h(h).flex_none().items_center()
      .child(div().flex_none().w(4).h(h - 4).bg(i % 2 ? "#00ff00" : "#00ffff"))
      .child(div().flex_none().w(4))
      .child(div().flex_none().w(240).child(el))
      .child(div().flex_none().w(16))
      .child(weight[bold](div().flex_none().w(230).whitespace_nowrap().text_size(size)).child(name === "message own" ? "Ồ Ẵ Ự Ễ gỹ ngưỡng" : VI))))];
}

// The components with their real behaviour, for checking pointer and keys by hand.
function live(v, t) {
  const said = (text) => (cx) => { v.log = [...v.log.slice(-5), text]; console.log(`GALLERY ${text}`); cx?.notify(); };
  const opts = [["", "Default"], ["opus", "Opus"], ["sonnet", "Sonnet"]];
  return [
    div().w_full().text_size(K.TEXT.sm).text_color(t.muted).child(`did: ${v.log.join(", ")}`),
    line(K.button("live-a", "First", t, (cx) => said("first")(cx)), K.button("live-b", "Second", t, (cx) => said("second")(cx)),
      K.iconButton("live-i", "search", "Search items", t, (cx) => said("search")(cx)),
      K.button("live-off", "Disabled", t, (cx) => said("disabled pressed")(cx), { disabled: true })),
    line(K.toggle("live-sw", v.on, "Active", t, (next, cx) => { v.on = next; said(`switch ${next}`)(cx); }),
      K.segmented("live-seg", opts, v.pick, t, (key, cx) => { v.pick = key; said(`segment ${key || "default"}`)(cx); }),
      K.dropdown("live-drop", opts, v.model, t, (key, cx) => { v.model = key; said(`model ${key || "default"}`)(cx); }, { menu: v.menu, label: "Model" })),
    K.textField("live-field", v.live, t, { focused: v.focused }),
    K.listRow("live-row", t, { leading: face(0), title: "Press me, or my button", onPress: (cx) => said("row")(cx), onMenu: (cx) => said("row menu")(cx),
      trailing: K.iconButton("live-row-btn", "check", "Done", t, (cx) => said("row button")(cx)) }),
    K.sectionHeader("live-head", "Folds", t, { open: v.open, onToggle: (cx) => { v.open = !v.open; said("fold")(cx); } }),
    line(K.button("live-toast", "Show toast", t, (cx) => K.showToast(v.toast, cx, { text: "Deleted “Nightly digest”", undo: said("undone") }))),
    v_flex().w_full().flex_none().h(48).children(K.toastRow(t, v.toast)),
    line(K.popMenu("live-groups", "Grouped", t, { items: GROUPS, menu: v.groups, onPick: (x, cx) => said(x.key)(cx) }),
      K.dropdown("live-thirty", THIRTY.map((o) => [o.key, o.label]), v.long, t, (key, cx) => { v.long = key; said(key)(cx); }, { menu: v.longMenu, label: "Option" }),
      K.checkbox("live-check", v.checked, "Pick", t, (next, cx) => { v.checked = next; said(`check ${next}`)(cx); }),
      K.tab("live-tab", "Chat", t, { selected: true, onPress: (cx) => said("tab")(cx), onClose: (cx) => said("tab closed")(cx) })),
    K.listRow("live-pick", t, { leading: K.checkbox("live-pick-box", false, "Pick row", t, (n, cx) => said("row box")(cx)), title: "A row with a box in front", onPress: (cx) => said("pick row")(cx), onMenu: (cx) => said("pick menu")(cx) }),
    v_flex().w_full().flex_none().rounded(K.RADIUS.lg).border_1().border_color(t.border).overflow_hidden().child(K.dialogFrame("live-fit", t, { state: v.dialog.live, title: "Fit", fit: 100,
      body: Array.from({ length: 8 }, (_, i) => div().flex_none().child(`Line ${i + 1}`)), actions: [K.button("live-fit-ok", "OK", t, (cx) => said("ok")(cx), { kind: "primary" })] })),
  ];
}

// ---- inside a real overlay: the window decides the height ----

const OVERLAYS = { fit: "Long form", hero: "Hero", two: "Two panes", list: "Bare menu" };
const ACTIONS = [{ header: "Bot" }, { key: "rename", label: "Rename" }, { key: "delete", label: "Delete…", danger: true }, { separator: true },
  { key: "new", label: "New chat" }, { key: "copy", label: "Duplicate" }];
const ran = (what, cx) => { console.log(`GALLERY modal ran ${what}`); cx?.notify(); };

function open(v, t) {
  return Object.entries(OVERLAYS).map(([kind, label]) => K.button(`open-${kind}`, label, t,
    () => openOverlay({ mod: "bots-gallery", props: { page: "modal", kind }, kind: "dialog", width: kind === "two" ? 560 : 440 })));
}

function modal(v, t) {
  const { kind, overlay } = props(), close = () => closeOverlay(overlay);
  const row = (i) => K.listRow(`m-row-${i}`, t, { leading: face(i), title: i === 1 ? VI : `Item ${i + 1}`, onPress: (cx) => ran(`row ${i + 1}`, cx) });
  const rows = (n) => Array.from({ length: n }, (_, i) => row(i));
  const actions = [K.button("m-cancel", "Cancel", t, () => ran("cancel")), K.button("m-ok", "Create", t, () => ran("create"), { kind: "primary" })];
  const more = K.popMenu("m-menu", "More", t, { items: ACTIONS, menu: v.menu, onPick: (x, cx) => ran(x.key, cx) });
  if (kind === "list") return v_flex().w_full().max_h_full().min_h(0).p(K.SPACE.md).gap(K.SPACE.sm).bg(t.surface)
    .child(K.menuList("m-list", ACTIONS, t, { menu: v.bare, onPick: (x, cx) => ran(x.key, cx), onClose: close, fill: true }));
  if (kind === "hero") return K.dialogFrame("m", t, { state: v.dialog.live, title: "New bot", onClose: close, fit: 360,
    hero: v_flex().w_full().flex_none()
      .child(h_flex().h(64).px(K.SPACE.lg).items_center().bg(TILES[0][1]).child(div().text_size(K.TEXT.lg).font_semibold().text_color("#18181b").child("New bot")))
      .child(h_flex().mt(-20).px(K.SPACE.lg).child(div().p(3).rounded(K.RADIUS.lg).bg(t.surface).child(face(2, 48)))),
    body: [K.field(t, "Name", K.textField("m-name", v.f1, t, { label: "Name" })), rows(8)], actions });
  if (kind === "two") return K.dialogFrame("m", t, { state: v.dialog.live, title: "Bot templates", onClose: close, fit: 360, tools: [more],
    body: [rows(14)], aside: { width: 200, children: Array.from({ length: 12 }, (_, i) => K.button(`m-side-${i}`, `Watch ${i + 1}`, t, () => ran(`watch ${i + 1}`))) }, actions });
  return K.dialogFrame("m", t, { state: v.dialog.live, title: "New bot", detail: VI, onClose: close, fit: 360, hint: "Pick what it can read",
    lead: K.button("m-del", "Delete…", t, () => ran("DELETE"), { kind: "danger" }),
    body: [K.textField("m-field", v.live, t, { label: "Name", focused: v.focused }), more, rows(14)], actions });
}

// ---- what rows cost: the kit's against the hand-made ones the screens draw today ----
// The page draws one list 10 times a second; run the app with HERDR_APP_BENCH=<file> and read its
// script_ms / scripts and materialize_ms / materialize. --rows <kind>-<count>, e.g. kit2-240.

const listed = (n) => Array.from({ length: n }, (_, i) => ({ n: i + 1, title: `Item ${i + 1}: fix the login redirect after sign-out`, mtime: Date.now() - i * 90000 }));
const dot = (t) => h_flex().size(14).flex_none().items_center().justify_center().child(div().size(10).rounded(10).border(2).border_color(t.working));
const SUB = "Fixed the redirect and opened a pull request";
const ROWS = {
  // One line, pressable, with a menu; today: home.js itemRow at rest.
  kit: (t, i) => K.listRow(`item-${i.n}`, t, { leading: [dot(t), div().flex_none().text_size(K.TEXT.sm).text_color(t.dim).child(`#${i.n}`)], title: i.title, meta: ago(i.mtime), onPress: nothing, onMenu: nothing }),
  hand: (t, i) => h_flex().id(`item-${i.n}`).h(32).px(8).gap(8).flex_none().items_center().rounded(6).cursor_pointer().bg(CLEAR).hover((s) => s.bg(t.hover))
    .on_mouse_down("right", nothing).on_hover(nothing).on_click(nothing)
    .child(dot(t))
    .child(div().flex_none().text_size(12).text_color(t.dim).child(`#${i.n}`))
    .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(i.title))
    .child(div().flex_none().text_size(10.5).text_color(t.dim).child(ago(i.mtime))),
  // Two lines and a button at the end; today: side.js botRow at rest, without its hover card.
  kit2: (t, i) => K.listRow(`b-${i.n}`, t, { leading: face(i.n, 32), title: i.title, sub: SUB, meta: ago(i.mtime), trailing: K.iconButton(`bf-${i.n}`, "chevron-right", "Unfold", t, nothing), onPress: nothing, onMenu: nothing }),
  hand2: (t, i) => h_flex().id(`b-${i.n}`).h(44).pl(6).gap(8).flex_none().items_center().rounded(8).cursor_pointer().bg(CLEAR).hover((s) => s.bg(t.hover))
    .on_click(nothing).on_mouse_down("left", nothing).on_mouse_down("right", nothing).on_hover(nothing)
    .child(face(i.n, 32))
    .child(v_flex().flex_1().min_w(0).child(h_flex().gap(6).items_center().child(div().flex_1().min_w(0).text_size(13).text_color(t.muted).font_medium().child(div().truncate().child(i.title))).child(div().flex_none().text_size(10.5).text_color(t.dim).child(ago(i.mtime))))
      .child(div().text_size(12).truncate().text_color(t.muted).child(SUB)))
    .child(h_flex().id(`bf-${i.n}`).w(20).h_full().flex_none().items_center().justify_center().rounded(6).hover((s) => s.bg(t.hover)).tooltip("Unfold").on_click(nothing).child(ic("chevron-right", 12, t.dim))),
  // A line nothing happens on; today: a turn's step in panel.js.
  step: (t, i) => K.stepRow(`s-${i.n}`, t, { text: i.title, indent: 20 }),
  hstep: (t, i) => h_flex().pl(28).py(2).gap(8).items_center().text_size(12).text_color(t.dim).child(div().truncate().child(i.title)),
};
function perf(v, t) {
  const [kind, n] = String(props()?.rows).split("-"), row = ROWS[kind] ?? ROWS.kit;
  v.list ??= listed(Number(n) || 60);
  v.drawn = (v.drawn ?? 0) + 1;
  return [div().text_size(K.TEXT.sm).child(`${v.list.length} ${kind} rows · draw ${v.drawn}`), v_flex().w_full().flex_none().gap(K.SPACE.hair).children(v.list.map((i) => row(t, i)))];
}

const PAGES = { controls, lists, states, overlays, chat, accents, live, perf, open, modal };

export default class Gallery extends View {
  init(_props, cx) {
    const field = (value, placeholder = "") => InputState.new({ value, placeholder });
    this.f1 = field("", "Name"); this.f2 = field("Scout"); this.f3 = field("Scout"); this.f4 = field("Scout"); this.f5 = field("", "Search templates");
    this.live = field("", "Type here");
    this.live.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.live.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    this.area = TextareaState.new({ placeholder: "Who it is and what it does" });
    this.area.set_auto_grow(3, 6);
    this.shut = K.menuState(cx); this.menu = K.menuState(cx); this.rest = K.menuState(cx); this.groups = K.menuState(cx); this.longMenu = K.menuState(cx); this.footMenu = K.menuState(cx);
    this.shown = K.menuState(cx); this.shown.at = 2; this.shown.keys = true;
    this.vi = field(VI); this.vi2 = field(VI); this.blank = field(""); this.viArea = TextareaState.new({ value: VI }); this.viComp = TextareaState.new({ value: VI });
    this.msg = TextareaState.new({ placeholder: "Message Scout" }); this.msg2 = TextareaState.new({ value: VI });
    this.long = "o0"; this.checked = false; this.foot = "a";
    this.toast = K.toastState();
    this.bare = K.menuState(cx);
    // Only the dialog of a real overlay takes the keyboard; the framed ones on a page don't.
    this.dialog = Object.fromEntries(["group", "fit", "three", "hero", "two", "live", "t", "d", "h"].map((id) => [id, K.dialogState(cx, { focus: id === "live" && props()?.page === "modal" ? undefined : false })]));
    // A bare list is given the keyboard by its view.
    if (props()?.kind === "list") cx.timer.after(100, () => this.bare.focus.focus());
    this.log = []; this.on = true; this.open = true; this.pick = ""; this.model = ""; this.focused = false;
    cx.timer.every(100, (cx) => { if (props()?.page === "perf") cx.notify(); });
  }

  render() {
    const name = props()?.page, t = name === "accents" ? inked(theme()) : theme(), page = PAGES[name] ?? controls;
    // In an overlay the dialog is all there is.
    if (name === "modal") return page(this, t);
    const root = v_flex().id("gallery").size_full().bg(t.background).text_color(t.foreground).text_size(K.TEXT.md)
      .child(v_flex().id(`gallery-${name}`).flex_1().min_h(0).w_full().overflow_y_scrollbar().p(K.SPACE.md).gap(K.SPACE.sm).children(page(this, t)));
    // A dropdown at the window's foot, outside the scrolling part.
    if (name === "overlays" || name === "live") root.child(h_flex().w_full().flex_none().px(K.SPACE.md).py(K.SPACE.sm).gap(K.SPACE.sm)
      .child(K.dropdown("foot", [["a", "At the foot"], ["b", "Opens upward"], ["c", VI]], this.foot, t, (key, cx) => { this.foot = key; console.log(`GALLERY foot ${key}`); cx.notify(); }, { menu: this.footMenu, label: "Foot" })));
    return root;
  }
}

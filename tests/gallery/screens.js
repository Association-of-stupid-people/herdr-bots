// The find, automation and chat screens with hard data. Only in a throwaway Herdr
// (tests/gallery/screens-setup.mjs); never part of the package.
// props(): { page: "find" | "auto" | "chats" | "time" | "live", rows?: which state (see each page);
// live: which screen, on the real modules (screens-live.js). "open": a button that shows that live
// screen in a real overlay, as the app will.

import { View } from "gpui-kit";
import { v_flex } from "gpui-base";
import { theme, props, openOverlay } from "herdr";
import * as K from "./kit.js";
import * as Find from "./find.js";
import { findState, findReset, findView } from "./findview.js";
import { autoState, autoEdit, autoView } from "./autoview.js";
import { chatsState, chatsView } from "./chatsview.js";
import { live } from "./screens-live.js";
import { written } from "./undo.js";
import { flush } from "./unsaved.js";

const VI = "Ồ Ẵ Ự Ễ gỹ ngưỡng Đặng Quỳnh";
const NOW = Date.now(), H = 3600000;
const say = (what) => async (...a) => console.log(`GALLERY ${what} ${a.filter((x) => typeof x === "string" || typeof x === "boolean").join(" ")}`);

// ---- find ----

const NAMES = ["Scout", "Thư ký Đặng Quỳnh", "Release manager", "Kế toán", "Người viết bản tin hằng tuần cho cả công ty"];
function world(many = 0) {
  const bots = NAMES.map((name, i) => ({ slug: `b${i}`, name, paused: i === 3, look: { focus: i === 0 ? "Reads the logs" : "Lo việc giấy tờ" }, chats: [{ id: "c1", title: "Kế hoạch phát hành thứ Bảy", agent: "claude" }, { id: "c2", title: "Sửa lỗi đăng nhập", agent: "claude" }], closed: [], rooms: [] }));
  const items = { b0: [{ n: 12, title: "Sửa lỗi chuyển hướng sau khi đăng xuất", status: "needs_you", mtime: NOW - H }, { n: 9, title: "Write the release notes", status: "in_progress", mtime: NOW - 5 * H }] };
  for (let i = 0; i < many; i++) (items.b1 ??= []).push({ n: 100 + i, title: `Báo cáo số ${i} về việc đối soát công nợ quý ${1 + (i % 4)}`, status: "todo", mtime: NOW - i * H });
  return { bots, items, groups: [{ id: "g1", name: "Nhóm phát hành", members: ["b0", "b2"] }], templates: [{ id: "t1", name: "Trợ lý nghiên cứu", line: "Đọc và tóm tắt" }], shortcuts: { new: "ctrl-shift-n" } };
}

// ---- automations ----

const auto = (file, name, more) => ({ file, name, cron: "30 9 * * 1-5", at: null, atText: "", prompt: `Đọc thư và viết báo cáo. ${VI}`, enabled: true, runsIn: "new", react: false, item: null, valid: true, ...more });
const AUTOS = [auto("a.json", "Báo cáo sáng"), auto("b.json", "Dọn dẹp thứ Sáu, kiểm tra các nhánh cũ và nói lại cho tôi biết nhánh nào xóa được", { cron: "0 17 * * 5", enabled: false }),
  auto("c.json", "Ping", { cron: "*/15 * * * *" }), auto("d.json", "Nhắc gia hạn", { cron: "", at: NOW + 40 * H, atText: "2027-01-01T09:00" }), auto("e.json", "Broken one", { cron: "every day", valid: false })];
const RUNS = [{ name: "Báo cáo sáng", outcome: "running", at: NOW - 60000, ended: null, took: null, text: "", session: "s0", chat: null },
  { name: "Báo cáo sáng", outcome: "failed", at: NOW - 25 * H, ended: NOW - 25 * H, took: 42000, text: "Không đăng nhập được vào hộp thư: mật khẩu đã hết hạn.\nHãy đặt lại rồi chạy lại.", session: "s1", chat: null },
  { name: "Báo cáo sáng", outcome: "finished", at: NOW - 49 * H, ended: NOW - 49 * H, took: 185000, text: `Đã gửi báo cáo. ${VI}. `.repeat(8), session: "s2", chat: null },
  { name: "Báo cáo sáng", outcome: "skipped", at: NOW - 73 * H, ended: NOW - 73 * H, took: null, text: "This run was past its missed-run grace window when Herdr next checked.", session: null, chat: null }];

// ---- chats ----

const chatRows = (n) => [{ chat: "home", title: "Home Chat", closed: false, session: "s", at: NOW - 60000, path: "p" },
  ...Array.from({ length: n }, (_, i) => ({ chat: `c${i}`, title: i === 2 ? `Một cái tên rất dài cho một cuộc trò chuyện về ${VI} và còn nữa` : `${["Kế hoạch phát hành", "Sửa lỗi đăng nhập", "Đối soát công nợ", "Release notes"][i % 4]} ${i + 1}`, closed: i === 4, session: `s${i}`, at: NOW - (i + 1) * 7 * H, path: i === 3 ? null : "p" }))];
const PREVIEWS = new Map(chatRows(40).filter((r) => r.path).map((r, i) => [r.chat, { role: i % 2 ? "user" : "bot", text: i % 2 ? "Gửi cho tôi bản nháp trước 5 giờ nhé" : `Đã xong: 3 tệp đã sửa, 12 kiểm thử qua. ${VI}`, at: r.at }]));
// A hit with where the words are in it, as history.search says.
const at = (text, words = "kế hoạch") => { const from = text.toLowerCase().indexOf(words); return from < 0 ? [] : [[from, from + words.length]]; };
const hit = (id, role, snippet) => ({ id, role, snippet, ranges: at(snippet) });
const HITS = { rows: [{ chat: "c0", title: "Kế hoạch phát hành 1", closed: false, ranges: at("Kế hoạch phát hành 1"), hits: [hit("m1", "user", "…cho tôi xem kế hoạch của tuần này, cả phần kiểm thử"), hit("m2", "bot", "Kế hoạch: 1. chốt nhánh; 2. chạy kiểm thử; 3. viết ghi chú phát hành rồi gửi cả nhóm")] },
  { chat: "c3", title: "Release notes 4", closed: false, hits: [hit("m3", "bot", "A very long line about many unrelated things before the words kế hoạch appear near the end of it")] }], partial: false, searched: 500, total: 500 };

// ---- time ----

// What one draw costs, in the app's own JavaScript. A step a tick, each cut off on its own when too long.
function timed(t, cx) {
  const steps = [];
  const step = (name, fn) => steps.push([name, fn]);
  const w = world(2000);
  let list, indexed, state, chats, autos;
  step("entries", () => { list = Find.entries(w); });
  step("index", () => { indexed = Find.index(list); });
  for (const text of ["", "b", "ba", "bao cao", "công nợ quý 3", "zzzz"]) step(`search-"${text}"`, () => Find.search(indexed, text, {}));
  step("find-draw", () => { state = findState(cx, { focus: false }); findReset(state, "ba"); findView(t, state, { indexed, recent: {} }, {}); });
  step("find-redraw", () => findView(t, state, state.data, {}));
  step("chats-draw-500", () => { chats = chatsState(cx); chatsView(t, chats, { name: "Scout", rows: chatRows(500), previews: PREVIEWS, now: NOW }, {}); });
  step("auto-list-draw", () => { autos = autoState(cx); autoView(t, autos, { name: "Scout", autos: AUTOS, runs: RUNS, now: NOW }, {}); });
  step("auto-edit-draw", () => { autoEdit(autos, AUTOS[0], cx); autoView(t, autos, { name: "Scout", autos: AUTOS, runs: RUNS, now: NOW }, {}); });
  step("auto-edit-draw-yearly", () => { autos.form = { ...autos.form, when: { ...autos.form.when, kind: "custom", cron: "0 9 1 1 *" } }; autoView(t, autos, { name: "Scout", autos: AUTOS, runs: RUNS, now: NOW + 3600000 }, {}); });
  const go = (i) => cx.timer.after(150, () => {
    if (i >= steps.length) return console.log("GALLERY time done");
    const [name, fn] = steps[i];
    go(i + 1);
    const from = Date.now();
    console.log(`GALLERY time start ${name}`);
    fn();
    console.log(`GALLERY time ${name} ${Date.now() - from}ms`);
  });
  go(0);
}

export default class ScreensGallery extends View {
  init(_props, cx) {
    const page = props()?.page ?? "find", rows = String(props()?.rows ?? "");
    this.page = page;
    if (page === "open") this.what = rows;
    else if (page === "live") live(this, rows, cx);
    else if (page === "find") {
      this.state = findState(cx, { focus: rows === "typed" });
      const w = world();
      this.data = rows === "loading" ? { indexed: null } : { indexed: Find.index(Find.entries(w)), recent: { "action:new": NOW, "chat:b0/c2": NOW - H }, loading: rows === "reading" };
      if (rows === "typed") findReset(this.state, "ke hoach");
      if (rows === "none") findReset(this.state, "zzzz");
      if (rows === "shortcut") findReset(this.state, "new");
    } else if (page === "auto") {
      this.state = autoState(cx, { focus: false });
      this.data = { name: "Scout", paused: rows === "paused", autos: rows === "none" ? [] : AUTOS, runs: RUNS, now: NOW };
      if (["edit", "history", "weekly", "errors", "once", "custom", "leave"].includes(rows)) {
        autoEdit(this.state, rows === "weekly" ? AUTOS[1] : rows === "once" ? AUTOS[3] : rows === "errors" ? null : AUTOS[0], cx);
        if (rows === "history") cx.timer.after(200, () => { this.state.open = `${RUNS[1].at}-failed`; cx.notify(); const body = this.state.dialog.scroll; for (let i = 8; i < 30; i++) cx.timer.after(40 * (i - 7), () => { if (body.content_size().height - body.viewport_size().height - body.offset().y > 1) { body.scroll_to_item(i); cx.notify(); } }); });
        if (rows === "errors") { this.state.tried = true; this.state.form.when = { ...this.state.form.when, kind: "weekly", time: "25:00", days: [] }; this.state.time.set_value("25:00"); }
        if (rows === "custom") { this.state.advanced = true; this.state.form.when = { ...this.state.form.when, kind: "custom", cron: "0 9 31 * *" }; this.state.cron.set_value("0 9 31 * *"); }
        if (rows === "leave") { this.state.form.name = "Đổi tên"; this.state.name.set_value("Đổi tên"); this.state.leave = () => {}; }
      }
    } else if (page === "chats") {
      this.state = chatsState(cx, { focus: false });
      this.data = { name: "Scout", rows: rows === "none" ? [] : rows === "loading" ? null : chatRows(40), previews: PREVIEWS, now: NOW };
      if (rows === "search") { this.state.text = "kế hoạch"; this.state.search.set_value("kế hoạch"); this.state.found = { ...HITS, searching: false }; }
      if (rows === "acts") this.state.acts = "c0";
      if (rows === "rename") { this.state.renaming = "c0"; this.state.name.set_value("Kế hoạch phát hành 1"); }
      if (rows === "fork") this.state.forking = { chat: "c0", error: "", list: [{ id: "u1", role: "user", text: `Lên kế hoạch phát hành. ${VI}`, at: NOW - 30 * H }, { id: "b1", role: "bot", text: "Đây là kế hoạch gồm ba bước, mỗi bước có người phụ trách và hạn chót rõ ràng.", at: NOW - 29 * H }, { id: "u2", role: "user", text: "Bước hai làm trước được không?", at: NOW - 28 * H }] };
    } else timed(theme(), cx);
  }

  async close() { flush(); if (this.state?.undo) await written(this.state.undo); }

  render() {
    const t = theme(), root = v_flex().id("gallery").size_full().bg(t.background).text_color(t.foreground).text_size(K.TEXT.md).p(K.SPACE.sm);
    if (this.page === "time") return root.child("Timed: see the log.");
    if (this.page === "open") {
      if (props()?.block !== "wide") return root;
      const what = this.what;
      return root.child(K.button("gallery-open", `Open ${what}`, t, () => openOverlay({ mod: "bots-screens", kind: "dialog", width: 560, height: what === "find" ? 440 : 0.92, props: { page: "live", rows: what, block: "over" } })));
    }
    const on = { run: (e) => say("run")(e.command), close: say("close"), save: say("save"), pause: say("pause"), remove: say("remove"), open: say("open"), rename: say("rename"), search: async () => HITS, messages: async () => [], fork: async () => ({ chat: "c9" }), export: async () => ({ path: "D:/out/Scout - Kế hoạch.md" }), more: say("more") };
    const view = this.page === "live" ? this.draw(t) : this.page === "find" ? findView(t, this.state, this.data, on) : this.page === "auto" ? autoView(t, this.state, this.data, on) : chatsView(t, this.state, this.data, on);
    if (props()?.block === "over") return v_flex().id("over").size_full().min_h(0).child(view);
    return root.child(v_flex().id("gallery-frame").flex_1().min_h(0).w_full().max_w(560).max_h(this.page === "find" || props()?.rows === "find" ? 440 : 640).rounded(K.RADIUS.lg).border_1().border_color(t.border).child(view));
  }
}

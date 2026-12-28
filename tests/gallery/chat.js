// The chat's new pieces in every state, with hard data. Only in a throwaway Herdr
// (tests/gallery/chat-setup.mjs); never part of the package.
// props(): { page: "steps" | "asks" | "composer" | "live" | "perf", rows?: which one (see each page) }.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextareaState } from "gpui-base";
import { theme, props, home, settings } from "herdr";
import * as K from "./kit.js";
import { Deck, group } from "./cards.js";
import * as A from "./asks.js";
import { stepRows, stepState } from "./chatsteps.js";
import { askDock, askState, isWhole } from "./chatasks.js";
import { shares } from "./chatparts.js";
import { queueStrip, queueState } from "./chatqueue.js";
import { meter, messageActions, actionState } from "./chatextras.js";
import { composerState, composerView, openDraft, submit, thumbnails } from "./chatcomposer.js";

const VI = "Ồ Ẵ Ự Ễ gỹ ngưỡng Đặng Quỳnh";
const nothing = () => {};
const T0 = Date.now() - 600000;

// ---- steps, through the real reader ----

const source = (n, word) => Array.from({ length: n }, (_, i) => `  const ${word}${i} = await load("/đường/dẫn/${i}", { retry: ${i % 3} });`);

function deckOf(count = 0) {
  const d = new Deck();
  let n = 0;
  const call = (name, input, result, { error = false, meta = null, took = 2000 } = {}) => {
    const id = `s${++n}-0`, call = `toolu_${n}`;
    d.call(id, call, name, input, T0 + n * 3000);
    if (result !== undefined) d.result(call, result, meta, error, T0 + n * 3000 + took);
  };
  if (count) {
    for (let i = 0; i < count; i++) call(i % 3 === 0 ? "Read" : i % 3 === 1 ? "Edit" : "Bash", i % 3 === 2 ? { command: `npm test -- --filter step-${i}`, description: `Chạy kiểm thử phần ${i}` } : { file_path: `D:/work/src/module-${i}.ts`, old_string: "a", new_string: "b" }, `done ${i}`);
    return d;
  }
  call("Read", { file_path: "D:/work/src/auth/redirect.ts" }, "1\timport x");
  call("Grep", { pattern: "redirectAfterLogin" }, "3 matches");
  d.think("s90-0", `Lỗi nằm ở chỗ chuyển hướng sau khi đăng xuất. ${VI}. `.repeat(12), T0 + 9000);
  call("Edit", { file_path: "D:/work/src/auth/redirect.ts", old_string: source(150, "old").join("\n"), new_string: source(150, "new").join("\n") }, "ok");
  call("Bash", { command: "npm test", description: "Chạy toàn bộ kiểm thử" }, `FAIL src/auth/redirect.test.ts\n${Array.from({ length: 400 }, (_, i) => `  ✗ case ${i}: expected "/home" got "/login?next=${"x".repeat(i % 7 === 0 ? 180 : 10)}"`).join("\n")}`, { error: true, meta: null });
  call("Write", { file_path: "D:/work/docs/thay-đổi.md", content: `# ${VI}\n${"Một dòng ghi chú khá dài để xem chữ có xuống dòng đúng chỗ hay không. ".repeat(3)}\n` }, "ok");
  call("Task", { description: "Look for other redirects", prompt: "Search every module for a redirect after sign-out and list the risky ones.", subagent_type: "Explore" }, "Found 2", { meta: { totalToolUseCount: 7, totalDurationMs: 42000 }, took: 42000 });
  call("TodoWrite", { todos: [{ content: "Sửa lỗi chuyển hướng", status: "completed" }, { content: "Thêm kiểm thử", status: "in_progress" }, { content: VI, status: "pending" }] }, "ok");
  call("mcp__github__create_pull_request", { title: VI, base: "main", body: "x".repeat(600) }, "The user doesn't want to proceed with this tool use.", { error: true });
  call("Bash", { command: "docker compose up --build", description: "Build and start the stack" }, "[Request interrupted]", { meta: { interrupted: true } });
  d.fail("e1-0", "API Error: 529 overloaded_error. The provider is busy; the turn will be retried.", T0);
  d.note("c1-0", "compact", T0, { trigger: "auto", preTokens: 163000, postTokens: 12000 });
  call("Bash", { command: `for f in ${Array.from({ length: 30 }, (_, i) => `src/very/long/path/to/a/module-number-${i}.ts`).join(" ")}; do echo "$f"; done` });
  return d;
}

function stepsPage(v, t) {
  const cards = v.cards;
  const rows = group(cards).flatMap((card) => stepRows(t, card, v.steps, { load: nothing }));
  return [div().text_size(K.TEXT.xs).text_color(K.tones(t).sub).child(`${cards.length} steps · press one to open it`), ...rows];
}

// ---- asks ----

const HUGE = `# ${VI}\n${Array.from({ length: 260 }, (_, i) => `psql -c "DELETE FROM sessions WHERE id = ${i}" --dbname=prod-eu-${i % 4}`).join("\n")}\necho done`;
const hook = (id, kind, tool, input, more = {}) => {
  const { full, ...content } = A.cardOf(tool, input);
  return { id, kind, how: "hook", chat: "home", terminal: "t1", who: "Scout", title: tool, question: "Allow this?", detail: "", ...content, full,
    options: [{ key: `${id}#allow`, label: kind === "plan" ? "Approve plan" : "Allow once", does: "allow" }, { key: `${id}#deny`, label: kind === "plan" ? "Keep planning" : "Deny", does: "deny" }], ...more };
};
const ASKS = {
  short: hook("a1", "permission", "Bash", { command: "npm test -- --watch", description: "Chạy kiểm thử và theo dõi" }),
  long: hook("a2", "permission", "Bash", { command: HUGE, description: "Clean up the old sessions", dangerouslyDisableSandbox: true }),
  path: hook("a3", "permission", "Write", { file_path: `D:/work/${"deeply-nested-folder-without-any-space/".repeat(5)}tệp-cấu-hình.json`, content: `{\n  "${"k".repeat(300)}": true\n}` }),
  plan: hook("a4", "plan", "ExitPlanMode", { plan: `1. Sửa hàm chuyển hướng.\n2. Thêm kiểm thử.\n3. ${VI}\n${"- một bước nữa với mô tả khá dài để thấy chữ xuống dòng ra sao.\n".repeat(30)}` }, { title: "Plan approval" }),
  question: { id: "a5", kind: "question", how: "hook", chat: "home", terminal: "t1", who: "Scout", title: "Questions", detail: "", options: [], questions: [
    { header: "Màu sắc", question: `Bạn muốn dùng màu nào cho nút chính? ${VI}`, multi: false, options: [{ key: "q#0.0", label: "Xanh dương", description: "Giống phần còn lại của ứng dụng, dễ đọc trên nền sáng và nền tối." }, { key: "q#0.1", label: "Cam", description: "Nổi bật hơn." }, { key: "q#0.2", label: "Giữ nguyên", description: "" }] },
    { header: "Extras", question: "Which extras should I add?", multi: true, options: [{ key: "q#1.0", label: "Tests", description: "" }, { key: "q#1.1", label: "Docs", description: "" }] }] },
  trust: { id: "a6", kind: "trust", how: "trust", chat: "home", terminal: "t1", who: "Scout", title: "Trust this folder?", question: "Let Scout work in its folder?", detail: "C:/Users/Trịnh/.herdr/bots/scout", options: [{ key: "a6#yes", label: "Yes, I trust this folder", does: "allow" }, { key: "a6#no", label: "No, exit", does: "deny" }] },
  one: hook("a11", "permission", "Bash", { command: "ls" }),
  other: hook("a8", "permission", "Bash", { command: "git status --short", description: "Chạy kiểm thử và theo dõi" }),
  mid: hook("a9", "permission", "Bash", { command: Array.from({ length: 40 }, (_, i) => `echo step ${i}`).join("\n") }),
  mid2: hook("a10", "permission", "Bash", { command: `${Array.from({ length: 40 }, (_, i) => `echo step ${i}`).join("\n")}\nrm -r build` }),
  terminal: { id: "a7", kind: "terminal", how: "terminal", chat: "home", terminal: "t1", who: "Worker #3", title: "Wants your approval", question: "approve Bash: git push --force", detail: "", options: [] },
};
const askOn = { terminal: nothing, full: async (ask) => ({ blocks: ask.full, read: "r" }), answer: async (_ask, choice) => { console.log(`GALLERY answered ${JSON.stringify(choice)}`); return { ok: false, stale: true }; } };

// rows: names of ASKS, comma apart ("two:a,b": both waiting on one card); "<name>-open" shows the whole of it at once. "stack": the card with
// the queue and ten files under it, as much room as a chat gives them.
function asksPage(v, t) {
  const rows = String(props()?.rows || "short,plan");
  if (rows.startsWith("stack")) return composerPage(v, t, rows.split(":")[1] || "long");
  if (rows.startsWith("two:")) return [div().flex_1().min_h(0), askDock(t, rows.slice(4).split(",").map((n) => ASKS[n]), v.asks.two ??= v.spare.pop(), askOn)];
  return [div().flex_1().min_h(0), ...rows.split(",").map((name) => {
    const [which, open] = name.split("-"), state = v.asks[name] ??= v.spare.pop();
    // "open": as if "Open the whole of it" had been pressed.
    if (open && !state.full.size) { const ask = ASKS[which], key = `${ask.id}@`; state.full.set(key, { blocks: ask.full, read: "r" }); state.open.add(key); }
    return askDock(t, which === "many" ? [ASKS.short, ASKS.question, ASKS.trust] : [ASKS[which]], state, askOn);
  }).filter(Boolean)];
}

// ---- the composer and what sits with it ----

const QUEUE = { paused: true, items: [
  { id: "q1", state: "unsure", text: "Gửi báo cáo tuần cho cả nhóm trước 5 giờ chiều nay nhé." },
  { id: "q2", state: "failed", error: "this text is too long to send", text: "Here is the whole log: ERROR at line 1" },
  { id: "q3", state: "waiting", text: `Then fix the second test.\nAnd ${VI}.` },
  { id: "q4", state: "waiting", text: "And update the changelog." },
  { id: "q5", state: "waiting", text: "One more thing after that." }] };
const queueOn = Object.fromEntries(["edit", "remove", "move", "sendNow", "resend", "resume"].map((k) => [k, async (...a) => console.log(`GALLERY queue ${k} ${a.join(" ")}`)]));
const picture = (n) => `${props()?.pictures}/shot-${n}.png`;
const ten = () => Array.from({ length: 10 }, (_, i) => (i < 4 ? { id: `p${i}`, kind: "image", path: picture(i), name: `ảnh chụp màn hình ${i + 1}.png`, size: 48000 * (i + 1) }
  : i === 4 ? { id: "p4", kind: "paste", path: "D:/x/pasted.txt", name: "Pasted text", size: 61000 }
    : i === 5 ? { id: "p5", kind: "folder", path: "D:/work/src", name: "src" } : { id: `p${i}`, kind: "file", path: `D:/work/a-very-long-file-name-that-must-be-cut-somewhere-${i}.log`, name: `a-very-long-file-name-that-must-be-cut-somewhere-${i}.log`, size: 1200 * i }));
const LONG = "generated-integration-test-fixture-for-the-redirect-";
const MENU = [{ kind: "file", label: `${LONG}signed-in.ts`, detail: `src/auth/__fixtures__/${LONG}signed-in.ts`, insert: "@a" }, { kind: "file", label: `${LONG}signed-out.ts`, detail: `src/auth/__fixtures__/${LONG}signed-out.ts`, insert: "@b" }, { kind: "bot", label: "Clerk", detail: "clerk", insert: "@Clerk" }, { kind: "chat", label: "Phát hành thứ Bảy", detail: "chat", insert: "[chat]" }, { kind: "item", label: "#12 Sửa lỗi đăng nhập", detail: "needs you", insert: "#12" },
  { kind: "folder", label: "auth/", detail: "src/auth/", insert: "@src/auth/" }, ...Array.from({ length: 12 }, (_, i) => ({ kind: "file", label: `redirect-${i}.ts`, detail: `src/auth/redirect-${i}.ts`, insert: `@src/auth/redirect-${i}.ts` }))];

function composerPage(v, t, asked = null) {
  const high = window.viewport_size().height / (settings().zoom || 1);
  const room = shares(high, { ask: Boolean(asked), queued: true, files: v.composer.draft.attachments.length, preview: Boolean(v.composer.preview) });
  const dock = asked ? askDock(t, [ASKS[asked]], v.asks.stack ??= v.spare.pop(), askOn, { high: room.ask }) : null;
  const c = v.composer, narrow = [K.iconButton("attach", "plus", "Attach a file", t, nothing), meter(t, { used: 171000, limit: 200000, percent: 85.5 })];
  const send = [K.iconButton("stop", "square", "Stop", t, nothing, { kind: "secondary", round: true }), K.iconButton("send", "arrow-up", "Send", t, nothing, { kind: "primary", round: true })];
  const which = asked ? "stack" : String(props()?.rows || "all");
  if (asked) {
    const whole = isWhole(v.asks.stack);
    return [div().flex_1().min_h(0).child("Lỗi nằm ở chỗ chuyển hướng sau khi đăng xuất."), dock, whole ? null : queueStrip(t, QUEUE, v.queue, queueOn, { high: room.queue }),
      composerView(t, c, { left: narrow, right: send, label: "Message Scout", high: room.chips })].filter(Boolean);
  }
  return [
    which === "menu" ? null : h_flex().w_full().flex_wrap().gap(K.SPACE.md).children([{ used: 24000, limit: 200000, percent: 12 }, { used: 156000, limit: 200000, percent: 78 }, { used: 196000, limit: 200000, percent: 98 }, { used: 84000, percent: null }].map((u, i) => h_flex().child(meter(t, u).id(`meter-${i}`)))),
    which === "menu" ? null : div().min_w(0).child("Lỗi nằm ở chỗ chuyển hướng sau khi đăng xuất. Đã sửa và thêm kiểm thử."),
    which === "menu" ? null : messageActions(t, "m1", v.actions, { copy: async () => {}, reply: nothing, retry: nothing }),
    div().flex_1().min_h(0),
    which === "menu" ? null : queueStrip(t, QUEUE, v.queue, queueOn, { high: room.queue }),
    composerView(t, c, { left: narrow, right: send, label: "Message Scout", high: room.chips }),
  ].filter(Boolean);
}

// The composer as it works: a real draft in the throwaway home, real "@" and "/" menus, real attaches.
function livePage(v, t) {
  return [
    div().w_full().text_size(K.TEXT.sm).text_color(K.tones(t).sub).child("Type @ or / , drop a file, press Enter."),
    ...v.sent.map((text) => div().min_w(0).text_size(K.TEXT.sm).child(text)),
    div().flex_1().min_h(0),
    composerView(t, v.live, { right: [K.iconButton("send", "arrow-up", "Send", t, (cx) => v.deliver(cx), { kind: "primary", round: true })] }),
  ];
}

// 60 steps drawn again and again, for HERDR_APP_BENCH. rows: "old" (today's line a step, as panel.js
// draws an opened turn), "new" (a card's header a step) or "grouped" (as the chat would show them:
// finished steps in a row fold into one).
const centred = (el) => h_flex().w_full().flex_none().justify_center().px(24).child(v_flex().w_full().max_w(760).min_w(0).child(el));
function perfPage(v, t) {
  const how = String(props()?.rows || "new").replace(/^60-?/, "");
  if (how === "old") return v.cards.map((c) => centred(h_flex().pl(28).py(2).gap(8).items_center().text_size(12).text_color(t.dim).child(div().truncate().child(c.label))));
  const cards = how === "grouped" ? group(v.cards) : v.cards;
  return cards.flatMap((card) => stepRows(t, card, v.steps, { load: nothing })).map(centred);
}

const PAGES = { steps: stepsPage, asks: asksPage, composer: composerPage, live: livePage, perf: perfPage };

export default class ChatGallery extends View {
  init(_props, cx) {
    const page = props()?.page ?? "steps", rows = String(props()?.rows ?? "");
    this.cards = deckOf(page === "perf" ? 60 : 0).cards;
    if (page === "perf") { const again = () => { cx.notify(); cx.timer.after(100, again); }; cx.timer.after(100, again); }
    this.steps = stepState();
    // "open": every kind of step opened.
    if (rows === "open") for (const c of group(this.cards)) { this.steps.open.add(c.id); if (c.kind === "run") for (const x of c.cards) this.steps.open.add(x.id); }
    this.spare = Array.from({ length: 4 }, () => askState(cx));
    if (rows === "group") for (const c of group(this.cards)) if (c.kind === "run") this.steps.open.add(c.id);
    this.asks = {};
    this.queue = queueState(cx);
    this.actions = actionState();
    const area = () => { const a = TextareaState.new({ placeholder: "Ask anything; drop or paste files and images" }); a.set_auto_grow(1, 8); return a; };
    this.composer = composerState(cx, { area: area() });
    this.composer.key = { b: { slug: "scout", home: `${home()}/scout` }, chat: "home" };
    if (rows === "menu") this.composer.menu = { trigger: { kind: "mention", query: "" }, entries: MENU, at: 2, loading: false };
    else this.composer.box = { b: this.composer.key.b, sheet: { attachments: ten(), busy: 0 }, note: "", loaded: true };
    if (rows === "preview") this.composer.preview = "p1";
    thumbnails(this.composer, cx);
    const b = { slug: "scout", home: `${home().replace(/\\/g, "/")}/.herdr/bots/scout`, name: "Scout", chats: [], rooms: [] };
    this.sent = [];
    this.live = composerState(cx, { area: area(), sources: () => ({ agent: "claude", folders: [b.home], bots: [{ slug: "clerk", name: "Clerk" }], items: [{ n: 12, title: "Sửa lỗi đăng nhập", status: "needs_you" }], chats: [{ id: "c2", title: "Phát hành thứ Bảy" }] }) });
    if (page === "live") {
      openDraft(this.live, b, "home", cx);
      this.live.area.on("submit", (e, cx) => { if (!e?.shift) this.deliver(cx); });
      cx.timer.after(300, () => this.live.area.focus());
    }
  }

  deliver(cx) {
    submit(this.live, cx, async (text) => { console.log(`GALLERY sent ${JSON.stringify(text)}`); this.sent.push(text); });
  }

  render() {
    const t = theme(), page = PAGES[props()?.page] ?? stepsPage;
    const root = v_flex().id("gallery").size_full().bg(t.background).text_color(t.foreground).text_size(K.TEXT.md);
    if (["steps", "perf", undefined].includes(props()?.page)) return root.child(v_flex().id("gallery-steps").flex_1().min_h(0).w_full().overflow_y_scrollbar().p(K.SPACE.md).gap(K.SPACE.sm).children(page(this, t)));
    return root.child(v_flex().id(`gallery-${props().page}`).flex_1().min_h(0).w_full().p(K.SPACE.md).gap(K.SPACE.sm).children(page(this, t)));
  }
}

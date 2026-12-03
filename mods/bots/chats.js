// A bot's chats as the owner manages them (Orca: BotChatsPanel, BotChatTreeGroup, BotChatRowMenu, Session History):
// the Chats tab of the right panel (search over chat text, one row per chat, its workers behind a chevron), a chat's
// title (taken from its first message, or set by the owner), forking, closed chats and Session History, what a chat's
// row says (last active, unread), and a bot's muted notifications.
//
// State, all in the shared values every copy of the mod reads (shared()):
//   bots.chatSeen  { "<slug>/<chat>": ms }  when the owner last looked at a chat; a chat touched after it is unread
//   bots.chat      { slug, id }             the chat in front in the bot's view, for the sidebar's highlight
//   bots.chatSeenBase  ms                   when this started: a chat that changed before it is not news
// A bot's `muted` (bot.json) silences every notification it would post: see `ping`.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { exec } from "./win.js";
import { shared, setShared, notify, props, closeOverlay, checking, openOverlay } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import { ORANGE, CLEAR, clip, ago, span, ic, picture, button, small, lookOf, spinner, dayTime } from "./ui.js";
import { openPanel, historyDialog } from "./nav.js";

const AMBER = "#d97706";
const busy = (s) => s === "working" || s === "starting";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDate = (ms) => { const d = new Date(ms); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; };

// ---- muted notifications ----

/** True when the owner muted this bot's notifications (its row's menu, its Settings). */
export const muted = (b) => Boolean(b?.muted);
/** Posts a notification for a bot unless it is muted. */
export function ping(b, spec) { if (!muted(b)) notify(spec); }

// ---- titles ----

/** A chat's title from the words that started it: its first line, without paths and pasted-image marks, cut at a word. */
export function titleFrom(text) {
  const line = String(text ?? "").split("\n").map((l) => l.replace(/\[Image: [^\]]*\]/g, "").replace(/(^|\s)@\S+/g, " ").replace(/[#*`>_]/g, "").replace(/\s+/g, " ").trim()).find(Boolean) ?? "";
  if (line.length <= 48) return line;
  const cut = line.slice(0, 48), at = cut.lastIndexOf(" ");
  return `${(at > 24 ? cut.slice(0, at) : cut).replace(/[\s,.;:–-]+$/, "")}…`;
}
/**
 * Names an untitled side chat from its first message once a turn has ended (Orca: structured-chat-naming-eligibility:
 * the first message only, not a slash command, and never over a title the owner set). True when it did.
 */
export async function autoTitle(b, c, items) {
  if (c.id === S.HOME || c.room || c.titled || !S.UNTITLED.test(c.title ?? "")) return false;
  const first = items.find((i) => i.kind === "user");
  if (!first || first.text.trim().startsWith("/")) return false;
  const title = titleFrom(first.text);
  if (!title) return false;
  await S.renameChat(b, c.id, title, true);
  return true;
}

// ---- what a forked chat on another agent reads first ----

// A fork on an agent whose sessions can't be copied carries what was said so far with its first message.
S.addRider(async (b, chat) => {
  const c = (b.chats ?? []).find((x) => x.id === chat);
  if (!c?.seed) return "";
  await S.saveMeta(b, { chats: (b.chats ?? []).map((x) => { if (x.id !== chat) return x; const { seed: _s, ...rest } = x; return rest; }) });
  return `This chat forks "${c.forkOf?.title ?? "another chat"}". Everything said there so far:\n\n${c.seed}`;
});

/** Forks a chat into "Fork of {title}" and shows it. `v`: the view that asked; `cx`: its context. */
export function forkNow(v, b, chat, at, cx) {
  cx.spawn(async (cx) => {
    try {
      const id = await S.forkChat(b, chat, at);
      v.bots = await S.listBots();
      if (v.role === "panel") { await v.reload(cx); v.selectChat(id, cx); }
      else openPanel({ slug: b.slug, chat: id }, b.name);
    } catch (e) { const text = `Couldn't fork the chat: ${e?.message ?? e}`; v.note = text; notify({ title: text, level: "error" }); }
    cx.notify();
  });
}

// ---- what a chat's row says: when it was last active, whether it is unread ----

const seen = () => shared("bots.chatSeen") ?? {};
/** Chats that changed before the mod first ran are not news: the first copy to start sets the line. */
export function baseline() { if (shared("bots.chatSeenBase") == null) setShared("bots.chatSeenBase", Date.now()); }
/** Marks a chat as looked at now. */
export function markSeen(slug, chat) { setShared("bots.chatSeen", { ...seen(), [`${slug}/${chat}`]: Date.now() }); }
/** The chat in front in the bot's view: { slug, id }, or null. */
export const frontChat = () => shared("bots.chat") ?? null;
/** Remembers which chat the view shows (the sidebar highlights it). */
export function showing(slug, id) { const f = frontChat(); if (f?.slug !== slug || f?.id !== id) setShared("bots.chat", { slug, id }); }
/** Marks the shown chat seen now and then, so what arrives while it is in front is not news once it is left. */
export function keepSeen(v, b) {
  const key = `${b.slug}/${v.chat}`, was = seen()[key] ?? 0;
  if (Date.now() - was > 5000) markSeen(b.slug, v.chat);
}

/** When each chat's conversation last changed (ms), from its session file: { chatId: ms }. Claude's files only. */
export async function lastActive(b, rows = S.chatsOf(b)) {
  const out = {};
  if (S.driverOf(b) !== "claude") return out;
  const found = [];
  for (const c of rows) { const p = await S.sessionFile(c.session); if (p) found.push([c.id, p]); }
  if (!found.length) return out;
  const r = await exec("sh", ["-c", 'for p in "$@"; do stat -f %m "$p" 2>/dev/null || stat -c %Y "$p" 2>/dev/null || echo 0; done', "sh", ...found.map((x) => x[1])]);
  r.stdout.split("\n").filter(Boolean).forEach((line, i) => { const ms = Number(line) * 1000; if (ms > 0 && found[i]) out[found[i][0]] = ms; });
  return out;
}

/** Whether a chat has news the owner has not seen. `at`: when it last changed. */
export function unreadChat(v, b, c, at) {
  const f = frontChat();
  if (c.id === S.HOME) return v.unread(b);
  if (!at || (f?.slug === b.slug && f.id === c.id && v.shown?.())) return false;
  return at > Math.max(seen()[`${b.slug}/${c.id}`] ?? 0, shared("bots.chatSeenBase") ?? 0);
}

// ---- Chats tab data: each chat's last message, read once per change ----

const cache = new Map(); // "<slug>/<session>" -> { at, preview, read }
const previewOf = (items) => {
  const last = [...items].reverse().find((i) => i.kind === "text" || i.kind === "user");
  return last ? clip(last.text, 120) : "";
};
async function infoOf(b, c, at) {
  const key = `${b.slug}/${c.session}`, had = cache.get(key), claude = S.driverOf(b) === "claude";
  if (had && (claude ? had.at === at : Date.now() - had.read < 20000)) return had;
  let preview = "";
  try {
    const items = claude ? await S.claudeTranscript(c.session, 40) : S.driverOf(b) === "screen" ? [] : await S.transcript({ ...b, chats: [...(b.chats ?? []), ...S.closedChatsOf(b)] }, c.id);
    preview = previewOf(items);
  } catch {}
  const info = { at, preview, read: Date.now() };
  cache.set(key, info);
  return info;
}

const newTab = () => ({ at: 0, busy: false, loaded: false, error: null, info: {}, times: {}, steps: 0, open: new Set(), limit: {}, q: "", hits: null, pending: false, failed: false, hover: null });
const tabOf = (v) => (v.chatsTab ??= newTab());
/** Every chat of the bot as the Chats tab lists it: open ones, then closed ones. */
export const rowsOf = (b) => [...S.chatsOf(b).map((c) => ({ ...c, closed: false })), ...S.closedChatsOf(b).map((c) => ({ ...c, closed: true }))];

/** Reads what the tab shows (at most every 4 s, or `force`). */
export function refresh(v, cx, force = false) {
  const b = v.bot, st = tabOf(v);
  if (!b || st.busy || (!force && Date.now() - st.at < 4000)) return;
  st.busy = true;
  cx.spawn(async (cx) => {
    try {
      const rows = rowsOf(b), times = await lastActive(b, rows), info = {};
      for (const c of rows) info[c.id] = await infoOf(b, c, times[c.id] ?? 0);
      st.info = info; st.times = times; st.error = null; st.loaded = true;
    } catch (e) { st.error = String(e?.message ?? e); }
    st.busy = false; st.at = Date.now();
    cx.notify();
  });
}

// ---- search: titles, last messages, workers' titles, and the chats' own words ----

const has = (text, q) => String(text ?? "").toLowerCase().includes(q);
/** The search box changed: finds after a short pause. */
export function onQuery(v, cx) {
  const st = tabOf(v), q = v.chatQuery.value().trim();
  st.q = q; st.failed = false;
  if (!q) { st.hits = null; st.pending = false; cx.notify(); return; }
  st.pending = true;
  cx.timer.after(250, (cx) => { if (st.q === q) search(v, q, cx); });
  cx.notify();
}
function search(v, q, cx) {
  const b = v.bot, st = tabOf(v);
  if (!b) return;
  cx.spawn(async (cx) => {
    try {
      const rows = rowsOf(b), low = q.toLowerCase(), words = new Set();
      // The chats' own words: Claude keeps each conversation in a file we can read.
      if (S.driverOf(b) === "claude") {
        const files = [];
        for (const c of rows) { const p = await S.sessionFile(c.session); if (p) files.push([c.id, p]); }
        if (files.length) {
          const r = await exec("sh", ["-c", 'q="$1"; shift; for p in "$@"; do grep -E \'"type":"(user|assistant)"\' "$p" 2>/dev/null | grep -q -i -F -- "$q" && echo "$p"; done; true', "sh", q, ...files.map((x) => x[1])]);
          const hit = new Set(r.stdout.split("\n").filter(Boolean));
          for (const [id, p] of files) if (hit.has(p)) words.add(id);
        }
      }
      if (st.q !== q) return;
      const chats = rows.filter((c) => words.has(c.id) || has(c.title, low) || has(st.info[c.id]?.preview, low));
      const named = new Set(chats.map((c) => c.id));
      const workers = (v.workers ?? []).filter((w) => has(w.title, low) && !named.has(workerChat(w) ?? S.HOME)).map((w) => ({ c: rows.find((c) => c.id === (workerChat(w) ?? S.HOME)) ?? rows[0], w }));
      st.hits = { chats: chats.slice(0, 20), more: Math.max(0, chats.length - 20), workers };
      st.failed = false;
    } catch { st.failed = true; st.hits = null; }
    st.pending = false;
    cx.notify();
  });
}
/** The chat a worker started from, when it says (else it belongs under the Home Chat). */
export function workerChat(w) { try { return JSON.parse(w.raw).chat || null; } catch { return null; } }

// ---- a chat's menu (the same from its ⋯ and a right-click) ----

/** Items for `menu()`: Open, Set Title…, Fork, Copy Session ID, then Delete chat (Home has none). */
export function chatMenuItems(b, c) {
  const id = `${b.slug}~${c.id}`, closed = Boolean(c.closed);
  return [
    { label: "Open", command: `chatopen-${id}`, icon: "arrow-up-right" },
    ...(closed ? [{ label: "Reopen chat", command: `chatreopen-${id}`, icon: "rotate-ccw" }] : []),
    ...(c.id === S.HOME || closed ? [] : [{ label: "Set Title…", command: `chattitle-${id}`, icon: "pencil" }]),
    ...(closed ? [] : [{ label: "Fork", command: `chatfork-${id}`, icon: "git-branch" }]),
    { label: "Copy Session ID", command: `chatcopy-${id}`, icon: "copy" },
    ...(c.id === S.HOME ? [] : ["-", { label: "Delete chat", command: `chatdel-${id}`, danger: true, icon: "trash" }]),
  ];
}

/** What a chat's menu chose. Returns true when `verb` was one of its commands. `v`: the copy that answers it. */
export function chatCommand(v, verb, b, id, cx) {
  const c = rowsOf(b).find((x) => x.id === id);
  if (!verb.startsWith("chat") || !c) return false;
  if (verb === "chatopen") { if (c.closed) historyDialog(b.slug, c.id); else openPanel({ slug: b.slug, chat: c.id }, b.name); }
  else if (verb === "chatreopen") v.act(cx, async () => { await S.reopenChat(b, c.id); openPanel({ slug: b.slug, chat: c.id }, b.name); });
  else if (verb === "chattitle") v.ask({ title: "Set Title", label: "Title", value: c.title, ok: "Save", required: true, max: 60 }, (value, cx) => v.act(cx, () => S.renameChat(b, c.id, value)));
  else if (verb === "chatfork") forkNow(v, b, c.id, undefined, cx);
  else if (verb === "chatcopy") { exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", c.session ?? ""]).catch(() => {}); notify({ title: "Session ID copied" }); }
  else if (verb === "chatdel") openOverlay({ mod: "confirm", kind: "dialog", width: 440, height: 168, props: { title: `Delete ${clip(c.title, 40)}?`,
    detail: `It leaves ${b.name}’s chats. Its conversation file stays with ${S.agentName(S.agentOf(b))}.`, command: { name: `bots.chatdelyes-${b.slug}~${c.id}`, args: {} } } });
  else if (verb === "chatdelyes") v.act(cx, () => S.removeChat(b, c.id));
  else return false;
  return true;
}

// ---- the Chats tab ----

const SKELETON = [96, 128, 80];
const PAGE = 8, FIRST_WORKERS = 5;
// How many of `total` rows a limit shows: one row past the limit is shown too, rather than a link for a single row.
const rowCount = (total, limit) => (total - limit === 1 ? total : limit);

// A worker's state as the Chats tab icons it.
function workerIcon(w, t) {
  if (w.status === "asked") return div().size(7).rounded(7).flex_none().bg(ORANGE);
  if (["requested", "starting", "running"].includes(w.status)) return spinner(11, t.working);
  if (w.status === "failed") return ic("circle-slash", 12, t.ansi1);
  if (w.status === "stopped" || w.status === "ended") return ic("square", 10, t.dim);
  return ic("check", 12, t.done ?? t.ansi2);
}
const workerMeta = (w) => (w.status === "asked" ? "Needs you" : W.workerLive(w) ? (w.started ? span(Date.now() - w.started) : "") : { finished: "Done", failed: "Failed", stopped: "Stopped", ended: "Ended" }[w.status] ?? w.status);

function workerRow(v, b, w, t, chatName) {
  const live = W.workerLive(w), term = W.workerTerm(b, w.n);
  return h_flex().id(`ct-worker-${w.n}`).w_full().gap(8).pl(8).pr(8).py(4).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click(() => { if (term) v.peek(term.address); else if (w.folder) exec("open", [w.folder]).catch(() => {}); })
    .child(h_flex().size(14).flex_none().items_center().justify_center().child(workerIcon(w, t)))
    .child(v_flex().flex_1().min_w(0)
      .child(div().text_size(12.5).truncate().text_color(live ? t.foreground : t.muted).child(w.title))
      .when(Boolean(chatName), (el) => el.child(div().text_size(11).truncate().text_color(t.dim).child([chatName, w.branch].filter(Boolean).join(" · ")))))
    .child(div().flex_none().text_size(11).text_color(w.status === "asked" ? ORANGE : t.dim).child(workerMeta(w)));
}

/** A chat's origin icon: Home, a side chat, a closed one; the corner shows replying or waiting. */
export function chatGlyph(c, st, limited, t, size = 14) {
  const name = c.id === S.HOME ? "house" : c.closed ? "history" : c.past ? "history" : c.auto ? "calendar-clock" : "message-square";
  const mark = st === "blocked" ? div().size(7).rounded(7).bg(ORANGE) : busy(st) ? spinner(8, t.working) : limited ? ic("gauge", 8, AMBER) : null;
  return div().relative().size(size).flex_none().child(ic(name, size, t.muted))
    .when(Boolean(mark), (el) => el.child(div().absolute().right(-3).bottom(-3).child(mark)));
}

function chatRow(v, b, c, t, st, opts = {}) {
  const key = `${b.slug}/${c.id}`, info = st.info[c.id] ?? {}, hover = st.hover === key;
  const stat = c.closed ? null : S.statusOf(b, c.id);
  const limit = (shared("bots.limit") ?? {})[b.slug];
  const limited = Boolean(limit && limit.chat === c.id && !busy(stat) && stat !== "blocked");
  const workers = c.id === S.HOME || !c.closed ? (v.workers ?? []).filter((w) => (workerChat(w) ?? S.HOME) === c.id) : [];
  const live = workers.filter(W.workerLive), asked = live.filter((w) => w.status === "asked").length, running = live.length - asked;
  const foldable = opts.foldable !== false && workers.length > 0;
  const open = foldable && st.open.has(c.id);
  const at = info.at || (Date.parse(c.created ?? "") || 0);
  const unread = !c.closed && unreadChat(v, b, c, info.at);
  // "New": a chat the owner has not opened yet (and made in the last three days).
  const fresh = !c.closed && c.id !== S.HOME && !(key in seen()) && Date.now() - (Date.parse(c.created ?? "") || 0) < 3 * 86400000;
  const title = c.id === S.HOME ? "Home Chat" : c.title || "New chat";
  const line = [c.closed ? `closed ${shortDate(c.closedAt ?? at)}` : "", info.preview || (c.id === S.HOME && !c.closed ? `Say hi to ${b.name}` : "")].filter(Boolean).join(" · ");
  const press = (_e, cx) => { if (c.closed) historyDialog(b.slug, c.id); else { v.narrowPanel = false; if (v.chat !== c.id || v.sel !== b.slug) v.selectChat(c.id, cx); cx.notify(); } };
  const row = h_flex().id(`ct-chat-${c.id}`).w_full().gap(4).py(6).px(8).items_start().rounded(6).cursor_pointer().bg(opts.on ? t.selected : CLEAR).hover((s) => s.bg(t.hover))
    .on_hover((inside, cx) => { if (inside) st.hover = key; else if (st.hover === key) st.hover = null; cx.notify(); })
    .on_click(press).on_mouse_down("right", () => v.chatMenu(b, c))
    // The origin icon turns into the fold chevron on hover (and stays one while unfolded).
    .child(h_flex().id(`ct-fold-${c.id}`).w(16).h(20).flex_none().items_center().justify_center().rounded(4)
      .when(foldable, (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { if (open) st.open.delete(c.id); else st.open.add(c.id); cx.notify(); })
        .tooltip(`${open ? "Fold" : "Unfold"} ${title}`))
      .child(foldable && (hover || open) ? ic(open ? "chevron-down" : "chevron-right", 14, t.dim) : chatGlyph(c, stat, limited, t)))
    .child(v_flex().flex_1().min_w(0).pl(4)
      .child(h_flex().gap(6).items_center().h(20)
        .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).when(unread, (el) => el.font_semibold()).child(title))
        .when(fresh, (el) => el.child(div().flex_none().px(4).h(14).flex().items_center().rounded(4).border_1().border_color(t.input).text_size(10).font_semibold().child("New")))
        .child(div().flex_1())
        // The ⋯ takes the time's place on hover, so nothing moves.
        .child(h_flex().relative().h(20).min_w(24).flex_none().items_center().justify_end()
          .child(hover ? h_flex().id(`ct-more-${c.id}`).size(20).items_center().justify_center().rounded(5).hover((s) => s.bg(t.selected)).tooltip("Chat actions")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => v.chatMenu(b, c)).child(ic("ellipsis", 14, t.muted))
            : at > 0 ? div().text_size(11).text_color(t.dim).child(ago(at)) : div())))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(line || " "))
        .when(busy(stat), (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).child("Replying…")))
        .when(stat === "blocked", (el) => el.child(div().flex_none().text_size(11).text_color(t.foreground).child("Waiting for you")))
        .when(limited, (el) => el.child(div().flex_none().text_size(11).text_color(AMBER).child(limit.reset ? `Continues at ${new Date(limit.reset).toTimeString().slice(0, 5)}` : "Hit its usage limit")))
        .when(asked > 0, (el) => el.child(h_flex().flex_none().gap(4).items_center().text_size(11).child(div().size(7).rounded(7).bg(ORANGE)).child(div().text_color(ORANGE).child(`${asked} needs you`))))
        .when(running > 0, (el) => el.child(h_flex().flex_none().gap(4).items_center().text_size(11).text_color(t.muted).child(spinner(10, t.working)).child(`${running} running`)))));
  if (!open) return row;
  const limit2 = st.limit[c.id] ?? FIRST_WORKERS, shown = [...live.sort((x, y) => Number(y.status === "asked") - Number(x.status === "asked")), ...workers.filter((w) => !W.workerLive(w))].slice(0, limit2);
  const more = workers.length - shown.length;
  return v_flex().w_full().child(row)
    .child(v_flex().w_full().ml(24).mb(4)
      .children(shown.map((w) => workerRow(v, b, w, t, null)))
      .when(more > 0 || limit2 > FIRST_WORKERS, (el) => el.child(h_flex().gap(4).pl(28).py(4).text_size(11.5).text_color(t.dim)
        .when(more > 0, (x) => x.child(div().id(`ct-wmore-${c.id}`).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { st.limit[c.id] = limit2 + PAGE; cx.notify(); }).child(`Show ${Math.min(more, PAGE)} more`)))
        .when(more > 0 && limit2 > FIRST_WORKERS, (x) => x.child("·"))
        .when(limit2 > FIRST_WORKERS, (x) => x.child(div().id(`ct-wfewer-${c.id}`).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { st.limit[c.id] = FIRST_WORKERS; cx.notify(); }).child("Show fewer"))))));
}

const note = (t, ...kids) => h_flex().px(8).pt(4).gap(4).flex_wrap().text_size(11).text_color(t.muted).children(kids);
const link = (id, text, t, action) => div().id(id).cursor_pointer().text_color(t.foreground).hover((s) => s.opacity(0.7)).on_click((_e, cx) => action(cx)).child(text);

/** The right panel's Chats tab: search and New chat on top, then every chat as one row (its workers behind a chevron). */
export function chatsTab(v, b, t) {
  const st = tabOf(v);
  const rows = rowsOf(b);
  // Chats with something going on (replying, waiting on the owner, a worker running) first, then the newest; closed ones last.
  const going = (c) => !c.closed && (busy(S.statusOf(b, c.id)) || S.statusOf(b, c.id) === "blocked" || (v.workers ?? []).some((w) => (workerChat(w) ?? S.HOME) === c.id && W.workerLive(w)));
  const stamp = (c) => st.info[c.id]?.at || Date.parse(c.created ?? "") || 0;
  const sorted = [...rows.filter((c) => !c.closed)].sort((x, y) => Number(going(y)) - Number(going(x)) || stamp(y) - stamp(x))
    .concat(rows.filter((c) => c.closed).sort((x, y) => (y.closedAt ?? 0) - (x.closedAt ?? 0)));
  const searching = Boolean(st.q), page = PAGE * (1 + st.steps);
  const shown = searching ? [] : sorted.slice(0, rowCount(sorted.length, page));
  const older = searching ? 0 : sorted.length - shown.length;
  const front = frontChat();
  const onlyHome = !searching && rows.length === 1 && !st.info[S.HOME]?.preview;
  const partial = rowCount(older, PAGE) < older;
  const hits = st.hits;
  const none = searching && !st.pending && !st.failed && hits && !hits.chats.length && !hits.workers.length;
  const closedAny = S.closedChatsOf(b).length > 0;
  return v_flex().flex_1().min_h(0)
    .child(h_flex().gap(6).px(10).pt(10).pb(8).flex_none().items_center()
      .child(h_flex().h(28).flex_1().min_w(0).pl(8).pr(6).gap(6).items_center().rounded(7).border_1().border_color(t.input)
        .child(ic("search", 14, t.dim)).child(Input.new(v.chatQuery).h_full().flex_1().text_size(12.5)))
      .child(h_flex().id("ct-new").h(28).px(10).gap(4).flex_none().items_center().rounded(7).border_1().border_color(t.input).cursor_pointer().hover((s) => s.bg(t.hover))
        .text_size(12).font_medium().tooltip("New chat").on_click((_e, cx) => { v.narrowPanel = false; v.addChat(b, cx); })
        .child(ic("plus", 14, t.foreground)).child("New chat")))
    .child(v_flex().id("ct-list").flex_1().min_h(0).overflow_y_scrollbar().px(8).pb(12)
      .when(!st.loaded && !st.error, (el) => el.child(v_flex().children(SKELETON.map((w, n) => h_flex().gap(8).py(6).pl(20).pr(8).child(div().mt(2).size(14).flex_none().rounded(4).bg(t.raised))
        .child(v_flex().flex_1().gap(8).py(2).child(div().h(12).w(w).rounded(4).bg(t.raised)).child(div().h(10).w(150).rounded(4).bg(t.raised)))))))
      .when(Boolean(st.error) && !st.loaded, (el) => el.child(note(t, "Couldn’t read this bot’s chats.", link("ct-retry", "Try again", t, (cx) => refresh(v, cx, true)))))
      .when(searching && Boolean(hits?.chats.length), (el) => el.child(div().px(8).pt(10).pb(4).text_size(12).font_medium().text_color(t.muted).child("Chats")))
      .children(searching ? (hits?.chats ?? []).map((c) => chatRow(v, b, c, t, st, { foldable: false, on: front?.slug === b.slug && front.id === c.id })) : shown.map((c) => chatRow(v, b, c, t, st, { on: front?.slug === b.slug && front.id === c.id && v.sel === b.slug })))
      .when(searching && Boolean(hits?.workers.length), (el) => el.child(div().px(8).pt(10).pb(4).text_size(12).font_medium().text_color(t.muted).child("Workers"))
        .children(hits.workers.map(({ c, w }) => workerRow(v, b, w, t, c?.id === S.HOME ? "Home Chat" : c?.title || "New chat"))))
      .when(none, (el) => el.child(note(t, "No chats or workers match.")))
      .when(searching && st.failed, (el) => el.child(note(t, "Couldn’t search this bot’s chats.", link("ct-sretry", "Try again", t, (cx) => search(v, st.q, cx)))))
      .when(searching && (hits?.more ?? 0) > 0, (el) => el.child(note(t, `${hits.more} more ${hits.more === 1 ? "match" : "matches"}. Search for more of a name to narrow it.`)))
      .when(onlyHome, (el) => el.child(note(t, "Side chats and automation runs show up here, each with the workers it starts.")))
      .when(older > 0 || st.steps > 0, (el) => el.child(h_flex().gap(4).px(8).py(4).flex_wrap().text_size(12).text_color(t.muted)
        .when(older > 0, (x) => x.child(link("ct-older", partial ? `Show ${PAGE} more · ${older} older` : `Show ${older} older`, t, (cx) => { st.steps += 1; cx.notify(); })))
        .when(older > 0 && st.steps > 0, (x) => x.child("·"))
        .when(st.steps > 0, (x) => x.child(link("ct-fewer", "Show fewer", t, (cx) => { st.steps = 0; cx.notify(); })))))
      .when(closedAny && !searching, (el) => el.child(h_flex().px(8).pt(8).child(link("ct-history", "Session History…", t, () => historyDialog(b.slug))))));
}

// ---- Session History: closed chats, browsed and reopened ----

const close = () => closeOverlay(props()?.overlay);
export function initHistory(v, cx) {
  const p = props() ?? {};
  v.hb = null; v.hSel = p.chat ?? null; v.hItems = []; v.hRead = false; v.hBusy = false;
  v.hQuery = InputState.new({ placeholder: "Search session history", value: "" });
  v.hQuery.on("change", (_e, cx) => cx.notify());
  if (checking()) return;
  cx.spawn(async (cx) => {
    try { v.hb = (await S.listBots()).find((x) => x.slug === p.slug) ?? null; } catch {}
    if (v.hb) { const first = S.closedChatsOf(v.hb)[0]; v.hSel = S.closedChatsOf(v.hb).some((c) => c.id === v.hSel) ? v.hSel : first?.id ?? null; await loadHistory(v); }
    cx.notify();
  });
}
async function loadHistory(v) {
  const b = v.hb, c = b && S.closedChatsOf(b).find((x) => x.id === v.hSel);
  v.hRead = false; v.hItems = [];
  if (!c) { v.hRead = true; return; }
  try {
    const items = S.driverOf(b) === "screen" ? [] : S.driverOf(b) === "claude" ? await S.claudeTranscript(c.session, 120) : await S.transcript({ ...b, chats: [...(b.chats ?? []), c] }, c.id);
    v.hItems = items.filter((i) => i.kind === "user" || i.kind === "text").slice(-60);
  } catch {}
  v.hRead = true;
}

export function renderHistory(v, t) {
  const b = v.hb, all = b ? S.closedChatsOf(b) : [], q = v.hQuery.value().trim().toLowerCase();
  const list = q ? all.filter((c) => has(c.title, q)) : all, cur = all.find((c) => c.id === v.hSel) ?? null;
  const pick = (c, cx) => { v.hSel = c.id; loadHistory(v).then(() => cx.notify()); cx.notify(); };
  return v_flex().id("bots-history").size_full().bg(t.surface).text_color(t.foreground).text_size(13)
    .child(v_flex().px(20).pt(18).pb(8).gap(4).flex_none().child(div().text_size(15).font_semibold().child("Session History"))
      .child(div().text_size(12.5).text_color(t.muted).child(b ? `Chats closed in ${b.name}. Reopen one to carry on.` : "Loading…")))
    .child(h_flex().flex_1().min_h(0).border_t(1).border_color(t.border)
      .child(v_flex().w(250).flex_none().h_full().border_r(1).border_color(t.border)
        .child(h_flex().h(28).mx(10).my(10).pl(8).pr(6).gap(6).flex_none().items_center().rounded(7).border_1().border_color(t.input)
          .child(ic("search", 14, t.dim)).child(Input.new(v.hQuery).h_full().flex_1().text_size(12.5)))
        .child(v_flex().id("hist-list").flex_1().min_h(0).overflow_y_scrollbar().px(8).pb(8).gap(1)
          .when(list.length === 0, (el) => el.child(div().px(8).py(6).text_size(12).text_color(t.dim).child(all.length ? "No chats match." : "No closed chats yet.")))
          .children(list.map((c) => h_flex().id(`hist-${c.id}`).w_full().gap(8).px(8).py(6).items_start().rounded(6).cursor_pointer().bg(c.id === v.hSel ? t.selected : CLEAR).hover((s) => s.bg(c.id === v.hSel ? t.selected : t.hover))
            .on_click((_e, cx) => pick(c, cx)).child(div().pt(2).child(ic("history", 14, t.muted)))
            .child(v_flex().flex_1().min_w(0).child(div().text_size(13).font_medium().truncate().child(c.title))
              .child(div().text_size(11).text_color(t.dim).truncate().child(`closed ${dayTime(c.closedAt ?? 0)}`)))))))
      .child(v_flex().flex_1().min_w(0).h_full()
        .when(!cur, (el) => el.child(div().flex_1().flex().items_center().justify_center().text_size(12.5).text_color(t.dim).child(all.length ? "Pick a chat to read it." : "Chats you close from their tab are kept here.")))
        .when(Boolean(cur), (el) => el.child(h_flex().px(16).pt(12).pb(8).gap(8).flex_none().items_center()
            .child(v_flex().flex_1().min_w(0).child(div().text_size(14).font_semibold().truncate().child(cur.title)).child(div().text_size(11.5).text_color(t.dim).child(`Closed ${dayTime(cur.closedAt ?? 0)}`)))
            .child(small("hist-del", "Delete", t, (cx) => { v.hBusy = true; (async () => { try { await S.removeChat(b, cur.id); b.closedChats = S.closedChatsOf(b).filter((x) => x.id !== cur.id); v.hSel = S.closedChatsOf(b)[0]?.id ?? null; await loadHistory(v); } catch {} v.hBusy = false; cx.notify(); })(); }))
            .child(button("hist-open", "Reopen chat", t, (cx) => { v.hBusy = true; (async () => { try { await S.reopenChat(b, cur.id); openPanel({ slug: b.slug, chat: cur.id }, b.name); close(); } catch {} v.hBusy = false; cx.notify(); })(); }, true)))
          .child(v_flex().id("hist-body").flex_1().min_h(0).overflow_y_scrollbar().px(16).pb(14).gap(10)
            .when(!v.hRead, (x) => x.child(div().text_size(12).text_color(t.dim).child("Reading the chat…")))
            .when(v.hRead && v.hItems.length === 0, (x) => x.child(div().text_size(12).text_color(t.dim).child("Nothing to show: this agent’s conversation can’t be read here.")))
            .children(v.hItems.map((i) => (i.kind === "user"
              ? h_flex().w_full().justify_end().child(div().max_w(380).px(12).py(8).rounded(10).border_1().border_color(t.border).bg(t.raised).text_size(12.5).child(clip(i.text, 1200)))
              : h_flex().w_full().gap(8).items_start().child(div().pt(1).child(picture(lookOf(b), 18))).child(div().flex_1().min_w(0).text_size(12.5).child(clip(i.text, 1600))))))))));
}

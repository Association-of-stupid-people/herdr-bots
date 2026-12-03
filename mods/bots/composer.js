// The message box of a bot's chat, after Orca's native chat composer: a rich editor with pills
// (images, files, pasted text, skills, bots), `@` and `/` pickers, an attach button, a draft kept
// for each chat, the queue of messages held while the agent works, and the pickers for its
// model, effort and permission. Its data and files are in composer-data.js (read its header).
//
// `v` is the view (main.js). The editor is `v.msg`; everything else the composer keeps is `v.cmp`.
// main.js calls: initComposer (init), submit (the Send path), pasteClipboard (a paste with no text),
// swapDraft (another bot or chat is shown), tickComposer (every 1.5 s, the shown bot) and
// drainQueues (every 2 s, every bot: the first held message goes when its chat is free).

import { div, image } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, Textarea, TextareaState, ScrollHandle, HoverCard, Popover } from "gpui-base";
import { home, settings, checking, pickFiles, notify } from "herdr";
import { exec, IS_WINDOWS } from "./win.js";
import * as S from "./store.js";
import { ORANGE, CLEAR, ic, labelOf, ago, clip, spinner } from "./ui.js";
import * as D from "./composer-data.js";
import { fs, colW, ink, loadAppearance } from "./appearance.js";
import { goalChip, goalBanner, goalHint, goalMessage, setGoalMode, refreshGoal } from "./goal.js";
import { parseSide, runSide, SIDE_TOKEN } from "./sidechat.js";
import { mcpTray, mcpOpen, closeMcp } from "./mcptray.js";
import { ownCommands, runOwn } from "./chatx.js";

const PLACEHOLDER = "Ask anything, @ to mention files, / for commands";
const IS_MAC = !IS_WINDOWS && String(home()).startsWith("/Users/");
const KEYS = IS_MAC ? "⌘↵" : "Ctrl+Enter";
const draining = new Set(); // chats whose first held message is being taken, in this copy
const ROW_H = 32; // a queued message's row
const ROW_CAP = 6; // rows of the queue shown before "+N more"
const slash = (p) => String(p ?? "").replace(/\\/g, "/");
const keyOf = (b, chat) => `${b.slug}/${chat}`;
/** Where the shown chat's draft lives. */
export const draftKey = (v) => (v.sel ? `${v.sel}/${v.chat}` : null);
const other = (f) => (f === "queue" ? "steer" : "queue");
const holds = (st) => st === "working" || st === "starting" || st === "blocked";

// How Orca names a permission mode, what it does, and its icon (native-chat-permission-mode-labels.ts).
const MODES = {
  ask: ["Ask for approval", "Asks before edits and commands your settings don't allow", "hand"],
  edits: ["Accept edits", "Approves file edits and file commands; asks for the rest", "file-pen-line"],
  auto: ["Approve for me", "Reviews approval requests for you", "shield-check"],
  full: ["Full access", "Never asks before edits or commands", "shield-alert"],
  plan: ["Plan", "Researches and plans first; changes nothing until you approve the plan", "pencil-ruler"],
};
const modesOf = (b) => (S.driverOf(b) === "claude" ? ["ask", "edits", "auto", "full", "plan"] : S.driverOf(b) === "opencode" ? ["ask", "full"] : []);
const modeOf = (b) => (S.driverOf(b) === "opencode" ? (b.permission === "full" ? "full" : "ask") : (b.permission in MODES ? b.permission : S.permissionOf(b)[0]));
// What Orca says of the default Claude models (native-chat-model-description.ts).
const MODEL_ABOUT = { fable: "Most capable for the hardest, longest-running tasks", opus: "Best for everyday, complex tasks", sonnet: "Efficient for routine tasks", haiku: "Fastest for quick answers" };
const TOKEN_ICON = { img: "image", txt: "file-text", file: "file", skill: "package", bot: "bot", cmd: "git-fork" };

// What a message to a bot says about the bots the owner mentioned in it (the pill's `@name`).
S.addRider(async (_b, _chat, opts) => {
  const list = opts?.mentions;
  if (!list?.length) return "";
  return list.map((x) => `The owner mentioned the bot ${x.name}${x.chat ? ` and its chat "${x.title}"` : ""}. To tell it something, write to your outbox (see your tools).`).join("\n");
});

// ---- state ----

/** Makes the editor and everything the composer keeps. */
export function initComposer(v, cx) {
  v.msg = TextareaState.new({ placeholder: PLACEHOLDER, value: "" });
  v.msg.set_auto_grow(2, 8);
  v.msg.on("paste_other", (_e, cx) => pasteClipboard(v, cx));
  v.msg.on("submit", (e, cx) => onSubmit(v, e, cx));
  v.msg.on("change", (_e, cx) => onChange(v, cx));
  v.msg.on("blur", () => flushDraft(v));
  const edit = TextareaState.new({ placeholder: "", value: "" });
  edit.set_auto_grow(1, 8);
  edit.on("submit", (e, cx) => { if (!e?.shift) saveEdit(v, cx); });
  edit.on("change", (_e, cx) => cx.notify());
  const search = InputState.new({ placeholder: "Search models…", value: "" });
  search.on("change", (_e, cx) => cx.notify());
  v.cmp = {
    drafts: {}, touched: new Set(), atts: {}, last: "", saveTick: 0, // drafts of every chat; what the box's pills are; its text a moment ago
    menu: null, menuScroll: ScrollHandle.new(), poolV: 0, skills: {}, // the open `@` or `/` picker
    queue: { paused: false, items: [] }, queueKey: null, queueOpen: true, showAll: false, hover: null, expanded: new Set(), drag: null, // the held messages of the shown chat
    editState: edit, editId: null,
    notices: [], open: null, followUp: "queue", mod: false, w: 760, ctx: null, ctxAt: 0, ctxKey: null, // what the toolbar shows
    stopping: {}, sending: new Set(), sent: {}, recall: null, modelSearch: search, tip: null,
  };
  if (checking()) return;
  cx.spawn(async (cx) => {
    try {
      const loaded = await D.loadDrafts();
      v.cmp.drafts = { ...loaded, ...v.cmp.drafts };
      v.cmp.followUp = (await D.loadSettings()).followUp;
      await loadAppearance();
      const key = draftKey(v);
      if (key && !v.msg.value() && v.cmp.drafts[key]) loadInto(v, key);
    } catch {}
    cx.notify();
  });
}

/** What a send does while the agent works: "queue" or "steer" (a setting; Orca's `nativeChatQueueFollowUps`). */
export function setFollowUp(v, follow, cx) {
  v.cmp.followUp = follow;
  cx.spawn(async (cx) => { try { await D.saveSettings({ followUp: follow }); } catch {} cx.notify(); });
  cx.notify();
}

function notice(v, text, kind = "error") {
  if (!v.cmp) return;
  v.cmp.notices = [...v.cmp.notices.filter((n) => n.text !== text), { key: `${Date.now()}`, kind, text }];
}

// ---- drafts ----

const snapshot = (v) => {
  const c = v.msg.content();
  if (!c.text.trim() && !c.tokens.length) return null;
  const atts = {};
  for (const { token } of c.tokens) if (v.cmp.atts[token.id]) atts[token.id] = v.cmp.atts[token.id];
  return { text: c.text, tokens: c.tokens, atts };
};
function loadInto(v, key) {
  const d = v.cmp.drafts[key];
  v.cmp.atts = { ...(d?.atts ?? {}) };
  v.msg.set_value(d ? { text: d.text, tokens: d.tokens } : "");
  v.cmp.last = v.msg.value();
  // A file that went away while the draft was kept is marked, to attach again or remove.
  for (const [id, a] of Object.entries(v.cmp.atts)) if (a.path && a.kind !== "text") D.exists(a.path).then((ok) => { if (!ok && v.cmp.atts[id]) { v.cmp.atts[id].missing = true; } });
}
/** The shown bot or chat changed (`fromKey` was the one before): its draft is kept and the new one's comes back. */
export function swapDraft(v, fromKey, cx) {
  if (!v.cmp) return;
  const m = v.cmp, to = draftKey(v);
  if (fromKey === to) return;
  if (fromKey) setDraft(m, fromKey, snapshot(v));
  loadInto(v, to);
  m.menu = null; m.recall = null; m.editId = null; m.queue = { paused: false, items: [] }; m.ctx = null; m.ctxKey = null; m.notices = []; m.expanded = new Set(); m.showAll = false;
  save(v, cx);
  refreshQueue(v, cx);
}
/** Puts text in the box of the shown chat (after swapDraft) and keeps it as that chat's draft. */
export function setBox(v, text, cx) {
  if (!v.cmp) { v.msg.set_value(text); return; }
  v.msg.set_value(text);
  v.cmp.last = v.msg.value();
  save(v, cx);
}
function flushDraft(v) {
  const key = draftKey(v), m = v.cmp;
  if (!key) return;
  setDraft(m, key, snapshot(v));
}
// A draft kept or dropped; the key is remembered so only this copy's changes are written.
function setDraft(m, key, s) {
  if (s) m.drafts[key] = s; else delete m.drafts[key];
  m.touched.add(key);
}
function save(v, cx) {
  const m = v.cmp, n = ++m.saveTick;
  flushDraft(v);
  if (checking()) return;
  // Written a moment after the last edit, not on every key.
  cx.timer.after(700, (cx) => { if (n === m.saveTick) cx.spawn(async () => { try { const keys = [...m.touched]; m.touched.clear(); await D.saveDrafts(m.drafts, keys); } catch {} }); });
}

// ---- the editor ----

function onChange(v, cx) {
  const m = v.cmp, text = v.msg.value(), was = m.last;
  m.last = text;
  if (m.recall && m.recall.text !== text) m.recall = null;
  if (text.length - was.length >= 1000) longPaste(v, was, text, cx);
  refreshMenu(v, cx);
  save(v, cx);
  cx.notify();
}

// A paste of 32 KiB or more becomes a "Pasted text" file (Orca: native-chat-long-paste.ts).
function longPaste(v, was, text, cx) {
  const b = v.bot;
  let p = 0, s = 0;
  while (p < was.length && p < text.length && was[p] === text[p]) p++;
  while (s < was.length - p && s < text.length - p && was[was.length - 1 - s] === text[text.length - 1 - s]) s++;
  const range = { start: p, end: text.length - s }, ins = text.slice(range.start, range.end);
  if (!b || !D.isLongPaste(ins) || v.msg.tokens().some((t) => t.range.start < range.end && t.range.end > range.start)) return;
  const path = `${b.home}/uploads/pasted-text-${Date.now()}.txt`, id = `txt:${Date.now()}`;
  v.cmp.atts[id] = { kind: "text", path, name: "Pasted text", lines: ins.split("\n").length, bytes: D.byteLength(ins), preview: ins.slice(0, 1200) };
  v.msg.replace_range_with_token(range, { id, text: `[Pasted text: ${path}]`, label: "Pasted text" });
  cx.spawn(async (cx) => {
    try { await exec("mkdir", ["-p", `${b.home}/uploads`]); await S.put(path, ins); }
    catch (e) {
      // Not kept: the text goes back into the box.
      const at = v.msg.tokens().find((t) => t.token.id === id);
      if (at) { v.msg.set_selected_range(at.range); v.msg.replace(ins); }
      delete v.cmp.atts[id];
      notice(v, `Paste not saved: ${e?.message ?? e}`);
    }
    cx.notify();
  });
}

function onSubmit(v, e, cx) {
  if (e?.shift) return;
  const menu = v.cmp.menu;
  if (menu?.items?.length && !e?.secondary) { accept(v, menu.items[menu.at], cx); return; }
  if (!v.msg.value().trim() && e?.secondary) { steerHead(v, cx); return; }
  submit(v, cx, Boolean(e?.secondary));
}

// Keys on the composer: the pickers' arrows, Tab and Esc; Esc stops the agent; Up and Down recall what was sent.
function onKey(v, e, cx) {
  const m = v.cmp, menu = m.menu, key = e.key;
  const eat = () => cx.stop_propagation();
  if (menu && (menu.items.length || menu.drill)) {
    const n = menu.items.length;
    if (key === "down" || key === "up") { if (n) { menu.at = (menu.at + (key === "down" ? 1 : n - 1)) % n; m.scrollTo = true; } eat(); cx.notify(); return; }
    if (key === "tab" && n) { accept(v, menu.items[menu.at], cx); eat(); return; }
    if (key === "right" && menu.items[menu.at]?.kind === "bot") { drill(v, menu.items[menu.at].bot.slug, cx); eat(); return; }
    if (key === "left" && menu.drill) { drill(v, null, cx); eat(); return; }
  }
  if (key === "escape") {
    if (!menu && mcpOpen(v)) { closeMcp(v, cx); eat(); return; }
    if (!menu && m.goalMode) { setGoalMode(v, false, cx); eat(); return; }
    if (menu) { m.dismissed = `${menu.kind}:${menu.start}`; m.menu = null; eat(); cx.notify(); return; }
    if (m.editId) { m.editId = null; eat(); cx.notify(); return; }
    const b = v.bot;
    if (b && S.statusOf(b, v.chat) === "working" && !m.stopping[keyOf(b, v.chat)]) { stopChat(v, b, cx); eat(); }
    return;
  }
  if ((key === "up" || key === "down") && !e.modifiers?.shift && !menu) recall(v, key === "up" ? 1 : -1, cx) && eat();
}

// Up arrow: what was sent comes back into an empty box, newest first; Down goes forward.
function recall(v, dir, cx) {
  const b = v.bot, m = v.cmp;
  if (!b || (v.msg.value() !== "" && !m.recall)) return false;
  const list = [...(m.sent[keyOf(b, v.chat)] ?? []), ...[...v.items].reverse().filter((i) => i.kind === "user" && !i.tag).map((i) => i.text)].filter((x, n, all) => x && all.indexOf(x) === n);
  const at = (m.recall?.i ?? -1) + dir;
  if (at >= list.length || (at < 0 && !m.recall)) return Boolean(m.recall);
  m.recall = at < 0 ? null : { i: at, text: list[at] };
  v.msg.set_value(at < 0 ? "" : list[at]);
  m.last = v.msg.value();
  cx.notify();
  return true;
}
const rememberSent = (v, b, chat, text) => { const k = keyOf(b, chat); v.cmp.sent[k] = [text, ...(v.cmp.sent[k] ?? [])].slice(0, 50); };

// ---- the `@` and `/` pickers ----

function recomputeMenu(v) {
  const menu = v.cmp.menu, b = v.bot;
  if (menu && b) { menu.items = itemsOf(v, b, menu); menu.at = Math.min(menu.at, Math.max(0, menu.items.length - 1)); }
}
function refreshMenu(v, cx) {
  const m = v.cmp, b = v.bot;
  if (!b) { m.menu = null; return; }
  const caret = v.msg.selected_range().end, text = v.msg.value();
  const trig = D.triggerOf(text.slice(0, caret), S.agentOf(b));
  const inside = v.msg.tokens().some((t) => caret > t.range.start && caret < t.range.end);
  const key = trig ? `${trig.kind}:${trig.start}` : null;
  if (!trig || inside || m.dismissed === key) { m.menu = null; if (!trig) m.dismissed = null; return; }
  const same = m.menu && m.menu.kind === trig.kind && m.menu.start === trig.start;
  m.menu = { kind: trig.kind, query: trig.query, start: trig.start, end: caret, at: same && m.menu.query === trig.query ? m.menu.at : 0, drill: same ? m.menu.drill : null, leading: Boolean(trig.leading), items: [] };
  if (trig.kind === "mention") ensurePool(v, cx);
  if (!m.skills[b.slug] || Date.now() - m.skills[b.slug].at > 60000) loadSkills(v, b, cx);
  recomputeMenu(v);
}
const rootsOf = (v, b) => [...new Set([slash(b.home), ...(v.projects?.() ?? []).slice(0, 6).map((p) => slash(p.path))])];
function ensurePool(v, cx) {
  const b = v.bot;
  if (!b) return;
  cx.spawn(async (cx) => { await D.loadPool(rootsOf(v, b)); v.cmp.poolV++; recomputeMenu(v); cx.notify(); });
}
function loadSkills(v, b, cx) {
  v.cmp.skills[b.slug] = { at: Date.now(), list: v.cmp.skills[b.slug]?.list ?? [] };
  cx.spawn(async (cx) => { try { v.cmp.skills[b.slug] = { at: Date.now(), list: await D.skillsOf(b) }; recomputeMenu(v); } catch {} cx.notify(); });
}

function itemsOf(v, b, menu) {
  const agent = S.agentOf(b), q = menu.query.replace(/^skill:/, "");
  const skills = (v.cmp.skills[b.slug]?.list ?? []);
  const skillItems = D.rank(skills, q, (s) => s.name).map((s) => ({ kind: "skill", name: s.name, token: `${D.skillSigil(agent)}${s.name}`, desc: s.about, scope: s.scope }));
  if (menu.kind === "skill") return skillItems;
  if (menu.kind === "slash") {
    const own = ownCommands(agent), mine = new Set(own.map((c) => c[0]));
    const cmds = D.rank([...own, ...D.commandsFor(agent).filter((c) => !mine.has(c[0]))], menu.query, (c) => c[0]).map(([name, desc]) => ({ kind: "command", name, token: `/${name}`, desc }));
    return [...cmds, ...(D.skillSigil(agent) === "/" ? skillItems : [])];
  }
  // `@`: bots (and, with Right arrow, a bot's chats), skills, then files and folders.
  if (menu.drill) {
    const target = v.bots.find((x) => x.slug === menu.drill);
    return target ? D.rank(S.chatsOf(target), menu.query, (c) => c.title).map((c) => ({ kind: "chat", bot: target, chat: c })) : [];
  }
  const bots = D.rank(v.bots.filter((x) => x.slug !== b.slug), menu.query, (x) => x.name).map((x) => ({ kind: "bot", bot: x }));
  const files = D.rank(D.poolOf(rootsOf(v, b)).entries, menu.query, (e) => e.rel, 40).map((e) => ({ kind: "file", entry: e }));
  return [...bots, ...(menu.query ? skillItems : []), ...files];
}
function drill(v, slug, cx) {
  const menu = v.cmp.menu;
  if (!menu) return;
  menu.drill = slug; menu.at = 0;
  recomputeMenu(v);
  cx.notify();
}

// A pick: a command is typed out; a skill, file or bot becomes a pill.
function accept(v, item, cx) {
  const m = v.cmp, menu = m.menu;
  if (!menu || !item) return;
  const range = { start: menu.start, end: menu.end };
  const pill = (token) => { v.msg.replace_range_with_token(range, token); v.msg.replace(" "); };
  if (item.kind === "command" && item.name === "side") pill(SIDE_TOKEN);
  else if (item.kind === "command" && ownCommands(S.agentOf(v.bot)).some((c) => c[0] === item.name) && item.name !== "side") {
    v.msg.set_selected_range(range); v.msg.replace("");
    if (!runOwn(v, item.name, cx)) { v.msg.replace(`${item.token} `); }
  }
  else if (item.kind === "command") { v.msg.set_selected_range(range); v.msg.replace(`${item.token} `); }
  else if (item.kind === "skill") pill({ id: `skill:${item.name}`, text: item.token, label: item.name });
  else if (item.kind === "file") {
    const e = item.entry, name = e.rel.replace(/\/$/, "").split("/").pop();
    pill({ id: `file:${e.path}${e.dir ? "/" : ""}`, text: `@${e.path}${e.dir ? "/" : ""}`, label: `${name}${e.dir ? "/" : ""}` });
  }
  else if (item.kind === "bot") pill({ id: `bot:${item.bot.slug}`, text: `@${item.bot.name}`, label: item.bot.name });
  else if (item.kind === "chat") {
    const home_ = item.chat.id === S.HOME;
    pill({ id: `bot:${item.bot.slug}:${item.chat.id}`, text: `@${item.bot.name}${home_ ? "" : ` (${item.chat.title})`}`, label: home_ ? item.bot.name : `${item.bot.name} · ${item.chat.title}` });
  }
  m.menu = null; m.dismissed = null;
  v.msg.focus();
  cx.notify();
}

// ---- attachments ----

const imageToken = (n, path) => ({ id: `img:${Date.now()}${n}`, text: `[Image: ${path}]`, label: `Image #${n}` });
function addImage(v, path) {
  const m = v.cmp, n = D.imageCount(v.msg.content()) + 1, token = imageToken(n, path);
  m.atts[token.id] = { kind: "image", path, name: D.baseName(path) };
  v.msg.replace_with_token(token);
  v.msg.replace(" ");
}
/** Attaches files (picked, dropped or copied): an image becomes "Image #N", any other file an `@path` pill. */
export function attachFiles(v, paths, cx) {
  for (const raw of paths ?? []) {
    const path = slash(raw);
    if (D.IMAGE.test(path)) addImage(v, path);
    else {
      v.msg.replace_with_token({ id: `file:${path}`, text: `@${path}`, label: D.baseName(path) });
      v.msg.replace(" ");
    }
  }
  v.msg.focus();
  cx.notify();
}
function pickAttachments(v, cx) {
  cx.spawn(async (cx) => {
    try { const files = await pickFiles({ prompt: "Attach", multiple: true }); if (files?.length) attachFiles(v, files, cx); }
    catch (e) { notice(v, `Couldn't attach: ${e?.message ?? e}`); }
    cx.notify();
  });
}
/** A paste that held no text: an image on the clipboard, or files copied in the file manager. */
export function pasteClipboard(v, cx) {
  const b = v.bot;
  if (!b) return;
  cx.spawn(async (cx) => {
    try {
      notice(v, "Saving pasted image…", "info");
      cx.notify();
      const got = await D.clipboardThing();
      v.cmp.notices = v.cmp.notices.filter((n) => n.text !== "Saving pasted image…");
      if (got?.image) addImage(v, await D.keepUpload(b, got.image, `image-${Date.now()}.png`));
      else if (got?.files) attachFiles(v, got.files, cx);
    } catch (e) { v.cmp.notices = v.cmp.notices.filter((n) => n.text !== "Saving pasted image…"); notice(v, `Couldn't paste the image: ${e?.message ?? e}`); }
    cx.notify();
  });
}
// Takes a pill out of the text, and its attachment with it; the images are numbered again.
function removeToken(v, id, cx) {
  const at = v.msg.tokens().find((t) => t.token.id === id);
  if (at) { v.msg.set_selected_range(at.range); v.msg.replace(""); }
  delete v.cmp.atts[id];
  const imgs = v.msg.tokens().filter((t) => D.kindOf(t.token.id) === "img").sort((x, y) => y.range.start - x.range.start);
  imgs.forEach((t, i) => { const label = `Image #${imgs.length - i}`; if (t.token.label !== label) v.msg.replace_range_with_token(t.range, { ...t.token, label }); });
  cx.notify();
}
// A file that went away: pick it again.
function attachAgain(v, id, cx) {
  cx.spawn(async (cx) => {
    try {
      const [file] = (await pickFiles({ prompt: "Attach", multiple: false })) ?? [];
      const at = v.msg.tokens().find((t) => t.token.id === id);
      if (file && at) {
        const path = slash(file);
        v.msg.replace_range_with_token(at.range, { ...at.token, text: `[Image: ${path}]` });
        v.cmp.atts[id] = { ...v.cmp.atts[id], path, name: D.baseName(path), missing: false };
      }
    } catch {}
    cx.notify();
  });
}

// ---- sending ----

const mentionsOf = (content) => content.tokens.filter((t) => D.kindOf(t.token.id) === "bot").map((t) => {
  const [, slug, chat] = t.token.id.split(":");
  return { slug, name: t.token.label.split(" · ")[0], ...(chat ? { chat, title: t.token.label.split(" · ")[1] ?? "" } : {}) };
});
const newId = () => `q${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
const wait = (s) => exec("sleep", [String(s)]);
async function settle(b, chat, gone) {
  for (let i = 0; i < 15 && (gone ? S.term(b, chat) : S.statusOf(b, chat) === "working"); i++) await wait(0.4);
}
// A running chat is restarted for its next message when the model, effort or permission changed (they are flags of the launch).
async function restartIfChanged(b, chat) {
  if (!(await D.takeRestart(b, chat))) return;
  if (S.term(b, chat) && !holds(S.statusOf(b, chat))) { await S.stop(b, chat); await settle(b, chat, true); }
}
async function deliver(b, chat, entry, interrupt) {
  if (interrupt) { await S.interrupt(b, chat); await settle(b, chat, S.driverOf(b) === "opencode"); }
  else await restartIfChanged(b, chat);
  await S.send(b, entry.text, chat, { owner: true, mentions: entry.mentions, raw: entry.raw });
}

/**
 * The Send path (Enter, the Send button; Cmd/Ctrl+Enter with `alternate`). Idle: it is sent. While the agent
 * works it is queued or steered into the turn (Cmd/Ctrl+Enter does the other of the two): Claude Code takes
 * a message typed mid-turn into that turn; an agent that can't ("steerInterrupts") is interrupted first.
 */
/** Is the text a slash command the agent knows (its own, ours, or a skill)? Only those are sent as they are; "/tmp is full" is a message. */
function isCommand(v, b, text) {
  const word = /^\/([\w:-]+)(\s|$)/.exec(text)?.[1];
  if (!word) return false;
  const agent = S.agentOf(b);
  return [...ownCommands(agent), ...D.commandsFor(agent)].some((c) => c[0] === word) || (v.cmp.skills[b.slug]?.list ?? []).some((x) => x.name === word);
}
export function submit(v, cx, alternate = false) {
  const b = v.bot;
  if (!b) return;
  const content = v.msg.content(), typed = content.text.trim();
  if (!typed) return;
  // /side forks the chat; /mcp, /usage, /handoff and a bare /goal open their own views (chatx.js); in goal mode a send is a goal.
  const side = parseSide(typed);
  if (side) { runSide(v, b, content, side, cx); return; }
  const own = /^\/(mcp|usage|handoff|goal)\s*$/.exec(typed);
  if (own && runOwn(v, own[1], cx)) { v.msg.set_value(""); v.cmp.last = ""; return; }
  const goal = Boolean(v.cmp.goalMode);
  const text = goal ? goalMessage(typed) : typed;
  if (goal && text === "/goal") return;
  const chat = v.chat, m = v.cmp, st = S.statusOf(b, chat);
  const entry = { id: newId(), at: Date.now(), text, shown: goal ? text : D.shownText(content), images: D.imageCount(content), mentions: mentionsOf(content), ...(isCommand(v, b, text) ? { raw: true } : {}) };
  if (goal) setGoalMode(v, false, cx);
  m.notices = []; v.note = null;
  const restore = v.msg.content();
  v.msg.set_value(""); m.atts = {}; m.menu = null; m.recall = null; m.last = "";
  rememberSent(v, b, chat, text);
  save(v, cx);
  const action = alternate ? other(m.followUp) : m.followUp;
  if (!holds(st)) dispatch(v, b, chat, entry, { restore }, cx);
  else if (action === "steer" && st === "working") dispatch(v, b, chat, entry, { restore, interrupt: S.driverOf(b) !== "claude" }, cx);
  else enqueue(v, b, chat, entry, cx);
}

function dispatch(v, b, chat, entry, opts, cx) {
  const shown = Boolean(v.cmp) && b.slug === v.sel && chat === v.chat;
  const pend = { text: entry.text, shown: entry.shown, base: shown ? v.items.filter((i) => i.kind === "user").length : 0, at: Date.now() };
  if (shown) { v.pending.push(pend); v.toBottom = true; }
  cx.spawn(async (cx) => {
    try { await deliver(b, chat, entry, opts.interrupt); }
    catch (e) {
      if (shown) v.pending = v.pending.filter((p) => p !== pend);
      notice(v, `Couldn't send: ${e?.message ?? e}`);
      // Back into the box when it is free; else held, to retry.
      if (opts.restore && !v.msg.value() && shown) { v.msg.set_value(opts.restore); v.cmp.last = v.msg.value(); }
      else await D.pushQueue(b, chat, { ...entry, hold: "failed", error: String(e?.message ?? e) }, true);
      await readNow(v);
    }
    cx.notify();
  });
  cx.notify();
}

function enqueue(v, b, chat, entry, cx) {
  cx.spawn(async (cx) => { try { await D.pushQueue(b, chat, entry); await readNow(v); } catch (e) { notice(v, `Couldn't queue: ${e?.message ?? e}`); } cx.notify(); });
  cx.notify();
}

// ---- the queue ----

// Reads the shown chat's held messages into the view.
async function readNow(v) {
  const b = v.bot;
  if (!b || !v.cmp) return;
  const chat = v.chat, key = keyOf(b, chat);
  try { const q = await D.readQueue(b, chat); if (key === draftKey(v)) v.cmp.queue = q; } catch {}
}
/** Reads the shown chat's held messages and draws them. */
export function refreshQueue(v, cx) {
  if (v.bot && v.cmp) cx.spawn(async (cx) => { await readNow(v); cx.notify(); });
}
// Changes the held messages of a chat (`fn` gets what is held and returns what is held now).
function mutate(v, b, chat, fn, cx) {
  cx.spawn(async (cx) => {
    try { await D.changeQueue(b, chat, fn); } catch (e) { notice(v, `Couldn't change the queue: ${e?.message ?? e}`); }
    await readNow(v);
    cx.notify();
  });
}
// Send now: steers into the running turn; an agent that can't be steered, or one waiting on a permission, is interrupted first.
function sendCard(v, b, chat, id, cx) {
  cx.spawn(async (cx) => {
    const entry = await D.takeQueued(b, chat, id), st = S.statusOf(b, chat);
    if (entry) dispatch(v, b, chat, { ...entry, hold: undefined, error: undefined }, { interrupt: (st === "working" && S.driverOf(b) !== "claude") || st === "blocked" }, cx);
    await readNow(v);
    cx.notify();
  });
}
function steerHead(v, cx) {
  const b = v.bot, head = v.cmp.queue.items[0];
  if (b && head) sendCard(v, b, v.chat, head.id, cx);
}
function startEdit(v, e, cx) {
  const m = v.cmp;
  m.editId = e.id; m.editState.set_value(e.text); m.editState.focus();
  cx.notify();
}
function saveEdit(v, cx) {
  const m = v.cmp, b = v.bot, text = m.editState.value().trim(), id = m.editId;
  m.editId = null;
  if (!b || !id) return;
  if (!text) mutate(v, b, v.chat, (q) => ({ ...q, items: q.items.filter((e) => e.id !== id) }), cx);
  else mutate(v, b, v.chat, (q) => ({ ...q, items: q.items.map((e) => (e.id === id ? { ...e, text, shown: text } : e)) }), cx);
  v.msg.focus();
  cx.notify();
}
const setPaused = (v, b, chat, paused, cx) => mutate(v, b, chat, (q) => ({ ...q, paused }), cx);

/** Every two seconds, for every bot: the first held message of a chat that is free goes (unless it is paused or just sent one). */
export function drainQueues(v, bots, cx) {
  for (const b of bots) for (const c of S.allChats(b)) {
    const st = S.statusOf(b, c.id), key = keyOf(b, c.id);
    if (holds(st) || draining.has(key)) continue;
    cx.spawn(async (cx) => {
      draining.add(key);
      try {
        const q = await D.readQueue(b, c.id), head = q.items[0];
        if (!head || q.paused || head.hold === "failed" || Date.now() - (q.sentAt ?? 0) < 6000) return;
        const entry = await D.takeQueued(b, c.id, head.id);
        if (entry) dispatch(v, b, c.id, entry, {}, cx);
      } catch {}
      finally { draining.delete(key); }
      if (draftKey(v) === key) await readNow(v);
      cx.notify();
    });
  }
}

// ---- stop ----

function stopChat(v, b, cx) {
  const k = keyOf(b, v.chat);
  v.cmp.stopping[k] = Date.now();
  cx.spawn(async (cx) => {
    try {
      await S.interrupt(b, v.chat);
      // What was held does not go on into a stopped turn: the queue waits for the owner (Orca's "Paused").
      const q = await D.readQueue(b, v.chat);
      if (q.items.length && !q.paused) await setPaused(v, b, v.chat, true, cx);
    } catch (e) { delete v.cmp.stopping[k]; notice(v, `Couldn't stop: ${e?.message ?? e}`); }
    cx.notify();
  });
  cx.notify();
}

/** Every 1.5 s, the shown bot: its queue, the Stopping state, the context ring. */
export function tickComposer(v, b, cx) {
  const m = v.cmp, k = keyOf(b, v.chat), st = S.statusOf(b, v.chat);
  if (m.stopping[k] && (st !== "working" || Date.now() - m.stopping[k] > 12000)) delete m.stopping[k];
  refreshGoal(v, b, cx);
  refreshQueue(v, cx);
  drainQueues(v, [b], cx);
  const key = `${k}/${S.chatsOf(b).find((c) => c.id === v.chat)?.session}`;
  if (S.driverOf(b) === "claude" && (key !== m.ctxKey || Date.now() - m.ctxAt > 6000)) {
    m.ctxKey = key; m.ctxAt = Date.now();
    const session = S.chatsOf(b).find((c) => c.id === v.chat)?.session;
    (S.contextUsage?.(b, v.chat) ?? D.contextOf(session, b.model)).then((c) => { if (m.ctxKey === key) { m.ctx = c; cx.notify(); } }).catch(() => {});
  }
}

// ---- model, effort and permission ----

/** Changes how the bot runs, from the next message: the choice is kept now; a running chat restarts on its next message. */
export function setSession(v, b, patch, cx) {
  const was = {};
  for (const key of Object.keys(patch)) was[key] = b[key];
  v.cmp.open = null; v.note = null;
  Object.assign(b, patch);
  cx.spawn(async (cx) => {
    try {
      await S.saveMeta(b, patch);
      if (S.driverOf(b) !== "opencode") await D.markRestart(b, S.chatsOf(b).filter((c) => S.term(b, c.id)).map((c) => c.id));
    } catch (e) { Object.assign(b, was); notice(v, `Couldn't change that: ${e?.message ?? e}`); }
    cx.notify();
  });
  cx.notify();
}
function loadModels(v, b, cx) {
  const agent = S.agentOf(b);
  if (v.models[agent]) return;
  cx.spawn(async (cx) => {
    try { v.models[agent] = await S.modelsOf(agent); }
    catch (e) { notice(v, `Couldn't list ${S.agentName(agent)}'s models: ${e?.message ?? e}`); }
    cx.notify();
  });
}

// ---- drawing ----

/**
 * The composer: the `@` and `/` pickers, the queue, notices, and the box with its toolbar.
 * `opts.room`: { msg, send(cx) } draws the box over a group room's own editor (no queue, drafts or pickers).
 */
export function renderComposer(v, b, t, opts = {}) {
  const m = v.cmp;
  if (opts.room) return roomBox(v, t, opts.room);
  const st = S.statusOf(b, v.chat), working = st === "working", draft = Boolean(v.msg.value().trim()), k = keyOf(b, v.chat);
  const glow = (v.glow ?? 0) > Date.now();
  const w = m.w, wide = w >= 520;
  const hidden = { ring: w < 340, perm: w < 300, attach: w < 260 };
  const overflow = hidden.ring || hidden.perm || hidden.attach;
  const stopping = Boolean(m.stopping[k]);
  const stops = working && !draft;
  const hold = holds(st);
  const mono = settings().font_family ?? "monospace";

  const pill = (ctx) => {
    const token = ctx.token, kind = D.kindOf(token.id), icon = token.id.endsWith("/") ? "folder" : TOKEN_ICON[kind] ?? "file";
    return h_flex().h(Math.min(ctx.line_height || 22, 22)).px(6).gap(4).items_center().flex_none().rounded(6).border_1()
      .border_color(ctx.selected ? t.accent : t.border).bg(t.raised).text_size(12.5)
      .child(ic(icon, 12, t.muted)).child(div().max_w(220).truncate().child(token.label ?? token.text));
  };

  // What a held modifier does to Send, as Orca previews it: Queue, Steer or Interrupt & send.
  const steerKind = working ? (m.followUp === "queue" ? (S.driverOf(b) !== "claude" ? "interrupt" : "steer") : "queue") : null;
  const preview = m.mod && working && (draft || m.queue.items.length) ? (draft ? steerKind : "steer-queued") : null;
  const previewLabel = preview === "queue" ? "Queue" : preview === "interrupt" ? "Interrupt & send" : preview === "steer-queued" ? "Steer queued" : "Steer";
  const sendTip = working && draft ? `${KEYS} to ${steerKind === "queue" ? "queue" : steerKind === "interrupt" ? "interrupt & send" : "steer"}` : "Send";

  const primary = preview
    ? h_flex().id("send-preview").h(32).px(12).gap(6).flex_none().items_center().justify_center().rounded(32).cursor_pointer().bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium()
      .on_click((_e, cx) => (preview === "steer-queued" ? steerHead(v, cx) : submit(v, cx, true)))
      .child(ic(preview === "queue" ? "list-end" : preview === "interrupt" ? "circle-stop" : "corner-down-right", 14, t.solid_foreground)).child(previewLabel)
    : stops
      ? h_flex().id("stop").h(32).px(stopping ? 12 : 0).min_w(32).gap(6).flex_none().items_center().justify_center().rounded(32).bg(t.solid).opacity(stopping ? 0.7 : 1)
        .tooltip(stopping ? "Stopping…" : "Stop the agent").when(!stopping, (el) => el.cursor_pointer().on_click((_e, cx) => stopChat(v, b, cx)))
        .child(stopping ? spinner(12, t.solid_foreground) : ic("square", 12, t.solid_foreground))
        .when(stopping, (el) => el.child(div().text_size(12).text_color(t.solid_foreground).child("Stopping…")))
      : h_flex().id("send").size(32).flex_none().items_center().justify_center().rounded(32).cursor_pointer().tooltip(sendTip)
        .bg(draft ? t.solid : t.raised).on_click((_e, cx) => submit(v, cx, false))
        .child(ic("arrow-up", 16, draft ? t.solid_foreground : t.dim));

  const tool = (id, icon, tip, action, on) => h_flex().id(id).size(28).flex_none().items_center().justify_center().rounded(6).cursor_pointer().tooltip(tip)
    .bg(on ? t.selected : CLEAR).hover((s) => s.bg(t.hover)).on_click((_e, cx) => action(cx)).child(ic(icon, 16, t.muted));

  const popover = (name, anchor, trigger, body) => Popover.new(`pop-${name}`).open(m.open === name).anchor(anchor)
    .on_open_change((open, cx) => { m.open = open ? name : m.open === name ? null : m.open; if (open && name === "model") { loadModels(v, b, cx); m.modelSearch.focus(); } cx.notify(); })
    .trigger(trigger).when(m.open === name, (el) => el.content(body));

  const mode = modeOf(b), modeList = modesOf(b);
  const modeRows = () => v_flex().gap(2).children(modeList.map((key) => {
    const [label, about, icon] = MODES[key], on = key === mode;
    return h_flex().id(`mode-${key}`).px(8).py(6).gap(8).items_start().rounded(6).cursor_pointer().bg(on ? t.selected : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
      .on_click((_e, cx) => setSession(v, b, { permission: key }, cx))
      .child(div().pt(2).child(ic(icon, 14, key === "full" ? ORANGE : t.muted)))
      .child(v_flex().flex_1().min_w(0).child(div().text_size(13).text_color(key === "full" ? ORANGE : t.foreground).child(label)).child(div().text_size(12).text_color(t.muted).child(about)))
      .child(div().w(14).flex_none().pt(2).child(on ? ic("check", 14, t.muted) : div()));
  }));
  const permTrigger = h_flex().id("perm").h(28).px(wide ? 8 : 6).gap(6).flex_none().items_center().rounded(6).cursor_pointer().tooltip(`Permissions: ${MODES[mode][0]}`)
    .bg(m.open === "perm" ? t.selected : CLEAR).hover((s) => s.bg(t.hover)).text_size(12).text_color(mode === "full" ? ORANGE : t.muted)
    .child(ic(MODES[mode][2], 16, mode === "full" ? ORANGE : t.muted)).when(wide, (el) => el.child(MODES[mode][0]));
  const permBody = v_flex().id("perm-body").w(320).p(4).rounded(8).border_1().border_color(t.border).bg(t.popover)
    .child(div().px(8).pt(6).pb(4).text_size(11).font_semibold().text_color(t.dim).child("Permissions")).child(modeRows())
    .child(div().px(8).py(6).text_size(11.5).text_color(t.dim).child("A change applies from your next message."));

  // The model picker: search, the list with descriptions, effort, how a send acts while the agent works, the agent.
  const agent = S.agentOf(b), models = v.models[agent] ?? S.AGENTS[agent]?.models ?? [["", "Default"]];
  const efforts = S.AGENTS[agent]?.efforts ?? null;
  const modelName = b.model ? labelOf(models, b.model) : S.agentName(agent);
  const picked = [modelName, b.effort && efforts ? labelOf(efforts, b.effort) : ""].filter(Boolean).join(" ");
  const terms = m.modelSearch.value().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = models.filter(([key, label]) => { const text = `${label} ${key} ${MODEL_ABOUT[key] ?? ""}`.toLowerCase(); return terms.every((x) => text.includes(x)); });
  const modelRow = ([key, label]) => {
    const on = (b.model ?? "") === key, about = MODEL_ABOUT[key] ?? (key === "" ? `${S.agentName(agent)}'s own default` : "");
    return h_flex().id(`model-${key || "default"}`).px(8).py(6).gap(8).items_center().rounded(6).cursor_pointer().bg(on ? t.selected : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
      .on_click((_e, cx) => { if (!on) setSession(v, b, { model: key }, cx); })
      .child(v_flex().flex_1().min_w(0).child(div().text_size(13).truncate().child(label)).when(Boolean(about), (el) => el.child(div().text_size(12).text_color(t.muted).truncate().child(about))))
      .child(div().w(14).flex_none().child(on ? ic("check", 14, t.muted) : div()));
  };
  const seg = (id, options, value, pick) => h_flex().flex_wrap().gap(4).children(options.map(([key, text]) => {
    const on = value === key;
    return h_flex().id(`${id}-${key || "d"}`).h(24).px(10).items_center().rounded(6).cursor_pointer().border_1().border_color(on ? t.accent : t.input).bg(on ? t.selected : CLEAR)
      .text_size(11.5).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover)).on_click((_e, cx) => pick(key, cx)).child(text);
  }));
  const steerName = S.driverOf(b) !== "claude" ? "Interrupt & send" : "Steer";
  const head = (text) => div().px(8).pt(8).pb(4).text_size(11).font_semibold().text_color(t.dim).child(text);
  const modelBody = v_flex().id("model-body").w(384).p(4).rounded(8).border_1().border_color(t.border).bg(t.popover)
    .when(S.driverOf(b) !== "screen", (el) => el
      .child(h_flex().h(32).px(8).gap(8).items_center().border_b(1).border_color(t.border).child(ic("search", 14, t.dim)).child(Input.new(m.modelSearch).w_full().text_size(13)))
      .child(v_flex().id("model-list").max_h(233).overflow_y_scrollbar().py(4).gap(2)
        .children(shown.map(modelRow))
        .when(!shown.length, (x) => x.child(div().px(8).py(8).text_size(12).text_color(t.muted).child("No models match your search.")))))
    .when(Boolean(efforts), (el) => el.child(head("Effort")).child(div().px(8).pb(6).child(seg("effort", efforts, b.effort ?? "", (key, cx) => setSession(v, b, { effort: key }, cx)))))
    .child(head("When the agent is working")).child(div().px(8).pb(6).child(seg("follow", [["queue", "Queue"], ["steer", steerName]], m.followUp, (key, cx) => setFollowUp(v, key, cx))))
    .when(v.agents.length > 1, (el) => el.child(head("Agent")).child(v_flex().gap(2).pb(4).children(v.agents.map((key) => {
      const on = key === agent;
      return h_flex().id(`agent-${key}`).px(8).py(6).gap(8).items_center().rounded(6).cursor_pointer().bg(on ? t.selected : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
        .on_click((_e, cx) => { m.open = null; if (!on) v.switchAgent(b, key, cx); cx.notify(); })
        .child(div().flex_1().text_size(13).child(on ? S.agentName(key) : `New ${S.agentName(key)} Chat`)).child(div().w(14).flex_none().child(on ? ic("check", 14, t.muted) : div()));
    }))));
  const modelTrigger = h_flex().id("chip-model").h(28).px(8).gap(4).flex_none().items_center().rounded(6).cursor_pointer().tooltip(["Model and effort", picked].join(": "))
    .bg(m.open === "model" ? t.selected : CLEAR).hover((s) => s.bg(t.hover)).text_size(12).text_color(m.open === "model" ? t.foreground : t.muted)
    .child(div().max_w(180).truncate().child(picked)).child(ic("chevron-down", 12, t.dim));

  // The context ring: how much of the model's window the last answer used.
  const ctx = m.ctx;
  const ring = ctx ? HoverCard.new("ctx-ring").open_delay(150).close_delay(100).anchor("bottom_right")
    .trigger(h_flex().id("ctx").size(28).flex_none().items_center().justify_center().rounded(6).hover((s) => s.bg(t.hover))
      .child(div().child(ic(`ring/ring-${Math.round(Math.min(100, ctx.pct) / 5) * 5}`, 16, ctx.pct >= 90 ? t.ansi1 : t.muted))))
    .content(v_flex().w(288).p(16).gap(8).rounded(8).border_1().border_color(t.border).bg(t.popover)
      .child(h_flex().justify_between().text_size(13).child(div().font_medium().child("Context")).child(div().text_color(t.muted).child(`${D.tokens(ctx.used)}/${D.tokens(ctx.window)}`)))
      .child(div().h(6).w_full().rounded(6).bg(t.raised).overflow_hidden().child(div().h(6).w(`${Math.max(1, Math.min(100, ctx.pct))}%`).rounded(6).bg(ctx.pct >= 90 ? t.ansi1 : t.foreground)))
      .children(ctx.rows.map(([name, n]) => h_flex().justify_between().text_size(12).child(div().text_color(t.foreground).child(name)).child(div().text_color(t.muted).child(`${Math.round((n / ctx.window) * 1000) / 10}%`))))
      .child(div().text_size(11).text_color(t.muted).child("Estimated from the last response."))) : null;

  const moreBody = v_flex().id("more-body").w(288).p(4).rounded(8).border_1().border_color(t.border).bg(t.popover).gap(2)
    .when(hidden.attach, (el) => el.child(h_flex().id("more-attach").h(32).px(8).gap(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { m.open = null; pickAttachments(v, cx); }).child(ic("paperclip", 16, t.muted)).child(div().text_size(13).child("Attach file"))))
    .when(hidden.perm && modeList.length > 0, (el) => el.child(head("Permissions")).child(modeRows()))
    .when(hidden.ring && Boolean(ctx), (el) => el.child(h_flex().px(8).py(6).gap(8).items_center().child(ic(`ring/ring-${Math.round(Math.min(100, ctx.pct) / 5) * 5}`, 16, t.muted))
      .child(div().text_size(12).text_color(t.muted).child(`Context ${D.tokens(ctx.used)}/${D.tokens(ctx.window)}`))));

  const toolbar = h_flex().w_full().items_center().justify_between().gap(8).pt(2)
    .child(h_flex().items_center().gap(2)
      .when(Boolean(m.goalMode), (el) => el.child(goalChip(v, t)))
      .when(!hidden.attach, (el) => el.child(tool("attach", "paperclip", "Attach file", (cx) => pickAttachments(v, cx))))
      .when(!hidden.perm && modeList.length > 0, (el) => el.child(popover("perm", "bottom_left", permTrigger, permBody)))
      .when(overflow, (el) => el.child(popover("more", "bottom_left", tool("more", "ellipsis", "More chat controls", () => {}, m.open === "more"), moreBody))))
    .child(h_flex().items_center().gap(6)
      .child(popover("model", "bottom_right", modelTrigger, modelBody))
      .when(Boolean(ring) && !hidden.ring, (el) => el.child(ring))
      .child(primary));

  const queue = queueView(v, b, t), strip = attachStrip(v, t);
  return v_flex().id("composer-wrap").relative().w_full().flex_none().items_center().px(24)
    .child(v_flex().w_full().max_w(colW())
      .when(Boolean(queue), (el) => el.child(queue))
      .when(Boolean(goalBanner(v, b, t)), (el) => el.child(goalBanner(v, b, t)))
      .when(mcpOpen(v), (el) => el.child(mcpTray(v, b, t)))
      .when(m.notices.length > 0, (el) => el.child(noticeView(v, t)))
      .child(v_flex().id("composer").relative().w_full()
        .when(Boolean(m.menu), (el) => el.child(menuView(v, b, t, mono)))
        .child(v_flex().id("composer-card").w_full().p(6).gap(4).rounded(12).border_1().border_color(glow ? t.accent : t.input).bg(t.surface)
          .on_size_change((size, cx) => { const next = Math.round(size.width / 10) * 10; if (next !== m.w) { m.w = next; cx.notify(); } })
          // Files dropped on the box are attached (Herdr gives no drag-over event, so there is no drop veil).
          .on_drop((e, cx) => attachFiles(v, e.paths ?? [], cx))
          .on_key_down((e, cx) => onKey(v, e, cx))
          .on_modifiers_changed((e, cx) => { const held = IS_MAC ? e.modifiers.platform : e.modifiers.control; if (held !== m.mod) { m.mod = held; cx.notify(); } })
          .when(Boolean(strip), (el) => el.child(strip))
          .when(Boolean(m.goalMode) && !draft, (el) => el.child(goalHint(t)))
          .child(div().px(6).pt(4).child(Textarea.new(v.msg).w_full().text_size(fs(14)).when(Boolean(ink(t)), (x) => x.text_color(ink(t))).token((ctx) => pill(ctx))))
          .child(toolbar))));
}

// The room's box: the same card over the room's own editor.
function roomBox(v, t, room) {
  const draft = Boolean(room.msg.value().trim());
  return v_flex().id("composer-room").w_full().max_w(colW()).p(6).gap(4).rounded(12).border_1().border_color(t.input).bg(t.surface)
    .on_drop((e, cx) => { const had = room.msg.value(); room.msg.set_value(`${had}${had && !had.endsWith("\n") ? "\n" : ""}${(e.paths ?? []).join("\n")}\n`); cx.notify(); })
    .child(div().px(6).pt(4).child(Textarea.new(room.msg).w_full().text_size(14)))
    .child(h_flex().w_full().justify_end().child(h_flex().id("room-send").size(32).items_center().justify_center().rounded(32).cursor_pointer().bg(draft ? t.solid : t.raised)
      .on_click((_e, cx) => room.send(cx)).child(ic("arrow-up", 16, draft ? t.solid_foreground : t.dim))));
}

// The thumbnails of the images and the chips of the pasted texts in the box, as Orca lists them above the editor.
function attachStrip(v, t) {
  const m = v.cmp, found = v.msg.tokens().filter((x) => ["img", "txt"].includes(D.kindOf(x.token.id)));
  if (!found.length) return null;
  let n = 0;
  const x = (id) => h_flex().id(`rm-${id}`).absolute().top(-6).right(-6).size(16).items_center().justify_center().rounded(16).border_1().border_color(t.border).bg(t.background).cursor_pointer()
    .tooltip("Remove attachment").on_click((_e, cx) => removeToken(v, id, cx)).child(ic("x", 11, t.muted));
  return h_flex().flex_wrap().gap(8).px(4).pt(6).pb(4).children(found.map(({ token }) => {
    const a = m.atts[token.id] ?? { kind: D.kindOf(token.id) === "txt" ? "text" : "image", name: token.label };
    if (a.kind === "text") {
      return h_flex().id(`att-${token.id}`).relative().h(56).max_w(180).px(10).gap(8).items_center().rounded(6).border_1().border_color(t.border).bg(t.background)
        .child(ic("file-text", 16, t.muted)).child(v_flex().min_w(0).child(div().text_size(12).text_color(t.foreground).truncate().child("Pasted text")).child(div().text_size(11).text_color(t.muted).truncate().child(`${a.lines ?? 0} lines · ${D.tokens(a.bytes ?? 0).replace(/k$/, " KB")}`)))
        .child(x(token.id)).tooltip(clip(a.preview ?? "", 400));
    }
    n++;
    if (a.missing) {
      const pasted = /\/uploads\/image-\d+\.png$/.test(a.path ?? "");
      return h_flex().id(`att-${token.id}`).relative().h(56).max_w(160).px(8).gap(8).items_center().rounded(6).border_1().border_color(t.input).bg(t.background)
        .when(!pasted, (el) => el.cursor_pointer().on_click((_e, cx) => attachAgain(v, token.id, cx)))
        .child(ic("image-off", 16, t.muted)).child(v_flex().min_w(0).child(div().text_size(12).text_color(t.foreground).truncate().child(pasted ? "Pasted image" : a.name)).child(div().text_size(11).text_color(t.muted).child(pasted ? "Not kept" : "Attach again")))
        .child(x(token.id));
    }
    return div().id(`att-${token.id}`).relative().size(56).flex_none().rounded(6).border_1().border_color(t.border).bg(t.background).tooltip(a.name ?? "")
      .child(image(a.path).size(54).rounded(5))
      .child(div().absolute().bottom(2).left(2).px(4).rounded(8).bg(t.background).opacity(0.85).text_size(9).text_color(t.foreground).child(`#${n}`))
      .child(x(token.id));
  }));
}

// What the composer says: "Couldn't send", "Paste not saved" and the like, errors first.
function noticeView(v, t) {
  const list = [...v.cmp.notices].sort((x, y) => Number(y.kind === "error") - Number(x.kind === "error"));
  return v_flex().w_full().mb(6).rounded(6).border_1().border_color(list[0].kind === "error" ? t.ansi1 : t.border).bg(t.surface).overflow_hidden()
    .children(list.map((n, i) => h_flex().id(`notice-${n.key}`).px(10).py(6).gap(8).items_center().text_size(12).when(i > 0, (el) => el.border_t(1).border_color(t.border))
      .child(ic("info", 14, n.kind === "error" ? t.ansi1 : t.muted)).child(div().flex_1().min_w(0).text_color(n.kind === "error" ? t.foreground : t.muted).child(n.text))
      .when(n.kind === "error", (el) => el.child(h_flex().id(`dismiss-${n.key}`).size(18).items_center().justify_center().rounded(4).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Dismiss")
        .on_click((_e, cx) => { v.cmp.notices = v.cmp.notices.filter((x) => x !== n); cx.notify(); }).child(ic("x", 12, t.muted))))));
}

// The `@` and `/` pickers, over the box.
function menuView(v, b, t, mono) {
  const m = v.cmp, menu = m.menu;
  const heading = (text, right) => h_flex().px(8).pt(6).pb(4).justify_between().text_size(10).font_semibold().text_color(t.dim).child(text.toUpperCase()).when(Boolean(right), (el) => el.child(div().font_normal().child(right)));
  const rows = [];
  let n = 0, last = "";
  const add = (item, body) => {
    const i = n++, on = i === menu.at;
    rows.push(h_flex().id(`pick-${i}`).px(8).py(6).gap(8).items_start().rounded(6).cursor_pointer().bg(on ? t.selected : CLEAR)
      .on_mouse_move((_e, cx) => { if (menu.at !== i) { menu.at = i; cx.notify(); } })
      .on_click((_e, cx) => accept(v, item, cx)).child(body));
  };
  const group = (name, right) => { if (last !== name) { last = name; rows.push(heading(name, right)); } };
  const agent = S.agentOf(b), grouped = D.skillSigil(agent) === "/" && (D.commandsFor(agent).length > 0);
  const active = menu.items[menu.at];
  for (const item of menu.items) {
    if (item.kind === "command") {
      if (grouped) group("Commands");
      add(item, v_flex().flex_1().min_w(0).child(div().text_size(12.5).font_medium().font_family(mono).truncate().child(item.token)).when(Boolean(item.desc), (el) => el.child(div().text_size(12).text_color(t.muted).truncate().child(item.desc))));
    } else if (item.kind === "skill") {
      if (menu.kind !== "mention" && grouped) group("Skills"); else if (menu.kind === "mention") group("Skills");
      add(item, h_flex().flex_1().min_w(0).gap(8).items_start().child(div().pt(2).child(ic("package", 14, t.muted)))
        .child(v_flex().flex_1().min_w(0).child(div().text_size(12.5).font_medium().font_family(mono).truncate().child(item.token)).when(Boolean(item.desc), (el) => el.child(div().text_size(12).text_color(t.muted).truncate().child(item.desc))))
        .child(div().pt(2).text_size(10).text_color(t.muted).child(item.scope)));
    } else if (item.kind === "bot") {
      group("Bots", active?.kind === "bot" ? "Right arrow for chats" : "");
      add(item, h_flex().flex_1().min_w(0).gap(8).items_center().child(v.avatar(item.bot, t, 20)).child(div().text_size(13).truncate().child(item.bot.name))
        .when(Boolean(item.bot.paused), (el) => el.child(div().text_size(11).text_color(t.dim).child("paused"))).child(div().flex_1())
        .child(h_flex().id(`drill-${item.bot.slug}`).h(24).px(6).gap(2).items_center().rounded(6).text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { drill(v, item.bot.slug, cx); cx.stop_propagation(); }).child("Chats").child(ic("chevron-right", 12, t.muted))));
    } else if (item.kind === "chat") {
      add(item, h_flex().flex_1().min_w(0).gap(8).items_center().child(ic("message-square", 14, t.muted)).child(div().flex_1().min_w(0).text_size(13).truncate().child(item.chat.title))
        .child(div().text_size(10).text_color(t.muted).child(item.chat.created ? ago(Date.parse(item.chat.created)) : "")));
    } else {
      group("Files");
      const e = item.entry, name = e.rel.replace(/\/$/, "").split("/").pop(), dir = e.rel.replace(/\/$/, "").split("/").slice(0, -1).join("/");
      add(item, h_flex().flex_1().min_w(0).gap(8).items_center().child(ic(e.dir ? "folder" : "file", 14, t.muted)).child(div().text_size(13).truncate().child(`${name}${e.dir ? "/" : ""}`))
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.dim).truncate().child([e.root, dir].filter(Boolean).join(" · "))));
    }
  }
  // What the list says when it is empty or still filling.
  const pool = menu.kind === "mention" && !menu.drill ? D.poolOf(rootsOf(v, b)) : null;
  const status = (text, busy) => rows.push(h_flex().px(8).py(6).gap(8).items_center().text_size(12).text_color(t.muted).when(busy, (el) => el.child(spinner(12, t.muted))).child(text));
  if (menu.drill) {
    const target = v.bots.find((x) => x.slug === menu.drill);
    rows.unshift(h_flex().id("drill-back").px(8).py(6).gap(6).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(12).on_click((_e, cx) => drill(v, null, cx))
      .child(ic("chevron-left", 14, t.muted)).child(v.avatar(target ?? b, t, 16)).child(div().font_medium().truncate().child(target?.name ?? "")));
    if (target && !menu.items.length) status(menu.query ? "No matching chats" : "No other chats");
    else if (target && S.chatsOf(target).length === 1 && !menu.query) status("No other chats");
  } else if (pool) {
    if (!menu.items.some((x) => x.kind === "file") && pool.loading) status("Loading files…", true);
    else if (!menu.items.length) status(pool.failed ? "Couldn't load files" : "No matching files");
  } else if (!menu.items.length) {
    const cmds = D.commandsFor(agent).length > 0 && menu.kind === "slash";
    status(menu.kind === "skill" || !cmds ? "No matching skills" : "No matching commands or skills");
  }
  return v_flex().id("cmp-menu").absolute().bottom("100%").left(0).w_full().mb(4).max_h(288).p(4).rounded(8).border_1().border_color(t.border).bg(t.popover)
    .overflow_y_scrollbar().track_scroll(m.menuScroll).children(rows);
}

// The messages held while the agent works: "{n} queued", a card each with Steer, Edit message, Delete.
function queueView(v, b, t) {
  const m = v.cmp, q = m.queue, items = q.items;
  if (!items.length && !q.paused) return null;
  const chat = v.chat;
  const cap = m.showAll || m.editId ? items.length : Math.min(ROW_CAP, items.length), more = items.length - cap;
  const state = q.paused ? "Paused" : "Queued";
  const btn = (id, label, icon, action, solid, disabled) => h_flex().id(id).h(24).px(8).gap(4).flex_none().items_center().rounded(6).text_size(12).cursor_pointer()
    .border_1().border_color(solid ? t.solid : CLEAR).bg(solid ? t.solid : CLEAR).text_color(solid ? t.solid_foreground : t.muted).hover((s) => s.bg(solid ? t.solid : t.hover)).on_click((_e, cx) => action(cx))
    .child(ic(icon, 12, solid ? t.solid_foreground : t.muted)).child(label);
  const header = h_flex().h(32).px(6).gap(4).items_center()
    .child(h_flex().id("queue-fold").h(24).px(6).gap(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(12).text_color(t.muted)
      .on_click((_e, cx) => { m.queueOpen = !m.queueOpen; cx.notify(); })
      .child(div().font_medium().text_color(t.foreground).child(m.queueOpen ? state : `${q.paused ? "Paused · " : ""}${items.length} queued`))
      .child(ic(m.queueOpen ? "chevron-up" : "chevron-down", 12, t.muted)))
    .child(div().flex_1())
    .when(items.length > 0, (el) => el.child(btn("queue-clear", "Clear all", "trash", (cx) => mutate(v, b, chat, (x) => ({ ...x, items: [] }), cx))))
    .when(q.paused, (el) => el.child(btn("queue-resume", "Resume", "play", (cx) => setPaused(v, b, chat, false, cx), true)));
  const headSteers = m.mod && items.length > 0 && !m.editId;
  const busy = S.statusOf(b, chat);
  const kind = (e) => (e.hold === "failed" && busy !== "working" ? "retry" : busy === "blocked" ? "interrupt" : busy === "working" ? (S.driverOf(b) !== "claude" ? "interrupt" : "steer") : "send");
  const LABEL = { retry: "Retry", interrupt: "Interrupt & send", steer: "Steer", send: "Send" };
  const TIP = { retry: "Couldn't send. Try again", interrupt: "Stop the agent's current turn and send this message now", steer: "Send now, while the agent keeps working", send: "Send this message now" };
  const ICON = { retry: "rotate-ccw", interrupt: "circle-stop", steer: "corner-down-right", send: "send" };
  const rowOf = (e, i) => {
    if (m.editId === e.id) {
      return v_flex().id(`q-${e.id}`).px(10).py(6).gap(6)
        .child(div().p(6).rounded(6).border_1().border_color(t.input).bg(t.background).child(Textarea.new(m.editState).w_full().text_size(14)))
        .child(h_flex().gap(6).justify_end().child(btn(`qe-cancel-${e.id}`, "Cancel", "x", (cx) => { m.editId = null; cx.notify(); })).child(btn(`qe-save-${e.id}`, "Save", "check", (cx) => saveEdit(v, cx), true)));
    }
    const hov = m.hover === e.id, open = m.expanded.has(e.id), long = e.shown.length > 90 || e.shown.includes("\n");
    const dragging = m.drag?.active && m.drag.id === e.id, k = kind(e);
    return h_flex().id(`q-${e.id}`).px(10).py(6).gap(4).items_center().when(open, (el) => el.items_start()).opacity(dragging ? 0.45 : 1)
      .bg(headSteers && i === 0 ? t.selected : CLEAR)
      .on_hover((h, cx) => { const next = h ? e.id : m.hover === e.id ? null : m.hover; if (next !== m.hover) { m.hover = next; cx.notify(); } })
      .child(h_flex().id(`qg-${e.id}`).size(14).flex_none().items_center().justify_center().when(hov && items.length > 1 && !m.editId, (el) => el.cursor_grab())
        .on_mouse_down("left", (ev) => { if (items.length > 1 && !m.editId && ev?.position) m.drag = { id: e.id, index: i, y0: ev.position.y, active: false, target: i }; })
        .child(e.hold === "failed" ? ic("info", 14, t.ansi1) : hov && items.length > 1 ? ic("grip-vertical", 14, t.muted) : ic("list-end", 14, t.muted)))
      .child(v_flex().flex_1().min_w(0)
        .child(open ? div().id(`qt-${e.id}`).max_h(240).overflow_y_scrollbar().text_size(14).child(e.shown) : div().text_size(14).truncate().child(e.shown.split("\n")[0]))
        .when(e.hold === "failed", (el) => el.child(div().text_size(12).text_color(t.ansi1).truncate().child("Couldn't send"))))
      .when(hov && !m.editId, (el) => el.child(h_flex().gap(1)
        .child(h_flex().id(`qed-${e.id}`).size(24).items_center().justify_center().rounded(6).cursor_pointer().tooltip("Edit message").hover((s) => s.bg(t.hover)).on_click((_e, cx) => startEdit(v, e, cx)).child(ic("pencil", 14, t.muted)))
        .child(h_flex().id(`qdl-${e.id}`).size(24).items_center().justify_center().rounded(6).cursor_pointer().tooltip("Delete").hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => mutate(v, b, chat, (x) => ({ ...x, items: x.items.filter((y) => y.id !== e.id) }), cx)).child(ic("trash", 14, t.muted)))))
      .when(e.images > 0, (el) => el.child(h_flex().h(24).px(4).gap(3).items_center().text_size(12).text_color(t.muted).child(ic("image", 14, t.muted)).child(String(e.images))))
      .when(open || long, (el) => el.child(h_flex().id(`qx-${e.id}`).size(24).items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(open ? "Show less" : "Show full message")
        .on_click((_e, cx) => { if (open) m.expanded.delete(e.id); else m.expanded.add(e.id); cx.notify(); }).child(ic(open ? "chevron-up" : "chevron-down", 14, t.muted))))
      .child(h_flex().id(`qs-${e.id}`).h(24).px(8).gap(4).flex_none().items_center().rounded(6).text_size(12).text_color(t.foreground).cursor_pointer().tooltip(TIP[k])
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => sendCard(v, b, chat, e.id, cx)).child(ic(ICON[k], 12, k === "retry" ? t.ansi1 : t.muted)).child(LABEL[k]));
  };
  const list = [];
  items.slice(0, cap).forEach((e, i) => {
    if (m.drag?.active && m.drag.target === i) list.push(div().h(2).flex_none().bg(t.accent));
    list.push(rowOf(e, i));
  });
  if (m.drag?.active && m.drag.target === cap) list.push(div().h(2).flex_none().bg(t.accent));
  const dragMove = (e, cx) => {
    const d = m.drag;
    if (!d || !e?.position) return;
    const dy = e.position.y - d.y0;
    if (!d.active && Math.abs(dy) < 5) return;
    const target = Math.max(0, Math.min(cap, d.index + Math.round(dy / ROW_H) + (dy > 0 ? 1 : 0)));
    if (!d.active || target !== d.target) { d.active = true; d.target = target; cx.notify(); }
  };
  const dragUp = (cx) => {
    const d = m.drag;
    m.drag = null;
    if (!d?.active) return;
    const to = d.target > d.index ? d.target - 1 : d.target;
    if (to !== d.index) mutate(v, b, chat, (x) => { const moved = x.items.find((y) => y.id === d.id), rest = x.items.filter((y) => y.id !== d.id); rest.splice(to, 0, moved); return { ...x, items: rest }; }, cx);
    cx.notify();
  };
  return v_flex().id("queue").w_full().mb(8).rounded(8).border_1().border_color(t.border).bg(t.raised).text_size(12).text_color(t.muted)
    .child(header)
    .when(m.queueOpen && items.length > 0, (el) => el.child(v_flex().id("queue-list").px(6).pb(6).max_h(m.editId ? 288 : 160).overflow_y_scrollbar()
      .on_mouse_move((e, cx) => dragMove(e, cx)).on_mouse_up("left", (_e, cx) => dragUp(cx)).on_hover((inside, cx) => { if (!inside && m.drag) { m.drag = null; cx.notify(); } })
      .children(list)))
    .when(m.queueOpen && more > 0 || (m.showAll && items.length > ROW_CAP), (el) => el.child(h_flex().id("queue-more").mx(4).mb(4).px(6).py(4).items_center().rounded(6).cursor_pointer().text_size(12).font_medium().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { m.showAll = !m.showAll; cx.notify(); }).child(m.showAll ? "Show less" : `+${more} more`)));
}

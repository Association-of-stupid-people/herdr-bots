// What Orca's native chat adds around the conversation, kept apart from the transcript and the composer: the right-click menu
// of the chat (use-native-chat-context-menu.tsx: Copy, Add to chat, Paste, Find in chat, Hand off to agent, Continue in
// terminal, Set Title…, Copy Session ID, Close), the dialogs it opens (Add to chat popover, Hand off, Usage, Chat settings),
// and "Continue in terminal" (runNativeChatCliFork): the chat's session forked into a terminal tab of its own.
//
// The dialogs are roles of the mod (dialogs.js lists XROLES). The chat's menu is a popup (nav.js `menu`) whose commands come
// back to every copy of the mod as "bots.cx-<verb>"; only the copy that opened it (it holds `v.ctxFor`) answers, and the
// popover's "bots.quoteadd" is answered by the copy that shows the chat. main.js calls `chatxCommand` for every command.

import { run, knownAgents, notify } from "herdr";
import * as S from "./store.js";
import { menu } from "./nav.js";
import { formatQuote, appendQuote, takeQuote, renderQuote } from "./quotes.js";
import { handoffDialog, initHandoff, renderHandoff } from "./handoff.js";
import { usageDialog, hasUsage, initUsage, renderUsage } from "./usage.js";
import { renderAppearance } from "./appearance.js";
import { openMcp } from "./mcptray.js";
import { setGoalMode } from "./goal.js";
import { resumeArgs } from "./readers/find.js";

/** The roles of the dialogs and popups this file draws. */
export const XROLES = ["quote", "handoff", "usage", "chatprefs"];
export function initX(v, cx, p) {
  if (v.role === "handoff") initHandoff(v, cx, p);
  else if (v.role === "usage") initUsage(v, cx, p);
}
/** The drawing of an XROLES role. `kit`: { frame, head, close } from dialogs.js. */
export const renderX = (v, t, kit) => ({ quote: renderQuote, handoff: (v2, t2) => renderHandoff(v2, t2, kit), usage: (v2, t2) => renderUsage(v2, t2, kit), chatprefs: renderAppearance })[v.role](v, t);

/** Adds `text` as a quote after what the box holds (the box's pills stay). */
export function addQuote(v, text, cx) {
  const draft = v.msg.content().text, kept = draft.trimEnd(), next = appendQuote(draft, formatQuote(text));
  v.msg.set_selected_range({ start: kept.length, end: draft.length });
  v.msg.replace(next.slice(kept.length));
  v.msg.focus();
  cx.notify();
}

/** The right-click menu of the chat. `sel`: the selection when it was pressed ({ text, quotable } or null). */
export function chatContextMenu(v, b) {
  const sel = v.tx?.sel ?? null, chat = S.chatsOf(b).find((c) => c.id === v.chat), home_ = v.chat === S.HOME;
  v.ctxFor = { slug: b.slug, chat: v.chat, sel };
  menu([
    ...(sel ? [{ label: "Copy", command: "cx-copy", icon: "copy" }] : []),
    ...(sel?.quotable ? [{ label: "Add to chat", command: "cx-quote", icon: "quote" }] : []),
    { label: "Paste", command: "cx-paste", icon: "clipboard" }, "-",
    { label: "Find in chat", command: "cx-find", icon: "search" },
    { label: "Hand off to agent", command: "cx-handoff", icon: "message-square-plus" },
    { label: "Continue in terminal", command: "cx-cli", icon: "square-terminal" },
    ...(home_ ? [] : [{ label: "Set Title…", command: "cx-title", icon: "pencil" }]),
    { label: "Copy Session ID", command: "cx-sid", icon: "copy", reason: chat?.session ? undefined : "Available after the first message." },
    ...(home_ ? [] : ["-", { label: "Close tab", command: "cx-close", icon: "x" }]),
  ]);
}

/** Continues the chat in a terminal tab: its session forked (Claude Code) or resumed (agents that resume by id). */
export function continueInTerminal(v, b, cx0) {
  cx0.spawn((cx) => continueRun(v, b, cx));
}
async function continueRun(v, b, cx) {
  const chat = S.chatsOf(b).find((c) => c.id === v.chat);
  if (!chat) return;
  const agent = S.agentOf(b), live = S.term(b, v.chat);
  const bin = (await knownAgents()).find((a) => a.key === agent)?.run?.[0] ?? (agent === "claude" ? "claude" : agent);
  let argv = null;
  if (S.driverOf(b) === "claude") argv = (await S.sessionFile(chat.session)) ? [bin, "--resume", chat.session, "--fork-session"] : null;
  else { const args = resumeArgs(agent, chat); argv = args.length ? [bin, ...args] : null; }
  if (!argv) {
    if (live) { v.peek(live.address); return; }
    v.note = "Nothing to continue yet: this chat has no saved session.";
    cx.notify();
    return;
  }
  run("tab.new", { name: `${b.name} · CLI`, folder: b.home, argv, focus: true });
}

/** The chat's own key shortcuts beyond find: Continue in terminal (Orca's terminal.toggleNativeChat, Mod+Shift+J). */
export function chatxKey(v, k, cx) {
  if (k !== "cmd-shift-j" && k !== "ctrl-shift-j") return false;
  const b = v.bot;
  if (b) continueInTerminal(v, b, cx);
  cx.stop_propagation();
  return true;
}

/** Answers the commands of this file's menus and dialogs. True when `c` was one of them. `v`: this copy of the mod. */
export function chatxCommand(v, c, cx) {
  if (c === "quoteadd") { const text = v.shown?.() ? takeQuote() : null; if (text) addQuote(v, text, cx); return true; }
  if (c === "appearance") return true; // the chat reads its settings each time it is drawn
  if (c === "handoffdone") { if (v.role === "panel") { v.items = []; v.pending = []; v.loadChat(cx); } return true; }
  if (!c.startsWith("cx-") || !v.ctxFor) return false;
  const { slug, chat, sel } = v.ctxFor, b = v.bots.find((x) => x.slug === slug), verb = c.slice(3);
  v.ctxFor = null;
  if (!b) return true;
  if (verb === "copy" && sel) cx.write_to_clipboard(sel.text);
  else if (verb === "quote" && sel) addQuote(v, sel.text, cx);
  else if (verb === "paste") { const text = cx.read_from_clipboard(); if (text) { v.msg.replace(text); v.msg.focus(); } else v.pasteImage(cx); }
  else if (verb === "find") { v.tx.findOn = true; v.tx.find.focus(); v.tx.findJump = true; }
  else if (verb === "handoff") handoffDialog(b.slug, chat);
  else if (verb === "cli") continueInTerminal(v, b, cx);
  else if (verb === "title") v.ask({ title: "Set Title", label: "Title", value: S.chatsOf(b).find((x) => x.id === chat)?.title ?? "", ok: "Save", required: true, max: 60 }, (value, cx2) => v.act(cx2, () => S.renameChat(b, chat, value)));
  else if (verb === "sid") { cx.write_to_clipboard(S.chatsOf(b).find((x) => x.id === chat)?.session ?? ""); notify({ title: "Session ID copied" }); }
  else if (verb === "close") v.closeChat(b, chat, cx);
  return true;
}

/** The commands only the message box knows (Orca-owned slash commands), per agent: [name, description]. */
export function ownCommands(agent) {
  return [["side", "Ask a side question in a fork beside this chat"], ["mcp", "Show MCP servers for this chat"], ["handoff", "Hand off this chat to another agent"],
    ...(agent === "claude" || agent === "codex" ? [["goal", "Set or view the goal"], ["usage", "View account usage"]] : [])];
}
/** What picking or sending one of ownCommands does; true when it was handled here (nothing goes to the agent). */
export function runOwn(v, name, cx) {
  const b = v.bot;
  if (!b) return false;
  if (name === "mcp") openMcp(v, cx);
  else if (name === "handoff") handoffDialog(b.slug, v.chat);
  else if (name === "usage" && hasUsage(S.agentOf(b))) usageDialog(b.slug);
  else if (name === "goal") setGoalMode(v, true, cx);
  else return false;
  return true;
}

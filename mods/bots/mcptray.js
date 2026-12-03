// The MCP tray over the message box, after Orca's native-chat MCP tray (opened by /mcp): "MCP servers" with how many are
// connected, need a sign-in or failed, a row for each server with its status, a "Sign in" or "Reconnect" button where it
// helps, and "Manage MCP servers" at the foot, which opens the bot's Tools settings page.
//
// What it lists: the bot's own tools (store.js `listTools`, group "Local"), each started the way its agent would
// (tools.js `checkTool`), and what the agent loads from its owner's config (`inheritedTools`, group "User"; "Plugin" for a
// Claude plugin), which Herdr only reads and does not start: those say "Not started". Orca also has a switch per server
// ("Use {name}"); Herdr has no per-server off flag to set (a tool is on while it is saved), so the tray has none.
//
// State: v.mcp = { open, loaded, error, own: [{ name, what, remote }], inherited: [{ name, plugin? }], health: { <name>: { state, detail? } | { state: "busy" } } }

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import * as S from "./store.js";
import { inheritedTools, checkTool } from "./tools.js";
import { ic, iconButton, spinner, clip } from "./ui.js";

const state = (v) => (v.mcp ??= { open: false, loaded: false, error: null, own: [], inherited: [], health: {} });
/** Opens the tray and reads the servers. */
export function openMcp(v, cx) { const s = state(v); s.open = true; load(v, cx); cx.notify(); }
export const closeMcp = (v, cx) => { state(v).open = false; cx.notify(); };
export const mcpOpen = (v) => Boolean(v.mcp?.open);

function load(v, cx) {
  const s = state(v), b = v.bot;
  if (!b) return;
  s.loaded = false; s.error = null; cx.notify();
  cx.spawn(async (cx) => {
    try { s.own = await S.listTools(b); s.inherited = await inheritedTools(b); s.loaded = true; }
    catch (e) { s.error = String(e?.message ?? e); }
    cx.notify();
    for (const x of s.own) if (s.open && !s.health[x.name]) await recheck(v, b, x.name, cx);
  });
}
async function recheck(v, b, name, cx) {
  const s = state(v);
  s.health[name] = { state: "busy" }; cx.notify();
  try { s.health[name] = await checkTool(b, name); } catch (e) { s.health[name] = { state: "failed", detail: String(e?.message ?? e) }; }
  cx.notify();
}

/** The line under a server's name, Orca's words. */
export function statusLine(h) {
  if (!h) return "Not started";
  if (h.state === "busy") return "Checking…";
  if (h.state === "ok") return "Connected";
  if (h.state === "signin") return "Needs sign-in";
  if (h.state === "failed") return h.detail ? `Failed: ${clip(h.detail, 80)}` : "Failed";
  return "Not started";
}
/** Counts for the header: { ok, signin, failed }. */
export function counts(rows) {
  const n = (k) => rows.filter((r) => r.health?.state === k).length;
  return { ok: n("ok"), signin: n("signin"), failed: n("failed") };
}
const dotColor = (h, t) => (h?.state === "ok" ? t.ansi2 : h?.state === "signin" ? "#d97706" : h?.state === "failed" ? t.ansi1 : t.dim);

/** The tray, or null while it is closed. */
export function mcpTray(v, b, t) {
  const s = v.mcp;
  if (!s?.open) return null;
  const rows = [...s.own.map((x) => ({ ...x, group: "Local", health: s.health[x.name], mine: true })), ...s.inherited.map((x) => ({ ...x, group: x.plugin ? "Plugin" : "User", health: null }))];
  const c = counts(rows), parts = [c.ok ? `${c.ok} connected` : "", c.signin ? `${c.signin} ${c.signin === 1 ? "needs" : "need"} sign-in` : "", c.failed ? `${c.failed} failed` : ""].filter(Boolean);
  const manage = (cx) => { s.open = false; v.narrowPanel = true; v.tab("settings", cx); v.openPage("tools", cx); };
  const row = (r) => {
    const h = r.health, act = h?.state === "signin" ? ["Sign in", manage] : h?.state === "failed" ? ["Reconnect", (cx) => { cx.spawn((cx) => recheck(v, b, r.name, cx)); }] : null;
    return h_flex().id(`mcp-${r.group}-${r.name}`).h(32).px(12).gap(8).items_center().text_size(12.5)
      .child(h?.state === "busy" ? spinner(10, t.muted) : div().size(8).rounded(4).flex_none().bg(dotColor(h, t)))
      .child(div().max_w(180).truncate().child(r.name))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(h?.state === "failed" ? t.ansi1 : t.dim).child(statusLine(h)))
      .when(Boolean(act && r.mine), (el) => el.child(h_flex().id(`mcp-act-${r.name}`).h(22).px(8).items_center().rounded(6).border_1().border_color(t.input).cursor_pointer().text_size(11.5)
        .hover((x) => x.bg(t.hover)).on_click((_e, cx) => act[1](cx)).child(act[0])));
  };
  const groups = ["Local", "User", "Plugin"].filter((g) => rows.some((r) => r.group === g));
  return v_flex().id("mcp-tray").w_full().mb(6).rounded(8).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
    .child(h_flex().h(32).pl(12).pr(4).gap(6).items_center().text_size(12.5)
      .child(div().font_medium().child("MCP servers")).child(div().flex_1().min_w(0).truncate().text_color(c.signin || c.failed ? "#d97706" : t.dim).child(parts.length ? ` · ${parts.join(" · ")}` : ""))
      .child(iconButton("mcp-close", "x", t, (cx) => closeMcp(v, cx)).tooltip("Close")))
    .child(v_flex().id("mcp-list").max_h(220).overflow_y_scrollbar()
      .when(s.error, (el) => el.child(h_flex().h(32).px(12).gap(8).items_center().text_size(12).text_color(t.muted).child("Couldn’t load")
        .child(h_flex().id("mcp-retry").h(22).px(8).items_center().rounded(6).border_1().border_color(t.input).cursor_pointer().text_size(11.5).hover((x) => x.bg(t.hover)).on_click((_e, cx) => load(v, cx)).child("Retry"))))
      .when(!s.error && !s.loaded, (el) => el.child(div().h(32).px(12).flex().items_center().text_size(12).text_color(t.dim).child("Loading…")))
      .when(!s.error && s.loaded && !rows.length, (el) => el.child(div().h(32).px(12).flex().items_center().text_size(12).text_color(t.dim).child("None set up for this chat")))
      .children(groups.flatMap((g) => [rows.length > 0 && groups.length > 1 ? div().px(12).pt(6).pb(2).text_size(11).font_medium().text_color(t.dim).child(g) : null, ...rows.filter((r) => r.group === g).map(row)]).filter(Boolean)))
    .child(h_flex().id("mcp-manage").h(32).px(12).gap(6).items_center().border_t(1).border_color(t.border).cursor_pointer().text_size(12.5).text_color(t.muted)
      .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => manage(cx)).child("Manage MCP servers").child(ic("arrow-up-right", 13, t.muted)));
}

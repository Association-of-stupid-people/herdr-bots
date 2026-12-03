// The Tools page of Settings, after Orca's BotToolsSection.tsx, AddBotToolDialog.tsx, BotToolEditor.tsx,
// BotToolDetailsFields.tsx, BotToolSecretRows.tsx and BotToolPastedServers.tsx. The bot's own tools (what they are and where
// they are kept: store.js), the ones its agent gets from its owner's config (tools.js), a check that each starts, and the
// editor in a dialog: paste a URL, a command or a whole MCP config, or enter the details.
//
// State, `v.tl` (made here): { loaded, own: [{name,mode,what,remote}], inherited: [{name,plugin?}], auth: { tool: toolauth.js state }, health: { name: { state, detail, busy } },
// m: the open editor or null }; `v.tools` and `v.inherited` carry the lists to the Settings root for its count.

import { div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import * as S from "./store.js";
import { IS_WINDOWS } from "./win.js";
import { parseServers, freeName, detailOf } from "./toolparse.js";
import { inheritedTools, checkTool } from "./tools.js";
import { ic, spinner, small, button } from "./ui.js";
import { tint, group, row, modal } from "./controls.js";
import * as T from "./toolauth.js";
import { openApps } from "./apps.js";
import { toolLogo } from "./appkit.js";

const input = (placeholder, value = "") => { const s = InputState.new({ placeholder, value }); s.on("change", (_e, cx) => cx.notify()); return s; };
export const tl = (v) => (v.tl ??= { loaded: false, own: [], inherited: [], health: {}, m: null });
/** "None" or the count of the bot's own and inherited tools, for the Settings root. */
export const toolsCount = (v) => { const n = (v.tools?.length ?? 0) + (v.inherited?.length ?? 0); return n ? String(n) : "None"; };

// ---- loading and checking ----

/** Reads both lists, then checks each of the bot's own tools once. */
export function loadTools(v, b, cx) {
  const s = tl(v);
  cx.spawn(async (cx) => {
    try { s.own = await S.listTools(b); v.tools = s.own; } catch { s.own = []; }
    try { s.inherited = await inheritedTools(b); v.inherited = s.inherited; } catch { s.inherited = []; }
    try { s.auth = await T.states(b); } catch { s.auth = {}; }
    s.loaded = true;
    cx.notify();
    for (const x of s.own) if (!s.health[x.name]) await check(v, b, x.name, cx);
  });
}
/** Starts a tool as its agent would and notes how it went (Orca's "Check again"). */
export async function check(v, b, name, cx) {
  const s = tl(v);
  s.health[name] = { state: "busy" };
  cx.notify();
  try { s.health[name] = await checkTool(b, name); } catch (e) { s.health[name] = { state: "failed", detail: String(e?.message ?? e) }; }
  cx.notify();
}
const reload = (v, b, cx) => { tl(v).loaded = false; loadTools(v, b, cx); };
/** The Add apps dialog (a copy of this view) changed the bot's tools: read them again (called every quarter second by main.js). */
export function toolsChanged(v, cx, change) {
  if (!change || change.n === v.toolsN) return;
  v.toolsN = change.n;
  const b = v.bot;
  if (b && b.slug === change.slug && v.setPage === "tools") { const s = tl(v); s.health = {}; reload(v, b, cx); }
}

// ---- the editor's state ----

const secretRow = (key = "", value = "", keep = false) => ({ key: input("Name", key), value: input(keep ? "Saved value · enter to replace" : "Value", value), keep });
const newForm = (prev = null) => ({ prev, mode: "url", name: input("Server name"), url: input("https://example.com/mcp"), command: input("npx"), args: [], rows: [], show: Boolean(prev),
  paste: input("https://… or npx …"), parsed: [], error: null, pending: null, reveal: false, busy: false, notice: null });

/** Opens the editor to add a tool, or to edit `name`. */
export function openEditor(v, b, name, cx) {
  const s = tl(v), m = newForm(name);
  s.m = m;
  m.paste.on("change", (_e, cx) => { readPaste(v, m); cx.notify(); });
  if (name) cx.spawn(async (cx) => {
    const d = await S.toolDraft(b, name);
    if (!d) { s.m = null; return cx.notify(); }
    m.mode = d.mode; m.name.set_value(d.name); m.url.set_value(d.url); m.command.set_value(d.command);
    m.args = d.args.map((a) => input("Argument", a));
    m.rows = (d.mode === "url" ? d.headers : d.env).map((r) => secretRow(r.key, "", true));
    cx.notify();
  });
  cx.notify();
}
const fill = (m, srv) => {
  m.mode = srv.url ? "url" : "command"; m.name.set_value(srv.name); m.url.set_value(srv.url ?? ""); m.command.set_value(srv.command ?? "");
  m.args = (srv.args ?? []).map((a) => input("Argument", a));
  m.rows = Object.entries(srv.url ? srv.headers ?? {} : srv.env ?? {}).map(([k, val]) => secretRow(k, val));
  m.pending = null;
};
/** Parses what is pasted: one server fills the details, several are listed (Orca's pasted servers). */
function readPaste(v, m) {
  const text = m.paste.value().trim();
  m.error = null; m.parsed = [];
  if (!text) return;
  try { m.parsed = parseServers(text, IS_WINDOWS); } catch (e) { m.error = String(e?.message ?? e); return; }
  if (m.parsed.length === 1) { if (m.show) m.pending = m.parsed[0]; else fill(m, m.parsed[0]); }
}
const closeEditor = (v, cx) => { tl(v).m = null; cx.notify(); };
const formInput = (m) => ({ name: m.name.value().trim(), mode: m.mode, url: m.url.value().trim(), command: m.command.value(), args: m.args.map((a) => a.value()),
  headers: m.mode === "url" ? m.rows.map((r) => ({ key: r.key.value().trim(), value: r.value.value(), keep: r.keep && !r.value.value() })) : [],
  env: m.mode === "command" ? m.rows.map((r) => ({ key: r.key.value().trim(), value: r.value.value(), keep: r.keep && !r.value.value() })) : [] });

/** Add or Save changes: the several servers of a paste, or the one the details describe. */
function submit(v, b, cx) {
  const s = tl(v), m = s.m;
  if (!m || m.busy) return;
  m.busy = true; m.error = null; cx.notify();
  cx.spawn(async (cx) => {
    let saved = [];
    try {
      if (!m.prev && m.parsed.length > 1) saved = await S.addServers(b, m.parsed);
      else { const i = formInput(m); await S.saveTool(b, i, m.prev); saved = [i.name]; }
      s.m = null; v.note = null;
      s.loaded = false; delete s.health[m.prev ?? ""];
      for (const n of saved) delete s.health[n];
      loadTools(v, b, cx);
    } catch (e) { m.error = String(e?.message ?? e); }
    m.busy = false;
    cx.notify();
  });
}

// ---- the page ----

function ownRow(v, b, t, x) {
  const h = tl(v).health[x.name];
  const state = !h || h.state === "busy" ? [spinner(12, t.muted), "Checking…"] : h.state === "failed" ? [ic("triangle-alert", 12, t.ansi1), "Won’t start"]
    : h.state === "unconfirmed" ? [ic("triangle-alert", 12, "#f97316"), "Not confirmed"] : h.state === "signin" ? [ic("triangle-alert", 12, "#f97316"), "Needs sign-in"] : null;
  const detail = v_flex().gap(2).child(div().truncate().child(x.what))
    .when(Boolean(state), (el) => el.child(h_flex().gap(4).items_center().text_color(h?.state === "failed" ? t.ansi1 : t.muted).child(state[0]).child(state[1])))
    .when(Boolean(h?.detail), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(h.detail)));
  const act = h_flex().gap(4).flex_none().when(Boolean(h && h.state !== "busy" && h.state !== undefined && h.state !== "ok"), (el) => el.child(small(`tool-check-${x.name}`, "Check again", t, (cx) => check(v, b, x.name, cx))))
    .child(small(`tool-edit-${x.name}`, "Edit", t, (cx) => openEditor(v, b, x.name, cx)))
    .child(small(`tool-del-${x.name}`, "Remove", t, (cx) => v.act(cx, async () => { await S.removeTool(b, x.name); await T.forget(b, x.name); reload(v, b, cx); })));
  // A remote tool with a sign-in kept (or one that asks for it) can be signed in again from its app's step.
  const auth = tl(v).auth?.[x.name];
  const signin = x.remote && (auth || h?.state === "signin") ? small(`tool-sign-${x.name}`, auth === "signed-in" || auth === "limited" ? "Sign in again" : "Sign in", t, () => openApps(b, { tool: x.name })) : null;
  const line = auth === "lost" ? "Sign-in ended" : auth === "signed-out" ? "Signed out" : auth === "limited" ? "Signed in (ends soon)" : auth === "signed-in" ? "Signed in" : null;
  return v_flex().id(`tool-${x.name}`).px(12).py(8).gap(6)
    .child(h_flex().gap(10).items_center().child(toolLogo(t, x.name, x.remote ? x.what : undefined, "sm")).child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().child(x.name))
      .when(Boolean(line), (el) => el.child(div().flex_none().text_size(11.5).text_color(auth === "lost" || auth === "signed-out" ? "#f97316" : t.muted).child(line))))
    .child(div().pl(30).text_size(12).text_color(t.muted).child(detail)).child(h_flex().pl(30).gap(4).child(act).when(Boolean(signin), (el) => el.child(signin)));
}

function inheritedRows(v, b, t) {
  const s = tl(v), list = s.inherited, agent = S.agentName(S.agentOf(b));
  if (!list.length) return null;
  const open = s.showInherited === true;
  const head = row(t, { id: "tools-inh", icon: "wrench", title: `${list.length} from your ${agent}`, onOpen: (cx) => { s.showInherited = !open; cx.notify(); },
    end: ic(open ? "chevron-down" : "chevron-right", 14, t.muted) });
  if (!open) return [head];
  return [head, v_flex().px(12).py(8).gap(4).child(div().text_size(12).text_color(t.muted).child(`Read-only here. Change them in ${agent}.`))
    .children(list.map((x) => h_flex().gap(6).items_center().text_size(12.5).child(div().child(x.name)).when(Boolean(x.plugin), (el) => el.child(div().text_size(11).text_color(t.muted).child("Plugin"))))) ];
}

/** The page: the bot's own tools, those from its owner's config, and Add a tool. */
export function toolsPage(v, b, t) {
  const s = tl(v);
  const rows = s.own.map((x) => ownRow(v, b, t, x));
  const inh = inheritedRows(v, b, t);
  return v_flex().gap(12)
    .when(!s.loaded, (el) => el.child(div().px(4).text_size(12).text_color(t.muted).child("Reading its tools…")))
    .when(s.loaded && rows.length > 0, (el) => el.child(group(t, { id: "g-tools" }, rows)))
    .when(s.loaded && Boolean(inh), (el) => el.child(group(t, { id: "g-tools-inh" }, inh)))
    .child(h_flex().gap(6).child(button("tool-apps", "Add apps", t, () => openApps(b), true)).child(button("tool-add", "Add a tool", t, (cx) => openEditor(v, b, null, cx))))
    .child(div().px(4).text_size(11.5).text_color(t.muted).child("Only this bot gets them, in addition to your own tools. Passwords and keys are kept outside its folder."));
}

// ---- the editor dialog ----

const labeled = (t, text, child, hint) => v_flex().gap(4).child(div().text_size(12).font_medium().child(text)).child(child)
  .when(Boolean(hint), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(hint)));
const frame = (t, state, mask) => h_flex().min_h(32).px(8).items_center().rounded(6).border_1().border_color(t.input).bg(t.surface).child(Input.new(state).w_full().text_size(12.5));
const radio = (t, id, text, on, pick) => h_flex().id(id).h(28).px(10).gap(6).flex_1().items_center().justify_center().rounded(6).border_1().border_color(on ? t.accent : t.input).bg(on ? t.selected : tint(t.foreground, 0))
  .text_size(12).text_color(on ? t.foreground : t.muted).cursor_pointer().on_click((_e, cx) => pick(cx)).child(text);

function secretFields(m, t, remote) {
  const rows = m.rows.map((r, i) => { r.value.set_masked(!m.reveal);
    return h_flex().gap(4).items_center().child(div().flex_1().min_w(0).child(frame(t, r.key))).child(div().flex_1().min_w(0).child(frame(t, r.value)))
      .child(small(`row-x-${i}`, "Remove", t, (cx) => { m.rows.splice(i, 1); cx.notify(); })); });
  const addLabel = m.mode === "url" ? "+ Add header" : "+ Add variable";
  return labeled(t, m.mode === "url" ? "Headers" : "Environment variables", v_flex().gap(6).children(rows)
    .child(h_flex().gap(6).child(small("row-add", addLabel, t, (cx) => { m.rows.push(secretRow()); cx.notify(); }))
      .when(m.rows.length > 0, (el) => el.child(small("row-show", m.reveal ? "Hide" : "Show", t, (cx) => { m.reveal = !m.reveal; cx.notify(); })))),
  "Saved values stay private. Leave a saved value blank to keep it, enter a value to replace it, or remove its row to delete it.");
}

function detailFields(m, t) {
  const remote = m.mode === "url";
  return v_flex().gap(10)
    .child(labeled(t, "Server type", h_flex().gap(6).child(radio(t, "mode-url", "Connect to a URL", remote, (cx) => { m.mode = "url"; m.rows = []; cx.notify(); }))
      .child(radio(t, "mode-cmd", "Run a command", !remote, (cx) => { m.mode = "command"; m.rows = []; cx.notify(); }))))
    .child(labeled(t, "Server name", frame(t, m.name)))
    .child(remote ? labeled(t, "Server URL", frame(t, m.url), "Streamable HTTP · localhost means this bot’s computer.")
      : v_flex().gap(10).child(labeled(t, "Executable", frame(t, m.command)))
        .child(labeled(t, "Arguments", v_flex().gap(6).children(m.args.map((a, i) => h_flex().gap(4).items_center().child(div().flex_1().min_w(0).child(frame(t, a)))
          .child(small(`arg-x-${i}`, "Remove", t, (cx) => { m.args.splice(i, 1); cx.notify(); }))))
          .child(h_flex().child(small("arg-add", "+ Add argument", t, (cx) => { m.args.push(input(`Argument ${m.args.length + 1}`)); cx.notify(); }))),
        "One exact argument per row. Spaces and empty arguments are preserved.")))
    .child(secretFields(m, t, remote));
}

function pasted(v, b, m, t) {
  const have = new Set(tl(v).own.map((x) => x.name));
  const line = (s) => `${s.url ? "URL" : "Command"} · ${detailOf(s)}`;
  return v_flex().gap(6).child(div().text_size(12).font_medium().child(`Found ${m.parsed.length} servers`))
    .children(m.parsed.map((s) => h_flex().gap(8).items_center().px(8).py(6).rounded(6).bg(tint(t.foreground, 0.05))
      .child(v_flex().flex_1().min_w(0).child(div().truncate().text_size(12.5).font_medium().child(s.name)).child(div().truncate().text_size(11.5).text_color(t.muted).child(line(s))))
      .when(have.has(s.name), (el) => el.child(div().text_size(11.5).text_color(t.muted).child("Already added")))));
}

/** The editor, over the page when open. */
export function toolsModals(v, b, t) {
  const m = tl(v).m;
  if (!m) return null;
  const many = !m.prev && m.parsed.length > 1, name = m.name.value().trim(), clash = !m.prev && name && tl(v).own.some((x) => x.name === name);
  const body = [
    ...(m.prev ? [] : [labeled(t, "Server URL or start command", frame(t, m.paste), "Paste a server URL or start command, or enter the details yourself.")]),
    ...(m.error ? [div().text_size(12).text_color(t.ansi1).child(m.error)] : []),
    ...(m.pending ? [h_flex().gap(6).items_center().flex_wrap().text_size(12).text_color(t.muted).child("You’ve edited the details. Applying this paste will replace those edits.")
      .child(small("paste-use", "Use this paste", t, (cx) => { fill(m, m.pending); cx.notify(); })).child(small("paste-keep", "Keep my details", t, (cx) => { m.pending = null; cx.notify(); }))] : []),
    ...(many ? [pasted(v, b, m, t)] : []),
    ...(!many && !m.prev ? [h_flex().id("edit-details").gap(4).items_center().cursor_pointer().text_size(12).text_color(t.muted).on_click((_e, cx) => { m.show = !m.show; cx.notify(); })
      .child("Edit details").child(ic(m.show ? "chevron-down" : "chevron-right", 12, t.muted))] : []),
    ...((m.show || m.prev) && !many ? [detailFields(m, t)] : []),
    ...(clash ? [h_flex().gap(6).items_center().flex_wrap().text_size(12).text_color(t.ansi1).child(`A tool named ${name} already exists. Choose another name.`)
      .child(small("name-free", `Use ${freeName(name, new Set(tl(v).own.map((x) => x.name)))}`, t, (cx) => { m.name.set_value(freeName(name, new Set(tl(v).own.map((x) => x.name)))); cx.notify(); }))] : []),
    div().text_size(11.5).text_color(t.muted).child("The command runs in this bot’s home folder on this computer. Adding or saving can start it during the native check. Only add software you trust."),
  ];
  const ready = many || (m.prev ? true : Boolean(name && (m.mode === "url" ? m.url.value().trim() : m.command.value().trim())));
  const label = m.busy ? "Saving…" : m.prev ? "Save changes" : many ? `Add ${m.parsed.length} servers` : "Add";
  return modal(t, { id: "tool-edit", title: m.prev ? "Edit tool" : "Add a tool", detail: `Only ${b.name} gets it, in addition to your own tools.`, w: 320, body, close: (cx) => closeEditor(v, cx),
    footer: h_flex().w_full().gap(6).justify_end().child(button("tool-cancel", "Cancel", t, (cx) => closeEditor(v, cx)))
      .child(button("tool-save", label, t, (cx) => { if (ready && !clash) submit(v, b, cx); }, true)) });
}

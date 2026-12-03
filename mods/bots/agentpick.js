// The agent a new bot runs on, as one field with a popover (Orca: the launch picker of New bot):
// "Chat default" first, then each installed agent; the model, effort and permission rows follow the agent.
// "Computer" is always "This computer": bots here live on it.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { knownAgents } from "herdr";
import * as S from "./store.js";
import { CLEAR, ic, spinner } from "./ui.js";
import { popover, fieldLabel } from "./widgets.js";

/** The installed agents ({ key, name }), once known; `loading` until then. */
export function agentState() { return { agents: [], loading: true, models: {}, open: false, chatDefault: "claude" }; }

/** Finds the installed agents and tells the store; fills `state` (call from init or a handler, with `cx`). */
export function loadAgents(state, form, cx) {
  cx.spawn(async (cx) => {
    try {
      const known = await knownAgents();
      S.registerAgents(known);
      state.agents = known.filter((a) => a.installed).map((a) => ({ key: a.key, name: S.agentName(a.key) }));
      // Claude Code is what the mod drives with a full chat; the first installed one stands in when it is missing.
      state.chatDefault = state.agents.some((a) => a.key === "claude") ? "claude" : state.agents[0]?.key ?? "claude";
      if (state.agents.length && !state.agents.some((a) => a.key === form.agent)) form.agent = state.chatDefault;
    } catch {}
    state.loading = false; cx.notify();
  });
}

// Herdr's own icons for the agents it knows (icons/ of the app); any other agent gets the generic program icon.
const AGENT_ICONS = new Set(["claude", "codex", "gemini", "grok", "opencode", "antigravity", "amp", "copilot", "cursor", "goose", "hermes", "kimi", "kiro", "crush", "pi", "omp", "agent"]);
const iconOf = (key) => svg(AGENT_ICONS.has(key) ? `icons/${key}.svg` : "icons/program.svg");

/** Picks an agent in the form: its model, effort and permission start again. */
export function pickAgent(state, form, key, cx) {
  form.agent = key; form.model = ""; form.effort = "";
  if (!state.models[key]) cx.spawn(async (cx) => { try { state.models[key] = await S.modelsOf(key); } catch {} cx.notify(); });
  cx.notify();
}

/**
 * The field. `form`: { agent, model, effort, permission }. `state`: `agentState()`. Its label sits above it.
 */
export function agentField(id, form, state, t) {
  const sel = state.agents.find((a) => a.key === form.agent);
  const models = state.models[form.agent] ?? S.AGENTS[form.agent]?.models ?? null, efforts = S.AGENTS[form.agent]?.efforts ?? null;
  const modelLabel = models?.find(([k]) => k === (form.model ?? ""))?.[1];
  const row = (rid, key, name, line, on, action) => h_flex().id(`${id}-${rid}`).px(8).py(6).gap(8).items_center().rounded(6).cursor_pointer().bg(on ? t.selected : CLEAR)
    .hover((s) => s.bg(on ? t.selected : t.hover)).on_click((_e, cx) => action(cx))
    .child(key ? iconOf(key).size(16).flex_none().text_color(t.foreground) : ic("zap", 16, t.muted))
    .child(v_flex().flex_1().min_w(0).child(div().text_size(13).truncate().child(name)).when(Boolean(line), (el) => el.child(div().text_size(11.5).text_color(t.muted).truncate().child(line))))
    .when(on, (el) => el.child(ic("check", 14, t.accent)));
  const choices = (rid, title, list, value, set) => v_flex().gap(4).px(8).pb(8)
    .child(div().text_size(11.5).text_color(t.muted).child(title))
    .child(h_flex().flex_wrap().gap(4).children(list.map(([k, label]) => h_flex().id(`${id}-${rid}-${k || "default"}`).h(24).px(8).items_center().rounded(6).cursor_pointer().border_1()
      .border_color((value ?? "") === k ? t.accent : t.input).bg((value ?? "") === k ? t.selected : CLEAR).text_size(11.5)
      .text_color((value ?? "") === k ? t.foreground : t.muted).on_click((_e, cx) => { set(k); cx.notify(); }).child(label))));
  const list = state.loading ? div().p(10).flex().gap(8).items_center().text_size(12.5).text_color(t.muted).child(spinner(12, t.muted)).child("Finding agents…")
    : !state.agents.length ? div().p(10).text_size(12.5).text_color(t.muted).child("No agents")
    : v_flex().p(4).gap(2)
      .child(row("default", null, "Chat default", S.agentName(state.chatDefault), form.agent === state.chatDefault && !form.pinned, (cx) => { form.pinned = false; pickAgent(state, form, state.chatDefault, cx); }))
      .children(state.agents.map((a) => row(a.key, a.key, a.name, "", form.agent === a.key && Boolean(form.pinned), (cx) => { form.pinned = true; pickAgent(state, form, a.key, cx); })));
  const body = v_flex().child(list)
    .when(state.agents.length > 0 && Boolean(S.AGENTS[form.agent]) && Boolean(models), (el) => el.child(div().h(1).bg(t.border)).child(div().pt(8).child(choices("model", "Model", models, form.model, (k) => { form.model = k; }))))
    .when(Boolean(efforts), (el) => el.child(choices("effort", "Effort", efforts, form.effort, (k) => { form.effort = k; })))
    .when(state.agents.length > 0, (el) => el.child(div().h(1).bg(t.border)).child(div().pt(8).child(choices("perm", "Permissions", [["", "Same as chats"], ...S.PERMISSIONS.map(([k, label]) => [k, label])], form.permission === "edits" ? "" : form.permission, (k) => { form.permission = k || "edits"; }))));
  const trigger = h_flex().id(`${id}-agent`).h(36).px(10).gap(8).w_full().items_center().rounded(6).border_1().border_color(t.input).bg(t.background).cursor_pointer()
    .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { state.open = !state.open; cx.notify(); })
    .child(sel || form.agent ? iconOf(form.agent).size(16).flex_none().text_color(t.foreground) : ic("zap", 16, t.muted))
    .child(div().text_size(13).truncate().child(state.loading ? "Finding agents…" : !state.agents.length ? "No agents" : S.agentName(form.agent)))
    .when(Boolean(modelLabel) && Boolean(form.model), (el) => el.child(div().text_size(12).text_color(t.muted).truncate().child(modelLabel)))
    .child(div().flex_1())
    .when(!form.pinned && state.agents.length > 0, (el) => el.child(h_flex().gap(5).items_center().text_size(11.5).text_color(t.muted).child(div().size(6).rounded(6).bg(t.accent)).child("Chat default")))
    .child(ic("chevron-down", 14, t.muted));
  return v_flex().child(fieldLabel("Agent", t)).child(popover(`${id}-agentpop`, state, "open", t, trigger, body, 340));
}

/** The "Computer" field: bots live on this computer. */
export const computerField = (t) => v_flex().child(fieldLabel("Computer", t))
  .child(h_flex().h(36).px(10).gap(8).items_center().rounded(6).border_1().border_color(t.input).text_size(13).text_color(t.muted).child(ic("terminal", 16, t.muted)).child("This computer"));

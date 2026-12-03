// Goal mode, after Orca's native chat goal (composer/goal-mode*, the goal banner): the "Goal" chip in the message box
// (picked with /goal; hover X or click: "Exit goal mode"), what a send there does (`/goal <objective>`), and the banner
// over the box while a goal runs ("Pursuing goal", "Goal set"), with Clear goal and Show full goal.
//
// A goal belongs to the agent, as in Orca for Claude Code: the mod only sends `/goal ...` and reads the outcome from the
// session file, where Claude Code writes synthetic assistant messages ("Goal set: <obj>", "Goal active: <obj> (N turns |
// not yet evaluated)", "Goal cleared", "No goal set", "Goal complete: ...") and "Stop hook feedback:\n[<obj>]: <reason>"
// for each check. Only Claude Code's sessions can be read this way; for another agent the chip and the command work and
// the banner stays away. Pause/Resume are for goals the host runs (Orca's Codex app-server); an agent-owned goal has none.
//
// State on the chat view: v.tx.goal = { obj, state: "active" | "set", checks, last, at } | null, and v.cmp.goalMode (the chip).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec } from "./win.js";
import * as S from "./store.js";
import { ic, clip } from "./ui.js";

export const GOAL_HINT = "Describe your goal, define measurable outcomes for best results";
/** Orca structuredAgentSessionGoalObjective: the objective without a leading /goal. */
export const goalObjective = (text) => String(text ?? "").trim().replace(/^\/goal(?:\s+|$)/i, "").trim();
/** What a send in goal mode becomes. */
export const goalMessage = (text) => `/goal ${goalObjective(text)}`;

/** Orca's elapsed format: "2h 5m", "4m 10s", "30s". */
export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

const textOf = (d) => {
  const c = d?.message?.content;
  const own = typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (typeof x === "string" ? x : x?.text ?? "")).join("\n") : "";
  return own || (typeof d?.content === "string" ? d.content : "");
};
/** The goal a session's lines leave (oldest first): { obj, state, checks, last, at } or null. */
export function parseGoal(lines) {
  let goal = null;
  for (const line of lines) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const text = textOf(d).trim(), at = Date.parse(d?.timestamp) || 0;
    let m;
    if ((m = /^Goal set:\s*([\s\S]+)$/.exec(text))) goal = { obj: m[1].trim(), state: "set", checks: 0, last: "", at };
    else if ((m = /^Goal active:\s*([\s\S]+?)\s*\((?:(\d+) turns?|not yet evaluated)\)\s*$/.exec(text))) goal = { obj: m[1].trim(), state: m[2] ? "active" : "set", checks: Number(m[2] ?? 0), last: goal?.last ?? "", at: goal?.at || at };
    else if (/^(Goal cleared|No goal set|Goal complete)/.test(text)) goal = null;
    else if ((m = /^Stop hook feedback:\s*\n?\[([\s\S]*?)\]:\s*([\s\S]*)$/.exec(text)) && goal) { goal.checks += 1; goal.state = "active"; goal.last = m[2].trim(); }
  }
  return goal;
}

/** Reads a chat's goal off its session (Claude Code's file); `v.tx.goal` is set, throttled to every 4 s. */
export function refreshGoal(v, b, cx) {
  const tx = v.tx;
  if (!tx || S.driverOf(b) !== "claude" || Date.now() - (tx.goalAt ?? 0) < 4000) return;
  tx.goalAt = Date.now();
  const chat = v.chat, session = S.chatsOf(b).find((c) => c.id === chat)?.session;
  cx.spawn(async (cx) => {
    try {
      const path = await S.sessionFile(session);
      const r = path ? await exec("sh", ["-c", `grep -E 'Goal (set|active|cleared|complete)|No goal set|Stop hook feedback' "$1" | tail -n 60`, "sh", path]) : { stdout: "" };
      const goal = parseGoal(r.stdout.split("\n"));
      if (chat === v.chat && JSON.stringify(goal) !== JSON.stringify(tx.goal)) { tx.goal = goal; cx.notify(); }
    } catch {}
  });
}

/** Sends a goal command as typed, to the shown chat. */
const command = (v, b, text, cx) => v.act(cx, () => S.send(b, text, v.chat, { owner: true, raw: true }));

/** Enters or leaves goal mode (the chip). */
export function setGoalMode(v, on, cx) { v.cmp.goalMode = on; if (on) v.msg.focus(); cx.notify(); }

/** The composer's chip: "Goal", an X while the pointer is on it. */
export function goalChip(v, t) {
  const hover = v.cmp.goalHover;
  return h_flex().id("goal-chip").h(28).px(8).gap(5).flex_none().items_center().rounded(6).cursor_pointer().bg(t.selected).text_size(12).text_color(t.foreground)
    .tooltip("Exit goal mode").hover((s) => s.bg(t.hover))
    .on_hover((inside, cx) => { v.cmp.goalHover = inside; cx.notify(); })
    .on_click((_e, cx) => setGoalMode(v, false, cx))
    .child(ic(hover ? "x" : "target", 14, t.muted)).child("Goal");
}

/** The line under the chip while goal mode is on and the box is empty (a placeholder cannot change on a live box). */
export const goalHint = (t) => div().px(6).pt(2).text_size(12).text_color(t.dim).child(GOAL_HINT);

/** The banner over the box: Orca's goal strip. Null when there is no goal. */
export function goalBanner(v, b, t) {
  const g = v.tx?.goal;
  if (!g) return null;
  const open = v.tx.goalOpen, label = g.state === "set" ? "Goal set" : "Pursuing goal";
  const meta = [g.at ? elapsed(Date.now() - g.at) : "", g.checks ? `${g.checks} ${g.checks === 1 ? "check" : "checks"}` : ""].filter(Boolean).join(" · ");
  const link = (id, text, action) => h_flex().id(id).h(22).px(6).items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => action(cx)).child(text);
  return v_flex().id("goal-banner").w_full().mb(6).rounded(8).border_1().border_color(t.border).bg(t.surface)
    .child(h_flex().py(4).pr(4).pl(12).gap(8).items_center().text_size(12)
      .child(ic("target", 14, t.muted))
      .child(div().flex_1().min_w(0).truncate().child(open ? label : `${label} ${clip(g.obj, 120)}`))
      .when(Boolean(meta), (el) => el.child(div().flex_none().text_color(t.dim).child(`• ${meta}`)))
      .child(link("goal-show", open ? "Hide full goal" : "Show full goal", (cx) => { v.tx.goalOpen = !open; cx.notify(); }))
      .child(link("goal-clear", "Clear goal", (cx) => { v.tx.goal = null; command(v, b, "/goal clear", cx); })))
    .when(Boolean(open), (el) => el.child(v_flex().px(12).pb(8).gap(6).text_size(12)
      .child(div().text_color(t.foreground).child(g.obj))
      .when(Boolean(g.last), (x) => x.child(div().text_size(11).font_semibold().text_color(t.dim).child("Last goal check")).child(div().text_color(t.muted).child(g.last)))));
}

// A new bot's first screen while its first turn runs (Orca: BotFirstScreen and bot-first-look.ts): its picture
// pulsing, "Your new bot · runs your {agent}", its setup as steps, what it found of the owner's setup as it read
// it, and, when something fails, what to do about it (install or sign in to the agent, Agent settings, Try again).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec } from "./win.js";
import * as S from "./store.js";
import { ic, spinner, button } from "./ui.js";
import { openPanel } from "./nav.js";
import { classify } from "./avatargen.js";

export const FIRST_AREAS = ["projects", "github", "workspaces", "tools"];

// The area a tool call reads (Orca: areaOf): a command by its program, a file by its name.
const MCP_CONFIG = /(^|[\\/])(\.claude\.json|\.mcp\.json|config\.toml)$/;
function areaOfCommand(command) {
  for (const part of String(command).split(/&&|\|\||;/)) {
    const words = part.trim().split(/\s+/), at = words.findIndex((w) => !/^\w+=/.test(w)), [first, second, third] = words.slice(at);
    if (first === "gh") return "github";
    if ((first === "claude" || first === "codex") && second === "mcp") return "tools";
    if (first === "hc" && ["spaces", "space", "ls", "list", "terminals", "terminal", "panes", "pane"].includes(second) && second !== "send") return "workspaces";
    if (first === "hc" && second === "run" && third === "ls") return "workspaces";
  }
  return null;
}
/** The area one tool call reads, or null for any other. `call`: { name, input }. */
export function areaOf(call) {
  const input = call.input ?? {};
  if (typeof input.command === "string") return areaOfCommand(input.command);
  const path = typeof input.file_path === "string" ? input.file_path : typeof input.path === "string" ? input.path : "";
  if (/(^|[\\/])projects\.md$/.test(path)) return "projects";
  return MCP_CONFIG.test(path) ? "tools" : null;
}

const lines = (text) => String(text).split("\n").map((l) => l.trim()).filter(Boolean);
/** What a finished read counted: { count?, names? }. */
export function findings(area, call, text) {
  const out = String(text ?? "");
  if (area === "projects") {
    const names = [...out.matchAll(/^\s*[-*]\s+\**([^*\n:(]+?)\**\s*(?:[:(—-]|$)/gm)].map((m) => m[1].trim()).filter(Boolean);
    return names.length ? { count: names.length, names } : /no projects/i.test(out) ? { count: 0, names: [] } : {};
  }
  if (area === "github") return /\bgh\s+(search\s+prs|pr\s+list)\b/.test(call.input?.command ?? "") ? { count: lines(out).length } : {};
  if (area === "workspaces") { const rows = lines(out).length; return rows ? { count: rows } : {}; }
  try {
    const parsed = JSON.parse(out), list = Array.isArray(parsed) ? parsed : parsed.mcpServers ? Object.keys(parsed.mcpServers).map((name) => ({ name })) : parsed.servers;
    const names = (list ?? []).map((s) => s.name).filter(Boolean);
    return { count: names.length, names };
  } catch {}
  const names = lines(out).map((l) => /^([\w.-]+):/.exec(l)?.[1]).filter(Boolean);
  return names.length ? { count: names.length, names } : {};
}

/**
 * The rows for a first turn's tool calls, in the order each area was first read: { area, state: "running" | "done" | "stopped", count?, names? }.
 * `entries`: [{ name, input, done, error?, text? }] in the order called; `ended`: the turn is over.
 */
export function firstLookRows(entries, ended) {
  const rows = new Map();
  for (const e of entries) {
    const area = areaOf(e);
    if (!area) continue;
    const running = !e.done && !e.error, cur = rows.get(area);
    if (running) { if (cur?.state !== "done") rows.set(area, { area, state: ended ? "stopped" : "running" }); }
    else if (!e.error) {
      const found = findings(area, e, e.text);
      if (found.count !== undefined || cur?.state !== "done" || cur.count === undefined) rows.set(area, { area, state: "done", ...found });
    }
  }
  return [...rows.values()];
}

const namesText = (names) => (names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`);
/** A row's line, from what the bot found so far (Orca's words). */
export function rowText(row) {
  const n = row.count;
  switch (row.area) {
    case "projects": return row.state !== "done" ? "Projects: looking at your repos…" : n === undefined ? "Looked at your projects" : n === 0 ? "No projects yet" : `${n === 1 ? "1 project" : `${n} projects`}: ${namesText(row.names ?? [])}`;
    case "github": return row.state !== "done" ? "GitHub: checking your pull requests…" : n === undefined ? "Looked at your GitHub" : n === 0 ? "No open pull requests waiting on you" : n === 1 ? "GitHub: 1 open pull request" : `GitHub: ${n} open pull requests`;
    case "workspaces": return row.state !== "done" ? "Workspaces: looking at what your agents are doing…" : n === undefined ? "Looked at your workspaces" : n === 0 ? "No workspaces with an agent open" : n === 1 ? "Workspaces: 1 with an agent open" : `Workspaces: ${n} with an agent open`;
    default: return row.state !== "done" ? "Your tools: MCP servers…" : n === undefined ? "Looked at your MCP servers" : n === 0 ? "No MCP servers yet" : `${n === 1 ? "1 MCP server" : `${n} MCP servers`}: ${namesText(row.names ?? [])}`;
  }
}

/**
 * The steps of a bot's setup after it exists (Orca: botSetupSteps): { start, reply }, each { state: "pending" | "running" | "done" | "failed", detail? }.
 * `ctx`: { installed: its agent is installed, running: its terminal exists, st: the chat's status, replied: it said something, failed, why }.
 */
export function setupSteps(ctx) {
  if (!ctx.installed) return { start: { state: "failed", detail: "Not installed on this computer" }, reply: { state: "pending" } };
  const start = ctx.running || ctx.replied || ctx.st ? { state: "done" } : ctx.failed ? { state: "failed", detail: ctx.why } : { state: "running" };
  const reply = ctx.replied ? { state: "done" } : ctx.failed ? { state: "failed", detail: ctx.why } : start.state === "done" ? { state: "running" } : { state: "pending" };
  return { start, reply };
}

/** The tool calls of a Claude session's first turn, with what they printed: [{ name, input, done, error?, text? }]. */
export async function readFirstTurn(b) {
  const session = S.chatsOf(b)[0]?.session;
  const path = await S.sessionFile(session);
  if (!path) return [];
  const r = await exec("sh", ["-c", `grep -v '"type":"api-request' "$1" | grep -E '"type":"(user|assistant)"' | head -n 160`, "sh", path]);
  const calls = new Map(), order = [];
  for (const line of r.stdout.split("\n")) {
    let d; try { d = JSON.parse(line); } catch { continue; }
    if (d.isSidechain) continue;
    for (const c of Array.isArray(d.message?.content) ? d.message.content : []) {
      if (d.type === "assistant" && c.type === "tool_use") { const e = { name: c.name, input: c.input ?? {}, done: false }; calls.set(c.id, e); order.push(e); }
      else if (d.type === "user" && c.type === "tool_result" && calls.has(c.tool_use_id)) {
        const e = calls.get(c.tool_use_id);
        e.done = true; e.error = c.is_error === true;
        e.text = typeof c.content === "string" ? c.content : (c.content ?? []).filter((x) => x.type === "text").map((x) => x.text).join("\n");
      }
    }
  }
  return order;
}

/** Refreshes what the first screen shows while it is shown (called from the view's slow timer). */
export function tickFirst(v, cx) {
  const f = v.first;
  if (!f?.on || f.busy) return;
  const b = v.bot;
  if (!b || b.slug !== f.slug) return;
  f.busy = true;
  cx.spawn(async (cx) => {
    try { const entries = await readFirstTurn(b); f.entries = entries; f.at = Date.now(); } catch {}
    f.busy = false; cx.notify();
  });
}

const stepIcon = (state, t) => (state === "done" ? ic("circle-check", 14, t.accent) : state === "failed" ? ic("circle-x", 14, t.ansi1) : state === "running" ? spinner(14, t.muted) : ic("circle", 14, t.dim));

/**
 * The screen. `b`: the bot; `info`: { st, silent, replied, agents (installed keys), failure (text or "") }.
 * Draws nothing of its own state in `v` except `v.first` ({ slug, on, entries }), set here.
 */
export function renderFirstScreen(v, b, t, info) {
  v.first = v.first?.slug === b.slug ? v.first : { slug: b.slug, entries: [] };
  v.first.on = true;
  const agent = S.agentName(S.agentOf(b));
  const installed = info.agents.length === 0 || info.agents.includes(S.agentOf(b));
  const failed = info.silent || !installed || Boolean(info.failure);
  const kind = info.failure ? classify(info.failure) : "failed";
  const why = info.failure ? info.failure.slice(0, 220) : info.silent ? "Its first message got no answer." : "";
  const { start, reply } = setupSteps({ installed, running: Boolean(S.term(b)), st: info.st, replied: info.replied, failed, why });
  const rows = firstLookRows(v.first.entries ?? [], failed);
  const reading = rows.some((r) => r.state === "running");
  const steps = [["create", { state: "done" }, "Create bot"], ["start", start, `Start ${agent}`], ["reply", reply, "First message"]];
  const signIn = failed && installed && kind === "signed-out";
  const retry = (cx) => v.retryKickoff(b, cx);
  const strip = (text, ...buttons) => h_flex().gap(8).items_center().mt(2).pt(8).border_t(1).border_color(t.border)
    .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(text)).children(buttons);
  return v_flex().flex_1().min_h(0).items_center().justify_center().gap(0).px(24).pb(24).overflow_y_scrollbar()
    .child(div().opacity(failed || info.replied || Math.floor(Date.now() / 1000) % 2 ? 1 : 0.65).transition("opacity", { duration: 900, easing: "ease-in-out" }).child(v.avatar(b, t, 80)))
    .child(div().pt(16).text_size(20).font_semibold().child(b.name))
    .child(div().pt(4).text_size(13).text_color(t.dim).child(`Your new bot · runs your ${agent}`))
    .child(v_flex().mt(24).w(384).max_w_full().px(12).py(8).rounded(8).border_1().border_color(t.border).bg(t.surface).text_size(13)
      .children(steps.map(([id, step, label]) => v_flex().py(4).gap(2)
        .child(h_flex().gap(8).items_center().child(stepIcon(step.state, t)).child(div().flex_1().min_w(0).truncate().text_color(step.state === "pending" ? t.muted : step.state === "failed" ? t.ansi1 : t.foreground).child(label)))
        .when(Boolean(step.detail) && !(id === "start" && (!installed || signIn)), (el) => el.child(div().pl(22).text_size(12).text_color(t.muted).child(step.detail)))))
      .when(!installed, (el) => el.child(strip(`${agent} isn't installed on this computer. Install it, then try again.`,
        button("first-settings-i", "Agent settings", t, () => openPanel({ slug: b.slug, side: "settings" }, b.name)), button("first-retry-i", "Try again", t, retry))))
      .when(installed && signIn, (el) => el.child(strip(`${agent} isn't signed in. Sign in to it in a terminal, then try again.`, button("first-retry-s", "Try again", t, retry, true))))
      .when(installed && failed && !signIn, (el) => el.child(strip("Couldn’t finish setting up",
        button("first-settings", "Agent settings", t, () => openPanel({ slug: b.slug, side: "settings" }, b.name)), button("first-retry", "Try again", t, retry)))))
    .when(rows.length > 0, (el) => el.child(v_flex().w(384).max_w_full().gap(8).pt(24)
      .child(div().text_size(12).text_color(t.dim).child(reading || !failed ? "Getting to know your setup…" : "Getting to know your setup"))
      .children(rows.map((r) => h_flex().gap(8).items_center().text_size(13)
        .child(div().size(16).flex().flex_none().items_center().justify_center().child(r.state === "done" ? ic("check", 14, t.accent) : r.state === "stopped" ? ic("x", 14, t.dim) : spinner(14, t.muted)))
        .child(div().min_w(0).truncate().child(rowText(r)))))));
}


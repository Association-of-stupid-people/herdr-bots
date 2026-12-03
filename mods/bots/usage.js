// Account usage for the chat's agent, after Orca's usage dialog ("Codex usage", "Account used by this chat"; main/rate-limits/
// providers/*). The data is local: the agent's own sign-in file holds a token, and the vendor's usage endpoint answers with
// the windows. Codex: ~/.codex/auth.json -> GET https://chatgpt.com/backend-api/wham/usage. Claude Code: ~/.claude/.credentials.json
// -> GET https://api.anthropic.com/api/oauth/usage (on macOS Claude Code keeps its token in the Keychain, not a file: then the
// dialog says it can't read it). Other agents have no such endpoint. The request goes out through `curl`, which macOS and
// Windows 10+ both ship. Nothing is stored.
//
// A reading: { windows: [{ label, percent (used, 0-100), resetsAt (ms) | null }], plan? }.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, home, readTextFile, openOverlay } from "herdr";
import * as S from "./store.js";
import { button, spinner, dayTime, span } from "./ui.js";

/** The dialog (dialogs.js, role "usage"). */
export const usageDialog = (slug) => openOverlay({ mod: "bots", props: { role: "usage", slug }, kind: "dialog", width: 440, height: 300 });
export const hasUsage = (agent) => agent === "codex" || agent === "claude";

const fail = (message) => ({ error: message });
async function get(url, headers) {
  const args = ["-sS", "-m", "20", "-w", "\n%{http_code}", url];
  const r = await S.curlSecret(args, headers.map((h) => ["header", h])); // the tokens ride in a private config file, not on the command line
  const at = r.stdout.lastIndexOf("\n"), status = Number(r.stdout.slice(at + 1)), body = r.stdout.slice(0, Math.max(0, at));
  if (r.code !== 0 || !(status >= 200 && status < 300)) return { failed: true, status };
  try { return { data: JSON.parse(body) }; } catch { return { failed: true, status }; }
}
const json = async (path) => { try { return JSON.parse((await readTextFile(path)) ?? "null"); } catch { return null; } };

/** Codex's windows by length (Orca classifies by duration): about 5 hours is the session, a week the weekly. */
export function codexWindows(data) {
  const out = [];
  for (const w of [data?.rate_limit?.primary_window, data?.rate_limit?.secondary_window]) {
    if (!w || typeof w.used_percent !== "number") continue;
    const mins = Math.ceil((Number(w.limit_window_seconds) || 0) / 60);
    out.push({ label: mins >= 6000 ? "Weekly" : mins >= 1000 ? "Daily" : "5-hour session", percent: Math.round(w.used_percent), resetsAt: w.reset_at ? Number(w.reset_at) * 1000 : null });
  }
  return out;
}
/** Claude Code's windows from the OAuth usage answer. */
export function claudeWindows(data) {
  const names = [["five_hour", "5-hour session"], ["seven_day", "Weekly"], ["seven_day_opus", "Weekly (Opus)"], ["seven_day_sonnet", "Weekly (Sonnet)"]];
  return names.filter(([k]) => typeof data?.[k]?.utilization === "number")
    .map(([k, label]) => ({ label, percent: Math.round(data[k].utilization), resetsAt: Date.parse(data[k].resets_at) || null }));
}

/** Reads the account's usage: { windows, plan? } or { error }. */
export async function readUsage(agent) {
  const name = S.agentName(agent);
  if (agent === "codex") {
    const auth = await json(`${home()}/.codex/auth.json`), tokens = auth?.tokens;
    if (!tokens?.access_token) return fail(auth?.OPENAI_API_KEY ? "Codex usage isn’t available with an API key. Sign in to Codex with a ChatGPT account to view usage." : "Sign in to Codex to see its usage.");
    const r = await get("https://chatgpt.com/backend-api/wham/usage", [`Authorization: Bearer ${tokens.access_token}`, "User-Agent: codex-cli", "OpenAI-Beta: codex-1", "originator: Codex Desktop",
      ...(tokens.account_id ?? auth.account_id ? [`ChatGPT-Account-Id: ${tokens.account_id ?? auth.account_id}`] : [])]);
    if (r.failed) return fail(r.status === 401 ? "Codex sign-in expired. Run Codex once to refresh it, then try again." : "Codex usage couldn’t be loaded. Try again.");
    const windows = codexWindows(r.data);
    return windows.length ? { windows, plan: r.data.plan_type } : fail("Codex usage couldn’t be loaded. Try again.");
  }
  if (agent === "claude") {
    const token = (await json(`${home()}/.claude/.credentials.json`))?.claudeAiOauth?.accessToken;
    if (!token) return fail("Claude usage can’t be read here: Claude Code’s sign-in isn’t in a file on this computer (macOS keeps it in the Keychain).");
    const r = await get("https://api.anthropic.com/api/oauth/usage", [`Authorization: Bearer ${token}`, "anthropic-beta: oauth-2025-04-20", "User-Agent: claude-code/2.1.0"]);
    if (r.failed) return fail(r.status === 401 ? "Claude sign-in expired. Run Claude Code once to refresh it, then try again." : "Claude usage couldn’t be loaded. Try again.");
    const windows = claudeWindows(r.data);
    return windows.length ? { windows } : fail("Claude usage couldn’t be loaded. Try again.");
  }
  return fail(`${name} doesn’t report account usage.`);
}

export function initUsage(v, cx, p) {
  v.uWho = null; v.uState = "loading"; v.uData = null;
  if (!checking()) cx.spawn(async (cx) => { try { v.uWho = (await S.listBots()).find((b) => b.slug === p.slug) ?? null; } catch {} await loadUsage(v, cx); });
}
async function loadUsage(v, cx) {
  v.uState = "loading"; cx.notify();
  const r = v.uWho ? await readUsage(S.agentOf(v.uWho)) : fail("This bot is gone.");
  v.uData = r; v.uState = r.error ? "error" : "ok"; cx.notify();
}

const resets = (ms) => (!ms ? "" : ms - Date.now() < 86400000 ? `Resets in ${span(Math.max(60000, ms - Date.now()))}` : `Resets ${dayTime(ms)}`);
/** The dialog's drawing. `kit`: { frame, head, close } from dialogs.js. */
export function renderUsage(v, t, kit) {
  const b = v.uWho, name = b ? S.agentName(S.agentOf(b)) : "Agent";
  return kit.frame("bots-usage", t)
    .child(kit.head(`${name} usage`, t, "Account used by this chat"))
    .child(v_flex().px(20).pt(10).flex_1().min_h(0).gap(14)
      .when(v.uState === "loading", (el) => el.child(h_flex().gap(8).items_center().text_size(12.5).text_color(t.muted).child(spinner(12, t.muted)).child(`Loading ${name} usage…`)))
      .when(v.uState === "error", (el) => el.child(v_flex().gap(8).items_start().child(div().text_size(12.5).text_color(t.muted).child(v.uData.error))
        .child(button("us-retry", "Retry", t, (cx) => loadUsage(v, cx)))))
      .when(v.uState === "ok", (el) => el.children(v.uData.windows.map((w) => v_flex().gap(5)
        .child(h_flex().items_center().child(div().flex_1().text_size(13).font_medium().child(w.label)).child(div().text_size(12.5).text_color(w.percent >= 90 ? t.ansi1 : t.muted).child(`${w.percent}% used`)))
        .child(div().h(6).w_full().rounded(3).bg(t.raised).child(div().h(6).rounded(3).bg(w.percent >= 90 ? t.ansi1 : t.accent).w(`${Math.max(1, Math.min(100, w.percent))}%`)))
        .when(Boolean(w.resetsAt), (x) => x.child(div().text_size(11.5).text_color(t.dim).child(resets(w.resetsAt)))))))
      .when(v.uState === "ok" && Boolean(v.uData.plan), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(`Plan: ${v.uData.plan}`))))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().justify_end().child(button("us-close", "Close", t, () => kit.close())));
}

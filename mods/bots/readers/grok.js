// Grok's chat history, read as Orca's decoder does
// (main/native-chat/transcript-decoding/transcript-line-decoders-grok.ts): Grok 1.x writes
// ~/.grok/sessions/<cwd>/<id>/chat_history.jsonl with typed records (user, assistant, reasoning,
// tool_call / backend_tool_call, tool_result); Grok 2.0 writes
// ~/.grok/agent-host/projects/<slug>/agent-transcripts/<id>/<id>.jsonl with { role, message } rows.

import { exec } from "../win.js";
import { quiet } from "../bot.js";
import { fromOwner, makeStep, settle, saidItems, parsed } from "./common.js";

const textOf = (content) => (typeof content === "string" ? content
  : Array.isArray(content) ? content.map((c) => (typeof c === "string" ? c : c?.type === "text" ? c.text ?? "" : "")).filter(Boolean).join("\n") : "");
// The context Grok gives itself at start (<user_info>, <git_status>, <rules>) is not the owner's message.
const bootstrap = (text) => /^\s*<user_info>/i.test(text);
// Grok wraps a typed prompt in <user_query>…</user_query>.
const unwrap = (text) => String(text ?? "").replace(/^\s*<user_query>\s*([\s\S]*?)\s*<\/user_query>\s*$/i, "$1");

/** Items from Grok history lines (oldest first). */
export function parseGrok(lines) {
  const items = [], steps = new Map();
  let n = 0;
  for (const line of lines) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (!d || typeof d !== "object") continue;
    const body = d.type === undefined && d.message && typeof d.message === "object" ? d.message : d;
    const type = d.type ?? (d.role === "user" || d.role === "assistant" ? d.role : null);
    const at = Date.parse(d.timestamp) || (Number(d.timestamp) > 1e11 ? Number(d.timestamp) : 0), id = `gk-${n++}-${d.id ?? ""}`;
    if (type === "user") {
      if (String(d.synthetic_reason ?? "").trim()) continue;
      const text = unwrap(textOf(body.content));
      if (!bootstrap(text)) { const item = fromOwner(id, text, at); if (item) items.push(item); }
    } else if (type === "assistant") {
      items.push(...saidItems(id, textOf(body.content), at, quiet));
      for (const [k, c] of (Array.isArray(body.tool_calls) ? body.tool_calls : []).entries()) {
        const s = makeStep(`${id}-t${k}`, c.name ?? c.function?.name ?? c.tool ?? "tool", parsed(c.arguments ?? c.function?.arguments ?? c.input ?? c.args), at, { callId: c.id ?? c.tool_call_id });
        if (s.callId) steps.set(s.callId, s);
        items.push(s);
      }
    } else if (type === "reasoning") {
      const text = typeof d.text === "string" ? d.text : Array.isArray(d.summary) ? d.summary.map((x) => x?.text ?? x?.summary_text ?? "").join("\n") : typeof d.summary === "string" ? d.summary : d.content?.text ?? "";
      if (text.trim()) items.push({ id, kind: "thinking", text, at, took: 0 });
    } else if (type === "tool_call" || type === "backend_tool_call") {
      const s = makeStep(id, d.kind?.tool_type ?? d.name ?? d.tool ?? "tool", parsed(d.kind ?? d.arguments ?? d.input), at, { callId: d.id ?? d.tool_call_id });
      if (s.callId) steps.set(s.callId, s);
      items.push(s);
    } else if (type === "tool_result" || type === "tool") {
      const out = d.content ?? d.output ?? d.result;
      settle(steps, d.tool_call_id ?? d.id, typeof out === "string" ? out : textOf(out) || JSON.stringify(out ?? ""), d.is_error === true || d.isError === true);
    }
  }
  return items;
}

/** A Grok history file's conversation. `last`: only its final lines. */
export async function readGrok(path, last = 600) {
  if (!path) return [];
  const r = await exec("sh", ["-c", `tail -n ${Number(last) || 600} "$1"`, "sh", path]);
  return parseGrok(r.stdout.split("\n"));
}

// Codex's rollout file, ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl (or $CODEX_HOME), read as
// Orca's decoder does (main/native-chat/transcript-decoding/transcript-line-decoders-codex.ts):
// response_item messages, reasoning, function / custom / local-shell calls paired with their outputs
// by call_id, token_count events for the context meter, aborted turns and compaction.

import { exec } from "../win.js";
import { quiet } from "../bot.js";
import { fromOwner, makeStep, settle, saidItems, parsed, saveImage } from "./common.js";

// The text and pictures of a message's content list.
async function contentOf(content) {
  const texts = [], images = [];
  for (const c of Array.isArray(content) ? content : []) {
    if (["input_text", "output_text", "text", "Text"].includes(c?.type) && typeof c.text === "string") texts.push(c.text);
    else if (["input_image", "image", "Image"].includes(c?.type)) { const url = c.image_url ?? c.url; if (typeof url === "string" && url.startsWith("data:")) { const path = await saveImage(url, /^data:([^;]+)/.exec(url)?.[1]); if (path) images.push({ path }); } }
    else if (["local_image", "LocalImage"].includes(c?.type) && c.path) images.push({ file: c.path, path: null });
  }
  return { text: texts.join("\n"), images };
}
// A call's output: plain text ("Exit code: 0\nWall time: …\nOutput:\n…"), or older JSON { output, metadata: { exit_code } }.
function outputOf(raw) {
  const o = parsed(raw);
  if (o && typeof o === "object") return { text: String(o.output ?? o.content ?? JSON.stringify(o)), meta: o.metadata ?? null, error: o.success === false };
  const text = String(raw ?? ""), body = /\nOutput:\n([\s\S]*)$/.exec(text);
  return { text: body ? body[1] : text, meta: null, error: false, exitText: text };
}

/** Items from rollout lines (oldest first). */
export async function parseCodex(lines) {
  const records = [];
  for (const line of lines) { try { const d = JSON.parse(line); if (d && typeof d === "object") records.push(d); } catch {} }
  // Newer rollouts write each message twice (response_item and event_msg): the response items win when present.
  const said = (role) => records.some((d) => d.type === "response_item" && d.payload?.type === "message" && d.payload.role === role);
  const asked = said("user"), answered = said("assistant");
  const items = [], steps = new Map();
  let window = null, n = 0;
  for (const d of records) {
    const p = d.payload ?? {}, at = Date.parse(d.timestamp) || 0, id = `cx-${n++}`;
    if (d.type === "session_meta" || d.type === "turn_context") continue;
    if (d.type === "event_msg") {
      if (p.type === "task_started" && p.model_context_window) window = p.model_context_window;
      else if (p.type === "token_count" && p.info) {
        const u = p.info.last_token_usage ?? p.info.total_token_usage;
        if (p.info.model_context_window) window = p.info.model_context_window;
        const last = [...items].reverse().find((i) => i.kind === "text" || i.kind === "step");
        if (u && last) { last.usage = { input: Math.max(0, (u.input_tokens ?? 0) - (u.cached_input_tokens ?? 0)), cacheRead: u.cached_input_tokens ?? 0, cacheWrite: 0, output: u.output_tokens ?? 0 }; last.window = window; }
      }
      else if (p.type === "turn_aborted") items.push({ id, kind: "note", text: "Interrupted", at, stop: true });
      else if (p.type === "context_compacted") items.push({ id, kind: "compact", text: "Context compacted", at });
      else if (p.type === "task_complete" && items.length && p.duration_ms) items[items.length - 1].turnTook = p.duration_ms;
      else if (p.type === "error" && p.message) items.push({ id, kind: "error", text: String(p.message), at });
      else if (!asked && p.type === "user_message" && p.message) { const item = fromOwner(id, p.message, at); if (item) items.push(item); }
      else if (!answered && p.type === "agent_message" && p.message) items.push(...saidItems(id, p.message, at, quiet));
      continue;
    }
    if (d.type !== "response_item") continue;
    if (p.type === "message") {
      if (p.role !== "user" && p.role !== "assistant") continue;
      const c = await contentOf(p.content);
      if (p.role === "user") { if (/^\s*<skill>/i.test(c.text)) continue; const item = fromOwner(id, c.text, at, { images: c.images }); if (item) items.push(item); }
      else items.push(...saidItems(id, c.text, at, quiet));
    } else if (p.type === "reasoning") {
      const text = typeof p.text === "string" ? p.text : (p.summary ?? []).map((s) => s?.text ?? "").filter(Boolean).join("\n\n");
      const prev = [...items].reverse().find((i) => i.kind !== "thinking");
      items.push({ id, kind: "thinking", text, at, took: prev?.at ? Math.max(0, at - prev.at) : 0 });
    } else if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") {
      const input = p.arguments !== undefined ? parsed(p.arguments) : p.input ?? p.action ?? null;
      const s = makeStep(id, p.name ?? (p.type === "local_shell_call" ? "local_shell" : "tool"), input, at, { callId: p.call_id });
      if (p.call_id) steps.set(p.call_id, s);
      items.push(s);
    } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
      const o = outputOf(p.output);
      const s = settle(steps, p.call_id, o.text, o.error, { meta: o.meta });
      if (s && o.exitText && s.exit == null) { const m = /^Exit code: (-?\d+)/m.exec(o.exitText); if (m) { s.exit = Number(m[1]); if (s.exit !== 0) s.error = true; } }
      if (s) s.doneAt = at;
    }
  }
  return items;
}

/** A rollout's conversation. `last`: only its final lines. */
export async function readCodex(path, last = 600) {
  if (!path) return [];
  const r = await exec("sh", ["-c", `grep -E '"type":"(response_item|event_msg)"' "$1" | grep -vE '"type":"(response_item)","payload":\\{"type":"message","role":"developer"' | tail -n ${Number(last) || 600}`, "sh", path]);
  return parseCodex(r.stdout.split("\n"));
}

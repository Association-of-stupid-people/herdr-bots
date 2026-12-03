// oh-my-pi's session file, ~/.omp/agent/sessions/--<cwd with / \ : as ->--/<time>_<id>.jsonl, read as
// Orca's decoder does (main/native-chat/transcript-decoding/transcript-line-decoders-omp.ts):
// message rows (user, assistant with text / thinking / toolCall / image parts, toolResult paired by
// toolCallId, bash and python execution cells), displayed custom messages, and compaction.

import { exec } from "../win.js";
import { quiet } from "../bot.js";
import { fromOwner, makeStep, settle, saidItems, saveImage } from "./common.js";

const textOf = (content) => (typeof content === "string" ? content
  : Array.isArray(content) ? content.map((c) => (c?.type === "text" ? c.text ?? "" : "")).filter(Boolean).join("\n") : "");

/** Items from omp lines (oldest first). */
export async function parseOmp(lines) {
  const items = [], steps = new Map();
  for (const line of lines) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (!d || typeof d !== "object") continue;
    const at = Date.parse(d.timestamp) || 0, id = `omp-${d.id ?? items.length}`;
    if (d.type === "compaction") { items.push({ id, kind: "compact", text: "Context compacted", at }); continue; }
    if (d.type === "custom_message") { if (d.display === true) { const text = textOf(d.content); if (text.trim()) items.push({ id, kind: "note", text: text.split("\n")[0].slice(0, 160), at }); } continue; }
    if (d.type !== "message" || !d.message) continue;
    const m = d.message, role = m.role;
    if (role === "toolResult") { const s = settle(steps, m.toolCallId, textOf(m.content), m.isError === true); if (s) s.doneAt = at; continue; }
    if (role === "bashExecution" || role === "pythonExecution") {
      const s = makeStep(id, role === "bashExecution" ? "bash" : "python", { command: String(m.command ?? m.code ?? "") }, at);
      items.push(s);
      settle(new Map([["x", s]]), "x", String(m.output ?? ""), m.cancelled === true || (typeof m.exitCode === "number" && m.exitCode !== 0), { meta: typeof m.exitCode === "number" ? { exit_code: m.exitCode } : null });
      continue;
    }
    if ((role === "custom" || role === "hookMessage") && m.display !== true) continue;
    if (role === "user") {
      const images = [];
      for (const c of Array.isArray(m.content) ? m.content : []) if (c?.type === "image" && c.data) { const path = await saveImage(c.data, c.mimeType); if (path) images.push({ path }); }
      const item = fromOwner(id, textOf(m.content), at, { images });
      if (item) items.push(item);
      continue;
    }
    if (role !== "assistant") continue;
    let last = null;
    for (const [k, c] of (Array.isArray(m.content) ? m.content : [{ type: "text", text: String(m.content ?? "") }]).entries()) {
      if (c?.type === "text") for (const x of saidItems(`${id}-${k}`, c.text, at, quiet)) items.push(last = x);
      else if (c?.type === "thinking") { const text = c.thinking ?? c.text ?? ""; if (String(text).trim()) items.push(last = { id: `${id}-${k}`, kind: "thinking", text, at, took: 0 }); }
      else if (c?.type === "toolCall") { const s = makeStep(`${id}-${k}`, c.name ?? "tool", c.arguments, at, { callId: c.id }); if (c.id) steps.set(c.id, s); items.push(last = s); }
    }
    if (!last && m.stopReason === "aborted") items.push({ id, kind: "note", text: "Interrupted", at, stop: true });
    if (m.stopReason === "error" && m.errorMessage) items.push({ id: `${id}-err`, kind: "error", text: String(m.errorMessage), at });
    const u = m.usage;
    if (last && u && m.stopReason !== "aborted" && m.stopReason !== "error") { last.usage = { input: u.input ?? 0, cacheRead: u.cacheRead ?? 0, cacheWrite: u.cacheWrite ?? 0, output: u.output ?? 0 }; last.model = m.model ?? null; }
  }
  return items;
}

/** An omp session file's conversation. `last`: only its final lines. */
export async function readOmp(path, last = 600) {
  if (!path) return [];
  const r = await exec("sh", ["-c", `grep -E '"type":"(message|custom_message|compaction)"' "$1" | tail -n ${Number(last) || 600}`, "sh", path]);
  return parseOmp(r.stdout.split("\n"));
}

// Claude Code's session file, ~/.claude/projects/<folder>/<session>.jsonl (OpenClaude writes the same
// shape): one JSON line per entry. Read as Orca's decoder does
// (main/native-chat/transcript-decoding/transcript-line-decoders-claude.ts): text, thinking, tool_use
// paired with the next user entry's tool_result, image blocks, usage, compaction boundaries, turn
// durations and API errors. A Task/Agent call's own conversation is in
// <session>/subagents/agent-<id>.jsonl, found by the tool call's id in its .meta.json.

import { exec } from "../win.js";
import { quiet } from "../bot.js";
import { fromOwner, makeStep, settle, saveImage, itemNote, saidItems } from "./common.js";

// A tool result's text (string, or a list of text blocks), and the pictures in it.
async function resultOf(content) {
  if (typeof content === "string") return { text: content, images: [] };
  const parts = [], images = [];
  for (const c of Array.isArray(content) ? content : []) {
    if (typeof c === "string") parts.push(c);
    else if (c?.type === "text" && typeof c.text === "string") parts.push(c.text);
    else if (c?.type === "image" && c.source?.data) { const path = await saveImage(c.source.data, c.source.media_type); if (path) images.push({ path }); }
  }
  return { text: parts.join("\n"), images };
}

const usageOf = (u) => (u ? { input: u.input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0 } : null);

/** Items from Claude JSON lines (oldest first). `sidechain`: a subagent's own file, whose lines are all sidechain. */
export async function parseClaude(lines, { sidechain = false } = {}) {
  const items = [], steps = new Map();
  let lastAt = 0;
  for (const line of lines) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (!d || (d.isSidechain && !sidechain)) continue;
    const at = Date.parse(d.timestamp) || 0, m = d.message;
    if (d.type === "system") {
      if (d.subtype === "compact_boundary") items.push({ id: d.uuid, kind: "compact", text: "Context compacted", at, uuid: d.uuid });
      else if (d.subtype === "turn_duration" && items.length) items[items.length - 1].turnTook = Number(d.durationMs) || 0;
      else if (d.subtype === "api_error" || d.level === "error") items.push({ id: d.uuid, kind: "error", text: String(d.content ?? d.error?.message ?? "The provider returned an error."), at, retry: d.retryAttempt ?? null, uuid: d.uuid });
      continue;
    }
    if (!m || d.isMeta || d.isCompactSummary) continue;
    if (d.type === "user") {
      if (typeof m.content === "string") { const item = fromOwner(d.uuid, m.content, at, { uuid: d.uuid }); if (item) items.push(item); lastAt = at; continue; }
      const texts = [], images = [];
      for (const c of m.content ?? []) {
        if (c.type === "text") texts.push(c.text);
        else if (c.type === "image" && c.source?.data) { const path = await saveImage(c.source.data, c.source.media_type); if (path) images.push({ path }); }
        else if (c.type === "tool_result") {
          const r = await resultOf(c.content), t = d.toolUseResult;
          const sub = t && typeof t === "object" && (t.agentId || t.totalToolUseCount != null) ? { agentId: t.agentId ?? null, tools: t.totalToolUseCount ?? null, took: t.totalDurationMs ?? null, status: t.status ?? null } : null;
          const s = settle(steps, c.tool_use_id, r.text || (typeof t?.stdout === "string" ? [t.stdout, t.stderr].filter(Boolean).join("\n") : ""), c.is_error === true, { images: r.images, sub });
          if (s) { s.doneAt = at; if (t?.interrupted) s.interrupted = true; }
        }
      }
      if (texts.length || images.length) { const item = fromOwner(d.uuid, texts.join("\n"), at, { images, uuid: d.uuid }); if (item) items.push(item); }
      lastAt = at;
      continue;
    }
    if (d.type !== "assistant") continue;
    const usage = usageOf(m.usage), model = m.model && m.model !== "<synthetic>" ? m.model : null;
    let last = null;
    (m.content ?? []).forEach((c, n) => {
      const id = `${d.uuid}-${n}`;
      if (c.type === "thinking" || c.type === "redacted_thinking") {
        const prev = items[items.length - 1];
        if (prev?.kind === "thinking" && prev.at === at) prev.text += c.thinking ? `\n\n${c.thinking}` : "";
        else items.push(last = { id, kind: "thinking", text: String(c.thinking ?? ""), at, took: lastAt ? Math.max(0, at - lastAt) : 0, uuid: d.uuid });
      } else if (c.type === "text") {
        for (const x of saidItems(id, c.text, at, quiet, { uuid: d.uuid })) items.push(last = x);
      } else if (c.type === "tool_use") {
        const note = itemNote(id, c.name, c.input, at);
        if (note) items.push(last = note);
        else { const s = makeStep(id, c.name, c.input, at, { callId: c.id, uuid: d.uuid }); steps.set(c.id, s); items.push(last = s); }
      }
    });
    if (last && usage) { last.usage = usage; last.model = model; }
    if (d.isApiErrorMessage && last?.kind === "text") last.kind = "error";
    lastAt = at;
  }
  return items;
}

/** A Claude session file's conversation (see store.js `transcript`). `last`: only its final lines. */
export async function readClaude(path, last = 400) {
  if (!path) return [];
  // Claude's file also holds whole API requests (hundreds of KB a turn): keep only the turns.
  const r = await exec("sh", ["-c", `grep -v '"type":"api-request' "$1" | grep -E '"type":"(user|assistant|system)"' | tail -n ${Number(last) || 400}`, "sh", path]);
  return parseClaude(r.stdout.split("\n"));
}

/** How many turn lines a session file holds (to know whether earlier messages are left to load). */
export async function claudeLines(path) {
  if (!path) return 0;
  const r = await exec("sh", ["-c", `grep -v '"type":"api-request' "$1" | grep -cE '"type":"(user|assistant|system)"'`, "sh", path]);
  return Number(r.stdout.trim()) || 0;
}

/** A Task/Agent call's own conversation, from its subagent file next to the session; [] when there is none. */
export async function readClaudeSubagent(sessionPath, toolUseId) {
  if (!sessionPath || !toolUseId) return [];
  const dir = String(sessionPath).replace(/\.jsonl$/, "");
  const r = await exec("sh", ["-c", 'f=$(grep -l -- "$2" "$1"/subagents/*.meta.json 2>/dev/null | head -n 1); [ -n "$f" ] && grep -E \'"type":"(user|assistant|system)"\' "${f%.meta.json}.jsonl" | tail -n 600; true', "sh", dir, toolUseId]);
  const items = await parseClaude(r.stdout.split("\n"), { sidechain: true });
  return items.filter((i, n) => !(n === 0 && i.kind === "user")); // its first message is the prompt, shown apart
}

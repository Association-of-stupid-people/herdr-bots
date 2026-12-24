// How full a chat's context is, from its Claude session file. No drawing here.
//
// Each answer in the file says what it read (new input, written to and read from the cache). The
// file does not say how large the window is, so a share is given only against a limit that is known:
// one the caller gives, or the size at which this session was last compacted by itself. That size
// speaks only for the model that had it, and only while the chat holds no more than it: another model
// may have another window.

import { exec } from "./win.js";

/**
 * Lines of a session file, oldest first, to
 * { used, input, cacheRead, cacheWrite, output, model, at, compactsAt, limit, source, percent },
 * or null when nothing was measured. `source`: "given" | "compaction" | null.
 */
export function usageFrom(lines, { limit = null } = {}) {
  let last = null, compacted = null, after = null;
  for (const line of typeof lines === "string" ? lines.split("\n") : lines) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (!d || d.isSidechain) continue;
    if (d.type === "system" && d.subtype === "compact_boundary") {
      const c = d.compactMetadata ?? {};
      if (c.trigger === "auto" && c.preTokens > 0) compacted = { size: c.preTokens, model: last?.model };
      if (c.postTokens >= 0) after = { used: c.postTokens, at: Date.parse(d.timestamp) || 0 };
      continue;
    }
    const u = d.type === "assistant" && d.message?.model !== "<synthetic>" ? d.message?.usage : null;
    if (!u) continue;
    const input = Number(u.input_tokens) || 0, cacheRead = Number(u.cache_read_input_tokens) || 0, cacheWrite = Number(u.cache_creation_input_tokens) || 0;
    if (!(input + cacheRead + cacheWrite)) continue;
    last = { used: input + cacheRead + cacheWrite, input, cacheRead, cacheWrite, output: Number(u.output_tokens) || 0, model: String(d.message.model ?? ""), at: Date.parse(d.timestamp) || 0 };
    after = null;
  }
  if (!last && !after) return null;
  const now = after ? { ...(last ?? { model: "" }), input: null, cacheRead: null, cacheWrite: null, output: null, ...after } : last;
  // (A compaction starts a little past its size, so a share just over it still holds.)
  const compactsAt = compacted?.model && compacted.model === now.model && now.used <= compacted.size * 1.02 ? compacted.size : null;
  const most = limit || compactsAt;
  return { ...now, compactsAt, limit: most || null, source: limit ? "given" : compactsAt ? "compaction" : null, percent: most ? Math.min(100, Math.round((now.used / most) * 1000) / 10) : null };
}

// The last automatic compaction with the answer before it (whose model it was), then the last lines
// that measure: in the order of the file.
const READ = `grep -v '"type":"api-request' "$1" | grep -E '"type":"assistant"|"subtype":"compact_boundary"' | awk '
  /"subtype":"compact_boundary"/ { if (/"trigger":"auto"/) { whose = before; found = $0 } next }
  !/"isSidechain":true/ && !/"model":"<synthetic>"/ { before = $0 }
  END { if (found != "") { if (whose != "") print whose; print found } }'
grep -v '"type":"api-request' "$1" | grep -E '"type":"assistant"|"subtype":"compact_boundary"' | tail -n 30
true`;

export async function readUsage(path, options) {
  if (!path) return null;
  const r = await exec("sh", ["-c", READ, "sh", path]);
  return r.code === 0 ? usageFrom(r.stdout, options) : null;
}

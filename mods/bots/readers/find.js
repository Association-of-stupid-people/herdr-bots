// Finding the session file of an agent the mod starts as a terminal (Codex, Grok, oh-my-pi,
// OpenClaude; OpenCode 2 and ZCode in their SQLite databases). Orca learns each session's id from its agent hooks
// (main/native-chat/session-file-resolver.ts); the mod has no hooks, so it looks where each agent
// writes (Orca's roots, session-scanner-roots.ts) for a file started in the bot's folder after the
// chat's agent was started, and keeps it on the chat. It also knows how each agent resumes one
// (Orca shared/ai-vault/resume/ai-vault-resume-command.ts).

import { exec } from "../win.js";

const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").replace(/^\/([a-z])\//i, "$1:/").toLowerCase();

// Per agent: the shell lines that list candidates as "path\tcwd-json\ttime" (newest last), and the session's id from its path.
const ROOTS = {
  codex: {
    list: 'r="${CODEX_HOME:-$HOME/.codex}/sessions"; [ -d "$r" ] || exit 0; find "$r" -name "rollout-*.jsonl" -mmin -"$1" 2>/dev/null | while read -r f; do printf "%s\\t%s\\t%s\\n" "$f" "$(head -n 1 "$f" | grep -o \'"cwd":"[^"]*"\' | head -n 1)" "$(head -n 1 "$f" | grep -o \'"timestamp":"[^"]*"\' | head -n 1)"; done',
    id: (f) => /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(f)?.[1] ?? null,
  },
  omp: {
    list: 'r="${PI_CODING_AGENT_DIR:-$HOME/.omp/agent}/sessions"; [ -d "$r" ] || exit 0; find "$r" -mindepth 2 -maxdepth 2 -name "*.jsonl" -mmin -"$1" 2>/dev/null | while read -r f; do s=$(head -n 3 "$f" | grep \'"type":"session"\' | head -n 1); printf "%s\\t%s\\t%s\\n" "$f" "$(printf %s "$s" | grep -o \'"cwd":"[^"]*"\' | head -n 1)" "$(printf %s "$s" | grep -o \'"timestamp":"[^"]*"\' | head -n 1)"; done',
    id: (f) => /_([0-9a-z-]+)\.jsonl$/i.exec(f)?.[1] ?? null,
  },
  grok: {
    // Grok 1.x: sessions/<cwd, URI-encoded>/<id>/chat_history.jsonl; Grok 2.0: agent-host/projects/<slug>/agent-transcripts/<id>/<id>.jsonl.
    list: 'g="${GROK_HOME:-$HOME/.grok}"; { [ -d "$g/sessions" ] && find "$g/sessions" -mindepth 3 -maxdepth 3 -name chat_history.jsonl -mmin -"$1"; [ -d "$g/agent-host/projects" ] && find "$g/agent-host/projects" -path "*agent-transcripts*" -name "*.jsonl" -mmin -"$1"; } 2>/dev/null | while read -r f; do printf "%s\\t%s\\t%s\\n" "$f" "$(head -n 20 "$f" | grep -o \'"cwd":"[^"]*"\' | head -n 1)" ""; done',
    id: (f) => (/chat_history\.jsonl$/.test(f) ? f.split("/").slice(-2, -1)[0] : /([^/]+)\.jsonl$/.exec(f)?.[1]) ?? null,
    cwd: (f) => { const m = /\/sessions\/([^/]+)\/[^/]+\/chat_history\.jsonl$/.exec(f); try { return m ? decodeURIComponent(m[1]) : null; } catch { return null; } },
  },
  openclaude: {
    list: 'for r in "$HOME/.openclaude/projects" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"; do [ -d "$r" ] && find "$r" -mindepth 2 -maxdepth 2 -name "*.jsonl" -mmin -"$1" 2>/dev/null; done | while read -r f; do printf "%s\\t%s\\t%s\\n" "$f" "$(grep -m 1 -o \'"cwd":"[^"]*"\' "$f")" "$(grep -m 1 -o \'"timestamp":"[^"]*"\' "$f")"; done',
    id: (f) => /([^/]+)\.jsonl$/.exec(f)?.[1] ?? null,
  },
};
// OpenCode 2 and ZCode keep their sessions in SQLite (Orca session-scanner-opencode-sqlite.ts, -zcode-sources.ts);
// they are read with the sqlite3 program where it is installed.
const DBS = {
  opencode2: 'for d in "${XDG_DATA_HOME:-$HOME/.local/share}/opencode/opencode.db" "${XDG_DATA_HOME:-$HOME/.local/share}/opencode/opencode-next.db" "${XDG_DATA_HOME:-$HOME/.local/share}/opencode/opencode-local.db"; do [ -f "$d" ] && echo "$d"; done; true',
  zcode: '[ -f "$HOME/.zcode/cli/db/db.sqlite" ] && echo "$HOME/.zcode/cli/db/db.sqlite"; true',
};
/** The agents whose session files the mod can find this way. */
export const FINDABLE = new Set([...Object.keys(ROOTS), ...Object.keys(DBS)]);
/** Whether an agent's sessions live in a SQLite database (`file` is the database, `session` the row). */
export const inDatabase = (agent) => Boolean(DBS[agent]);

const field = (s) => { try { return Object.values(JSON.parse(`{${s}}`))[0]; } catch { return null; } };
const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const rowsOf = async (db, sql) => {
  const r = await exec("sqlite3", ["-json", "-readonly", db, sql]);
  if (r.code !== 0) return null;
  try { return JSON.parse(r.stdout || "[]"); } catch { return null; }
};

// Which tables a database has: OpenCode 1 writes session/message/part; OpenCode 2 session_v2/session_message (and session_part since 2.4).
const tablesOf = async (db) => new Set(((await rowsOf(db, "SELECT name FROM sqlite_master WHERE type = 'table';")) ?? []).map((x) => x.name));

// The first session of a SQLite agent started in `cwd` since `since`: { file: its database, session }.
async function findDbSession(agent, cwd, since, taken) {
  const dbs = (await exec("sh", ["-c", DBS[agent]])).stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  const want = norm(cwd), from = Math.floor((since || 0) - 60000);
  for (const db of dbs) {
    const tables = await tablesOf(db);
    for (const table of ["session_v2", "session"].filter((x) => tables.has(x))) {
      const rows = await rowsOf(db, `SELECT id, directory, time_created FROM ${table} WHERE time_created >= ${from} ORDER BY time_created ASC LIMIT 50;`);
      const hit = (rows ?? []).find((x) => norm(x.directory) === want && !taken.includes(x.id));
      if (hit) return { file: db, session: hit.id };
    }
  }
  return null;
}
// An OpenCode 2 message row as an export's { info, parts } (Orca transcript-opencode2-sqlite.ts, opencode2-session-parts.ts).
function v2Message(row, parts) {
  let d = {};
  try { d = JSON.parse(row.data); } catch { return null; }
  const content = Array.isArray(d.content) && d.content.length ? d.content : parts.length ? parts : typeof d.text === "string" ? [{ type: "text", text: d.text }] : [];
  const list = content.map((p) => {
    if (p?.type !== "tool") return p;
    const st = p.state ?? {}, output = Array.isArray(st.content) ? st.content.map((c) => c?.text).filter((x) => typeof x === "string").join("\n") : st.output;
    return { ...p, tool: p.name ?? p.tool, state: { ...st, output } };
  });
  for (const f of row.type === "user" && Array.isArray(d.files) ? d.files : []) {
    const url = typeof f?.uri === "string" ? f.uri : typeof f?.data === "string" && f.mime ? `data:${f.mime};base64,${f.data}` : null;
    if (url) list.push({ type: "file", url, mime: f.mime, filename: f.name });
  }
  return { info: { id: row.id, role: row.type, time: { created: row.time_created }, tokens: d.tokens, modelID: d.model?.id ?? d.modelID, error: d.error }, parts: list };
}
/** A SQLite agent's session as `parseOpencode` reads an export: { messages: [{ info, parts }] }, or null. */
export async function readDbSession(db, session) {
  const tables = await tablesOf(db), id = quote(session);
  if (tables.has("session_message")) {
    const rows = await rowsOf(db, `SELECT id, type, time_created, data FROM session_message WHERE session_id = ${id} AND type IN ('user', 'assistant') ORDER BY seq;`);
    if (rows?.length) {
      const parts = new Map();
      if (tables.has("session_part")) for (const p of (await rowsOf(db, `SELECT message_id, data FROM session_part WHERE session_id = ${id} ORDER BY message_id, ordinal;`)) ?? []) {
        try { parts.set(p.message_id, [...(parts.get(p.message_id) ?? []), JSON.parse(p.data)]); } catch {}
      }
      return { messages: rows.map((r) => v2Message(r, parts.get(r.id) ?? [])).filter(Boolean) };
    }
  }
  if (!tables.has("message")) return null;
  const rows = await rowsOf(db, `SELECT m.id AS id, m.data AS m, p.data AS p FROM message m LEFT JOIN part p ON p.message_id = m.id WHERE m.session_id = ${id} ORDER BY m.time_created, m.id, p.id;`);
  if (!rows) return null;
  const byId = new Map();
  for (const x of rows) {
    let m = byId.get(x.id);
    if (!m) { try { m = { info: { id: x.id, ...JSON.parse(x.m) }, parts: [] }; } catch { continue; } byId.set(x.id, m); }
    if (x.p) { try { m.parts.push(JSON.parse(x.p)); } catch {} }
  }
  return { messages: [...byId.values()] };
}

/**
 * The session file a chat's agent started in `cwd` at or after `since` (ms), none of `taken`
 * (files; session ids for a SQLite agent): { file, session } or null.
 */
export async function findSession(agent, cwd, since, taken = []) {
  if (DBS[agent]) return cwd ? findDbSession(agent, cwd, since, taken) : null;
  const spec = ROOTS[agent];
  if (!spec || !cwd) return null;
  const minutes = Math.max(2, Math.ceil((Date.now() - (since || Date.now())) / 60000) + 2);
  const r = await exec("sh", ["-c", spec.list, "sh", String(Math.min(minutes, 60 * 24 * 30))]);
  const want = norm(cwd), skip = new Set(taken.map(norm));
  const found = [];
  for (const line of r.stdout.split("\n").filter(Boolean)) {
    const [file, cwdJson, timeJson] = line.split("\t");
    const at = Date.parse(field(timeJson) ?? "") || 0;
    const where = field(cwdJson) ?? spec.cwd?.(file.replace(/\\/g, "/")) ?? null;
    if (skip.has(norm(file)) || (where != null && norm(where) !== want)) continue;
    if (where == null && agent !== "grok") continue;
    if (at && since && at < since - 60000) continue;
    found.push({ file, at, sure: where != null });
  }
  // A file whose folder is known beats a guess; then the first one started after the agent was.
  found.sort((x, y) => Number(y.sure) - Number(x.sure) || x.at - y.at);
  const hit = found[0];
  return hit ? { file: hit.file, session: spec.id(hit.file.replace(/\\/g, "/")) } : null;
}

/** How each agent resumes a session: extra arguments for its program. */
export function resumeArgs(agent, chat) {
  if (!chat?.file || !chat?.session) return [];
  if (agent === "codex") return ["resume", chat.session];
  if (agent === "omp") return ["--resume", chat.file];
  if (agent === "grok" || agent === "openclaude" || agent === "zcode") return ["--resume", chat.session];
  if (agent === "opencode2") return ["--session", chat.session];
  return [];
}


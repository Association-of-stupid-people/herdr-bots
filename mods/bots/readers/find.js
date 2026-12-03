// Finding the session file of an agent the mod starts as a terminal (Codex, Grok, oh-my-pi,
// OpenClaude). Orca learns each session's id from its agent hooks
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
/** The agents whose session files the mod can find this way. */
export const FINDABLE = new Set(Object.keys(ROOTS));

const field = (s) => { try { return Object.values(JSON.parse(`{${s}}`))[0]; } catch { return null; } };

/**
 * The session file a chat's agent started in `cwd` at or after `since` (ms), none of `taken`:
 * { file, session } or null.
 */
export async function findSession(agent, cwd, since, taken = []) {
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
  if (agent === "grok" || agent === "openclaude") return ["--resume", chat.session];
  return [];
}


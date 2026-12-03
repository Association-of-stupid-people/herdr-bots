// The bot's tools beside its own: the ones its agent gets from its owner's config, and the check that
// a tool starts (Orca's bot-tool-health-checks.ts and bot-tools-claude.ts `readClaudeInheritedTools`).
// What a tool is and where it is kept is in store.js.

import { exec, IS_WINDOWS } from "./win.js";
import { home, readTextFile } from "herdr";
import { agentOf, toolValues, curlSecret } from "./store.js";

const parse = (text) => { try { const v = JSON.parse(text ?? ""); return v && typeof v === "object" ? v : {}; } catch { return {}; } };
const keys = (v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v) : []);

/**
 * What the bot's agent loads from its owner's own config, read only: [{ name, plugin? }].
 * Claude Code: ~/.claude.json servers and the plugins enabled in ~/.claude/settings.json; Codex: the
 * servers in ~/.codex/config.toml; OpenCode: the `mcp` block of its global config. Another agent's own config isn't read.
 */
export async function inheritedTools(b) {
  const h = home(), agent = agentOf(b);
  if (agent === "claude") {
    const config = parse(await readTextFile(`${h}/.claude.json`)), settings = parse(await readTextFile(`${h}/.claude/settings.json`));
    const plugins = Object.entries(settings.enabledPlugins ?? {}).filter(([, on]) => on === true).map(([k]) => ({ name: k.split("@")[0], plugin: true }));
    return [...keys(config.mcpServers).map((name) => ({ name })), ...plugins];
  }
  if (agent === "codex") {
    const text = (await readTextFile(`${h}/.codex/config.toml`)) ?? "";
    const names = [...text.matchAll(/^\s*\[mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\]\s*$/gm)].map((m) => m[1] ?? m[2]);
    return [...new Set(names)].map((name) => ({ name }));
  }
  if (agent === "opencode") {
    const text = (await readTextFile(`${h}/.config/opencode/opencode.json`)) ?? (await readTextFile(`${h}/.config/opencode/opencode.jsonc`)) ?? "";
    return keys(parse(text).mcp).map((name) => ({ name }));
  }
  return [];
}

const INIT = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"herdr-bots","version":"1"}}}';

/**
 * Starts the tool to see that it works, as its agent would: a URL server is asked to initialize (curl), a command is
 * started in the bot's folder and asked the same. Returns { state, detail? }: "ok", "signin" (it wants a sign-in),
 * "failed" (it won't start or refused) or "unconfirmed" (no answer in time).
 */
export async function checkTool(b, name) {
  const { server: s, headers, env } = await toolValues(b, name);
  if (!s) return { state: "failed", detail: "This tool is no longer saved." };
  if (s.url) {
    const args = ["-sS", "-m", "15", "-o", IS_WINDOWS ? "NUL" : "/dev/null", "-w", "%{http_code}", "-X", "POST", s.url,
      "-H", "Content-Type: application/json", "-H", "Accept: application/json, text/event-stream", "-d", INIT];
    const r = await curlSecret(args, Object.entries(headers).map(([k, v]) => ["header", `${k}: ${v}`]), { timeout: 25000 }); // the saved values stay off the command line
    const code = Number(String(r.stdout).trim().slice(-3));
    if (r.code === 28) return { state: "unconfirmed" };
    if (r.code !== 0 || !code) return { state: "failed", detail: String(r.stderr || "It didn't answer.").trim().split("\n").pop().slice(0, 300) };
    if (code === 401 || code === 403) return Object.keys(headers).length ? { state: "failed", detail: `The server refused the saved values (HTTP ${code}).` } : { state: "signin", detail: `It wants a sign-in (HTTP ${code}).` };
    return code < 400 ? { state: "ok" } : { state: "failed", detail: `The server answered HTTP ${code}.` };
  }
  const script = 'cd "$1" || exit 3; msg=$2; shift 2; (printf "%s\\n" "$msg"; sleep 12) | env "$@"';
  const r = await exec("sh", ["-c", script, "sh", b.home, INIT, ...Object.entries(env).map(([k, v]) => `${k}=${v}`), s.command, ...(s.args ?? [])], { timeout: 30000 });
  if (String(r.stdout).includes('"protocolVersion"')) return { state: "ok" };
  const last = String(r.stderr || "").trim().split("\n").filter(Boolean).pop() ?? "";
  if (r.code === 127 || /not found|no such file|ENOENT/i.test(last)) return { state: "failed", detail: `Couldn't start ${s.command}: ${last || "not found"}`.slice(0, 300) };
  return last ? { state: "failed", detail: last.slice(0, 300) } : { state: "unconfirmed" };
}

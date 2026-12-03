// What a pasted server is: a URL, a start command, an `mcpServers` JSON block (or one entry of it),
// or `claude mcp add` / `claude mcp add-json` / `codex mcp add` lines. Pure text work, no files.
// After Orca's shared/bot-tool-paste.ts and shared/bot-tools.ts (names, limits, wording).
//
// A server is { name, url, headers? } or { name, command, args, env? }.

export const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Words a package or host name carries that say nothing about which tool it is.
const NOISE = new Set(["mcp", "server", "servers", "api", "www", "app", "com", "io", "dev", "ai"]);
const meaningful = (words) => words.map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, "")).filter((w) => w && !NOISE.has(w)).join("-").slice(0, 64);

/** A short name from a URL's host or a command's package: mcp.notion.com -> notion; @sentry/mcp-server -> sentry. */
export function nameFrom(detail) {
  let name;
  try { name = meaningful(new URL(detail).hostname.split(".")); } catch {
    const parts = String(detail).trim().split(/\s+/);
    const pkg = parts.find((p, i) => i > 0 && !p.startsWith("-")) ?? parts[0] ?? "";
    const [scope, base] = pkg.startsWith("@") ? pkg.slice(1).split("/") : [undefined, pkg];
    name = meaningful(String(base ?? "").replace(/@[^@]*$/, "").split(/[-_.]/)) || meaningful([scope ?? ""]);
  }
  return TOOL_NAME.test(name) ? name : "tool";
}
/** `name`, or the first of name-2, name-3... that nothing in `taken` uses. */
export function freeName(name, taken) {
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) { const c = `${name.slice(0, 64 - `-${n}`.length)}-${n}`; if (!taken.has(c)) return c; }
}
/** A server's one line: its URL, or its command line. */
export const detailOf = (s) => (s.url ? s.url : [s.command, ...(s.args ?? [])].join(" "));

/** A URL with no user name or password in it (an `@` in its path is fine). */
export function urlProblem(url) {
  if (url.length > 2048) return "Use an HTTP or HTTPS URL without embedded credentials.";
  const m = /^https?:\/\/[/\\]*([^/?#\\]*)/i.exec(url);
  if (!m) return "Use an HTTP or HTTPS URL without embedded credentials.";
  const at = m[1].lastIndexOf("@"), userinfo = at < 0 ? "" : m[1].slice(0, at);
  if (userinfo !== "" && userinfo !== ":") return "Use an HTTP or HTTPS URL without embedded credentials.";
  try { new URL(url); } catch { return "Use an HTTP or HTTPS URL without embedded credentials."; }
  return null;
}
/** The origin of a valid URL, for "did its destination change". */
export const originOf = (url) => { try { return new URL(url).origin.toLowerCase(); } catch { return url; } };

/**
 * Why a tool input can't be saved, in Orca's words; null when it can.
 * `input`: { name, mode: "url"|"command", url, command, args: [string], headers: [{key, value?, keep?}], env: [...] }.
 */
export function inputProblem(input, windows) {
  if (!TOOL_NAME.test(input.name ?? "")) return "Enter a valid server name and URL or executable.";
  const remote = input.mode === "url";
  const command = String(input.command ?? ""), args = input.args ?? [];
  const badCommand = !command || command !== command.trim() || /[\r\n\0]/.test(command) || command.length > 1024 || args.length > 64 || args.some((a) => a.includes("\0") || a.length > 4096);
  if (remote ? urlProblem(String(input.url ?? "")) : badCommand) return "Enter a valid server name and URL or executable.";
  const rows = (remote ? input.headers : input.env) ?? [];
  const names = rows.map((r) => (remote || windows ? r.key.toLowerCase() : r.key));
  if (new Set(names).size !== rows.length) return "Each header or environment name must be unique.";
  if (rows.length > 64 || rows.some((r) => !(remote ? HEADER_NAME : ENV_NAME).test(r.key) || (!r.keep && !r.value) || (remote && /[\r\n]/.test(r.value ?? "")))) return "Enter a valid name and value for every row, or remove the row.";
  return null;
}

// ---- a start command, as a shell would split it ----

/** The words of a command line, or null when its quotes don't balance. `windows`: backslashes are plain characters. */
export function tokenize(line, windows = false) {
  const out = [];
  let cur = "", has = false, quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote === "'") { if (c === "'") quote = null; else cur += c; continue; }
    if (!windows && c === "\\" && i + 1 < line.length && (quote === null || '$`"\\'.includes(line[i + 1]))) { cur += line[++i]; has = true; continue; }
    if (quote === '"') { if (c === '"') quote = null; else cur += c; continue; }
    if (c === "'" || c === '"') { quote = c; has = true; continue; }
    if (/\s/.test(c)) { if (has) { out.push(cur); cur = ""; has = false; } continue; }
    cur += c; has = true;
  }
  if (quote) return null;
  if (has) out.push(cur);
  return out;
}
/** A `$NAME` the shell would fill in, outside single quotes. */
const expands = (line) => { let q = null; for (let i = 0; i < line.length; i++) { const c = line[i]; if (q === "'") { if (c === "'") q = null; continue; } if (c === "\\" && q !== "'") { i++; continue; } if (c === '"') q = q ? null : '"'; else if (c === "'" && !q) q = "'"; else if (c === "$" && /[A-Za-z_]/.test(line[i + 1] ?? "")) return true; } return false; };

/** One server from a URL or a start command (leading NAME=value words are its environment). Throws in Orca's words. */
export function parseOne(source, windows = false) {
  const text = String(source).trim();
  if (/^[{[]/.test(text)) throw new Error("Paste a server URL or start command, or enter the configuration in Edit details.");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    if (!/^https?:/i.test(text) || urlProblem(text)) throw new Error("Use an HTTP or HTTPS URL without embedded credentials.");
    return { name: nameFrom(text), url: text };
  }
  const tokens = /[\r\n]/.test(text) ? null : tokenize(text, windows);
  if (!tokens || !tokens.length) throw new Error("Use a single start command with balanced quotes, or enter the details manually. Shell expressions are not supported.");
  const env = {};
  while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) { const [k, ...v] = tokens.shift().split("="); env[k] = v.join("="); }
  const [command, ...args] = tokens;
  if (!command) throw new Error("Use a single start command with balanced quotes, or enter the details manually. Shell expressions are not supported.");
  const server = { name: nameFrom([command, ...args].join(" ")), command, args };
  if (Object.keys(env).length) server.env = env;
  const bad = inputProblem({ name: server.name, mode: "command", command, args, env: Object.entries(env).map(([key, value]) => ({ key, value })) }, windows);
  if (bad) throw new Error(bad);
  return server;
}

// ---- a pasted config ----

// JSON with comments and trailing commas, read as JSON; null when it doesn't parse.
function jsonc(text) {
  let out = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { out += c; if (c === "\\") out += text[++i] ?? ""; else if (c === '"') q = false; continue; }
    if (c === '"') { q = true; out += c; continue; }
    if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; out += "\n"; continue; }
    if (c === "/" && text[i + 1] === "*") { i += 2; while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++; i++; continue; }
    out += c;
  }
  try { return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1")); } catch { return null; }
}
const record = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const strings = (v) => Object.fromEntries(Object.entries(record(v)).filter(([, x]) => typeof x === "string"));
// One entry of an mcpServers block (Claude, Cursor, VS Code, Codex-like shapes); null when it is not one Herdr can add.
function entryOf(name, e, windows) {
  e = record(e);
  const type = String(e.type ?? e.transport ?? "").toLowerCase();
  if (type === "sse") return null;
  const url = e.url ?? e.httpUrl;
  if (typeof url === "string" && url) {
    if (urlProblem(url)) return null;
    const headers = strings(e.headers ?? e.http_headers);
    return { name: name || nameFrom(url), url, ...(Object.keys(headers).length ? { headers } : {}) };
  }
  if (typeof e.command === "string" && e.command) {
    const args = Array.isArray(e.args) ? e.args.map(String) : [];
    const env = strings(e.env);
    return { name: name || nameFrom([e.command, ...args].join(" ")), command: e.command, args, ...(Object.keys(env).length ? { env } : {}) };
  }
  return null;
}
function fromJson(text, windows) {
  const raw = jsonc(text.startsWith('"') ? `{${text}}` : text);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const block = raw.mcpServers ?? raw.servers;
  if (block !== undefined) {
    if (typeof block !== "object" || block === null || Array.isArray(block)) return null;
    return Object.entries(block).flatMap(([n, e]) => { const s = entryOf(n, e, windows); return s ? [s] : []; });
  }
  const one = entryOf("", raw, windows);
  if (one) return [one];
  return Object.entries(raw).flatMap(([n, e]) => { const s = entryOf(n, e, windows); return s ? [s] : []; });
}

// `claude mcp add ...`, `claude mcp add-json ...` or `codex mcp add ...` as tokens.
function fromAddCommand(tokens, windows) {
  const [cli, mcp, verb] = tokens;
  if (!["claude", "codex"].includes(cli) || mcp !== "mcp" || !["add", "add-json"].includes(verb)) return undefined;
  const bad = new Error("Check the mcp add command: a name and a URL or command.");
  if (verb === "add-json") {
    const name = tokens[3], json = tokens[4];
    const entry = name && json ? entryOf(name, jsonc(json), windows) : null;
    if (!entry) throw bad;
    return entry;
  }
  const flags = { env: {}, headers: {}, transport: "" };
  const words = [];
  let i = 3;
  for (; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "--") { i++; break; }
    if (t === "--transport" || t === "-t") flags.transport = tokens[++i] ?? "";
    else if (t === "--scope" || t === "-s") i++;
    else if (t === "--env" || t === "-e") { const [k, ...v] = (tokens[++i] ?? "").split("="); if (k) flags.env[k] = v.join("="); }
    else if (t === "--header" || t === "-H") { const h = tokens[++i] ?? "", at = h.indexOf(":"); if (at > 0) flags.headers[h.slice(0, at).trim()] = h.slice(at + 1).trim(); }
    else if (t.startsWith("--bearer-token-env-var") || t.startsWith("--client-id") || t.startsWith("--client-secret") || t.startsWith("--callback-port")) throw new Error("Herdr can't add this server as written: it uses SSE, its own OAuth client, or a value read from the environment.");
    else if (t.startsWith("-") && !words.length) continue;
    else words.push(t);
  }
  const rest = tokens.slice(i);
  const name = words[0];
  if (flags.transport === "sse") throw new Error("Herdr can't add this server as written: it uses SSE, its own OAuth client, or a value read from the environment.");
  if (!name) throw bad;
  const target = words[1];
  if (!rest.length && target && /^https?:\/\//i.test(target)) {
    if (urlProblem(target)) throw bad;
    return { name, url: target, ...(Object.keys(flags.headers).length ? { headers: flags.headers } : {}) };
  }
  const [command, ...args] = rest.length ? rest : words.slice(1);
  if (!command) throw bad;
  return { name, command, args, ...(Object.keys(flags.env).length ? { env: flags.env } : {}) };
}

/**
 * The servers a paste names: a URL, a start command, an mcpServers block (or one entry), or `mcp add`
 * lines. Later servers with a name already used replace the earlier. Throws in Orca's words when it names none.
 */
export function parseServers(source, windows = false) {
  const text = String(source).trim();
  let servers;
  if (text.startsWith("{") || /^"[^"\\]*"\s*:/.test(text)) {
    const read = fromJson(text, windows);
    if (read === null) throw new Error("Check the pasted JSON: it doesn't parse.");
    servers = read;
  } else {
    servers = text.replace(/\\\r?\n/g, "").split(/\r?\n/).map((l) => l.trim().replace(/^\$\s+/, "")).filter((l) => l && !l.startsWith("#")).map((line) => {
      const tokens = tokenize(line, windows);
      const add = tokens ? fromAddCommand(tokens, windows) : undefined;
      if (add !== undefined) {
        if (expands(line)) throw new Error("Put the values themselves in the mcp add command: Herdr can't fill in $VARIABLES or other shell expressions.");
        return add;
      }
      return parseOne(line, windows);
    });
  }
  const byName = new Map();
  for (const s of servers) byName.set(s.name, s);
  if (!byName.size) throw new Error("Herdr found no server it can add. SSE servers, servers with their own OAuth client or tool filters, and values read from the environment (${VAR}) aren't supported.");
  return [...byName.values()];
}

// What every transcript reader shares: the owner's side of a conversation (fromOwner), what a tool
// call is (its category, verbs, target, file, command, diff, task list), the usage-limit line, and
// images written out of a transcript so `image()` can draw them.
//
// A reader turns an agent's own session file into the chat's items (store.js `transcript` names
// every kind). Tool calls are paired with their results here, so a step carries its output.

import { appHome, readTextFile, writeTextFile } from "herdr";
import { exec } from "../win.js";
import { KICKOFF } from "../bot.js";

/** The block that rides on a message (store.js `addRider`): never shown. */
export const CONTEXT = /^<herdr_context>\n([\s\S]*?)\n<\/herdr_context>\n?/;

export const base = (p) => String(p ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop();
export const clip = (s, n) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
/** A value that may be JSON text (Codex sends tool arguments as a string). */
export const parsed = (v) => { if (typeof v !== "string") return v; try { return JSON.parse(v); } catch { return v; } };

// ---- tool calls (Orca shared/native-chat/tools/native-chat-tool-icon.ts, -tool-line-label.ts) ----

const COMMANDS = new Set(["bash", "shell", "powershell", "terminal", "execute", "run_command", "run_commands", "run_shell_command", "shell_command", "exec_command", "run_terminal_cmd", "run_terminal_command", "local_shell", "exec", "python", "bashexecution"]);
const EDITS = new Set(["edit", "multiedit", "write", "notebookedit", "apply_patch", "patch", "str_replace", "str_replace_editor", "create_file", "write_file", "edit_file", "replace", "diff", "multi_edit"]);
const CATEGORY = new Map([["read", "read"], ["view", "read"], ["read_file", "read"], ["view_image", "read"], ["grep", "search"], ["glob", "search"], ["search", "search"], ["find", "search"], ["codebase_search", "search"],
  ["ls", "listFiles"], ["list", "listFiles"], ["list_dir", "listFiles"], ["list_files", "listFiles"], ["webfetch", "webSearch"], ["websearch", "webSearch"], ["web_search", "webSearch"], ["web search", "webSearch"], ["fetch", "webSearch"],
  ["task", "subAgentActivity"], ["agent", "subAgentActivity"], ["subagent", "subAgentActivity"], ["spawn_agent", "subAgentActivity"], ["todowrite", "todoList"], ["update_plan", "todoList"], ["todo", "todoList"], ["todo_write", "todoList"]]);

/** read | search | listFiles | unknown (a command) | fileChange | webSearch | mcpToolCall | subAgentActivity | todoList | other. */
export function categoryOf(name) {
  const n = String(name ?? "").trim().toLowerCase();
  if (n.startsWith("mcp__")) return "mcpToolCall";
  if (COMMANDS.has(n)) return "unknown";
  if (EDITS.has(n)) return "fileChange";
  return CATEGORY.get(n) ?? "other";
}
/** Each category's Lucide icon (Orca NATIVE_CHAT_TOOL_ICON_NAMES). */
export const ICONS = { read: "eye", search: "search", listFiles: "folder", unknown: "square-terminal", fileChange: "pencil", webSearch: "globe", mcpToolCall: "plug", subAgentActivity: "bot", todoList: "list-checks", other: "wrench" };

/** A command's text from a tool's input (string, `command`/`cmd`, or an argv), without a login-shell wrapper. */
export function commandOf(input) {
  const i = parsed(input);
  let c = typeof i === "string" ? i : i?.command ?? i?.cmd ?? i?.code ?? null;
  if (Array.isArray(c)) c = c.length >= 3 && /^(ba|z)?sh$|powershell|pwsh/.test(base(c[0])) && /^-l?c$|^-Command$/i.test(c[1]) ? c.slice(2).join(" ") : c.join(" ");
  if (typeof c !== "string" || !c.trim()) return null;
  const wrapped = /^(?:\/bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/.exec(c.trim());
  return wrapped ? wrapped[2] : c;
}
/** The file a tool reads or changes, if it names one. */
export function fileOf(name, input) {
  const i = parsed(input);
  if (i && typeof i === "object") { const p = i.file_path ?? i.filePath ?? i.notebook_path ?? i.path ?? i.file ?? i.target_file; if (typeof p === "string" && p.trim()) return p; }
  const patch = typeof i === "string" ? i : i?.input ?? i?.patch;
  const hit = typeof patch === "string" ? /\*\*\* (?:Update|Add|Delete) File: (.+)/.exec(patch) : null;
  return hit ? hit[1].trim() : null;
}
const PRIMARY = ["query", "pattern", "directory", "command", "cmd", "url", "description", "prompt"];
/** What a tool line names after its verb: the file's name, the command, the search, else its first telling argument. */
export function targetOf(name, input, category) {
  const i = parsed(input), file = fileOf(name, i);
  if (category === "unknown") return clip(commandOf(i) ?? "", 140);
  if (category === "subAgentActivity") return clip(i?.description ?? i?.message ?? i?.prompt ?? "", 120);
  if (category === "webSearch" && i?.url) return String(i.url).replace(/^[a-z][a-z\d+.-]*:\/\//i, "");
  if (file && (category === "read" || category === "fileChange")) return base(file);
  if (i && typeof i === "object") for (const k of PRIMARY) if (typeof i[k] === "string" && i[k].trim()) return clip(i[k], 140);
  if (typeof i === "string") return clip(i, 140);
  if (file) return base(file);
  return "";
}
// Orca NATIVE_CHAT_TOOL_ROW_VERB_COPY: [running, done, failed].
const VERBS = { read: ["Reading", "Read", "Tried to read"], fileChange: ["Editing", "Edited", "Tried to edit"], search: ["Searching", "Searched", "Tried to search"],
  listFiles: ["Listing", "Listed", "Tried to list"], unknown: ["Running", "Ran", "Ran"], subAgentActivity: ["Subagent", "Subagent", "Subagent"], todoList: ["Updating the plan", "Updated the plan", "Tried to update the plan"] };
/** The verb a tool line starts with, by its state: running (no result yet), done, or failed. */
export function verbOf(name, input, category, state) {
  const k = state === "running" ? 0 : state === "failed" ? 2 : 1;
  if (category === "webSearch") return String(name).toLowerCase() === "webfetch" ? ["Fetching", "Fetched", "Tried to fetch"][k] : ["Searching the web", "Searched the web", "Tried to search the web"][k];
  if (category === "fileChange" && String(name).toLowerCase() === "write" && k === 1) return "Wrote";
  return VERBS[category]?.[k] ?? null;
}
/** The tool's own name as a person reads it: `mcp__github__get_issue` is "github · get issue". */
export const toolName = (name) => { const n = String(name ?? "Tool"); const m = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(n); return m ? `${m[1]} · ${m[2].replace(/_/g, " ")}` : n; };

/** One line for a step, as the mod always worded it (callers that only want a sentence read `text`). */
export function stepText(name, input) {
  const category = categoryOf(name), verb = verbOf(name, input, category, "done"), target = targetOf(name, input, category);
  if (category === "subAgentActivity") return `Started a helper: ${target}`;
  return verb ? `${verb} ${target}`.trim() : toolName(name);
}

// ---- diffs (Orca native-chat-diff.ts, native-chat-edit-lcs.ts) ----

// A line diff of two texts: [{ sign: " " | "-" | "+", text }], by longest common subsequence when small enough.
function lineDiff(a, b) {
  const x = String(a ?? "").split("\n"), y = String(b ?? "").split("\n");
  if (x.length * y.length > 250000) return [...x.map((text) => ({ sign: "-", text })), ...y.map((text) => ({ sign: "+", text }))];
  const n = x.length, m = y.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ sign: " ", text: x[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ sign: "-", text: x[i++] });
    else out.push({ sign: "+", text: y[j++] });
  }
  while (i < n) out.push({ sign: "-", text: x[i++] });
  while (j < m) out.push({ sign: "+", text: y[j++] });
  return out;
}
// A unified patch's hunks (apply_patch, a git diff) as lines.
function patchLines(text) {
  const out = [];
  for (const raw of String(text ?? "").split("\n")) {
    if (/^(\*\*\*|diff --git|index |@@|---|\+\+\+)/.test(raw)) continue;
    if (raw.startsWith("+")) out.push({ sign: "+", text: raw.slice(1) });
    else if (raw.startsWith("-")) out.push({ sign: "-", text: raw.slice(1) });
    else if (raw.startsWith(" ")) out.push({ sign: " ", text: raw.slice(1) });
  }
  return out;
}
/** What an edit changed, from its input: { file, lines, added, removed, created }, or null for a tool that edits nothing. */
export function diffOf(name, input) {
  const i = parsed(input), n = String(name ?? "").toLowerCase(), file = fileOf(name, i);
  let lines = null, created = false;
  if (n === "write" || n === "create_file" || n === "write_file") { lines = String(i?.content ?? i?.contents ?? "").split("\n").map((text) => ({ sign: "+", text })); created = true; }
  else if (n === "edit" || n === "str_replace" || n === "replace" || n === "edit_file" || n === "str_replace_editor") lines = lineDiff(i?.old_string ?? i?.oldString ?? i?.old_str ?? "", i?.new_string ?? i?.newString ?? i?.new_str ?? "");
  else if (n === "multiedit" || n === "multi_edit") lines = (i?.edits ?? []).flatMap((e, k) => [...(k ? [{ sign: "@", text: "" }] : []), ...lineDiff(e.old_string ?? "", e.new_string ?? "")]);
  else if (n === "apply_patch" || n === "patch") lines = patchLines(typeof i === "string" ? i : i?.input ?? i?.patch ?? "");
  if (!lines) return null;
  // Only the changed lines and three around each, as a diff view shows them.
  const keep = new Set();
  lines.forEach((l, k) => { if (l.sign === "+" || l.sign === "-") for (let d = -3; d <= 3; d++) keep.add(k + d); });
  const shown = [];
  lines.forEach((l, k) => { if (keep.has(k)) shown.push(l); else if (shown.length && shown[shown.length - 1].sign !== "@") shown.push({ sign: "@", text: "" }); });
  while (shown.length && shown[shown.length - 1].sign === "@") shown.pop();
  return { file, lines: shown, added: lines.filter((l) => l.sign === "+").length, removed: lines.filter((l) => l.sign === "-").length, created };
}

/** A plan's tasks from TodoWrite / update_plan: [{ text, status: "pending" | "in_progress" | "completed" }]. */
export function tasksOf(name, input) {
  const i = parsed(input);
  const list = Array.isArray(i?.todos) ? i.todos : Array.isArray(i?.plan) ? i.plan : null;
  if (!list) return null;
  return list.map((t) => ({ text: String(t.content ?? t.step ?? t.text ?? t.title ?? ""), status: ["completed", "in_progress"].includes(t.status) ? t.status : t.status === "done" ? "completed" : "pending" })).filter((t) => t.text);
}

/** A command's exit code from its output, when the output says it. */
export function exitOf(output, meta) {
  if (Number.isInteger(meta?.exit_code)) return meta.exit_code;
  const m = /(?:^|\n)\s*(?:Exit code|Process exited with code|exit code)[:\s]+(-?\d+)/i.exec(String(output ?? ""));
  return m ? Number(m[1]) : null;
}

/**
 * A step: a tool call, with its result once it has one.
 * { id, kind: "step", text, name, input, category, file, command, output, error, exit, done, callId, diff, tasks, images, at, uuid }
 */
export function makeStep(id, name, input, at, more = {}) {
  const i = parsed(input), category = categoryOf(name);
  return { id, kind: "step", text: stepText(name, i), name: String(name ?? "tool"), input: i, category, file: fileOf(name, i), command: category === "unknown" ? commandOf(i) : null,
    output: null, error: false, exit: null, done: false, diff: category === "fileChange" ? diffOf(name, i) : null, tasks: category === "todoList" ? tasksOf(name, i) : null, images: [], at, ...more };
}
/** Pairs a result with its call: by call id, else the latest call still waiting. */
export function settle(steps, callId, output, error, more = {}) {
  let s = callId ? steps.get(callId) : null;
  if (!s) for (const x of [...steps.values()].reverse()) if (!x.done) { s = x; break; }
  if (!s) return null;
  s.output = String(output ?? ""); s.error = Boolean(error); s.done = true;
  s.exit = exitOf(s.output, more.meta);
  if (s.exit != null && s.exit !== 0) s.error = true;
  if (more.images?.length) s.images.push(...more.images);
  if (more.sub) s.sub = more.sub;
  return s;
}

// ---- images out of a transcript ----

const written = new Set();
const hashOf = (s) => { let h = 2166136261; const step = Math.max(1, Math.floor(s.length / 4096)); for (let k = 0; k < s.length; k += step) { h ^= s.charCodeAt(k); h = Math.imul(h, 16777619) >>> 0; } return `${h.toString(16)}-${s.length.toString(36)}`; };
/**
 * Writes a base64 image (from a session file) under the app's folder and returns the path `image()` takes,
 * or null. Files are kept in `bot-chat-images/` (outside mods/, so saving them reloads nothing).
 */
export async function saveImage(data, media = "image/png") {
  const b64 = String(data ?? "").replace(/^data:[^;]+;base64,/, "");
  if (!b64 || b64.length > 30 * 1024 * 1024) return null;
  const ext = /jpe?g/.test(media) ? "jpg" : /webp/.test(media) ? "webp" : /gif/.test(media) ? "gif" : "png";
  const rel = `bot-chat-images/${hashOf(b64)}.${ext}`, abs = `${appHome()}/${rel}`;
  if (written.has(rel)) return rel;
  try {
    if ((await exec("test", ["-s", abs])).code !== 0) {
      await exec("mkdir", ["-p", `${appHome()}/bot-chat-images`]);
      const tmp = `${abs}.b64`;
      await writeTextFile(tmp, b64, await readTextFile(tmp));
      const r = await exec("sh", ["-c", 'base64 -d "$1" > "$2" && rm -f "$1"', "sh", tmp, abs]);
      if (r.code !== 0) return null;
    }
    written.add(rel);
    return rel;
  } catch { return null; }
}
/** A local image file as `image()` takes it: copied under the app's folder (absolute paths may not draw). */
export async function localImage(path) {
  const p = String(path ?? "").trim();
  if (!p || !/\.(png|jpe?g|gif|webp)$/i.test(p)) return null;
  const rel = `bot-chat-images/f-${hashOf(p)}.${p.split(".").pop().toLowerCase()}`;
  if (written.has(rel)) return rel;
  try {
    await exec("mkdir", ["-p", `${appHome()}/bot-chat-images`]);
    if ((await exec("cp", ["-f", "--", p, `${appHome()}/${rel}`])).code !== 0) return null;
    written.add(rel);
    return rel;
  } catch { return null; }
}

// ---- the owner's side ----

// What a message from the owner's side is: their words, a schedule firing, an answer on an
// item, a worker reporting, another bot writing.
/**
 * `images`: pictures sent with it ({ path } for `image()`, `file` for the original), `files`:
 * attachments named in it. In the text, `[Image: <path>]` / `[Image #N: <path>]` lines are pictures
 * and `[Pasted text: <path>]` / `[Pasted text #N: <path>]` lines are long pastes kept in a file
 * (what the composer sends); they leave the bubble's words and show as attachments.
 */
export function fromOwner(id, raw, at, extra = {}) {
  // A long message typed into Claude Code arrives as pasted content; one from another terminal, in an <hc> tag.
  let text = String(raw ?? "").replace(/^\s*<hc[^>]*>([\s\S]*)<\/hc>\s*$/, "$1")
    .replace(/^\s*<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">\s*$/, "$2").trim()
    .replace(/^\[Herdr time: [^\]]*\]\s*/, "");
  // What rode along (store.js `addRider`) is not the message; its marks become a caption.
  const rode = CONTEXT.exec(text);
  const marks = rode ? [...rode[1].matchAll(/^\[Herdr mark: ([^\]]*)\]$/gm)].map((m) => m[1]) : [];
  if (rode) text = text.slice(rode[0].length).trim();
  if (!text && !(extra.images ?? []).length) return null;
  if (text.startsWith("<") || /^# AGENTS\.md instructions for /.test(text) || /^Caveat: The messages below/.test(text)) return null; // tool results, command output, an agent's own context
  const items = text.match(/^\[Herdr items: (\w+) ([\d,]+)(?: to ([\w ]+))?\]\s*([\s\S]*)$/);
  if (items) return { id, kind: "owner-items", verb: items[1], ns: items[2].split(",").map(Number), to: items[3] ?? "", at };
  const result = text.match(/^\[Herdr result: ([^\]]*)\]\s*([\s\S]*)$/);
  if (result) return { id, kind: "sched", text: result[1], body: result[2], result: true, at };
  if (text.startsWith("[Herdr group ")) return { id, kind: "note", text: "Asked in a group", at };
  if (text.startsWith("[Herdr limit]")) return { id, kind: "note", text: "Continued after its usage limit reset", at };
  if (text.startsWith("[Herdr handed over]")) return { id, kind: "note", text: `Handed over: ${clip(text.replace(/^\[Herdr handed over\]\s*/, "").split("\n")[0], 80)}`, at };
  const forked = /^\[Herdr forked from ([^\]]*)\]/.exec(text);
  if (forked) return { id, kind: "notice", tone: "fork", text: `Forked from ${forked[1]}`, at };
  const sched = text.match(/^\[Herdr schedule: ([^\]]*)\]\s*([\s\S]*)$/);
  const answer = text.match(/^\[Herdr item #(\d+) (answered|comment)\]\s*([\s\S]*)$/);
  const mail = text.match(/^\[Herdr from ([^\]·]*?)(?: · (\w+))?\]\s*([\s\S]*)$/);
  const worker = text.match(/^\[Herdr worker #(\d+) (\w+)\]\s*([\s\S]*)$/);
  if (sched) return { id, kind: "sched", text: sched[1], body: sched[2], at };
  if (answer) return { id, kind: "user", text: answer[3].split("\n\n")[0], tag: `#${answer[1]}`, at, ...extra }; // the owner's words, without what Herdr adds for the bot
  if (worker) return { id, kind: "worker", n: Number(worker[1]), type: worker[2], text: worker[3], at };
  if (mail) return { id, kind: "mail", from: mail[1].trim(), type: mail[2] ?? "", text: mail[3].replace(/\n\n\(The final message of this turn is mailed back[^)]*\)\s*$/, ""), at };
  if (text.startsWith(KICKOFF)) return { id, kind: "note", text: "Bot created", at };
  if (text.startsWith("[Request interrupted")) return { id, kind: "note", text: "Interrupted", at, stop: true };
  // Pictures and long pastes named in the message.
  const images = [...(extra.images ?? [])], files = [];
  text = text.replace(/^\[Image(?: #\d+)?: ([^\]\n]+)\]\s*$/gm, (_m, p) => { images.push({ file: p.trim(), path: null }); return ""; })
    .replace(/^\[Pasted text(?: #\d+)?: ([^\]\n]+)\]\s*$/gm, (_m, p) => { files.push({ kind: "paste", file: p.trim(), name: "Pasted text" }); return ""; })
    .replace(/\[Image #\d+\]/g, "").trim();
  return { id, kind: "user", text, at, marks, images, files, uuid: extra.uuid };
}

/** Pictures a message names by file: copied where `image()` can draw them. */
export async function resolveImages(items) {
  for (const i of items) for (const im of i.images ?? []) if (!im.path && im.file) im.path = await localImage(im.file);
  return items;
}

// What a write to an item's file did, from the words written: "added" | "asked" | "done" | "canceled" | "commented" | "linked" | "updated".
export function itemVerb(name, input) {
  const wrote = name === "Write" ? String(input?.content ?? "") : name === "Edit" ? String(input?.new_string ?? "") : (input?.edits ?? []).map((e) => e.new_string).join("\n");
  const status = /"status"\s*:\s*"([a-z_-]+)"/.exec(wrote)?.[1]?.replace("-", "_");
  if (name === "Write") return status === "needs_you" ? "added-asked" : "added";
  if (status === "done" || status === "canceled") return status;
  if (status === "needs_you") return "asked";
  if (/"by"\s*:\s*"bot"/.test(wrote)) return "commented";
  if (/"links"\s*:/.test(wrote) && !/"status"/.test(wrote)) return "linked";
  return status ? `moved:${status}` : "updated";
}
/** A write to items/<n>.json is the bot changing its task board: a note, not a step. */
export function itemNote(id, name, input, at) {
  const hit = String(input?.file_path ?? input?.filePath ?? input?.path ?? "").replace(/\\/g, "/").match(/\/items\/(\d+)\.json$/);
  if (!hit || !["Write", "Edit", "MultiEdit", "write", "edit"].includes(name)) return null;
  const n = String(name)[0].toUpperCase() + String(name).slice(1);
  return { id, kind: "item", n: Number(hit[1]), verb: itemVerb(n, input), text: n === "Write" ? "Added" : "Updated", at };
}

/**
 * Claude Code's own line when a plan's usage limit stops a turn, as Orca reads it:
 * { reset: ms | null, window: "session" | "weekly" | "" }, or null for any other text.
 */
export function limitOf(text) {
  const t = String(text ?? "").trim();
  const old = /^Claude AI usage limit reached\|(\d{9,11})\s*$/.exec(t);
  if (old) return { reset: Number(old[1]) * 1000, window: "" };
  const hit = /^You(?:'|’)ve hit your ((?:[\w-]+ )*)limit\b/.exec(t);
  const pooled = /all available accounts have exhausted a shared session or weekly usage limit/i.test(t);
  const codex = /^(?:■\s*)?You've hit your usage limit|usage limit reached|rate limit exceeded.*try again/i.test(t) && t.length < 400;
  if (!hit && !pooled && !codex) return null;
  const window = /week/i.test(hit?.[1] ?? t) ? "weekly" : /session|5-hour/i.test(hit?.[1] ?? "") ? "session" : "";
  const iso = /earliest reset at (\S+)/.exec(t);
  if (iso && Number.isFinite(Date.parse(iso[1]))) return { reset: Date.parse(iso[1]), window };
  const at = /(?:resets|try again at) (?:(\w{3}) (\d{1,2}),? (?:(\d{4}),? )?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(t);
  if (!at) return { reset: null, window };
  const d = new Date();
  if (at[1]) { const m = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(at[1].toLowerCase()); if (m >= 0) d.setMonth(m, Number(at[2])); if (at[3]) d.setFullYear(Number(at[3])); }
  d.setHours((Number(at[4]) % 12) + (at[6].toLowerCase() === "pm" ? 12 : 0), Number(at[5] ?? 0), 0, 0);
  if (!at[1] && d.getTime() < Date.now() - 60000) d.setDate(d.getDate() + 1); // "resets 3am", said in the evening
  return { reset: d.getTime(), window };
}

/** An assistant's words as items: its text, or the usage-limit card when that is what it said. */
export function saidItems(id, text, at, quietFn, more = {}) {
  const said = quietFn(String(text ?? ""));
  if (!said.text.trim() || said.text.trim() === "No response requested.") return [];
  const limit = limitOf(said.text);
  if (limit) return [{ id, kind: "limit", text: said.text.split("|")[0].trim(), reset: limit.reset, window: limit.window, at, ...more }];
  return [{ id, kind: "text", text: said.text, at, ...more }];
}

/** Tokens in the context a usage record measured (input, cache read and cache write). */
export const contextTokens = (u) => (u ? (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) : 0);

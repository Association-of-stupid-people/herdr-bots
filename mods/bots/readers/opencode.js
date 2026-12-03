// OpenCode's conversation, from `opencode session export <id>` (OpenCode 2 and ZCode are read the same
// way through their own program, as Orca maps them to OpenCode in
// shared/native-chat/native-chat-agent-support.ts). Parts are read as Orca's
// transcript-opencode-part-blocks.ts does: text (not synthetic), reasoning, tool calls with their
// state (input, output, error), file parts that are pictures, and a message's error.

import { exec } from "../win.js";
import { quiet } from "../bot.js";
import { fromOwner, makeStep, saidItems, saveImage, localImage } from "./common.js";

const usageOf = (t) => (t ? { input: t.input ?? 0, cacheRead: t.cache?.read ?? 0, cacheWrite: t.cache?.write ?? 0, output: t.output ?? 0 } : null);

/** Items from an export's JSON (both the { info, parts } shape and the older flat one). */
export async function parseOpencode(data) {
  const items = [];
  for (const m of data?.messages ?? []) {
    const info = m.info ?? m, role = info.role ?? m.type, id = info.id ?? m.id;
    const parts = Array.isArray(m.parts) ? m.parts : typeof m.content === "string" ? [{ type: "text", text: m.content }] : Array.isArray(m.content) ? m.content : [];
    const created = info.time?.created ?? 0, at = info.time?.completed ?? created;
    if (role === "user") {
      const texts = [], images = [];
      for (const p of parts) {
        if (p.type === "text" && !p.synthetic) texts.push(p.text);
        else if (p.type === "file" && String(p.mime ?? "").startsWith("image/")) {
          const url = String(p.url ?? "");
          const path = url.startsWith("data:") ? await saveImage(url, p.mime) : await localImage(url.replace(/^file:\/\//, ""));
          if (path) images.push({ path });
        }
      }
      const item = fromOwner(id, texts.length ? texts.join("\n") : m.text, created, { images });
      if (item) items.push(item);
      continue;
    }
    if (role !== "assistant") continue;
    let last = null;
    parts.forEach((p, n) => {
      const pid = `${id}-${n}`;
      if (p.type === "text" && !p.synthetic) for (const x of saidItems(pid, p.text, at, quiet)) items.push(last = x);
      else if (p.type === "reasoning" && String(p.text ?? "").trim()) items.push(last = { id: pid, kind: "thinking", text: p.text, at, took: p.time?.end && p.time?.start ? p.time.end - p.time.start : 0 });
      else if (p.type === "tool") {
        const st = p.state ?? {};
        const s = makeStep(pid, p.tool ?? p.name ?? "tool", st.input ?? p.input ?? {}, st.time?.start ?? at, { callId: p.callID ?? p.id });
        if (st.status === "completed" || st.status === "error" || typeof st.output === "string") {
          s.done = true; s.output = typeof st.output === "string" ? st.output : typeof st.error === "string" ? st.error : st.error ? JSON.stringify(st.error) : "";
          s.error = st.status === "error";
          const exit = st.metadata?.exit ?? st.metadata?.exitCode;
          if (Number.isInteger(exit)) { s.exit = exit; if (exit !== 0) s.error = true; }
          s.doneAt = st.time?.end ?? at;
        }
        items.push(last = s);
      }
    });
    const u = usageOf(info.tokens);
    if (last && u) { last.usage = u; last.model = info.modelID ?? null; }
    if (info.error) items.push({ id: `${id}-error`, kind: "error", text: String(info.error.data?.message ?? info.error.message ?? info.error.name ?? "The provider returned an error."), at });
    else if (m.error?.message) items.push({ id: `${id}-error`, kind: "error", text: m.error.message, at });
  }
  return items;
}

/** A session's conversation through its program (`opencode`, `opencode2`, `zcode`); [] before it exists. */
export async function readOpencode(bin, cwd, session) {
  if (!String(session ?? "").startsWith("ses_")) return [];
  const r = await exec(bin, ["session", "export", session], { cwd });
  const from = r.stdout.indexOf("{");
  if (r.code !== 0 || from < 0) return []; // no session yet
  try { return await parseOpencode(JSON.parse(r.stdout.slice(from))); } catch { return []; }
}

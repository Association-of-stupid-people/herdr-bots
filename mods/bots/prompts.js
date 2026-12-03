// What an agent asks in its terminal, read off its screen, and answering it with keys.
//
// Orca reads its prompts from its own sessions; the mod has only the agent's screen (`hc read`)
// and its keys (`hc keys`). A prompt is an approval (run this? edit that?) or a question with
// numbered answers; Orca's per-agent rules apply (shared/native-chat/native-chat-agent-support.ts):
// OpenCode accepts with Enter and the others with "1"; Claude Code, Codex and OpenCode take their
// answers as key steps; oh-my-pi's selector can only be answered in its terminal.
//
// What the owner answered is kept for the chat's transcript (Orca's "Answered" receipt):
// `${stateDir(b)}/answered.jsonl`, one line per answer:
//   { id, at, chat, who, title, answer, kind: "approval" | "question" }

import { exec } from "./win.js";
import { readTextFile } from "herdr";
import { put, stateDir, screenAt } from "./store.js";

const NUMBERED = /^\s*(?:[❯›>▶●]\s*)?(\d{1,2})[.)]\s+(.+?)\s*$/;
const RULE = /^\s*[╭╰┌└]?[─━═╌-]{8,}[╮╯┐┘]?\s*$/;
const clean = (l) => l.replace(/^\s*[│┃|]\s?/, "").replace(/\s*[│┃|]\s*$/, "").replace(/\s+$/, "");

/** What an option does: "once" (allow this time), "always", "decline", or "other". */
function roleOf(label) {
  if (/don.?t ask again|\balways\b|allow all|for (the rest of )?this session|remember/i.test(label)) return "always";
  if (/^(yes|allow|approve|proceed|run|ok)\b/i.test(label) || /allow once/i.test(label)) return "once";
  if (/^(no|deny|reject|decline|cancel)\b/i.test(label)) return "decline";
  return "other";
}

/**
 * A prompt on an agent's screen, or null:
 * { kind: "approval" | "question" | "terminal", title, detail, question, options: [{ n, label, role, keys, recommended }] }.
 * "terminal": something is asked that only its terminal can answer (a selector TUI, or nothing readable).
 */
export function parsePrompt(screen, agent) {
  const lines = String(screen ?? "").split("\n").map(clean).slice(-45);
  // OpenCode's permission bar: Allow once / Allow always / Reject, chosen with arrows and Enter.
  if (agent === "opencode" || agent === "opencode2" || agent === "zcode") {
    const at = lines.findLastIndex((l) => /Allow once/.test(l) && /Reject/.test(l));
    if (at >= 0) {
      const body = lines.slice(Math.max(0, at - 8), at).map((l) => l.trim()).filter((l) => l && !RULE.test(l));
      return { kind: "approval", title: body[0] ?? "Permission required", detail: body.slice(1).join("\n"), question: "", options: [
        { n: 1, label: "Allow once", role: "once", keys: ["enter"] },
        ...(/Allow always/.test(lines[at]) ? [{ n: 2, label: "Allow always", role: "always", keys: ["right", "enter"] }] : []),
        { n: 3, label: "Reject", role: "decline", keys: ["esc"] }] };
    }
  }
  // The last run of numbered answers (description lines may sit between them).
  let end = -1;
  for (let k = lines.length - 1; k >= 0; k--) if (NUMBERED.test(lines[k])) { end = k; break; }
  if (end < 0) return null;
  let start = end;
  for (let k = end - 1; k >= 0 && end - k < 30; k--) {
    if (NUMBERED.test(lines[k])) start = k;
    else if (!lines[k].trim() || RULE.test(lines[k])) break;
    else if (!/^\s{3,}/.test(lines[k])) break;
  }
  const options = [];
  for (const l of lines.slice(start, end + 1)) {
    const m = NUMBERED.exec(l);
    if (m) options.push({ n: Number(m[1]), label: m[2].replace(/\s*\((esc|y|p|n|a|enter)\)\s*$/i, ""), esc: /\(esc\)\s*$/i.test(m[2]), detail: "" });
    else if (options.length) options[options.length - 1].detail += `${options[options.length - 1].detail ? " " : ""}${l.trim()}`;
  }
  if (options.length < 2 || options[0].n !== 1) return null;
  // What is asked: the lines above the answers, up to a rule.
  const body = [];
  for (let k = start - 1; k >= 0 && body.length < 14; k--) { if (RULE.test(lines[k])) break; body.unshift(lines[k].trim()); }
  while (body.length && !body[0]) body.shift();
  const q = body.findLastIndex((l) => /\?\s*$/.test(l));
  const question = q >= 0 ? body[q] : "";
  const rest = body.filter((_, k) => k !== q).filter(Boolean);
  for (const o of options) { o.role = roleOf(o.label); o.recommended = /\(recommended\)/i.test(o.label); o.label = o.label.replace(/\s*\(recommended\)/i, ""); }
  const approval = options.some((o) => o.role === "once") && options.some((o) => o.role === "decline");
  // An approval takes the option's number (Orca's accept key "1"); a question's answer is stepped to where the agent wants steps.
  const step = !approval && (agent === "codex" || agent === "opencode");
  for (const [k, o] of options.entries()) o.keys = o.esc && o.role === "decline" ? ["esc"] : step ? [...Array(k).fill("down"), "enter"] : [String(o.n)];
  if (agent === "omp") return { kind: "terminal", title: question || rest[0] || "Waiting for your answer", detail: rest.join("\n"), question, options };
  return { kind: approval ? "approval" : "question", title: approval ? rest[0] || question || "Permission required" : question || rest[0] || "A question", detail: (approval ? rest.slice(1) : rest.filter((l) => l !== question)).join("\n"), question, options };
}

/** The key that accepts an approval for this agent (Orca nativeChatApprovalAcceptKey): Enter for OpenCode, else "1". */
export const acceptKey = (agent) => (["opencode", "opencode2", "zcode"].includes(agent) ? "enter" : "1");

const keys = async (address, list) => {
  const r = await exec("hc", ["keys", address, ...list]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc keys failed");
};
const pause = (s) => exec("sleep", [String(s)]);

/** Answers a prompt with one of its options. */
export async function choose(address, option) { await keys(address, option.keys); }
/** Picks a prompt's "type something" option, then types the owner's answer into it. */
export async function chooseWithText(address, option, text) {
  await keys(address, option.keys);
  await pause(0.3);
  const r = await exec("hc", ["send", "--force", "--", address, String(text)]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc send failed");
}

/**
 * Answers a structured question card (Claude Code's AskUserQuestion, from the transcript) with key steps:
 * `answers[k]`: { option } (index), { options } (indexes, several allowed), { text } (typed), or null (skipped).
 * Claude Code takes a number per question and offers "Type something" after its options; the last
 * screen asks to submit. Codex and OpenCode step down to the option and press Enter.
 */
export async function answerQuestions(address, agent, questions, answers) {
  const step = agent === "codex" || agent === "opencode";
  for (const [k, q] of questions.entries()) {
    const a = answers[k], n = (q.options ?? []).length;
    if (!a) await keys(address, ["right"]);
    else if (a.text != null) {
      await keys(address, step ? [...Array(n).fill("down"), "enter"] : [String(n + 1)]);
      await pause(0.3);
      const r = await exec("hc", ["send", "--force", "--", address, String(a.text)]);
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc send failed");
    } else if (Array.isArray(a.options)) {
      for (const i of a.options) await keys(address, step ? [...Array(i).fill("down"), "space"] : [String(i + 1)]);
      await keys(address, step ? ["enter"] : ["right"]);
    } else await keys(address, step ? [...Array(a.option).fill("down"), "enter"] : [String(a.option + 1)]);
    await pause(0.35);
  }
  // Claude Code's review step: "Submit answers".
  const screen = await screenAt(address, 30);
  const submit = screen.split("\n").map((l) => NUMBERED.exec(clean(l))).find((m) => m && /submit/i.test(m[2]));
  if (submit) await keys(address, [submit[1]]);
  else if (/Review your answers|Ready to submit/i.test(screen)) await keys(address, ["enter"]);
}

// ---- the receipts ----

const file = (b) => `${stateDir(b)}/answered.jsonl`;
/** The owner's answers kept for a bot, oldest first (the last 200). */
export async function answered(b) {
  const out = [];
  for (const l of ((await readTextFile(file(b))) ?? "").split("\n")) { try { const x = JSON.parse(l); if (x?.id) out.push(x); } catch {} }
  return out.slice(-200);
}
/** Keeps one answer: { chat, who, title, answer, kind }. */
export async function keepAnswer(b, entry) {
  await exec("mkdir", ["-p", stateDir(b)]);
  const had = (await answered(b)).map((x) => JSON.stringify(x));
  await put(file(b), [...had, JSON.stringify({ id: `a${Date.now().toString(36)}`, at: Date.now(), ...entry })].slice(-200).join("\n") + "\n");
}

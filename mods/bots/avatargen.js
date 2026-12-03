// Drawing a bot's picture with an image-making agent the owner already has installed and signed in to
// (Orca: shared/avatar-generation/**, main/avatar-generation/**): codex, grok or Antigravity (agy).
// One short run in an empty temporary folder, outside the bot's chats; the image it saves is read from
// where that agent keeps it. A run cannot be killed from a mod, so Cancel lets it finish and drops its picture.

import { exec } from "./win.js";
import { home, writeTextFile } from "herdr";

/** The agents that can save a generated image without a prompt, in preference order. */
export const IMAGE_AGENTS = ["codex", "grok", "antigravity"];
export const MAX_DESCRIPTION = 500;
const BINARY = { codex: "codex", grok: "grok", antigravity: "agy" };
const LABEL = { codex: "Codex", grok: "Grok", antigravity: "Antigravity" };
export const agentLabel = (agent) => LABEL[agent] ?? agent;

/** One line, with the owner's text as the subject inside fixed instructions (Orca's prompt). */
export function prompt(description) {
  const subject = String(description).replace(/\s+/g, " ").trim();
  return ["Use your image generation tool to create exactly one image, then stop.",
    "It is a profile avatar for an AI assistant in a chat app, shown small and cropped to a circle, so it must read instantly at thumbnail size.",
    `Subject: ${subject}`,
    "Make it a square 1:1 image with the subject centered and filling most of the frame, on a simple uncluttered background that runs to the edges.",
    "Use a stylized character illustration with bold readable shapes and a limited palette, unless the subject names another art style.",
    "Do not draw a circle, badge, border or frame. No text, letters, logos, watermarks or interface elements.",
    "Do not run shell commands or edit files."].join(" ");
}

// Runs a program the way a login shell finds it (npm's shims included, on Windows too).
const sh = (script, args = [], options) => exec("sh", ["-c", script, "sh", ...args], options);

/** `codex features list` prints one `name  stage  enabled` row per feature. */
export const codexCanDraw = (list) => /^image_generation\s+.*\btrue\s*$/m.test(list);

let probed = null;
/** The installed agents that can make images, in preference order: [{ agent, status: "ready" | "signed-out" }]. Empty hides Generate. */
export function probe() {
  probed ??= (async () => {
    const found = [];
    const features = await sh('codex features list').catch(() => ({ code: 1, stdout: "" }));
    if (features.code === 0 && codexCanDraw(features.stdout)) {
      const login = await sh('codex login status').catch(() => ({ code: 1 }));
      found.push({ agent: "codex", status: login.code === 0 ? "ready" : "signed-out" });
    }
    if ((await sh('grok --version').catch(() => ({ code: 1 }))).code === 0) {
      const auth = await sh('[ -n "$XAI_API_KEY" ] || [ -f "${GROK_HOME:-$HOME/.grok}/auth.json" ]').catch(() => ({ code: 1 }));
      found.push({ agent: "grok", status: auth.code === 0 ? "ready" : "signed-out" });
    }
    if ((await sh('agy --version').catch(() => ({ code: 1 }))).code === 0) found.push({ agent: "antigravity", status: "ready" });
    return found;
  })();
  return probed;
}

const USAGE_LIMIT = /usage limit|rate limit|quota|too many requests|\b429\b|credits? (exhausted|remaining)|out of credits/i;
const SIGNED_OUT = /not logged in|not signed in|log ?in again|sign ?in again|please (log|sign) ?in|unauthori[sz]ed|\b401\b|authentication (failed|required)|invalid api key|token (expired|revoked)/i;
/** Why a run that saved no image failed, from everything it printed: "usage-limit" | "signed-out" | "failed". */
export function classify(output) {
  return USAGE_LIMIT.test(output) ? "usage-limit" : SIGNED_OUT.test(output) ? "signed-out" : "failed";
}

function jsonLines(stdout) {
  const out = [];
  for (const line of String(stdout).split("\n")) {
    const s = line.trim();
    if (!s.startsWith("{")) continue;
    try { const v = JSON.parse(s); if (v && typeof v === "object" && !Array.isArray(v)) out.push(v); } catch {}
  }
  return out;
}
/** `codex exec --json` names its thread first; the image tool saves under that thread's id. */
export const codexThread = (stdout) => { const id = jsonLines(stdout).find((r) => r.type === "thread.started" && typeof r.thread_id === "string")?.thread_id; return id && /^[A-Za-z0-9-]+$/.test(id) ? id : null; };
/** Grok's streaming JSON reports the saved image's path in the image tool's completed update. */
export function grokImage(stdout) {
  const calls = new Set(), paths = [];
  for (const r of jsonLines(stdout)) {
    if (r.type === "tool_call" && r.toolName === "image_gen") { calls.add(String(r.toolCallId)); continue; }
    if (r.type !== "tool_call_update" || r.status !== "completed" || !calls.has(String(r.toolCallId)) || !Array.isArray(r.content)) continue;
    for (const e of r.content) { try { const p = JSON.parse(e?.content?.text ?? ""); if (typeof p?.path === "string") paths.push(p.path); } catch {} }
  }
  return paths.at(-1) ?? null;
}
/** agy's stream-json conversation ids. */
export function antigravityIds(stdout) {
  const ids = [], re = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  for (const r of jsonLines(stdout)) for (const v of [r.conversation_id, r.result?.conversation_id]) if (typeof v === "string" && re.test(v) && !ids.includes(v)) ids.push(v);
  return ids;
}
/** The error words of a run: only error events' messages (usage events carry bare numbers like 401 or 429 tokens). */
export function errorText(stdout) {
  return jsonLines(stdout).flatMap((r) => {
    const field = (k) => (typeof r[k] === "string" ? r[k] : typeof r[k]?.message === "string" ? r[k].message : "");
    if (r.type === "error" || r.type === "turn.failed" || r.event === "error") return [`${field("message")} ${field("error")}`];
    const res = r.event === "result" ? r.result : null;
    return res && res.status !== "SUCCESS" ? [`${res.error ?? ""} ${res.response ?? ""}`] : [];
  }).join("\n");
}

const IMAGE = "-iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.webp'";

/**
 * Makes one picture. Resolves { ok: true, file } (an image file the caller reads) or { ok: false, error }
 * with error one of "unavailable" | "signed-out" | "usage-limit" | "no-image" | "timed-out" | "failed".
 */
export async function generate(agent, description) {
  const dir = `${home()}/.herdr/bots-state/.avatar-${Date.now()}`;
  const text = prompt(description);
  try {
    await exec("mkdir", ["-p", dir]);
    await writeTextFile(`${dir}/prompt.txt`, text, null);
    const t0 = { timeout: 250000 };
    let r;
    if (agent === "codex") r = await sh(`codex exec --json --skip-git-repo-check --ephemeral -s read-only -c 'model_reasoning_effort="low"' -C "$1" - < "$1/prompt.txt"`, [dir], t0);
    else if (agent === "grok") r = await sh(`grok --prompt-file "$1/prompt.txt" --permission-mode dontAsk --tools image_gen --allow image_gen --disable-web-search --reasoning-effort low --output-format streaming-json --cwd "$1"`, [dir], t0);
    else r = await sh(`agy -p "Use the image-generator subagent for this and wait for it to finish. Do not copy, move or save the image yourself. $(cat "$1/prompt.txt")" --output-format stream-json --print-timeout 230s`, [dir], t0);
    const out = r.stdout ?? "";
    let file = null;
    if (agent === "codex") {
      const id = codexThread(out);
      if (id) file = (await sh('d="${CODEX_HOME:-$HOME/.codex}/generated_images/$1"; ls -t "$d"/*.png "$d"/*.jpg "$d"/*.jpeg "$d"/*.webp 2>/dev/null | head -n 1', [id])).stdout.trim() || null;
    } else if (agent === "grok") {
      const path = grokImage(out);
      if (path && /\.(png|jpe?g|webp)$/i.test(path)) file = path;
    } else {
      for (const id of antigravityIds(out)) {
        file = (await sh(`d="$HOME/.gemini/antigravity-cli/brain/$1"; ls -t $(find "$d" -maxdepth 1 -type f \\( ${IMAGE} \\) 2>/dev/null) 2>/dev/null | head -n 1`, [id])).stdout.trim() || null;
        if (file) break;
      }
    }
    if (file) {
      // Copied out before the run's own folders are cleaned up.
      await sh(`cp "$1" "$2/image"`, [file, dir]);
      return { ok: true, file: `${dir}/image`, dir };
    }
    const bad = `${errorText(out)}\n${r.stderr ?? ""}`;
    if (r.code !== 0) return { ok: false, error: classify(bad) };
    if (/\bREFUSED\b/.test(out)) return { ok: false, error: "no-image" };
    const why = classify(bad);
    return { ok: false, error: why === "failed" ? "no-image" : why };
  } catch (e) {
    return { ok: false, error: /timed? ?out/i.test(String(e?.message ?? e)) ? "timed-out" : "failed" };
  }
}

/** Removes a run's folder (after its picture was read). */
export const done = (dir) => dir && exec("rm", ["-rf", dir]).catch(() => {});

/** The line under the description field for a failed run, in Orca's words. */
export function failureText(failure, agent) {
  const a = agentLabel(agent);
  switch (failure) {
    case "signed-out": return `${a} isn't signed in. Sign in to it, then try again.`;
    case "usage-limit": return `${a} hit its usage limit. Try again later.`;
    case "no-image": return `${a} didn't make an image. Try rewording your description.`;
    case "timed-out": return `${a} took too long. Try again.`;
    case "unavailable": return "No installed agent can make images.";
    default: return `${a} couldn't make an image. Try again.`;
  }
}

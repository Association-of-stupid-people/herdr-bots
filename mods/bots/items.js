// What Home and an opened item need that is not drawing: an item's activity read as Orca's
// structured events, its links by kind, a pull request's live state, quick replies, held answers
// kept on disk, the header's quiet line and Needs-you folding.
//
//   ${stateDir(b)}/held-answers.json   answers the owner picked for a question the bot asked,
//                                      not sent yet: { "<item n>": { "<question>": "<answer>" } }
//                                      (the file Orca keeps in the browser's storage, bot-item-held-answers.ts).
//   ${stateDir(b)}/hands.json          which bot a space was handed to: { "<space id>": "<bot slug>" }.

import { exec } from "./win.js";
import { home, readTextFile } from "herdr";
import * as S from "./store.js";
import { hhmm } from "./ui.js";

// ---- structured activity (Orca: shared/bots/bot-items, BotItemEventCard.tsx) ----

const STATUS_BY_NAME = Object.fromEntries(Object.entries(S.STATUS_NAMES).map(([k, v]) => [v.toLowerCase(), k]));
const FIELDS = { title: "title", description: "description", "done means": "doneMeans", done_means: "doneMeans" };
const localTime = (s) => { const t = Date.parse(String(s).trim().replace(" ", "T") + (/\d:\d\d$/.test(String(s).trim()) ? ":00" : "")); return Number.isFinite(t) ? t : null; };

/**
 * What one activity entry is: null for a comment (the bot's or the owner's own words), else
 * { kind: "status" | "made" | "edited" | "linked" | "snoozed" | "unsnoozed" | "worker", ... }.
 * An entry may name its kind itself (`kind`, `data`); else the sentences this mod and Orca's bots write are read.
 */
export function eventOf(a) {
  const text = String(a.text ?? "").trim();
  if (a.kind && a.kind !== "comment") return { kind: a.kind, ...(a.data ?? {}) };
  let m;
  if (a.by === "herdr" || a.by === "owner" || a.by === "bot") {
    if (/^Back from snooze early$/i.test(text)) return { kind: "unsnoozed", early: true };
    if ((m = /^Worker (started|finished|stopped|asks|failed): ([\s\S]+)$/.exec(text))) return { kind: "worker", state: m[1], title: m[2] };
  }
  if (a.by === "bot") {
    if (/^(added|created) this item( as needs you)?\.?$/i.test(text)) return { kind: "made", needs: /needs you/i.test(text) };
    if ((m = /^changed (?:the )?(title|description|done means)\.?$/i.exec(text))) return { kind: "edited", fields: [FIELDS[m[1].toLowerCase()]] };
    return null;
  }
  if (a.by !== "owner") return null;
  if (/^marked this done(?::|$)/i.test(text)) return { kind: "status", to: "done", note: text.replace(/^[^:]*:?\s*/, "") };
  if (/^canceled this(?::|$)/i.test(text)) return { kind: "status", to: "canceled", note: text.replace(/^[^:]*:?\s*/, "") };
  if ((m = /^(reopened|moved) this(?: to)?\s*([^:]*)(?::\s*([\s\S]*))?$/i.exec(text))) {
    const to = STATUS_BY_NAME[m[2].trim().toLowerCase()];
    if (to || m[1].toLowerCase() === "reopened") return { kind: "status", to: to ?? "planned", reopened: m[1].toLowerCase() === "reopened", note: m[3] ?? "" };
  }
  if ((m = /^snoozed this until (.+)$/i.exec(text))) return { kind: "snoozed", until: localTime(m[1]) };
  if (/^unsnoozed this$/i.test(text)) return { kind: "unsnoozed", early: false };
  return null;
}

/** An entry's time in ms. */
export const timeOf = (a) => Date.parse(a.at) || 0;

/**
 * The Activity list: comments, events, and (while the item waits) the Waiting-on card in place of the move that put it there.
 * Each: { n, at, entry, event?, wait? }.
 */
export function activityOf(item) {
  const rows = item.activity.map((entry, n) => ({ n, at: timeOf(entry), entry, event: eventOf(entry) }));
  if (item.status === "waiting" && item.waiting_on) {
    let at = -1;
    rows.forEach((r, i) => { if (r.event?.kind === "status" && r.event.to === "waiting") at = i; });
    const card = { n: -1, at: at >= 0 ? rows[at].at : item.mtime, entry: at >= 0 ? rows[at].entry : null, wait: item.waiting_on };
    if (at >= 0) rows[at] = card; else rows.push(card);
  }
  return rows;
}

/** "Yesterday 4:12 PM", "Nov 24, 5:46 PM" or just the time today: the time a card shows. */
export function stamp(ms) {
  if (!ms) return "";
  const d = new Date(ms), n = new Date(), y = new Date(Date.now() - 86400000);
  if (d.toDateString() === n.toDateString()) return hhmm(ms);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${hhmm(ms)}`;
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} ${d.getDate()}${d.getFullYear() === n.getFullYear() ? "" : `, ${d.getFullYear()}`}, ${hhmm(ms)}`;
}

// ---- questions (Orca: bot-item-ask.ts, BotItemQuickReplyRows.tsx) ----

/** An ask's quick replies, the recommended one first and the others in the bot's order: [{ label, detail, recommended }]. */
export function repliesOf(ask) {
  const all = (ask?.options ?? []).map((o, n) => ({ ...o, recommended: ask.recommended === n }));
  return [...all.filter((r) => r.recommended), ...all.filter((r) => !r.recommended)];
}
/** What a pick-several answer says: the checked labels in the bot's order, then anything typed. */
export const picksText = (replies, checked, other) => [...replies.filter((r) => checked.has(r.label)).map((r) => r.label), String(other ?? "").trim()].filter(Boolean).join(", ");
/** A question's first line, as an answered line labels it ("Ship it?: yes" reads badly: its question mark goes). */
export function shortLabel(question, max = 24) {
  const line = String(question).split("\n")[0].replace(/[?:：？\s]+$/u, "");
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
/** The line a comment box's placeholder says: Orca's three. */
export function placeholderFor(ask, botName) {
  return ask ? (ask.options.length ? "Reply or pick an option" : `Reply to ${botName}…`) : "Add a comment…";
}

// ---- held answers, on disk ----

const heldPath = (b) => `${S.stateDir(b)}/held-answers.json`;
/** Every item's held answers: { "<n>": { question: answer } }. */
export async function readHeld(b) { try { return JSON.parse((await readTextFile(heldPath(b))) ?? "{}"); } catch { return {}; } }
/** Writes one item's held answers (none: removes them). */
export async function writeHeld(b, n, held) {
  const all = await readHeld(b);
  if (held && Object.keys(held).length) all[n] = held; else delete all[n];
  await exec("mkdir", ["-p", S.stateDir(b)]);
  await S.put(heldPath(b), JSON.stringify(all) + "\n");
}

// ---- hand-overs ----

const stateRoot = () => `${home()}/.herdr/bots-state`;
/** Which bot each space was handed to: { spaceId: slug }. */
export async function readHands() { try { return JSON.parse((await readTextFile(`${stateRoot()}/hands.json`)) ?? "{}"); } catch { return {}; } }
export async function writeHand(space, slug) {
  const all = await readHands();
  all[space] = slug;
  await exec("mkdir", ["-p", stateRoot()]);
  await S.put(`${stateRoot()}/hands.json`, JSON.stringify(all) + "\n");
}

// ---- links by kind (Orca: bot-item-link-rows.ts, BotItemLinkChips.tsx) ----

const BASE = (s) => String(s).replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop() || String(s);

/**
 * A link on an item as its chip names it: { kind: "pr" | "issue" | "linear" | "slack" | "worker" | "automation" | "chat" | "file" | "web",
 * label, icon, link, n?, w?, a? }. `ctx`: { workers, autos, chats, item } to match worker, automation and chat links.
 */
export function linkOf(link, ctx = {}) {
  const raw = String(link).trim();
  let m = /github\.com\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)/.exec(raw);
  if (m) return { kind: m[2] === "pull" ? "pr" : "issue", label: `${m[2] === "pull" ? "PR" : "Issue"} #${m[3]}`, icon: m[2] === "pull" ? "git-pull-request" : "circle-dot", link: raw, repo: m[1], n: Number(m[3]) };
  if ((m = /linear\.app\/[^/]+\/issue\/([A-Za-z0-9]+-\d+)/.exec(raw))) return { kind: "linear", label: m[1].toUpperCase(), icon: "circle-dot", link: raw };
  if (/\.slack\.com\//.test(raw)) return { kind: "slack", label: "Slack", icon: "slack", link: raw };
  if ((m = /^worker(?:\s*[:#/]\s*|\s+#?)(\d+)$/i.exec(raw)) || (m = /^#worker\s*(\d+)$/i.exec(raw))) {
    const w = (ctx.workers ?? []).find((x) => x.n === Number(m[1]));
    return { kind: "worker", label: w ? `#${w.n} ${w.title}` : `Worker #${m[1]}`, icon: "bot", link: raw, w, n: Number(m[1]) };
  }
  if ((m = /^(?:automation|wait)\s*[:/]\s*(.+)$/i.exec(raw))) {
    const a = (ctx.autos ?? []).find((x) => x.file === m[1] || x.name.toLowerCase() === m[1].trim().toLowerCase());
    return { kind: "automation", label: a?.name ?? m[1].trim(), icon: "hourglass", link: raw, a };
  }
  if ((m = /^chat\s*[:/]\s*(.+)$/i.exec(raw)) || (ctx.chats ?? []).some((c) => c.id === raw)) {
    const id = m ? m[1].trim() : raw, c = (ctx.chats ?? []).find((x) => x.id === id);
    return { kind: "chat", label: c?.title ?? "Chat", icon: id === S.HOME ? "house" : "message-square", link: raw, chat: id };
  }
  if (/^https?:\/\//i.test(raw)) return { kind: "web", label: (/^https?:\/\/([^/?#]+)/i.exec(raw)?.[1] ?? raw).replace(/^www\./, ""), icon: "globe", link: raw };
  return { kind: "file", label: BASE(raw), icon: "file-text", link: raw };
}

/** The "Waits for" automations of an item: the ones that name it (`item`), then ones its links name. */
export function waitsOf(item, autos, chips) {
  const named = chips.filter((c) => c.kind === "automation" && c.a).map((c) => c.a);
  const own = (autos ?? []).filter((a) => a.at != null && a.item === item.n && a.enabled);
  return [...new Set([...own, ...named])];
}

// ---- a pull request's live state, through `gh` ----

const prs = new Map(); // url -> { state: "open" | "draft" | "merged" | "closed" | null, at, busy }
/** What is known of a pull request: { state } or null (not read yet). */
export const prKnown = (url) => prs.get(url) ?? null;
let prNew = false;
/** True once after a pull request's state changed (the view then draws again). */
export const prChanged = () => { const was = prNew; prNew = false; return was; };
/** Looks a pull request up (at most once a minute each). */
export async function readPr(url) {
  const old = prs.get(url);
  if (old && (old.busy || Date.now() - old.at < 60000)) return;
  prs.set(url, { ...(old ?? { state: null }), at: Date.now(), busy: true });
  let state = old?.state ?? null;
  try {
    const r = await exec(await S.resolve("gh"), ["pr", "view", url, "--json", "state,isDraft"], { timeout: 20000 });
    if (r.code === 0) { const d = JSON.parse(r.stdout); state = d.isDraft && d.state === "OPEN" ? "draft" : String(d.state ?? "").toLowerCase() || null; }
  } catch {}
  prs.set(url, { state, at: Date.now(), busy: false });
  if (state !== old?.state) prNew = true;
}
export const PR_WORDS = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };

// ---- the header's quiet line (Orca: botQuietLine in BotPanelHeader.tsx) ----

const dayOf = (ms) => new Date(ms).toDateString();
/** "Idle · next 8:00 PM · Look around" with its short form "Next 8:00 PM", or "Running {name}", "Idle". */
export function quietLine({ running, next }, now = Date.now()) {
  if (running) return { text: `Running ${running}`, short: null };
  if (!next) return { text: "Idle", short: null };
  const time = hhmm(next.at);
  const when = dayOf(next.at) === dayOf(now) ? time : dayOf(next.at) === dayOf(now + 86400000) ? `tomorrow ${time}` : `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(next.at).getDay()]} ${time}`;
  return { text: `Idle · next ${when} · ${next.name}`, short: `Next ${when}` };
}

// ---- Needs you: approvals first and never folded (Orca: needs-you-fold.ts) ----

export const NEEDS_CAP = 5;
/** `rows`: [{ key, approval }]. Returns { ordered, visible: Set of keys, hidden }. `keep`: a key that stays shown. */
export function needsFold(rows, expanded, keep = null) {
  const ordered = [...rows.filter((r) => r.approval), ...rows.filter((r) => !r.approval)];
  const shown = Math.max(NEEDS_CAP, rows.filter((r) => r.approval).length);
  const folds = ordered.length > shown + 0;
  const visible = new Set((folds && !expanded ? ordered.slice(0, shown) : ordered).map((r) => r.key));
  if (keep && ordered.some((r) => r.key === keep)) visible.add(keep);
  return { ordered, visible, hidden: ordered.filter((r) => !visible.has(r.key)).length, folds };
}

// ---- an approval, as the row says it ----

/** What a blocked terminal asks (`v.perms[address]`, a screen's lines or WP1's object): { tool, code }. */
export function approvalOf(perm) {
  if (perm && typeof perm === "object") return { tool: String(perm.tool ?? perm.title ?? "") || null, code: String(perm.detail ?? perm.command ?? "").split("\n")[0] || null };
  const lines = String(perm ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { tool: null, code: null };
  const first = lines[0];
  const tool = /^(Bash|Read|Write|Edit|MultiEdit|Fetch|WebFetch|Glob|Grep|Task|Agent|NotebookEdit|WebSearch)\b/i.exec(first)?.[1] ?? (/^[A-Z][A-Za-z]+( command| file| to)?\b/.exec(first)?.[0].replace(/ (command|file|to)$/, "") ?? null);
  const code = lines.slice(1).find((l) => !/^(Do you want|Allow|Claude)/i.test(l)) ?? null;
  return { tool: tool && tool.length < 24 ? tool : null, code };
}

// ---- workers (Orca: WorkerActivityRow.tsx, BotChatTreeWorkerRow.tsx) ----

/** "12s", "4m 03s", "1h 05m": how long a worker has worked. */
export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

// ---- a running Look around's steps (Orca: BotLookSteps.tsx) ----

/** The latest steps of the look that runs now, read from its own session file: [{ text, at }], oldest first. */
export async function lookSteps(b, since) {
  const r = await exec("sh", ["-c", 'f=$(find "$HOME/.claude/projects" -name "*.jsonl" -mmin -20 2>/dev/null); [ -z "$f" ] && exit 0; m=$(grep -l "Look around: find what is waiting" $f 2>/dev/null); [ -z "$m" ] && exit 0; ls -t $m | head -n 1']);
  const file = r.stdout.trim().split("\n").pop();
  if (!file) return [];
  const session = file.split(/[\\/]/).pop().replace(/\.jsonl$/, "");
  return (await S.claudeTranscript(session, 80)).filter((i) => i.kind === "step" && (!since || i.at >= since - 2000)).slice(-5).map((i) => ({ text: i.text, at: i.at }));
}

// ---- a worker's latest line, for its row ----

/** What a running worker did last: { text, at } from its session (a step, else a few words it said), or null. */
export async function workerNote(w) {
  if (!w.session) return null;
  const last = [...(await S.claudeTranscript(w.session, 20))].reverse().find((i) => i.kind === "step" || i.kind === "text");
  return last ? { text: last.kind === "text" ? String(last.text).replace(/\s+/g, " ").slice(0, 80) : last.text, at: last.at } : null;
}

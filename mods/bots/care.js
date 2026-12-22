// Looking after what a bot leaves behind: items closed too early, waits nothing will end, side
// chats that are finished or quiet, and side-chat turns that failed (Orca: bot-item-close-guard.ts,
// bot-item-waiting-check-back.ts, bot-finished-chat-close.ts, bot-side-chat-failure-alert.ts).
//
// State, outside the bot's home: open-items.json (the status each open item had), waiting.json
// (since when each Waiting item waits), failed-turns.json (the failures already told).

import { exec } from "./win.js";
import { readTextFile, shared } from "herdr";
import { put, update, stateDir, readJsonDir, patchItem, chatsOf, closeChat, statusOf, term, driverOf, sessionFile, transcript, unanswered, isoNow, STATUS_NAMES } from "./store.js";
import { listWorkers, workerLive, prOf } from "./work.js";
import { listAutomations } from "./runs.js";
import { mail } from "./mail.js";

const DAY = 86400000;
const closed = (i) => i.status === "done" || i.status === "canceled";
const json = async (path, empty) => { try { return JSON.parse((await readTextFile(path)) ?? "null") ?? empty; } catch { return empty; } };
// Written only when it changed, and its folder made only the first time.
async function keep(b, path, was, now) {
  if (JSON.stringify(was ?? {}) === JSON.stringify(now)) return;
  if (was == null) await exec("mkdir", ["-p", stateDir(b)]);
  await put(path, JSON.stringify(now));
}

// The one-time waits set for this item: by its `item`, by naming it, or named by what it waits on.
function waitsFor(autos, i) {
  const names = new RegExp(`\\bitems?[ /]#?${i.n}(?!\\d)`, "i"), on = i.waiting_on.toLowerCase();
  return autos.filter((a) => a.at != null && a.enabled && (a.item === i.n || (a.item == null && (names.test(`${a.name} ${a.prompt}`) || (a.name.length > 3 && on.includes(a.name.toLowerCase()))))));
}

// ---- closing an item with work still on it ----

const PR_LINK = /^https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/i;
const isOpen = (pr) => pr?.state === "open" || pr?.state === "draft";

// What still runs for an item, as lines to tell the bot.
async function blockersOf(b, i) {
  const workers = (await listWorkers(b)).filter((w) => w.item === i.n);
  const lines = workers.filter(workerLive).map((w) => `- worker ${w.n} "${w.title}" is ${w.status}`);
  lines.push(...waitsFor(await listAutomations(b), i).map((a) => `- the wait "${a.name}" (automations/${a.file}) has not run`));
  const prs = new Map(); // url -> what was last seen of it
  for (const w of workers) if (w.pr?.url) prs.set(w.pr.url, w.pr);
  for (const link of i.links.filter((l) => PR_LINK.test(l))) if (!prs.has(link)) prs.set(link, null);
  for (const [url, known] of [...prs].slice(0, 10)) {
    let now = known;
    if (!known || isOpen(known)) { try { now = (await prOf(b.home, url)) ?? known; } catch {} }
    if (isOpen(now)) lines.push(`- pull request ${url} is ${now.state}`);
  }
  return lines;
}

/**
 * A bot closes an item by editing its file, so the refusal comes after: one it closed with a live
 * worker, a wait or an open pull request goes back to what it was, and the bot is told why. The
 * owner closes what they like. `items`: listItems(). Returns the numbers put back.
 */
export async function guardCloses(b, items = []) {
  const path = `${stateDir(b)}/open-items.json`;
  const was = await json(path, null);
  if (!items.length && was == null) return [];
  const now = { ...(was ?? {}) }, back = [];
  for (const i of items) {
    if (!closed(i)) { now[i.n] = i.status; continue; }
    const before = now[i.n];
    delete now[i.n];
    const last = i.activity[i.activity.length - 1];
    if (!before || (last?.by === "owner" && /^(marked this done|canceled this)/.test(last.text))) continue;
    const why = await blockersOf(b, i);
    if (!why.length) continue;
    let reverted = false;
    await patchItem(b, i, (d) => {
      if (!["done", "canceled"].includes(d.status)) return;
      d.status = before; d.close_note = null; reverted = true;
      d.activity = [...(Array.isArray(d.activity) ? d.activity : []), { at: isoNow(), by: "herdr", text: `Not closed: it still has work open. Back to ${STATUS_NAMES[before]}.` }];
    });
    now[i.n] = before; back.push(i.n);
    if (reverted) await mail(b, `[Herdr from Herdr · status] Item ${i.n} "${i.title}" can't be closed yet, so it is ${STATUS_NAMES[before]} again:\n${why.join("\n")}\nWait for this to finish, or stop it first (a worker: "status": "stop"; a wait: delete its file; a pull request that isn't yours: take it off links). If it should be closed anyway, only your owner can: ask them with Needs you.`, i.chat);
  }
  await keep(b, path, was, now);
  return back;
}

// ---- a Waiting item nothing will wake ----

const CHECK_BACK = 3 * DAY;

/** Once per wait: after three days on only a note (no worker, no wait set for it), the bot is asked to look again. */
export async function checkBacks(b, items = [], workers = []) {
  const path = `${stateDir(b)}/waiting.json`;
  const waiting = items.filter((i) => i.status === "waiting");
  const was = await json(path, null);
  if (!waiting.length && was == null) return;
  const now = {}, due = [];
  let autos = null;
  for (const i of waiting) {
    const had = was?.[i.n];
    const e = had && had.note === i.waiting_on ? { ...had } : { since: Math.min(i.mtime || Date.now(), Date.now()), note: i.waiting_on, told: false };
    now[i.n] = e;
    if (e.told || b.paused || i.snoozed || i.assignee || Date.now() - e.since < CHECK_BACK) continue;
    if (workers.some((w) => w.item === i.n && workerLive(w))) continue;
    autos ??= await listAutomations(b);
    if (waitsFor(autos, i).length) continue;
    e.told = true; due.push(i);
  }
  await keep(b, path, was, now);
  for (const i of due) {
    const text = `Waited 3 days${i.waiting_on ? ` on "${i.waiting_on}"` : ""} with nothing set to wake you.`;
    await patchItem(b, i, (d) => { d.activity = [...(Array.isArray(d.activity) ? d.activity : []), { at: isoNow(), by: "herdr", text }]; });
    await mail(b, `[Herdr from Herdr · status] Item ${i.n} "${i.title}": ${text} Check whether it has happened. Then take it up, set a wait or start a worker, or set it to Needs you.`, i.chat);
  }
}

// ---- side chats that are finished, or quiet ----

const QUIET_AFTER = 7 * DAY, AGAIN = 10 * 60000;
const nextLook = new Map(); // "slug/chat" -> not looked at again before this

// The chats a view has selected, and those with something typed or sent and not yet seen (main.js).
const selected = (key) => Object.values(shared("bots.chats") ?? {}).includes(key) || Boolean((shared("bots.drafts") ?? {})[key]);

// Whether a chat owes nothing to anyone: no turn, question, held mail, peer request or unanswered message.
async function owesNothing(b, c, items, workers) {
  const st = statusOf(b, c.id);
  if (st && st !== "idle" && st !== "done") return false; // working, starting, or asking in its terminal
  const mine = items.filter((i) => i.chat === c.id);
  if (mine.some((i) => !closed(i)) || workers.some((w) => workerLive(w) && mine.some((i) => i.n === w.item))) return false;
  const queue = ((await readTextFile(`${stateDir(b)}/mail-queue.jsonl`)) ?? "").split("\n").filter(Boolean);
  if (queue.some((l) => l.includes(`"chat":"${c.id}"`))) return false;
  if ((await json(`${stateDir(b)}/requests.json`, [])).some((r) => r.chat === c.id)) return false;
  if (await unanswered(b, c.id)) return false;
  // Something said to it that it never answered.
  const last = [...(await transcript(b, c.id))].reverse().find((i) => !["step", "item", "note"].includes(i.kind));
  return !last || last.kind === "text" || last.kind === "error";
}

// When the chat last did anything: its conversation's file, else when it was made or reopened.
async function activeAt(b, c) {
  let at = Math.max(Date.parse(c.created ?? "") || 0, c.reopenedAt ?? 0);
  if (driverOf(b) === "claude") {
    const file = await sessionFile(c.session);
    if (file) at = Math.max(at, Number((await exec("sh", ["-c", 'stat -c %Y "$1" 2>/dev/null || stat -f %m "$1"', "sh", file])).stdout.trim()) * 1000 || Date.now());
  } else at = Math.max(at, ...(await transcript(b, c.id)).map((i) => i.at || 0));
  return at;
}

/**
 * Closes side chats that owe nothing: one whose items are all closed, at once; any other after
 * seven quiet days. Closed is not removed (store.js `closeChat`). A chat of an agent whose
 * conversation is only its screen is left alone: it couldn't be opened again. Returns the ids.
 */
export async function closeChats(b, items = [], workers = []) {
  const side = chatsOf(b).slice(1);
  if (!side.length || driverOf(b) === "screen") return [];
  const out = [];
  for (const c of side) {
    const key = `${b.slug}/${c.id}`, mine = items.filter((i) => i.chat === c.id);
    const finished = mine.length > 0 && mine.every(closed) && Math.max(...mine.map((i) => i.mtime)) > (c.reopenedAt ?? 0);
    const young = Date.now() - Math.max(Date.parse(c.created ?? "") || 0, c.reopenedAt ?? 0) < QUIET_AFTER;
    if ((!finished && young) || Date.now() < (nextLook.get(key) ?? 0) || selected(key)) continue;
    nextLook.set(key, Date.now() + AGAIN);
    if (!finished) {
      const at = await activeAt(b, c);
      if (Date.now() - at < QUIET_AFTER) { nextLook.set(key, Math.min(at + QUIET_AFTER, Date.now() + DAY)); continue; }
    }
    if (!(await owesNothing(b, c, items, workers)) || selected(key) || term(b, c.id)?.status === "working") continue;
    await closeChat(b, c.id);
    out.push(c.id);
  }
  return out;
}

// ---- a side chat's turn that failed for good ----

/**
 * `told`: what the chat's turn was told and what it said (the tail of its transcript). Tells the
 * Home Chat once when it failed and nothing will run it again: its agent gave an error, or ended
 * without a word. Not a usage limit (it goes on by itself) or a sign-in (it is run again).
 */
export async function sideFailed(b, c, asked, tail) {
  if (tail.some((i) => i.kind === "limit")) return false;
  const last = [...tail].reverse().find((i) => i.kind === "text" || i.kind === "error");
  const error = last && (last.kind === "error" || last.error) ? last : null;
  const silent = !last && asked && ["user", "mail", "sched", "owner-items"].includes(asked.kind) && !term(b, c.id);
  if ((!error && !silent) || /log ?in|\/login/i.test(error?.text ?? "")) return false;
  const id = error?.id ?? asked.id;
  const path = `${stateDir(b)}/failed-turns.json`;
  await exec("mkdir", ["-p", stateDir(b)]);
  let first = false;
  await update(path, (list) => (list.includes(id) ? undefined : ((first = true), [...list, id].slice(-50))));
  if (!first) return false;
  const reason = error ? error.text.replace(/\s+/g, " ").slice(0, 300) : "Its agent ended without a reply.";
  await mail(b, `[Herdr from Herdr · status] A turn failed in your side chat "${c.title.slice(0, 80)}" and will not run again. ${reason}\nTell your owner in a line what was not done, or take it up here.`);
  return true;
}

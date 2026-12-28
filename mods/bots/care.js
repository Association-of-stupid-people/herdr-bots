// Looking after what a bot leaves behind: items closed too early, waits nothing will end, side
// chats that are finished or quiet, and side-chat turns that failed (Orca: bot-item-close-guard.ts,
// bot-item-waiting-check-back.ts, bot-finished-chat-close.ts, bot-side-chat-failure-alert.ts).
//
// State, outside the bot's home: open-items.json (the status each open item had), owner-closed.json
// (what the owner closed, store.js), refused.json (closes put back), waiting.json (since when each
// Waiting item waits), failed-turns.json (the failures already told). Beside the bots' state:
// chats-since (when this Herdr first closed chats: older ones get their seven days from then).

import { exec, isAbsolute } from "./win.js";
import { home, readTextFile, shared } from "herdr";
import { put, update, stateDir, readJsonDir, listDirs, listItems, resolve, patchItem, chatsOf, closeChat, statusOf, term, driverOf, sessionFile, transcript, unanswered, isoNow, isDeleted, locked, STATUS_NAMES } from "./store.js";
import { listWorkers, workerLive, prOf } from "./work.js";
import { listAutomations } from "./runs.js";
import { mail } from "./mail.js";
import { quiet } from "./bot.js";
import { waits } from "./queue.js";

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

// What still runs for an item: { why: lines to tell the bot, ids: which blockers, unchecked: pull requests nothing is known of }.
async function blockersOf(b, i) {
  const workers = (await listWorkers(b)).filter((w) => w.item === i.n);
  const why = [], ids = [], unchecked = [];
  const block = (id, line) => { ids.push(id); why.push(line); };
  for (const w of workers.filter(workerLive)) block(`worker ${w.n}`, `- worker ${w.n} "${w.title}" is ${w.status}`);
  for (const a of waitsFor(await listAutomations(b), i)) block(a.file, `- the wait "${a.name}" (automations/${a.file}) has not run`);
  const prs = new Map(); // url -> what was last seen of it
  for (const w of workers) if (w.pr?.url) prs.set(w.pr.url, w.pr);
  for (const link of i.links.filter((l) => PR_LINK.test(l))) if (!prs.has(link)) prs.set(link, null);
  for (const [url, known] of [...prs].slice(0, 10)) {
    let now = known;
    if (!known?.state || isOpen(known)) {
      let got = null;
      try { got = await prOf(b.home, url); } catch {}
      if (got) now = got;
      // Nothing known of it, or "open" as of over a day ago with no gh to ask again: it doesn't block.
      else if (!known?.state || (Date.now() - (known.at ?? 0) > DAY && !isAbsolute(await resolve("gh")))) { unchecked.push(url); continue; }
    }
    if (isOpen(now)) block(url, `- pull request ${url} is ${now.state}`);
  }
  return { why, ids, unchecked };
}

const TELL = 2; // how often a bot is told why before the item is left to its owner
const noted = (d, text) => { d.activity = [...(Array.isArray(d.activity) ? d.activity : []), { at: isoNow(), by: "herdr", text }]; };

/**
 * A bot closes an item by editing its file, so the refusal comes after: one it closed with a live
 * worker, a wait or an open pull request goes back to what it was, and the bot is told why, twice
 * at most for the same blockers; then it goes back silently and is Needs you, once. What the owner
 * closed stays closed. `items`: listItems(). Returns the numbers put back.
 */
export async function guardCloses(b, items = []) {
  const path = `${stateDir(b)}/open-items.json`;
  const was = await json(path, null);
  if (!items.length && was == null) return [];
  const owner = await json(`${stateDir(b)}/owner-closed.json`, {});
  const refused = await json(`${stateDir(b)}/refused.json`, {});
  const now = { ...(was ?? {}) }, back = [], reopened = [], counts = new Map(); // n -> its new count, or null
  for (const i of items) {
    if (!closed(i)) {
      now[i.n] = i.status;
      // Changed after the owner closed it: open again. (What was read before that close is older.)
      if (owner[i.n] && i.mtime > owner[i.n]) reopened.push(i.n);
      continue;
    }
    const before = now[i.n];
    delete now[i.n];
    if (!before || owner[i.n]) { if (refused[i.n]) counts.set(i.n, null); continue; }
    const { why, ids, unchecked } = await blockersOf(b, i);
    const couldnt = unchecked.map((u) => `- pull request ${u} couldn't be checked (needs gh, signed in)`);
    if (!why.length) {
      if (refused[i.n]) counts.set(i.n, null);
      if (couldnt.length) await patchItem(b, i, (d) => noted(d, `Closed, but ${unchecked.join(", ")} couldn't be checked (needs gh, signed in).`));
      continue;
    }
    // Another blocker than it was told about starts the count again.
    const had = refused[i.n]?.ids.some((id) => ids.includes(id)) ? refused[i.n] : { count: 0, ids: [] };
    const count = had.count + 1, to = count === TELL + 1 ? "needs_you" : before;
    let reverted = false;
    await patchItem(b, i, (d) => {
      if (!["done", "canceled"].includes(d.status)) return;
      d.status = to; d.close_note = null; reverted = true;
      if (count <= TELL) noted(d, `Not closed: it still has work open. Back to ${STATUS_NAMES[to]}.${couldnt.length ? ` ${unchecked.join(", ")} couldn't be checked.` : ""}`);
      else if (count === TELL + 1) { d.ask = null; noted(d, `It keeps being closed with work still open: ${why.concat(couldnt).map((l) => l.slice(2)).join("; ")}. Yours to close or to leave.`); }
    });
    now[i.n] = to; back.push(i.n);
    if (!reverted) continue;
    counts.set(i.n, { count, ids });
    if (count <= TELL) await mail(b, `[Herdr from Herdr · status] Item ${i.n} "${i.title}" can't be closed yet, so it is ${STATUS_NAMES[to]} again:\n${why.concat(couldnt).join("\n")}\nWait for this to finish, or stop it first (a worker: "status": "stop"; a wait: delete its file; a pull request that isn't yours: take it off links). If it should be closed anyway, only your owner can: ask them with Needs you.`, i.chat);
  }
  if (counts.size) await update(`${stateDir(b)}/refused.json`, (all) => Object.fromEntries(Object.entries({ ...all, ...Object.fromEntries(counts) }).filter(([, v]) => v)), {});
  if (reopened.length) await update(`${stateDir(b)}/owner-closed.json`, (all) => Object.fromEntries(Object.entries(all).filter(([n]) => !reopened.includes(Number(n)))), {});
  await keep(b, path, was, now);
  return back;
}

// ---- a Waiting item nothing will wake ----

const CHECK_BACK = 3 * DAY;

/** Once per wait: after three days on only a note (no worker, no wait set for it), the bot is asked to look again. */
export async function checkBacks(b, items = [], workers = []) {
  if (await isDeleted(b)) return; // a deleted bot's waits stay as they are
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
    due.push(i);
  }
  if (JSON.stringify(was ?? {}) !== JSON.stringify(now)) {
    if (was == null) await exec("mkdir", ["-p", stateDir(b)]);
    // As the file is now: what another copy has told since `was` was read stays told.
    await update(path, (cur) => Object.fromEntries(Object.entries(now).map(([n, e]) => [n, cur[n]?.told && cur[n].note === e.note ? { ...e, told: true } : e])), {});
  }
  if (!due.length) return;
  // Two copies can both lead for a moment: one at a time. Told is written only once the mail is away
  // (sent, or held on disk), so a copy that dies before that leaves it to the next one, which takes
  // its lock when it is known to be gone.
  await locked(`checkback-${b.slug}`, async () => {
    for (const i of due) {
      if ((await json(path, {}))?.[i.n]?.told) continue;
      const text = `Waited 3 days${i.waiting_on ? ` on "${i.waiting_on}"` : ""} with nothing set to wake you.`;
      await mail(b, `[Herdr from Herdr · status] Item ${i.n} "${i.title}": ${text} Check whether it has happened. Then take it up, set a wait or start a worker, or set it to Needs you.`, i.chat);
      await update(path, (cur) => (cur[i.n] ? { ...cur, [i.n]: { ...cur[i.n], told: true } } : undefined), {});
      await patchItem(b, i, (d) => { d.activity = [...(Array.isArray(d.activity) ? d.activity : []), { at: isoNow(), by: "herdr", text }]; });
    }
  });
}

// ---- side chats that are finished, or quiet ----

const QUIET_AFTER = 7 * DAY, AGAIN = 10 * 60000;
const nextLook = new Map(); // "slug/chat" -> not looked at again before this

/** A view that hasn't said it is there for this long is gone (main.js says so every 20 s). */
export const VIEW_GONE = 3 * 60000;
/** At most this many chats are closed in one pass, over all bots. */
export const CLOSE_AT_ONCE = 5;

// The chats some view has selected, or holds something typed or sent and not yet seen for (main.js).
const selected = (key) => Object.values(shared("bots.views") ?? {}).some((v) => Date.now() - v.at < VIEW_GONE && (v.chat === key || v.drafts.includes(key)));
// Whether a reply's last lines ask something: the owner may still answer.
const asks = (text) => quiet(text).text.trim().split("\n").slice(-6).some((l) => /[?？][\s"'”’)\]*_`]*$/.test(l));

// Whether a chat owes nothing to anyone: no turn, question, open item, held mail, queued message, peer request or unanswered message.
async function owesNothing(b, c, workers) {
  const st = statusOf(b, c.id);
  if (st && st !== "idle" && st !== "done") return false; // working, starting, or asking in its terminal
  // Its items as they are now; one that can't be read may be this chat's, and open.
  const dir = `${b.home}/items`, listed = await listDirs([dir]);
  if (!listed?.get(dir) || (await readJsonDir(dir, listed)).length < listed.get(dir).filter((f) => !f.file.startsWith(".")).length) return false;
  const mine = (await listItems(b, new Set(), listed)).filter((i) => i.chat === c.id);
  if (mine.some((i) => !closed(i)) || workers.some((w) => workerLive(w) && mine.some((i) => i.n === w.item))) return false;
  const queue = ((await readTextFile(`${stateDir(b)}/mail-queue.jsonl`)) ?? "").split("\n").filter(Boolean);
  if (queue.some((l) => l.includes(`"chat":"${c.id}"`))) return false;
  if (await waits(b, c.id)) return false;
  if ((await json(`${stateDir(b)}/requests.json`, [])).some((r) => r.chat === c.id)) return false;
  if (await unanswered(b, c.id)) return false;
  // Something said to it that it never answered, or a question it put to the owner.
  const last = [...(await transcript(b, c.id))].reverse().find((i) => !["step", "item", "note"].includes(i.kind));
  return !last || (last.kind === "text" && !asks(last.text)) || last.kind === "error";
}

// When the chat last did anything: `from`, or later, what its conversation shows.
async function activeAt(b, c, from) {
  if (driverOf(b) === "claude") {
    const file = await sessionFile(c.session);
    return file ? Math.max(from, Number((await exec("sh", ["-c", 'stat -c %Y "$1" 2>/dev/null || stat -f %m "$1"', "sh", file])).stdout.trim()) * 1000 || Date.now()) : from;
  }
  return Math.max(from, ...(await transcript(b, c.id)).map((i) => i.at || 0));
}

// When this Herdr first looked for chats to close: written once.
async function firstRun() {
  const dir = `${home()}/.herdr/bots-state`, path = `${dir}/chats-since`;
  const had = Number(await readTextFile(path));
  if (had) return had;
  await exec("mkdir", ["-p", dir]);
  const now = Date.now();
  await put(path, String(now));
  return now;
}

/**
 * Closes side chats that owe nothing: one whose items are all closed, at once; any other after
 * seven quiet days. A chat that was there before the first run counts from that run. Closed is not
 * removed (store.js `closeChat`). A chat of an agent whose conversation is only its screen is left
 * alone: it couldn't be opened again. `budget.left`: how many may still close. Returns the ids.
 */
export async function closeChats(b, items = [], workers = [], budget = { left: CLOSE_AT_ONCE }) {
  const since = await firstRun();
  const side = chatsOf(b).slice(1);
  if (!side.length || driverOf(b) === "screen") return [];
  const out = [];
  for (const c of side) {
    if (budget.left <= 0) break;
    const key = `${b.slug}/${c.id}`, at_ = `${b.home}/${c.id}`, mine = items.filter((i) => i.chat === c.id);
    const made = Date.parse(c.created ?? "") || 0;
    const start = Math.max(c.reopenedAt ?? 0, made <= since ? since : 0); // nothing before this counts
    const finished = mine.length > 0 && mine.every(closed) && Math.max(...mine.map((i) => i.mtime)) > start;
    const from = Math.max(made, start, c.touchedAt ?? 0);
    if ((!finished && Date.now() - from < QUIET_AFTER) || Date.now() < (nextLook.get(at_) ?? 0) || selected(key)) continue;
    nextLook.set(at_, Date.now() + AGAIN);
    if (!finished) {
      const at = await activeAt(b, c, from);
      if (Date.now() - at < QUIET_AFTER) { nextLook.set(at_, Math.min(at + QUIET_AFTER, Date.now() + DAY)); continue; }
    }
    if (!(await owesNothing(b, c, workers)) || selected(key) || term(b, c.id)?.status === "working") continue;
    await closeChat(b, c.id);
    budget.left--;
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

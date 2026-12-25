// What must be done for every bot, shown or not, while a window is open: queued messages go out,
// permission hooks are told that somebody can answer, deletes that can no longer be undone are made
// final, and pictures a crash left behind are removed.
// One copy of the mod does it (main.js only starts it). Also here, for every copy: the chats whose
// trust question is being answered, and removing a chat for good.

import { shared, setShared, terminals, appHome, home, checking, readTextFile, writeTextFile } from "herdr";
import { exec } from "./win.js";
import * as S from "./store.js";
import * as P from "./permits.js";
import * as Trash from "./trash.js";
import { createQueue } from "./queue.js";
import { createDrafts, markGone, dropThumbs, thumbName } from "./drafts.js";

export { goneAt } from "./drafts.js";

const TURN = 2000;   // ms between two looks
const SILENT = 8000; // a keeper not heard of for this long is gone
const BEAT = 9000;   // hooks want to hear at least every ten seconds
const RESWEEP = 10 * 60000; // before a sweep that failed is tried again
const EMPTY = 20000; // between two looks for deletes to make final, while any is waiting
const TRUSTING = "bots.trusting";
const TRUST = 2 * 60000; // a mark older than this was left by a copy that closed

// ---- after a usage limit ----

const CONTINUE = "[Herdr limit]\nContinue where you left off.";
const LANDS = 30000; // by now, what a sender that died had started shows in its chat

/**
 * 'Continue' for a chat whose usage limit has reset. Call it under the lock `limit-<slug>`.
 * `send(text, chat)` throws when it did not go. `sending` says it is on its way, `continued` that it
 * went: a sender that dies leaves the first, and whoever comes next looks in the chat before sending.
 */
export async function goOn(b, send) {
  const l = (shared("bots.limit") ?? {})[b.slug];
  if (!l || l.reset == null || Date.now() < l.reset) return;
  const late = Date.now() > l.reset + 600000;
  // Only the limit this is about: a turn may have ended it, or hit another, meanwhile.
  const mark = (more) => {
    const all = shared("bots.limit") ?? {}, now = all[b.slug];
    if (now?.chat === l.chat && now.reset === l.reset) setShared("bots.limit", { ...all, [b.slug]: { ...now, sending: undefined, ...more } });
  };
  if (l.continued || b.paused || (l.failed && late)) {
    if (late) { const { [b.slug]: _gone, ...rest } = shared("bots.limit") ?? {}; setShared("bots.limit", rest); }
    return;
  }
  if (l.sending) {
    if (Date.now() - l.sending < LANDS) return;
    // (Read strictly: a chat that can't be read says nothing, and nothing is sent twice for that.)
    const items = await S.transcript(b, l.chat, { strict: true });
    if (items.some((i) => i.kind === "note" && i.text === S.CONTINUED && i.at >= l.sending - 5000)) return mark({ continued: true });
    if (["working", "starting", "blocked"].includes(S.statusOf(b, l.chat))) return;
  }
  mark({ sending: Date.now() });
  try { await send(CONTINUE, l.chat); }
  catch (e) {
    if (e?.unsure) { mark({ continued: true }); throw e; }
    mark({ failed: true }); // tried again until a while after the reset, and told once
    if (l.failed) return;
    throw e;
  }
  mark({ continued: true });
}

// ---- the one copy ----

// Says to the hooks that a window is there (permits.js `beat`, whose file this is) without starting a
// program: every few seconds is too often for one. `beat` when the write fails: it makes the folder.
async function sayHere() {
  try { await S.put(`${home()}/.herdr/bots-asks/.alive`, `${Math.floor(Date.now() / 1000)}\n`); }
  catch { await P.beat(); }
}

// Who has the job is written in a file, with when it was last heard of. Not in a variable: the
// copies of a window usually run in one module, but after an install or update, until Herdr is
// started again, in two. Not in `shared`: each write of that redraws every mod. One file an app.
const jobPath = () => `${home()}/.herdr/bots-state/keeper-${appHome().replace(/[^\w.-]+/g, "_")}.json`;

/**
 * `me`: this copy's id. `rank`: the higher one has it (the sidebar 2, a panel 1); of two alike, the
 * first. `bots()`: every bot, as listed. `queue`: this copy's `createQueue()`.
 */
export function createKeeper({ me = `${Date.now()}-${Math.random()}`, rank = 1, bots, queue = createQueue(), drafts = createDrafts(), now = Date.now }) {
  let beaten = 0, swept = false, sweepFrom = 0, electing = null, emptied = null, emptying = false, sawBots = false;
  let mine = -Infinity; // when the job was last found to be this copy's, to act on
  let taken = null; // since when, if it was taken from a copy that still had it
  const pumping = new Set();

  /** As of its last look. A copy whose timers stood still leads nothing until it has looked again. */
  const leads = () => Math.abs(now() - mine) < SILENT;

  async function look() {
    await S.alive(now());
    const at = now(), raw = await readTextFile(jobPath());
    let held = null;
    try { held = JSON.parse(raw ?? "null"); } catch {}
    const other = held && held.me !== me, live = other && Math.abs(at - held.at) < SILENT;
    if (live && held.rank >= rank) { taken = null; return false; }
    await writeTextFile(jobPath(), JSON.stringify({ me, rank, at }), raw); // refused when another wrote first
    // A live one still thinks the job its own until it looks: nothing is done before it has.
    if (live) taken ??= at; else if (other) taken = null;
    if (taken != null && at - taken < TURN + 500) return false;
    taken = null;
    mine = at;
    return true;
  }

  /** Takes the job, keeps it, or leaves it to whoever has it. */
  function elect() {
    electing ??= look().catch(() => false).then((won) => {
      if (!won) mine = -Infinity;
      electing = null;
      return won;
    });
    return electing;
  }

  // A hook of any bot holds its request only while it has been told lately that a window is open.
  const live = () => {
    const claude = new Set(bots().filter((b) => S.driverOf(b) === "claude").map((b) => b.slug));
    return terminals().some((t) => t.state === "live" && claude.has(t.labels?.bot) && !t.labels.worker && !t.labels.run);
  };

  /** One look. Call it every couple of seconds. */
  function tick(cx) {
    cx.spawn(async (cx) => { if (await elect()) work(cx); });
  }

  // Two copies can still both think the job theirs for a moment (one whose timers stalled, two that
  // wrote at once), so whatever is sent on the strength of it is claimed first: here, a queued
  // message is marked under a lock.
  function work(cx) {
    const all = bots();
    // Deletes are made final once at the start, for what a closed app left (and once more when the
    // bots are first read); after that only while something was deleted. Also with no bot left to
    // show: the one just deleted may have been the only one.
    if (!emptying && (emptied == null || (all.length && !sawBots) || (Trash.pending() && now() - emptied >= EMPTY))) {
      emptied = now();
      sawBots ||= all.length > 0;
      emptying = true;
      cx.spawn(async () => {
        try { await Trash.sweep(all, { now: now(), forget: (b, chats, end, all) => forget(b, chats, { end, queue, drafts, all }) }); }
        catch {}
        finally { emptying = false; }
      });
    }
    if (!all.length) return;
    if (now() - beaten >= BEAT && live()) {
      beaten = now();
      cx.spawn(async () => { try { await sayHere(); } catch {} });
    }
    // Each bot by itself: one that is slow to start holds no other bot's queue.
    for (const b of all) {
      if (pumping.has(b.slug)) continue;
      pumping.add(b.slug);
      cx.spawn(async (cx) => {
        try {
          const tried = await queue.pumpAll([b], { status: (x, chat) => S.statusOf(x, chat) });
          if (tried.length) cx.notify();
        } catch {}
        finally { pumping.delete(b.slug); }
      });
    }
    if (!swept && now() >= sweepFrom) {
      swept = true;
      cx.spawn(async () => { try { await sweep(all, drafts); } catch { swept = false; sweepFrom = now() + RESWEEP; } });
    }
  }

  return { tick, leads, elect };
}

/** For main.js: `this.keeper = startKeeper(cx, { rank, bots: () => this.bots, queue: this.queue })`. */
export function startKeeper(cx, options) {
  const keeper = createKeeper(options);
  if (!checking()) cx.spawn(() => keeper.elect()); // so that leads() is right from the start
  cx.timer.every(TURN, (cx) => keeper.tick(cx));
  return keeper;
}

// ---- what a crash left ----

// $1 the app's folder, $2 the state folder: signs of life a day old are of runs long over, and words
// never saved go with their mark, after thirty days (unsaved.js). Then
// small pictures old enough that no box can still be about to write them down.
const OLD = 'find "$2" -maxdepth 1 -type f -name "alive-*" -mmin +1440 -delete 2>/dev/null; find "$2" -maxdepth 2 -type d -path "*.lock/by-*" -mmin +20 -exec rmdir {} \\; 2>/dev/null; find "$2" -maxdepth 1 -type d -name "*.lock.by-*" -mmin +1440 -exec rmdir {} \\; 2>/dev/null; find "$2" -type f -path "*/unsaved/*.json" -mtime +30 -delete 2>/dev/null; d=$1/bot-thumbs; [ -d "$d" ] || exit 0; find "$d" -maxdepth 1 -type f -name "thumb-*.png" -mmin +10 | sed "s#.*/##"';

// Drafts of chats that have gone, then the small pictures no draft names.
async function sweep(bots, drafts) {
  const named = new Set();
  // A deleted bot's drafts wait for an Undo, and their pictures with them.
  for (const b of [...bots, ...(await S.listBots({ deleted: true }))]) {
    if (!b.deletedAt) await drafts.sweep(b);
    for (const chat of await drafts.chats(b)) {
      for (const a of (await drafts.load(b, chat)).attachments) named.add(thumbName(b, a).split("/").pop());
    }
  }
  const app = appHome().replace(/\\/g, "/"), state = `${home().replace(/\\/g, "/")}/.herdr/bots-state`;
  const old = (await exec("sh", ["-c", OLD, "sh", app, state])).stdout.split("\n").map((n) => n.trim()).filter(Boolean);
  const orphans = old.filter((n) => !named.has(n));
  if (orphans.length) await exec("rm", ["-f", ...orphans.map((n) => `${app}/bot-thumbs/${n}`)]);
}

// ---- trust ----

/** A copy is answering this terminal's trust question (`on`), or has done. */
export function trusting(address, on, now = Date.now()) {
  const kept = Object.entries(shared(TRUSTING) ?? {}).filter(([a, at]) => a !== address && now - at < TRUST);
  setShared(TRUSTING, Object.fromEntries(on ? [...kept, [address, now]] : kept));
}
/** Then no card asks the person the same. */
export const isTrusting = (address, now = Date.now()) => now - (shared(TRUSTING)?.[address] ?? -TRUST) < TRUST;

// ---- removing ----

/**
 * A chat, or several, going for good, from any copy: `end` removes them (when it throws, nothing
 * else is touched), then their queued messages, drafts, copies and waiting requests go, and no box
 * of any copy writes them back. `all`: the whole bot goes. Throws { busy } while a message is on its way.
 */
export async function forget(b, chats, { end, queue = createQueue(), drafts = createDrafts(), all = false }) {
  const list = [].concat(chats);
  await queue.drop(b, list, async () => {
    await end();
    markGone(list.map((chat) => `${b.slug}/${chat}`));
  });
  for (const chat of list) {
    // (A removed bot's folder is gone with all in it.)
    try { await drafts.drop(b, chat); } catch {}
    try { await P.clear(b, chat); } catch {}
  }
  if (all) await dropThumbs(b);
}

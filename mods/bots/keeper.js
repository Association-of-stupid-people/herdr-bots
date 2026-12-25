// What must be done for every bot, shown or not, while a window is open: queued messages go out,
// permission hooks are told that somebody can answer, deletes that can no longer be undone are made
// final, and pictures a crash left behind are removed.
// One copy of the mod does it (main.js only starts it). Also here, for every copy: the chats whose
// trust question is being answered, and removing a chat for good.

import { shared, setShared, terminals, appHome } from "herdr";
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
const EMPTY = 20000; // between two looks for deletes to make final, while any is waiting
const KEEPER = "bots.keeper", TRUSTING = "bots.trusting";
const TRUST = 2 * 60000; // a mark older than this was left by a copy that closed

// ---- the one copy ----

/**
 * `me`: this copy's id. `rank`: the higher one has it (the sidebar 2, a panel 1); of two alike, the
 * first. `bots()`: every bot, as listed. `queue`: this copy's `createQueue()`.
 */
export function createKeeper({ me = `${Date.now()}-${Math.random()}`, rank = 1, bots, queue = createQueue(), drafts = createDrafts(), now = Date.now }) {
  let beaten = 0, swept = false, emptied = null, emptying = false, sawBots = false;
  const pumping = new Set();

  function leads() {
    const at = now(), held = shared(KEEPER);
    if (held && held.me !== me && held.rank >= rank && Math.abs(at - held.at) < SILENT) return false;
    setShared(KEEPER, { me, rank, at });
    return true;
  }

  // A hook of any bot holds its request only while it has been told lately that a window is open.
  const live = () => {
    const claude = new Set(bots().filter((b) => S.driverOf(b) === "claude").map((b) => b.slug));
    return terminals().some((t) => t.state === "live" && claude.has(t.labels?.bot) && !t.labels.worker && !t.labels.run);
  };

  /** One look. Call it every couple of seconds. */
  function tick(cx) {
    if (!leads()) return;
    const all = bots();
    // Deletes are made final once at the start, for what a closed app left (and once more when the
    // bots are first read); after that only while something was deleted. Also with no bot left to
    // show: the one just deleted may have been the only one.
    if (!emptying && (emptied == null || (all.length && !sawBots) || (Trash.pending() && now() - emptied >= EMPTY))) {
      emptied = now();
      sawBots ||= all.length > 0;
      emptying = true;
      cx.spawn(async () => {
        try { await Trash.sweep(all, { now: now(), forget: (b, chat, end) => forget(b, chat, { end, queue, drafts }) }); }
        catch {}
        finally { emptying = false; }
      });
    }
    if (!all.length) return;
    if (now() - beaten >= BEAT && live()) {
      beaten = now();
      cx.spawn(async () => { try { await P.beat(); } catch {} });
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
    if (!swept) {
      swept = true;
      cx.spawn(async () => { try { await sweep(all, drafts); } catch { swept = false; } });
    }
  }

  return { tick, leads };
}

/** For main.js: `this.keeper = startKeeper(cx, { rank, bots: () => this.bots, queue: this.queue })`. */
export function startKeeper(cx, options) {
  const keeper = createKeeper(options);
  cx.timer.every(TURN, (cx) => keeper.tick(cx));
  return keeper;
}

// ---- what a crash left ----

// $1 the app's folder. Small pictures old enough that no box can still be about to write them down.
const OLD = 'd=$1/bot-thumbs; [ -d "$d" ] || exit 0; find "$d" -maxdepth 1 -type f -name "thumb-*.png" -mmin +10 | sed "s#.*/##"';

// Drafts of chats that have gone, then the small pictures no draft names.
async function sweep(bots, drafts) {
  const named = new Set();
  for (const b of bots) {
    await drafts.sweep(b);
    for (const chat of await drafts.chats(b)) {
      for (const a of (await drafts.load(b, chat)).attachments) named.add(thumbName(b, a).split("/").pop());
    }
  }
  const home = appHome().replace(/\\/g, "/");
  const old = (await exec("sh", ["-c", OLD, "sh", home])).stdout.split("\n").map((n) => n.trim()).filter(Boolean);
  const orphans = old.filter((n) => !named.has(n));
  if (orphans.length) await exec("rm", ["-f", ...orphans.map((n) => `${home}/bot-thumbs/${n}`)]);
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

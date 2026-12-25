// Messages that wait while a bot works: one list a chat, on disk, so it outlives a reload.
// No drawing here.
//
// The queue never types into a terminal. The one thing it does with a message is hand it to
// store.js `send`, and only `pump` and `sendNow` do that.
//
// <state dir>/queue-<chat>.json: { paused, sentAt, items: [{ id, at, text, state, held?, error?, by?, sentAt?, before?, session? }] }
//   held      the time somebody began to change its words: it doesn't go meanwhile
//   waiting   not handed over yet
//   sending   marked, then handed over; one a chat at a time, and by nobody else
//   unsure    it may or may not have arrived: never sent again without the person saying so
//   failed    it did not go, with why
// An item that isn't waiting at the head holds the queue, so that order is kept. Two exceptions stay
// where they are while those behind them go on: one whose sender was found gone (`lost`: a crash),
// unsure, and one that has waited for more than a day (`tooOld`), which only the person sends.
//
// Why nothing is lost or doubled: an item leaves the file only after `send` returned, or after the
// session shows it; and it is marked "sending" on disk before `send` is called, under a lock, so a
// second window, a reload or a crash finds the mark and does not send it again. A mark nobody is
// behind is settled by the session file (delivered: removed) or else becomes "unsure". Only the copy
// whose mark it is writes down how its send went.

import { exec, IS_WINDOWS } from "./win.js";
import { readTextFile, writeTextFile, shared, setShared } from "herdr";
import * as S from "./store.js";
import { uuid } from "./bot.js";

/** After this long a "sending" mark has nobody behind it (longer than any send and the start lock). */
export const STALE = 6 * 60000;
/** A message that has waited this long is not sent by itself: what it answers may be long over. */
export const OLD = 24 * 60 * 60000;
export const tooOld = (item, now = Date.now()) => item.state === "waiting" && Math.abs(now - item.at) > OLD;
/** A chat reads idle for a moment after a message is handed over: the next one waits this long. */
export const SETTLE = 5000;
/** A message being changed waits this long: an editor left open, or lost, holds nothing for ever. */
export const HOLD = 10 * 60000;
export const MOST = 50;
// Windows can't start a program with more than about 32,000 characters, and a message is typed as an
// argument, its quotes and backslashes doubled, after a header and what rides along.
export const LONGEST = IS_WINDOWS ? 24000 : 200000;
const typed = (s) => (IS_WINDOWS ? s.length + (s.match(/["\\]/g)?.length ?? 0) : s.length);
/** The most a queue's file may hold, in bytes: readTextFile stops at 1 MiB. */
const ROOM = 700 * 1024;
const bytes = (s) => { let n = 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); n += c < 0x80 ? 1 : c < 0x800 || (c >= 0xd800 && c < 0xe000) ? 2 : 3; } return n; };

const FREE = [null, undefined, "idle", "done"];
// Which chats have had something queued, shared by the copies of the mod.
const MARKS = "bots.queued";
const sharedMarks = {
  add(slug, chat) {
    const all = shared(MARKS) ?? {};
    if (!all[slug]?.includes(chat)) setShared(MARKS, { ...all, [slug]: [...(all[slug] ?? []), chat] });
  },
  of: (slug) => shared(MARKS)?.[slug] ?? [],
};
/** Should a message typed now wait in the queue rather than go? */
export const shouldQueue = (status, q) => !FREE.includes(status) || Boolean(q?.items?.length);
export const queuePath = (b, chat) => `${S.stateDir(b)}/queue-${String(chat).replace(/[^\w.-]/g, "_")}.json`;
/** Does a message wait in this chat's queue? (A file that can't be read may hold one.) */
export async function waits(b, chat) {
  const raw = await readTextFile(queuePath(b, chat));
  if (raw == null) return false;
  try { return JSON.parse(raw).items.length > 0; } catch { return true; }
}

// ---- what the session shows of a message ----

const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
// A message as typed, without what was added on the way.
const bodyOf = (sent) => flat(String(sent ?? "").replace(/^\s*<hc[^>]*>([\s\S]*)<\/hc>\s*$/, "$1")
  .replace(/^\s*<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">\s*$/, "$2").trim()
  .replace(/^\[Herdr time: [^\]]*\]\s*/, "").replace(S.CONTEXT, ""));

// What was left in the terminal's box goes out in front of the message: it counts from its time mark,
// which every message carries (store.js).
const marked = (said) => {
  const at = said.lastIndexOf("[Herdr time: ");
  return at > 0 ? said.slice(at).replace(/\s*<\/(pasted_content id="[^"]*"|hc)>\s*$/, "") : said;
};

/**
 * How many times lines of a session file show `text` arriving, at `since` or later. A message typed
 * mid-turn is written when Claude queues it and again when a turn takes it up, maybe much later: that
 * second line belongs to the first, not to a same-worded message typed since.
 */
export function deliveries(lines, text, since) {
  const want = bodyOf(text), owed = new Map(); // what was queued before `since` and not taken up yet
  let queued = 0, logged = 0;
  for (const line of String(lines).split("\n")) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d.isSidechain) continue;
    const c = d.type === "queue-operation" ? (d.operation === "enqueue" ? d.content : null)
      : d.attachment?.type === "queued_command" ? d.attachment.prompt : d.type === "user" ? d.message?.content : null;
    const said = typeof c === "string" ? c : Array.isArray(c) ? c.filter((x) => x?.type === "text").map((x) => x.text).join("\n") : "";
    if (!said || (bodyOf(said) !== want && bodyOf(marked(said)) !== want)) continue;
    const late = (Date.parse(d.timestamp) || 0) >= since, same = flat(said);
    if (d.type === "queue-operation") {
      if (late) queued++; else owed.set(same, (owed.get(same) ?? 0) + 1);
    } else if (owed.get(same)) owed.set(same, owed.get(same) - 1);
    else if (late) logged++;
  }
  return Math.max(queued, logged); // one delivery can be written both ways
}

const metaOf = async (b) => {
  try { return JSON.parse((await readTextFile(`${b.home}/bot.json`)) ?? "null"); } catch { return null; }
};
const sessionOf = async (b, chat) => S.allChats({ ...b, ...(await metaOf(b)) }).find((c) => c.id === chat)?.session ?? null;
// The bot is still there, and so is the chat (a closed one opens again when sent to).
const stillThere = async (b, chat) => {
  const meta = await metaOf(b);
  if (!meta) return false;
  const now = { ...b, ...meta };
  return chat === S.HOME || S.allChats(now).some((c) => c.id === chat) || S.closedChats(now).some((c) => c.id === chat);
};

/** The session files' answer to "did this arrive?": a count (deliveries), over the sessions the chat has had since. */
export async function seenInSession(b, chat, item) {
  let n = 0;
  for (const session of new Set([item.session, await sessionOf(b, chat)].filter(Boolean))) {
    const path = await S.sessionFile(session);
    if (!path) continue;
    // Every line that could be a message, whatever came after it: tool results are "user" lines too
    // and are left out; deliveries() looks at the times.
    const r = await exec("sh", ["-c", 'grep -v \'"type":"api-request\' "$1" | grep -E \'"type":"(user|queue-operation|queued_command)"\' | grep -v \'"type":"tool_result"\' | tail -c 6000000', "sh", path]);
    n += deliveries(r.stdout, item.text, item.sentAt - 2000);
  }
  return n;
}

// ---- the queue ----

const made = new Set();
const disk = {
  read: (path) => readTextFile(path),
  async write(path, text, expected) {
    const dir = path.replace(/\/[^/]*$/, "");
    if (!made.has(dir)) { await exec("mkdir", ["-p", dir]); made.add(dir); }
    await writeTextFile(path, text, expected);
  },
  async remove(path) { await exec("rm", ["-f", path]); },
  lock: (name, fn) => S.locked(name, fn),
  wait: () => exec("sleep", ["0.1"]),
};

/**
 * One per copy of the mod. `send` is store.js's; `seen(b, chat, item)` counts the item's arrivals
 * in the session, `session` says which one the chat has; `io` is where the files are.
 *
 * Stopping an agent and removing a chat go through `stop` and `drop`, which take what does it: the
 * queue is held first, so no copy types a message into what is being stopped or removed.
 */
export function createQueue({ send = S.send, seen = seenInSession, session = sessionOf, exists = stillThere, io = disk, now = Date.now, me = `${S.MODULE}/${uuid()}`, marks = sharedMarks } = {}) {
  const inflight = new Set(); // ids this copy is handing over right now
  const listed = new Set(), known = new Map(); // bots looked into once; slug -> chats that may have a queue

  const parse = (raw) => {
    let q = null;
    try { q = JSON.parse(raw ?? "null"); } catch {}
    const items = Array.isArray(q?.items) ? q.items.filter((i) => i && typeof i.id === "string" && typeof i.text === "string") : [];
    return { paused: Boolean(q?.paused), sentAt: Number(q?.sentAt) || 0, items, bad: raw != null && !q };
  };
  /** The queue as it is now: { paused, sentAt, items }, and `damaged` when its file can't be read. */
  const list = async (b, chat) => { const { bad, ...q } = parse(await io.read(queuePath(b, chat))); return bad ? { ...q, damaged: true } : q; };

  // Every change is a read, a change and a write that no other copy comes between.
  async function change(b, chat, fn) {
    const path = queuePath(b, chat);
    for (let i = 0; i < 100; i++) {
      const done = await io.lock(`queue-${b.slug}-${chat}`, async () => {
        const raw = await io.read(path), { bad, ...q } = parse(raw);
        const before = JSON.stringify(q);
        const result = await fn(q);
        if (!q.items.length) q.paused = false; // nothing to hold: a later message must not wait on an old Stop
        if (JSON.stringify(q) !== before) {
          if (bad) await io.write(`${path}.bad-${now()}`, raw, null); // what can't be read is set aside, not lost
          await io.write(path, JSON.stringify(q), raw);
        }
        return { result };
      });
      if (done) return done.result;
      await io.wait();
    }
    throw Object.assign(new Error("Another window is changing the queue. Try again."), { busy: true });
  }
  const itemIn = (q, id) => q.items.find((i) => i.id === id);
  const set = (b, chat, id, fn) => change(b, chat, (q) => { const item = itemIn(q, id); if (item) fn(item, q); return Boolean(item); });
  const bounded = (text) => {
    const s = String(text ?? "");
    if (!s.trim()) throw new Error("The message is empty.");
    if (typed(s) > LONGEST) throw new Error("The message is too long to be typed. Attach it as a file.");
    return s;
  };
  const fits = (q) => { if (bytes(JSON.stringify(q)) > ROOM) throw new Error("Too much waits in the queue already."); };
  const clean = (item) => { for (const k of ["held", "typed", "error", "by", "sentAt", "before", "session", "lost"]) delete item[k]; item.state = "waiting"; };
  // Held while an editor is open, and while words typed over it were neither saved nor put away.
  const held = (item) => item.typed !== undefined || (Boolean(item.held) && Math.abs(now() - item.held) <= HOLD);
  const note = (slug, chat) => { if (!known.has(slug)) known.set(slug, new Set()); known.get(slug).add(chat); };

  /** Adds a message at the end (`front`: before what waits). Returns it. */
  const add = (b, chat, text, { front = false } = {}) => change(b, chat, async (q) => {
    if (!(await exists(b, chat))) throw new Error("That chat is gone.");
    const item = { id: uuid(), at: now(), text: bounded(text), state: "waiting" };
    if (q.items.length >= MOST) throw new Error(`${MOST} messages wait already.`);
    // Ahead of what waits, never ahead of the one being sent.
    if (front) q.items.splice(q.items[0]?.state === "sending" ? 1 : 0, 0, item); else q.items.push(item);
    fits(q);
    note(b.slug, chat);
    marks.add(b.slug, chat);
    return item;
  });
  const arrived = async (b, chat, item) => { try { return (await seen(b, chat, item)) > (item.before ?? 0); } catch { return false; } }; // false: not known to
  // Before a doubtful item is given another go: the session is asked once more, under the same lock
  // as the change, so that one which did arrive is dropped and never sent a second time.
  const dropArrived = async (b, chat, q, item) => {
    if (item.state !== "unsure" || !(await arrived(b, chat, item))) return false;
    q.items.splice(q.items.indexOf(item), 1);
    return true;
  };
  /**
   * Changes a message's words. False when it is being sent, or turns out to have arrived already.
   * A doubtful one stays doubtful: it goes only when the person says to send it.
   */
  const edit = (b, chat, id, text) => change(b, chat, async (q) => {
    const item = itemIn(q, id);
    if (!item || item.state === "sending" || (await dropArrived(b, chat, q, item))) return false;
    item.text = bounded(text);
    item.at = now();
    delete item.held;
    delete item.typed;
    fits(q);
    if (item.state !== "unsure") clean(item);
    else try { item.before = await seen(b, chat, item); } catch {} // only what arrives from here on counts for the new words
    return true;
  });
  /** An editor opens on a message (`on`) or is put away. False when it is being sent, or is gone. */
  const hold = (b, chat, id, on) => change(b, chat, (q) => {
    const item = itemIn(q, id);
    if (!item || item.state === "sending") return false;
    if (on) item.held = now(); else { delete item.held; delete item.typed; }
    return true;
  });
  /** What is being typed over a message, so that it is there after the app was closed. */
  const keep = (b, chat, id, text) => change(b, chat, (q) => {
    const item = itemIn(q, id);
    if (!item || item.state === "sending") return false;
    const s = String(text ?? "").slice(0, LONGEST);
    if (!s.trim() || s === item.text) delete item.typed; else item.typed = s;
    fits(q);
    return true;
  });
  const remove = (b, chat, id) => change(b, chat, (q) => {
    const at = q.items.findIndex((i) => i.id === id);
    if (at < 0 || q.items[at].state === "sending") return false;
    q.items.splice(at, 1);
    return true;
  });
  /** Puts an item at place `to` (0 is first). */
  const move = (b, chat, id, to) => change(b, chat, (q) => {
    const at = q.items.findIndex((i) => i.id === id);
    if (at < 0 || q.items[at].state === "sending") return false;
    const [item] = q.items.splice(at, 1);
    q.items.splice(Math.max(q.items[0]?.state === "sending" ? 1 : 0, Math.min(to, q.items.length)), 0, item);
    return true;
  });
  /** The person says go on after a Stop. */
  const resume = (b, chat) => change(b, chat, (q) => { q.paused = false; });
  // Somebody is handing this one over right now.
  const going = (item) => item.state === "sending" && (inflight.has(item.id) || (item.by !== me && Math.abs(now() - item.sentAt) <= STALE));
  // Stops a chat's queue, then waits (about ten seconds) for a message already on its way. False when
  // one still is.
  async function pause(b, chat) {
    await change(b, chat, (q) => { q.paused = true; });
    for (let i = 0; i < 100; i++) {
      if (!(await list(b, chat)).items.some(going)) return true;
      await io.wait();
    }
    return false;
  }
  /**
   * Stop: holds the queue, then runs `halt` (what stops the agent), so nothing that waits starts it
   * again. A message already on its way is waited for first, so that `halt` stops it too.
   * { late: true } when it still was on its way: the agent may take it up after all.
   */
  async function stop(b, chat, halt) {
    if (typeof halt !== "function") throw new Error("stop needs what stops the agent.");
    let settled = false;
    try { settled = await pause(b, chat); }
    finally { await halt(); } // a queue that can't be held doesn't keep the agent from being stopped
    return settled ? {} : { late: true };
  }

  // The other copies that live, or null when the caller doesn't say.
  const others = (alive) => {
    if (alive?.includes(me)) throw new Error("`alive` names other copies, never this one.");
    return alive?.length ? alive : null;
  };
  /**
   * Settles marks nobody is behind, and doubtful items the session now shows. `alive`: ids of the
   * other copies of the mod that live, when the caller knows them.
   */
  async function reconcile(b, chat, { alive } = {}) {
    const live = others(alive), q = await list(b, chat);
    for (const item of q.items.filter((i) => i.state === "sending" || i.state === "unsure")) {
      if (inflight.has(item.id)) continue;
      const there = await arrived(b, chat, item);
      // Its sender's module has stopped giving signs of life (store.js).
      const lost = item.state === "sending" && (await S.gone(String(item.by).split("/")[0], now()));
      // (A mark from the future is a clock that was set back: as old as any.)
      const gone = lost || item.by === me || (live && !live.includes(item.by)) || Math.abs(now() - item.sentAt) > STALE;
      // Only the words that were looked for, and only while they are still in doubt.
      if (there) await change(b, chat, (cur) => { cur.items = cur.items.filter((i) => !(i.id === item.id && i.text === item.text && (i.state === "sending" || i.state === "unsure"))); });
      else if (item.state === "sending" && gone) await set(b, chat, item.id, (i) => { if (i.state === "sending" && i.by === item.by) { i.state = "unsure"; if (lost) i.lost = true; } });
    }
  }

  // Whose turn it is: the first that wasn't left behind by a crash and hasn't waited too long (else
  // the first, which says why).
  const passed = (i) => Boolean(i.lost) || tooOld(i, now());
  const next = (q) => q.items.find((i) => !passed(i)) ?? q.items[0];
  // Marks the item as this copy's to send, or says why none goes: { item } | { why }.
  const take = (b, chat, id, status) => change(b, chat, async (q) => {
    if (q.items.some((i) => i.state === "sending")) return { why: "sending" };
    const item = id ? itemIn(q, id) : next(q);
    if (!item) return { why: "empty" };
    if (item.state !== "waiting") return { why: item.state };
    if (held(item)) return { why: "held" };
    if (!id) {
      if (tooOld(item, now())) return { why: "old" };
      if (q.paused) return { why: "paused" };
      if (!FREE.includes(status)) return { why: "working" };
      if (Math.abs(now() - q.sentAt) < SETTLE) return { why: "settling" };
    }
    if (!(await exists(b, chat))) return { why: "gone" };
    // hc refuses to type into an open question, and typing would answer it.
    if (status === "blocked") return { why: "blocked" };
    Object.assign(item, { state: "sending", by: me, sentAt: now(), session: await session(b, chat) });
    try { item.before = await seen(b, chat, item); } catch { item.before = 0; }
    // This one's arrival, soon in the session, must not pass for that of a doubtful one with the same
    // words: that one stays until it has arrived too, or the person says.
    for (const other of q.items) if (other !== item && other.state === "unsure" && bodyOf(other.text) === bodyOf(item.text)) other.before = (other.before ?? 0) + 1;
    inflight.add(item.id);
    return { item: { ...item } };
  });

  async function handOver(b, chat, { item, why }) {
    if (!item) return { why };
    try {
      try { await send(b, item.text, chat, { owner: true }); }
      catch (e) {
        await set(b, chat, item.id, (i, q) => {
          if (i.by !== me) return; // this send outlasted its mark: the item is someone else's now
          if (e?.unsure) i.state = "unsure";
          else if (e?.busy || e?.gone) clean(i); // another window is starting the chat, or the bot is deleted: it goes later
          else { i.state = "failed"; i.error = String(e?.message ?? e).slice(0, 500); }
          q.sentAt = now();
        });
        return { why: e?.unsure ? "unsure" : e?.busy ? "busy" : "failed", error: e };
      }
      // (One that another copy is sending by now, or whose words were changed, is left to it.)
      await change(b, chat, (q) => { q.items = q.items.filter((i) => !(i.id === item.id && i.text === item.text && !(i.state === "sending" && i.by !== me))); q.sentAt = now(); });
      return { sent: item };
    } finally { inflight.delete(item.id); }
  }

  /**
   * Sends the first waiting message if the chat is free. `status`: store.js `statusOf`. Call it when
   * a chat changes and on a timer; any number of copies may. Returns { sent } or { why }.
   */
  async function pump(b, chat, { status, alive } = {}) {
    // Left out, a working agent would read as a free one. (null: it isn't running; send starts it.)
    if (status === undefined) throw new Error("pump needs the chat's status (store.statusOf).");
    others(alive);
    const q = await list(b, chat);
    if (!q.items.length) return { why: "empty" };
    if (q.items.some((i) => i.state !== "waiting")) await reconcile(b, chat, { alive });
    return handOver(b, chat, await take(b, chat, null, status));
  }
  /** Sends one waiting message now, mid-turn too (the agent takes it up itself), paused or not. */
  const sendNow = async (b, chat, id, { status } = {}) => handOver(b, chat, await take(b, chat, id, status));
  /** The person says to send a doubtful or failed item again. { already: true } when it turns out to have arrived. */
  async function resend(b, chat, id) {
    await reconcile(b, chat);
    return change(b, chat, async (q) => {
      const item = itemIn(q, id);
      if (!item) return { already: true };
      if (item.state === "sending") return { sending: true };
      if (await dropArrived(b, chat, q, item)) return { already: true };
      clean(item);
      item.at = now();
      return { queued: true };
    });
  }
  /**
   * Chats (one or a list) going for good: holds their queues, waits for what is on its way, runs
   * `end` (what removes them), and only then lets the queues go. Throws { busy } with nothing removed
   * when a message is still on its way; when `end` throws, what waits stays.
   */
  async function drop(b, chats, end) {
    if (typeof end !== "function") throw new Error("drop needs what removes the chat.");
    const all = [].concat(chats);
    for (const chat of all) {
      if (!(await pause(b, chat))) throw Object.assign(new Error("A message is still being sent. Try again."), { busy: true });
    }
    await end();
    for (const chat of all) {
      let removed = false;
      for (let i = 0; i < 100 && !removed; i++) {
        removed = Boolean(await io.lock(`queue-${b.slug}-${chat}`, async () => { await io.remove(queuePath(b, chat)); return true; }));
        if (!removed) await io.wait();
      }
      // Its lock is held by a copy that died: the chat is gone, so nothing is left to write there.
      if (!removed) await io.remove(queuePath(b, chat));
    }
  }

  /** The chats of a bot that have a queue file (it may be empty), by the file names' chat ids. */
  async function chats(b) {
    const r = await exec("sh", ["-c", 'ls "$1" 2>/dev/null; true', "sh", S.stateDir(b)]);
    return r.stdout.split("\n").map((n) => /^queue-(.+)\.json\r?$/.exec(n)?.[1]).filter(Boolean);
  }

  /**
   * Sends what waits in any chat of any of `bots`, shown or not: call it on a timer. `status(b, chat)`:
   * store.statusOf. While nothing waits nothing is started: each bot's folder is listed once, and
   * after that only files are read. Returns what was tried, as `pump` answers it, with b and chat.
   */
  async function pumpAll(bots, { status, alive } = {}) {
    const out = [];
    for (const b of bots) {
      try {
        if (!listed.has(b.slug)) { for (const chat of await chats(b)) note(b.slug, chat); listed.add(b.slug); }
      } catch {}
      for (const chat of new Set([...(known.get(b.slug) ?? []), ...marks.of(b.slug)])) {
        try {
          const q = await list(b, chat), head = next(q);
          if (!head) continue;
          // What plainly waits for the chat to be free needs no lock and no look at the session.
          const at = status(b, chat);
          if (q.items.every((i) => i.state === "waiting" || (i.lost && i !== head)) && (q.paused || passed(head) || held(head) || !FREE.includes(at))) continue;
          out.push({ b, chat, ...(await pump(b, chat, { status: at, alive })) });
        } catch (e) { out.push({ b, chat, why: "failed", error: e }); }
      }
    }
    return out;
  }

  return { me, chats, list, add, edit, hold, keep, remove, move, pump, pumpAll, sendNow, resend, reconcile, stop, resume, drop };
}

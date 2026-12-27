// Deleting with an Undo, so that nothing hangs on the screen that was pressed: the delete is written
// down at the press, with its time; every list leaves it out from then on; Undo takes the mark away;
// and the sweep (keeper.js) makes it final later, whether or not anything is open.
//
//   a bot           bot.json gets `deletedAt`: no list has it. Nothing of it is moved or left until
//                   the sweep, so Undo has nothing to put together again
//   an automation   automations/<file>  ->  automations/.deleted-<time>-<file>
//                   (names that begin with "." are no automations: not listed, never run)
//   a chat          bot.json `chats`    ->  bot.json `deleted`, with `deletedAt` and where it stood
//
// Making one final is claimed first, by one write that an Undo would need too, so that exactly one
// of the two gets it, whichever copy of the mod presses or sweeps and whatever its clock says:
//
//   an automation   the mark is renamed to .gone-<time>-<file>, then removed
//   a chat          its entry gets `final`, and only then goes what belongs to it

import { exec } from "./win.js";
import { notify, readTextFile, setShared, shared, writeTextFile } from "herdr";
import * as S from "./store.js";
import * as G from "./groups.js";
import * as F from "./folders.js";

/** How long a delete can be undone before the sweep makes it final. */
export const KEEP = 60000;

// Set while something may be waiting to be made final, so that nobody looks for nothing.
const WAITING = "bots.deleted";
export const pending = () => Boolean(shared(WAITING));
const folder = (b) => `${b.home}/automations`;
const markOf = (b, key, at) => `${folder(b)}/.deleted-${at}-${key}`;
const MARK = /^\.deleted-(\d+)-(.+\.json)$/;
const GONE = "It is already gone for good.";
const LATE = "The time to undo it is over.";
/** Is it too late to undo a delete pressed `at`? */
export const expired = (at, now = Date.now()) => now - at >= KEEP;
const read = async (path) => { try { return JSON.parse((await readTextFile(path)) ?? "null"); } catch { return null; } };
const ran = (r, what) => { if (r.code !== 0) throw new Error(r.stderr.trim() || what); };

// ---- automations ----

export async function deleteAutomation(b, a, at) {
  setShared(WAITING, at);
  ran(await exec("mv", ["-f", "--", `${folder(b)}/${a.file}`, markOf(b, a.file, at)]), "Couldn't delete it.");
  // Said again once it is written: a sweep that looked in between has nothing to say about it.
  setShared(WAITING, at + 0.5);
}

/** What can still be brought back: [{ key (the file), at, name }]. `listed`: store.listDirs's answer. */
export async function deletedAutomations(b, listed = null) {
  const dir = folder(b), files = (listed?.has(dir) ? listed : await S.listDirs([dir]))?.get(dir) ?? [];
  const marks = files.map((f) => MARK.exec(f.file)).filter(Boolean);
  return Promise.all(marks.map(async ([name, at, key]) => ({ key, at: Number(at), name: String((await read(`${dir}/${name}`))?.name ?? key.replace(/\.json$/, "")) })));
}

// $1 the mark, $2 the folder, $3 the file it was. Never over one made since under the same name.
// Prints the name it has now.
const BACK = 'n=1; to="$2/$3"; while [ -e "$to" ]; do n=$((n+1)); to="$2/${3%.json}-$n.json"; done; mv -- "$1" "$to" && printf %s "${to##*/}"';

/**
 * Brings one back and returns its file's name, another one when its own has been taken since. What
 * fell due while it was deleted is not run.
 */
export async function restoreAutomation(b, { key, at }, now = Date.now()) {
  if (expired(at, now)) throw new Error(LATE);
  const mark = markOf(b, key, at), raw = await readTextFile(mark);
  if (raw == null) throw new Error(GONE);
  // A sweep can claim the mark at any step from here on.
  const taken = async (e) => ((await readTextFile(mark)) == null ? new Error(GONE) : e);
  // Its schedule starts from now: runDue() counts a file it has not seen from the moment it sees it.
  if ((await readTextFile(`${folder(b)}/${key}`)) == null) {
    await S.update(`${S.stateDir(b)}/schedule.json`, (now) => (now && key in now ? Object.fromEntries(Object.entries(now).filter(([k]) => k !== key)) : undefined), {});
  }
  // A one-time reminder whose time passed meanwhile would run at once, however late: it comes back off.
  let data = null;
  try { data = JSON.parse(raw); } catch {}
  const due = data?.at ? Date.parse(String(data.at)) : NaN;
  if (due > at && due <= now) {
    try { await writeTextFile(mark, `${JSON.stringify({ ...data, enabled: false }, null, 2)}\n`, raw); }
    catch (e) { throw await taken(e); }
  }
  const r = await exec("sh", ["-c", BACK, "sh", mark, folder(b), key]);
  if (r.code !== 0) throw await taken(new Error(r.stderr.trim() || "Couldn't bring it back."));
  return r.stdout.trim() || key;
}

// ---- bots ----

// An Undo that took the deletion and never finished (the app closed) is let go after this long.
const STUCK = 60000;
/** Writes `as` into the record of the deletion made at `at`, unless the other side has it. True: it is ours. */
async function take(slug, at, as) {
  const path = S.deletionPath(slug), raw = await readTextFile(path);
  let record = null;
  try { record = JSON.parse(raw ?? "null"); } catch {}
  if (record?.at !== at) return false;
  if (record.final) return Boolean(as.final); // a sweep cut short is finished
  if (record.undoing && as.final) return false;
  try { await writeTextFile(path, JSON.stringify({ at, ...as }) + "\n", raw); } catch { return false; }
  return true;
}

/** Marks the bot deleted and ends what it runs; the sweep takes it out of its groups and moves its folder. */
export async function deleteBot(b, at) {
  setShared(WAITING, at);
  await exec("mkdir", ["-p", S.stateDir(b)]);
  await S.put(S.deletionPath(b.slug), JSON.stringify({ at }) + "\n"); // before the mark: it counts with this
  await S.saveMeta(b, { deletedAt: at });
  setShared(WAITING, at + 0.5);
  await S.endBot(b);
}

/** What can still be brought back: [{ key (the bot), at, name }]. */
export const deletedBots = async () => (await S.listBots({ deleted: true })).map((b) => ({ key: b.slug, at: b.deletedAt, name: b.name }));

export async function restoreBot({ key, at }, now = Date.now(), { late = false } = {}) {
  if (!late && expired(at, now)) throw new Error(LATE);
  const b = await S.readBot(key);
  if (!b || b.deletedAt !== at) throw new Error(GONE);
  // Taken for the Undo, unless the sweep has taken it: one of the two, never both.
  if (!(await take(key, at, { undoing: now }))) throw new Error(GONE);
  // Schedules count from now: what fell due while it was gone is not run. A one-time reminder is as
  // it was, and waits as for a paused bot. (Before the bot is listed again.)
  await S.update(`${S.stateDir(b)}/schedule.json`, (had) => (had ? {} : undefined), null);
  // Its name may have gone to a bot made meanwhile: two of one name can't be told apart in a room.
  // (Without itself: the same Undo from another window may have brought it back already.)
  const names = new Set((await S.listBots()).filter((x) => x.slug !== key).map((x) => x.name.toLowerCase())), was = b.name;
  let name = was;
  for (let n = 2; names.has(name.toLowerCase()); n++) name = `${was} ${n}`;
  await S.saveMeta(b, { deletedAt: undefined, ...(name === was ? {} : { name }) });
  await exec("rm", ["-f", "--", S.deletionPath(key)]);
  if (name === was) return null;
  await S.brief(b);
  return name;
}

// The version before knows no deletion and can use a bot deleted here. Deleting ends what the bot
// runs, so its memory or a chat written well after that was that version's.
const ENDING = 5 * 60000;
async function usedSince(b, now) {
  const minutes = Math.floor((now - b.deletedAt - ENDING) / 60000);
  if (minutes <= 0) return false;
  const paths = [`${b.home}/MEMORY.md`, `${b.home}/SOUL.md`, `${b.home}/memory`];
  for (const c of [...S.allChats(b), ...S.entries(b.closed)]) {
    const path = c.session ? await S.sessionFile(c.session).catch(() => null) : null;
    if (path) paths.push(path);
  }
  const r = await exec("sh", ["-c", 'n=$1; shift; find "$@" -type f -mmin -"$n" 2>/dev/null | head -n 1', "sh", String(minutes), ...paths]);
  return Boolean(r.stdout.trim());
}

// ---- chats ----

export async function deleteChat(b, id, at) {
  if (id === S.HOME) return;
  setShared(WAITING, at);
  await S.saveMeta(b, (now) => {
    const chats = S.entries(now.chats), where = chats.findIndex((c) => c.id === id);
    if (where < 0) return {};
    return { chats: chats.filter((_, i) => i !== where), deleted: [...S.entries(now.deleted).filter((c) => c.id !== id), { ...chats[where], deletedAt: at, was: where }] };
  });
  setShared(WAITING, at + 0.5);
}

/** What can still be brought back: [{ key (the chat), at, name }]. `b` as bot.json is now. */
export const deletedChats = (b) => S.entries(b.deleted).filter((c) => !c.final).map((c) => ({ key: c.id, at: c.deletedAt, name: c.title }));

export async function restoreChat(b, { key, at }, now = Date.now()) {
  let why = null;
  await S.saveMeta(b, (meta) => {
    const c = S.entries(meta.deleted).find((x) => x.id === key && x.deletedAt === at);
    why = !c ? GONE : c.final || expired(at, now) ? LATE : null;
    if (why) return {};
    const { deletedAt: _at, was, ...chat } = c, chats = [...S.entries(meta.chats)];
    chats.splice(Math.min(was ?? chats.length, chats.length), 0, chat);
    return { chats, deleted: S.entries(meta.deleted).filter((x) => x.id !== key || x.deletedAt !== at) };
  });
  if (why) throw new Error(why);
}

// ---- making it final ----

// Without a keeper's `forget` (queued messages, drafts, requests), only the chat itself goes.
const plainly = (_b, _chats, end) => end();
const same = (x, c) => x.id === c.id && x.deletedAt === c.deletedAt;

// The claim on a chat: false when it has been undone. From here on no Undo takes it.
async function claim(b, c) {
  let mine = false;
  await S.saveMeta(b, (meta) => {
    mine = S.entries(meta.deleted).some((x) => same(x, c));
    return mine ? { deleted: S.entries(meta.deleted).map((x) => (same(x, c) ? { ...x, final: true } : x)) } : {};
  });
  return mine;
}

/**
 * Removes what was deleted more than KEEP ago, for every bot, as bot.json and the folders are now.
 * `forget(b, chats, end, all)` calls `end()` once nothing is on its way into the chat. A claimed one that
 * could not be removed, or whose sweep was cut short, is finished the next time.
 */
export async function sweep(bots, { now = Date.now(), forget = plainly } = {}) {
  const was = shared(WAITING);
  const listed = await S.listDirs(bots.map(folder));
  let left = listed ? 0 : 1;
  // (`bots`, the listed ones, don't have the deleted: they are looked up here.)
  const gone = await S.listBots({ deleted: true });
  for (const b of gone) {
    if (!expired(b.deletedAt, now)) { left++; continue; }
    try {
      // (Not one whose removal is half done.)
      if (!(await S.deletion(b.slug))?.final && (await usedSince(b, now))) {
        await restoreBot({ key: b.slug, at: b.deletedAt }, now, { late: true });
        notify({ title: `${b.name} is back: it was used after it was deleted`, body: "Delete it again if you meant to.", level: "info" });
        continue;
      }
      // Claimed first: an Undo pressed from here on is too late, and nothing of the bot is half gone.
      if (!(await take(b.slug, b.deletedAt, { final: true }))) {
        const record = await S.deletion(b.slug);
        if (record?.undoing && now - record.undoing > STUCK) await exec("rm", ["-f", "--", S.deletionPath(b.slug)]);
        left++; continue;
      }
      await G.botLeft(b, await S.listBots({ all: true }));
      if ((await F.readFolders()).some((f) => f.keys.includes(b.slug))) await F.changeFolders((list) => F.fileInto(list, b.slug, null));
      // What waits for it goes with it: queued messages, drafts, attached copies.
      const chats = [...S.allChats(b), ...S.entries(b.closed), ...S.entries(b.deleted)].map((c) => c.id);
      await forget(b, chats, () => S.removeBot(b), true);
    } catch { left++; }
  }
  for (const b of bots) {
    for (const f of listed?.get(folder(b)) ?? []) {
      const path = `${folder(b)}/${f.file}`, m = MARK.exec(f.file);
      let gone = f.file.startsWith(".gone-") ? path : null;
      if (m) {
        if (!expired(Number(m[1]), now)) { left++; continue; }
        // The claim: when an Undo has the file, there is nothing to rename.
        const to = `${folder(b)}/.gone-${m[1]}-${m[2]}`;
        if ((await exec("mv", ["-f", "--", path, to])).code === 0) gone = to;
        else left++;
      }
      if (gone && (await exec("rm", ["-f", "--", gone])).code !== 0) left++;
    }
    // (`bots` may have been read before a delete or an Undo.)
    const fresh = await S.readBot(b.slug);
    if (!fresh) { left++; continue; }
    for (const c of S.entries(fresh.deleted)) {
      if (!c.final && !expired(c.deletedAt, now)) { left++; continue; }
      try {
        if (!(await claim(fresh, c))) continue;
        await forget(fresh, c.id, () => S.removeChat(fresh, c.id));
        // Last: until here the entry says that there is something to finish.
        await S.saveMeta(fresh, (meta) => ({ deleted: S.entries(meta.deleted).filter((x) => !same(x, c)) }));
      } catch { left++; }
    }
  }
  // (Not if another delete came in meanwhile.)
  if (!left && was && shared(WAITING) === was) setShared(WAITING, null);
}

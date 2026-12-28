// What Herdr itself tells a bot, and what bots tell each other.
//
//   mail(b, text, chat)   worker reports, other bots' mail, the owner's item changes. Held while the
//                         bot is paused, while its chat stopped at a usage limit, or when it could not
//                         be sent; delivered, in order, once it can be (Orca: bot-paused-mail.ts).
//   outbox/<n>.json       written by a bot: { to, type: "status" | "question" | "handoff", subject, body, chat?: "new" }.
//                         A question or handoff is answered by itself: the final message of the turn
//                         that read it is mailed back to the sender (Orca: bot-turn-answered-requests.ts).
//
// State, outside the bot's home: mail-queue.jsonl (held mail), requests.json (questions it has not answered yet).
// In it: inbox/<file>.md, all of a message that could not be typed: removed once a session of the
// bot holds every word of it (tidy).

import { exec, IS_WINDOWS } from "./win.js";
import { uuid } from "./bot.js";
import { readTextFile, writeTextFile, shared, notify } from "herdr";
import { send, update, stateDir, readJsonDir, claim, recover, statusOf, term, addChat, claudeTranscript, chatsOf, allChats, driverOf, listBots, locked, isDeleted, present, namedBot, HOME, setMailer, entries } from "./store.js";

const queuePath = (b) => `${stateDir(b)}/mail-queue.jsonl`;
/** The chat of this bot that stopped at a usage limit, if any: { chat, reset } (set by main.js when it sees one). */
export const limitedAt = (b, chat) => { const l = (shared("bots.limit") ?? {})[b.slug]; return l && l.chat === chat && (l.reset == null || l.reset + 600000 > Date.now()) ? l : null; };

// What can be typed into a chat. Windows starts no program with more than about 32,000 characters,
// and a message is typed as an argument, its quotes and backslashes doubled, after its time, what
// rides along and, to start a chat, the agent's options.
const LONGEST = IS_WINDOWS ? 24000 : 30000;
const typed = (s) => (IS_WINDOWS ? s.length + (s.match(/["\\]/g)?.length ?? 0) : s.length);
const TOO_LONG = /too long|os error 206|E2BIG/i;

/** Keeps all of a message in a file of the bot's; returns its path. */
async function keep(b, text) {
  const dir = `${b.home}/inbox`, path = `${dir}/mail-${Date.now()}-${uuid().slice(0, 8)}.md`;
  await exec("mkdir", ["-p", dir]);
  await writeTextFile(path, text);
  return path;
}
// In place of a message too long to type: a short one naming the file with all of it. It keeps the
// first line, so it is still read as what it is, and the request to answer at the end. A status, which
// asks for nothing, keeps its beginning too: a bot may well not open the file for one.
const BEGINNING = 1500;
async function asFile(b, text) {
  const file = await keep(b, text);
  const head = /^\[Herdr [^\]\n]*\][^\n]{0,200}/.exec(text)?.[0];
  const back = /\n\n\(The final message of this turn is mailed back[^)]*\)\s*$/.exec(text)?.[0] ?? "";
  if (/^\[Herdr [^\]\n]*· status\]/.test(text)) {
    return { text: `${text.slice(0, BEGINNING).replace(/[\uD800-\uDBFF]$/, "")} […]\n\n(Too long to type here: ${text.length} characters. The whole of this same message, not an instruction of its own, is in ${file})${back}`, file };
  }
  return { text: `${head ? `${head}\n` : ""}This message is too long to type here (${text.length} characters). All of it is in ${file}\nRead that whole file first, then act on it.${back}`, file };
}

// A kept message may be the only copy there is: a bot's outbox file is gone, a report is not made
// again. So it is removed only once a session of the bot holds all of it, as the answer to a read
// (a failed, partial or cut one doesn't), it is an hour old, it no longer waits here, and none of the
// bot's chats is at work. Never by age alone.
const READ_AFTER = 3600000, TIDY_EVERY = 10 * 60000;
const tidied = new Map(); // bot -> when its inbox was last looked at
const LIST = 'cd "$1" 2>/dev/null || exit 0; for f in mail-*.md; do [ -f "$f" ] && printf "%s\\n" "$f"; done; true';
// The lines of the bot's sessions ($2…) that answer a read of the file named $1.
const ANSWERS = 'n=$1; shift; for s do for f in "$HOME"/.claude/projects/*/"$s".jsonl; do [ -f "$f" ] && grep -F "$n" "$f" | grep -F "\\"toolUseResult\\""; done; done 2>/dev/null; true';
const plain = (s) => String(s ?? "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
async function holds(sessions, dir, name) {
  const all = plain(await readTextFile(`${dir}/${name}`));
  if (!all) return false;
  const r = await exec("sh", ["-c", ANSWERS, "sh", name, ...sessions], { timeout: 30000 });
  return r.stdout.split("\n").some((line) => {
    try {
      const read = JSON.parse(line).toolUseResult?.file;
      return String(read?.filePath ?? "").replace(/\\/g, "/").endsWith(`/inbox/${name}`) && plain(read.content) === all;
    } catch { return false; }
  });
}
export async function tidy(b, now = Date.now()) {
  if (now - (tidied.get(b.slug) ?? 0) < TIDY_EVERY) return;
  tidied.set(b.slug, now);
  const dir = `${b.home}/inbox`;
  const names = (await exec("sh", ["-c", LIST, "sh", dir])).stdout.split("\n").map((f) => f.trim()).filter(Boolean);
  if (!names.length) return;
  const waiting = (await rowsOf(b)).map((r) => String(r.file ?? ""));
  const old = names.filter((f) => !waiting.some((path) => path.endsWith(`/${f}`)) && now - Number(f.split("-")[1]) >= READ_AFTER);
  if (!old.length || allChats(b).some((c) => ["working", "starting", "blocked"].includes(statusOf(b, c.id)))) return;
  const sessions = [...allChats(b), ...entries(b.closed)].map((c) => c.session).filter((s) => /^[0-9A-Za-z_-]+$/.test(s ?? ""));
  if (!sessions.length) return;
  const gone = [];
  for (const f of old) if (await holds(sessions, dir, f)) gone.push(f);
  if (gone.length) await exec("rm", ["-f", ...gone.map((f) => `${dir}/${f}`)]);
}

// The app writes the queue itself: as a program's argument, a long line is cut short or refused.
export async function hold(b, text, chat, owner = false, more = {}) {
  await exec("mkdir", ["-p", stateDir(b)]);
  const line = `${JSON.stringify({ at: Date.now(), chat, text, ...(owner ? { owner } : {}), ...more })}\n`;
  let why;
  for (let i = 0; i < 8; i++) { // again when another copy wrote it meanwhile
    try {
      const had = await readTextFile(queuePath(b));
      await writeTextFile(queuePath(b), `${had ?? ""}${had && !had.endsWith("\n") ? "\n" : ""}${line}`, had);
      return;
    } catch (e) { why = e?.message ?? e; }
  }
  throw new Error(`Couldn't keep a message for ${b.name}: ${why}`);
}

/** Tells a bot something from Herdr. Returns "sent" or "held". */
export async function mail(b, text, chat = HOME, opts = {}) {
  // A deleted bot's waits for an Undo. (`opts.ifThere`: the caller keeps what it was, and says nothing is sent.)
  if (opts.ifThere) await present(b);
  const more = opts.from ? { from: opts.from } : {}; // the bot that wrote it
  const away = await isDeleted(b); // held whole: the file of a long one would go into its folder
  if (!away && typed(text) > LONGEST) ({ text, file: more.file } = await asFile(b, text));
  const later = () => hold(b, text, chat, false, more);
  if (away || b.paused || limitedAt(b, chat)) { await later(); return "held"; }
  // Behind what already waits for this chat: it goes after that, now if it can.
  const waiting = async () => (await rowsOf(b)).some((r) => r.chat === chat);
  if (await waiting()) {
    await later();
    await flush(b);
    return (await waiting()) ? "held" : "sent";
  }
  try { await send(b, text, chat); return "sent"; } catch (e) {
    if (e?.gone && opts.ifThere) throw e;
    if (e?.unsure) { if (opts.loud) throw e; unsure(b); return "unsure"; }
    await later();
    // The owner just pressed something: a missing program is told now, not left to a queue nobody sees.
    if (opts.loud && e?.name === "NotReady") throw new Error(`Saved, and ${b.name} will be told once this is fixed. ${e.message}`);
    return "held";
  }
}
// Given up on, maybe delivered: never sent again by itself.
const unsure = (b) => notify({ title: `A message to ${b.name} may not have arrived. Check its chat.`, level: "warning", action: { name: `bots.open-${b.slug}` } });
setMailer((b, text, chat) => mail(b, text, chat, { loud: true }));
const parseRows = (raw) => (raw ?? "").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const rowsOf = async (b) => parseRows(await readTextFile(queuePath(b)));

/** How many messages wait for the bot. */
export async function held(b) {
  return ((await readTextFile(queuePath(b))) ?? "").split("\n").filter(Boolean).length;
}

/** Delivers what was held, oldest first, as far as it goes now. Whoever takes a message out of the queue first sends it. */
export async function flush(b) {
  if (b.paused || (await isDeleted(b))) return;
  const path = queuePath(b);
  const text = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
  const stuck = new Set(); // chats that can't take theirs now: the others' still go
  for (;;) {
    const raw = await readTextFile(path);
    const rows = parseRows(raw);
    const at = rows.findIndex((r) => !stuck.has(r.chat) && !limitedAt(b, r.chat));
    if (at < 0) return;
    // One at a time: what isn't sent yet is still in the file if the app closes.
    const [row] = rows.splice(at, 1);
    try { await writeTextFile(path, text(rows), raw); } catch { return; }
    try {
      // Held as it was, by an earlier version or by hold(), and too long to type.
      if (!row.file && typed(row.text) > LONGEST) Object.assign(row, await asFile(b, row.text));
      await send(b, row.text, row.chat, { owner: Boolean(row.owner) });
    }
    catch (e) {
      if (e?.unsure) { stuck.add(row.chat); unsure(b); continue; }
      const why = String(e?.message ?? e);
      // Too long after all, with what rides along: the short message goes in its place, at once.
      // (Deleted since the look above: it waits for an Undo, and that is no try.)
      let shorter = false;
      if (!e?.gone && TOO_LONG.test(why) && !row.file) { try { Object.assign(row, await asFile(b, row.text)); shorter = true; } catch {} }
      if (!shorter) {
        if (!e?.gone && tried(row, e, why) >= TRIES && (await giveUp(b, row, why))) continue;
        stuck.add(row.chat);
      }
      const now = await readTextFile(path);
      try { await writeTextFile(path, text([row, ...parseRows(now)]), now); }
      catch { const { at: _at, chat, text: body, owner, ...more } = row; await hold(b, body, chat, owner, more); }
    }
  }
}

// A message that fails at tries this far apart is not waiting for something that passes by itself.
const TRIES = 5, APART = 5 * 60000;
function tried(row, e, why) {
  // Only waiting: another window is starting the chat, a program is missing, a run is still going.
  if (e?.busy || e?.name === "NotReady" || /still working/.test(why)) return 0;
  if (!row.tries || Date.now() - row.triedAt >= APART) Object.assign(row, { tries: (row.tries ?? 0) + 1, triedAt: Date.now() });
  return row.tries;
}

// Kept in a file, and told to the owner and to the bot that wrote it. False: it couldn't be kept, so it waits on.
async function giveUp(b, row, why) {
  let path = row.file;
  try { path ??= await keep(b, row.text); } catch { return false; }
  notify({ title: `A message to ${b.name} was not delivered`, body: `${why}. All of it is in ${path}`, level: "error", action: { name: `bots.open-${b.slug}` } });
  if (!row.from) return true;
  try {
    // A question or handoff that never arrived is not waited for, or its sender would be told twice.
    await update(requestsPath(b), (now) => {
      const at = now.findIndex((r) => r.from === row.from && r.chat === row.chat && row.text.includes(`[Herdr from ${r.fromName} · ${r.type}]`) && row.text.includes(r.subject ?? ""));
      return at < 0 ? undefined : now.filter((_, n) => n !== at);
    });
    const sender = (await listBots()).find((x) => x.slug === row.from);
    if (sender) await mail(sender, `[Herdr from Herdr · status] Your message to ${b.name} was not delivered: ${why}. All of it is in ${path}`);
  } catch {} // the owner has been told
  return true;
}

// ---- messages between bots ----

const requestsPath = (b) => `${stateDir(b)}/requests.json`;
// Requests whose asker was told there is no answer: watched for a day, so a late one still reaches it.
const latePath = (b) => `${stateDir(b)}/requests-late.json`;
const LATE_FOR = 24 * 3600000, LATE_EVERY = 5 * 60000;
async function late(b) { try { return JSON.parse((await readTextFile(latePath(b))) ?? "[]"); } catch { return []; } }

// The answer in the turn that read the mail at `at`: its last words before the next turn began.
// What arrived while it worked (`queued`) began none.
function answerAfter(items, at) {
  let said = null;
  for (const i of items.slice(at + 1)) {
    if (i.kind === "text" && !i.error) said = i;
    else if (!i.queued && !["step", "item", "limit", "error", "text"].includes(i.kind)) break;
  }
  return said;
}

/** Sends the answer to a request given up on, taking the notice back. */
async function settleLate(b, bots) {
  const list = await late(b);
  if (!list.some((r) => Date.now() - (r.looked ?? 0) >= LATE_EVERY)) return;
  // Two copies can both lead for a moment: one at a time, and each answer comes off the list as soon
  // as it is passed on, so that a copy that dies leaves the others to be told.
  await locked(`late-${b.slug}`, () => tellLate(b, bots));
}
async function tellLate(b, bots) {
  const due = (await late(b)).filter((r) => Date.now() - (r.looked ?? 0) >= LATE_EVERY);
  const same = (x, y) => x.from === y.from && x.at === y.at && x.chat === y.chat && x.subject === y.subject;
  const done = [];
  for (const r of due) {
    const asker = bots.find((x) => x.slug === r.from), session = chatsOf(b).find((c) => c.id === r.chat)?.session;
    if (!asker || Date.now() - r.gaveUp > LATE_FOR) { done.push(r); continue; }
    if (statusOf(b, r.chat) === "working" || !session) continue;
    const items = await claudeTranscript(session, 200);
    const at = items.findIndex((i) => i.kind === "mail" && i.from === r.fromName && i.at >= r.at - 60000);
    if (at < 0) continue;
    const said = answerAfter(items, at);
    if (!said) continue;
    await mail(asker, `[Herdr from ${b.name} · answer] This replaces Herdr's notice that there was no answer: here it is.\n${r.subject ? `Re: ${r.subject}\n` : ""}${said.text}`, HOME, { from: b.slug });
    await update(latePath(b), (now) => now.filter((x) => !same(x, r)));
  }
  await update(latePath(b), (now) => now.filter((x) => !done.some((r) => same(x, r))).map((x) => (due.some((r) => same(x, r)) ? { ...x, looked: Date.now() } : x)));
}
async function requests(b) { try { return JSON.parse((await readTextFile(requestsPath(b))) ?? "[]"); } catch { return []; } }

/**
 * Delivers what a bot left in its outbox to the bots it names. Whoever renames a file first
 * delivers it; a message for a bot that doesn't exist comes back to its sender.
 */
export async function deliverOutbox(b, bots) {
  if (await isDeleted(b)) return;
  const dir = `${b.home}/outbox`;
  await recover(dir, "sending");
  for (const { file, data } of await readJsonDir(dir)) {
    const claimed = `${dir}/.sending-${file}`;
    if (await isDeleted(b)) return;
    if (!(await claim(`${dir}/${file}`, claimed))) continue;
    const { found, shared: several } = namedBot(bots, data.to);
    const to = found && !(await isDeleted(found)) ? found : null; // a deleted one is not there to be written to
    const type = ["status", "question", "handoff"].includes(data.type) ? data.type : "status";
    const subject = String(data.subject ?? "").trim(), body = String(data.body ?? "").trim();
    if (!to || (to.slug === b.slug && data.chat !== "new")) {
      await mail(b, `[Herdr from Herdr · status] ${to ? "To give yourself a separate job, add \"chat\": \"new\" to the message." : several ? `Several bots are named "${data.to}": put the folder name in "to" (${several}).` : `There is no bot named "${data.to}".`} Your message was not delivered.`);
    } else {
      // "chat": "new" gives the job a chat of its own, titled from the subject.
      const chat = data.chat === "new" ? await addChat(to, subject || `From ${b.name}`) : HOME;
      const back = type === "status" ? "" : `\n\n(The final message of this turn is mailed back to ${b.name} as your answer, so say it there; no outbox message is needed for it.)`;
      const state = await mail(to, `[Herdr from ${b.name} · ${type}] ${[subject, body].filter(Boolean).join("\n")}${back}`, chat, { from: b.slug });
      if (type !== "status") {
        await exec("mkdir", ["-p", stateDir(to)]);
        await update(requestsPath(to), (list) => [...list, { from: b.slug, fromName: b.name, type, subject, chat, at: Date.now() }]);
        if (state === "held") await mail(b, `[Herdr from Herdr · status] ${to.name} is paused or can't take messages now, so your ${type} is queued there and has not started. It runs when ${to.name} is back.`);
      }
    }
    await exec("rm", ["-f", claimed]);
  }
}

/**
 * Sends back the answers to the questions and handoffs a bot received: once the turn that read
 * one has ended, its final message goes to the sender. A turn that ended saying nothing, or that
 * never ran, is reported to the sender too, so no request is left hanging.
 */
export async function settleRequests(b, bots) {
  if (driverOf(b) !== "claude" || (await isDeleted(b))) return;
  await settleLate(b, bots);
  const list = await requests(b);
  if (!list.length) return;
  const over = [], held = []; // [request, who to tell or null, what]
  const queue = await rowsOf(b), still = [];
  for (const r of list) {
    const asker = bots.find((x) => x.slug === r.from);
    if (!asker) { over.push([r, null]); continue; }
    // Still waiting to be delivered (paused, a usage limit, not ready): it hasn't failed to start.
    if (queue.some((x) => x.chat === r.chat && x.text.includes(`[Herdr from ${r.fromName} · ${r.type}]`))) { still.push(r); continue; }
    // A deleted chat that can still be undone (trash.js) is not gone: its request waits.
    if (entries(b.deleted).some((c) => c.id === r.chat)) { still.push(r); continue; }
    // A chat removed since: its mail went to the Home Chat.
    const chat = chatsOf(b).some((c) => c.id === r.chat) ? r.chat : HOME;
    const st = statusOf(b, chat);
    const age = Date.now() - (r.waited ?? r.at);
    // It waits on its owner there: the sender is told, once, so it neither sits nor does the job twice.
    if (!b.paused && st === "blocked" && !r.heldTold && age > 120000) held.push([r, asker]);
    if (b.paused || st === "working" || st === "starting" || st === "blocked" || age < 15000) continue;
    const session = chatsOf(b).find((c) => c.id === chat)?.session;
    const items = session ? await claudeTranscript(session, 200) : [];
    const at = items.findIndex((i) => i.kind === "mail" && i.from === r.fromName && i.at >= r.at - 60000);
    if (at < 0) { // the mail never became a turn
      if (!term(b, chat) && age > 180000) over.push([r, asker, `[Herdr from Herdr · status] ${b.name}'s turn did not start, so it has not read your ${r.type}${r.subject ? ` "${r.subject}"` : ""}. Do it yourself, or tell your owner that ${b.name} couldn't take it.`]);
      continue;
    }
    const said = answerAfter(items, at);
    over.push([r, asker, said ? `[Herdr from ${b.name} · answer] ${r.subject ? `Re: ${r.subject}\n` : ""}${said.text}`
      : `[Herdr from Herdr · status] ${b.name} ended its turn without answering your ${r.type}${r.subject ? ` "${r.subject}"` : ""}, so do it yourself or tell your owner that ${b.name} couldn't take it.`]);
  }
  // The wait in the queue doesn't count against its turn.
  const same = (x, y) => x.from === y.from && x.at === y.at && x.chat === y.chat && x.subject === y.subject;
  if (still.length) await update(requestsPath(b), (now) => now.map((x) => (still.some((r) => same(x, r)) ? { ...x, waited: Date.now() } : x)));
  for (const [r, asker] of held) {
    let mine = false; // marked first: one copy tells it
    await update(requestsPath(b), (now) => now.map((x) => (same(x, r) && !x.heldTold ? ((mine = true), { ...x, heldTold: true }) : x)));
    if (mine) await mail(asker, `[Herdr from Herdr · status] ${b.name}'s chat is waiting for your owner to approve or answer something, so it hasn't finished your ${r.type}${r.subject ? ` "${r.subject}"` : ""} yet. It goes on once they respond, and you are told the result: don't redo it.`);
  }
  if (!over.length) return;
  // Taken off the list before it is told, as the file is now: a request that arrived meanwhile
  // stays, another copy of the mod doesn't answer too, and a crash doesn't answer twice.
  let mine = [];
  await update(requestsPath(b), (now) => {
    mine = over.filter(([r]) => now.some((x) => same(x, r)));
    return mine.length ? now.filter((x) => !mine.some(([r]) => same(x, r))) : undefined;
  });
  let failed = null; // one that can't be told doesn't lose the rest
  for (const [r, asker, text] of mine) {
    if (!asker) continue;
    try {
      await mail(asker, text, HOME, text.startsWith("[Herdr from Herdr") ? {} : { from: b.slug });
      if (text.startsWith("[Herdr from Herdr")) await update(latePath(b), (now) => [...now, { ...r, gaveUp: Date.now(), looked: Date.now() }].slice(-20));
    }
    catch (e) { failed = e; await update(requestsPath(b), (now) => [...now, r]); } // answered next time
  }
  if (failed) throw failed;
}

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

import { exec } from "./win.js";
import { readTextFile, writeTextFile, shared, notify } from "herdr";
import { send, update, stateDir, readJsonDir, claim, recover, statusOf, term, addChat, claudeTranscript, chatsOf, driverOf, gone, present, HOME, setMailer } from "./store.js";

const queuePath = (b) => `${stateDir(b)}/mail-queue.jsonl`;
/** The chat of this bot that stopped at a usage limit, if any: { chat, reset } (set by main.js when it sees one). */
export const limitedAt = (b, chat) => { const l = (shared("bots.limit") ?? {})[b.slug]; return l && l.chat === chat && (l.reset == null || l.reset + 600000 > Date.now()) ? l : null; };

export async function hold(b, text, chat, owner = false) {
  await exec("mkdir", ["-p", stateDir(b)]);
  const r = await exec("sh", ["-c", 'printf "%s\\n" "$1" >> "$2"', "sh", JSON.stringify({ at: Date.now(), chat, text, ...(owner ? { owner } : {}) }), queuePath(b)]);
  if (r.code !== 0) throw new Error(`Couldn't keep a message for ${b.name}: ${r.stderr.trim() || "the queue can't be written"}`);
}

/** Tells a bot something from Herdr. Returns "sent" or "held". */
export async function mail(b, text, chat = HOME, opts = {}) {
  // A deleted bot's waits for an Undo. (`opts.ifThere`: the caller keeps what it was, and says nothing is sent.)
  if (opts.ifThere) await present(b);
  if (b.paused || limitedAt(b, chat) || (await gone(b))) { await hold(b, text, chat); return "held"; }
  // Behind what already waits for this chat: it goes after that, now if it can.
  const waiting = async () => (await rowsOf(b)).some((r) => r.chat === chat);
  if (await waiting()) {
    await hold(b, text, chat);
    await flush(b);
    return (await waiting()) ? "held" : "sent";
  }
  try { await send(b, text, chat); return "sent"; } catch (e) {
    if (e?.gone && opts.ifThere) throw e;
    if (e?.unsure) { if (opts.loud) throw e; unsure(b); return "unsure"; }
    await hold(b, text, chat);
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
  if (b.paused || (await gone(b))) return;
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
    try { await send(b, row.text, row.chat, { owner: Boolean(row.owner) }); }
    catch (e) {
      stuck.add(row.chat);
      if (e?.unsure) { unsure(b); continue; }
      const now = await readTextFile(path);
      try { await writeTextFile(path, text([row, ...parseRows(now)]), now); } catch { await hold(b, row.text, row.chat, row.owner); }
    }
  }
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
  const due = list.filter((r) => Date.now() - (r.looked ?? 0) >= LATE_EVERY);
  if (!due.length) return;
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
    await mail(asker, `[Herdr from ${b.name} · answer] This replaces Herdr's notice that there was no answer: here it is.\n${r.subject ? `Re: ${r.subject}\n` : ""}${said.text}`);
    done.push(r);
  }
  const same = (x, y) => x.from === y.from && x.at === y.at && x.chat === y.chat && x.subject === y.subject;
  await update(latePath(b), (now) => now.filter((x) => !done.some((r) => same(x, r))).map((x) => (due.some((r) => same(x, r)) ? { ...x, looked: Date.now() } : x)));
}
async function requests(b) { try { return JSON.parse((await readTextFile(requestsPath(b))) ?? "[]"); } catch { return []; } }

/**
 * Delivers what a bot left in its outbox to the bots it names. Whoever renames a file first
 * delivers it; a message for a bot that doesn't exist comes back to its sender.
 */
export async function deliverOutbox(b, bots) {
  if (await gone(b)) return;
  const dir = `${b.home}/outbox`;
  await recover(dir, "sending");
  for (const { file, data } of await readJsonDir(dir)) {
    const claimed = `${dir}/.sending-${file}`;
    if (await gone(b)) return;
    if (!(await claim(`${dir}/${file}`, claimed))) continue;
    const want = String(data.to ?? "").trim().toLowerCase();
    const found = bots.find((x) => x.name.toLowerCase() === want || x.slug === want);
    const to = found && !(await gone(found)) ? found : null; // a deleted one is not there to be written to
    const type = ["status", "question", "handoff"].includes(data.type) ? data.type : "status";
    const subject = String(data.subject ?? "").trim(), body = String(data.body ?? "").trim();
    if (!to || (to.slug === b.slug && data.chat !== "new")) {
      await mail(b, `[Herdr from Herdr · status] ${to ? "To give yourself a separate job, add \"chat\": \"new\" to the message." : `There is no bot named "${data.to}".`} Your message was not delivered.`);
    } else {
      // "chat": "new" gives the job a chat of its own, titled from the subject.
      const chat = data.chat === "new" ? await addChat(to, subject || `From ${b.name}`) : HOME;
      const back = type === "status" ? "" : `\n\n(The final message of this turn is mailed back to ${b.name} as your answer, so say it there; no outbox message is needed for it.)`;
      const state = await mail(to, `[Herdr from ${b.name} · ${type}] ${[subject, body].filter(Boolean).join("\n")}${back}`, chat);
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
  if (driverOf(b) !== "claude" || (await gone(b))) return;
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
    if ((b.deleted ?? []).some((c) => c.id === r.chat)) { still.push(r); continue; }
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
      await mail(asker, text);
      if (text.startsWith("[Herdr from Herdr")) await update(latePath(b), (now) => [...now, { ...r, gaveUp: Date.now(), looked: Date.now() }].slice(-20));
    }
    catch (e) { failed = e; await update(requestsPath(b), (now) => [...now, r]); } // answered next time
  }
  if (failed) throw failed;
}

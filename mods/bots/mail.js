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
import { readTextFile, writeTextFile, shared } from "herdr";
import { put, send, stateDir, readJsonDir, claim, statusOf, term, addChat, claudeTranscript, chatsOf, driverOf, HOME, setMailer } from "./store.js";

const queuePath = (b) => `${stateDir(b)}/mail-queue.jsonl`;
/** The chat of this bot that stopped at a usage limit, if any: { chat, reset } (set by main.js when it sees one). */
export const limitedAt = (b, chat) => { const l = (shared("bots.limit") ?? {})[b.slug]; return l && l.chat === chat && (l.reset == null || l.reset + 600000 > Date.now()) ? l : null; };

async function hold(b, text, chat) {
  await exec("mkdir", ["-p", stateDir(b)]);
  await exec("sh", ["-c", 'printf "%s\\n" "$1" >> "$2"', "sh", JSON.stringify({ at: Date.now(), chat, text }), queuePath(b)]);
}

/** Tells a bot something from Herdr. Returns "sent" or "held". */
export async function mail(b, text, chat = HOME) {
  if (b.paused || limitedAt(b, chat)) { await hold(b, text, chat); return "held"; }
  try { await send(b, text, chat); return "sent"; } catch { await hold(b, text, chat); return "held"; }
}
setMailer(mail);

/** How many messages wait for the bot. */
export async function held(b) {
  return ((await readTextFile(queuePath(b))) ?? "").split("\n").filter(Boolean).length;
}

/** Delivers what was held, oldest first, as far as it goes now. Whoever replaces the queue file first sends. */
export async function flush(b) {
  if (b.paused) return;
  const path = queuePath(b);
  const raw = await readTextFile(path);
  const rows = (raw ?? "").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  if (!rows.length) return;
  const ready = rows.filter((r) => !limitedAt(b, r.chat));
  if (!ready.length) return;
  const rest = rows.filter((r) => limitedAt(b, r.chat));
  try { await writeTextFile(path, rest.map((r) => JSON.stringify(r)).join("\n") + (rest.length ? "\n" : ""), raw); } catch { return; }
  for (let i = 0; i < ready.length; i++) {
    try { await send(b, ready[i].text, ready[i].chat); }
    catch { for (const r of ready.slice(i)) await hold(b, r.text, r.chat); return; } // still can't: they wait again
  }
}

// ---- messages between bots ----

const requestsPath = (b) => `${stateDir(b)}/requests.json`;
async function requests(b) { try { return JSON.parse((await readTextFile(requestsPath(b))) ?? "[]"); } catch { return []; } }

/**
 * Delivers what a bot left in its outbox to the bots it names. Whoever renames a file first
 * delivers it; a message for a bot that doesn't exist comes back to its sender.
 */
export async function deliverOutbox(b, bots) {
  const dir = `${b.home}/outbox`;
  for (const { file, data } of await readJsonDir(dir)) {
    const claimed = `${dir}/.sending-${file}`;
    if (!(await claim(`${dir}/${file}`, claimed))) continue;
    const want = String(data.to ?? "").trim().toLowerCase();
    const to = bots.find((x) => x.name.toLowerCase() === want || x.slug === want);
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
        const list = await requests(to);
        await exec("mkdir", ["-p", stateDir(to)]);
        await put(requestsPath(to), JSON.stringify([...list, { from: b.slug, fromName: b.name, type, subject, chat, at: Date.now() }]));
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
  const list = await requests(b);
  if (!list.length || driverOf(b) !== "claude") return;
  const left = [];
  for (const r of list) {
    const asker = bots.find((x) => x.slug === r.from);
    const st = statusOf(b, r.chat);
    const age = Date.now() - r.at;
    if (!asker) continue;
    if (b.paused || st === "working" || st === "starting" || st === "blocked" || age < 15000) { left.push(r); continue; }
    const session = chatsOf(b).find((c) => c.id === r.chat)?.session;
    const items = session ? await claudeTranscript(session, 200) : [];
    const at = items.findIndex((i) => i.kind === "mail" && i.from === r.fromName && i.at >= r.at - 60000);
    if (at < 0) { // the mail never became a turn
      if (!term(b, r.chat) && age > 180000) await mail(asker, `[Herdr from Herdr · status] ${b.name}'s turn did not start, so it has not read your ${r.type}${r.subject ? ` "${r.subject}"` : ""}. Do it yourself, or tell your owner that ${b.name} couldn't take it.`);
      else left.push(r);
      continue;
    }
    const said = [...items.slice(at + 1)].reverse().find((i) => i.kind === "text");
    if (said) await mail(asker, `[Herdr from ${b.name} · answer] ${r.subject ? `Re: ${r.subject}\n` : ""}${said.text}`);
    else await mail(asker, `[Herdr from Herdr · status] ${b.name} ended its turn without answering your ${r.type}${r.subject ? ` "${r.subject}"` : ""}, so do it yourself or tell your owner that ${b.name} couldn't take it.`);
  }
  if (left.length !== list.length) await put(requestsPath(b), JSON.stringify(left));
}

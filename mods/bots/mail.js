// What Herdr itself tells a bot, and what bots tell each other.
//
//   mail(b, text, chat)   worker reports, other bots' mail, the owner's item changes. Held while the
//                         bot is paused, while its chat stopped at a usage limit, or when it could not
//                         be sent; delivered, in order, once it can be (Orca: bot-paused-mail.ts).
//   outbox/<n>.json       written by a bot: { to, type: "status" | "question" | "handoff", subject, body, chat?: "new" | <a chat id of the target> }.
//                         A question or handoff is answered by itself: the final message of the turn
//                         that read it is mailed back to the sender as its answer (Orca:
//                         bot-turn-answered-requests.ts). Inside a group room, a request to another
//                         member lands in that member's chat of the same room, under the same post
//                         (groups.js `route`; Orca: bot-group-mail-root.ts, bot-group-request-chat.ts).
//                         Optional: "worker": true marks one a worker wrote (a worker may not hand a job away).
//
// A request that may not be sent is refused with one sentence that says what to do instead (Orca:
// bot-request-policy.ts): bots_disabled, bot_not_found, bot_chat_not_found, bot_paused, bot_self,
// bot_request_type, bot_request_worker. The refusal comes back to the sender as a status mail.
//
// State, outside the bot's home (stateDir):
//   mail-queue.jsonl      held mail: { at, chat, text }
//   requests.json         requests the bot received and has not answered yet:
//                         [{ id, from, fromName, type, subject, chat, askerChat, at, running?, answer?, result?, mailed? }]
//   request-cards.jsonl   one line per request the bot SENT, for the sending chat's transcript (a later line with the
//                         same id replaces an earlier one): { id, at, chat, to, toName, type: "question" | "handoff" | "status",
//                         subject, outcome: "sent" | "running" | "answered" | "unanswered" | "refused" | "queued",
//                         reason?, answer?, answeredAt? }   (Orca: shared/bots/bot-request-card.ts)
//   outbox-sent.json      ids of the outbox files already delivered (replay guard: a crash between claiming a
//                         file and removing it re-delivers only what was not sent)
//   question-note.json    { chat: owner messages sent there }, for the every-fifth-turn note below

import { exec } from "./win.js";
import { readTextFile, writeTextFile, shared, notify } from "herdr";
import { put, send, stateDir, readJsonDir, claim, statusOf, term, addChat, transcript, allChats, driverOf, HOME, setMailer, addRider } from "./store.js";
import { uuid } from "./bot.js";

const queuePath = (b) => `${stateDir(b)}/mail-queue.jsonl`;
const requestsPath = (b) => `${stateDir(b)}/requests.json`;
const cardsPath = (b) => `${stateDir(b)}/request-cards.jsonl`;
const sentPath = (b) => `${stateDir(b)}/outbox-sent.json`;
/** The chat of this bot that stopped at a usage limit, if any: { chat, reset } (set by main.js when it sees one). */
export const limitedAt = (b, chat) => { const l = (shared("bots.limit") ?? {})[b.slug]; return l && l.chat === chat && (l.reset == null || l.reset + 600000 > Date.now()) ? l : null; };
/** Bots can be switched off for the whole computer (Settings: Enable bots). */
export const botsEnabled = () => shared("bots.enabled") !== false;

const readJson = async (path, fallback) => { try { return JSON.parse((await readTextFile(path)) ?? "null") ?? fallback; } catch { return fallback; } };
const append = async (path, row) => exec("sh", ["-c", 'printf "%s\\n" "$1" >> "$2"', "sh", JSON.stringify(row), path]);

export async function hold(b, text, chat) {
  await exec("mkdir", ["-p", stateDir(b)]);
  await append(queuePath(b), { at: Date.now(), chat, text });
}

// Room hooks, set by groups.js: `route(b, to, data)` puts a member's request in the room it was made in;
// `mailed(b, chat, text)` attaches mail that reaches a member's room chat to the room's post.
let roomRoute = null, roomMailed = null;
export const setRoomHooks = (hooks) => { roomRoute = hooks.route ?? null; roomMailed = hooks.mailed ?? null; };

/** Tells a bot something from Herdr. Returns "sent" or "held". `opts.quiet`: not a room's own news (groups.js records it). */
export async function mail(b, text, chat = HOME, opts = {}) {
  let state = "sent";
  if (b.paused || limitedAt(b, chat)) { await hold(b, text, chat); state = "held"; }
  else { try { await send(b, text, chat); } catch { await hold(b, text, chat); state = "held"; } }
  if (!opts.quiet && String(chat).startsWith("g-")) { try { await roomMailed?.(b, chat, text, state); } catch {} }
  return state;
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

// ---- refusals (Orca: bot-request-policy.ts) ----

export const REQUEST_TYPES = ["status", "handoff", "question"];
const addressOf = (name) => (/\s/.test(name) ? JSON.stringify(name) : name);
const refuse = (code, message) => ({ code, message });
/** Why an outbox message names no bot here, listing who is. */
export function notFound(name, bots) {
  return refuse("bot_not_found", bots.length === 0
    ? `There is no bot named ${name} and no other bot on this computer, so do the work yourself or tell the asker who could.`
    : `There is no bot named ${name} on this computer (its bots: ${bots.map((x) => addressOf(x.name)).join(", ")}), so pick one of those or do the work yourself.`);
}
/** The rule a request breaks, or null: { code, message }. `ask`: { enabled, to, from, type, chat, worker, others }. */
export function refusalOf(ask) {
  const { to, from } = ask;
  if (!ask.enabled) return refuse("bots_disabled", "Bots are off on this computer, so do the work yourself.");
  if (!to) return notFound(ask.name, ask.others);
  if (ask.chat && ask.chat !== "new" && !allChats(to).some((c) => c.id === ask.chat)) return refuse("bot_chat_not_found", `${to.name} has no chat ${ask.chat}, so pick one of its chats, or "new" for a chat of its own.`);
  if (to.slug === from.slug && ask.chat !== "new") {
    return ask.worker ? refuse("bot_self", "That's the chat that started you, so report to it as usual.")
      : refuse("bot_self", 'You are already in that chat; nothing was sent. Do the work here, or send it to another of your chats with "chat": "<its id>" or "chat": "new".');
  }
  if (to.paused) return refuse("bot_paused", `${to.name} is paused, so do the work yourself or tell the asker to try again once its owner unpauses it.`);
  if (!REQUEST_TYPES.includes(ask.type)) return refuse("bot_request_type", 'A bot takes "type": "question" (it answers you), "handoff" (it takes over the job) or "status" (information with no job; refused while the other bot waits on your answer), so send it again as one of those.');
  if (ask.worker && ask.type === "handoff") return refuse("bot_request_worker", "Giving the job away is the call of the bot that started you, so report to it, or send a question or a status if you only need an answer or want to inform.");
  return null;
}
/** Why a request came back with no answer, for the sender to act on (Orca: botRequestUnansweredText). `why`: ended | failed | failed-continues | paused | deleted | new-chat | chat-deleted | withdrawn. */
export function unansweredText(r, bot, why, failure) {
  const failedTurn = `${bot.name}'s turn failed${failure ? `: ${failure}` : " with an error."}`;
  if (why === "failed-continues") return `${failedTurn} Your ${r.type} hasn't been handled yet; ${bot.name} continues on its own when the limit resets, so don't redo it.`;
  if (why === "ended" && r.type === "handoff") return `${bot.name} read your handoff and ended its turn without a reply; the job is still ${bot.name}'s, so don't redo it or call it dropped. Your owner's card reads that ${bot.name} has it.`;
  const what = why === "ended" ? `${bot.name} ended its turn without answering your ${r.type}`
    : why === "failed" ? `${failedTurn} It ended without answering your ${r.type}`
    : why === "new-chat" ? `${bot.name} started a new chat before it read your ${r.type}`
    : why === "withdrawn" ? `${bot.name}'s owner removed your ${r.type} before ${bot.name} read it`
    : why === "chat-deleted" ? `${bot.name}'s chat was deleted before it read your ${r.type}`
    : `${bot.name} was ${why} before it read your ${r.type}`;
  return `${what}, so do it yourself or tell your owner that ${bot.name} couldn't take it.`;
}
// What the sender reads beside an answer: the owner sees it on the request's card (Orca: botAnswerView).
const ON_THE_CARD = "Your owner already sees this answer on its card, so don't repeat, quote or summarize it. Write only what it doesn't say: what you do next with it, or where it conflicts with your own work, in one line; with nothing new, just do the next step.";

// ---- request cards ----

/** The cards of the requests a bot sent, oldest first, the newest line of each id winning. */
export async function requestCards(b) {
  const by = new Map();
  for (const l of ((await readTextFile(cardsPath(b))) ?? "").split("\n")) {
    if (!l.trim()) continue;
    try { const c = JSON.parse(l); by.set(c.id, { ...(by.get(c.id) ?? {}), ...c }); } catch {}
  }
  return [...by.values()].sort((x, y) => x.at - y.at);
}
async function card(b, row) { await exec("mkdir", ["-p", stateDir(b)]); await append(cardsPath(b), row); }
const updateCard = async (b, id, patch) => { const was = (await requestCards(b)).find((c) => c.id === id); if (was) await card(b, { ...was, ...patch }); };

// The chat a bot's outbox message was written in: the one working now (Home first), unless it says.
function senderChat(b, data) {
  const named = data.fromChat ?? data.from_chat;
  if (named && allChats(b).some((c) => c.id === named)) return named;
  const busy = allChats(b).filter((c) => ["working", "starting", "blocked"].includes(statusOf(b, c.id)));
  return (busy.find((c) => c.id === HOME) ?? busy[0])?.id ?? HOME;
}

// ---- messages between bots ----

const requests = (b) => readJson(requestsPath(b), []);
const saveRequests = async (b, list) => { await exec("mkdir", ["-p", stateDir(b)]); await put(requestsPath(b), JSON.stringify(list)); };

// A transcript is read for every agent whose conversation Herdr can read; the others answer by outbox.
const reads = (b) => driverOf(b) !== "screen";

/**
 * Delivers what a bot left in its outbox to the bots it names. Whoever renames a file first
 * delivers it; one that was claimed and not finished (a crash) is finished a minute later, without
 * sending twice what already went. A message that may not be sent comes back to its sender, saying why.
 */
export async function deliverOutbox(b, bots) {
  const dir = `${b.home}/outbox`;
  await finishStranded(b, bots, dir);
  for (const { file, data, raw } of await readJsonDir(dir)) {
    const claimed = `${dir}/.sending-${file}`;
    if (!(await claim(`${dir}/${file}`, claimed))) continue;
    await handle(b, bots, data, `${file}:${raw.length}:${raw.slice(0, 60)}`);
    await exec("rm", ["-f", claimed]);
  }
}
async function finishStranded(b, bots, dir) {
  const r = await exec("sh", ["-c", 'find "$1" -maxdepth 1 -name ".sending-*.json" -mmin +1 2>/dev/null; true', "sh", dir]);
  for (const path of r.stdout.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const raw = await readTextFile(path);
    let data = null;
    try { data = JSON.parse(raw ?? ""); } catch {}
    // `claim` renamed "<file>" to ".sending-<file>": the id is the one the first attempt made.
    if (data) await handle(b, bots, data, `${path.split("/").pop().replace(/^\.sending-/, "")}:${raw.length}:${raw.slice(0, 60)}`);
    await exec("rm", ["-f", path]);
  }
}
async function sentIds(b) { return readJson(sentPath(b), []); }
async function markSent(b, id) { await exec("mkdir", ["-p", stateDir(b)]); await put(sentPath(b), JSON.stringify([...(await sentIds(b)), id].slice(-300))); }

async function handle(b, bots, data, id) {
  if ((await sentIds(b)).includes(id)) return; // delivered before the crash
  const name = String(data.to ?? "").trim(), want = name.toLowerCase();
  const to = bots.find((x) => x.name.toLowerCase() === want || x.slug === want);
  const type = String(data.type ?? "status").trim().toLowerCase();
  const subject = String(data.subject ?? "").trim(), body = String(data.body ?? "").trim();
  const chatNew = data.chat === "new";
  const from = senderChat(b, data), rid = uuid().slice(0, 8), at = Date.now();
  const why = refusalOf({ enabled: botsEnabled(), to, from: b, type, chat: data.chat, worker: data.worker === true, name, others: bots.filter((x) => x.slug !== b.slug) });
  if (why) {
    await mail(b, `[Herdr from Herdr · status] ${why.message} Nothing was sent.`, from);
    if (REQUEST_TYPES.includes(type)) await card(b, { id: rid, at, chat: from, to: to?.slug ?? want, toName: to?.name ?? name, type, subject: subject || clipLine(body), outcome: "refused", reason: why.message });
    await markSent(b, id);
    return;
  }
  // A non-Claude agent's answer is not read from its chat: it answers by outbox, and that message is the answer.
  const open = type === "status" && !reads(b) ? (await requests(b)).find((r) => r.from === to.slug && r.answer === undefined) : null;
  if (open) {
    await saveRequests(b, (await requests(b)).map((r) => (r === open || (r.id === open.id) ? { ...r, answer: body || subject } : r)));
    await markSent(b, id);
    return;
  }
  const route = await roomRoute?.(b, to, { ...data, type });
  if (route?.refuse) {
    await mail(b, `[Herdr from Herdr · status] ${route.refuse} Nothing was sent.`, from);
    await markSent(b, id);
    return;
  }
  // "chat": "new" gives the job a chat of its own, titled from the subject; a chat id names one of the target's.
  const chat = route ? route.chat : chatNew ? await addChat(to, subject || `From ${b.name}`) : data.chat && allChats(to).some((c) => c.id === data.chat) ? data.chat : HOME;
  const back = type === "status" ? "" : reads(to) ? `\n\n(The final message of this turn is mailed back to ${b.name} as your answer, so say it there; no outbox message is needed for it.)`
    : `\n\n(Your reply is not read from this chat: answer by writing outbox/<n>.json with {"to": ${JSON.stringify(b.name)}, "type": "status", "subject": ${JSON.stringify(`Re: ${subject}`)}, "body": "<your answer>"}.)`;
  const text = `[Herdr from ${b.name} · ${type}] ${[subject, body].filter(Boolean).join("\n")}${back}`;
  const state = route ? await route.deliver(text, type) : await mail(to, text, chat);
  if (type !== "status") await saveRequests(to, [...(await requests(to)), { id: rid, from: b.slug, fromName: b.name, type, subject, chat, askerChat: from, at }]);
  await card(b, { id: rid, at, chat: from, to: to.slug, toName: to.name, type, subject: subject || clipLine(body), outcome: state === "held" ? "queued" : "sent" });
  if (state === "held" && type !== "status") await mail(b, `[Herdr from Herdr · status] ${to.name}'s chat can't take messages right now, so your ${type} is queued there and has not started. It runs when ${to.name} can take it.`, from);
  await markSent(b, id);
}
const clipLine = (s) => String(s ?? "").replace(/\s+/g, " ").slice(0, 120);

/**
 * Sends back the answers to the questions and handoffs a bot received: once the turn that read
 * one has ended, its final message goes to the sender. A turn that ended saying nothing, that
 * failed, or that never ran is reported to the sender too, so no request is left hanging, and the
 * owner is told when a question went unanswered. Each request is saved with its result before it is
 * mailed, so a crash between the two loses nothing.
 */
export async function settleRequests(b, bots) {
  const list = await requests(b);
  if (!list.length) return;
  const left = [];
  for (const r of list) {
    const asker = bots.find((x) => x.slug === r.from);
    if (!asker) continue; // its sender is gone: nobody to tell
    if (r.mailed) continue; // finished before a crash cut the file's update short
    const done = r.answer !== undefined ? { answered: true, text: r.answer } : await outcomeOf(b, r);
    if (done === "wait") { left.push(r); continue; }
    if (done === "running") { left.push({ ...r, running: true }); if (!r.running) await updateCard(asker, r.id, { outcome: "running" }); continue; }
    // Saved with its result first, mailed second.
    await saveRequests(b, [...left, { ...r, result: done, mailed: false }, ...list.slice(list.indexOf(r) + 1)]);
    await tell(b, asker, r, done);
    left.push({ ...r, mailed: true });
  }
  await saveRequests(b, left.filter((r) => !r.mailed));
}

// How a received request stands: "wait", "running", or its result { answered, text } / { why, failure? }.
async function outcomeOf(b, r) {
  const st = statusOf(b, r.chat), age = Date.now() - r.at;
  const busy = st === "working" || st === "starting" || st === "blocked";
  const items = reads(b) ? await transcript(b, r.chat).catch(() => []) : [];
  const at = items.findIndex((i) => i.kind === "mail" && i.from === r.fromName && i.at >= r.at - 60000);
  if (b.paused && at < 0) return { why: "paused" };
  if (!allChats(b).some((c) => c.id === r.chat) && r.chat !== HOME) return { why: "chat-deleted" };
  if (busy || age < 15000) return busy && at >= 0 ? "running" : "wait";
  if (!reads(b)) return age > 20 * 60000 ? { why: "ended" } : "wait"; // answers by outbox; a long silence is an ending
  if (at < 0) return !term(b, r.chat) && age > 180000 ? { why: "ended", unread: true } : "wait"; // the mail never became a turn
  const after = items.slice(at + 1);
  const said = [...after].reverse().find((i) => i.kind === "text");
  const limit = after.find((i) => i.kind === "limit"), error = after.find((i) => i.kind === "error");
  if (said) return { answered: true, text: said.text };
  if (limit) return { why: "failed-continues" };
  if (error) return { why: "failed", failure: error.text };
  return { why: "ended" };
}

async function tell(b, asker, r, done) {
  const sub = r.subject ? ` "${r.subject}"` : "";
  const chat = (allChats(asker).find((c) => c.id === (r.askerChat ?? "")) ?? { id: HOME }).id;
  if (done.answered) {
    await mail(asker, `[Herdr from ${b.name} · answer] ${r.subject ? `Re: ${r.subject}\n` : ""}${done.text}\n\n(${ON_THE_CARD})`, chat);
    await updateCard(asker, r.id, { outcome: "answered", answer: done.text, answeredAt: Date.now() });
    return;
  }
  const text = done.unread ? `${b.name}'s turn did not start, so it has not read your ${r.type}${sub}. Do it yourself, or tell your owner that ${b.name} couldn't take it.` : unansweredText(r, b, done.why, done.failure);
  await mail(asker, `[Herdr from Herdr · status] ${text}`, chat);
  // A handoff the other bot read is still its job: only a question, or one never read, goes unanswered.
  const stays = r.type === "handoff" && done.why === "ended" && !done.unread;
  await updateCard(asker, r.id, { outcome: stays ? "answered" : "unanswered", reason: stays ? undefined : text, answeredAt: Date.now() });
  if (r.type === "question" && asker.notify?.failed !== false && !asker.paused) notify({ title: `${b.name} didn't answer ${asker.name}'s question`, body: r.subject || clipLine(text), level: "warning", action: { name: `bots.open-${asker.slug}` } });
}

// ---- the owner's unanswered question (Orca: bot-unanswered-question-note.ts) ----

/** Said to a chat every fifth owner message: a question the owner left unanswered goes on an item. */
export const UNANSWERED_NOTE = "[Herdr: if you asked your owner a question in this chat that's clearly still unanswered and still matters, put it on an item as Needs you (an item with a question to the owner). Skip questions already on an item and items your owner snoozed.]";
const NOTE_EVERY = 5;
addRider(async (b, chat, opts) => {
  if (!opts?.owner) return "";
  const path = `${stateDir(b)}/question-note.json`;
  const counts = await readJson(path, {});
  const n = (counts[chat] ?? 0) + 1;
  counts[chat] = n;
  await exec("mkdir", ["-p", stateDir(b)]);
  await put(path, JSON.stringify(counts));
  return n % NOTE_EVERY === 0 ? UNANSWERED_NOTE : "";
});

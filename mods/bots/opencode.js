// An OpenCode chat's turn runs in the OpenCode service, not in a terminal of ours. A message is posted
// to it ("opencode api"), and one program follows the turn while it runs: the reader (reader.cjs),
// which writes this chat's events into the turn's folder, or, without Node.js, "opencode api …/wait",
// and the chat is then read on a rhythm. What the turn asks is answered here, once each.
import { appHome, readTextFile } from "herdr";
import { exec, find, forget as refind } from "./win.js";
import { held } from "./probe.js";
import { cardOf, requestKey, visible } from "./asks.js";
import { HOME, chatOf, failed, locked, put, resolve, rightsLabel, signal, start, stateDir, term } from "./store.js";

const safe = (name) => String(name).replace(/[^A-Za-z0-9_-]/g, (c) => `~${c.charCodeAt(0).toString(16)}~`) || "~";
export const turnDir = (b, chat = HOME) => `${stateDir(b)}/opencode/${safe(chat)}`;

const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
const read_ = async (path) => { try { return await readTextFile(path); } catch { return null; } };
const sessionOf = (b, chat) => chatOf(b, chat).session;
const chatId = (slug, chat) => `${slug}/${chat ?? HOME}`;
// By chat: the cards of what its turn waits on and what was last seen of it; `tended`, by turn folder:
// when it was last looked after.
const waiting = new Map(), tended = new Map(), seen = new Map(), looking = new Map();
/** Whether a chat's turn waits for an answer. */
export const asking = (slug, chat) => (waiting.get(chatId(slug, chat))?.length ?? 0) > 0;
/** Whether one of them is a question, not an approval. */
/** The ids of what a chat waits for. */
export const askIds = (slug, chat) => (waiting.get(chatId(slug, chat)) ?? []).map((c) => c.id);
export const asksQuestion = (slug, chat) => Boolean(waiting.get(chatId(slug, chat))?.some((c) => c.kind === "question"));
/** The cards of what the bot's turns wait on. */
export const cached = (b) => [...waiting].filter(([key]) => key.startsWith(`${b.slug}/`) && term(b, key.slice(b.slug.length + 1))).flatMap(([, cards]) => cards);

const call = async (b, method, path, data) =>
  exec(await resolve("opencode"), ["api", method, path, ...(data === undefined ? [] : ["--data", JSON.stringify(data)])], { cwd: b.home, timeout: 30000 });
const dataOf = (r) => (r.code === 0 ? parse(r.stdout)?.data : undefined);
// The program's own words after ours; one given up on may still have done it (`unsure`).
const error = (r, what) => { const e = failed(r, "it gave no reason"); e.message = `${what}: ${e.message}`; return e; };

// ---- the turn ----

// What was last read of each chat's turn, by its folder: { over, at: the follower that was there then }.
const turns = new Map();
const isOver = (state) => state?.status === "ended" && state.reason === "turn";
const stateOf = async (b, chat) => parse(await read_(`${turnDir(b, chat)}/state.json`));
function note(b, chat, state) {
  if (!state) return void turns.delete(turnDir(b, chat));
  turns.set(turnDir(b, chat), { over: isOver(state), at: term(b, chat)?.address ?? null });
}
/**
 * Whether the chat's turn is not over. It runs at the service, so a follower that is gone says nothing:
 * not over until the turn's state says so. (A follower that came after that look is a new turn's.)
 */
export function unfinished(b, chat) {
  const t = turns.get(turnDir(b, chat)), now = term(b, chat)?.address;
  if (!t) return Boolean(now);
  return t.over ? Boolean(now) && now !== t.at : true;
}
/** Reads the turn's state, so that `unfinished` knows it. */
export const settle = async (b, chat) => note(b, chat, await stateOf(b, chat));
/** The turn was ended from here (Stop, a change of the bot, a chat that is cleared): nothing of it is waited for. */
export async function ended(b, chat) {
  if (!(await stateOf(b, chat))) return;
  const over = { status: "ended", reason: "turn" };
  await put(`${turnDir(b, chat)}/state.json`, JSON.stringify(over));
  note(b, chat, over);
  waiting.delete(chatId(b.slug, chat));
  await forget(b, chat);
}
/** Whether the chat takes a message: its last turn is over, as the service says when no follower does. */
export async function free(b, chat) {
  await tend(b, chat, true); // (sending needs the service anyway, so a stopped one may be started for this)
  const state = await stateOf(b, chat);
  note(b, chat, state);
  return !state || isOver(state);
}

// "api" starts a service that isn't running, and that one takes an unfinished turn up again.
const stopped = async (b) => {
  const r = await exec(await resolve("opencode"), ["service", "status"], { cwd: b.home, timeout: 30000 });
  return r.code === 0 && /^\s*stopped\b/i.test(r.stdout);
};
/** Whether the chat's turn waits for a service that was stopped: reading the chat would start it. */
export async function waitsStopped(b, chat) {
  const state = await stateOf(b, chat);
  if (!state || isOver(state) || term(b, chat)) return false;
  return stopped(b);
}

/** Hands a message to the chat's session; the bot's model first, so it never answers with another. */
export async function post(b, chat, text) {
  const at = `/api/session/${sessionOf(b, chat)}`;
  const [, providerID, id, variant] = /^([^/]+)\/([^#]+)(?:#(.+))?$/.exec(b.model ?? "") ?? [];
  if (providerID) {
    const r = await call(b, "post", `${at}/model`, { model: { providerID, id, ...(variant ? { variant } : {}) } });
    if (r.code !== 0) throw error(r, "OpenCode didn't take the bot's model, so your message was not sent");
  }
  const r = await call(b, "post", `${at}/prompt`, { text });
  if (r.code !== 0) throw error(r, "OpenCode didn't take your message");
}

/**
 * Hands a message to the service and follows the turn. `labels`: of the follower's terminal, the
 * rights the turn starts with among them. Gives its address, or null when it couldn't be started.
 */
export async function send(b, chat, text, labels) {
  // (One still finishing the last turn would keep the new one out.)
  try { await post(b, chat, text); }
  catch (e) { // given up on, it may have arrived: its turn is followed all the same
    if (e?.unsure) await follow(b, chat, labels).catch(() => {});
    throw e;
  }
  // It is with the service now. A follower that won't start is made again by `tend`.
  return follow(b, chat, labels).catch(() => null);
}

// One look or send at a time starts a chat's follower, whichever window it is in.
const starting = (b, chat) => `turn-${b.slug}-${safe(chat)}`;
// By turn folder: when a follower was last brought back, and how long the next one waits. One that
// dies at once is then not started again every second.
const revived = new Map();
/** Starts the program that follows the chat's running turn. Nothing secret goes to it. */
export async function follow(b, chat, labels) {
  revived.delete(turnDir(b, chat)); // (a new turn's)
  for (let i = 0; i < 20; i++) {
    const did = await locked(starting(b, chat), async () => ({ address: await begin(b, chat, labels) }));
    if (did) return did.address;
    await exec("sleep", ["0.3"]);
  }
  return null; // another window is at it
}
async function begin(b, chat, labels = [`bot=${b.slug}`, `chat=${chat}`, rightsLabel(b)]) {
  const dir = turnDir(b, chat), session = sessionOf(b, chat), opencode = await resolve("opencode"), node = await find("node");
  // (One still finishing the last turn would keep the new one out.)
  const last = term(b, chat);
  if (last) await signal(last);
  await put(`${dir}/config.json`, JSON.stringify({ opencode: [opencode], session, cwd: b.home, labels }));
  await put(`${dir}/alive`, String(Date.now()));
  // What the last turn's reader left says nothing of this one.
  await put(`${dir}/state.json`, JSON.stringify({ status: "starting", beat: Date.now() }));
  const argv = node ? [node, `${appHome()}/mods/bots/reader.cjs`, dir] : [opencode, "api", "post", `/api/experimental/session/${session}/wait`];
  const address = await start([...labels, "turn=1"], b.home, await held(argv));
  memory.delete(dir);
  tended.delete(dir);
  seen.delete(chatId(b.slug, chat));
  waiting.delete(chatId(b.slug, chat));
  note(b, chat, { status: "starting" });
  return address;
}

/**
 * A turn whose follower is gone (the app was closed, or it died) gets one again while it runs. With
 * one there, it is told the app is still here: it ends when that stops.
 */
export async function tend(b, chat, start = false) {
  const dir = turnDir(b, chat), state = await stateOf(b, chat);
  note(b, chat, state);
  if (!state || isOver(state)) return;
  if (term(b, chat)) return put(`${dir}/alive`, String(Date.now()));
  await locked(starting(b, chat), async () => {
    if (term(b, chat)) return;
    // (A service the owner stopped is left stopped, unless they send.)
    if (!start && (await stopped(b))) return;
    const r = await call(b, "get", "/api/session/active"), running = dataOf(r);
    if (!running) { // not known: looked at again next time. Removed meanwhile, nothing ever would end it.
      if (r.code !== 127) return;
      refind();
      if (!(await find("opencode"))) await ended(b, chat);
      return;
    }
    // (Under the rights the turn started with, as its first follower was labelled.)
    if (running[sessionOf(b, chat)]) {
      const now = Date.now(), last = revived.get(dir);
      if (!start && last && now - last.at < last.wait) return;
      revived.set(dir, { at: now, wait: last && now - last.at < last.wait + 30000 ? Math.min(last.wait * 2, 30000) : 2000 });
      return begin(b, chat, parse(await read_(`${dir}/config.json`))?.labels);
    }
    await ended(b, chat);
  });
}

// What a follower that was killed left of the chat's words; one that ends by itself removes them.
const DROP = `d=\${1% }
case $d in */.herdr/bots-state/?*/opencode) rm -f -- "$d"/*/events-*.jsonl ;; */.herdr/bots-state/?*/opencode/?*) rm -f -- "$d"/events-*.jsonl ;; esac`;
/** Removes them for a chat; with no chat, for all the bot's chats. */
export async function forget(b, chat) {
  if (chat !== undefined && (await read_(`${turnDir(b, chat)}/state.json`)) == null) return;
  const dir = chat === undefined ? `${stateDir(b)}/opencode` : turnDir(b, chat);
  await exec("sh", ["-c", DROP, "sh", `${dir.replace(/\\/g, "/")} `]);
}

// ---- what the reader wrote ----

// By turn folder: how far it was read, the text being written, and two counts that go up when the
// conversation or the asks are to be read again.
const memory = new Map();
const fresh = (was, pid) => ({ pid, file: 1, lines: 0, live: new Map(), items: (was?.items ?? 0) + 1, asks: (was?.asks ?? 0) + 1, over: false, touched: was?.touched ?? 0 });

function apply(m, e) {
  const d = e.data ?? {}, key = `${d.assistantMessageID}-${d.ordinal ?? 0}`;
  const part = () => ({ message: d.assistantMessageID, ordinal: d.ordinal ?? 0, text: "", done: false, at: e.at });
  // (The stream opens a moment after the turn starts: a part whose beginning was missed shows its
  // tail, marked, and its whole arrives with its end.)
  if (e.type === "session.text.started") return void m.live.set(key, part());
  if (e.type === "session.text.delta") {
    const p = m.live.get(key) ?? m.live.set(key, { ...part(), tail: true }).get(key);
    p.text += d.delta ?? "";
    return;
  }
  if (e.type === "session.text.ended") m.live.set(key, { ...(m.live.get(key) ?? part()), text: d.text ?? "", done: true, tail: false });
  if (e.type === "reader.gap") { m.live.clear(); m.asks++; }
  if (/^(permission|form)\./.test(e.type)) m.asks++;
  m.items++;
}

/**
 * Reads what has been written since. { items, asks: counts that go up when the conversation or the
 * asks are to be read again; streaming: a stream is open; over: the turn has ended }.
 */
export async function read(b, chat) {
  const dir = turnDir(b, chat), state = await stateOf(b, chat);
  note(b, chat, state);
  let m = memory.get(dir);
  if (!m || (state?.pid && m.pid && m.pid !== state.pid)) memory.set(dir, (m = fresh(m, state?.pid)));
  m.pid = state?.pid ?? m.pid;
  // What the turn said or asked before the stream was open is in the conversation: read once.
  if (state?.status === "up" && !m.up) { m.up = true; m.items++; m.asks++; }
  for (let n = m.file; n <= (state?.file ?? 0); n++) {
    const text = await read_(`${dir}/events-${n}.jsonl`);
    // Rotated away before it was read: the conversation is read whole.
    if (text == null) { if (n < state.file) { m.live.clear(); m.items++; m.asks++; m.file = n + 1; m.lines = 0; } continue; }
    const lines = text.split("\n").slice(0, -1); // the last piece is empty, or a line still being written
    for (const line of lines.slice(n === m.file ? m.lines : 0)) { const e = parse(line); if (e) apply(m, e); }
    m.file = n; m.lines = lines.length;
  }
  const over = state?.status === "ended" && state.reason === "turn";
  if (over && !m.over) { m.items++; m.asks++; }
  m.over = over;
  if (!over && state && Date.now() - m.touched > 10000) { m.touched = Date.now(); await put(`${dir}/alive`, String(m.touched)); }
  return { items: m.items, asks: m.asks, streaming: state?.status === "up", over };
}

/**
 * One look at a chat's turn, from a view's tick: files, and a program only when something is to be
 * read again or, without a stream, on a rhythm. Gives { streaming, over, items: a count that goes up
 * when the conversation is to be read again, waits: which cards there are }.
 */
export function watch(b, chat) {
  // One look at a time: two reading the same lines at once would double the text.
  const key = chatId(b.slug, chat);
  if (!looking.has(key)) looking.set(key, look(b, chat).finally(() => looking.delete(key)));
  return looking.get(key);
}

async function look(b, chat) {
  const key = chatId(b.slug, chat);
  // (With no follower it takes programs to ask what runs: at once when it goes, then less often.)
  const has = Boolean(term(b, chat)), dir = turnDir(b, chat), last = tended.get(dir);
  if (!last || Date.now() - last.at >= (has ? 2000 : 15000) || (last.has && !has)) { tended.set(dir, { at: Date.now(), has }); await tend(b, chat); }
  const running = Boolean(term(b, chat));
  const r = await read(b, chat), was = seen.get(key), had = waiting.get(key) ?? [];
  let cards = had, failed = false;
  if (!running || r.over) cards = [];
  else if (r.asks !== was?.asks || ((!r.streaming || was?.failed) && due(b, chat))) {
    try { cards = await asks(b, chat); } catch { failed = true; } // tried again in a moment
    looked(b, chat, cards.map((c) => c.id).join() !== had.map((c) => c.id).join());
  }
  if (cards.length) waiting.set(key, cards); else waiting.delete(key);
  seen.set(key, { asks: r.asks, failed });
  return { streaming: r.streaming, over: r.over, items: r.items, waits: cards.map((c) => c.id).join() };
}

/** The text being written that `items` don't hold yet, oldest first: [{ id, text, done, at }]. */
export function partial(b, chat, items = [], room = null) {
  // A room posts the reply whole when the turn is over: no preview of it beside that.
  if (room && memory.get(turnDir(b, chat))?.over) return [];
  const saved = (p) => items.filter((i) => i.kind === "text" && String(i.id).startsWith(`${p.message}-`)).length > p.ordinal;
  return [...(memory.get(turnDir(b, chat))?.live.values() ?? [])].filter((p) => p.text && !(p.done && saved(p)))
    .map((p) => ({ id: `${p.message}-${p.ordinal}`, text: p.tail ? `…${p.text}` : p.text, done: p.done, at: p.at }));
}

// Without a stream the chat is read on a rhythm: every 1.5 s, slower while nothing changes.
const rhythm = new Map();
export const due = (b, chat) => { const r = rhythm.get(turnDir(b, chat)); return !r || Date.now() - r.at >= r.wait; };
export function looked(b, chat, changed) {
  const key = turnDir(b, chat), r = rhythm.get(key);
  rhythm.set(key, { at: Date.now(), wait: changed || !r ? 1500 : Math.min(6000, r.wait * 2) });
}

// ---- asks ----

const WANTS = { edit: "Edit a file", read: "Read a file", external_directory: "Reach outside its folder", webfetch: "Fetch a web page", websearch: "Search the web", question: "Ask you something" };
const option = (key, label, scope, does, more = {}) => ({ key, label, scope, does, description: "", ...more });
const short = (text, most) => { const s = visible(String(text ?? "")); return s.length > most ? `${s.slice(0, most)}…` : s; };

// (The follower's terminal is what counts as waiting; chatasks.js offers no way into it.)
const base = (b, chat, id) => ({ bot: b.slug, botName: b.name, chat, terminal: term(b, chat)?.address ?? null, who: b.name, item: null, since: 0, id, stamp: id, how: "opencode", title: "", question: "", detail: "", cut: false, options: [], multi: false });

function permissionAsk(b, chat, session, r) {
  const id = `${b.slug}/oc/${r.id}`;
  const { files, ...rest } = r.metadata ?? {};
  // (With every file's patch shown, the whole diff and the names again would only push them off the card.)
  const { diff, filepath, ...fewer } = rest;
  const more = Array.isArray(files) && files.length && files.every((f) => f?.patch) ? fewer : rest;
  const changes = Array.isArray(files) ? files.map((f) => f?.patch ?? "").filter(Boolean).join("\n") : "";
  const what = (r.resources ?? []).join("\n");
  const said = r.message ? { message: r.message } : {};
  const card = changes ? cardOf("Write", { file_path: what, content: changes, ...more, ...said })
    : cardOf(String(r.action), { resources: what, ...more, ...(files === undefined ? {} : { files }), ...said });
  return { ...base(b, chat, id), kind: "permission", title: WANTS[r.action] ?? short(r.action, 80), question: "Allow this?", ...card,
    request: { session, id: r.id }, options: [option(`${id}#allow`, "Allow once", "once", "allow"), option(`${id}#deny`, "Deny", "no", "deny")] };
}

// The question tool's form: fields that are a choice, with own words where it allows them.
function formAsk(b, chat, session, form) {
  const id = `${b.slug}/of/${form.id}`, fields = (form.fields ?? []).filter((f) => !f.hidden);
  const request = { session, form: form.id };
  const choices = fields.length && fields.every((f) => (f.type === "string" || f.type === "multiselect") && f.options?.length);
  if (!choices) {
    const blocks = [{ kind: "code", text: short(JSON.stringify(fields, null, 2), 4000) }];
    return { ...base(b, chat, id), kind: "permission", title: short(form.title, 80), question: "This question can’t be answered here.", blocks, full: blocks, request, options: [option(`${id}#deny`, "Dismiss", "no", "deny")] };
  }
  const questions = fields.map((f, n) => ({ field: f.key, question: short(f.description || f.title, 2000), header: short(f.title, 100), multi: f.type === "multiselect", custom: Boolean(f.custom),
    options: f.options.map((o, m) => option(`${id}#${n}.${m}`, short(o.label, 200), "once", "answer", { value: o.value, description: short(o.description, 500) })) }));
  const one = questions.length === 1 ? questions[0] : null;
  return { ...base(b, chat, id), kind: "question", title: one ? one.header || "A question" : "Questions", question: one?.question ?? "", options: one?.options ?? [], multi: Boolean(one?.multi), questions, request };
}

/** What the chat's turn is asking now, as cards. */
export async function asks(b, chat) {
  const session = sessionOf(b, chat), at = `/api/session/${session}`;
  const [p, f] = await Promise.all([call(b, "get", `${at}/permission`), call(b, "get", `${at}/form`)]);
  const permissions = dataOf(p), forms = dataOf(f);
  if (!permissions || !forms) throw error(permissions ? f : p, "Couldn't read what OpenCode is asking");
  return [...permissions.map((r) => permissionAsk(b, chat, session, r)), ...forms.map((x) => formAsk(b, chat, session, x))];
}

/** All of what a cut card is about: { blocks, read } (hand `read` back to allow it). */
export const fullOf = (ask) => ({ blocks: ask.full ?? ask.blocks, read: JSON.stringify(ask.full ?? ask.blocks) });

// The answer a choice gives a form, or null. `choice`: { answers: [[key, …] | "own words", …] }, or
// { option } | { options } | { text } when there is one question.
function formAnswer(ask, choice) {
  const text = String(choice?.text ?? "").trim();
  const given = choice?.answers ?? (ask.questions.length === 1 ? [text || choice?.options || (choice?.option ? [choice.option] : null)] : null);
  if (!Array.isArray(given) || given.length !== ask.questions.length) return null;
  const answer = {};
  for (const [n, q] of ask.questions.entries()) {
    // Keys, own words, or, where several may be picked, both: { picks, text }.
    const g = given[n];
    const keys = Array.isArray(g) ? g : q.multi && Array.isArray(g?.picks) ? g.picks : [];
    const words = typeof g === "string" ? g.trim() : Array.isArray(g) ? "" : String(g?.text ?? "").trim();
    if (words && (!q.custom || words.includes(`${ask.id}#`))) return null;
    const picks = keys.map((key) => q.options.find((o) => o.key === key));
    if (picks.includes(undefined) || (!q.multi && picks.length > 1) || (!picks.length && !words)) return null;
    const values = picks.map((o) => o.value);
    answer[q.field] = q.multi ? [...values, ...(words ? [words] : [])] : words || values[0];
  }
  return answer;
}

const taken = (r) => {
  if (r.code === 0) return { ok: true };
  if (/NotFound|HTTP 404/.test(r.stdout + r.stderr)) return { ok: false, stale: true };
  if (r.code === 124) return { ok: false, unsure: true };
  throw error(r, "OpenCode didn't take the answer");
};

/** Answers one ask with what its button says. "Always" is never sent: it would outlast the chat. */
export async function answer(b, ask, choice) {
  const done = await reply(b, ask, choice);
  // Taken, or no longer asked: its card goes now.
  if (done.ok || done.stale) {
    const key = chatId(b.slug, ask.chat), left = (waiting.get(key) ?? []).filter((c) => c.id !== ask.id);
    if (left.length) waiting.set(key, left); else waiting.delete(key);
  }
  return done;
}
async function reply(b, ask, choice) {
  if (choice?.on !== undefined && choice.on !== requestKey(ask)) return { ok: false, stale: true };
  const at = `/api/session/${ask.request.session}`;
  if (ask.request.form) {
    const form = `${at}/form/${ask.request.form}`;
    if (choice?.dismiss || ask.options.find((o) => o.key === choice?.option)?.does === "deny") return taken(await call(b, "delete", form));
    const said = formAnswer(ask, choice);
    // (Said, and the card stays: the turn goes on waiting for an answer.)
    if (!said) throw new Error("That answer doesn't fit the question, so nothing was sent. Pick or type it again.");
    return taken(await call(b, "post", `${form}/reply`, { answer: said }));
  }
  const does = choice?.dismiss ? "deny" : ask.options.find((o) => o.key === choice?.option)?.does;
  if (!does) return { ok: false, stale: true };
  if (does === "allow" && ask.cut && choice.read !== fullOf(ask).read) return { ok: false, unread: true };
  const text = String(choice?.text ?? "").trim();
  return taken(await call(b, "post", `${at}/permission/${ask.request.id}/reply`, does === "allow" ? { decision: "once" } : { decision: "reject", ...(text ? { message: text } : {}) }));
}

// An agent that speaks ACP (OpenCode, omp, ...), driven for one chat through the bridge
// (bridge.cjs). Claude Code doesn't come this way.
//
// Files, in bots-state/<slug>/bridge/<chat>, which only this user can read and no bot is to write:
//   config.json                      what the bridge starts
//   inbox/<n>.json                   what is asked of it; a prompt leaves it before it reaches the agent
//   state.json, events-<n>.jsonl     what it says back

import { appHome, readTextFile, writeTextFile, terminals } from "herdr";
import { exec, find } from "./win.js";
import { held } from "./probe.js";
import { uuid } from "./bot.js";
import { put, startAllowed, readJsonDir, rightsLabel, rightsNow, stateDir } from "./store.js";

/** What this way of driving an agent can do (the chat offers only that). */
export const FLAGS = { stream: true, asks: true, steer: false, fork: false, meter: true, limits: false, terminal: false };

const STALE = 15000;
const safe = (name) => String(name).replace(/[^A-Za-z0-9_-]/g, (c) => `~${c.charCodeAt(0).toString(16)}~`) || "~";
export const bridgeDir = (b, chat) => `${stateDir(b)}/bridge/${safe(chat)}`;

const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
const read_ = async (path) => { try { return await readTextFile(path); } catch { return null; } };
const readJson = async (path) => parse(await read_(path));

const termsOf = (b, chat) => terminals().filter((t) => t.state === "live" && t.labels?.bridge && t.labels.bot === b.slug && t.labels.chat === chat);
const beating = (s) => Boolean(s) && s.status !== "dead" && s.status !== "stopped" && Date.now() - s.beat < STALE;
// A bridge that was killed says nothing about it: without its terminal only a beat just now counts.
const alive = (s, b, chat) => beating(s) && (termsOf(b, chat).length > 0 || Date.now() - s.beat < 3000);

async function node(b) {
  const path = await find("node");
  if (!path) throw new Error(`Bots needs Node.js to talk to ${b.name}'s agent. Install it from https://nodejs.org, then send again.`);
  return path;
}

let asked = 0;
/** Puts a request where the bridge looks, named so that they are read in the order they were made. */
async function request(dir, body) {
  // Private from the first file; on Windows the bridge narrows it further.
  const made = await exec("sh", ["-c", 'mkdir -p "$1/inbox" && chmod 700 "$1"', "sh", dir]);
  if (made.code !== 0) throw new Error(`Couldn't make ${dir}.`);
  const file = `${dir}/inbox/${Date.now()}-${String(++asked).padStart(6, "0")}-${uuid().slice(0, 8)}.json`;
  await writeTextFile(file, JSON.stringify(body), null);
  return file;
}

const waitingIn = async (dir) => (await readJsonDir(`${dir}/inbox`)).filter((x) => x.data.type === "prompt");

/** Takes back the prompts no bridge has taken; their texts. */
async function takeBack(dir) {
  const back = [];
  for (const { file, data } of await waitingIn(dir)) if ((await exec("rm", ["--", `${dir}/inbox/${file}`])).code === 0) back.push(data.text);
  return back;
}

async function endTerms(b, chat) {
  for (const t of termsOf(b, chat)) {
    const r = await exec("hc", ["kill", t.address]);
    if (r.code !== 0 && termsOf(b, chat).some((x) => x.address === t.address)) throw new Error(`Couldn't end ${b.name}'s agent. Close its terminal, then try again.`);
  }
}

/**
 * Sees that the chat has a bridge that runs `spec` with the bot's rights of now. `spec`: { argv,
 * cwd?, model?, env?, session?, idleMs?, stopMs? }; no `session`: the one this chat had.
 */
export async function open(b, chat, spec) {
  const dir = bridgeDir(b, chat), program = await node(b);
  const was = await readJson(`${dir}/config.json`), state = await readJson(`${dir}/state.json`);
  const rights = rightsLabel(await rightsNow(b));
  const session = spec.session === undefined ? state?.session ?? was?.session ?? null : spec.session;
  const want = { argv: spec.argv, cwd: spec.cwd ?? b.home, model: spec.model ?? "", env: spec.env ?? {}, idleMs: spec.idleMs, stopMs: spec.stopMs, rights, session };
  const what = (c) => JSON.stringify([c.argv, c.cwd, c.model, c.env, c.rights]);
  const mine = termsOf(b, chat);
  if (mine.length) {
    const sameRights = was?.rights === rights && mine.every((t) => `rights=${t.labels.rights}` === rights);
    const sameTalk = spec.session === undefined || spec.session === (state?.session ?? was?.session);
    // Another model or conversation waits for the running turn; other rights don't.
    if (sameRights && ((sameTalk && what(was) === what(want)) || (beating(state) && state.status === "busy"))) return;
    await endTerms(b, chat);
  }
  await put(`${dir}/config.json`, JSON.stringify(want));
  await startAllowed(b, async (x) => {
    // What it is told to run was made for these rights.
    if (rightsLabel(x) !== rights) throw new Error(`Not sent: ${b.name}'s rights changed while this was starting. Send it again.`);
    return { labels: [`bot=${b.slug}`, `chat=${chat}`, "bridge=1"], cwd: b.home, argv: await held([program, `${appHome()}/mods/bots/bridge.cjs`, dir]) };
  });
}

/** Hands the bot a message. It stays in the inbox until the bridge takes it. */
export async function send(b, chat, text, spec) {
  await node(b);
  const dir = bridgeDir(b, chat), id = uuid();
  const file = await request(dir, { id, type: "prompt", text: String(text) });
  try { await open(b, chat, spec); }
  catch (e) {
    // Taken back, so it isn't sent later behind the owner's back. Gone already: the bridge has it.
    if ((await exec("rm", ["--", file])).code === 0) throw e;
  }
  return id;
}

/**
 * What there is to show: { status: none | starting | idle | busy | blocked | stopped | dead, asks,
 * session, usage, error, waiting: [{ id, text }], events (after `cursor`), cursor }.
 */
export async function read(b, chat, cursor = { file: 1, lines: 0 }) {
  const dir = bridgeDir(b, chat);
  const state = await readJson(`${dir}/state.json`);
  const events = [];
  let at = cursor;
  for (let file = cursor.file; file <= (state?.file ?? 0); file++) {
    // The last piece is empty, or a line still being written.
    const lines = ((await read_(`${dir}/events-${file}.jsonl`)) ?? "").split("\n").slice(0, -1);
    for (const line of lines.slice(file === cursor.file ? cursor.lines : 0)) { const event = parse(line); if (event) events.push(event); }
    at = { file, lines: lines.length };
  }
  const waiting = (await waitingIn(dir)).map((x) => ({ id: x.data.id, text: x.data.text }));
  const up = alive(state, b, chat), running = termsOf(b, chat).length > 0;
  // A bridge that ended for want of work just as something came: started again as it was, but
  // only while the bot has the rights it had then.
  if (!up && !running && state?.status === "stopped" && waiting.length) {
    const was = await readJson(`${dir}/config.json`);
    if (was?.rights === rightsLabel(b)) await open(b, chat, { ...was, session: undefined });
  }
  const status = up ? (state.asks.length ? "blocked" : state.status) : running ? "starting" : !state ? "none" : state.status === "stopped" ? "stopped" : "dead";
  return { status, asks: up ? state.asks : [], session: state?.session ?? null, usage: state?.usage ?? null, error: state?.error ?? null, waiting, events, cursor: at };
}

/** Answers one question with one of its own options; false when that question isn't open. */
export async function answer(b, chat, ask, option) {
  const dir = bridgeDir(b, chat), state = await readJson(`${dir}/state.json`);
  if (!alive(state, b, chat) || !state.asks.find((a) => a.id === ask)?.options.some((o) => o.id === option)) return false;
  await request(dir, { id: uuid(), type: "answer", ask, option });
  return true;
}

/**
 * Ends the running turn and takes back what hasn't gone. A running bridge says what it took back in
 * "unsent" events; without one, the texts are returned and whatever may still run is ended.
 */
export async function stop(b, chat) {
  const dir = bridgeDir(b, chat), state = await readJson(`${dir}/state.json`);
  if (beating(state)) {
    await request(dir, { id: uuid(), type: "cancel", run: state.run });
    if (termsOf(b, chat).length) return [];
  }
  const back = await takeBack(dir);
  await endTerms(b, chat);
  return back;
}

/** Ends the chat's agent; the texts of what hadn't gone. */
export async function close(b, chat) {
  const dir = bridgeDir(b, chat), back = await takeBack(dir), state = await readJson(`${dir}/state.json`);
  if (beating(state)) await request(dir, { id: uuid(), type: "close", run: state.run });
  if (!beating(state) || !termsOf(b, chat).length) await endTerms(b, chat);
  return back;
}

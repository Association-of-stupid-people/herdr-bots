// Bots: named agents with a soul and a memory, laid out after Orca's bots.
//
// One mod, five roles, by props().role:
//   "sidebar"    the Bots section of a sidebar: every bot with its picture and what it is
//                doing or needs; under the shown bot, its chats and workers.
//   "view"       the bot itself over the whole work area (a layout's "bot-view" block), or
//   (none)       the same as a tab: its chats in the middle, and on the right its Home
//                (items, workers, automations, suggestions), Soul, Memory and Settings.
//   "new"        the New bot dialog.
//   "templates"  the Bot templates dialog.
//   "menu"       a popup menu: props().items = [[label, command, danger?]].
// What a bot is on disk is in bot.js; its files, agents and chats in store.js; workers,
// Look around and tidying in work.js; the bot view's drawing in panel.js.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, TextareaState, ScrollHandle } from "gpui-base";
import { exec } from "./win.js";
import { home, appHome, theme, panes, spaces, focused, run, readTextFile, watchFolder, checking, nextCommand, props, shared, setShared, knownAgents, layout, terminals, notify, pickFolder } from "herdr";
import { root, uuid, kickoff } from "./bot.js";
import * as S from "./store.js";
import * as W from "./work.js";
import * as R from "./runs.js";
import * as M from "./memory.js";
import * as Mail from "./mail.js";
import * as C from "./care.js";
import { sawNow } from "./context.js";
import { CLEAR, FADE, QUICK, clip, setOutfits, hhmm, iconButton, copyWorked, setupProblems, LEAD, EARLIER, FOOT_SHORT } from "./ui.js";
import * as Env from "./env.js";
import { trustFor } from "./trust.js";
import { hasView, viewOpen, closeView, openPanel, openRoom, newBotDialog, templatesDialog, menu, askDialog, snoozeDialog, groupDialog, handDialog, importDialog, sureDialog, answered, automationsDialog, harnessDialog } from "./nav.js";
import { renderSidebar, botUndo, heightOf, face, lineOf, matchOf, nestedCount, snapshot, ROW, SUB } from "./side.js";
import { hangIn, hangState, hangLet, menuIn, menuState, comeBack, handBack } from "./kit.js";
import * as G from "./groups.js";
import { poll, partial } from "./stream.js";
import { startKeeper, forget, trusting, goOn } from "./keeper.js";
import { createQueue, shouldQueue } from "./queue.js";
import { queueState } from "./chatqueue.js";
import { actionState, quoted } from "./chatextras.js";
import { readUsage } from "./usage.js";
import { Deck, feedTail, isLive } from "./cards.js";
import { readAsks, readState, answer as answerAsk, requestKey } from "./asks.js";
import { askState, askLeft } from "./chatasks.js";
import { watch as watchTurn, asksQuestion, askIds } from "./opencode.js";
import { composerState, openDraft, submit, holdWaiting, lookSent, addFiles, addText, giveBack as intoBox } from "./chatcomposer.js";
import { composerSays } from "./room.js";
import { settingsSays, keepFile, keptFile, flushFiles } from "./files.js";
import * as F from "./folders.js";
import { DIALOGS, initDialog, renderDialog, snoozePresets } from "./dialogs.js";
import { screenCommand, findable, bindFind, closeScreen } from "./screens.js";
import * as Trash from "./trash.js";
import { stamp } from "./undo.js";
import { kept, flush } from "./unsaved.js";
import { upcoming } from "./time.js";
import { importPackage, chooseZip, clipboardImage } from "./create.js";
import { FOLDED, sectionOf } from "./home.js";
const SECTION_ORDER = ["needs_you", "working", "waiting", "planned", "snoozed", "stale", "closed"];
import { renderBot, CHAT_PAGE } from "./panel.js";
import { reading, openReading, look, catchUp, placed, recheck, arrived, follow, keepOlder, older, newerFirst, GAP, MOST } from "./reading.js";

// What the right panel shows of one bot, before any of it is read (null: says so while it is read).
const blankPanel = (workers = []) => ({ autos: [], runs: [], results: [], history: null, topics: [], offers: [], tools: [], skills: null,
  workers, sugg: { looked: null, list: [] }, tidy: null, unreadable: {} });
const IDLE_STOP = 15 * 60000; // an idle agent is ended after this long; its next message resumes the chat
const FILES = { soul: "SOUL.md", memory: "MEMORY.md" };
const SORTS = [["manual", "Manual"], ["activity", "Agent activity"], ["recent", "Recent"], ["name", "Name"]];
// How long a piece of work may hang before another takes its place.
const SAY_AGAIN = 10 * 60000; // the same error text is not notified again before this
const HANG = { upkeep: 10 * 60000, reload: 30000, load: 30000, read: 10000, room: 30000, act: 60000, background: 25 * 60000 };
const TOO_FAR = "That message is too far back to show here, or it isn't in this chat any more. Export the chat to read it.";
// A search hit's message: its item, or an answer's part.
const isHit = (id) => (i) => i.id === id || String(i.id).startsWith(`${id}-`);
// Where lines are missing between what was kept and what was just read.
const gapBefore = (x) => ({ id: `gap-${x.id}`, kind: "note", text: GAP, at: x.at });
const NOTE_MS = 30000; // an error line goes away by itself
const ANSWER_MS = 60000; // an idle agent has had this long to show a message it was sent
const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const slashed = (p) => String(p ?? "").replace(/\\/g, "/"); // Windows paths, to compare
// A watched path as the other paths here are written: forward slashes, without the "\\?\" and
// "\\?\UNC\" that Windows puts before what it gives.
const watched = (p) => slashed(p).replace(/^\/\/\?\/UNC\//i, "//").replace(/^\/\/\?\//, "").replace(/\/+$/, "");
// What of a bot's folder is drawn, and what is known not to be: what Herdr writes itself or keeps for
// the agent. Anything else reads everything again: a spare read is better than a missed change.
const FOLLOW_GAP = 1000; // between two reads of the chat on screen while it is being written to
// A session file may be written after its chat's status says idle, by how much is not known: the looks
// for the reply go on for a while after a turn. In any case for the first LATE_SURE, then only while the
// conversation doesn't end in a reply or one is still previewed.
const LATE = 90000, LATE_SURE = 5500, LATE_SOON = 10000, SOON_GAP = 1500, LATE_GAP = 5000;
const PREVIEW_GAP = 1000; // a reply being written draws the view no sooner than this after its last draw
const DRAWN_OF_A_BOT = new Set(["bot.json", "soul.md", "memory.md", "tools.json", "avatar.png", "items", "automations", "workers", "memory", ".claude/skills",
  "requests", "outbox"]); // what it asked for leaves these when it is done, and the answer is kept elsewhere
const NOT_DRAWN_OF_A_BOT = new Set(["claude.md", "agents.md", "bots.md", "projects.md", "items.md", "uploads", ".claude", ".claude/settings.json", ".claude/settings.local.json"]);
// Two asks for a read, as one: null is everything, a Map is bot -> what of it changed.
const together = (a, b) => (a === undefined ? b : a === null || b === null ? null
  : new Map([...new Set([...a.keys(), ...b.keys()])].map((slug) => [slug, new Set([...(a.get(slug) ?? []), ...(b.get(slug) ?? [])])])));
// Told to every part of the app, so only when it is another value.
const share = (key, value) => { if (JSON.stringify(shared(key)) !== JSON.stringify(value)) setShared(key, value); };

let templates = null;
/** Orca's bot templates and their skills (templates.json), read once. */
export async function loadTemplates() {
  if (!templates) {
    try { templates = JSON.parse((await readTextFile(`${appHome()}/mods/bots/templates.json`)) ?? "{}"); } catch { templates = {}; }
    templates.templates ??= []; templates.skills ??= {};
  }
  return templates;
}

const outsideWindow = () => { const p = window.mouse_position?.(), s = window.viewport_size(); return Boolean(p) && (p.x < 0 || p.y < 0 || p.x >= s.width || p.y >= s.height); };

export default class Bots extends View {
  init(_props, cx) {
    const role = props()?.role;
    this.role = role === "sidebar" || DIALOGS.includes(role) ? role : "panel";
    this.inView = role === "view"; // the layout's bot view, not a tab
    this.root = root(home());
    this.bots = [];
    this.itemsBy = {}; // slug -> its items
    this.workersBy = {}; // slug -> its workers
    this.purpose = {}; // slug -> what it is for
    this.note = null;
    this.listed = false; // the bots have been looked for: until then "none" is not said
    this.listError = null; // why there is nothing to show of them
    this.botErrors = {}; // slug -> why its items couldn't be read
    this.folders = []; // the sidebar's bot folders (folders.js)
    this.problems = []; // bot folders that couldn't be read: [{ slug, error }]
    this.setup = {}; // the setup card: { busy, errors, copied }
    if (DIALOGS.includes(this.role)) {
      initDialog(this, cx);
      if (this.role === "new" && !checking()) this.watchSetup(cx);
      return;
    }
    bindFind(cx);
    if (this.role === "panel") this.initPanel(cx);
    this.groups = []; this.suggBy = {}; this.waitsBy = {}; this.liveStep = {};
    // Where each outfit sits on each mascot: pictures draw their outfits once this is read.
    if (!checking()) cx.spawn(async (cx) => { try { setOutfits(JSON.parse((await readTextFile(`${appHome()}/mods/bots/mascots/outfits.json`)) ?? "{}")); cx.notify(); } catch {} });
    if (this.role === "sidebar") this.initSidebar(cx);
    if (checking()) return;
    this.idle = {}; this.was = {}; this.wasChat = {}; this.running = {};
    if (this.role === "sidebar") {
      setShared("bots.sidebar", shared("layout"));
      cx.timer.every(500, (cx) => { this.step("fit", () => this.fit(cx)); this.step("askKinds", () => this.askKinds(cx)); }); // the section grows and shrinks with what it shows
      cx.timer.every(2000, (cx) => cx.spawn((cx) => this.refreshFolders(cx))); // the file is outside the watched folder
      this.listen(cx);
    }
    this.watchSetup(cx);
    cx.timer.after(HANG.reload, (cx) => {
      if (this.listed) return;
      this.listError = "Reading your bots is taking long. Herdr keeps trying.";
      cx.notify();
    });
    cx.spawn(async (cx) => {
      try { await exec("mkdir", ["-p", this.root]); } catch {} // reading it says what is wrong
      try { S.registerAgents(await knownAgents()); } catch {}
      await this.reload(cx);
      this.watch(cx);
      this.watchGroups(cx);
      cx.timer.every(2000, (cx) => {
        if (this.watchAt && Date.now() >= this.watchAt) { this.watchAt = 0; this.watch(cx); cx.spawn((cx) => this.reload(cx)); }
        if (this.groupsAt && Date.now() >= this.groupsAt) { this.groupsAt = 0; this.watchGroups(cx); }
      });
    });
    cx.timer.every(60000, (cx) => cx.spawn((cx) => this.reload(cx))); // in case a change went unseen
    // One copy keeps the bots going: the sidebar's where a layout has one, else the bot's own.
    cx.timer.every(30000, (cx) => this.upkeep(cx));
    this.trustTries = {}; this.trustNext = {}; this.bypassSaid = {}; // by terminal
    this.asks ??= {}; // the sidebar has no view of its own to keep them in
    // Messages waiting their turn, and the one copy that sends them and keeps permission hooks waiting.
    this.queue = createQueue({ send: (b, text, chat, opts) => this.sendTo(b, text, chat, opts) });
    this.keeper = startKeeper(cx, { rank: this.role === "sidebar" ? 2 : 1, bots: () => this.bots, queue: this.queue });
    cx.timer.every(2000, (cx) => { if (this.leads()) { this.step("watchBots", () => this.watchBots(cx)); this.step("autoTrust", () => this.autoTrust(cx)); } });
  }

  // An error line: the panel and the dialogs draw it; the sidebar has no place for one, so there it is a notification.
  get note() { return this.noteText && Date.now() - this.noteAt < NOTE_MS ? this.noteText : null; }
  set note(text) {
    if (this.role === "sidebar" && text) this.say(text);
    this.noteText = text; this.noteAt = Date.now();
  }
  // One notification for a text, not one each time it comes back: failures can take turns.
  say(text) {
    const told = (this.notified ??= new Map()), now = Date.now();
    for (const [k, at] of told) if (now - at >= SAY_AGAIN) told.delete(k);
    if (told.has(text)) return;
    told.set(text, now);
    notify({ title: text, level: "error" });
  }
  // What the owner asked for didn't work: said even if it said so before. A missing tool also looks again.
  failed(prefix, e, cx) {
    const text = `${prefix}${e?.message ?? e}`;
    this.notified?.delete(text); this.note = text;
    if (e?.tool) this.missing = { tool: e.tool, text }; // the line goes when setup finds it (afterSetup)
    if (e?.tool && cx) this.checkSetup(cx, true);
  }

  // One step of a look. One that throws is logged (once, until it works again) and keeps none of the
  // others from running: a timer's error is shown nowhere.
  step(name, work) {
    try { work(); this.broken?.delete(name); }
    catch (e) {
      const said = `${e?.message ?? e}`;
      this.broken ??= new Map();
      if (this.broken.get(name) !== said) console.log(`bots: ${name} failed: ${said}\n${e?.stack ?? ""}`);
      this.broken.set(name, said);
    }
  }

  /** One of a kind at a time. One that hangs stops counting after `ms`; `mine()` tells it its result is too late. */
  take(key, ms) {
    const flights = (this.flights ??= {}), now = Date.now();
    if (flights[key] && now - flights[key].at < ms) return null;
    const f = (flights[key] = { at: now });
    return { mine: () => flights[key] === f, done: () => { if (flights[key] === f) delete flights[key]; } };
  }

  // A blocked terminal may be asking a question, not for an approval: only hc says which. Read as it
  // blocks, and now and then while it stays so (one dialog can follow another).
  askKinds(cx) {
    const known = (this.asksWhat ??= {}); // by terminal: { at, question, plan }
    const waiting = terminals().filter((t) => t.state === "live" && t.labels?.bot && S.statusAt(t) === "blocked");
    // An OpenCode turn: its cards say what it waits for. Its terminal is asked nothing, and tells the app
    // of no change, so this draws again.
    const turns = waiting.filter((t) => t.labels.turn);
    const said = turns.map((t) => `${t.address}:${asksQuestion(t.labels.bot, t.labels.chat)}`).join();
    if (said !== (this.turnsAsk ?? "")) { this.turnsAsk = said; cx.notify(); }
    const blocked = new Set(waiting.map((t) => t.address));
    for (const a of Object.keys(known)) if (!blocked.has(a)) delete known[a];
    for (const t of turns) known[t.address] = { at: Infinity, question: asksQuestion(t.labels.bot, t.labels.chat), plan: false };
    for (const a of blocked) {
      if (known[a] && Date.now() - known[a].at < 15000) continue;
      const had = (known[a] = { at: Date.now(), question: known[a]?.question ?? false, plan: known[a]?.plan ?? false });
      cx.spawn(async (cx) => {
        const state = await readState(a).catch(() => null);
        const question = state?.kind === "question", plan = !question && /^approve plan\b/i.test(state?.msg ?? "");
        if (known[a] !== had || (had.question === question && had.plan === plan)) return;
        Object.assign(had, { question, plan });
        cx.notify();
      });
    }
  }

  // Changes on disk. A watch that fails is started again, ever more slowly.
  watch(cx) {
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          const paths = await watchFolder(this.root);
          this.watchWait = 0;
          const only = await this.changedIn(paths);
          if (!only || only.size) await this.reload(cx, only, true);
        }
      } catch (e) {
        if (!this.watchWait) this.note = `Can't watch your bots folder for changes; trying again. ${e?.message ?? e}`;
        this.watchWait = Math.min(60000, (this.watchWait || 2500) * 2);
        this.watchAt = Date.now() + this.watchWait; // init's timer picks it up
        cx.notify();
      }
    });
  }

  // The groups' folder too: a room made, renamed, joined, left or removed in another window shows
  // without waiting. (It is made first, so there is something to watch.)
  watchGroups(cx) {
    cx.spawn(async (cx) => {
      try {
        await exec("mkdir", ["-p", G.groupsRoot()]);
        for (;;) {
          const paths = await watchFolder(G.groupsRoot());
          if (await this.groupsIn(paths)) await this.reloadGroups(cx);
        }
      } catch { this.groupsAt = Date.now() + 10000; } // init's timer picks it up; the read every minute is still there
    });
  }
  // Whether the paths may have changed a group. What is said in a room and whose turn it is are read
  // by the open room itself.
  async groupsIn(paths) {
    if (!paths?.length) return true;
    const under = `${watched(G.groupsRoot()).toLowerCase()}/`;
    for (const path of paths) {
      const at = watched(path);
      if (!at.toLowerCase().startsWith(under)) return true;
      const [id, name] = at.slice(under.length).split("/");
      if (name === undefined) { // a group's folder itself: one may have come or gone
        let there = false;
        try { there = (await readTextFile(`${G.groupsRoot()}/${id}/group.json`)) != null; } catch {}
        if (there !== (this.groups ?? []).some((g) => g.id === id)) return true;
      } else if (!["messages.jsonl", "turns.json"].includes(name.toLowerCase())) return true;
    }
    return false;
  }
  async reloadGroups(cx) {
    let groups;
    try { groups = await G.listGroups(); } catch (e) { this.note = `Couldn't read your groups: ${e?.message ?? e}`; cx.notify(); return; }
    if (JSON.stringify(groups) === JSON.stringify(this.groups)) return;
    this.groups = groups;
    if (this.room) { try { await this.loadRoom(); } catch (e) { this.roomFailed(e); } }
    if (this.role === "sidebar") this.fit(cx);
    cx.notify();
  }
  // Who is in it, its name and who answers, as its file says now. False when there is no file.
  async readGroup(g) {
    let now;
    try { now = JSON.parse((await readTextFile(`${G.groupsRoot()}/${g.id}/group.json`)) ?? "null"); } catch { return g; } // being written: as it was
    if (!now || !Array.isArray(now.members)) return false;
    Object.assign(g, { members: now.members, name: now.name, reply: now.reply ?? { kind: "mentions" } });
    return now;
  }

  // Of the paths a watch gave, what is drawn: a Map of bot -> the files and folders of it that
  // changed, or null when everything must be read again.
  async changedIn(paths) {
    if (!paths?.length) return null;
    const under = `${watched(this.root).toLowerCase()}/`, out = new Map();
    for (const path of paths) {
      const at = watched(path);
      if (!at.toLowerCase().startsWith(under)) return null;
      const [slug, ...rest] = at.slice(under.length).split("/");
      const name = rest[0]?.toLowerCase() === ".claude" ? rest.slice(0, 2).join("/") : rest[0];
      const known = this.bots.some((b) => b.slug === slug);
      if (!name) { // a bot's folder itself: one may have come or gone
        let there = false;
        try { there = (await readTextFile(`${this.root}/${slug}/bot.json`)) != null; } catch {}
        if (!known || !there) return null;
        continue;
      }
      if (NOT_DRAWN_OF_A_BOT.has(name.toLowerCase())) continue;
      if (!known || !DRAWN_OF_A_BOT.has(name.toLowerCase())) return null;
      if (!out.has(slug)) out.set(slug, new Set());
      out.get(slug).add(name.toLowerCase());
    }
    return out;
  }

  upkeep(cx) {
    if (!this.leads()) return;
    // A tick that comes long after the last one means the computer slept: nothing scheduled starts for two minutes.
    const at = Date.now();
    if (this.lastTick && at - this.lastTick > 90000) this.settleUntil = at + 120000;
    this.lastTick = at;
    const turn = this.take("upkeep", HANG.upkeep);
    if (!turn) return; // the last one is still at it: two would send mail and start runs twice
    cx.spawn(async (cx) => {
      try { await this.keepGoing(cx, turn); }
      catch (e) { this.note = `Upkeep didn't finish: ${e?.message ?? e}`; }
      finally { turn.done(); cx.notify(); }
    });
  }

  // ---- what is missing before bots can run (env.js, drawn by ui.js setupCard) ----

  watchSetup(cx) {
    this.checkSetup(cx, false);
    cx.timer.every(2000, (cx) => {
      if (this.setup.copied && Date.now() - this.setup.copiedAt >= 2000) { this.setup.copied = null; cx.notify(); }
      const broken = !Env.envNow() || setupProblems(this).length > 0;
      if (Date.now() - (this.setupAt ?? 0) >= (broken ? 10000 : 300000)) this.checkSetup(cx, true);
    });
  }
  checkSetup(cx, force) {
    const turn = this.take("setup", 30000);
    if (!turn) return;
    this.setupAt = Date.now();
    cx.spawn(async (cx) => {
      try { await Env.detect({ force }); this.afterSetup(cx); }
      catch (e) { this.note = `Couldn't check what is installed: ${e?.message ?? e}`; }
      finally {
        turn.done();
        if (this.setup.busy === "check") this.setup.busy = null;
        if (this.role === "sidebar") this.fit(cx);
        cx.notify();
      }
    });
  }
  // What goes on by itself once setup is mended: the shown new bot is greeted, and after a sign-in
  // the chats left at the login screen are started again.
  afterSetup(cx) {
    const env = Env.envNow();
    if (!env || checking()) return;
    if (this.missing && env.tools?.[this.missing.tool]?.ok) {
      if (this.noteText === this.missing.text) { this.note = null; cx.notify(); }
      this.missing = null;
    }
    const broken = setupProblems(this).length > 0, mended = this.wasBroken && !broken;
    this.wasBroken = broken;
    if (mended && this.role === "panel" && this.bot && (!this.inView || viewOpen())) {
      const b = this.bot;
      cx.spawn(async (cx) => { await this.greet(b, cx); this.loadChat(cx); cx.notify(); });
    }
    if (!this.leads()) return;
    if (env.signedIn === false) this.wasSignedOut = true;
    if (env.signedIn !== true) return;
    const again = this.wasSignedOut;
    this.wasSignedOut = false;
    cx.spawn(async (cx) => {
      for (const t of terminals().filter((t) => t.labels?.["bots-signin"] && t.state === "live")) {
        const r = await exec("hc", ["kill", t.address]); // it has done its job
        if (r.code !== 0) this.note = `Couldn't close the sign-in terminal: ${(r.stderr || r.stdout).trim()}`;
      }
      if (again) await this.restartStuck(cx);
      cx.notify();
    });
  }
  // Chats that still show the login screen: each is ended and given its unanswered message again, once.
  async restartStuck(cx) {
    for (const b of this.bots) {
      if (S.driverOf(b) !== "claude") continue;
      for (const t of S.termsOf(b)) {
        if (t.labels?.worker || t.labels?.run || S.statusAt(t) !== "blocked") continue;
        const chat = t.labels?.chat ?? S.HOME;
        try {
          if ((await S.hcState(t.address))?.kind !== "auth" || this.isSending(b, chat)) continue;
          await S.locked(`start-${b.slug}-${chat}`, () => this.restart(b, chat, t));
        } catch (e) { this.failed(`Couldn't start ${b.name} again: `, e, cx); }
      }
    }
  }
  // `t`, the terminal judged stuck: it is ended, and the last turn nothing answered goes again, whatever
  // it was (the owner's words, a worker's report, an item's answer).
  async restart(b, chat, t) {
    if (S.term(b, chat)?.address !== t.address) return; // another copy saw to it
    const items = await S.transcript(b, chat);
    const answer = (i) => i.kind === "text" && !i.error;
    const last = [...items].reverse().find((i) => answer(i) || (i.raw != null && !i.raw.startsWith("[Request interrupted")));
    // What it was started with, when the conversation doesn't show it yet.
    const kept = await S.unanswered(b, chat);
    const text = kept?.message ?? last?.raw ?? (chat === S.HOME && !items.some(answer) ? await this.greeting(b) : null);
    await S.signal(t);
    for (let i = 0; i < 20 && S.term(b, chat)?.address === t.address; i++) await exec("sleep", ["0.2"]);
    if (text == null) return;
    const owner = kept ? kept.owner : last?.kind === "user";
    if (b.paused) { await Mail.hold(b, text, chat, owner); return; }
    await this.sendOrHold(b, text, chat, owner);
  }
  // What no one can type again: when it can't be sent it goes with the next flush.
  async sendOrHold(b, text, chat, owner) {
    try { await this.sendTo(b, text, chat, { owner }); }
    catch (e) {
      if (!e?.unsure) await Mail.hold(b, text, chat, owner);
      throw e;
    }
  }
  // A new bot's first message: how to begin, and what it was made to do (`kick`, kept until it answers).
  async greeting(b) {
    const tp = b.template ? (await loadTemplates()).templates.find((x) => x.id === b.template) : null;
    return `${kickoff(tp)}${b.kick ? `\n\n${b.kick}` : ""}`;
  }
  // A bot nobody has talked to yet is started: it greets and asks for its first job.
  async greet(b, cx) {
    if (!b.first || S.term(b) || this.isSending(b, S.HOME)) return;
    if (S.driverOf(b) === "claude" && Env.envNow()?.signedIn === false) return; // it could only reach the login screen
    const turn = this.take(`kick-${b.slug}`, HANG.act);
    if (!turn) return;
    try {
      const held = null === await S.locked(`start-${b.slug}-${S.HOME}`, async () => {
        // Another copy may have started it: its terminal, or what it wrote down.
        if (S.term(b) || JSON.parse((await readTextFile(`${b.home}/bot.json`)) ?? "{}").first === false) return false;
        try { await this.sendTo(b, await this.greeting(b)); }
        catch (e) {
          // It may be running: not given again by itself (Try again still can).
          if (e?.unsure) await S.saveMeta(b, { first: false });
          throw e;
        }
        return true;
      });
      // A lock left by an app that closed expires by itself: looked at again until it has (slow()).
      this.greetAgain = held ? { slug: b.slug, at: Date.now() + 30000 } : null;
      if (held) this.note = `${b.name} is already being started. If nothing happens, Herdr tries again in a few minutes.`;
    }
    catch (e) { this.failed(`Couldn't start ${b.name}: `, e, cx); }
    finally { turn.done(); }
  }
  recheck(cx) { this.setup = { busy: "check" }; this.checkSetup(cx, true); cx.notify(); }
  // One button of the card at a time: `work` runs, and what goes wrong is said on the card.
  setupAct(key, what, cx, work) {
    const turn = this.take("setup-act", HANG.act);
    if (!turn) return;
    this.setup = { busy: key, errors: {} };
    cx.spawn(async (cx) => {
      try { await work(); }
      catch (e) {
        const text = `${what}: ${e?.message ?? e}`;
        this.setup.errors[key] = text;
        notify({ title: text, level: "error" });
      }
      finally { turn.done(); this.setup.busy = null; cx.notify(); }
    });
    cx.notify();
  }
  installSetup(key, cx) {
    this.setupAct(key, "Couldn't start the install", cx, async () => {
      const r = await Env.installTool(key);
      if (r?.terminal) run("terminal.peek", { terminal: r.terminal });
      this.setupAt = 0; // look again soon
    });
  }
  copySetup(key, command, cx) {
    cx.spawn(async (cx) => {
      if (!(await copyWorked(command))) return;
      this.setup = { ...this.setup, copied: key, copiedAt: Date.now() }; // watchSetup's timer takes "Copied" down
      cx.notify();
    });
    cx.notify();
  }
  // Claude Code asks to sign in by itself when it starts: it gets a terminal, which is shown.
  signIn(cx) {
    this.setupAct("signin", "Couldn't open Claude Code", cx, async () => {
      const open = () => terminals().find((t) => t.labels?.["bots-signin"] && t.state === "live");
      let t = open();
      if (!t) {
        await S.start(["bots-signin=1"], home(), [Env.envNow()?.tools?.claude?.path || (await S.resolve("claude"))]);
        for (let i = 0; i < 20 && !(t = open()); i++) await exec("sleep", ["0.2"]);
      }
      if (!t) throw new Error("Its terminal didn't appear. Run `claude` in a terminal and sign in there.");
      run("terminal.peek", { terminal: t.address });
      this.setupAt = 0;
    });
  }

  // One copy does what is done for every bot (keeper.js): the sidebar's where there is one.
  leads() { return Boolean(this.keeper?.leads()); }

  // One read at a time; whoever asks during it gets one more read after it.
  // `only`: what changed on disk (changedIn); null reads everything. `quiet`: asked by the folder
  // watch, so it draws only if what is shown changed.
  reload(cx, only = null, quiet = only !== null) {
    let r = this.reloading;
    if (r && Date.now() - r.at < HANG.reload) { r.again = together(r.again, only); if (!quiet) r.loud = true; return r.done; }
    r = this.reloading = { at: Date.now(), loud: !quiet };
    r.done = (async () => {
      try {
        for (let what = only; what !== undefined && this.reloading === r; what = r.again) {
          const loud = r.loud;
          r.again = undefined; r.loud = false; r.at = Date.now();
          await this.reloadOnce(cx, r, what, loud);
        }
      } finally { if (this.reloading === r) this.reloading = null; }
    })();
    return r.done;
  }

  // What a read can change on screen, to tell whether it changed anything.
  drawnData() {
    const shut = this.bot ? ["items", "workers", "automations"].filter((f) => S.cantList(`${this.bot.home}/${f}`)) : [];
    return JSON.stringify([shut, this.groups, this.folders, this.problems, this.listError, this.listed, this.room, this.roomItems?.length, this.roomItems?.at(-1)?.id, this.roomTurns, this.bots, this.itemsBy, this.workersBy, this.purpose, this.botErrors, this.suggBy, this.waitsBy, this.panelBy?.[this.sel],
      this.sel, this.chat, this.disk, this.theirs, this.fileError, this.note]);
  }

  async reloadOnce(cx, r, only, loud) {
    let failed = null, listed = null;
    const was = this.drawnData();
    try {
      if (only && this.listed && !this.listError) {
        // Only those bots: their bot.json and folders, and no look for new ones.
        const now = new Map(await Promise.all([...only.keys()].map(async (slug) => [slug, await S.readBot(slug)])));
        if (this.reloading !== r) return;
        if ([...now].every(([slug, b]) => b && !b.deletedAt && this.bots.some((x) => x.slug === slug))) { this.bots = this.bots.map((b) => now.get(b.slug) ?? b); } else only = null;
      } else only = null;
      if (!only) {
        const [bots, groups] = await Promise.all([S.listBots(), G.listGroups().catch((e) => { failed = `Couldn't read your groups: ${e?.message ?? e}`; return this.groups; })]);
        if (this.reloading !== r) return; // it hung, and a newer read took over
        this.bots = bots; this.groups = groups;
        this.deletedBots = (S.listBots.deleted ?? []).map((b) => ({ key: b.slug, at: b.deletedAt, name: b.name }));
        this.problems = S.listBots.problems ?? [];
        this.listed = true;
        this.listError = bots.length ? null : this.problems.find((p) => p.slug === "")?.error ?? null;
      }
      const some = only ? this.bots.filter((b) => only.has(b.slug)) : this.bots;
      // Every bot's folders are listed at once: a process for each would add up on Windows.
      listed = await S.listDirs(some.flatMap((b) => ["workers", "items", "automations"].map((f) => `${b.home}/${f}`)));
      for (const b of some) {
        try {
          this.workersBy[b.slug] = await W.listWorkers(b, listed);
          this.itemsBy[b.slug] = await S.listItems(b, new Set(this.workersBy[b.slug].filter(W.workerLive).map((w) => w.item).filter(Boolean)), listed);
          this.purpose[b.slug] = await S.purposeOf(b);
          this.forgetGone(b, listed);
          delete this.botErrors[b.slug];
        } catch (e) { this.botErrors[b.slug] = `Couldn't read ${b.name}: ${e?.message ?? e}`; failed ??= this.botErrors[b.slug]; continue; }
        if (this.leads()) { try { await S.writeDigest(b, this.itemsBy[b.slug], this.workersBy[b.slug]); } catch {} }
        if (this.role === "sidebar") {
          try { this.suggBy[b.slug] = (await W.suggestions(b)).list.filter((x) => x.state === "open" && !x.seen).length; } catch {}
          try { this.waitsBy[b.slug] = (await R.listAutomations(b, listed)).filter((a) => a.enabled && a.at != null).sort((x, y) => x.at - y.at)[0] ?? null; } catch {}
        }
      }
      if (this.role === "sidebar" && !only) {
        try { this.folders = await F.readFolders(); share("bots.folderlist", this.folders); }
        catch (e) { failed ??= e.message; } // the ones read before stay
      }
    } catch (e) {
      failed = `Couldn't read your bots: ${e?.message ?? e}`;
      this.listed = true;
      if (!this.bots.length) this.listError = failed;
    }
    // What a read said goes once a read works.
    if (failed) this.note = this.readNote = failed;
    else if (!only && this.readNote && this.noteText === this.readNote) this.noteText = null;
    if (this.role === "sidebar") this.fit(cx);
    else await this.reloadPanel(cx, only, listed);
    // A change on disk that shows nowhere draws nothing. (The read every minute still draws: what is
    // said of times moves on.)
    if (loud || this.drawnData() !== was) cx.notify();
  }

  // The owner's projects: the folders of the spaces open on this computer.
  projects() {
    const ps = panes(), seen = new Set(), out = [];
    for (const s of spaces().filter((x) => !x.machine)) {
      const tabs = new Set((s.tabs ?? []).map((c) => c.id));
      const path = ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
      if (!path || path === home() || seen.has(path) || slashed(path).startsWith(slashed(this.root))) continue;
      const agents = ps.filter((p) => tabs.has(p.tab) && p.program?.agent).map((p) => {
        const t = terminals().find((x) => x.address === p.terminal);
        return { name: p.program.name, title: String(p.title ?? "").replace(/^[^\p{L}\p{N}]+/u, ""), status: typeof t?.status === "string" ? t.status : "open" };
      });
      seen.add(path); out.push({ name: s.name, path, agents });
    }
    return out;
  }

  // Every half minute: what bots asked of the app, schedules and their runs, mail, workers, the
  // journal, usage limits, idle agents, and the runs a bot makes on its own (tidying its memory; Look around, when it is on).
  async keepGoing(cx, turn) {
    const budget = { left: C.CLOSE_AT_ONCE }; // chats closed in this pass, over all bots
    const lost = () => turn && !turn.mine(); // a later upkeep took over: two would send mail and start runs twice
    const awake = !(this.settleUntil > Date.now());
    const projects = this.projects();
    try { await S.writeRoster(this.bots); await W.writeProjects(this.bots, projects); } catch {}
    for (const g of this.groups ?? []) { if (lost()) return; try { if (await this.readGroup(g)) await G.tick(g, this.bots); } catch {} }
    // One look at every folder the steps below empty: an empty one costs no process of its own.
    const listed = await S.listDirs(this.bots.flatMap((b) => ["requests", "automations", "outbox", "workers", "items"].map((f) => `${b.home}/${f}`)));
    for (const b of this.bots) {
      if (lost()) return;
      if (await S.isDeleted(b)) continue; // deleted since the list was read
      const open = { name: `bots.open-${b.slug}` }, holds = (folder) => listed?.get(`${b.home}/${folder}`)?.length !== 0;
      try {
        for (const d of holds("requests") ? await W.processRequests(b, this.bots) : []) if (d.kind === "offer") notify({ title: `${b.name} proposes a new bot`, body: `${d.offer.name}: ${d.offer.purpose}`, action: open });
      } catch {}
      if (awake) { try { for (const f of await R.runDue(b, holds("automations"))) this.couldNot(b, f.text); } catch {} }
      try {
        for (const r of await R.tickRuns(b)) {
          if (r.outcome === "failed") this.couldNot(b, r.text);
          else if (b.notify?.done !== false && !(viewOpen() && shared("bots.shown") === b.slug)) notify({ title: `${b.name}: ${r.name} finished`, body: clip(r.text, 140), level: "success", action: open });
          setShared("bots.last", { ...(shared("bots.last") ?? {}), [b.slug]: { text: clip(`${r.name} ${r.outcome === "failed" ? "couldn't finish" : "finished"}: ${r.text}`, 60), at: Date.now() } });
          setShared("bots.ran", { slug: b.slug, at: Date.now() }); // its result is kept where no folder watch looks
        }
      } catch {}
      try { if (holds("outbox")) await Mail.deliverOutbox(b, this.bots); } catch {}
      try { await Mail.settleRequests(b, this.bots); } catch {}
      try { await Mail.flush(b); } catch {}
      try { await Mail.tidy(b); } catch {}
      try { if (holds("workers")) await W.tickWorkers(b, projects); } catch {}
      // Items closed too early go back before the journal hears of them; waits nothing ends; finished chats.
      try {
        if (listed?.get(`${b.home}/items`)?.some((f) => f.file.startsWith(".moving-"))) await S.recoverMoves(b, this.bots);
        const items = this.itemsBy[b.slug] ?? [], workers = this.workersBy[b.slug] ?? [];
        const back = await C.guardCloses(b, items);
        await W.journal(b, items.filter((i) => !back.includes(i.n)));
        await C.checkBacks(b, items, workers);
        await C.closeChats(b, items, workers, budget);
      } catch (e) { this.couldNot(b, `Herdr couldn't look after its items and chats: ${e?.message ?? e}`); }
      try { await this.continueLimited(b); } catch (e) { this.couldNot(b, `It couldn't continue after its usage limit: ${e?.message ?? e}`); }
      // The liveliest step of a working chat, for its row.
      try {
        const at = S.driverOf(b) === "claude" ? S.chatsOf(b).find((c) => S.statusOf(b, c.id) === "working") : null;
        const step = at?.session ? [...(await S.claudeTranscript(at.session, 12))].reverse().find((i) => i.kind === "step") : null;
        if (step) this.liveStep[b.slug] = clip(step.text, 60); else delete this.liveStep[b.slug];
      } catch {}
      const st = S.overall(b), busy = st === "working" || st === "starting" || st === "blocked";
      // Memory lines the bot took out are put back once it has stopped working (a turn's end does it sooner, see turnEnded).
      if (!busy) { try { await M.guard(b); } catch {} }
      // Claude Code stays running between messages: one nobody has used for a while is ended.
      for (const t of S.termsOf(b)) {
        const s = S.statusAt(t);
        if (S.driverOf(b) !== "claude" || (s !== "idle" && s !== "done")) { delete this.idle[t.address]; continue; }
        this.idle[t.address] ??= Date.now();
        if (Date.now() - this.idle[t.address] > IDLE_STOP) { delete this.idle[t.address]; try { await exec("hc", ["kill", t.address]); } catch {} }
      }
      if (!awake) continue;
      try {
        if (await W.lookDue(b)) this.background(b, "look", cx);
        else if (!busy && (await W.tidyDue(b))) this.background(b, "tidy", cx); // never while one of its conversations runs a turn
      } catch {}
    }
    const gone = C.CLOSE_AT_ONCE - budget.left;
    if (gone) notify({ title: `Closed ${gone} finished or quiet ${gone === 1 ? "chat" : "chats"}`, body: "To open one again: its bot's ⋯ menu, Reopen a closed chat…" });
  }

  // Tells the owner that something a bot does on its own did not finish (its third notification switch).
  couldNot(b, text) {
    if (b.notify?.failed !== false && !b.paused) notify({ title: `${b.name} couldn't finish`, body: text, level: "error", action: { name: `bots.open-${b.slug}` } });
  }

  // A chat that stopped at its usage limit goes on by itself once the limit has reset.
  async continueLimited(b) {
    const l = (shared("bots.limit") ?? {})[b.slug];
    if (!l || l.reset == null || Date.now() < l.reset) return;
    if (Date.now() <= l.reset + 600000 && (l.continued || b.paused)) return; // nothing to do, and no lock for it
    // Looked at again and marked under a lock: two copies can both lead for a moment (keeper.js).
    await S.locked(`limit-${b.slug}`, () => this.goOnAfterLimit(b));
  }
  // What it does, and what a sender that died leaves, is keeper.js's.
  goOnAfterLimit(b) { return goOn(b, (text, chat) => this.sendTo(b, text, chat)); }

  // Look around or a tidy-up: a run of its own, once at a time per bot, whichever copy asks.
  background(b, kind, cx) {
    if (kind === "look" && !W.LOOK_AROUND) return;
    const turn = this.take(`bg-${b.slug}`, HANG.background);
    if (!turn) return;
    this.running[b.slug] = kind;
    cx.spawn(async (cx) => {
      const lock = `${S.stateDir(b)}/${kind}.lock`;
      const what = kind === "look" ? "Look around" : "Tidy-up";
      let ours = false;
      try {
        await exec("sh", ["-c", 'mkdir -p "$1"; find "$2" -maxdepth 0 -mmin +20 -exec rmdir {} \\; 2>/dev/null; true', "sh", S.stateDir(b), lock]);
        ours = (await exec("mkdir", [lock])).code === 0;
        if (!ours) return; // another copy is at it
        if (kind === "look") {
          const r = await W.lookAround(b);
          if (r.added && b.notify?.needs !== false) notify({ title: `${b.name} has ${r.added === 1 ? "a suggestion" : `${r.added} suggestions`}`, action: { name: `bots.open-${b.slug}` } });
          this.said = r.open ? null : "Looked around: nothing to suggest now.";
        } else {
          const did = await W.tidyUp(b);
          this.said = did.none ? "No new chats since the last tidy-up, so there was nothing to tidy." : did.changes ? `Tidied memory · ${did.changes} ${did.changes === 1 ? "change" : "changes"}` : "Tidied memory: nothing needed changing.";
        }
      } catch (e) {
        // A usage limit is not a failure: the run waits for the reset.
        if (e?.limit) this.note = `${what} stopped at the usage limit${e.limit.reset ? `; it tries again after ${hhmm(e.limit.reset)}` : ""}.`;
        else {
          this.note = `${what} didn't finish: ${e?.message ?? e}`;
          if (e?.turnedOff) this.couldNot(b, `${what} was turned off after 10 runs in a row failed.`);
          else if (e?.first) this.couldNot(b, `${what} didn't finish: ${e?.message ?? e}`);
        }
      }
      finally {
        if (ours) { try { await exec("rmdir", [lock]); } catch {} }
        if (turn.mine()) { delete this.running[b.slug]; turn.done(); }
        if (this.role === "panel") await this.reloadPanel(cx);
        cx.notify();
      }
    });
    cx.notify();
  }

  // Every two seconds: tells the owner when a bot starts needing them, and sees each chat's turn end.
  watchBots(cx) {
    const busy = (s) => s === "working" || s === "starting" || s === "blocked";
    // An OpenCode turn says it asks, or is taken up again after the app was closed, only when looked at.
    for (const b of this.bots) if (S.driverOf(b) === "opencode") for (const c of S.allChats(b)) watchTurn(b, c.id).catch(() => {});
    const snap = snapshot(this), atOpen = [];
    for (const b of this.bots) {
      for (const c of S.allChats(b)) {
        const key = `${b.slug}/${c.id}`, now = snap.of(b).statusOf(c.id), before = this.wasChat[key];
        this.wasChat[key] = now;
        if (busy(before) && !busy(now)) this.turnEnded(b, c, cx);
      }
      const n = this.needs(b, snap), prev = this.was[b.slug], items = snap.of(b).asks.length;
      // What waits apart from OpenCode's turns: a rise there is new whatever those show.
      const rest = n - snap.of(b).terms.filter((t) => t.labels?.turn && S.statusAt(t) === "blocked").length;
      this.was[b.slug] = { n, rest };
      // The first look since the app started (not since this copy did) says what already waits in an agent.
      const looked = shared("bots.looked") ?? {}, first = !prev && !looked[b.slug];
      if (first) setShared("bots.looked", { ...looked, [b.slug]: true });
      // A follower started anew shows the same asks again: they are not said again.
      const ids = S.driverOf(b) === "opencode" ? S.allChats(b).flatMap((c) => askIds(b.slug, c.id)) : [];
      const told = ((this.toldAsks ??= {})[b.slug] ??= new Set()), again = ids.length > 0 && ids.every((id) => told.has(id)) && rest <= prev?.rest;
      for (const id of ids) told.add(id);
      if (n <= (prev ? prev.n : first ? items : n) || again || b.paused || b.notify?.needs === false) continue;
      if (viewOpen() && shared("bots.shown") === b.slug) continue;
      const asked = (this.itemsBy[b.slug] ?? []).filter((i) => i.status === "needs_you" && !i.snoozed).sort((x, y) => y.mtime - x.mtime)[0];
      const say = () => notify(asked?.ask ? { title: `${b.name} asked you`, body: `#${asked.n} ${asked.title} · ${asked.ask.question}`, level: "warning", action: { name: `bots.open-${b.slug}` } }
        : { title: `${b.name} needs you`, level: "warning", action: { name: `bots.open-${b.slug}` } });
      if (first) atOpen.push(say); else say();
    }
    // (Found waiting as the app opened: one notification for all of them.)
    if (atOpen.length > 1) notify({ title: `${atOpen.length} bots need you`, level: "warning" });
    else atOpen[0]?.();
  }

  // A chat's turn is over: its own edits are its own news, memory is guarded, a usage limit is
  // noticed, the bot's row says what it said, and the owner is told (not for a quiet turn, not for a paused bot).
  turnEnded(b, c, cx) {
    cx.spawn(async (cx) => {
      try { await M.guard(b, c.title); } catch {}
      try { await sawNow(b, c.id); } catch {}
      if (c.room) { // its reply goes to the room, and whoever it mentions is asked next
        const g = (this.groups ?? []).find((x) => G.roomChat(x) === c.id);
        try { if (g && (await G.tick(g, this.bots))) { this.groups = await G.listGroups(); if (!(viewOpen() && shared("bots.room") === g.id) && b.notify?.done !== false) notify({ title: `${b.name} replied in ${g.name}`, level: "success", action: { name: `bots.groupopen-${g.id}` } }); } } catch {}
        cx.notify();
        return;
      }
      try { await C.guardCloses(b, await S.listItems(b)); } catch (e) { this.couldNot(b, `Herdr couldn't check what it closed: ${e?.message ?? e}`); }
      try {
        const items = S.driverOf(b) === "screen" ? [] : await S.transcript(b, c.id);
        // What it said after the last thing it was told: nothing means a quiet turn.
        let from = -1;
        for (let i = items.length - 1; i >= 0; i--) if (!["text", "step", "item", "limit", "error"].includes(items[i].kind)) { from = i; break; }
        const tail = items.slice(from + 1);
        if (c.id !== S.HOME && !b.paused) { try { await C.sideFailed(b, c, items[from], tail); } catch (e) { this.couldNot(b, `A side chat's turn failed and its Home Chat couldn't be told: ${e?.message ?? e}`); } }
        const limit = tail.find((i) => i.kind === "limit"), said = [...tail].reverse().find((i) => i.kind === "text");
        const limits = shared("bots.limit") ?? {};
        // (The same limit again, from a second copy that leads for a moment, is not armed again.)
        if (limit) { if (limits[b.slug]?.chat !== c.id || limits[b.slug].reset !== limit.reset) setShared("bots.limit", { ...limits, [b.slug]: { chat: c.id, reset: limit.reset, window: limit.window, at: Date.now(), continued: false } }); }
        else if (limits[b.slug]?.chat === c.id && said) { const { [b.slug]: _gone, ...rest } = limits; setShared("bots.limit", rest); }
        if (said) {
          const text = clip(`${c.id === S.HOME ? "" : `${c.title} · `}${said.text}`, 60);
          const last = shared("bots.last") ?? {};
          if (last[b.slug]?.text !== text) setShared("bots.last", { ...last, [b.slug]: { text, at: said.at || Date.now() } });
          const looking = viewOpen() && shared("bots.shown") === b.slug;
          if (!looking && !b.paused && b.notify?.done !== false && !this.needs(b)) notify({ title: `${b.name} finished`, body: clip(said.text, 120), level: "success", action: { name: `bots.open-${b.slug}` } });
        }
      } catch {}
      cx.notify();
    });
  }

  // How many things of this bot wait for the owner: its questions, and its agents asking in their terminals.
  needs(b, snap = snapshot(this)) { return snap.of(b).needs; }

  // The bot's picture with its mark, and its second line (side.js).
  avatar(b, t, size, ring) { return face(this, b, t, size, ring); }
  line(b, t) {
    const [text, strong, color] = lineOf(this, b);
    return div().truncate().text_color(color ?? (strong ? t.foreground : b.paused ? t.dim : t.muted)).child(text);
  }

  // ---- the sidebar section: its state and what its controls do (drawn in side.js) ----

  initSidebar(cx) {
    this.query = InputState.new({ placeholder: "Search bots", value: "" });
    this.query.on("change", (_e, cx) => { this.searchAt = 0; this.fit(cx); cx.notify(); });
    this.query.on("focus", (_e, cx) => { this.queryFocused = true; cx.notify(); });
    this.query.on("blur", (_e, cx) => { this.queryFocused = false; cx.notify(); });
    // Where the list and the rail are scrolled: a key on a row out of sight only brings it back.
    this.sideScroll = ScrollHandle.new(); this.railScroll = ScrollHandle.new();
    this.sideFocus = cx.focus_handle(); this.hung = hangState(cx, this.sideFocus);
    this.query.on("submit", () => { const hit = this.results()[this.searchAt ?? 0]; if (hit) this.openEntry(hit); });
    this.renameInput = InputState.new({ placeholder: "Name", value: "" });
    this.renameInput.on("submit", (_e, cx) => { const key = this.renaming; this.commitRename(cx); this.backToRow(key, cx); });
    this.renameInput.on("blur", (_e, cx) => this.commitRename(cx));
    this.moreWorkers = {}; // slug -> its finished workers are all listed
  }

  // The owner's commands for this section: menus, notifications and keys come back here.
  listen(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        try {
        menuIn(this.hung);
        const [verb, ...rest] = c.split("-");
        const arg = rest.join("-");
        const [slug, chat] = arg.split("~");
        const b = this.bots.find((x) => x.slug === slug);
        const g = (this.groups ?? []).find((x) => x.id === arg);
        if (c === "back") comeBack(cx);
        screenCommand(this, c);
        if (c === "new") newBotDialog();
        else if (c === "templates") templatesDialog();
        else if (verb === "newfrom") newBotDialog(arg);
        else if (c === "import") menu([["From a package (.zip)…", "importzip"], ["From a bot folder…", "importfolder"], ["From another app…", "importapp"]]);
        else if (c === "importapp") importDialog();
        else if (c === "importzip" || c === "importfolder") this.importBot(c === "importzip", cx);
        else if (c === "newgroup") groupDialog();
        else if (c === "newfolder") this.newFolder(null, cx);
        else if (verb === "tofolder" && b) this.folderPickMenu(b.slug);
        else if (verb === "gtofolder" && g) this.folderPickMenu(`g:${g.id}`);
        else if (verb === "fto" || verb === "fout" || verb === "fnew") {
          // "<folder>~<entry>", or the entry alone; a group is "g.<id>" (no bot's slug has a dot).
          const [first, second] = arg.split("~"), key = (second ?? first).replace(/^g\./, "g:");
          if (verb === "fnew") this.newFolder(key, cx);
          else this.moveTo(key, verb === "fto" ? first : null, cx);
        }
        else if (verb === "frename") this.renameFolder(arg, cx);
        else if (verb === "fup" || verb === "fdown") this.move(F.folderKey(arg), verb === "fup" ? -1 : 1, cx);
        else if (verb === "fadd") this.folderAddMenu(arg);
        else if (verb === "fdelete") {
          const f = this.folderList().find((x) => x.id === arg);
          if (f) sureDialog(this, { title: `Delete ${f.name}?`, detail: "Its bots and groups go back to the list. Nothing else is deleted." }, "folder", f.id);
        }
        else if (verb === "sort") setShared("bots.sort", arg);
        else if (c === "hidepaused") setShared("bots.hidePaused", !shared("bots.hidePaused"));
        else if (c === "hidesleeping") setShared("bots.hideSleeping", !shared("bots.hideSleeping"));
        else if (verb === "open" && b) openPanel({ slug: b.slug }, b.name);
        else if (verb === "groupopen" && g) openRoom(g.id, g.name);
        else if (verb === "settings" && b) openPanel({ slug: b.slug, side: "settings" }, b.name);
        else if (verb === "rename" && b) this.startRename(b.slug, b.name, cx);
        else if (verb === "fold" && b) this.toggleFold(b.slug, cx);
        else if (c === "closeview") { /* the bot view's own copy leaves */ }
        else if (verb === "reopen" && b) this.chatCommand(verb, b, chat, cx);
        else if (verb === "hand" && b) handDialog({ bot: b.slug });
        else if ((verb === "pause" || verb === "resume") && b) this.act(cx, () => S.saveMeta(b, { paused: verb === "pause" }));
        else if (verb === "copy" && b) copyWorked(b.home);
        else if ((verb === "read" || verb === "unread") && b) setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [b.slug]: verb === "read" ? Date.now() : 0 });
        else if ((verb === "up" || verb === "down") && b) this.move(b.slug, verb === "up" ? -1 : 1, cx);
        else if (verb === "chatopen" && b) openPanel({ slug: b.slug, chat }, b.name);
        else if (verb === "chatclose" && b && chat !== S.HOME) this.act(cx, () => S.closeChat(b, chat));
        else if (verb === "chatdel" && b && chat !== S.HOME) this.askDeleteChat(b, chat);
        else if (verb === "grename" && g) this.startRename(`g:${g.id}`, g.name, cx);
        else if (verb === "gmembers" && g) groupDialog(g.id);
        else if ((verb === "gread" || verb === "gunread") && g) setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [`g:${g.id}`]: verb === "gread" ? Date.now() : 0 });
        else if (verb === "gdelete" && g) sureDialog(this, { title: `Delete ${g.name}?`, detail: "Its bots are not deleted." }, "group", g.id);
        else if (verb === "delete" && b) sureDialog(this, { title: `Delete ${b.name}?`,
          detail: `Its folder is moved to ${S.removedDir().replace(home(), "~")}, with its soul and memory. Nothing is erased, and it can be undone for a minute.` }, "bot", b.slug);
        else if (verb === "yes") this.confirmed(answered(this, c), cx);
        } catch (e) { this.failed("That didn't work: ", e, cx); } // the next command is still heard
        cx.notify();
      }
    });
  }

  // `key`: what a second press must not do again while the first is at it.
  act(cx, work, key) {
    const turn = key ? this.take(key, HANG.act) : null;
    if (key && !turn) return;
    cx.spawn(async (cx) => {
      // (`work` takes this task's context when it draws after waiting.)
      try { await work(cx); this.note = null; } catch (e) { this.failed("", e, cx); }
      finally { turn?.done(); }
      await this.reload(cx);
    });
  }

  // Brings in a bot from a package another Herdr made (a zip, or the folder it unpacks to) or from a bot's own folder.
  importBot(zip, cx) {
    const turn = this.take("import", HANG.upkeep);
    if (!turn) return;
    cx.spawn(async (cx) => {
      try {
        const from = zip ? await chooseZip() : await pickFolder({ prompt: "Import this bot folder" });
        if (!from) return;
        const slug = await importPackage(from, await S.listBots());
        await this.reload(cx);
        const b = this.bots.find((x) => x.slug === slug);
        notify({ title: `Imported ${b?.name ?? slug}`, body: "Its schedules arrived turned off. Open it to start it.", action: { name: `bots.open-${slug}` } });
      } catch (e) { notify({ title: "Couldn't import the bot", body: String(e?.message ?? e), level: "error" }); }
      finally { turn.done(); }
      cx.notify();
    });
  }

  /** The templates and their skills (templates.json). */
  templates() { return loadTemplates(); }

  openEntry(e) {
    if (e.kind === "bot") openPanel({ slug: e.b.slug }, e.b.name); else openRoom(e.g.id, e.g.name);
  }

  // Bots and groups as the owner arranged or sorted them, without the ones a filter leaves out.
  entries(snap = snapshot(this), all = false) {
    const last = snap.get("bots.last") ?? {}, order = snap.get("bots.order") ?? [], sort = snap.get("bots.sort") ?? "manual";
    const hidePaused = !all && snap.get("bots.hidePaused");
    const list = [
      ...this.bots.filter((b) => !(hidePaused && b.paused)).map((b) => ({ kind: "bot", key: b.slug, b, name: String(b.name), at: Math.max(last[b.slug]?.at ?? 0, Date.parse(b.created ?? "") || 0) })),
      ...(this.groups ?? []).map((g) => ({ kind: "group", key: `g:${g.id}`, g, name: String(g.name), at: Math.max(g.latest?.at ?? 0, g.created ?? 0) })),
    ];
    // A bot that can't be worked out sorts as quiet; its row says what is wrong.
    const needs = (e) => { try { return e.kind === "bot" && this.needs(e.b, snap) ? 1 : 0; } catch { return 0; } };
    const place = (e) => order.indexOf(e.key); // one never placed (-1) goes on top
    if (sort === "name") list.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === "recent") list.sort((a, b) => b.at - a.at);
    else if (sort === "activity") list.sort((a, b) => needs(b) - needs(a) || b.at - a.at);
    else list.sort((a, b) => place(a) - place(b) || b.at - a.at);
    return list;
  }

  // What the search finds: names first, then what a bot is for, each with what to show of the match.
  results(snap) {
    const q = this.query.value().trim(), byName = [], byPurpose = [];
    for (const e of this.entries(snap)) {
      const m = matchOf(e.name, q);
      if (m) { byName.push({ ...e, match: m }); continue; }
      const purpose = e.kind === "bot" ? this.purpose[e.b.slug] ?? "" : "", pm = matchOf(purpose, q);
      if (pm) { const from = Math.max(0, pm[0] - 24); byPurpose.push({ ...e, snippet: `${from ? "…" : ""}${purpose.slice(from, from + 90)}` }); }
    }
    return [...byName, ...byPurpose];
  }

  toggleSearch(cx) {
    this.searching = !this.searching; this.searchAt = 0;
    if (this.searching) this.query.focus(); else this.query.set_value("");
    this.fit(cx); cx.notify();
  }
  searchKey(e, cx) {
    const n = this.results().length;
    if (e.key === "down") this.searchAt = Math.min(Math.max(0, n - 1), (this.searchAt ?? 0) + 1);
    else if (e.key === "up") this.searchAt = Math.max(0, (this.searchAt ?? 0) - 1);
    else if (e.key === "escape") this.toggleSearch(cx);
    else return;
    cx.notify();
  }

  unfolded(slug) { return Boolean((shared("bots.unfolded") ?? {})[slug]); }
  toggleFold(slug, cx) {
    const all = { ...(shared("bots.unfolded") ?? {}) };
    if (all[slug]) delete all[slug]; else all[slug] = true;
    setShared("bots.unfolded", all); this.fit(cx);
  }
  foldAll(open, cx) {
    setShared("bots.unfolded", open ? Object.fromEntries(this.bots.map((b) => [b.slug, true])) : {}); this.fit(cx);
  }

  // Renaming in place: Enter or a click elsewhere keeps the name, Esc drops it.
  startRename(key, name, cx) {
    this.renaming = key; this.drag = null;
    hangLet(this.hung); // a rename picked from a menu: the keyboard is the field's now
    this.renameInput.set_value(name); this.renameInput.focus();
    this.renameInput.set_selected_range({ start: 0, end: name.length });
    // The field is drawn by the next frame at the soonest, so the keyboard is asked for again then.
    cx?.timer.after(60, (cx) => { if (this.renaming === key) this.renameInput.focus(); cx.notify(); });
    cx?.notify();
  }
  commitRename(cx) {
    const key = this.renaming, name = this.renameInput.value().trim().slice(0, 64);
    if (!key) return;
    this.renaming = null;
    if (key.startsWith("folder:")) { this.nameFolder(key.slice(7), name.slice(0, F.NAME_MAX), cx); cx.notify(); return; }
    const b = this.bots.find((x) => x.slug === key), g = (this.groups ?? []).find((x) => `g:${x.id}` === key);
    if (!name) { cx.notify(); return; }
    if (b && name !== b.name) {
      if (this.bots.some((x) => x !== b && x.name.toLowerCase() === name.toLowerCase())) notify({ title: "Another bot already has that name.", level: "warning" });
      else this.act(cx, async () => { await S.saveMeta(b, { name }); await S.brief(b); });
    } else if (g && name !== g.name) this.act(cx, () => G.saveGroup({ ...g, name }));
    cx.notify();
  }

  cancelRename(cx) { const key = this.renaming; this.renaming = null; cx.notify(); this.backToRow(key, cx); }
  // Ended by a key: the keyboard goes back to the row. A press elsewhere has put it where it wants it.
  backToRow(key, cx) {
    if (!key) return;
    const id = key.startsWith("folder:") ? `side-folder-${key.slice(7)}` : key.startsWith("g:") ? `side-group-${key.slice(2)}` : `side-${key}`;
    handBack(this.hung, id, cx);
  }

  // ---- bot folders (folders.js): the list as drawn, and moving what is in it ----

  folderList(snap) { return (snap ? snap.get : shared)("bots.folderlist") ?? this.folders ?? []; }
  // Folders, then what is in none, each folder with its members. `all`: the paused hidden ones too.
  tree(snap = snapshot(this), all = false) {
    return F.arrange(this.entries(snap, all), this.folderList(snap), (snap.get("bots.sort") ?? "manual") === "manual", snap.get("bots.order") ?? []);
  }
  rows(snap = snapshot(this)) { return F.visible(this.tree(snap)); }
  rowHeight(e, snap = snapshot(this)) {
    if (e.kind === "folder") return ROW + (!e.folder.folded && !e.members.length ? SUB : 0);
    let nest = 0;
    if (e.kind === "bot") { try { nest = nestedCount(this, e.b, snap); } catch {} } // its row says what is wrong
    return ROW + nest * SUB;
  }

  // Shown at once, then written: `change(list)` returns the new list, and is applied again to the file as it is by then.
  editFolders(cx, change) {
    const before = this.folderList();
    this.folders = change(before); setShared("bots.folderlist", this.folders);
    this.fit(cx); cx?.notify();
    this.folderEdits = (this.folderEdits ?? 0) + 1;
    // In turn: a rename must not reach the file before the folder it names.
    const saved = (this.folderQueue ?? Promise.resolve()).then(() => F.changeFolders(change));
    this.folderQueue = saved.catch(() => {});
    cx.spawn(async (cx) => {
      try { this.folders = await saved; }
      catch (e) {
        this.failed("Couldn't save your folders: ", e, cx);
        try { this.folders = await F.readFolders(); } catch { this.folders = before; } // said above
      }
      this.folderEdits--;
      setShared("bots.folderlist", this.folders); this.fit(cx); cx.notify();
    });
  }
  // What another window changed: one file read, no process.
  async refreshFolders(cx) {
    if (this.folderEdits) return;
    let now;
    try { now = await F.readFolders(); } catch (e) { this.note = e.message; return; }
    if (this.folderEdits || JSON.stringify(now) === JSON.stringify(this.folderList())) return;
    this.folders = now; share("bots.folderlist", now); this.fit(cx); cx.notify();
  }
  // A deleted bot or group leaves its folder, so one made later under the same name doesn't turn up there.
  async unfile(key) {
    try {
      if (!(await F.readFolders()).some((f) => f.keys.includes(key))) return;
      this.folders = await F.changeFolders((list) => F.fileInto(list, key, null)); share("bots.folderlist", this.folders);
    } catch (e) { this.note = e.message; }
  }
  freeName(base, but) {
    const taken = new Set(this.folderList().filter((f) => f.id !== but).map((f) => f.name.toLowerCase()));
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base} ${i}`;
    return name;
  }
  // A new folder goes on top, takes `key` along if it was made for one, and asks for its name in place.
  newFolder(key, cx) {
    // The rail draws no folders: named in a dialog, never in a row that isn't there (that would stop all dragging).
    if ((this.width ?? 999) < 160) {
      this.ask({ title: "New folder", label: "Name", value: this.freeName("New folder"), ok: "Create", required: true, max: F.NAME_MAX },
        (name, cx) => this.addFolder(key, this.freeName(String(name).trim().slice(0, F.NAME_MAX) || "New folder"), cx));
      return;
    }
    setShared("bots.folded", false);
    if (this.searching) { this.searching = false; this.query.set_value(""); }
    this.renameFolder(this.addFolder(key, this.freeName("New folder"), cx), cx);
  }
  addFolder(key, name, cx) {
    const id = F.newId();
    this.editFolders(cx, (list) => (list.some((f) => f.id === id) ? list : [{ id, name, folded: false, keys: [] }, ...(key ? F.fileInto(list, key, null) : list)])
      .map((f) => (f.id === id && key ? { ...f, keys: [key] } : f)));
    return id;
  }
  renameFolder(id, cx) {
    const f = this.folderList().find((x) => x.id === id);
    if (!f) return;
    this.startRename(F.folderKey(id), f.name, cx);
  }
  nameFolder(id, name, cx) {
    const f = this.folderList().find((x) => x.id === id);
    if (!f || !name || name === f.name) return;
    if (this.freeName(name, id) !== name) { notify({ title: "Another folder already has that name.", level: "warning" }); return; }
    this.editFolders(cx, (list) => list.map((x) => (x.id === id ? { ...x, name } : x)));
  }
  foldFolder(id, folded, cx) { this.editFolders(cx, (list) => list.map((f) => (f.id === id ? { ...f, folded } : f))); }

  // Puts a row somewhere else in the tree (folders.js moveEntry's `to`). `place`: the owner chose where it
  // stands, so what is shown becomes the manual order. Only filing it elsewhere leaves another sort alone.
  relocate(key, to, cx, place = true) {
    const moved = F.moveEntry(this.tree(snapshot(this), true), this.folderList(), key, to);
    if (!moved) return;
    if (place || (shared("bots.sort") ?? "manual") === "manual") { setShared("bots.order", moved.order); setShared("bots.sort", "manual"); }
    if (moved.refiled) this.editFolders(cx, (list) => F.fileInto(list, key, to.folder ?? null));
    else cx?.notify();
  }
  moveTo(key, folder, cx) {
    if (folder && !this.folderList().some((f) => f.id === folder)) return; // deleted meanwhile
    this.relocate(key, { folder }, cx, false);
    if (folder && this.folderList().find((f) => f.id === folder)?.folded) this.foldFolder(folder, false, cx);
  }
  // One step up or down among its neighbours: the folder's members, or the folders and loose rows.
  move(key, by, cx) {
    const tree = this.tree(), folder = tree.find((r) => r.members?.some((m) => m.key === key));
    const siblings = folder ? folder.members : tree;
    const at = siblings.findIndex((x) => x.key === key), next = siblings[at + by];
    if (at >= 0 && next) this.relocate(key, { folder: folder?.folder.id ?? null, relativeTo: next.key, after: by > 0 }, cx);
  }

  // Dragging a row to another place: in the manual order only, and not while searching.
  dragDown(key, e) {
    if ((shared("bots.sort") ?? "manual") !== "manual" || (this.searching && this.query.value().trim()) || this.renaming || !e?.position) return;
    const index = this.rows().findIndex((x) => x.key === key);
    if (index >= 0) this.drag = { key, index, y0: e.position.y, active: false, drop: null, at: Date.now() };
  }
  dragMove(e, cx) {
    const d = this.drag;
    if (!d || !e?.position) return;
    // A drag is the button held: a release nobody heard (on a control, past the window) ends it here.
    if (e.pressed_button !== "left") return this.dragCancel(cx);
    d.leftAt = null;
    const dy = e.position.y - d.y0;
    if (!d.active && Math.abs(dy) < 5) return;
    const snap = snapshot(this), list = this.rows(snap), heights = list.map((x) => this.rowHeight(x, snap));
    // Taken by its middle, as it was pressed.
    const y = heights.slice(0, d.index).reduce((n, h) => n + h, 0) + ROW / 2 + dy;
    const drop = F.dropAt(list, heights, d.key, y);
    if (!d.active || JSON.stringify(drop) !== JSON.stringify(d.drop)) { d.active = true; d.drop = drop; cx.notify(); }
  }
  dragUp(cx) {
    const d = this.drag;
    this.drag = null;
    if (!d?.active) return;
    this.dragged = Date.now();
    if (d.drop) { if (d.drop.into) this.moveTo(d.key, d.drop.into, cx); else this.relocate(d.key, d.drop, cx); }
    cx.notify();
  }
  dragCancel(cx) { if (this.drag) { this.drag = null; cx.notify(); } }
  // A drag that goes past the list's edge is kept for a while; a press that only slid off is not a drag,
  // and out of the window nothing is.
  dragHover(inside, cx) {
    const d = this.drag;
    if (!d || inside) return;
    if (d.active && !outsideWindow()) d.leftAt = Date.now(); else this.dragCancel(cx);
  }
  dragOut(e, cx) { if (this.drag && (e?.pressed_button !== "left" || outsideWindow())) this.dragCancel(cx); }

  folderMenu(f) {
    const tree = this.tree(), at = tree.findIndex((r) => r.key === F.folderKey(f.id));
    menu([["Add bots or groups…", `fadd-${f.id}`], ["Rename folder", `frename-${f.id}`], ["Move up", at > 0 ? `fup-${f.id}` : null],
      ["Move down", at >= 0 && at < tree.length - 1 ? `fdown-${f.id}` : null], ["Delete folder…", `fdelete-${f.id}`, true]]);
  }
  // Where a bot or group can go.
  folderPickMenu(key) {
    const list = this.folderList(), now = list.find((f) => f.keys.includes(key)), arg = key.replace(/^g:/, "g.");
    menu([["New folder", `fnew-${arg}`], ...(now ? [["No folder", `fout-${arg}`]] : []),
      ...list.slice(0, 16).map((f) => [`${f === now ? "✓ " : "   "}${f.name}`, f === now ? null : `fto-${f.id}~${arg}`]),
      ...(list.length > 16 ? [["More: drag onto it, or right-click the folder → Add", null]] : [])]);
  }
  // What can be put into a folder: the ones not in it, a screenful at a time.
  folderAddMenu(id) {
    const f = this.folderList().find((x) => x.id === id);
    if (!f) return;
    const rest = this.entries(snapshot(this), true).filter((e) => !f.keys.includes(e.key)).sort((a, b) => a.name.localeCompare(b.name));
    menu([[rest.length ? `Add to ${f.name}` : "Everything is in this folder", null],
      ...rest.slice(0, 16).map((e) => [e.name, `fto-${f.id}~${e.key.replace(/^g:/, "g.")}`]),
      ...(rest.length > 16 ? [["More: use a bot's own “Move to folder”", null]] : [])]);
  }

  optionsMenu() {
    const sort = shared("bots.sort") ?? "manual", on = (x) => (x ? "✓ " : "   ");
    menu([[`${on(sort === "manual")}Manual`, "sort-manual", false, "Drag bots to arrange them. New bots go on top."],
      [`${on(sort === "activity")}Agent activity`, "sort-activity", false, "Bots that need you, then most recent activity."],
      [`${on(sort === "recent")}Recent`, "sort-recent"], [`${on(sort === "name")}Name`, "sort-name"],
      [`${on(shared("bots.hidePaused"))}Hide paused bots`, "hidepaused"],
      [`${on(shared("bots.hideSleeping"))}Hide sleeping workers`, "hidesleeping", false, "Hide a bot's workers that have nothing running."]]);
  }
  addMenu() {
    menu([["New bot", "new"], ["New group", this.bots.length >= 2 ? "newgroup" : null], ["New folder", "newfolder"], ["Browse templates", "templates"], ["Import a bot…", "import"]]);
  }
  botMenu(b) {
    const unread = this.unread(b);
    menu([["Rename", `rename-${b.slug}`], [this.unfolded(b.slug) ? "Hide chats" : "Show chats", `fold-${b.slug}`], ["All chats…", `chats-${b.slug}`], ["Automations…", `automations-${b.slug}`], ["Bot settings…", `settings-${b.slug}`], [b.paused ? "Resume bot" : "Pause bot", `${b.paused ? "resume" : "pause"}-${b.slug}`],
      ["Hand a space to it…", `hand-${b.slug}`], ["Copy path", `copy-${b.slug}`], [unread ? "Mark read" : "Mark unread", `${unread ? "read" : "unread"}-${b.slug}`],
      ["Move to folder…", `tofolder-${b.slug}`], ["Move up", `up-${b.slug}`], ["Move down", `down-${b.slug}`], ["Delete bot…", `delete-${b.slug}`, true]]);
  }
  chatMenu(b, c) {
    menu([["Open", `chatopen-${b.slug}~${c.id}`], ...(c.id === S.HOME ? [] : [["Close chat", `chatclose-${b.slug}~${c.id}`], ["Delete chat…", `chatdel-${b.slug}~${c.id}`, true]])]);
  }
  groupMenu(g) {
    const unread = (g.latest?.at ?? 0) > ((shared("bots.seen") ?? {})[`g:${g.id}`] ?? 0);
    menu([["Rename", `grename-${g.id}`], ["Manage members…", `gmembers-${g.id}`], ["Move to folder…", `gtofolder-${g.id}`], [unread ? "Mark read" : "Mark unread", `${unread ? "gread" : "gunread"}-${g.id}`], ["Delete group…", `gdelete-${g.id}`, true]]);
  }

  unread(b, snap) {
    const get = snap ? snap.get : shared;
    if (!(((get("bots.last") ?? {})[b.slug]?.at ?? 0) > ((get("bots.seen") ?? {})[b.slug] ?? 0))) return false;
    return !(get("bots.shown") === b.slug && viewOpen()); // viewOpen copies the layout: only asked for that one bot
  }

  // The section is as tall as what it shows (side.js `heightOf`); a bot shown from elsewhere flashes in the list.
  // Its height moves there in a few quick steps, so the lists below it slide instead of jumping.
  fit(cx) {
    if (this.asked && cx) this.takeAnswer(cx);
    if (this.drag?.leftAt && Date.now() - this.drag.leftAt > 5000) this.dragCancel(cx);
    const block = props()?.block;
    if (!block) return;
    const shown = viewOpen() ? shared("bots.shown") : null;
    if (shown !== this.lastShown) { this.lastShown = shown; if (shown) this.flash = { key: shown, until: Date.now() + 1500 }; }
    const goal = heightOf(this);
    if (goal === this.px) return;
    this.px = goal;
    if (!cx || this.pxNow == null) { this.pxNow = goal; run("layout.resize", { id: block, px: goal }); return; }
    if (this.growing && Date.now() - this.growing < 2000) return; // the steps under way head for the new height
    this.growing = Date.now();
    const step = (cx) => {
      const left = this.px - this.pxNow;
      this.pxNow = Math.abs(left) < 4 ? this.px : this.pxNow + left * 0.6;
      run("layout.resize", { id: block, px: Math.round(this.pxNow) });
      if (this.pxNow === this.px) this.growing = 0; else { this.growing = Date.now(); cx.timer.after(16, step); }
    };
    step(cx);
  }

  // The bot whose view is in front, if any.
  shown() {
    const pane = panes().find((p) => p.mod === "bots");
    if (!((viewOpen() && !shared("bots.room")) || (pane && focused()?.tab === pane.tab))) return null;
    const slug = shared("bots.shown"); // read once: not once per bot
    return this.bots.find((b) => b.slug === slug) ?? null;
  }

  // ---- the bot's view: state and what its controls do (drawn in panel.js) ----

  initPanel(cx) {
    this.sel = null; // slug of the shown bot
    this.chat = S.HOME; // the shown chat
    this.side = "home"; // the right panel: home | soul | memory | settings
    this.item = null; // the open item's number
    this.picked = new Set(); // the numbers of the items picked on Home
    this.more = {}; this.held = {}; this.multi = {}; this.aims = {}; this.seenWas = {}; // more rows per section; answers not sent yet; what was seen before this visit
    // Search in Home's items: open or not, what is typed, which match the keys are on.
    this.searchingItems = false; this.itemAt = 0; this.matches = [];
    // Where Home and an open item are scrolled: a key on a row out of sight only brings it back.
    this.homeScroll = ScrollHandle.new(); this.itemScroll = ScrollHandle.new();
    this.setScroll = ScrollHandle.new(); this.factScroll = ScrollHandle.new(); this.histScroll = ScrollHandle.new();
    this.setMenus = Object.fromEntries(["set-effort", "set-perm", "set-tidy", "set-stale", "set-look-every"].map((id) => [id, menuState(cx)]));
    // gpui leaves the keyboard nowhere when the control that has it goes away, and Tab then does
    // nothing: what takes its own control away gives it to the panel first.
    this.bodyFocus = cx.focus_handle(); this.hung = hangState(cx, this.bodyFocus);
    this.itemQuery = InputState.new({ placeholder: "Search items…", value: "" });
    this.itemQuery.on("change", (_e, cx) => { this.itemAt = 0; cx.notify(); });
    this.itemQuery.on("focus", (_e, cx) => { this.itemQueryFocused = true; cx.notify(); });
    this.itemQuery.on("blur", (_e, cx) => { this.itemQueryFocused = false; cx.notify(); });
    this.itemQuery.on("submit", (_e, cx) => { const n = this.matches[this.itemAt]; if (n != null) { this.bodyFocus.focus(); this.openTheItem(n, cx); } });
    this.sTidyAt = InputState.new({ placeholder: "HH:MM", value: "" });
    this.typing(this.sTidyAt, "settings");
    this.sTidyAt.on("submit", (_e, cx) => this.saveTidyAt(cx));
    this.skipped = {}; this.memTab = "knows"; this.pic = {}; this.room = null; this.roomItems = []; this.roomTurns = [];
    Object.assign(this, blankPanel()); // the shown bot's, from panelBy
    this.panelBy = {}; // slug -> what was last read of it
    this.panelSeqBy = {}; // slug -> the read that is in panelBy
    this.panelFor = null; this.fields = {}; // whose the panel's fields are, and what was typed in the others'
    this.turns = {}; // turn id -> its steps are shown
    this.asks = {}; this.firstSeen = {}; // what its agents ask in their terminals, by terminal
    this.asking = askState(cx); this.askList = []; // the card docked above the box, and what it may show
    this.queueUi = queueState(cx); this.queueSeen = null; // the strip of waiting messages
    this.acted = actionState(); // which message was just copied
    this.disk = ""; // the shown file as last read or saved
    this.items = []; // the conversation, from the agent's own session
    this.pending = []; // sent, not yet in the session: { text, base, at }
    this.readings = new Map(); // conversations and rooms lately shown: what was drawn, and where the reader was
    this.at = reading(ScrollHandle.new()); this.roomAt = reading(ScrollHandle.new()); // the shown ones
    this.pickN = 0;
    // What was typed, kept with what it was typed for: "slug/chat" (with what was sent from there and
    // not yet seen), a room's id, "slug#item", "slug/soul" or "slug/memory".
    this.lastChat = {}; // slug -> the chat last shown for it
    this.viewId = uuid(); this.drafted = new Set(); // what this view tells care.js it holds
    this.waiting = {}; this.replyDrafts = {}; this.fileDrafts = {};
    this.switched = {}; // "slug/key" -> { value, n }: a switch pressed and not yet written
    this.saving = {}; // slug -> the last of its switch writes: they go one after another
    this.startingAt = {}; // terminal -> since when its agent hasn't reported
    this.agents = ["claude"]; // the agents installed here that a bot can run on
    this.models = {}; // agent -> [[key, label]], asked of the agent when first shown
    this.editor = TextareaState.new({ placeholder: "", value: "" });
    this.editor.set_auto_grow(14, 60);
    this.typing(this.editor, "editor", (cx) => this.noteFile(cx));
    this.msg = TextareaState.new({ placeholder: "Ask anything; drop or paste files and images", value: "" });
    this.msg.on("paste_other", (_e, cx) => this.pasteImage(cx));
    this.msg.set_auto_grow(1, 10);
    this.msg.on("submit", (e, cx) => { if (!e?.shift) this.sendMsg(cx); });
    // The box with its drafts, attachments and "@" and "/" menus (chatcomposer.js). It hears the typing.
    this.box = composerState(cx, { area: this.msg, said: () => [...this.items, ...this.pending], same: () => this.typedDrawn?.msg === this.typedSays("msg"), sources: () => this.menuSources() });
    (this.typedParts ??= new Set()).add("msg");
    this.modelMenu = menuState(cx); // the agent and model chip's
    this.replyMenu = menuState(cx); // who answers in a room
    this.moreMenu = menuState(cx); // the chats that have no room for a tab
    this.reply = TextareaState.new({ placeholder: "Reply, or add a comment…", value: "" });
    this.reply.on("focus", (_e, cx) => { this.replyFocused = true; cx.notify(); });
    this.reply.on("blur", (_e, cx) => { this.replyFocused = false; cx.notify(); });
    this.reply.set_auto_grow(1, 12);
    this.reply.on("submit", (e, cx) => { if (!e?.shift) this.answer(this.reply.value().trim(), cx); });
    this.typing(this.reply, "reply");
    this.roomMsg = TextareaState.new({ placeholder: "Message the group, @ to mention a bot", value: "" });
    this.roomMsg.set_auto_grow(1, 8);
    this.roomMsg.on("submit", (e, cx) => { if (!e?.shift) this.postRoom(cx); });
    // The room's box: the same, with the group's members to mention and no commands.
    this.roomBox = composerState(cx, { area: this.roomMsg, same: () => this.typedDrawn?.roomMsg === this.typedSays("roomMsg"), sources: () => this.roomSources() });
    this.roomMsg.on("paste_other", (_e, cx) => this.pasteImage(cx, this.roomBox));
    (this.typedParts ??= new Set()).add("roomMsg");
    this.memAdd = InputState.new({ placeholder: "Remember something new…", value: "" });
    this.typing(this.memAdd, "memAdd");
    this.memAdd.on("submit", (_e, cx) => { const b = this.bot, text = this.memAdd.value().trim(); if (b && text) { this.memAdd.set_value(""); this.factPage = Infinity; this.act(cx, () => M.addFact(b, text)); } });
    this.factInput = InputState.new({ placeholder: "", value: "" });
    this.factInput.on("submit", (_e, cx) => { const b = this.bot, f = M.parseFacts(this.onDisk ?? "").find((x) => x.key === this.factEdit); const text = this.factInput.value(); this.factEdit = null; this.bodyFocus.focus(); if (b && f) this.act(cx, () => M.editFact(b, f, text)); });
    this.toolIn = InputState.new({ placeholder: "https://… or npx …", value: "" });
    this.typing(this.toolIn, "toolIn");
    this.pic.hex = InputState.new({ placeholder: "#rrggbb", value: "" });
    this.pic.hex.on("change", (_e, cx) => cx.notify());
    this.pic.hex.on("focus", (_e, cx) => { this.writing = "hex"; cx.notify(); });
    this.pic.hex.on("blur", (_e, cx) => { if (this.writing === "hex") this.writing = null; cx.notify(); });
    this.sName = InputState.new({ placeholder: "Name", value: "" });
    this.typing(this.sName, "settings");
    this.sFocus = InputState.new({ placeholder: "What to look for (optional)", value: "" });
    this.typing(this.sFocus, "settings");
    // Which field of Settings, Memory or Soul has the keyboard: it wears the accent border.
    for (const name of ["editor", "sName", "sFocus", "sTidyAt", "toolIn", "memAdd", "factInput"]) {
      this[name].on("focus", (_e, cx) => { this.writing = name; cx.notify(); });
      this[name].on("blur", (_e, cx) => { if (this.writing === name) this.writing = null; cx.notify(); });
    }
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        const known = await knownAgents();
        S.registerAgents(known);
        const found = known.filter((a) => a.installed).map((a) => a.key);
        if (found.length) this.agents = found;
      } catch {}
      cx.notify();
    });
    // 1 once the view has come in (a tab is always in). One that was left open is in already, unless a
    // pick is about to bring it in.
    this.anim = !this.inView || (viewOpen() && !(Date.now() - shared("bots.pick")?.n < 15000)) ? 1 : 0;
    this.swapped = 1; // 1 once the right panel's content has come in
    cx.timer.every(100, (cx) => this.quick(cx));
    cx.timer.every(1500, (cx) => this.slow(cx));
    this.streamed = {}; // "slug/chat" -> its reply being written: { version, shows, since, due }
    cx.timer.every(200, (cx) => this.streamShown(cx));
    // Keys ("bots.new") and the answers of the confirm dialogs this copy opened.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        try {
        menuIn(this.hung);
        if (c === "pick") { this.quick(cx); continue; }
        if (c === "back") { comeBack(cx); continue; }
        if (c === "closeview") { this.leave(cx); continue; }
        if (!this.leadsElsewhere()) screenCommand(this, c, true);
        if (c === "new" && !this.leadsElsewhere()) newBotDialog();
        // What one dialog asks to have opened in its place.
        if (c === "templates" && !this.leadsElsewhere()) templatesDialog();
        if (c.startsWith("newfrom-") && !this.leadsElsewhere()) newBotDialog(c.slice(8));
        if (c.startsWith("yes-")) this.confirmed(answered(this, c), cx);
        // What a menu on items chose, for the items it was opened on.
        const mine = this.menuItems && this.menuItems.id === shared("bots.itemMenu");
        const mb = mine ? this.bots.find((x) => x.slug === this.menuItems.slug) : null;
        const picked = mb ? (this.itemsBy[mb.slug] ?? []).filter((i) => this.menuItems.ns.includes(i.n)) : [];
        if (c.startsWith("move-") && picked.length) this.moveItems(mb, picked, c.slice(5), cx);
        else if (c.startsWith("snz-") && picked.length) { const at = snoozePresets(new Date(), true).find((x) => x.key === c.slice(4))?.at; if (at) { this.clearPicks(); this.act(cx, () => S.snoozeItem(mb, picked, at)); } }
        else if (c === "snzpick" && picked.length) { const id = `a${Date.now()}-${Math.random().toString(36).slice(2, 7)}`; this.asked = { id, then: (at, cx) => { this.clearPicks(); this.act(cx, () => S.snoozeItem(mb, picked, at)); } }; snoozeDialog(id, picked.length === 1 ? picked[0].title : `${picked.length} items`); }
        else if (c === "unsnooze" && picked.length) { this.clearPicks(); this.act(cx, () => S.snoozeItem(mb, picked.filter((i) => i.snoozed), null)); }
        else if (c === "reassign" && picked.length === 1) this.reassignMenu(mb, picked[0]);
        else if (c === "giveme" && picked.length === 1) this.reassign(mb, picked[0], "owner", cx);
        else if (c === "pickitem" && picked.length === 1) this.pickItem(mb, picked[0], null, cx);
        else if (c.startsWith("giveto-") && picked.length === 1) this.reassign(mb, picked[0], this.bots.find((x) => x.slug === c.slice(7)), cx);
        // The next menu opens where the last one was: in the view whose menu asked for it.
        if (c.startsWith("closed-") && (this.hung.chain || !this.leadsElsewhere())) {
          const [slug, page] = c.slice(7).split("~"), cb = this.bots.find((x) => x.slug === slug);
          if (cb) this.chatCommand("closed", cb, page, cx);
        }
        // Where no sidebar section is shown, the header menu's commands come here.
        if (!this.leadsElsewhere()) {
          const [verb, ...rest] = c.split("-"), [slug, arg] = rest.join("-").split("~"), hb = this.bots.find((x) => x.slug === slug);
          if (verb === "reopen" && hb) this.chatCommand(verb, hb, arg, cx);
          else if (verb === "chatopen" && hb) openPanel({ slug: hb.slug, chat: arg }, hb.name);
          else if (verb === "chatclose" && hb && arg !== S.HOME) this.closeChat(hb, arg, cx);
          else if (verb === "chatdel" && hb && arg !== S.HOME) this.askDeleteChat(hb, arg);
          else if ((verb === "pause" || verb === "resume") && hb) this.act(cx, () => S.saveMeta(hb, { paused: verb === "pause" }));
          else if (verb === "copy" && hb) copyWorked(hb.home);
          else if (verb === "hand" && hb) handDialog({ bot: hb.slug });
        }
        } catch (e) { this.failed("That didn't work: ", e, cx); } // the next command is still heard
        cx.notify();
      }
    });
  }

  leadsElsewhere() { return shared("bots.sidebar") === shared("layout"); }

  // Four times a second: picks from the sidebar, and stepping aside when the person goes elsewhere.
  quick(cx) {
    this.step("publishView", () => { if (Date.now() - (this.publishedAt ?? 0) > 20000) this.publishView(); });
    this.step("note", () => { if (this.noteText && !this.note) { this.noteText = null; cx.notify(); } });
    this.step("place", () => {
      const at = this.room ? this.roomAt : this.at;
      if (placed(at)) cx.notify(); // a reader's place is back where they left it
      if (look(at)) cx.notify();
      // A follower the layout left short of the end (the newest lines under the composer) is taken back.
      if (catchUp(at)) cx.notify();
    });
    const justOpened = this.inView && !this.wasOpen;
    this.step("view", () => {
      if (!this.inView) return;
      const open = shared("bots.view") === true, f = focused();
      if (open && f) {
        const key = `${f.space}|${f.tab}`;
        if (!this.wasOpen) { this.focusKey = key; this.focusTerm = f.terminal ?? null; }
        // Another space or tab, or another terminal that has a pane. A bot's own terminal
        // (peeked at with the Terminal button) has none, and doesn't count.
        else if (key !== this.focusKey || (f.terminal && this.focusTerm && f.terminal !== this.focusTerm
          && panes().some((p) => p.terminal === f.terminal))) closeView();
        else if (!this.focusTerm && f.terminal && panes().some((p) => p.terminal === f.terminal)) this.focusTerm = f.terminal;
      }
      this.wasOpen = open;
      // Shown again without a pick: it comes in here.
      if (open && justOpened && !this.anim && !this.leaving) this.enter(cx);
    });
    this.step("takeAnswer", () => this.takeAnswer(cx));
    // A read back that Herdr cut off ends in no code of its own.
    this.step("seek", () => { if (this.seek?.began && !this.seek.read && Date.now() - this.seek.began > HANG.load) { this.seek = null; this.note = TOO_FAR; cx.notify(); } });
    this.step("ran", () => {
      const ran = shared("bots.ran");
      if (ran && ran.at !== this.ranAt) { this.ranAt = ran.at; this.reload(cx, new Map([[ran.slug, new Set()]])); }
    });
    this.step("followFile", () => this.followFile(cx));
    this.step("pick", () => this.takePick(justOpened, cx));
  }

  // A pick from the sidebar, or from a search.
  takePick(justOpened, cx) {
    const pick = shared("bots.pick");
    if (!pick || pick.n === this.pickN) return;
    const fresh = Date.now() - pick.n < 15000;
    this.pickN = pick.n;
    // Where the layout has a bot view, that copy answers picks, not a tab's.
    if (!fresh || !(this.inView || !hasView())) return;
    // The same bot, already in view: only what its panel shows changes. Else the view comes in afresh.
    const same = !justOpened && this.anim === 1 && !pick.room && !this.room && pick.slug === this.sel;
    if (pick.room) this.openGroup(pick.room, cx);
    else if (pick.slug) { this.takeAlong(pick, cx); this.pick(pick.slug, cx, pick.chat, pick.side, pick); }
    if (same) this.swap(cx); else this.enter(cx);
  }

  // What comes along with a pick: a fork's words for its box, and the message a search hit is at.
  takeAlong({ slug, chat, draft, message }, cx) {
    this.seek = message ? { slug, chat, id: message } : null;
    if (draft) addText(this.box, this.bots.find((x) => x.slug === slug) ?? { slug, home: `${root(home())}/${slug}` }, chat, draft, cx);
  }

  // The view comes in with a short fade and rise, and leaves with a shorter fade before the app is shown again.
  enter(cx) {
    if (!this.inView) return;
    this.anim = 0; this.leaving = false;
    cx.notify();
    cx.timer.after(16, (cx) => { this.anim = 1; cx.notify(); });
  }
  leave(cx) {
    if (!this.inView || this.leaving) return;
    this.leaving = true; this.anim = 0;
    cx.notify();
    cx.timer.after(QUICK.duration, (cx) => { this.leaving = false; closeView(); cx.notify(); });
  }
  // The right panel's content changes with a quick fade from the side.
  swap(cx) {
    this.swapped = 0;
    cx.notify();
    cx.timer.after(24, (cx) => { this.swapped = 1; cx.notify(); });
  }

  // Claude Code's first-run questions, for every bot and with its view closed. The trust question is
  // answered for the folders the mod made (trust.js), twice at most; then it is the card's.
  autoTrust(cx) {
    let open = null; // the owner's spaces, read once and only for a worker
    const projects = () => (open ??= this.projects());
    for (const b of this.bots) {
      if (S.driverOf(b) !== "claude") continue;
      for (const t of S.termsOf(b)) {
        const s = S.statusAt(t), a = t.address;
        if ((s !== "starting" && s !== "blocked") || (this.trustTries[a] ?? 0) >= 2 || Date.now() < (this.trustNext[a] ?? 0)) continue;
        const turn = this.take(`autotrust-${a}`, HANG.act);
        if (!turn) continue;
        cx.spawn(async (cx) => {
          try {
            const screen = await S.screenAt(a);
            if (S.asksBypass(screen)) {
              this.trustNext[a] = Date.now() + 60000;
              if (!this.bypassSaid[a]) { this.bypassSaid[a] = true; notify({ title: `${b.name} needs you: Claude Code warns about Bypass Permissions mode`, level: "warning", action: { name: `bots.open-${b.slug}` } }); }
            } else if (!S.asksTrust(screen)) this.trustNext[a] = Date.now() + 4000;
            else {
              this.trustNext[a] = Date.now() + 15000; // not allowed: a space may be opened later
              trusting(a, true); // no card asks the person the same meanwhile
              const did = await trustFor(b, t, projects);
              if (did === true) { delete this.asks[a]; delete this.trustNext[a]; cx.notify(); }
              else if (did === false) { this.trustTries[a] = (this.trustTries[a] ?? 0) + 1; this.trustNext[a] = Date.now() + 4000; }
            }
          } catch (e) {
            if (e?.lock) { // nothing was tried: said once, and looked at again later
              this.trustNext[a] = Date.now() + 60000;
              if (!this.lockSaid) { this.lockSaid = true; this.note = e.message; notify({ title: `Couldn't answer ${b.name}'s trust question`, body: e.message, level: "error" }); cx.notify(); }
              return;
            }
            this.trustTries[a] = (this.trustTries[a] ?? 0) + 1;
            if (this.trustTries[a] >= 2) this.note = `Couldn't answer ${b.name}'s trust question: ${e?.message ?? e}`;
          }
          finally { trusting(a, false); turn.done(); }
        });
      }
    }
  }

  // The terminals whose questions the shown bot's view answers: the shown chat's, and its workers'.
  askers(b) {
    const t = S.term(b, this.chat);
    return [...(t ? [t] : []), ...S.termsOf(b).filter((x) => x.labels?.worker || x.labels?.run)];
  }

  // New lines are picked up as they are written: while the shown chat works, the folder of its
  // session file is watched, which starts no program until something is written there. (The read
  // every 1.5 s stays: a watch may miss.)
  // Only the chat on screen: while it works, the first write after a quiet second is read at once, then
  // at most one read a second while writes go on (the last of them when its second is up). One as the turn
  // ends, and then, while the reply may still be on its way (`awaits`), looks at a slow rhythm.
  followFile(cx) {
    const b = this.room ? null : this.bot;
    const shown = b && (!this.inView || viewOpen()) && S.driverOf(b) === "claude";
    const path = shown ? slashed(S.sessionPath(S.chatOf(b, this.chat).session) ?? "") : "";
    const busy = path && ["working", "starting", "blocked"].includes(S.statusOf(b, this.chat));
    // The turns seen, by session file: `since` one ended (0: going on). One that ended while another
    // chat was shown is taken to have ended when this one is back.
    const turns = (this.turnsSeen ??= new Map());
    let turn = turns.get(path);
    if (busy) turns.set(path, (turn = { since: 0 }));
    else if (turn && !turn.since) { turn.since = Date.now(); turn.ending = true; }
    // Shown only now (just opened, the app just started): its turn may have ended a moment ago.
    else if (!turn && path && path !== this.followPath && S.statusOf(b, this.chat) != null) turns.set(path, (turn = { since: Date.now(), opened: true }));
    this.followPath = path;
    if (!busy && turn && !turn.ending && !this.awaits(b, turn)) { turns.delete(path); turn = null; }
    const on = busy || Boolean(turn);
    let w = this.followed;
    if (w && (w.path !== path || !on)) {
      w.stopped = true; w.wait?.cancel?.(); w = this.followed = null;
    }
    if (!on) return;
    const late = () => { if (!this.reads() && Date.now() - (this.readAt ?? 0) >= (Date.now() - turn.since < LATE_SOON ? SOON_GAP : LATE_GAP)) this.loadChat(cx, true); };
    if (!busy && turn.opened) return late(); // read for, not watched: nothing says its file is being written
    if (!w) {
      w = this.followed = { path, more: false };
      // (`sh` may name the file its own way: only the project folder's and the file's names are taken from it.)
      const [project, name] = path.split("/").slice(-2);
      cx.spawn(async (cx) => {
        try {
          while (!w.stopped) {
            const changed = await (w.wait = watchFolder(`${home()}/.claude/projects/${project}`));
            if (!changed?.length) return;
            if (!changed.some((p) => slashed(p).endsWith(`/${name}`) || slashed(p).endsWith(`/${project}`))) continue;
            w.more = true;
            if (!w.stopped) this.readWritten(cx, w);
          }
        } catch {} // the read every 1.5 s is still there
      });
    }
    if (turn.ending) { if (!this.reads()) { turn.ending = false; this.loadChat(cx); } return; } // as the turn ends
    if (!busy) late();
    this.readWritten(cx, w);
  }
  // Whether the reply to the turn that ended may still be on its way to the session file.
  awaits(b, turn) {
    const age = Date.now() - turn.since;
    if (age < LATE_SURE) return true;
    if (age >= LATE) return false;
    const last = this.items.at(-1);
    const answered = last && (["text", "limit", "error"].includes(last.kind) || (last.kind === "note" && last.text === "Interrupted"));
    return !answered || partial(b, this.chat, this.items).length > 0;
  }
  readWritten(cx, w) {
    if (!w.more || this.reads() || Date.now() - (this.readAt ?? 0) < FOLLOW_GAP) return;
    w.more = false;
    this.loadChat(cx, true);
  }

  // Replies while they are written (stream.js), for what is shown: the chat, or each bot at work in the room.
  streamShown(cx) {
    if (this.inView && !viewOpen()) return;
    if (this.room) {
      const g = this.group;
      if (!g) return;
      const chat = G.roomChat(g);
      for (const slug of g.members) {
        const b = this.bots.find((x) => x.slug === slug);
        if (!b) continue;
        const { said, since } = this.roomSaid(slug);
        this.stream(cx, b, chat, said, this.roomAt, { since });
      }
    } else if (this.bot) this.stream(cx, this.bot, this.chat, this.items, this.at, null);
  }
  // Read while the chat works, and after that until nothing is left of it to draw.
  stream(cx, b, chat, items, at, room) {
    const opencode = S.driverOf(b) === "opencode";
    if (!opencode && S.driverOf(b) !== "claude") return;
    // A room's turn is not over until the room has posted its reply.
    const busy = ["working", "starting", "blocked"].includes(S.statusOf(b, chat)) || room?.since != null;
    const key = `${b.slug}/${chat}`; // (`due`: what was let go is not yet off the screen)
    const left = this.streamed[key];
    if (!busy && !partial(b, chat, opencode ? items : []).length && !left?.due && !left?.reload) return;
    const turn = this.take(`stream-${key}`, HANG.read);
    if (!turn) return;
    cx.spawn(async (cx) => {
      try {
        const seen = (this.streamed[key] ??= {});
        const version = opencode ? await this.lookAtTurn(cx, b, chat, seen, room) : await poll(b, chat, items, { busy, room, closed: S.statusOf(b, chat) == null });
        if (opencode || version !== seen.version) {
          seen.version = version;
          // Only what is drawn: the number also changes when nothing on screen does.
          const list = partial(b, chat, items, room), shows = JSON.stringify(list.map((m) => [m.id, m.text, m.before]));
          if (shows === seen.shows) return;
          Object.assign(seen, { shows, since: Date.now(), due: true });
          if (list.length) this.newBelow(at); // a reader at the end goes with it
        }
        if (!seen.due) return;
        if (this.drewAt > seen.since) { seen.due = false; return; } // a draw since then has it
        if (Date.now() - (this.drewAt ?? 0) < PREVIEW_GAP) return; // one of the next looks draws it
        seen.due = false;
        cx.notify();
      } catch {} // no preview: the reply arrives whole
      finally { turn.done(); }
    });
  }
  // An OpenCode chat's turn (opencode.js): its asks, and the conversation when there is more of it, at
  // most as often as a Claude chat's is read while it is written.
  async lookAtTurn(cx, b, chat, seen, room) {
    const now = await watchTurn(b, chat);
    seen.live = now.streaming;
    if (!room && now.items !== seen.items) { seen.items = now.items; seen.reload = true; }
    if (now.waits !== (seen.waits ?? "")) { seen.waits = now.waits; cx.notify(); }
    if (seen.reload && !this.reads() && Date.now() - (this.readAt ?? 0) >= FOLLOW_GAP) { seen.reload = false; this.loadChat(cx, true); }
  }
  // For a preview in the room (stream.js): what this bot has posted there lately, and when the oldest of
  // its turns still open began.
  roomSaid(slug) {
    const open = this.roomTurns.filter((x) => x.bot === slug).map((x) => x.at);
    const said = [];
    for (let n = this.roomItems.length - 1; n >= 0 && said.length < 20; n--) {
      const m = this.roomItems[n];
      if (m.author?.bot === slug) said.push({ text: G.saidIn(m), at: m.at, ...(m.line ? { line: true } : {}), ...(m.partial ? { partial: true } : {}) });
    }
    return { said, since: open.length ? Math.min(...open) : null };
  }

  // Every second and a half: what the shown bot's agents ask in their terminals, and its conversation.
  slow(cx) {
    this.step("greet", () => {
      const again = this.greetAgain;
      if (!again || Date.now() < again.at || this.sel !== again.slug || !this.bot) return;
      this.greetAgain = null;
      const b = this.bot;
      cx.spawn(async (cx) => { await this.greet(b, cx); this.loadChat(cx); cx.notify(); });
    });
    if (this.room) { this.slowRoom(cx); return; }
    const b = this.bot;
    if (!b) return;
    this.step("readQueue", () => this.readQueue(b, this.chat, cx)); // another window may have sent or queued
    this.step("readMeter", () => this.readMeter(b, cx));
    // (st: undefined when it can't be told; nothing is then judged by it. reading: until the screens
    // were looked at, a mark of what they ask stays.)
    let st, reading = true;
    this.step("status", () => { st = S.statusOf(b, this.chat); });
    this.step("terminals", () => {
      reading = this.readScreens(b, cx);
    });
    this.step("readDock", () => this.readDock(cx, [[b, this.askers(b)]]));
    this.step("askKinds", () => this.askKinds(cx)); // what the Home panel says each one waits for
    this.step("askMark", () => this.markAsk(b, reading));
    if (st !== undefined) this.step("settleSent", () => this.settleSent(b, st, cx));
    this.step("lateRead", () => this.lateRead(b, cx));
    if (st !== undefined) this.step("loadChat", () => this.readAgain(b, st, cx));
  }

  // What the bot's agents ask on their screens. True while one is being read.
  readScreens(b, cx) {
    const live = new Set();
    let reading = false;
    for (const t of this.askers(b)) {
      const s = S.statusAt(t), a = t.address;
      live.add(a);
      if (s === "starting") this.startingAt[a] ??= Date.now(); else delete this.startingAt[a];
      if (s !== "starting" && s !== "blocked") { delete this.firstSeen[a]; if (this.asks[a]) { delete this.asks[a]; cx.notify(); } }
      if (s !== "starting" && s !== "blocked") continue;
      if (S.driverOf(b) !== "claude") continue;
      this.firstSeen[a] ??= Date.now();
      if (s === "starting" && Date.now() - this.firstSeen[a] < 1200) continue;
      reading = true;
      const turn = this.take(`read-${a}`, HANG.read); // each terminal on its own: one that hangs holds back no other
      if (!turn) continue;
      const since = this.firstSeen[a];
      cx.spawn(async (cx) => {
        try {
          const screen = await S.screenAt(a);
          if (!turn.mine() || this.sel !== b.slug) return;
          // "trust", "bypass": Claude Code's first-run questions, which it asks as "starting" or
          // "blocked". "other": anything else an agent that stays "starting" is asking.
          const ask = S.asksTrust(screen) && (await S.mayAskTrust(a)) ? "trust" : S.asksBypass(screen) ? "bypass" : s === "starting" && Date.now() - since > 6000 ? "other" : null;
          if (ask !== (this.asks[a] ?? null)) { if (ask) { this.asks[a] = ask; this.newBelow(); } else delete this.asks[a]; cx.notify(); }
        } catch {} // the docked card still says what hc knows
        finally { turn.done(); }
      });
    }
    for (const a of Object.keys(this.asks)) if (!live.has(a)) delete this.asks[a];
    return reading;
  }

  // The mark beside the shown bot: what it asks that its terminals' status doesn't count.
  markAsk(b, reading) {
    // Blocked terminals are counted by their status already (needs()).
    const quiet = this.askers(b).filter((t) => S.statusAt(t) === "blocked").map((t) => t.address);
    const n = Object.keys(this.asks).filter((a) => !quiet.includes(a)).length, was = shared("bots.ask");
    // Only the shown bot's terminals are read, so a mark left for another bot can't be kept current: it goes.
    // Its own mark stays while a terminal is still being read, and a view out of sight leaves others' alone.
    if (n && (was?.slug !== b.slug || was?.n !== n)) setShared("bots.ask", { slug: b.slug, n });
    else if (!n && was && (was.slug === b.slug ? !reading : !this.inView || viewOpen())) setShared("bots.ask", null);
  }

  lateRead(b, cx) {
    // A read that never comes back is said where the conversation would be. Its time counts from when
    // this conversation was first seen unread: a new session under the chat starts afresh.
    const key = this.chatKey(b);
    if (this.loadedKey === key) this.unreadFrom = null;
    else if (this.unreadFrom?.key !== key) this.unreadFrom = { key, since: Date.now() };
    else if (this.readError?.key !== key && Date.now() - this.unreadFrom.since > HANG.load) { this.readError = { key, text: "Reading the conversation is taking long. Herdr keeps trying." }; cx.notify(); }
  }

  readAgain(b, st, cx) {
    // (A read just made for a write does for this one: only the time it has worked is drawn, and not
    // right after the view was, which showed it.)
    if (this.followed && ["working", "starting", "blocked"].includes(st) && st === this.lastSt && !this.pending.length && Date.now() - (this.readAt ?? 0) < FOLLOW_GAP) {
      if (Date.now() - (this.drewAt ?? 0) >= FOLLOW_GAP) cx.notify();
    } else if (!this.reads() && (st === "working" || st === "starting" || st === "blocked" || this.pending.length || st !== this.lastSt)
      // (With OpenCode's stream open, it is read when there is more of it.)
      && !(S.driverOf(b) === "opencode" && this.streamed[`${b.slug}/${this.chat}`]?.live && st === this.lastSt && !this.pending.length)) this.loadChat(cx);
  }

  // The room's members with their terminal of it.
  roomAskers(g) {
    const chat = G.roomChat(g);
    return g.members.map((slug) => this.bots.find((b) => b.slug === slug)).filter(Boolean).map((b) => [b, [S.term(b, chat)].filter(Boolean)]);
  }

  // What agents ask in these terminals ([[bot, its terminals]]), for the card docked above the box
  // (chatasks.js). Read while one is blocked or starting; what was answered elsewhere goes then too.
  readDock(cx, who) {
    // Words typed for a request that waits no more go to that chat's box, never to another question.
    const left = (asks) => {
      // A request has ended when its terminal is gone, or was looked at and no longer waits, or now
      // asks something else. Those of other chats were not looked at.
      const looked = new Map(who.flatMap(([, terms]) => terms.map((t) => [t.address, S.statusAt(t)])));
      const live = new Set(terminals().filter((t) => t.state === "live").map((t) => t.address));
      const ended = (ask) => !live.has(ask.terminal) || (looked.has(ask.terminal) && (!["blocked", "starting"].includes(looked.get(ask.terminal)) || asks.some((x) => x.terminal === ask.terminal)));
      for (const [b] of who) for (const { ask, text } of askLeft(this.asking, asks, b.slug, ended)) this.giveBackTo(b, ask.chat ?? S.HOME, text, cx);
    };
    const waiting = who.filter(([, terms]) => terms.some((t) => ["blocked", "starting"].includes(S.statusAt(t))));
    if (!waiting.length) {
      left([]);
      if (this.askList.length) { this.askList = []; cx.notify(); }
      return;
    }
    const turn = this.take("asks", HANG.read);
    if (!turn) return;
    cx.spawn(async (cx) => {
      try {
        const lists = await Promise.all(waiting.map(([b]) => readAsks(b, [], this.askList.filter((x) => x.bot === b.slug))));
        if (!turn.mine()) return;
        const asks = lists.flat(), was = this.askList.map(requestKey).join();
        this.askList = asks;
        left(asks);
        if (asks.map(requestKey).join() !== was) cx.notify();
      } catch {} // the card stays as it was
      finally { turn.done(); }
    });
  }

  // A choice on the docked card. The trust question is answered the way it is here.
  async answerDock(ask, choice, cx) {
    if (ask.kind === "trust") {
      const yes = ask.options.find((o) => o.key === choice.option)?.does === "allow";
      return this.answerTrust(ask.terminal, yes, cx) ? { ok: true } : { ok: false, busy: true };
    }
    const b = this.bots.find((x) => x.slug === ask.bot);
    if (!b) return { ok: false, stale: true };
    return answerAsk(b, ask, choice);
  }

  // A sent message must not stay a faint bubble for ever: when its agent ended, or sits idle
  // without showing it, the text goes back into the box with the reason.
  settleSent(b, st, cx) {
    const now = Date.now(), name = S.agentName(S.agentOf(b));
    if (!this.pending.length) { this.goneAt = null; return; }
    // A slash command is Claude Code's own: once sent it shows nowhere in the conversation.
    this.pending = this.pending.filter((p) => !(p.sent && S.isCommand(p.text)));
    // Any other agent's chat is its screen: what was typed to it shows there.
    if (S.driverOf(b) === "screen") this.pending = this.pending.filter((p) => !p.sent);
    // While it is still being sent (starting an agent takes a while), only a very long wait counts.
    // One brought back by switching here is judged only once the conversation has been read again.
    const due = this.pending.filter((p) => p.after == null && (p.sent || now - p.at > 2 * ANSWER_MS));
    let back = [], why = "";
    if (st === null) {
      this.goneAt ??= now;
      if (now - this.goneAt > 4000 && due.length) { back = due; why = `${name} stopped before it answered. Your message is back in the box.`; }
    } else {
      this.goneAt = null;
      if (st === "idle" || st === "done") { back = due.filter((p) => now - (p.sent || p.at) > ANSWER_MS); why = `${name} didn't show your message. It is back in the box: check its terminal before sending it again.`; }
    }
    if (!back.length) return;
    this.pending = this.pending.filter((p) => !back.includes(p));
    this.giveBack(b, this.chat, back.map((p) => p.text).join("\n"), cx);
    this.note = why; this.goneAt = null;
    cx.notify();
  }

  // Takes out of `pending` what the conversation now shows.
  seeSent(items) {
    if (!this.pending.length) return;
    const users = items.filter((i) => i.kind === "user"), now = Date.now();
    const used = new Set();
    this.pending = this.pending.filter((p) => {
      const fresh = users.filter((u) => !used.has(u.id) && !p.seen.has(u.id) && !(u.at && u.at < p.at - 5000));
      const same = fresh.find((u) => flat(u.text) === flat(p.text));
      if (same) { used.add(same.id); return false; }
      // Something of the owner's arrived that reads differently (the agent rewrote it): it is in the conversation.
      if (fresh.length) p.arrived ??= now;
      return !(p.arrived && now - p.arrived > 10000);
    });
  }

  // Puts words that did not go back into the box of the chat they were written in.
  giveBack(b, chat, text, cx) {
    if (b.slug === this.sel && chat === this.chat) this.showBox(cx);
    else this.noteDraft(`${b.slug}/${chat}`, true);
    intoBox(this.box, b, chat, text, cx);
  }
  // The same for words typed on a card, whose chat may be a room's.
  giveBackTo(b, chat, text, cx) {
    const g = (this.groups ?? []).find((x) => G.roomChat(x) === chat);
    if (!g) return this.giveBack(b, chat, text, cx);
    intoBox(this.roomBox, G.boxOfRoom(g), "room", text, cx);
  }
  // The box of the room on screen (none while the group isn't read).
  showRoomBox(cx) { openDraft(this.roomBox, this.group ? G.boxOfRoom(this.group) : null, "room", cx); }
  roomSources() {
    const g = this.group;
    if (!g) return {};
    const members = g.members.map((s) => this.bots.find((b) => b.slug === s)).filter(Boolean);
    return { agent: null, bots: [...members, { slug: "everyone", name: "everyone" }], items: [], chats: [], folders: [], commands: false };
  }
  // Chats that hold typed or unseen words, and the one each view has selected: care.js closes neither.
  noteDraft(key, has) {
    if (this.drafted.has(key) === Boolean(has)) return;
    if (has) this.drafted.add(key); else this.drafted.delete(key);
    this.publishView();
  }
  // Each view has its own entry, renewed while it lives, so none speaks over another.
  publishView() {
    const now = Date.now(), others = Object.entries(shared("bots.views") ?? {}).filter(([, v]) => now - v.at < C.VIEW_GONE);
    this.publishedAt = now;
    setShared("bots.views", { ...Object.fromEntries(others), [this.viewId]: { at: now, chat: this.viewing ?? null, drafts: [...this.drafted] } });
  }
  lookAt(slug, chat) {
    const b = this.bots.find((x) => x.slug === slug);
    if (b) S.lookedAt(b, chat).catch((e) => { this.note = `Couldn't update ${b.name}: ${e?.message ?? e}`; });
  }
  // What is typed and sent stays with its own bot and chat.
  stash() {
    if (!this.sel) return;
    const key = `${this.sel}/${this.chat}`;
    this.waiting[key] = this.pending;
    this.lastChat[this.sel] = this.chat;
    this.lookAt(this.sel, this.chat);
    // (The box writes its own draft; this only keeps the chat from being closed.)
    this.noteDraft(key, this.msg.value().trim() || this.box.draft.attachments.length || this.pending.length);
    this.keepReply();
    this.keepChat();
  }
  unstash(cx) {
    const key = `${this.sel}/${this.chat}`;
    this.pending = this.waiting[key] ?? [];
    for (const p of this.pending) p.after = this.loadSeq ?? 0;
    this.goneAt = null;
    this.noteDraft(key, false);
    this.viewing = key; this.publishView();
    this.lookAt(this.sel, this.chat);
    this.showPanel();
    this.openChat();
    this.showBox(cx);
  }
  // The box of the chat on screen: what was left in it comes back. Nothing to do while it is open.
  showBox(cx) {
    if (!this.sel) return;
    openDraft(this.box, this.bot, this.chat, cx);
    if (this.bot) this.readQueue(this.bot, this.chat, cx);
  }
  // What waits in a chat's queue, for the strip above its box.
  readQueue(b, chat, cx) {
    cx.spawn(async (cx) => {
      let q;
      try { q = await this.queue.list(b, chat); } catch { return; }
      const key = `${b.slug}/${chat}`;
      if (key !== `${this.sel}/${this.chat}`) return;
      const drawn = (x) => (x && (x.items.length || x.damaged) ? JSON.stringify(x) : "");
      const was = this.queueSeen?.key === key ? drawn(this.queueSeen.q) : "";
      this.queueSeen = { key, q };
      if (drawn(q) !== was) cx.notify();
    });
  }
  // How full the shown chat's context is (usage.js): read after its conversation changed, and no
  // more than every 20 s while it works, as the whole session file is searched.
  readMeter(b, cx) {
    const at = this.at, path = at.path, items = this.items;
    if (!path || at.usageOf === items) return;
    if (S.statusOf(b, this.chat) === "working" && Date.now() - (at.usageAt ?? 0) < 20000) return;
    const turn = this.take("meter", HANG.read);
    if (!turn) return;
    cx.spawn(async (cx) => {
      try {
        const usage = await readUsage(path);
        const changed = usage?.used !== at.usage?.used || usage?.percent !== at.usage?.percent;
        at.usageOf = items; at.usageAt = Date.now(); at.usage = usage;
        if (changed) cx.notify();
      } catch {} // the meter stays as it was
      finally { turn.done(); }
    });
  }
  // A message's own actions: quoted into the box, or asked once more after a turn that failed.
  replyTo(b, text, cx) { addText(this.box, b, this.chat, quoted(text), cx); this.msg.focus(); }
  askAgain(b, text, cx) {
    const chat = this.chat;
    this.toEnd();
    cx.spawn((cx) => this.send(b, chat, text, cx).catch(() => this.giveBack(b, chat, text, cx)));
  }
  // What the strip's controls do to that queue.
  queueOn(b, chat) {
    const q = this.queue;
    return {
      chat: `${b.slug}/${chat}`,
      edit: (id, text) => q.edit(b, chat, id, text),
      hold: (id, on) => q.hold(b, chat, id, on),
      typed: (id, text) => q.keep(b, chat, id, text),
      remove: (id) => q.remove(b, chat, id),
      move: (id, to) => q.move(b, chat, id, to),
      resend: (id) => q.resend(b, chat, id),
      resume: () => q.resume(b, chat),
      sendNow: async (id) => {
        const did = await q.sendNow(b, chat, id, { status: S.statusOf(b, chat) });
        return did.why === "blocked" ? { why: "failed", error: new Error("It is asking something: answer that first.") } : did;
      },
      keep: (text, cx) => addText(this.box, b, chat, text, cx),
      changed: (cx) => this.readQueue(b, chat, cx),
    };
  }
  // Stop: what waits is held first, so that none of it starts the agent again.
  stopTurn(b, cx) {
    const chat = this.chat;
    const held = holdWaiting(this.box, b, chat);
    held.catch(() => {}); // told below, once the agent is stopped
    this.act(cx, async (cx) => {
      const { late } = await this.queue.stop(b, chat, () => S.interrupt(b, chat));
      await held;
      this.readQueue(b, chat, cx);
      if (late) throw new Error("A message was already on its way: the agent may still take it up.");
    }, `stop-${b.slug}-${chat}`);
  }
  // What "@" and "/" may offer in that box.
  menuSources() {
    const b = this.box.key?.b;
    return b ? { agent: S.agentOf(b), bots: this.bots, items: this.itemsBy[b.slug], chats: S.chatsOf(b), folders: [b.home] } : {};
  }

  chatKey(b, chat = this.chat) { return `${b.slug}/${chat}/${S.chatsOf(b).find((c) => c.id === chat)?.session}`; }
  // What is drawn of the shown chat is kept with where its reader is, and taken back at once.
  keepChat() { Object.assign(this.at, { items: this.items, loadedKey: this.loadedKey, turns: this.turns, limit: this.chatLimit ?? null }); }
  openChat() {
    const b = this.bot;
    this.at = b ? openReading(this.readings, this.chatKey(b), () => ScrollHandle.new(), [this.at, this.roomAt]) : reading(ScrollHandle.new());
    ({ items: this.items, loadedKey: this.loadedKey, turns: this.turns, limit: this.chatLimit } = this.at);
    this.unreadFrom = null;
    this.at.jump = this.at.following;
  }
  // The panel's data and fields belong to one bot: another shows what was last read of it, or nothing yet.
  showPanel() {
    const slug = this.sel;
    if (!slug || slug === this.panelFor) return;
    if (this.panelFor) this.fields[this.panelFor] = { mem: this.memAdd.value(), tool: this.toolIn.value() };
    this.panelFor = slug;
    Object.assign(this, this.panelBy[slug] ?? blankPanel(this.workersBy[slug] ?? []));
    this.memAdd.set_value(this.fields[slug]?.mem ?? ""); this.toolIn.set_value(this.fields[slug]?.tool ?? "");
    this.factEdit = null; this.picking = false; this.hoverFact = null; this.historyLimit = null; this.staleAsk = false; this.factPage = 0;
    // Another bot's Soul is read first; one with words of its own unsaved opens where they are.
    this.soulEdit = Boolean(this.fileDrafts[`${slug}/soul`] || kept(`file:${slug}/soul`, this.bot?.created) || (this.shownFile === `${slug}/soul` && this.editor.value() !== this.disk));
    const b = this.bot;
    if (b) this.settingsFields(b); else for (const input of [this.sName, this.sFocus, this.sTidyAt]) input.set_value("");
  }
  /** The shown conversation goes to its end and follows it again (a message sent, the pill). */
  toEnd(at = this.at) { follow(at); at.jump = true; at.y = 0; } // (not `look`ed at until the jump is drawn)
  newBelow(at = this.at) { if (arrived(at) && !at.held) at.jump = true; } // (not from under their hand)
  /** After something was opened or shut in place, once it is laid out. */
  recheckSoon(cx, at = this.at) { at.checking = true; cx.timer.after(60, (cx) => { if (recheck(at)) cx.notify(); }); }
  // "Show earlier" and "Show newer", pressed: what is drawn moves over `list`, and the reader's place
  // is kept (ui.js holdPlace). The row under the button stays under it.
  showEarlier(at, cx, list, from, how) {
    const down = LEAD + EARLIER - at.handle.offset().y;
    at.following = false;
    at.first = list[older(list, from, CHAT_PAGE, how)]?.id ?? at.first;
    this.hold(at, cx, list[from]?.id, down);
  }
  showNewer(at, cx, marks, rows, next) {
    const down = at.handle.content_size().height - FOOT_SHORT - EARLIER - at.handle.offset().y;
    at.first = newerFirst(marks, rows, CHAT_PAGE) ?? at.first;
    this.hold(at, cx, next, down);
  }
  hold(at, cx, id, down) {
    at.anchor = { id, down };
    const done = (cx, tries) => cx.timer.after(150, (cx) => {
      if (at.anchor && !at.anchor.asked && tries > 0) return done(cx, tries - 1); // not drawn yet
      at.anchor = null; cx.notify(); // the marker goes; it took no room
    });
    done(cx, 20);
    cx.notify();
  }
  keepReply() { if (this.sel && this.item != null) this.replyDrafts[`${this.sel}#${this.item}`] = this.reply.value(); }
  // What is drawn of the shown room is kept with where its reader is, as a chat's is (keepChat).
  keepRoom() { if (this.room) Object.assign(this.roomAt, { items: this.roomItems, turns: this.roomTurns, limit: this.roomLimit ?? null }); }

  // A room is looked at more often than the upkeep tick comes: a turn that ended shows at once.
  slowRoom(cx) {
    const g = this.group;
    if (!g) return;
    this.step("showRoomBox", () => this.showRoomBox(cx));
    this.step("readDock", () => this.readDock(cx, this.roomAskers(g)));
    this.step("lateRead", () => this.lateRoom(g, cx));
    this.step("room", () => this.tickRoom(g, cx));
  }

  lateRoom(g, cx) {
    const key = `room:${g.id}`;
    if (this.roomAt.loadedKey !== key && this.roomError?.key !== key && this.roomSince && Date.now() - this.roomSince > HANG.load) { this.roomError = { key, text: "Reading the room is taking long. Herdr keeps trying." }; cx.notify(); }
  }

  tickRoom(g, cx) {
    const turn = this.take(`room-${g.id}`, HANG.room);
    if (!turn) return;
    cx.spawn(async (cx) => {
      try { await G.tick(g, this.bots); await this.loadRoom(true); }
      catch (e) { this.roomFailed(e); }
      finally {
        turn.done();
        // Drawn when something of it changed, and while a bot is at work: how long it has been moves on.
        const states = g.members.map((s) => { const b = this.bots.find((x) => x.slug === s); return b ? S.statusOf(b, G.roomChat(g)) : null; });
        const now = JSON.stringify([this.room, g.id, g.members, g.name, g.reply, this.roomItems.length, this.roomItems[0]?.id, this.roomItems.at(-1)?.id, this.roomTurns, this.roomError?.text, this.note, this.roomAt.loadedKey, states]);
        if (now !== this.roomDrawn || this.roomTurns.length || states.some((s) => s === "working" || s === "starting")) cx.notify();
        this.roomDrawn = now;
      }
    });
  }

  get bot() { return this.bots.find((b) => b.slug === this.sel) ?? null; }
  /** The shown file as it is on disk: what changed under unsaved words, else what they started from. */
  get onDisk() { return this.theirs ?? this.disk; }
  get dirty() { return (this.side === "soul" || this.side === "memory") && this.editor.value() !== this.disk; }
  get openItem() { const b = this.bot; return b && this.item != null ? (this.itemsBy[b.slug] ?? []).find((i) => i.n === this.item) ?? null : null; }

  // `only`, `listed`: as reloadOnce read them, when only some of one bot or another changed.
  /** What a switch of this bot shows: the last value pressed, else what is saved. */
  shows(b, key, saved) { return this.switched[`${b.slug}/${key}`]?.value ?? saved; }
  flip(b, key, value, patch, cx) {
    const at = `${b.slug}/${key}`, s = (this.switched[at] ??= { n: 0 });
    s.value = value; s.n++;
    // One write of a bot after another, each with what was pressed last by the time it runs.
    const written = (this.saving[b.slug] ?? Promise.resolve()).catch(() => {}).then(() => S.saveMeta(b, (meta) => patch(this.switched[at].value, meta)));
    this.saving[b.slug] = written;
    this.act(cx, async () => {
      try { await written; }
      finally { if (!--s.n) delete this.switched[at]; }
    });
    cx.notify();
  }

  async reloadPanel(cx, only = null, listed = null) {
    if (only && !only.has(this.sel)) return;
    // (A bot whose file can't be read stays picked: its page says so.)
    if (!this.bot && !this.problems.some((p) => p.slug === this.sel)) {
      this.stash();
      this.sel = (this.bots.find((b) => b.slug === shared("bots.shown")) ?? this.bots[0])?.slug ?? null;
      this.unstash(cx);
    }
    const b = this.bot;
    if (b) {
      if (!S.chatsOf(b).some((c) => c.id === this.chat)) { this.stash(); this.chat = S.HOME; this.unstash(cx); }
      this.showBox(cx); // a bot not listed when it was picked has its box now
      this.showPanel();
      const seq = (this.panelSeq = (this.panelSeq ?? 0) + 1);
      const [got] = await Promise.all([this.readPanel(b, only?.get(b.slug), listed), this.show(false)]);
      if (seq > (this.panelSeqBy[b.slug] ?? 0)) { // a newer read of it may have finished first
        this.panelSeqBy[b.slug] = seq; this.panelBy[b.slug] = got;
        if (this.sel === b.slug) Object.assign(this, got); // else it is only kept
      }
    }
    // A change to a bot's files says nothing new of a room, or of the conversation already shown.
    if (only && b && this.loadedKey === this.chatKey(b)) return;
    if (this.room) { try { await this.loadRoom(); } catch (e) { this.roomFailed(e); } }
    if (!this.reads()) this.loadChat(cx);
  }

  // Everything the right panel shows of a bot, read side by side and given at once.
  async readPanel(b, changed = null, listed = null) {
    const had = this.panelBy[b.slug] ?? blankPanel();
    const unreadable = {}; // part -> why: said where "none yet" would be
    const or = (read, otherwise, part) => read.catch((e) => { if (part) unreadable[part] = `Couldn't read the ${part}: ${e?.message ?? e}`; return otherwise; });
    // What takes a program of its own is read again only when its folder changed.
    const unless = (folder, part, kept, otherwise, read) => {
      if (!changed || changed.has(folder) || !this.panelBy[b.slug] || had.unreadable?.[part]) return or(read(), otherwise, part);
      return Promise.resolve(kept);
    };
    const [autos, deletedAutos, runs, results, history, topics, offers, tools, skills, workers, sugg, tidy] = await Promise.all([
      or(R.listAutomations(b, listed), []), or(Trash.deletedAutomations(b, listed), []), or(R.runHistory(b), []), or(R.results(b), []), or(M.history(b), null, "history"), unless("memory", "topic files", had.topics, [], () => M.topicFiles(b)),
      or(W.offers(b), []), or(S.listTools(b), []), unless(".claude/skills", "skills", had.skills, null, () => S.listSkills(b)), or(W.listWorkers(b, listed), []),
      or(W.suggestions(b), had.sugg), or(W.tidyState(b), had.tidy)]);
    return { autos, deletedAutos, runs, results, history, topics, offers, tools, skills, workers, sugg, tidy, unreadable };
  }

  // Loads the shown file into the editor. An edit in progress is kept unless `force`.
  async show(force) {
    const b = this.bot, side = this.side;
    if (!b || !FILES[side]) return;
    const key = `${b.slug}/${side}`;
    let text;
    try { text = (await readTextFile(`${b.home}/${FILES[side]}`)) ?? ""; }
    catch (e) { this.fileError = { key, text: `Couldn't read ${FILES[side]}: ${e?.message ?? e}` }; return; }
    // Words kept from before the app stopped are offered again.
    const stored = !this.fileDrafts[key] && key !== this.shownFile ? await keptFile(b, side, text) : null;
    if (this.sel !== b.slug || this.side !== side) return; // another one is shown by now
    if (this.fileError?.key === key) this.fileError = null;
    const edited = this.editor.value() !== this.disk;
    // An edit in progress stays; what changed underneath it is offered beside it.
    if (!force && key === this.shownFile && edited) { this.theirs = text !== this.disk ? text : null; return; }
    // One made to another file is put aside until that file is shown again.
    if (this.shownFile && key !== this.shownFile && edited) this.fileDrafts[this.shownFile] = { text: this.editor.value(), disk: this.disk };
    const draft = this.fileDrafts[key] ?? stored;
    delete this.fileDrafts[key];
    this.shownFile = key; this.theirs = draft && text !== draft.disk ? text : null;
    this.disk = draft ? draft.disk : text;
    this.editor.set_value(draft ? draft.text : text);
  }

  showBroken(slug) { openPanel({ slug }, slug); }

  pick(slug, cx, chat, side, extra = {}) {
    const same = slug === this.sel && !this.room;
    this.keepRoom(); this.stash();
    this.room = null; this.group = null;
    if (shared("bots.room")) setShared("bots.room", null);
    // Items changed since the owner last looked at this bot's Home are marked for this visit.
    if (!same) { const seen = shared("bots.itemsSeen") ?? {}; this.seenWas[slug] = seen[slug] ?? Date.now(); setShared("bots.itemsSeen", { ...seen, [slug]: Date.now() }); this.picked = new Set(); this.more = {}; this.searchingItems = false; this.itemQuery.set_value(""); }
    if (extra.item != null) { this.item = extra.item; this.side = "home"; }
    if (extra.memory) this.memTab = extra.memory;
    const next = chat ?? (same ? this.chat : this.lastChat[slug] ?? S.HOME);
    const moved = slug !== this.sel || next !== this.chat;
    this.sel = slug; this.chat = next; this.note = null; this.said = null; this.shutModels();
    if (moved) { this.lastSt = undefined; this.unstash(cx); }
    if (!same) { this.item = null; this.side = "home"; this.asks = {}; this.firstSeen = {}; this.askList = []; }
    if (side) { this.side = side; if (extra.item == null) this.item = null; }
    if (this.item != null) this.reply.set_value(this.replyDrafts[`${slug}#${this.item}`] ?? "");
    if (shared("bots.shown") !== slug) setShared("bots.shown", slug);
    setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [slug]: Date.now() });
    if (this.at.following) this.at.jump = true;
    cx.spawn(async (cx) => {
      if (!this.bot || (chat && !S.chatsOf(this.bot).some((c) => c.id === chat))) { try { this.bots = await S.listBots(); } catch (e) { this.failed("Couldn't read your bots: ", e, cx); } } // one made a moment ago
      const b = this.bot;
      if (!b) return;
      this.settingsFields(b);
      await this.reloadPanel(cx);
      await this.greet(b, cx);
      this.loadChat(cx);
      cx.notify();
    });
    this.loadChat(cx);
    this.msg.focus();
    cx.notify();
  }

  selectChat(id, cx) {
    if (id === this.chat) return;
    this.stash();
    this.chat = id; this.lastSt = undefined; this.note = null;
    this.unstash(cx);
    this.loadChat(cx);
    this.msg.focus();
    cx.notify();
  }

  addChat(b, cx) {
    const turn = this.take("add-chat", HANG.act);
    if (!turn) return;
    cx.spawn(async (cx) => {
      try { const id = await S.addChat(b, `Chat ${(b.chats?.length ?? 0) + (b.closed?.length ?? 0) + 1}`); this.selectChat(id, cx); }
      catch (e) { this.failed("Couldn't add a chat: ", e, cx); }
      finally { turn.done(); }
      cx.notify();
    });
  }

  // Closing keeps the chat in the bot's closed ones, to open again. Deleting asks first.
  closeChat(b, id, cx) {
    cx.spawn(async (cx) => {
      try { await S.closeChat(b, id); if (this.sel === b.slug && this.chat === id) this.selectChat(S.HOME, cx); }
      catch (e) { this.failed("Couldn't close the chat: ", e, cx); }
      cx.notify();
    });
  }
  askDeleteChat(b, id) {
    const title = S.chatsOf(b).find((c) => c.id === id)?.title;
    if (title == null) return;
    sureDialog(this, { title: `Delete ${clip(title, 40)}?`,
      detail: "It leaves the bot for good: it is not kept with the closed chats, and can't be opened again here." }, "chat", `${b.slug}~${id}`);
  }
  // Confirm on something this copy asked (nav.js sureDialog): what to do is all in the answer.
  confirmed(yes, cx) {
    if (!yes) return;
    const { what, id } = yes, [slug, more] = id.split("~"), b = this.bots.find((x) => x.slug === slug);
    if (what === "folder") this.editFolders(cx, (list) => list.filter((f) => f.id !== id));
    else if (what === "group") {
      const group = (this.groups ?? []).find((x) => x.id === id);
      if (group) this.act(cx, async () => { await G.removeGroup(group, this.bots); await this.unfile(`g:${id}`); if (shared("bots.room") === id) { setShared("bots.room", null); if (viewOpen()) closeView(); } });
    } else if (!b) return;
    else if (what === "chat") { if (more !== S.HOME) this.deleteChat(b, more, cx); }
    else if (what === "fresh") this.freshChat(b, cx, more);
    else if (what === "agent") this.configure(b, { agent: more, ...(this.switchTo === more && this.switchModel ? { model: this.switchModel } : {}) }, cx);
    else if (what === "lower") this.configure(b, { permission: more }, cx, true);
    else if (what === "restart") this.restartStale(b, cx, this.restartNamed);
    else if (what !== "bot") return;
    else if (this.role === "panel") this.remove(b, cx);
    else this.act(cx, async () => { await Trash.deleteBot(b, stamp()); if (shared("bots.shown") === slug) { setShared("bots.shown", null); if (viewOpen()) closeView(); } });
  }
  deleteChat(b, id, cx) {
    cx.spawn(async (cx) => {
      try { await forget(b, id, { end: () => S.removeChat(b, id), queue: this.queue }); if (this.role === "panel" && this.sel === b.slug && this.chat === id) this.selectChat(S.HOME, cx); }
      catch (e) { this.failed("Couldn't delete the chat: ", e, cx); }
      await this.reload(cx);
    });
  }

  tab(side, cx) {
    if (side !== this.side || this.item != null) this.swap(cx);
    this.keepReply();
    this.side = side; this.item = null; this.note = null; this.said = null;
    const b = this.bot;
    if (side === "settings" && b) this.settingsFields(b);
    cx.spawn(async (cx) => { await this.show(false); cx.notify(); });
    cx.notify();
  }

  // `quiet`: asked because the session file was written to; it draws only if what is shown changed (the
  // read every 1.5 s still draws while the agent works).
  loadChat(cx, quiet = false) {
    const b = this.bot;
    if (!b) return;
    const chat = this.chat;
    const key = this.chatKey(b, chat);
    const seq = (this.loadSeq = (this.loadSeq ?? 0) + 1); // only the newest read is applied
    this.loading = this.readAt = Date.now();
    this.parsing = false;
    // Drawn again when the read changed something, and while the agent works: how long it has moves on.
    const drawn = () => [this.items, this.loadedKey, this.readError, this.note, this.pending.length, this.lastSt, this.at.deck?.rev];
    const was = drawn();
    cx.spawn(async (cx) => {
      try {
        const parsing = (on) => { if (seq === this.loadSeq) this.parsing = on; };
        // A heavy chat is worked through in stretches. Between two, the read is still going: no other starts.
        const pause = async () => { parsing(false); await cx.sleep(1); parsing(true); };
        const items = await S.transcript(b, chat, { strict: true, parsing, pause });
        const now = this.bot;
        if (seq !== this.loadSeq || !now || this.chatKey(now) !== key) return;
        // Its session changed under us (a first message, a new chat the bot asked for): another conversation.
        if (this.at.key !== key) { this.at = openReading(this.readings, key, () => ScrollHandle.new(), [this.at, this.roomAt]); this.turns = this.at.turns; this.chatLimit = this.at.limit; }
        // The cards of its steps are made from the lines just read, and are there with them.
        const at = this.at;
        await this.readCards(at, b, chat, pause, () => seq === this.loadSeq && this.at === at);
        if (seq !== this.loadSeq || this.at !== at) return;
        this.seeSent(items);
        for (const p of this.pending) if (p.after != null && seq > p.after) delete p.after;
        const tail = (list) => `${list[list.length - 1]?.id}/${list[list.length - 1]?.text}`;
        // The same conversation keeps the same list, so what was worked out from it is kept too.
        const first = this.loadedKey !== key;
        look(this.at);
        // A search hit (panel.js shows it), still to be found among these lines or further back.
        const seek = this.seek && !this.seek.read && this.seek.slug === b.slug && this.seek.chat === chat ? this.seek : null;
        const found = Boolean(seek) && items.some(isHit(seek.id));
        // A hit read back and not drawn yet: a later read's last lines must not take its place.
        const waiting = this.seek?.read && this.seek.slug === b.slug && this.seek.chat === chat;
        const kept = first || found || (this.at.following && !waiting) ? items : keepOlder(this.items, items, gapBefore, this.at.shown);
        if (first || kept.length !== this.items.length || tail(kept) !== tail(this.items)) {
          if (first) this.toEnd(); else if (!found) this.newBelow();
          if (chat === S.HOME) {
            if (b.kick && items.some((i) => i.kind === "text" && !i.error)) { b.kick = null; S.saveMeta(b, { kick: null }).catch((e) => { this.note = `Couldn't update ${b.name}: ${e?.message ?? e}`; }); }
            const said = [...items].reverse().find((i) => i.kind === "text");
            const last = shared("bots.last") ?? {};
            const text = said ? clip(said.text, 60) : "";
            // (A side chat may have spoken since: opening an older Home Chat takes nothing back.)
            if (text && last[b.slug]?.text !== text && (said.at || Date.now()) >= (last[b.slug]?.at ?? 0)) setShared("bots.last", { ...last, [b.slug]: { text, at: said.at || Date.now() } });
            setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [b.slug]: Date.now() });
          }
          this.items = kept;
        }
        this.loadedKey = key; this.readError = null;
        lookSent(this.box, cx);
        if (found) seek.read = true;
        else if (seek && !seek.began) this.readBack(b, chat, seek, cx);
        this.keepChat();
        this.lastSt = S.statusOf(b, chat);
        if (this.readChat === this.noteText) this.noteText = null;
      } catch (e) {
        if (seq === this.loadSeq) { this.note = this.readChat = `Couldn't read the conversation: ${e?.message ?? e}`; this.readError = { key, text: this.readChat }; }
      }
      finally {
        if (seq === this.loadSeq) this.loading = 0;
        const moving = !quiet && (this.pending.length || ["working", "starting", "blocked"].includes(this.lastSt));
        // (While nothing changed, only the time it has worked is new: not so soon after a draw.)
        if (drawn().some((x, n) => x !== was[n]) || (moving && Date.now() - (this.drewAt ?? 0) >= FOLLOW_GAP)) cx.notify();
      }
    });
  }

  // A search hit older than what a read takes: the chat is read back to it, once and beside its reads,
  // so that a long or failed one holds none of them up. Parsed in stretches: Herdr cuts a long one off,
  // and nothing after that runs (quick() then gives it up).
  readBack(b, chat, seek, cx) {
    seek.began = Date.now();
    const key = this.chatKey(b, chat);
    cx.spawn(async (cx) => {
      let older = [];
      try {
        const back = S.driverOf(b) === "claude" ? await S.linesSince(S.chatOf(b, chat).session, seek.id) : 0;
        // (A few lines more: what was said just before it is shown with it.)
        if (back && back <= MOST) older = await S.transcript(b, chat, { strict: true, last: back + 20, pause: () => cx.sleep(1) });
      } catch {}
      if (this.seek !== seek) return; // another pick, or it was given up on
      if (this.loadedKey !== key) { this.seek = null; return; } // another chat is shown by now
      if (older.some(isHit(seek.id))) {
        this.items = keepOlder(older, this.items, gapBefore, this.at.shown);
        seek.read = true;
        this.keepChat();
        lookSent(this.box, cx);
      } else { this.seek = null; this.note = TOO_FAR; }
      cx.notify();
    });
  }

  // What a chat's steps did, kept with where its reader is (reading.js) and let go with it, out of
  // the transcript's own read of the session. Another agent's chat has none.
  async readCards(at, b, chat, pause, current) {
    if (S.driverOf(b) !== "claude") return;
    const path = await S.sessionFile(S.chatOf(b, chat).session).catch(() => null); // known since the transcript
    if (!path) return;
    at.path = path;
    const deck = (at.deck ??= new Deck()), tail = S.tailOf(path);
    const how = { live: isLive(S.statusOf(b, chat)), agent: S.term(b, chat)?.address, most: S.STRETCH.chars };
    if (tail && S.isHeavy(tail.lines)) await pause(); // the items were a stretch of their own
    for (;;) {
      if (!current()) return;
      feedTail(deck, path, tail, how);
      if (!deck.more) return;
      await pause();
    }
  }

  // Whether a read of the conversation is still going. What is done with its output is one stretch of
  // script, which no timer can come into: a timer that finds it begun and not ended knows the host
  // interrupted it (no `finally` runs then), and the read is made again at once.
  reads() { return !this.parsing && Date.now() - (this.loading || 0) < HANG.load; }

  // Every send goes through here, so "Try again" knows one is still on its way.
  async sendTo(b, text, chat = S.HOME, opts) {
    const key = `${b.slug}/${chat}`, sending = (this.sending ??= {});
    sending[key] = (sending[key] ?? 0) + 1;
    try { return await S.send(b, text, chat, opts); }
    finally { if (!--sending[key]) delete sending[key]; }
  }
  isSending(b, chat) { return Boolean(this.sending?.[`${b.slug}/${chat}`]); }

  // What the box holds, sent to the chat it is in. The box waits for its files, and takes it all
  // back when nothing went.
  sendMsg(cx) {
    const b = this.bot, held = this.box.key;
    if (!b || held?.b.slug !== b.slug || held.chat !== this.chat) return;
    if (submit(this.box, cx, (text, to, cx, stopped) => this.send(to.b, to.chat, text, cx, stopped))) { this.note = null; this.shutModels(); this.toEnd(); }
  }

  // Words that were on their way once already ("Try again"), and are in no box: they don't wait.
  deliver(b, chat, text, cx) {
    if (b.slug === this.sel && chat === this.chat) this.toEnd();
    this.note = null;
    cx.spawn((cx) => this.typeIn(b, chat, text, cx).catch(() => this.giveBack(b, chat, text, cx)));
  }

  // Sends the box's words to a chat, or puts them in its queue. Throws when they did neither.
  async send(b, chat, text, cx, stopped) {
    // While it works, or others wait already, words wait their turn (queue.js), shown above the box.
    const waiting = await this.queue.list(b, chat);
    await stopped?.();
    if (shouldQueue(S.statusOf(b, chat), waiting) || this.isSending(b, chat)) {
      await this.queue.add(b, chat, text);
      this.readQueue(b, chat, cx);
      return;
    }
    await this.typeIn(b, chat, text, cx);
  }

  // Typed into the chat now, shown as on its way until its conversation has it.
  async typeIn(b, chat, text, cx) {
    const key = `${b.slug}/${chat}`, here = b.slug === this.sel && chat === this.chat;
    const entry = { text, at: Date.now(), sent: 0, seen: new Set((here ? this.items : []).filter((i) => i.kind === "user").map((i) => i.id)) };
    if (here) this.pending.push(entry);
    else { (this.waiting[key] ??= []).push(entry); this.noteDraft(key, true); }
    this.shutModels(); // (the note stays: it may say why the message before this one did not go)
    cx.notify();
    try { await this.sendTo(b, text, chat, { owner: true }); entry.sent = Date.now(); }
    catch (e) {
      this.pending = this.pending.filter((p) => p !== entry);
      if (this.waiting[key]) this.waiting[key] = this.waiting[key].filter((p) => p !== entry);
      this.failed("Couldn't send: ", e, cx);
      throw new Error(""); // said there: the box has nothing to add
    }
    finally { cx.notify(); }
  }

  // An agent that doesn't come up is ended and started again, with the same message.
  // `shown`: the terminal the pressed card was about (null: there was none).
  retryStart(b, cx, shown = null) {
    const chat = this.chat;
    // A send still on its way would arrive twice; a terminal that appeared since is not the one to end.
    if (this.isSending(b, chat) || (S.term(b, chat)?.address ?? null) !== shown) return;
    const turn = this.take("retry", HANG.act);
    if (!turn) return;
    const text = this.pending.map((p) => p.text).join("\n");
    cx.spawn(async (cx) => {
      try {
        await S.locked(`start-${b.slug}-${chat}`, async () => {
          const t = S.term(b, chat);
          if ((t?.address ?? null) !== shown) return; // another copy saw to it
          if (t) {
            delete this.asks[t.address]; delete this.firstSeen[t.address]; delete this.startingAt[t.address];
            await S.signal(t);
            for (let i = 0; i < 20 && S.term(b, chat)?.address === shown; i++) await exec("sleep", ["0.2"]);
          }
          // What it was started with and no turn has shown: a report or a schedule goes first, whatever
          // the owner typed since; their own message only when nothing of theirs waits.
          const kept = await S.unanswered(b, chat);
          if (kept && (!kept.owner || !text)) {
            try { await this.sendOrHold(b, kept.message, chat, kept.owner); }
            catch (e) { this.failed("Couldn't start it again: ", e, cx); }
          }
          if (this.sel !== b.slug || this.chat !== chat) return;
          this.pending = [];
          if (text) this.deliver(b, chat, text, cx);
          else if (!kept && chat === S.HOME && !this.items.some((i) => i.kind === "user")) await this.sendTo(b, await this.greeting(b));
        });
      } catch (e) { if (text) this.giveBack(b, chat, text, cx); this.failed("Couldn't start it again: ", e, cx); }
      finally { turn.done(); }
      cx.notify();
    });
  }

  // The owner's words on the open item: an answer to the question they are for, else a comment.
  // Several questions are answered or skipped line by line, and sent as one comment: by Send, or by
  // itself once no line is left open (not when one takes several picks: more may follow).
  answer(text, cx) {
    const b = this.bot, item = this.openItem;
    if (!b || !item || !text) return;
    const key = `${b.slug}#${item.n}`, { q, gone } = this.target(item, key);
    if (gone) { // kept in the box: words for one question are never handed to another
      this.aims[key] = { question: null };
      this.note = "That question is no longer asked, so nothing was sent. Press send again to post your text as a comment.";
      cx.notify();
      return;
    }
    this.reply.set_value("");
    delete this.replyDrafts[key]; delete this.aims[key];
    if (!q) { this.comment(b, item, text, cx); return; }
    this.fill(b, item, q.question, text, cx);
  }
  // What the reply box answers, by the question's own words: the one chosen (or typed under), else
  // the first still open. `q` null: a comment; `gone`: the chosen one is no longer asked.
  target(item, key) {
    const aim = this.aims[key], held = this.held[key] ?? {};
    if (aim && (!aim.auto || this.reply.value().trim())) {
      if (aim.question == null) return { q: null };
      const q = item.asks.find((x) => x.question === aim.question);
      if (q) return { q };
      if (this.reply.value().trim()) return { q: null, gone: true };
    }
    delete this.aims[key]; // nothing typed: nothing to keep aimed
    return { q: item.asks.find((x) => !(x.question in held)) ?? null };
  }
  // Words typed under the question shown stay with it, whatever is answered or dropped meanwhile.
  pin(item, key) {
    if (this.item !== item.n || this.aims[key] || !this.reply.value().trim()) return;
    this.aims[key] = { question: this.target(item, key).q?.question ?? null, auto: true };
  }
  // One line's answer; null: skipped.
  fill(b, item, question, text, cx) {
    const key = `${b.slug}#${item.n}`;
    this.pin(item, key);
    const held = (this.held[key] = { ...(this.held[key] ?? {}), [question]: text });
    if (this.aims[key]?.question === question && !this.reply.value().trim()) delete this.aims[key];
    this.hideAsk = false;
    const lines = item.asks.filter((q) => q.question in held);
    if (lines.length === item.asks.length && (item.asks.length === 1 || (!item.asks.some((q) => q.multi) && lines.some((q) => held[q.question] != null)))) this.sendAnswers(b, item, cx);
    else cx.notify();
  }
  // A pick on a line that takes several: held as they are, sent only by Send.
  pickSeveral(b, item, question, picks) {
    const key = `${b.slug}#${item.n}`;
    this.pin(item, key);
    const held = { ...(this.held[key] ?? {}) };
    if (picks.length) held[question] = picks; else delete held[question];
    this.held[key] = held;
  }
  unhold(key, question) { const held = { ...(this.held[key] ?? {}) }; delete held[question]; this.held[key] = held; }
  // What was typed or picked for an item goes with it: a later item under its number starts empty.
  forget(key) { for (const m of [this.held, this.multi, this.aims, this.replyDrafts]) delete m?.[key]; }
  forgetGone(b, listed) {
    const files = listed?.get(`${b.home}/items`);
    if (!files || !this.aims) return; // no listing, or not a view
    const have = new Set([...files.map((f) => f.file), ...(this.itemsBy[b.slug] ?? []).map((i) => `${i.n}.json`)]);
    for (const m of [this.held, this.multi, this.aims, this.replyDrafts]) {
      for (const key of Object.keys(m ?? {})) if (key.startsWith(`${b.slug}#`) && !have.has(`${key.slice(b.slug.length + 1)}.json`)) delete m[key];
    }
  }
  sendAnswers(b, item, cx) {
    const key = `${b.slug}#${item.n}`, held = this.held[key] ?? {};
    // A skipped line goes too, so the bot stops waiting on it and knows it got no answer.
    const answers = item.asks.filter((q) => q.question in held).map((q) => ({ question: q.question, answer: Array.isArray(held[q.question]) ? held[q.question].join(", ") : held[q.question] ?? "Skipped" }));
    delete this.held[key];
    if (!answers.length) return;
    this.toEnd();
    cx.spawn(async (cx) => {
      try { await S.answerItem(b, item, answers); }
      catch (e) {
        // It may have arrived: nothing is handed back.
        if (!e?.unsure) this.held[key] = held;
        this.failed(e?.unsure ? "" : "Not sent. ", e, cx);
      }
      await this.reload(cx);
    });
    cx.notify();
  }
  comment(b, item, text, cx) {
    cx.spawn(async (cx) => {
      try { await S.commentItem(b, item, text); } catch (e) {
        if (e?.unsure) { this.failed("", e, cx); await this.reload(cx); return; }
        const key = `${b.slug}#${item.n}`;
        if (this.sel === b.slug && this.item === item.n) this.reply.set_value(text); else this.replyDrafts[key] = text;
        this.failed("Not sent. ", e, cx);
      }
      await this.reload(cx);
    });
    cx.notify();
  }

  // ---- Home: folds, what is new, picking several items, and moving them ----

  foldOf(b, key) { const f = (shared("bots.folds") ?? {})[b.slug] ?? {}; return key in f ? Boolean(f[key]) : Boolean(FOLDED[key]); }
  setFold(b, key, folded) {
    const all = shared("bots.folds") ?? {};
    setShared("bots.folds", { ...all, [b.slug]: { ...(all[b.slug] ?? {}), [key]: folded } });
  }
  // An item someone other than the owner changed since the owner last opened this bot.
  unseen(b, i) {
    if (!Array.isArray(i.activity)) return false; // a worker, not an item
    const last = i.activity[i.activity.length - 1];
    return i.mtime > (this.seenWas[b.slug] ?? Infinity) && last?.by !== "owner" && i.status !== "done" && i.status !== "canceled";
  }
  openTheItem(n, cx) {
    if (n !== this.item) this.swap(cx);
    this.keepReply();
    this.item = n; this.hideAsk = false; this.note = null;
    this.reply.set_value(this.replyDrafts[`${this.sel}#${n}`] ?? "");
    cx.notify();
  }
  closeItem(cx) { this.swap(cx); this.keepReply(); this.item = null; cx.notify(); }
  // Picks or unpicks an item; with Shift, every item from the last one picked to this one, in the list's order.
  pickItem(b, i, e, cx) {
    const order = [...(this.itemsBy[b.slug] ?? [])].sort((x, y) => SECTION_ORDER.indexOf(sectionOf(x)) - SECTION_ORDER.indexOf(sectionOf(y)) || y.mtime - x.mtime).map((x) => x.n);
    const set = new Set(this.picked);
    if (e?.modifiers?.shift && this.lastPick != null && order.includes(this.lastPick)) {
      const [from, to] = [order.indexOf(this.lastPick), order.indexOf(i.n)].sort((x, y) => x - y);
      for (const n of order.slice(from, to + 1)) set.add(n);
    } else if (set.has(i.n)) set.delete(i.n); else set.add(i.n);
    this.picked = set; this.lastPick = i.n;
    cx.notify();
  }
  toggleItemSearch(cx) {
    this.searchingItems = !this.searchingItems; this.itemAt = 0; this.itemQuery.set_value("");
    if (this.searchingItems) { this.itemQuery.focus(); cx.timer.after(60, () => { if (this.searchingItems) this.itemQuery.focus(); }); } // its field may only now be drawn
    else this.bodyFocus.focus();
    cx.notify();
  }
  itemSearchKey(e, cx) {
    if (e.key === "down") this.itemAt = Math.min(Math.max(0, this.matches.length - 1), this.itemAt + 1);
    else if (e.key === "up") this.itemAt = Math.max(0, this.itemAt - 1);
    else if (e.key === "escape") this.toggleItemSearch(cx);
    else return;
    cx.stop_propagation?.(); cx.notify();
  }
  // Memory upkeep's time of day, as typed: kept as HH:MM.
  saveTidyAt(cx) {
    const b = this.bot, m = /^(\d{1,2}):(\d{2})$/.exec(this.sTidyAt.value().trim());
    if (!b) return;
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) { this.note = "Write the time as HH:MM on a 24-hour clock, such as 03:00 or 21:30."; cx.notify(); return; }
    const at = `${m[1].padStart(2, "0")}:${m[2]}`;
    this.sTidyAt.set_value(at);
    this.act(cx, () => S.saveMeta(b, { tidy_at: at }));
  }
  settingsFields(b) { this.sName.set_value(b.name); this.sFocus.set_value(b.look?.focus ?? ""); this.sTidyAt.set_value(W.tidyAt?.(b) ?? "03:00"); }
  clearPicks() { this.picked = new Set(); this.lastPick = null; }
  // The menu on one or several items: where to move them ("move") or when to bring them back ("snooze").
  // `from`: the control it hangs from, where the one pressed goes away with the pointer.
  itemMenu(b, items, kind, from) {
    if (!items.length) return;
    // A menu's command reaches every copy: only the one whose menu was opened last acts on its items.
    this.menuItems = { slug: b.slug, ns: items.map((i) => i.n), id: Math.random().toString(36).slice(2, 10) };
    setShared("bots.itemMenu", this.menuItems.id);
    const open = items.some((i) => i.status !== "done" && i.status !== "canceled");
    const snooze = open ? [...snoozePresets(new Date()).map((x) => [`${kind === "snooze" ? "" : "Snooze: "}${x.label} · ${upcoming(x.at)}`, `snz-${x.key}`]), [kind === "snooze" ? "Pick a time…" : "Snooze: pick a time…", "snzpick"],
      ...(items.some((i) => i.snoozed) ? [["Unsnooze", "unsnooze"]] : [])] : [];
    if (kind === "snooze") menu(snooze, from);
    // A row's menu also picks it: the box on the row is for the pointer.
    else menu([...(kind === "row" ? [[this.picked.has(items[0].n) ? "Unselect" : "Select", "pickitem"]] : []), [items.length === 1 ? "Move to" : `Move ${items.length} items to`, null],
      ...["planned", "working", "waiting", "needs_you", "done", "canceled"].map((st) => [`${items.length === 1 && items[0].status === st ? "✓ " : "   "}${S.STATUS_NAMES[st]}${st === "waiting" || st === "canceled" ? "…" : ""}`, `move-${st}`]), ...snooze, ...(items.length === 1 ? [["Hand to another bot…", "reassign"]] : [])]);
  }
  // Who one item can be handed to: another bot, or the owner.
  reassignMenu(b, item) {
    const all = this.bots.filter((x) => x.slug !== b.slug);
    menu([["Hand this item to", null], ...all.slice(0, 16).map((x) => [x.name, `giveto-${x.slug}`]),
      ...(all.length > 16 ? [[`More: ask ${b.name} in its chat to hand it over`, null]] : []), ...(item.assignee === "owner" ? [] : [["Me: I'll do it", "giveme"]])]);
  }
  reassign(b, item, to, cx) {
    if (!to) return;
    this.act(cx, async () => { await S.reassignItem(b, item, to); this.forget(`${b.slug}#${item.n}`); this.clearPicks(); if (this.sel === b.slug && this.item === item.n) this.item = null; }, `reassign-${b.slug}-${item.n}`);
  }
  // Moves items by hand. A cancel asks for its reason first, Waiting for what it waits on; the bot is told once for all of them.
  moveItems(b, items, status, cx) {
    if (!items.length) return;
    const go = (note, cx) => { this.clearPicks(); this.act(cx, () => S.setItemStatus(b, items, status, note)); };
    const one = items.length === 1 ? items[0] : null;
    if (status === "canceled") this.ask({ title: one ? `Cancel ${one.title}?` : `Cancel ${items.length} items?`, label: "Reason", hint: "The bot sees the reason. Nothing is deleted.", ok: one ? "Cancel item" : `Cancel ${items.length}`, cancel: "Keep", danger: true, required: true, max: 500 }, go);
    else if (status === "waiting") this.ask({ title: one ? `What is ${one.title} waiting on?` : `What are these ${items.length} items waiting on?`, value: one?.waiting_on ?? "", ok: "Set Waiting", required: true, max: S.ITEM_LIMITS.wait }, go);
    else go("", cx);
  }
  // Opens a dialog that asks for some text; `then(value, cx)` runs when it is answered (never when it is cancelled).
  // What a dialog this copy opened was answered with.
  takeAnswer(cx) {
    const a = shared("bots.answer");
    if (a && this.asked && a.id === this.asked.id) { const then = this.asked.then; this.asked = null; setShared("bots.answer", null); then(a.value, cx); }
  }
  ask(spec, then) {
    const id = `a${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.asked = { id, then };
    askDialog({ ...spec, id });
  }
  tell(text, cx) { this.said = text; notify({ title: text }); cx.notify(); }
  headMenu(b) { menu([["Find… (Ctrl+K)", "find"], ["All chats…", `chats-${b.slug}`], ["Automations…", `automations-${b.slug}`], [b.paused ? "Resume bot" : "Pause bot", `${b.paused ? "resume" : "pause"}-${b.slug}`], ["Copy path", `copy-${b.slug}`], ["Hand a space to it…", `hand-${b.slug}`], ...(S.closedChats(b).length ? [["Reopen a closed chat…", `closed-${b.slug}`]] : [])]); }
  // Side chats closed for being finished or quiet, latest first, a screenful at a time.
  closedMenu(b, page = 0) {
    const list = [...S.closedChats(b)].reverse(), from = page * 12;
    menu([["Closed chats", null], ...list.slice(from, from + 12).map((c) => [clip(c.title, 26), `reopen-${b.slug}~${c.id}`]),
      ...(list.length > from + 12 ? [["Older…", `closed-${b.slug}~${page + 1}`]] : [])]);
  }
  chatCommand(verb, b, arg, cx) {
    if (verb === "closed") this.closedMenu(b, Number(arg) || 0);
    else if (verb === "reopen") this.act(cx, async () => { await S.reopenChat(b, arg); openPanel({ slug: b.slug, chat: arg }, b.name); });
  }
  // The harness and model dialog; what it was answered with is taken here.
  pickHarness(b, cx) {
    this.shutModels?.();
    const id = `a${Date.now()}`;
    this.asked = { id, then: ({ agent, model }, cx) => {
      const now = this.bots.find((x) => x.slug === b.slug);
      if (!now) return;
      delete this.models[agent]; // the dialog looked again: so does the chip
      if (agent !== S.agentOf(now)) this.switchAgent(now, agent, cx, model);
      else if (model !== (now.model ?? "")) this.configure(now, { model }, cx);
    } };
    harnessDialog({ id, slug: b.slug });
    cx?.notify?.();
  }
  // Another agent starts new conversations, so the owner is asked first.
  switchAgent(b, key, cx, model = "") {
    if (key === S.agentOf(b)) return;
    this.switchTo = key; this.switchModel = model;
    this.confirm(b, `Switch ${b.name} to ${S.agentName(key)}?`, "Kept: its soul, memory, items, automations and tools. Not kept: the current conversations, which stay with the agent that had them.", "switchyes", key);
  }
  addAutomation(b) { automationsDialog(b.slug, { fresh: true }); }
  // An image on the clipboard, pasted into the message box: attached to the message of this chat.
  pasteImage(cx, into = this.box) {
    if (!into.box) return;
    let file = null;
    addFiles(into, async () => {
      file = await clipboardImage();
      return file ? [file] : [];
    }, cx);
    // (The box keeps its own copy.)
    const copied = into.draft.work;
    cx.spawn(async () => { await copied; if (file) await exec("rm", ["-f", file]); });
  }
  // A new bot whose first message never got an answer is greeted again.
  retryKickoff(b, cx) {
    this.act(cx, async () => this.sendTo(b, await this.greeting(b)), `kick-${b.slug}`);
  }
  // The card a bot's proposal makes: create it (the New bot dialog, filled in), or let it go.
  takeOffer(b, offer, create, cx) {
    if (create) newBotDialog(null, { ...offer, by: b.slug, byName: b.name });
    else this.act(cx, () => W.dropOffer(b, offer.id), `offer-${offer.id}`);
  }

  // ---- a group's room ----

  openGroup(id, cx) {
    this.keepRoom();
    this.room = id; this.note = null;
    const at = (this.roomAt = openReading(this.readings, `room:${id}`, () => ScrollHandle.new(), [this.at, this.roomAt]));
    this.roomItems = at.items; this.roomTurns = Array.isArray(at.turns) ? at.turns : []; this.roomLimit = at.limit; at.jump = at.following;
    this.roomSince = Date.now(); this.roomError = null;
    this.group = (this.groups ?? []).find((g) => g.id === id) ?? null; // never the room left behind: a post would go there
    this.showRoomBox(cx);
    setShared("bots.room", id);
    setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [`g:${id}`]: Date.now() });
    cx.spawn(async (cx) => { await this.reload(cx); this.showRoomBox(cx); this.roomMsg.focus(); cx.notify(); });
    cx.notify();
  }
  // `ifNew`: the messages, which take a program to read, only when the group's file counts one more
  // than was read, and every quarter minute in case one was still being added.
  async loadRoom(ifNew = false) {
    const id = this.room;
    this.group = (this.groups ?? []).find((g) => g.id === id) ?? null;
    if (!this.group) { this.room = null; return; }
    if (ifNew && this.roomAt.loadedKey === `room:${id}` && Date.now() - (this.roomAt.readAt ?? 0) < 15000) {
      // Its file is read here anyway: who is in it and its name are taken from it, watched or not.
      const file = await this.readGroup(this.group);
      if (!file) { this.groups = this.groups.filter((g) => g.id !== id); this.group = null; this.room = null; return; }
      if (file.seq != null && file.seq === this.roomAt.seq) {
        const turns = await G.turns(this.group);
        if (this.room === id) { this.roomTurns = turns; this.roomAt.turns = turns; }
        return;
      }
    }
    const had = this.roomItems[this.roomItems.length - 1]?.id;
    const read = await G.messages(this.group, 400, true), turns = await G.turns(this.group);
    if (this.room !== id) return; // another room is shown by now
    const first = this.roomAt.loadedKey !== `room:${id}`;
    look(this.roomAt);
    const items = first || this.roomAt.following ? read : keepOlder(this.roomItems, read, (m) => ({ id: `gap-${m.id}`, line: true, author: {}, text: GAP }), this.roomAt.shown);
    this.roomItems = items; this.roomTurns = turns;
    this.roomAt.seq = read.at(-1)?.seq ?? 0; this.roomAt.readAt = Date.now();
    this.roomAt.loadedKey = `room:${id}`; this.roomError = null;
    Object.assign(this.roomAt, { items, turns });
    if (first || items[items.length - 1]?.id !== had) {
      if (first) this.toEnd(this.roomAt); else this.newBelow(this.roomAt);
      setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [`g:${id}`]: Date.now() });
    }
  }
  roomFailed(e) {
    this.note = `Couldn't read the room: ${e?.message ?? e}`;
    this.roomError = { key: `room:${this.room}`, text: this.note };
  }
  // What the room's box holds, posted to it. The box takes it back when nothing was posted.
  postRoom(cx) {
    const g = this.group, box = this.roomBox;
    if (!g || box.key?.b.slug !== G.boxOfRoom(g).slug) return;
    const to = G.addressed(g, this.roomMsg.value().trim(), this.bots);
    if (to.error) { this.note = to.error; cx.notify(); return; }
    if (submit(box, cx, (text, _to, cx, stopped) => this.intoRoom(g, text, cx, stopped))) { this.note = null; this.toEnd(this.roomAt); }
  }
  async intoRoom(g, text, cx, stopped) {
    let failed = false;
    try {
      // To who is in it now, whatever this window had read.
      if (!(await this.readGroup(g))) throw new Error("This group was removed.");
      await stopped?.();
      await G.post(g, text, this.bots);
    } catch (e) { failed = true; this.failed("Couldn't post: ", e, cx); }
    try { await this.loadRoom(); } catch (e) { this.failed("Couldn't read the room: ", e, cx); }
    cx.notify();
    if (failed) throw new Error(""); // said above
  }
  stopRoom(slug, cx) {
    const g = this.group;
    if (!g) return;
    const held = holdWaiting(this.roomBox, G.boxOfRoom(g), "room");
    held.catch(() => {});
    this.act(cx, async () => { await G.stop(g, this.bots, slug); await held; });
  }
  // Who answers the owner's messages in the shown group: a member, "all" or "mentions".
  setReplies(key, cx) {
    const g = this.group;
    if (g) this.act(cx, () => G.setReply(g, key === "all" || key === "mentions" ? { kind: key } : { kind: "bot", bot: key }));
  }

  // The composer's agent, model and effort, and the settings' permission.
  configure(b, patch, cx, sure = false) {
    this.shutModels(); this.note = null;
    // A stricter mode ends workers at work: the owner is told before it is saved.
    const workers = sure || patch.permission === undefined ? 0 : S.workersToStop(b, patch.permission);
    if (workers) return this.confirm(b, `${workers} worker${workers > 1 ? "s" : ""} will be stopped`, "They run with more rights than this mode gives. What they did so far stays in their folders.", "loweryes", patch.permission);
    const other = patch.agent && patch.agent !== S.agentOf(b), chat = this.chat;
    cx.spawn(async (cx) => {
      try {
        // The chats are ended: nothing is typed into one while it is, and what waits goes on after.
        const held = (await this.queue.list(b, chat)).paused;
        try { await this.queue.stop(b, chat, () => S.configure(b, patch)); }
        finally { if (!held) await this.queue.resume(b, chat); }
        if (other) { this.openChat(); this.pending = []; this.loadChat(cx); } // another agent: new conversations
      } catch (e) { this.note = String(e?.message ?? e); }
      cx.notify();
    });
    cx.notify();
  }

  // Ends what still runs with other rights (panel.js). What is at work would be cut off, so that is
  // asked about first; `named`: the ones at work the owner has already agreed to end.
  stopUnread(slug, cx) { return this.act(cx, () => S.stopUnread(slug)); }
  restartStale(b, cx, named = []) {
    const ends = S.staleTerms(b), atWork = (t) => ["working", "starting", "blocked"].includes(S.statusAt(t));
    const busy = ends.filter(atWork).map((t) => t.address);
    if (!busy.some((a) => !named.includes(a))) return this.act(cx, () => S.restartStale(b));
    this.restartNamed = busy;
    const list = ends.map((t) => `${S.termName(b, t)}${atWork(t) ? " (at work)" : ""}`).join(", ");
    this.confirm(b, `Restart ${b.name}’s terminals?`, `This ends ${list}. Work under way is cut off; a chat goes on with your next message.`, "restartyes");
  }

  shutModels() { if (this.modelMenu) this.modelMenu.open = false; }
  // The models the bot's agent offers, asked when its menu is first opened.
  loadModels(b, cx) {
    const agent = S.agentOf(b);
    if (!this.models[agent]) cx.spawn(async (cx) => {
      try { this.models[agent] = await S.modelsOf(agent); }
      catch (e) { this.failed(`Couldn't list ${S.agentName(agent)}'s models: `, e, cx); }
      cx.notify();
    });
    cx.notify();
  }

  // `done` runs once it is written; a file that changed underneath is not written over unseen.
  save(cx, done) {
    const b = this.bot, side = this.side;
    const file = FILES[side];
    if (!b || !file || this.shownFile !== `${b.slug}/${side}`) return; // the editor holds another bot's file until it is read
    const typed = this.editor.value();
    const text = typed.endsWith("\n") || !typed ? typed : `${typed}\n`;
    cx.spawn(async (cx) => {
      try {
        const now = (await readTextFile(`${b.home}/${file}`)) ?? "";
        if (this.shownFile === `${b.slug}/${side}` && now !== this.disk && now !== text) {
          this.theirs = now; this.note = "Not saved: choose above first.";
          cx.notify();
          return;
        }
        if (file === "MEMORY.md") await M.ownerWrite(b, text); // the owner's own removals stand
        else await S.put(`${b.home}/${file}`, text);
        if (this.shownFile === `${b.slug}/${side}`) { this.disk = text; this.theirs = null; this.editor.set_value(text); }
        else delete this.fileDrafts[`${b.slug}/${side}`];
        keepFile(b, side, text, text); // nothing unsaved
        this.note = null;
        done?.(cx);
      }
      catch (e) { this.failed("Couldn't save: ", e, cx); }
      cx.notify();
    });
  }

  // What was on its way to a chat whose agent was ended goes back into its box.
  lostFor(slug, chat, cx) {
    const key = `${slug}/${chat}`, shown = !this.room && key === `${this.sel}/${this.chat}`;
    const lost = shown ? this.pending : this.waiting[key] ?? [];
    if (!lost.length) return;
    if (shown) this.pending = []; else this.waiting[key] = [];
    const b = this.bots.find((x) => x.slug === slug);
    if (b) this.giveBack(b, chat, lost.map((p) => p.text).join("\n"), cx);
  }

  // The owner's answer to Claude Code's "trust this folder?" in one of the bot's terminals.
  answerTrust(address, yes, cx) {
    const turn = this.take(`trust-${address}`, HANG.act);
    if (!turn) return false;
    cx.spawn(async (cx) => {
      try {
        if (yes) {
          const cwd = terminals().find((t) => t.address === address)?.cwd;
          if ((await S.trustAt(address, cwd)) !== true && S.asksTrust(await S.screenAt(address))) throw new Error("It is still asking. Open its terminal and answer there.");
        } else {
          const term = terminals().find((t) => t.address === address);
          const r = await exec("hc", ["kill", address]);
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc kill failed");
          // Only what was on its way to that terminal's chat comes back: a room's is not the last shown chat's.
          if (term) this.lostFor(term.labels?.bot, term.labels?.chat ?? S.HOME, cx);
        }
        delete this.asks[address]; delete this.firstSeen[address];
      } catch (e) { this.failed("", e, cx); }
      finally { turn.done(); }
      cx.notify();
    });
    return true;
  }

  peek(address) { run("terminal.peek", { terminal: address }); }

  // Asks first, then does `command` ("deleteyes", "newchatyes", "switchyes", "loweryes" or "restartyes", `to` the agent or mode) to what
  // was asked about: the bot, and the chat in view now, whatever is in view when it is answered.
  confirm(b, title, detail, command, to) {
    const [what, more] = { deleteyes: ["bot"], newchatyes: ["fresh", this.chat], switchyes: ["agent", to], loweryes: ["lower", to], restartyes: ["restart"] }[command];
    sureDialog(this, { title, detail }, what, more ? `${b.slug}~${more}` : b.slug);
  }

  remove(b, cx) {
    cx.spawn(async (cx) => {
      try {
        // Gone from every list at once; put away, out of its groups and folder, once Undo is over.
        await Trash.deleteBot(b, stamp());
        this.sel = null; this.item = null; this.items = []; this.pending = []; openDraft(this.box, null, null, cx);
        if (shared("bots.shown") === b.slug) setShared("bots.shown", null);
        await this.reload(cx);
        if (!this.bots.length && this.inView) closeView();
      } catch (e) { this.failed(`Couldn't delete ${b.name}: `, e, cx); }
      cx.notify();
    });
  }

  // Start on a suggestion: its ask goes into the Home Chat's message box, unsent, for the owner to read and send.
  startSuggestion(b, sug, cx) {
    this.selectChat(S.HOME, cx);
    addText(this.box, b, S.HOME, sug.ask, cx, { first: true }); this.msg.focus();
    this.glow = Date.now() + 1600;
    cx.timer.after(1650, (cx) => cx.notify());
    this.act(cx, () => W.resolveSuggestion(b, sug.id, true), `sg-${sug.id}`);
  }

  freshChat(b, cx, chat = this.chat) {
    const turn = this.take("fresh-chat", HANG.act);
    if (!turn) return;
    cx.spawn(async (cx) => {
      try {
        await this.queue.stop(b, chat, () => S.newChat(b, chat)); // what waits stays, held, for the owner
        if (this.sel === b.slug && this.chat === chat) { this.openChat(); this.pending = []; this.note = null; this.readQueue(b, chat, cx); this.loadChat(cx); }
      } catch (e) { this.failed("Couldn't start a new chat: ", e, cx); }
      finally { turn.done(); }
      cx.notify();
    });
  }

  cancelStale(b, cx, stale = (this.itemsBy[b.slug] ?? []).filter((i) => i.stale)) {
    this.act(cx, () => S.setItemStatus(b, stale, "canceled", `No activity for ${S.staleDays(b)} days.`), `stale-${b.slug}`);
  }

  // What is drawn from the text of a box. Typing redraws the view only when that changes (the box
  // itself repaints as it is typed in).
  typedSays(part) {
    const some = (input) => Boolean(input.value().trim());
    if (part === "editor") return this.dirty;
    if (part === "roomMsg") return this.room && this.group ? JSON.stringify(composerSays(this)) : "";
    if (part === "settings") return this.bot ? JSON.stringify(settingsSays(this, this.bot)) : "";
    return some(this[part]);
  }
  typing(input, part, also) {
    (this.typedParts ??= new Set()).add(part);
    input.on("change", (_e, cx) => { also?.(cx); if (this.typedDrawn?.[part] !== this.typedSays(part)) cx.notify(); });
  }

  // The field that has the keyboard in this copy: what Ctrl+K and Esc give it back to.
  fieldNow() {
    if (this.role === "sidebar") return this.queryFocused ? this.query : null;
    if (this.writing) return this.writing === "hex" ? this.pic.hex : this[this.writing];
    // (A field keeps one handler a thing heard: the chat's own fields say it themselves.)
    if (this.box?.focused) return this.msg;
    if (this.roomBox?.focused) return this.roomMsg;
    const card = this.asking?.focused; // the field of the card above the box, by its number
    if (card != null) return [...this.asking.words, this.asking.reply][card];
    if (this.queueUi?.focused) return this.queueUi.input;
    return this.replyFocused ? this.reply : this.itemQueryFocused ? this.itemQuery : null;
  }

  // The shown file's unsaved words go to disk as they are typed (files.js); saved or reverted, they go.
  noteFile(cx) {
    const [slug, side] = this.shownFile?.split("/") ?? [], b = this.bots.find((x) => x.slug === slug);
    if (b) keepFile(b, side, this.editor.value(), this.disk, cx);
  }

  // The host calls this before the view goes.
  async close() {
    if (this.screen) await closeScreen(this); else flush();
    await flushFiles();
  }

  render() {
    this.drewAt = Date.now();
    const t = theme();
    hangIn(this.hung);
    if (this.role === "sidebar") return renderSidebar(this, t);
    if (DIALOGS.includes(this.role)) return renderDialog(this, t);
    this.typedDrawn = Object.fromEntries([...(this.typedParts ?? [])].map((part) => [part, this.typedSays(part)]));
    const list = shared("bots.sidebar") !== shared("layout");
    // Shown before its pick has been taken, the view draws nothing of the bot it showed last.
    const pick = shared("bots.pick");
    const stale = this.inView && pick && pick.n !== this.pickN && Date.now() - pick.n < 15000;
    if (this.inView && !viewOpen()) this.anim = 0;
    const on = this.anim && !stale ? 1 : 0, move = on ? FADE : this.leaving ? QUICK : 1;
    return findable(h_flex().id("bots"), "BotsPanel", this).relative().size_full().bg(t.background).text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => { this.size = size.width; cx.notify(); })
      // Esc steps back inside the view (an open item, then what is picked); it never leaves the bot.
      .on_key_down((e, cx) => { if (e.key !== "escape") return; if (this.item != null && this.side === "home") this.closeItem(cx); else if (this.picked?.size) { this.clearPicks(); cx.notify(); } })
      // Where Herdr's tab bar was a moment ago, a bar of the same color stays while the view's own fades in.
      .when(this.inView, (el) => el.child(div().absolute().top(0).left(0).w_full().h(42).bg(t.chrome).border_b(1).border_color(t.border)))
      .when(list, (el) => el.child(this.renderList(t)))
      .child(h_flex().id("bots-stage").relative().flex_1().min_w(0).h_full().top(on ? 0 : 6).opacity(on).transition("opacity", move).transition("top", move)
        .child(renderBot(this, t)));
  }

  // The bots, inside the tab: only where no sidebar shows them.
  renderList(t) {
    const snap = snapshot(this), limit = this.listMax ?? 60; // one look at the terminals, and not every bot
    const undo = botUndo(this, t);
    const line = (b) => { const [text, strong, color] = lineOf(this, b, snap); return div().truncate().text_color(color ?? (strong ? t.foreground : b.paused ? t.dim : t.muted)).child(text); };
    return v_flex().w(220).flex_none().h_full().bg(t.chrome).border_r(1).border_color(t.border)
      .child(h_flex().h(40).pl(14).pr(10).flex_none().items_center().justify_between()
        .child(div().text_size(12).font_semibold().text_color(t.muted).child("Bots"))
        .child(iconButton("new-bot", "plus", t, () => newBotDialog())))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(8).gap(2)
        .children(this.bots.slice(0, limit).map((b) => {
          const on = b.slug === this.sel;
          return h_flex().id(`bot-${b.slug}`).h(44).pl(6).pr(8).gap(8).flex_none().items_center().rounded(8).cursor_pointer()
            .bg(on ? t.selected : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
            .on_click((_e, cx) => this.pick(b.slug, cx))
            .child(face(this, b, t, 32, t.chrome, snap))
            .child(v_flex().flex_1().min_w(0)
              .child(div().text_size(13).font_medium().truncate().child(b.name))
              .child(div().text_size(12).child(line(b))));
        }))
        .when(this.bots.length > limit, (el) => el.child(h_flex().id("list-more").h(28).px(8).flex_none().items_center().cursor_pointer().text_size(11.5).text_color(t.dim)
          .on_click((_e, cx) => { this.listMax = limit + 60; cx.notify(); }).child(`Show ${this.bots.length - limit} more`))))
      .when(Boolean(undo), (el) => el.child(undo));
  }
}

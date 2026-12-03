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

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { exec } from "./win.js";
import { home, appHome, theme, panes, spaces, focused, run, readTextFile, watchFolder, checking, nextCommand, props, shared, setShared, knownAgents, layout, terminals, openOverlay, closeOverlay, notify, pickFolder, pickFiles } from "herdr";
import { root, slugify, soulStarter, MEMORY_STARTER, kickoff, templateSoul } from "./bot.js";
import * as S from "./store.js";
import * as W from "./work.js";
import * as R from "./runs.js";
import { autoCommand, openAutomation } from "./autos.js";
import * as M from "./memory.js";
import * as Mail from "./mail.js";
import * as C from "./chats.js";
import { syncPalette } from "./palette.js";
import { maybeTip } from "./tips.js";
import { sawNow } from "./context.js";
import { CLEAR, FADE, QUICK, clip, setOutfits, hhmm, iconButton } from "./ui.js";
import { hasView, viewOpen, closeView, openPanel, openRoom, newBotDialog, templatesDialog, menu, askDialog, snoozeDialog, groupDialog, reviewDialog, handDialog, importDialog, historyDialog } from "./nav.js";
import { renderSidebar, heightOf, face, lineOf, matchOf, nestedCount, ROW, SUB } from "./side.js";
import * as G from "./groups.js";
import { DIALOGS, initDialog, renderDialog, snoozePresets, whenLabel } from "./dialogs.js";
import { pickerState } from "./pictures.js";
import { tickFirst } from "./firstrun.js";
import { importPackage, chooseZip, clipboardImage, firstMessage } from "./create.js";
import { FOLDED, sectionOf } from "./home.js";
import * as IT from "./items.js";
import * as P from "./pickers.js";
import { lineOf as itemLine } from "./itemview.js";
const SECTION_ORDER = ["needs_you", "working", "waiting", "planned", "snoozed", "stale", "closed"];
import { renderBot } from "./panel.js";
import { next as cronNext } from "./cron.js";
import { initComposer, submit, pasteClipboard, swapDraft, setBox, draftKey, tickComposer, drainQueues } from "./composer.js";
import { commitSettings, NAME_MAX } from "./settings.js";
import { loadTools, toolsChanged } from "./toolsui.js";
import * as Google from "./google.js";
import { readSkills, loadSkills } from "./skillsui.js";
import { soulLoaded } from "./soul.js";
import { addFactNow, saveFactEdit, saveMemoryDrafts } from "./memui.js";
import { initTranscript, resetTranscript, chatOpts, readExtras, afterLoad } from "./transcript.js";
import { parsePrompt } from "./prompts.js";
import { chatxCommand } from "./chatx.js";

const IDLE_STOP = 15 * 60000; // an idle agent is ended after this long; its next message resumes the chat
const FILES = { soul: "SOUL.md", memory: "MEMORY.md" };
const SORTS = [["manual", "Manual"], ["activity", "Agent activity"], ["recent", "Recent"], ["name", "Name"]];

let templates = null;
/** Orca's bot templates and their skills (templates.json), read once. */
export async function loadTemplates() {
  if (!templates) {
    try { templates = JSON.parse((await readTextFile(`${appHome()}/mods/bots/templates.json`)) ?? "{}"); } catch { templates = {}; }
    templates.templates ??= []; templates.skills ??= {};
  }
  return templates;
}

export default class Bots extends View {
  init(_props, cx) {
    const role = props()?.role;
    this.role = role === "sidebar" || DIALOGS.includes(role) ? role : "panel";
    this.inView = role === "view"; // the layout's bot view, not a tab
    this.root = root(home());
    this.bots = [];
    this.itemsBy = {}; // slug -> its items
    this.chatAt = {}; // slug -> { chat id -> when it last changed } (chats.js lastActive)
    this.workersBy = {}; // slug -> its workers
    this.purpose = {}; // slug -> what it is for
    this.note = null;
    if (DIALOGS.includes(this.role)) {
      initDialog(this, cx);
      return;
    }
    if (this.role === "panel") this.initPanel(cx);
    this.groups = []; this.suggBy = {}; this.waitsBy = {}; this.liveStep = {};
    // Where each outfit sits on each mascot: pictures draw their outfits once this is read.
    if (!checking()) cx.spawn(async (cx) => { try { setOutfits(JSON.parse((await readTextFile(`${appHome()}/mods/bots/mascots/outfits.json`)) ?? "{}")); cx.notify(); } catch {} });
    if (this.role === "sidebar") this.initSidebar(cx);
    if (checking()) return;
    this.idle = {}; this.was = {}; this.wasChat = {}; this.running = {};
    if (this.role === "sidebar") {
      setShared("bots.sidebar", shared("layout"));
      cx.timer.every(500, (cx) => this.fit(cx)); // the section grows and shrinks with what it shows
      cx.timer.every(300, (cx) => this.takeAnswer(cx));
      this.listen(cx);
    }
    cx.spawn(async (cx) => {
      try { await exec("mkdir", ["-p", this.root]); } catch {}
      try { S.registerAgents(await knownAgents()); } catch {}
      await this.reload(cx);
      for (;;) {
        try { await watchFolder(this.root); } catch { return; }
        await this.reload(cx);
      }
    });
    // One copy keeps the bots going: the sidebar's where a layout has one, else the bot's own.
    cx.timer.every(30000, (cx) => { if (this.leads()) cx.spawn(async (cx) => { await this.keepGoing(cx); cx.notify(); }); });
    cx.timer.every(2000, (cx) => { if (this.leads()) this.watchBots(cx); });
  }

  leads() { return shared("bots.enabled") !== false && (this.role === "sidebar" || (this.role === "panel" && shared("bots.sidebar") !== shared("layout"))); }

  async reload(cx) {
    try {
      this.bots = await S.listBots();
      for (const b of this.bots) {
        this.workersBy[b.slug] = await W.listWorkers(b);
        this.itemsBy[b.slug] = await S.listItems(b, new Set(this.workersBy[b.slug].filter(W.workerLive).map((w) => w.item).filter(Boolean)));
        (this.itemsLoaded ??= {})[b.slug] = true;
        this.purpose[b.slug] = await S.purposeOf(b);
        if (this.leads()) { try { await S.writeDigest(b, this.itemsBy[b.slug], this.workersBy[b.slug]); } catch {} }
        if (this.role === "sidebar") {
          try { this.suggBy[b.slug] = (await W.suggestions(b)).list.filter((x) => x.state === "open" && !x.seen).length; } catch {}
          try { this.waitsBy[b.slug] = (await R.listAutomations(b)).filter((a) => a.enabled && a.at != null).sort((x, y) => x.at - y.at)[0] ?? null; } catch {}
        }
      }
      try { this.groups = await G.listGroups(); } catch {}
      if (this.leads()) {
        C.baseline();
        if (Date.now() - (this.chatAtAt ?? 0) > 5000) { this.chatAtAt = Date.now(); for (const b of this.bots) { try { this.chatAt[b.slug] = await C.lastActive(b); } catch {} } }
        try { await syncPalette(this.bots); } catch {}
        maybeTip(this.bots, cx);
      }
    } catch (e) { this.note = String(e?.message ?? e); }
    if (this.role === "sidebar") this.fit(cx);
    else await this.reloadPanel(cx);
    cx.notify();
  }

  // The owner's projects: the folders of the spaces open on this computer.
  projects() {
    const ps = panes(), seen = new Set(), out = [];
    for (const s of spaces().filter((x) => !x.machine)) {
      const tabs = new Set((s.tabs ?? []).map((c) => c.id));
      const path = ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
      if (!path || path === home() || seen.has(path) || path.startsWith(this.root)) continue;
      const agents = ps.filter((p) => tabs.has(p.tab) && p.program?.agent).map((p) => {
        const t = terminals().find((x) => x.address === p.terminal);
        return { name: p.program.name, title: String(p.title ?? "").replace(/^[^\p{L}\p{N}]+/u, ""), status: typeof t?.status === "string" ? t.status : "open" };
      });
      seen.add(path); out.push({ name: s.name, path, agents });
    }
    return out;
  }

  // Every half minute: what bots asked of the app, schedules and their runs, mail, workers, the
  // journal, usage limits, idle agents, and the two runs a bot makes on its own (Look around, tidying its memory).
  async keepGoing(cx) {
    // A tick that comes long after the last one means the computer slept: nothing scheduled starts for two minutes.
    const at = Date.now();
    if (this.lastTick && at - this.lastTick > 90000) this.settleUntil = at + 120000;
    this.lastTick = at;
    const awake = !(this.settleUntil > at);
    const projects = this.projects();
    try { await S.writeRoster(this.bots); await W.writeProjects(this.bots, projects); } catch {}
    for (const g of this.groups ?? []) { try { await G.tick(g, this.bots); } catch {} }
    // Gmail and Calendar triggers start a run like an automation does, in the Home Chat.
    // It talks to Google, so it runs on its own (one at a time) and the rest of the tick doesn't wait for it.
    if (awake && !this.googling) {
      this.googling = true;
      const bots = this.bots;
      cx.spawn(async () => {
        try { await Google.tick(bots, (b, rule, text) => R.runAutomation(b, { name: rule.name, prompt: `${rule.prompt}\n\n${text}`, runsIn: "home" }, "google")); } catch {}
        this.googling = false;
      });
    }
    for (const b of this.bots) {
      const open = { name: `bots.open-${b.slug}` };
      try {
        for (const d of await W.processRequests(b)) if (d.kind === "offer") C.ping(b, { title: `${b.name} proposes a new bot`, body: `${d.offer.name}: ${d.offer.purpose}`, action: open });
      } catch {}
      if (awake) { try { for (const f of await R.runDue(b)) this.couldNot(b, f.text); } catch {} }
      try {
        for (const r of await R.tickRuns(b)) {
          if (r.outcome === "failed") this.couldNot(b, r.text);
          else if (b.notify?.done !== false && !(viewOpen() && shared("bots.shown") === b.slug)) C.ping(b, { title: `${b.name}: ${r.name} finished`, body: clip(r.text, 140), level: "success", action: open });
          setShared("bots.last", { ...(shared("bots.last") ?? {}), [b.slug]: { text: clip(`${r.name} ${r.outcome === "failed" ? "couldn't finish" : "finished"}: ${r.text}`, 60), at: Date.now() } });
        }
      } catch {}
      try { await Mail.deliverOutbox(b, this.bots); } catch {}
      try { await Mail.settleRequests(b, this.bots); } catch {}
      try { await Mail.flush(b); } catch {}
      try { await W.tickWorkers(b, projects); } catch {}
      try { await W.journal(b, this.itemsBy[b.slug] ?? []); } catch {}
      try { await this.continueLimited(b); } catch {}
      try { this.chatAt[b.slug] = await C.lastActive(b); } catch {}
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
      if (this.running[b.slug] || !awake) continue;
      try {
        if (await W.lookDue(b)) this.background(b, "look", cx);
        else if (!busy && (await W.tidyDue(b))) this.background(b, "tidy", cx); // never while one of its conversations runs a turn
      } catch {}
    }
  }

  // Tells the owner that something a bot does on its own did not finish (its third notification switch).
  couldNot(b, text) {
    if (b.notify?.failed !== false && !b.paused) C.ping(b, { title: `${b.name} couldn't finish`, body: text, level: "error", action: { name: `bots.open-${b.slug}` } });
  }

  // A chat that stopped at its usage limit goes on by itself once the limit has reset.
  async continueLimited(b) {
    const all = shared("bots.limit") ?? {}, l = all[b.slug];
    if (!l) return;
    if (l.reset == null || Date.now() < l.reset) return;
    // Auto-continue (on unless turned off) goes on by itself; else the chat's limit dock offers Continue.
    if (!l.continued && !b.paused && b.autoContinue !== false) {
      setShared("bots.limit", { ...all, [b.slug]: { ...l, continued: true } });
      await S.send(b, "[Herdr limit]\nContinue where you left off.", l.chat);
      const agent = S.agentName(S.agentOf(b));
      if (b.notify?.done !== false) notify({ title: `${agent} is back`, body: `${agent} has usage again.`, level: "success", action: { name: `bots.open-${b.slug}` } });
    } else if (l.continued && Date.now() > l.reset + 600000) { const { [b.slug]: _gone, ...rest } = all; setShared("bots.limit", rest); }
  }

  // Look around or a tidy-up: a run of its own, once at a time per bot, whichever copy asks.
  background(b, kind, cx) {
    if (this.running[b.slug]) return;
    this.running[b.slug] = kind;
    cx.spawn(async (cx) => {
      const lock = `${S.stateDir(b)}/${kind}.lock`;
      const what = kind === "look" ? "Look around" : "Tidy-up";
      try {
        await exec("sh", ["-c", 'mkdir -p "$1"; find "$2" -maxdepth 0 -mmin +20 -exec rmdir {} \\; 2>/dev/null; true', "sh", S.stateDir(b), lock]);
        if ((await exec("mkdir", [lock])).code !== 0) return; // another copy is at it
        if (kind === "look") {
          const r = await W.lookAround(b);
          if (r.added && b.notify?.needs !== false) C.ping(b, { title: `${b.name} has ${r.added === 1 ? "a suggestion" : `${r.added} suggestions`}`, action: { name: `bots.open-${b.slug}` } });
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
        try { await exec("rmdir", [lock]); } catch {}
        delete this.running[b.slug];
        if (this.role === "panel") await this.reloadPanel(cx);
        cx.notify();
      }
    });
    cx.notify();
  }

  // Every two seconds: tells the owner when a bot starts needing them, and sees each chat's turn end.
  watchBots(cx) {
    const busy = (s) => s === "working" || s === "starting" || s === "blocked";
    drainQueues(this, this.bots, cx);
    for (const b of this.bots) {
      for (const c of S.allChats(b)) {
        const key = `${b.slug}/${c.id}`, now = S.statusOf(b, c.id), before = this.wasChat[key];
        this.wasChat[key] = now;
        if (busy(before) && !busy(now)) this.turnEnded(b, c, cx);
      }
      const n = this.needs(b), prev = this.was[b.slug];
      this.was[b.slug] = { n };
      if (!prev || n <= prev.n || b.paused || b.notify?.needs === false) continue;
      if (viewOpen() && shared("bots.shown") === b.slug) continue;
      const asked = (this.itemsBy[b.slug] ?? []).filter((i) => i.status === "needs_you" && !i.snoozed).sort((x, y) => y.mtime - x.mtime)[0];
      C.ping(b, asked?.ask ? { title: `${b.name} asked you`, body: `#${asked.n} ${asked.title} · ${asked.ask.question}`, level: "warning", action: { name: `bots.open-${b.slug}` } }
        : { title: `${b.name} needs you`, level: "warning", action: { name: `bots.open-${b.slug}` } });
    }
  }

  // A chat's turn is over: its own edits are its own news, memory is guarded, a usage limit is
  // noticed, the bot's row says what it said, and the owner is told (not for a quiet turn, not for a paused bot).
  turnEnded(b, c, cx) {
    cx.spawn(async (cx) => {
      try { await M.guard(b, c.title, { chat: c.id }); } catch {}
      try { await sawNow(b, c.id); } catch {}
      if (c.room) { // its reply goes to the room, and whoever it mentions is asked next
        const g = G.groupOfChat(this.groups ?? [], c.id)?.g;
        try { if (g && (await G.tick(g, this.bots))) { this.groups = await G.listGroups(); if (!(viewOpen() && shared("bots.room") === g.id) && b.notify?.done !== false) C.ping(b, { title: `${b.name} replied in ${g.name}`, level: "success", action: { name: `bots.groupopen-${g.id}` } }); } } catch {}
        cx.notify();
        return;
      }
      try {
        const items = S.driverOf(b) === "screen" && !S.readerOf(b) ? [] : await S.transcript(b, c.id);
        try { await C.autoTitle(b, c, items); } catch {}
        // What it said after the last thing it was told: nothing means a quiet turn.
        let from = -1;
        for (let i = items.length - 1; i >= 0; i--) if (!["text", "step", "item", "limit", "error", "thinking"].includes(items[i].kind)) { from = i; break; }
        const tail = items.slice(from + 1);
        const limit = tail.find((i) => i.kind === "limit"), said = [...tail].reverse().find((i) => i.kind === "text");
        const limits = shared("bots.limit") ?? {};
        if (limit) setShared("bots.limit", { ...limits, [b.slug]: { chat: c.id, reset: limit.reset, window: limit.window, at: Date.now(), continued: false } });
        else if (limits[b.slug]?.chat === c.id && said) { const { [b.slug]: _gone, ...rest } = limits; setShared("bots.limit", rest); }
        if (said) {
          const text = clip(`${c.id === S.HOME ? "" : `${c.title} · `}${said.text}`, 60);
          const last = shared("bots.last") ?? {};
          if (last[b.slug]?.text !== text) setShared("bots.last", { ...last, [b.slug]: { text, at: said.at || Date.now() } });
          const looking = viewOpen() && shared("bots.shown") === b.slug;
          if (!looking && !b.paused && b.notify?.done !== false && !this.needs(b)) C.ping(b, { title: `${b.name} finished`, body: clip(said.text, 120), level: "success", action: { name: `bots.open-${b.slug}` } });
        }
      } catch {}
      cx.notify();
    });
  }

  // How many things of this bot wait for the owner: its questions, and its agents asking in their terminals.
  needs(b) {
    const asking = S.termsOf(b).filter((t) => t.status === "blocked").length + (shared("bots.ask")?.slug === b.slug ? shared("bots.ask").n : 0);
    return (this.itemsBy[b.slug] ?? []).filter((i) => i.status === "needs_you" && !i.snoozed).length + asking;
  }

  // The bot's picture with its mark, and its second line (side.js).
  avatar(b, t, size, ring) { return face(this, b, t, size, ring); }
  line(b, t) {
    const [text, strong] = lineOf(this, b);
    return div().truncate().text_color(strong ? t.foreground : b.paused ? t.dim : t.muted).child(text);
  }

  // ---- the sidebar section: its state and what its controls do (drawn in side.js) ----

  initSidebar(cx) {
    this.query = InputState.new({ placeholder: "Search bots", value: "" });
    this.query.on("change", (_e, cx) => { this.searchAt = 0; this.fit(cx); cx.notify(); });
    this.query.on("submit", () => { const hit = this.results()[this.searchAt ?? 0]; if (hit) this.openEntry(hit); });
    this.renameInput = InputState.new({ placeholder: "Name", value: "" });
    this.renameInput.on("submit", (_e, cx) => this.commitRename(cx));
    this.renameInput.on("blur", (_e, cx) => this.commitRename(cx));
    this.moreWorkers = {}; // slug -> its finished workers are all listed
  }

  // What a dialog this copy opened was answered with (the panel's copy does the same in `quick`).
  takeAnswer(cx) {
    const a = shared("bots.answer");
    if (a && this.asked && a.id === this.asked.id) { const then = this.asked.then; this.asked = null; setShared("bots.answer", null); then(a.value, cx); }
  }

  // The owner's commands for this section: menus, notifications and keys come back here.
  listen(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const [verb, ...rest] = c.split("-");
        const arg = rest.join("-");
        const [slug, chat] = arg.split("~");
        const b = this.bots.find((x) => x.slug === slug);
        const g = (this.groups ?? []).find((x) => x.id === arg);
        if (c === "new") newBotDialog();
        else if (c === "templates") templatesDialog();
        else if (c === "import") menu([["From a package (.zip)…", "importzip"], ["From a bot folder…", "importfolder"], ["From another app…", "importapp"]]);
        else if (c === "importapp") importDialog();
        else if (c === "importzip" || c === "importfolder") this.importBot(c === "importzip", cx);
        else if (c === "newgroup") groupDialog();
        else if (verb === "sort") setShared("bots.sort", arg);
        else if (c === "hidepaused") setShared("bots.hidePaused", !shared("bots.hidePaused"));
        else if (c === "hidesleeping") setShared("bots.hideSleeping", !shared("bots.hideSleeping"));
        else if (c === "hidesleepingbots") setShared("bots.hideSleepingBots", !shared("bots.hideSleepingBots"));
        else if ((verb === "mute" || verb === "unmute") && b) this.act(cx, () => S.saveMeta(b, { muted: verb === "mute" }));
        else if (verb === "open" && b) openPanel({ slug: b.slug }, b.name);
        else if (verb === "groupopen" && g) openRoom(g.id, g.name);
        else if (verb === "settings" && b) openPanel({ slug: b.slug, side: "settings" }, b.name);
        else if (verb === "rename" && b) this.startRename(b.slug, b.name);
        else if (verb === "fold" && b) this.toggleFold(b.slug, cx);
        else if (c === "closeview") { /* the bot view's own copy leaves */ }
        else if (verb === "hand" && b) handDialog({ bot: b.slug });
        else if (verb === "pause" && b) this.act(cx, () => S.saveMeta(b, { paused: !b.paused }));
        else if (verb === "copy" && b) exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", b.home]).catch(() => {});
        else if ((verb === "read" || verb === "unread") && b) setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [b.slug]: verb === "read" ? Date.now() : 0 });
        else if ((verb === "up" || verb === "down") && b) this.move(b.slug, verb === "up" ? -1 : 1);
        else if (b && verb.startsWith("chat") && C.chatCommand(this, verb, b, chat, cx)) { /* a chat's menu */ }
        else if (verb === "grename" && g) this.startRename(`g:${g.id}`, g.name);
        else if (verb === "gmembers" && g) groupDialog(g.id);
        else if ((verb === "gread" || verb === "gunread") && g) setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [`g:${g.id}`]: verb === "gread" ? Date.now() : 0 });
        else if (verb === "gdelete" && g) {
          this.confirmFor = `g:${g.id}`;
          openOverlay({ mod: "confirm", kind: "dialog", width: 440, height: 168, props: { title: `Delete ${g.name}?`, detail: "Its bots are not deleted.", command: { name: "bots.deleteyes", args: {} } } });
        }
        else if (verb === "delete" && b) {
          this.confirmFor = b.slug;
          openOverlay({ mod: "confirm", kind: "dialog", width: 440, height: 168, props: { title: `Delete ${b.name}?`,
            detail: `Its folder is moved to ${S.removedDir().replace(home(), "~")}, with its soul and memory. Nothing is erased.`, command: { name: "bots.deleteyes", args: {} } } });
        } else if (c === "deleteyes" && this.confirmFor) {
          const key = this.confirmFor;
          this.confirmFor = null;
          const gone = this.bots.find((x) => x.slug === key), group = (this.groups ?? []).find((x) => `g:${x.id}` === key);
          if (gone) this.act(cx, async () => { await G.botLeft(gone, this.bots); await S.removeBot(gone); if (shared("bots.shown") === gone.slug) { setShared("bots.shown", null); if (viewOpen()) closeView(); } });
          else if (group) this.act(cx, async () => { await G.removeGroup(group, this.bots); if (shared("bots.room") === group.id) { setShared("bots.room", null); if (viewOpen()) closeView(); } });
        }
        cx.notify();
      }
    });
  }

  act(cx, work) {
    cx.spawn(async (cx) => {
      try { await work(); this.note = null; } catch (e) { this.note = String(e?.message ?? e); if (this.role === "sidebar") notify({ title: this.note, level: "error" }); }
      await this.reload(cx);
    });
  }

  // Brings in a bot from a package another Herdr made (a zip, or the folder it unpacks to) or from a bot's own folder.
  importBot(zip, cx) {
    cx.spawn(async (cx) => {
      try {
        const from = zip ? await chooseZip() : await pickFolder({ prompt: "Import this bot folder" });
        if (!from) return;
        const slug = await importPackage(from, await S.listBots());
        await this.reload(cx);
        const b = this.bots.find((x) => x.slug === slug);
        notify({ title: `Imported ${b?.name ?? slug}`, body: "Its schedules arrived turned off. Open it to start it.", action: { name: `bots.open-${slug}` } });
      } catch (e) { notify({ title: "Couldn't import the bot", body: String(e?.message ?? e), level: "error" }); }
      cx.notify();
    });
  }

  /** The templates and their skills (templates.json). */
  templates() { return loadTemplates(); }

  openEntry(e) {
    if (e.kind === "bot") openPanel({ slug: e.b.slug }, e.b.name); else openRoom(e.g.id, e.g.name);
  }

  // Bots and groups as the owner arranged or sorted them, without the ones a filter leaves out.
  entries() {
    const last = shared("bots.last") ?? {}, order = shared("bots.order") ?? [], sort = shared("bots.sort") ?? "manual";
    const list = [
      ...this.bots.filter((b) => !(shared("bots.hidePaused") && b.paused) && !(shared("bots.hideSleepingBots") && this.sleeping(b))).map((b) => ({ kind: "bot", key: b.slug, b, name: b.name, at: Math.max(last[b.slug]?.at ?? 0, Date.parse(b.created ?? "") || 0) })),
      ...(this.groups ?? []).map((g) => ({ kind: "group", key: `g:${g.id}`, g, name: g.name, at: Math.max(g.latest?.at ?? 0, g.created ?? 0) })),
    ];
    const needs = (e) => (e.kind === "bot" && this.needs(e.b) ? 1 : 0);
    const place = (e) => order.indexOf(e.key); // one never placed (-1) goes on top
    if (sort === "name") list.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === "recent") list.sort((a, b) => b.at - a.at);
    else if (sort === "activity") list.sort((a, b) => needs(b) - needs(a) || b.at - a.at);
    else list.sort((a, b) => place(a) - place(b) || b.at - a.at);
    return list;
  }

  // What the search finds: names first, then what a bot is for, each with what to show of the match.
  results() {
    const q = this.query.value().trim(), byName = [], byPurpose = [];
    for (const e of this.entries()) {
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
  // A bot's nested lines slide open and shut: they stay drawn for a moment after it folds.
  toggleFold(slug, cx) {
    const all = { ...(shared("bots.unfolded") ?? {}) };
    if (all[slug]) delete all[slug]; else all[slug] = true;
    this.foldedAt = { ...(this.foldedAt ?? {}), [slug]: Date.now() };
    setShared("bots.unfolded", all); this.fit(cx);
    if (cx) cx.timer.after(240, (cx) => cx.notify());
  }
  foldAll(open, cx) {
    const at = Date.now();
    this.foldedAt = Object.fromEntries(this.bots.map((b) => [b.slug, at]));
    setShared("bots.unfolded", open ? Object.fromEntries(this.bots.map((b) => [b.slug, true])) : {}); this.fit(cx);
    if (cx) cx.timer.after(240, (cx) => cx.notify());
  }

  // Renaming in place: Enter or a click elsewhere keeps the name, Esc drops it.
  startRename(key, name) {
    this.renaming = key; this.drag = null;
    this.renameInput.set_value(name); this.renameInput.focus();
    this.renameInput.set_selected_range({ start: 0, end: name.length });
  }
  commitRename(cx) {
    const key = this.renaming, name = this.renameInput.value().trim().slice(0, 64);
    if (!key) return;
    this.renaming = null;
    const b = this.bots.find((x) => x.slug === key), g = (this.groups ?? []).find((x) => `g:${x.id}` === key);
    if (!name) { cx.notify(); return; }
    if (b && name !== b.name) {
      if (this.bots.some((x) => x !== b && x.name.toLowerCase() === name.toLowerCase())) notify({ title: "Another bot already has that name.", level: "warning" });
      else this.act(cx, async () => { await S.saveMeta(b, { name }); await S.brief(b); });
    } else if (g && name !== g.name) this.act(cx, () => G.renameGroup(g, name, this.bots));
    cx.notify();
  }

  // Dragging a row to another place: in the manual order only, and not while searching.
  dragDown(key, e) {
    if ((shared("bots.sort") ?? "manual") !== "manual" || (this.searching && this.query.value().trim()) || this.renaming || !e?.position) return;
    const index = this.entries().findIndex((x) => x.key === key);
    if (index >= 0) this.drag = { key, index, y0: e.position.y, active: false, target: index, at: Date.now() };
  }
  dragMove(e, cx) {
    const d = this.drag;
    if (!d || !e?.position) return;
    const dy = e.position.y - d.y0;
    if (!d.active && Math.abs(dy) < 5) return;
    const list = this.entries(), heights = list.map((x) => ROW + (x.kind === "bot" ? nestedCount(this, x.b) * SUB : 0));
    let target = d.index, acc = 0;
    if (dy > 0) for (let j = d.index + 1; j < list.length; j++) { if (dy > acc + heights[j] / 2) target = j + 1; else break; acc += heights[j]; }
    else for (let j = d.index - 1; j >= 0; j--) { if (-dy > acc + heights[j] / 2) target = j; else break; acc += heights[j]; }
    if (!d.active || target !== d.target) { d.active = true; d.target = target; cx.notify(); }
  }
  dragUp(cx) {
    const d = this.drag;
    this.drag = null;
    if (!d?.active) return;
    this.dragged = Date.now();
    if (d.target !== d.index && d.target !== d.index + 1) this.place(d.key, d.target > d.index ? d.target - 1 : d.target);
    cx.notify();
  }
  dragCancel(cx) { if (this.drag) { this.drag = null; cx.notify(); } }

  // Puts one row at a place in the manual order (the first move writes an order for every row).
  place(key, to) {
    const keys = this.entries().map((x) => x.key).filter((k) => k !== key);
    keys.splice(Math.max(0, Math.min(keys.length, to)), 0, key);
    setShared("bots.order", keys); setShared("bots.sort", "manual");
  }
  move(key, by) {
    const at = this.entries().findIndex((x) => x.key === key);
    if (at >= 0) this.place(key, at + by);
  }

  optionsMenu() {
    const sort = shared("bots.sort") ?? "manual", pick = (key, label, hint) => ({ label, command: `sort-${key}`, check: sort === key, hint });
    menu([{ heading: "Sort by" },
      pick("manual", "Manual", "Drag bots to arrange them. New bots go on top."), pick("activity", "Agent Activity", "Bots that need you, then most recent activity."),
      pick("recent", "Recent"), pick("name", "Name"), "-", { heading: "Filters" },
      { label: "Hide sleeping bots", command: "hidesleepingbots", icon: "moon", check: Boolean(shared("bots.hideSleepingBots")), hint: "Hide bots with nothing running, waiting on you, or unread." },
      { label: "Hide paused bots", command: "hidepaused", icon: "pause", check: Boolean(shared("bots.hidePaused")) },
      { label: "Hide sleeping workers", command: "hidesleeping", icon: "git-branch", check: Boolean(shared("bots.hideSleeping")), hint: "Hide a bot's workers that have nothing running." }]);
  }
  addMenu() {
    menu([{ label: "New bot", command: "new", icon: "plus" }, { label: "New group", command: this.bots.length >= 2 ? "newgroup" : null, icon: "users", reason: "A group needs at least two bots." },
      { label: "Browse templates", command: "templates", icon: "sparkles" }, { label: "Import a bot…", command: "import", icon: "upload" }]);
  }
  // Orca's row menu: Rename, Settings and Pause, Copy Path, Mark Read/Unread, Mute Notifications, then Delete (set apart).
  botMenu(b) {
    const unread = this.unread(b), id = b.slug;
    menu([{ label: "Rename", command: `rename-${id}`, icon: "pencil" }, { label: "Bot settings…", command: `settings-${id}`, icon: "settings" },
      { label: b.paused ? "Resume bot" : "Pause bot", command: `pause-${id}`, icon: b.paused ? "play" : "pause" }, "-",
      { label: "Hand a space to it…", command: `hand-${id}`, icon: "git-branch" }, { label: "Copy Path", command: `copy-${id}`, icon: "copy" },
      { label: unread ? "Mark Read" : "Mark Unread", command: `${unread ? "read" : "unread"}-${id}`, icon: unread ? "bell-off" : "bell" },
      { label: C.muted(b) ? "Unmute Notifications" : "Mute Notifications", command: `${C.muted(b) ? "unmute" : "mute"}-${id}`, icon: C.muted(b) ? "bell-ring" : "bell-minus" },
      { label: "Move up", command: `up-${id}`, icon: "arrow-up" }, { label: "Move down", command: `down-${id}`, icon: "arrow-down" }, "-",
      { label: "Delete bot…", command: `delete-${id}`, danger: true, icon: "trash" }]);
  }
  chatMenu(b, c) { menu(C.chatMenuItems(b, c)); }
  groupMenu(g) {
    const unread = (g.latest?.at ?? 0) > ((shared("bots.seen") ?? {})[`g:${g.id}`] ?? 0);
    menu([{ label: "Rename", command: `grename-${g.id}`, icon: "pencil" }, { label: "Manage members…", command: `gmembers-${g.id}`, icon: "users" },
      { label: unread ? "Mark Read" : "Mark Unread", command: `${unread ? "gread" : "gunread"}-${g.id}`, icon: unread ? "bell-off" : "bell" }, "-",
      { label: "Delete group…", command: `gdelete-${g.id}`, danger: true, icon: "trash" }]);
  }

  // A bot with nothing running, nothing waiting on the owner and nothing unread (Orca's "sleeping").
  sleeping(b) {
    const front = viewOpen() && shared("bots.shown") === b.slug;
    return !["working", "starting", "blocked"].includes(S.overall(b)) && !this.needs(b) && !this.unread(b) && !front && !(this.workersBy[b.slug] ?? []).some(W.workerLive);
  }

  unread(b) {
    const at = (shared("bots.last") ?? {})[b.slug]?.at ?? 0;
    return at > ((shared("bots.seen") ?? {})[b.slug] ?? 0) && !(viewOpen() && shared("bots.shown") === b.slug);
  }

  // The section is as tall as what it shows (side.js `heightOf`); a bot shown from elsewhere flashes in the list.
  // Its height moves there in a few quick steps, so the lists below it slide instead of jumping.
  fit(cx) {
    const block = props()?.block;
    if (!block) return;
    const shown = viewOpen() ? shared("bots.shown") : null;
    if (shown !== this.lastShown) { this.lastShown = shown; if (shown) this.flash = { key: shown, until: Date.now() + 1500 }; }
    const goal = heightOf(this);
    if (goal === this.px) return;
    this.px = goal;
    if (!cx || this.pxNow == null) { this.pxNow = goal; run("layout.resize", { id: block, px: goal }); return; }
    if (this.growing) return; // the steps under way head for the new height
    this.growing = true;
    const step = (cx) => {
      const left = this.px - this.pxNow;
      this.pxNow = Math.abs(left) < 4 ? this.px : this.pxNow + left * 0.6;
      run("layout.resize", { id: block, px: Math.round(this.pxNow) });
      if (this.pxNow === this.px) this.growing = false; else cx.timer.after(16, step);
    };
    step(cx);
  }

  // The bot whose view is in front, if any.
  shown() {
    const pane = panes().find((p) => p.mod === "bots");
    return (viewOpen() && !shared("bots.room")) || (pane && focused()?.tab === pane.tab) ? this.bots.find((b) => b.slug === shared("bots.shown")) ?? null : null;
  }

  // ---- the bot's view: state and what its controls do (drawn in panel.js) ----

  initPanel(cx) {
    this.sel = null; // slug of the shown bot
    this.chat = S.HOME; // the shown chat
    this.side = "home"; // the right panel: home | soul | memory | settings
    this.item = null; // the open item's number
    this.picked = new Set(); // the numbers of the items picked on Home
    this.more = {}; this.held = {}; this.multi = {}; this.seenWas = {}; // more rows per section; answers not sent yet; what was seen before this visit
    this.memTab = "knows"; this.pic = {}; this.room = null; this.roomItems = []; this.roomTurns = [];
    this.thread = ""; this.roomSessions = {}; this.roomPerms = {}; this.roomFiles = []; this.roomOpen = new Set(); this.roomDrafts = {}; this.stopChecks = []; // a group room's own state (see "a group's room")
    this.gFilter = { bots: [], needs: false }; this.gOpen = {}; this.gMore = {};
    this.runs = []; this.results = []; this.history = []; this.topics = []; this.offers = []; this.tools = []; this.inherited = [];
    this.turns = {}; // turn id -> its steps are shown
    this.autos = []; this.records = []; this.workers = []; this.sugg = { looked: null, list: [] }; this.tidy = null;
    this.asks = {}; this.perms = {}; this.firstSeen = {}; // what its agents ask in their terminals, by terminal
    this.prompts = {}; // terminal -> its prompt as prompts.js reads it (approval, question, terminal)
    this.disk = ""; // the shown file as last read or saved
    this.items = []; // the conversation, from the agent's own session
    this.pending = []; // sent, not yet in the session: { text, base, at }
    this.scroll = ScrollHandle.new();
    this.tx = initTranscript(this); // the chat view's own state (transcript.js)
    this.pickN = 0;
    this.agents = ["claude"]; // the agents installed here that a bot can run on
    this.models = {}; // agent -> [[key, label]], asked of the agent when first shown
    this.editor = TextareaState.new({ placeholder: "", value: "" });
    this.editor.set_auto_grow(14, 60);
    this.editor.on("change", (_e, cx) => cx.notify());
    initComposer(this, cx);
    this.chatQuery = InputState.new({ placeholder: "Search chats and workers", value: "" });
    this.chatQuery.on("change", (_e, cx) => C.onQuery(this, cx));
    // The item's comment box. A placeholder is fixed when a state is made, so each variant has its own state and the box swaps between them.
    this.replies = {}; this.reply = this.replyState(IT.placeholderFor(null, ""));
    this.other = InputState.new({ placeholder: "Other…", value: "" }); // the open question's own answer
    this.other.on("submit", (_e, cx) => { const text = this.other.value().trim(); if (text) this.answerLine(text, cx); });
    this.other.on("change", (_e, cx) => cx.notify());
    this.itemFocus = cx.focus_handle(); this.itemScroll = ScrollHandle.new(); // the open item's keys and scrolling
    this.filter = { needs: false, chats: new Set() }; // Home's filter
    this.pendingBy = {}; this.workerNotes = {}; this.lookSteps = []; this.itemsLoaded = {}; this.replyNote = null;
    this.roomMsg = TextareaState.new({ placeholder: "Message the group, @ to mention a bot", value: "" });
    this.roomMsg.set_auto_grow(1, 8);
    this.roomMsg.on("submit", (e, cx) => { if (!e?.shift) this.postRoom(cx); });
    this.roomMsg.on("change", (_e, cx) => cx.notify());
    this.roomMsg.on("paste_other", (_e, cx) => this.pasteRoomImage(cx));
    this.setPage = null; this.selOpen = null; // Settings: the page shown; the open select
    this.editor.on("blur", (_e, cx) => { if (this.side === "soul" && this.dirty && this.theirs == null) this.save(cx); }); // Soul saves as the field loses focus
    this.memAdd = InputState.new({ placeholder: "Remember something new…", value: "" });
    this.memAdd.on("change", (_e, cx) => cx.notify());
    this.memAdd.on("submit", (_e, cx) => { const b = this.bot; if (b) addFactNow(this, b, cx); });
    this.factInput = TextareaState.new({ placeholder: "", value: "" }); // a fact's own editor: two rows, Enter saves
    this.factInput.set_auto_grow(2, 8);
    this.factInput.on("change", (_e, cx) => cx.notify());
    this.factInput.on("submit", (e, cx) => { const b = this.bot; if (b && !e?.shift) saveFactEdit(this, b, cx); });
    this.sName = InputState.new({ placeholder: "Name", value: "" });
    this.sName.on("change", (_e, cx) => { if (this.sName.value().length > NAME_MAX) this.sName.set_value(this.sName.value().slice(0, NAME_MAX)); cx.notify(); });
    this.sName.on("submit", (_e, cx) => { const b = this.bot; if (b) commitSettings(this, b, cx); });
    this.sName.on("blur", (_e, cx) => { const b = this.bot; if (b && this.side === "settings") commitSettings(this, b, cx); });
    this.sFocus = InputState.new({ placeholder: "PRs waiting on me, questions in #eng, issues due this week", value: "" });
    this.sFocus.on("change", (_e, cx) => cx.notify());
    this.sFocus.on("submit", (_e, cx) => { const b = this.bot; if (b) commitSettings(this, b, cx); });
    this.sFocus.on("blur", (_e, cx) => { const b = this.bot; if (b && this.side === "settings") commitSettings(this, b, cx); });
    if (checking()) return;
    this.pic = pickerState(cx);
    cx.spawn(async (cx) => {
      try {
        const known = await knownAgents();
        S.registerAgents(known);
        const found = known.filter((a) => a.installed).map((a) => a.key);
        if (found.length) this.agents = found;
      } catch {}
      cx.notify();
    });
    this.anim = this.inView ? 0 : 1; // 1 once the view has come in (a tab is always in)
    this.swapped = 1; // 1 once the right panel's content has come in
    cx.timer.every(100, (cx) => this.quick(cx));
    cx.timer.every(1500, (cx) => this.slow(cx));
    // Keys ("bots.new") and the answers of the confirm dialogs this copy opened.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "pick") { this.quick(cx); continue; }
        if (autoCommand(this, c, cx)) continue; // a pick of an automation's menu
        if (c === "closeview") { this.leave(cx); continue; }
        if (c === "new" && !this.leadsElsewhere()) newBotDialog();
        const target = this.bots.find((x) => x.slug === this.confirmFor);
        if (c === "newchatyes" && target) this.freshChat(target, cx);
        if (c === "deleteyes" && target) this.remove(target, cx);
        if (c === "stalecancel" && target) this.cancelStale(target, cx);
        if (c === "switchyes" && target && this.switchTo) { this.configure(target, { agent: this.switchTo }, cx); this.switchTo = null; }
        if (["newchatyes", "deleteyes", "stalecancel", "switchyes"].includes(c)) this.confirmFor = null;
        // What a menu on items chose, for the items it was opened on.
        const mb = this.bots.find((x) => x.slug === this.menuItems?.slug);
        const picked = mb ? (this.itemsBy[mb.slug] ?? []).filter((i) => this.menuItems.ns.includes(i.n)) : [];
        if (c.startsWith("move-") && picked.length) this.moveItems(mb, picked, c.slice(5), cx);
        else if (c.startsWith("snz-") && picked.length) { const at = snoozePresets(new Date(), true).find((x) => x.key === c.slice(4))?.at; if (at) { this.clearPicks(); this.act(cx, () => S.snoozeItem(mb, picked, at)); } }
        else if (c === "snzpick" && picked.length) { const id = `a${Date.now()}`; this.asked = { id, then: (at, cx) => { this.clearPicks(); this.act(cx, () => S.snoozeItem(mb, picked, at)); } }; snoozeDialog(id, picked.length === 1 ? picked[0].title : `${picked.length} items`); }
        else if (c === "unsnooze" && picked.length) { this.clearPicks(); this.act(cx, () => S.snoozeItem(mb, picked.filter((i) => i.snoozed), null)); }
        // Its group's reply mode, from the Replies menu.
        if (c.startsWith("reply-") && this.group) { const key = c.slice(6); this.act(cx, () => G.setReply(this.group, key === "all" ? { kind: "all" } : key === "mentions" ? { kind: "mentions" } : { kind: "bot", bot: key })); }
        if (this.roomCommand(c, cx)) { cx.notify(); continue; }
        if (chatxCommand(this, c, cx)) { cx.notify(); continue; } // the chat's own menu, quotes and dialogs (chatx.js)
        // Where no sidebar section is shown, the header menu's commands come here.
        if (!this.leadsElsewhere()) {
          const [verb, ...rest] = c.split("-"), hb = this.bots.find((x) => x.slug === rest.join("-"));
          if (verb === "open" && hb) openPanel({ slug: hb.slug }, hb.name); // the palette's "Open {bot}", a notification's action
          else if (verb === "pause" && hb) this.act(cx, () => S.saveMeta(hb, { paused: !hb.paused }));
          else if (verb === "copy" && hb) exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", hb.home]).catch(() => {});
          else if (verb === "hand" && hb) handDialog({ bot: hb.slug });
          else if ((verb === "mute" || verb === "unmute") && hb) this.act(cx, () => S.saveMeta(hb, { muted: verb === "mute" }));
          else if (verb.startsWith("chat")) { const [slug, chat] = rest.join("-").split("~"), cb = this.bots.find((x) => x.slug === slug); if (cb) C.chatCommand(this, verb, cb, chat, cx); }
        }
        // The + menu of the chat strip: a new Home Chat, a side chat, Session History.
        if (c.startsWith("plus-") && this.plusFor) {
          const pb = this.bots.find((x) => x.slug === this.plusFor);
          this.plusFor = null;
          if (pb && c === "plus-newhome") this.newHome(pb, cx);
          else if (pb && c === "plus-newchat") { this.narrowPanel = false; this.addChat(pb, cx); }
          else if (pb && c === "plus-history") historyDialog(pb.slug);
        }
        cx.notify();
      }
    });
  }

  leadsElsewhere() { return shared("bots.sidebar") === shared("layout"); }

  // Four times a second: picks from the sidebar, and stepping aside when the person goes elsewhere.
  quick(cx) {
    if (this.forkReq) { const r = this.forkReq; this.forkReq = null; C.forkNow(this, r.b, r.chatId, r.atUuid, cx); }
    const justOpened = this.inView && !this.wasOpen;
    if (this.inView) {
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
    }
    // What a dialog this copy opened was answered with.
    const a = shared("bots.answer");
    if (a && this.asked && a.id === this.asked.id) { const then = this.asked.then; this.asked = null; setShared("bots.answer", null); then(a.value, cx); }
    toolsChanged(this, cx, shared("bots.tools"));
    const pick = shared("bots.pick");
    if (!pick || pick.n === this.pickN) return;
    const fresh = Date.now() - pick.n < 15000;
    this.pickN = pick.n;
    // Where the layout has a bot view, that copy answers picks, not a tab's.
    if (!fresh || !(this.inView || !hasView())) return;
    // The same bot, already in view: only what its panel shows changes. Else the view comes in afresh.
    const same = !justOpened && this.anim === 1 && !pick.room && !this.room && pick.slug === this.sel;
    if (pick.room) this.openGroup(pick.room, cx, pick.thread);
    else if (pick.slug) this.pick(pick.slug, cx, pick.chat, pick.side, pick);
    if (same) this.swap(cx); else this.enter(cx);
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

  // The terminals whose questions the shown bot's view answers: the shown chat's, and its workers'.
  askers(b) {
    const t = S.term(b, this.chat);
    return [...(t ? [t] : []), ...S.termsOf(b).filter((x) => x.labels?.worker || x.labels?.run)];
  }

  // Every second and a half: what the shown bot's agents ask in their terminals, and its conversation.
  slow(cx) {
    tickFirst(this, cx);
    if (this.room) { this.slowRoom(cx); return; }
    const b = this.bot;
    if (!b || this.loading) return;
    if (this.shown() === b) C.keepSeen(this, b); // what the chat in front gets is seen
    if (this.side === "chats") C.refresh(this, cx);
    // The runs of its automations are not watched: Home's rows say what they do now.
    if (this.role === "panel" && Date.now() - (this.autosAt ?? 0) > 3000) { this.autosAt = Date.now(); this.reloadAutos(b, cx); }
    this.workerTick(b, cx);
    const st = S.statusOf(b, this.chat);
    const live = new Set();
    for (const t of this.askers(b)) {
      const s = S.statusAt(t), a = t.address;
      live.add(a);
      if (s !== "starting") { delete this.firstSeen[a]; if (this.asks[a]) { delete this.asks[a]; cx.notify(); } }
      if (s !== "blocked" && (this.perms[a] || this.prompts[a])) { delete this.perms[a]; delete this.prompts[a]; cx.notify(); }
      if (s !== "starting" && s !== "blocked") continue;
      // Any agent's prompt is read off its screen; only Claude Code's first-run question is known before it starts.
      if (this.reading || (s === "starting" && S.driverOf(b) !== "claude")) continue;
      this.firstSeen[a] ??= Date.now();
      if (s === "starting" && Date.now() - this.firstSeen[a] < 1200) continue;
      this.reading = true;
      const since = this.firstSeen[a];
      cx.spawn(async (cx) => {
        try {
          const screen = await S.screenAt(a);
          if (s === "blocked") {
            const asked = S.promptOf(screen), parsed = parsePrompt(screen, S.agentOf(b));
            if (asked !== this.perms[a] || JSON.stringify(parsed) !== JSON.stringify(this.prompts[a] ?? null)) { this.perms[a] = asked; this.prompts[a] = parsed; cx.notify(); }
          }
          else {
            // An agent that stays "starting" is asking something before it begins:
            // "trust": Claude Code's first-run question; "other": anything else.
            const ask = S.asksTrust(screen) ? "trust" : Date.now() - since > 6000 ? "other" : null;
            if (ask !== (this.asks[a] ?? null)) { if (ask) this.asks[a] = ask; else delete this.asks[a]; this.toBottom = true; cx.notify(); }
          }
        } catch {}
        this.reading = false;
      });
    }
    for (const a of Object.keys(this.asks)) if (!live.has(a)) delete this.asks[a];
    for (const a of Object.keys(this.perms)) if (!live.has(a)) delete this.perms[a];
    for (const a of Object.keys(this.prompts)) if (!live.has(a)) delete this.prompts[a];
    const n = Object.keys(this.asks).length, was = shared("bots.ask");
    // Only the shown bot's terminals are read, so a mark left for another bot can't be kept current: it goes.
    if (n && (was?.slug !== b.slug || was?.n !== n)) setShared("bots.ask", { slug: b.slug, n });
    else if (!n && was) setShared("bots.ask", null);
    // A message whose agent ended without taking it (it was closed, or it failed to start) is handed back.
    if (this.pending.length && st === null) {
      this.goneAt ??= Date.now();
      if (Date.now() - this.goneAt > 4000) {
        this.msg.set_value(this.pending.map((p) => p.text).join("\n"));
        this.pending = []; this.goneAt = null;
        this.note = `${S.agentName(S.agentOf(b))} stopped before it answered. Your message is back in the box.`;
        cx.notify();
      }
    } else this.goneAt = null;
    tickComposer(this, b, cx);
    if (st === "working" || st === "starting" || st === "blocked" || this.pending.length || st !== this.lastSt) this.loadChat(cx);
  }

  // A room is looked at more often than the upkeep tick comes: a turn that ended shows at once, a member's session
  // is read while it works, what a blocked member asks is read for the dock, and a Stop is checked a few seconds after.
  slowRoom(cx) {
    const g = this.group;
    if (!g || this.roomBusy) return;
    this.roomBusy = true;
    cx.spawn(async (cx) => {
      try {
        await G.tick(g, this.bots);
        await this.loadRoom();
        await this.readRoomSessions();
        this.checkStops();
      } catch {}
      this.roomBusy = false;
      cx.notify();
    });
  }

  // Every second and a half, with the shown bot: a worker's time and latest line, and the steps of a look that runs.
  workerTick(b, cx) {
    const live = (this.workers ?? []).filter(W.workerLive), now = Date.now();
    if (live.length) {
      if (!this.noting && now - (this.notedAt ?? 0) > 5000) {
        this.noting = true; this.notedAt = now;
        cx.spawn(async (cx) => {
          for (const w of live) { try { const n = await IT.workerNote(w); if (n) this.workerNotes[w.n] = n; } catch {} }
          this.noting = false; cx.notify();
        });
      } else cx.notify();
    }
    if (this.running?.[b.slug] === "look") {
      this.lookSince ??= now;
      if (!this.stepping && now - (this.steppedAt ?? 0) > 3000) {
        this.stepping = true; this.steppedAt = now;
        cx.spawn(async (cx) => { try { this.lookSteps = await IT.lookSteps(b, this.lookSince); } catch {} this.stepping = false; cx.notify(); });
      }
    } else { this.lookSince = null; if (this.lookSteps?.length) { this.lookSteps = []; cx.notify(); } }
  }

  get bot() { return this.bots.find((b) => b.slug === this.sel) ?? null; }
  get dirty() { return (this.side === "soul" || this.side === "memory") && this.editor.value() !== this.disk; }
  get openItem() { const b = this.bot; return b && this.item != null ? (this.itemsBy[b.slug] ?? []).find((i) => i.n === this.item) ?? null : null; }

  // Its automations and their runs, again (they are not watched).
  reloadAutos(b, cx) {
    cx.spawn(async (cx) => {
      try { const autos = await R.listAutomations(b), records = await R.runRecords(b); if (b.slug === this.sel) { this.autos = autos; this.records = records; cx.notify(); } } catch {}
    });
  }

  async reloadPanel(cx) {
    if (!this.bot) this.sel = (this.bots.find((b) => b.slug === shared("bots.shown")) ?? this.bots[0])?.slug ?? null;
    const b = this.bot;
    if (b) {
      if (!S.chatsOf(b).some((c) => c.id === this.chat)) this.selectChat(S.HOME, cx); // a no-op when Home is shown
      try { this.autos = await R.listAutomations(b); } catch { this.autos = []; }
      try { this.runs = await R.runHistory(b); this.results = await R.results(b); } catch { this.runs = []; this.results = []; }
      try { this.records = await R.runRecords(b); } catch { this.records = []; }
      try { this.history = await M.history(b); this.topics = await M.topicFiles(b); } catch { this.history = []; this.topics = []; }
      try { this.offers = await W.offers(b); } catch { this.offers = []; }
      try { this.tools = await S.listTools(b); await readSkills(this, b); } catch { this.tools = []; }
      try { this.workers = await W.listWorkers(b); } catch { this.workers = []; }
      try { this.sugg = await W.suggestions(b); } catch {}
      try { this.tidy = await W.tidyState(b); } catch {}
      try { for (const [n, h] of Object.entries(await IT.readHeld(b))) this.held[`${b.slug}#${n}`] ??= h; } catch {}
      this.syncReply();
    }
    if (this.room) { await this.loadRoom(); await this.loadRoomMeta(); }
    await this.show(false);
    if (!this.loading) this.loadChat(cx);
  }

  // Loads the shown file into the editor. An edit in progress is kept unless `force`.
  async show(force) {
    const b = this.bot;
    if (!b || !FILES[this.side]) return;
    const key = `${b.slug}/${this.side}`;
    const text = (await readTextFile(`${b.home}/${FILES[this.side]}`)) ?? "";
    // An edit in progress stays; what changed underneath it is offered beside it.
    if (!force && key === this.shown && this.dirty) { this.theirs = text !== this.disk ? text : null; return; }
    this.shown = key; this.theirs = null;
    this.disk = text;
    this.editor.set_value(text);
    if (this.side === "soul") soulLoaded(this, text);
  }

  pick(slug, cx, chat, side, more = {}) {
    const was = draftKey(this);
    const same = slug === this.sel && !this.room;
    this.room = null; this.group = null;
    if (shared("bots.room")) setShared("bots.room", null);
    // Items changed since the owner last looked at this bot's Home are marked for this visit.
    if (!same) { const seen = shared("bots.itemsSeen") ?? {}; this.seenWas[slug] = seen[slug] ?? Date.now(); setShared("bots.itemsSeen", { ...seen, [slug]: Date.now() }); this.picked = new Set(); this.more = {}; }
    if (more.item != null) { this.item = more.item; this.side = "home"; }
    if (more.memory) this.memTab = more.memory;
    const next = chat ?? (same ? this.chat : S.HOME);
    const moved = !same || next !== this.chat;
    if (this.sel && moved) C.markSeen(this.sel, this.chat); // what the chat just left said is not news
    C.showing(slug, next); C.markSeen(slug, next);
    this.sel = slug; this.chat = next; this.note = null; this.said = null; this.menu = null; this.more = false;
    swapDraft(this, was, cx);
    if (more.draft) setBox(this, String(more.draft), cx); // after the swap: it goes to the chat now shown
    if (moved) { this.items = []; this.pending = []; this.lastSt = undefined; this.turns = {}; resetTranscript(this); }
    if (!same) { this.item = null; this.side = "home"; this.asks = {}; this.perms = {}; this.prompts = {}; this.firstSeen = {}; }
    if (side) { this.side = side; if (more.item == null) this.item = null; }
    if (shared("bots.shown") !== slug) setShared("bots.shown", slug);
    setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [slug]: Date.now() });
    this.toBottom = true;
    cx.spawn(async (cx) => {
      // One made a moment ago, or a chat another copy has just made (a fork).
      if (!this.bot || (chat && !S.chatsOf(this.bot).some((c) => c.id === chat))) { try { this.bots = await S.listBots(); } catch {} }
      const b = this.bot;
      if (!b) return;
      this.sName.set_value(b.name); this.sFocus.set_value(b.look?.focus ?? "");
      await this.reloadPanel(cx);
      // A bot nobody has talked to yet is started: it greets and asks for its first job.
      if (b.first && !S.term(b)) {
        try {
          const tp = b.template ? (await loadTemplates()).templates.find((x) => x.id === b.template) : null;
          await S.send(b, firstMessage(b, tp));
          // Kept as `kickWas`, so Try again can send the same first message again.
          if (b.kick) await S.saveMeta(b, { kick: null, kickWas: b.kick });
          this.firstAt = { ...(this.firstAt ?? {}), [b.slug]: Date.now() };
        } catch (e) { this.note = `Couldn't start ${b.name}: ${e?.message ?? e}`; }
      }
      this.loadChat(cx);
      cx.notify();
    });
    this.loadChat(cx);
    this.msg.focus();
    cx.notify();
  }

  selectChat(id, cx) {
    if (id === this.chat) return;
    const was = draftKey(this);
    if (this.sel) { C.markSeen(this.sel, this.chat); C.showing(this.sel, id); C.markSeen(this.sel, id); }
    this.chat = id; this.items = []; this.pending = []; this.lastSt = undefined; this.turns = {}; this.note = null; this.toBottom = true;
    swapDraft(this, was, cx);
    resetTranscript(this);
    this.loadChat(cx);
    this.msg.focus();
    cx.notify();
  }

  addChat(b, cx) {
    cx.spawn(async (cx) => {
      try { const id = await S.addChat(b, "New chat", { agent: S.agentOf(b) }); this.selectChat(id, cx); C.refresh(this, cx, true); }
      catch (e) { this.note = String(e?.message ?? e); }
      cx.notify();
    });
  }

  // A chat closed from its tab goes to Session History (Delete chat, in its menu, removes it for good).
  closeChat(b, id, cx) {
    cx.spawn(async (cx) => {
      try { await S.closeChat(b, id); if (this.chat === id) this.selectChat(S.HOME, cx); C.refresh(this, cx, true); }
      catch (e) { this.note = String(e?.message ?? e); }
      cx.notify();
    });
  }

  // Forks a chat into "Fork of {title}" and shows it; with `atUuid`, only up to that transcript entry (the contract
  // for the transcript's "Fork from this response"). Without a `cx` it is done on the view's next tick.
  forkChat(b, chatId, atUuid, cx) {
    if (cx) C.forkNow(this, b, chatId, atUuid, cx); else this.forkReq = { b, chatId, atUuid };
  }
  // A new Home Chat: the Home Chat's conversation stays in the list as a past chat. Asks first, as the Start over button does.
  newHome(b, cx) {
    this.selectChat(S.HOME, cx);
    if (shared("bots.askNewChat") !== false) this.confirm(b, "Start a new Home Chat?", `${b.name} keeps its soul and memory. This conversation stays in the list as a chat of its own. (Its settings can turn this question off.)`, "newchatyes");
    else this.freshChat(b, cx);
  }
  // The + of the chat strip: a new Home Chat, a side chat with the bot's agent, Session History.
  plusMenu(b) {
    this.plusFor = b.slug;
    menu([{ label: "New Home Chat", command: "plus-newhome", icon: "square-pen", hint: "starts fresh" }, "-", { heading: `Side chats with ${b.name}` },
      { label: `New ${S.agentName(S.agentOf(b))} Chat`, command: "plus-newchat", icon: "message-square", hint: `New chat with ${b.name} · ${S.agentName(S.agentOf(b))}` },
      ...(S.closedChatsOf(b).length ? ["-", { label: "Session History…", command: "plus-history", icon: "history" }] : [])]);
  }
  toggleChatFold(b, id, cx) {
    const all = { ...(shared("bots.chatFolds") ?? {}) }, key = `${b.slug}/${id}`;
    if (all[key]) delete all[key]; else all[key] = true;
    this.foldedAt = { ...(this.foldedAt ?? {}), [b.slug]: Date.now() };
    setShared("bots.chatFolds", all); if (cx) this.fit(cx);
  }
  // Settings pages: the one shown, with what it needs read first. What was typed is saved on the way.
  openPage(page, cx) {
    const b = this.bot;
    if (b) commitSettings(this, b, cx);
    this.setPage = page; this.selOpen = null; this.note = null; this.said = null; this.copied = null;
    if (b && page === "agent") this.loadModels(b, cx);
    if (b && page === "tools") loadTools(this, b, cx);
    if (b && page === "skills") { this.sk && (this.sk.pop = false); loadSkills(this, b, cx); }
    cx.notify();
  }
  loadModels(b, cx) {
    const agent = S.agentOf(b);
    if (this.models[agent]) return;
    cx.spawn(async (cx) => {
      try { this.models[agent] = await S.modelsOf(agent); }
      catch (e) { this.note = `Couldn't list ${S.agentName(agent)}'s models: ${e?.message ?? e}`; }
      cx.notify();
    });
  }

  tab(side, cx) {
    // SOUL.md changed on disk under an unsaved edit: the owner picks which to keep before leaving.
    if (this.side === "soul" && side !== "soul" && this.dirty && this.theirs != null) { this.soulLeave = { then: (cx) => { this.theirs = null; this.tab(side, cx); } }; cx.notify(); return; }
    const had = this.bot;
    // Leaving Soul, Memory or Settings saves what was typed there.
    if (had && side !== this.side) {
      if (this.dirty && this.theirs == null) this.save(cx);
      if (this.side === "memory") saveMemoryDrafts(this, had, cx);
      if (this.side === "settings") commitSettings(this, had, cx);
    }
    if (side === "settings" && this.side !== "settings") this.setPage = null;
    if (side !== this.side || this.item != null) this.swap(cx);
    this.side = side; this.item = null; this.note = null; this.said = null; this.more = false;
    const b = this.bot;
    if (side === "chats") C.refresh(this, cx, true);
    if (side === "settings" && b) { this.sName.set_value(b.name); this.sFocus.set_value(b.look?.focus ?? ""); }
    cx.spawn(async (cx) => { await this.show(true); cx.notify(); });
    cx.notify();
  }

  loadChat(cx) {
    const b = this.bot;
    if (!b) return;
    const chat = this.chat;
    const key = `${b.slug}/${chat}/${S.chatsOf(b).find((c) => c.id === chat)?.session}`;
    const depth = this.tx?.depth ?? 0;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const items = await S.transcript(b, chat, chatOpts(this, b));
        const extras = await readExtras(b);
        const now = this.bot;
        if (!now || `${now.slug}/${this.chat}/${S.chatsOf(now).find((c) => c.id === this.chat)?.session}` !== key) return;
        if (depth !== (this.tx?.depth ?? 0)) return; // "Load earlier" asked for more while this was read: its shorter list must not land last
        const users = items.filter((i) => i.kind === "user");
        this.pending = this.pending.filter((p) => !users.slice(p.base).some((u) => u.text === p.text));
        const tail = (list) => `${list[list.length - 1]?.id}/${list[list.length - 1]?.text?.length ?? 0}`;
        this.tx.extras = extras;
        if (items.length !== this.items.length || tail(items) !== tail(this.items)) {
          // Follows the end only when the owner is there (transcript.js); earlier messages keep the reading position.
          afterLoad(this, this.items, items, cx);
          this.tx.lines = await S.transcriptLines(b, chat);
          if (chat === S.HOME) {
            const said = [...items].reverse().find((i) => i.kind === "text");
            const last = shared("bots.last") ?? {};
            const text = said ? clip(said.text, 60) : "";
            if (text && last[b.slug]?.text !== text) setShared("bots.last", { ...last, [b.slug]: { text, at: said.at || Date.now() } });
            setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [b.slug]: Date.now() });
          }
        } else if (this.tx.paging) this.tx.paging = false; // "Load earlier" found nothing more to show: the start is reached (the button hides once the file is all read)
        this.items = items;
        this.loadedKey = key;
        this.lastSt = S.statusOf(b, chat);
      } catch (e) { this.note = String(e?.message ?? e); }
      finally { this.loading = false; cx.notify(); }
    });
  }

  // The message box's Send path (composer.js): sends, queues or steers.
  sendMsg(cx, alternate) { submit(this, cx, alternate); }

  // ---- the open item: its comment box, its questions, its keys ----

  replyState(placeholder) {
    const state = TextareaState.new({ placeholder, value: "" });
    state.set_auto_grow(1, 6);
    state.on("submit", (e, cx) => { if (!e?.shift) this.submitReply(cx); });
    state.on("change", (_e, cx) => { const b = this.bot; if (b && state === this.reply) P.changed(this, b, cx); cx.notify(); });
    state.on("paste_other", (_e, cx) => { const b = this.bot; if (b) P.pasteImage(this, b, cx); });
    this.replies[placeholder] = state;
    return state;
  }
  // The box says what it is for: Orca's three placeholders. Its content and focus move to the state with the right one.
  syncReply() {
    const b = this.bot, item = this.openItem;
    if (!b) return;
    const L = item ? itemLine(this, b, item) : null, ask = L && L.shown != null ? item.asks[L.shown] : null;
    const want = IT.placeholderFor(ask, b.name);
    if (this.reply === this.replies[want]) return;
    const had = this.reply.content(), focused = this.reply.is_focused?.() ?? false;
    const state = this.replies[want] ?? this.replyState(want);
    state.set_value(had);
    this.reply.set_value("");
    this.reply = state; this.replyWas = had.text;
    if (focused) state.focus();
  }
  saveHeld(b, n) { IT.writeHeld(b, n, this.held[`${b.slug}#${n}`]).catch(() => {}); }

  // The shown question answered: one question goes out at once; with several, the answer is held until the last or "Send".
  answerLine(text, cx) {
    const b = this.bot, item = this.openItem;
    if (!b || !item || !text) return;
    const L = itemLine(this, b, item), q = item.asks[L.shown];
    if (!q) { this.reply.set_value(text); this.submitReply(cx); return; }
    this.held[L.key] = { ...L.held, [q.question]: text };
    L.qs.reopened = null; L.qs.failed = null; this.other.set_value(""); this.hideAsk = false;
    this.saveHeld(b, item.n);
    if (item.asks.every((a) => a.question in this.held[L.key])) this.sendAnswers(b, item, cx);
    else { this.syncReply(); cx.notify(); }
  }
  reopenLine(item, n, cx) { const b = this.bot; if (!b) return; itemLine(this, b, item).qs.reopened = n; this.syncReply(); cx.notify(); }
  unhold(key, question) { const held = { ...(this.held[key] ?? {}) }; delete held[question]; this.held[key] = held; const b = this.bot, n = Number(key.split("#").pop()); if (b) this.saveHeld(b, n); }
  sendAnswers(b, item, cx) {
    const L = itemLine(this, b, item);
    const answers = item.asks.filter((q) => q.question in L.held).map((q) => ({ question: q.question, answer: L.held[q.question] }));
    if (!answers.length) { if (this.reply.value().trim()) this.submitReply(cx); return; }
    L.qs.sending = true; L.qs.failed = null; this.toBottom = true; this.itemBottom = true;
    cx.spawn(async (cx) => {
      try { await S.answerItem(b, item, answers); delete this.held[L.key]; this.saveHeld(b, item.n); L.qs.reopened = null; }
      catch (e) { L.qs.failed = String(e?.message ?? e).slice(0, 160); }
      L.qs.sending = false;
      await this.reload(cx);
      this.syncReply(); cx.notify();
    });
    cx.notify();
  }
  // The comment box's send: an answer to the shown question (text alone), else a comment.
  submitReply(cx) {
    const b = this.bot, item = this.openItem;
    if (!b || !item) return;
    const text = P.textOf(this.reply).trim(), images = P.tokensOf(this.reply, "img").map((x) => x.token.id.slice(4)), files = P.tokensOf(this.reply, "file").map((x) => x.token.id.slice(5));
    if (!text) return;
    const L = itemLine(this, b, item), ask = L.shown != null ? item.asks[L.shown] : null;
    if (ask && !images.length && !files.length) { this.reply.set_value(""); this.answerLine(text, cx); return; }
    this.comment(b, item, text, cx, { images, files, skills: P.skillsIn(this.reply), reply_to: ask?.question });
  }
  // A comment goes out as a card that says "Sending…"; if it fails the card stays with Retry and Discard.
  comment(b, item, text, cx, extra = {}) {
    const key = `${b.slug}#${item.n}`, p = { id: `${Date.now()}`, text, at: Date.now(), state: "sending", extra };
    this.pendingBy[key] = [...(this.pendingBy[key] ?? []), p];
    this.reply.set_value(""); this.replyNote = null; this.toBottom = true; this.itemBottom = true;
    this.deliver(b, item, key, p, cx);
    cx.notify();
  }
  deliver(b, item, key, p, cx) {
    p.state = "sending"; p.error = null;
    cx.spawn(async (cx) => {
      try { await S.commentItem(b, item, p.text, p.extra); this.pendingBy[key] = (this.pendingBy[key] ?? []).filter((x) => x !== p); await this.reload(cx); }
      catch (e) { p.state = "failed"; p.error = String(e?.message ?? e).slice(0, 160); }
      cx.notify();
    });
  }
  retryComment(b, item, p, cx) { this.deliver(b, item, `${b.slug}#${item.n}`, p, cx); cx.notify(); }
  discardComment(key, p, cx) { this.pendingBy[key] = (this.pendingBy[key] ?? []).filter((x) => x !== p); cx.notify(); }
  goToQuestion(item, question, cx) { const b = this.bot; if (b) { const i = item.asks.findIndex((a) => a.question === question); if (i >= 0) itemLine(this, b, item).qs.reopened = i; } this.itemBottom = true; cx.notify(); }

  // The open item's keys: Alt+Cmd/Ctrl+Up/Down to the previous or next item, Alt+Left back; with its question open and the keyboard on the pane,
  // 1 to n pick an answer (Shift or Alt to edit it in the box instead) and Enter takes the suggested one.
  itemKey(e, cx, item, list, at, L, ask) {
    const k = e.keystroke ?? "";
    if (P.pickerKey(this, this.bot, e, cx)) return;
    if (k === "alt-cmd-up" || k === "alt-cmd-down") { cx.stop_propagation(); this.openTheItem(list[(at + (k.endsWith("up") ? -1 : 1) + list.length) % list.length].n, cx); return; }
    if (k === "alt-left") { cx.stop_propagation(); this.closeItem(cx); return; }
    if (!ask || !this.itemFocus.is_focused()) return;
    const replies = IT.repliesOf(ask), edit = e.modifiers?.shift || e.modifiers?.alt;
    const key = e.key === "enter" ? "enter" : /^[1-9]$/.test(e.key) ? Number(e.key) : null;
    if (key == null || e.modifiers?.platform || e.modifiers?.control) return;
    cx.stop_propagation();
    const r = key === "enter" ? replies.find((x) => x.recommended) ?? replies[0] : replies[key - 1];
    if (key !== "enter" && key === replies.length + 1) { this.other.focus(); cx.notify(); return; }
    if (!r) return;
    if (edit) { this.reply.set_value(r.label); this.reply.focus(); cx.notify(); }
    else if (ask.multi) { const set = new Set(L.qs.checks[L.shown] ?? []); if (set.has(r.label)) set.delete(r.label); else set.add(r.label); L.qs.checks[L.shown] = set; cx.notify(); }
    else this.answerLine(r.label, cx);
  }

  // ---- Home: folds, what is new, picking several items, and moving them ----

  foldOf(b, key) { const f = (shared("bots.folds") ?? {})[b.slug] ?? {}; return key in f ? Boolean(f[key]) : Boolean(FOLDED[key]); }
  setFold(b, key, folded, cx) {
    const all = shared("bots.folds") ?? {};
    this.movedAt = { ...(this.movedAt ?? {}), [key]: Date.now() };
    setShared("bots.folds", { ...all, [b.slug]: { ...(all[b.slug] ?? {}), [key]: folded } });
    if (cx) cx.timer.after(200, (cx) => cx.notify());
  }
  // An item someone other than the owner changed since the owner last opened this bot.
  unseen(b, i) {
    if (!Array.isArray(i.activity)) return false; // a worker, not an item
    const last = i.activity[i.activity.length - 1];
    return i.mtime > (this.seenWas[b.slug] ?? Infinity) && last?.by !== "owner" && i.status !== "done" && i.status !== "canceled";
  }
  openTheItem(n, cx) { if (n !== this.item) this.swap(cx); this.item = n; this.hideAsk = false; this.note = null; this.replyNote = null; this.viewer = null; this.pk = null; this.reply.set_value(""); this.other.set_value(""); this.syncReply(); this.itemFocus.focus(); cx.notify(); }
  closeItem(cx) { this.swap(cx); this.item = null; cx.notify(); }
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
  clearPicks() { this.picked = new Set(); this.lastPick = null; }
  // The menu on one or several items: where to move them ("move"), when to bring them back ("snooze"), or both ("more").
  itemMenu(b, items, kind) {
    if (!items.length) return;
    this.menuItems = { slug: b.slug, ns: items.map((i) => i.n) };
    const open = items.some((i) => i.status !== "done" && i.status !== "canceled");
    const snooze = open ? [...snoozePresets(new Date()).map((x) => [`${kind === "snooze" ? "" : "Snooze: "}${x.label} · ${whenLabel(x.at)}`, `snz-${x.key}`]), [kind === "snooze" ? "Pick a time…" : "Snooze: pick a time…", "snzpick"],
      ...(items.some((i) => i.snoozed) ? [["Unsnooze", "unsnooze"]] : [])] : [];
    if (kind === "snooze") menu(snooze);
    else if (kind === "more") menu([["Done", "move-done"], ...snooze, ["Cancel…", "move-canceled", true]]);
    else menu([[items.length === 1 ? "Move to" : `Move ${items.length} items to`, null],
      ...["planned", "working", "waiting", "needs_you", "done", "canceled"].map((st) => [`${items.length === 1 && items[0].status === st ? "✓ " : "   "}${S.STATUS_NAMES[st]}${st === "waiting" || st === "canceled" ? "…" : ""}`, `move-${st}`]), ...snooze]);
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
  ask(spec, then) {
    const id = `a${Date.now()}`;
    this.asked = { id, then };
    askDialog({ ...spec, id });
  }
  tell(text, cx) { this.said = text; notify({ title: text }); cx.notify(); }
  headMenu(b) { menu([[b.paused ? "Resume bot" : "Pause bot", `pause-${b.slug}`], ["Copy path", `copy-${b.slug}`], ["Hand a space to it…", `hand-${b.slug}`]]); }
  // Another agent starts new conversations, so the owner is asked first.
  switchAgent(b, key, cx) {
    if (key === S.agentOf(b)) return;
    this.switchTo = key;
    this.confirm(b, `Switch ${b.name} to ${S.agentName(key)}?`, "Kept: its soul, memory, items, automations and tools. Not kept: the current conversations, which stay with the agent that had them.", "switchyes");
  }
  // An automation chip of an item opens that automation (autos.js).
  openAutomation(b, name) { openAutomation(this, b, name); }

  addAutomation(b, cx) {
    this.narrowPanel = false; this.selectChat(S.HOME, cx);
    setBox(this, "Set up an automation that ", cx); this.msg.focus();
  }
  // An image (or files) on the clipboard, pasted into the message box: it becomes a pill (composer.js).
  pasteImage(cx) { pasteClipboard(this, cx); }
  // A new bot whose first message never got an answer is greeted again.
  retryKickoff(b, cx) {
    this.act(cx, async () => {
      const tp = b.template ? (await loadTemplates()).templates.find((x) => x.id === b.template) : null;
      const fresh = (await S.listBots()).find((x) => x.slug === b.slug) ?? b;
      await S.send(fresh, firstMessage(fresh, tp));
      this.firstAt = { ...(this.firstAt ?? {}), [b.slug]: Date.now() };
    });
  }
  // The card a bot's proposal makes: create it (the New bot dialog, filled in), or let it go.
  takeOffer(b, offer, create, cx) {
    if (create) newBotDialog(null, { ...offer, by: b.slug, byName: b.name });
    else this.act(cx, () => W.dropOffer(b, offer.id));
  }

  // ---- a group's room ----

  openGroup(id, cx, thread = "") {
    this.room = id; this.thread = thread ?? ""; this.note = null; this.roomItems = []; this.roomLoaded = false; this.roomLimit = 100; this.toBottom = true;
    this.roomSessions = {}; this.roomPerms = {}; this.roomFiles = []; this.roomOpen = new Set(); this.item = null; this.narrowPanel = false;
    this.gFilter = { bots: [], needs: false }; this.gOpen = {}; this.gMore = {};
    setShared("bots.room", id);
    setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [`g:${id}`]: Date.now() });
    // Items that changed since the owner last looked at this group's panel are marked new.
    const seen = shared("bots.itemsSeen") ?? {};
    this.gSeenWas = seen[`g:${id}`] ?? Date.now();
    setShared("bots.itemsSeen", { ...seen, [`g:${id}`]: Date.now() });
    this.roomMsg.set_value(this.roomDrafts[`${id}/${this.thread}`] ?? "");
    cx.spawn(async (cx) => { await this.reload(cx); this.roomMsg.focus(); cx.notify(); });
    cx.notify();
  }
  // The room as it is now: the group (as on disk), the thread's newest messages, its turns.
  async loadRoom() {
    const known = (this.groups ?? []).find((g) => g.id === this.room) ?? null;
    const fresh = known ? await G.readGroup(known) : null;
    if (fresh) this.groups = this.groups.map((g) => (g.id === fresh.id ? fresh : g));
    this.group = fresh ?? known;
    if (!this.group) { this.room = null; return; }
    if (this.thread && !G.threadsOf(this.group).some((x) => x.id === this.thread)) this.thread = "";
    const thread = this.thread, last = this.roomItems.at(-1)?.id;
    const count = await G.messageCount(this.group, thread);
    this.roomItems = await G.messages(this.group, this.roomLimit ?? 100, thread);
    this.roomMore = count > this.roomItems.length;
    this.roomTurns = await G.turns(this.group, thread);
    this.roomLoaded = true;
    // New messages follow only while the owner is at the end of the room.
    if (this.roomItems.at(-1)?.id !== last) {
      if (last === undefined || this.roomAtEnd !== false) this.toBottom = true;
      setShared("bots.seen", { ...(shared("bots.seen") ?? {}), [`g:${this.room}`]: Date.now() });
    }
  }
  // What the group's panel says when nothing waits or works: the members' soonest scheduled run.
  async loadRoomMeta() {
    const g = this.group;
    if (!g) return;
    let soon = null;
    for (const b of g.members.map((s) => this.bots.find((x) => x.slug === s)).filter(Boolean)) {
      try { for (const a of (await R.listAutomations(b)).filter((x) => x.enabled && x.valid)) { const at = a.at ?? cronNext(a.cron, Date.now()); if (at && (!soon || at < soon.at)) soon = { at, name: b.name }; } } catch {}
    }
    this.roomNext = soon;
  }
  // The members' sessions that are looked at: one at work or opened, and the questions of the ones blocked.
  async readRoomSessions() {
    const g = this.group;
    if (!g) return;
    const thread = this.thread ?? "", chat = G.roomChat(g, thread), want = new Set();
    for (const slug of g.members) {
      const b = this.bots.find((x) => x.slug === slug);
      if (!b) continue;
      const st = S.statusOf(b, chat);
      const opened = [...this.roomOpen].some((k) => k === `live-${slug}` || this.roomItems.some((m) => m.id === k && m.author?.bot === slug));
      if (st === "working" || st === "blocked" || st === "starting" || opened) want.add(slug);
      if (st === "blocked") { const a = await G.asking(b, chat); this.roomPerms[slug] = a ? { address: a.address, text: S.promptOf(a.screen) } : undefined; } else delete this.roomPerms[slug];
    }
    if (want.size) Object.assign(this.roomSessions, await G.sessions(g, this.bots, thread, [...want]));
  }
  postRoom(cx) {
    const g = this.group, text = this.roomMsg.value().trim(), files = this.roomFiles ?? [], thread = this.thread ?? "";
    if (!g || (!text && !files.length)) return;
    const to = G.addressed(g, text, this.bots);
    if (to.error) { this.note = to.error; cx.notify(); return; }
    this.roomMsg.set_value(""); this.roomFiles = []; this.note = null; this.toBottom = true;
    cx.spawn(async (cx) => {
      try { await G.post(g, text, this.bots, { thread, files }); } catch (e) { this.roomMsg.set_value(text); this.roomFiles = files; this.note = String(e?.message ?? e); }
      await this.loadRoom();
      cx.notify();
    });
    cx.notify();
  }
  // Stop: the members are asked to stop, and a few seconds later it is looked at whether they did.
  stopRoom(slug, cx) {
    const g = this.group, thread = this.thread ?? "";
    if (!g) return;
    cx.spawn(async (cx) => {
      try {
        const asked = await G.stop(g, this.bots, slug, thread);
        for (const a of asked) {
          if (a.ok) this.stopChecks.push({ ...a, at: Date.now() });
          else notify({ title: "Stop could not be confirmed.", level: "error" });
        }
      } catch { notify({ title: "Stop could not be confirmed.", level: "error" }); }
      await this.reload(cx);
    });
  }
  checkStops() {
    const due = this.stopChecks.filter((x) => Date.now() - x.at > 4000);
    this.stopChecks = this.stopChecks.filter((x) => !due.includes(x));
    for (const x of due) {
      const b = this.bots.find((y) => y.slug === x.slug);
      if (b && S.statusOf(b, x.chat) === "working") notify({ title: "Stop could not be confirmed.", body: `${b.name} is still working.`, level: "error" });
    }
  }
  repliesMenu() {
    const g = this.group;
    if (!g) return;
    const on = (x) => (x ? "✓ " : "   "), members = g.members.map((s) => this.bots.find((b) => b.slug === s)).filter(Boolean);
    menu([["Who answers your messages", null], ...members.map((b) => [`${on(g.reply?.kind === "bot" && g.reply.bot === b.slug)}${b.name}`, `reply-${b.slug}`]),
      [`${on(g.reply?.kind === "all")}All bots`, "reply-all"], [`${on(g.reply?.kind === "mentions")}Only when mentioned`, "reply-mentions"]]);
  }
  // Threads: a room with the same members that starts fresh, each with its own messages and member chats.
  switchThread(thread) {
    if (this.group) this.roomDrafts[`${this.group.id}/${this.thread ?? ""}`] = this.roomMsg.value();
    this.thread = thread; this.roomItems = []; this.roomLoaded = false; this.roomLimit = 100; this.roomMore = false; this.toBottom = true; this.roomSessions = {}; this.roomPerms = {};
    this.roomOpen = new Set(); this.roomFiles = []; this.note = null; this.stopChecks = [];
    this.roomMsg.set_value(this.roomDrafts[`${this.group?.id}/${thread}`] ?? "");
  }
  selectThread(thread, cx) {
    if (thread === (this.thread ?? "")) return;
    this.switchThread(thread);
    cx.spawn(async (cx) => { await this.loadRoom(); this.roomMsg.focus(); cx.notify(); });
    cx.notify();
  }
  newThread(cx) {
    const g = this.group;
    if (!g) return;
    cx.spawn(async (cx) => {
      try { const id = await G.newThread(g, this.bots); await this.loadRoom(); this.switchThread(id); await this.loadRoom(); this.roomMsg.focus(); }
      catch (e) { this.note = String(e?.message ?? e); }
      cx.notify();
    });
  }
  renameThreadAsk(thread) {
    const g = this.group;
    if (!g || !thread) return;
    this.ask({ title: "Rename thread", label: "Name", value: G.threadsOf(g).find((x) => x.id === thread)?.title ?? "", placeholder: "New thread", ok: "Rename", max: 64 },
      (name, cx) => this.act(cx, async () => { await G.renameThread(g, thread, name, this.bots); await this.loadRoom(); }));
  }
  loadEarlierRoom(cx) {
    this.keepId = this.roomItems[0]?.id; this.roomLimit = (this.roomLimit ?? 100) + 100;
    cx.spawn(async (cx) => { await this.loadRoom(); cx.notify(); });
  }
  // A turn's detail opens to what that member did in it.
  toggleTurn(key, slug, cx) {
    if (this.roomOpen.has(key)) this.roomOpen.delete(key); else this.roomOpen.add(key);
    cx.spawn(async (cx) => { if (this.group) Object.assign(this.roomSessions, await G.sessions(this.group, this.bots, this.thread ?? "", [slug])); cx.notify(); });
    cx.notify();
  }
  replyTo(name, cx) { this.roomMsg.set_value(G.replyDraft(name, this.roomMsg.value())); this.roomMsg.focus(); cx.notify(); }
  answerRoom(b, yes, cx) { const p = this.roomPerms?.[b.slug]; if (p?.address) this.act(cx, () => S.answerAt(p.address, yes)); }
  // An item of a member, opened in the group's panel (its Back returns to the merged list).
  openGroupItem(slug, n, cx) { this.sel = slug; this.side = "home"; this.openTheItem(n, cx); }
  groupFilter(key, cx) {
    const f = this.gFilter ?? { bots: [], needs: false };
    if (key === "clear") this.gFilter = { bots: [], needs: false };
    else if (key === "needs") this.gFilter = { ...f, needs: !f.needs };
    else if (key.startsWith("bot-")) { const s = key.slice(4); this.gFilter = { ...f, bots: f.bots.includes(s) ? f.bots.filter((x) => x !== s) : [...f.bots, s] }; }
    this.item = null; cx.notify();
  }
  // Attachments to the next post: files picked, dropped or pasted. An image shows as a thumbnail.
  addRoomFiles(paths, cx) {
    const have = new Set((this.roomFiles ?? []).map((f) => f.path));
    for (const path of paths) if (path && !have.has(path)) this.roomFiles.push({ path, name: path.split(/[\\/]/).pop(), image: /\.(png|jpe?g|gif|webp|bmp|heic)$/i.test(path) });
    cx.notify();
  }
  roomAttach(cx) { cx.spawn(async (cx) => { try { this.addRoomFiles((await pickFiles({ prompt: "Attach to this message", multiple: true })) ?? [], cx); } catch (e) { this.note = String(e?.message ?? e); } cx.notify(); }); }
  roomDrop(paths, cx) { this.addRoomFiles((paths ?? []).slice(0, 10), cx); }
  pasteRoomImage(cx) {
    const g = this.group;
    if (!g) return;
    cx.spawn(async (cx) => {
      try {
        const file = await clipboardImage();
        if (!file) return;
        const dir = `${G.groupsRoot()}/${g.id}/uploads`;
        await exec("mkdir", ["-p", dir]);
        const to = `${dir}/image-${Date.now()}.png`;
        await exec("mv", [file, to]);
        this.addRoomFiles([to], cx);
      } catch (e) { this.note = `Couldn't paste the image: ${e?.message ?? e}`; }
      cx.notify();
    });
  }
  // What the room's own menus and dialogs chose (they come back to the copy that opened them).
  roomCommand(c, cx) {
    const g = this.group;
    if (!this.room || !g) return false;
    if (c.startsWith("gf-")) this.groupFilter(c.slice(3), cx);
    else if (c === "gnewthread") this.newThread(cx);
    else if (c.startsWith("gtrename-")) this.renameThreadAsk(c.slice(9));
    else if (c.startsWith("gdock-")) this.dockSlug = c.slice(6);
    else if (c.startsWith("gmember-")) { const b = this.bots.find((x) => x.slug === c.slice(8)); if (b) openPanel({ slug: b.slug }, b.name); }
    else if (c === `gmembers-${g.id}`) groupDialog(g.id);
    else if (c === `gdelete-${g.id}`) openOverlay({ mod: "confirm", kind: "dialog", width: 440, height: 168, props: { title: `Delete ${g.name}?`, detail: "Its bots are not deleted.", command: { name: "bots.gdeleteyes", args: {} } } });
    else if (c === "gdeleteyes") this.act(cx, async () => { await G.removeGroup(g, this.bots); setShared("bots.room", null); this.room = null; this.group = null; if (viewOpen()) closeView(); });
    else return false;
    return true;
  }

  // The composer's agent, model and effort, and the settings' permission.
  configure(b, patch, cx) {
    this.menu = null; this.note = null;
    const other = patch.agent && patch.agent !== S.agentOf(b);
    cx.spawn(async (cx) => {
      try {
        await S.configure(b, patch);
        if (other) { this.items = []; this.pending = []; this.loadChat(cx); } // another agent: new conversations
      } catch (e) { this.note = String(e?.message ?? e); }
      cx.notify();
    });
    cx.notify();
  }

  openMenu(b, cx) {
    this.menu = !this.menu;
    const agent = S.agentOf(b);
    if (this.menu && !this.models[agent]) cx.spawn(async (cx) => {
      try { this.models[agent] = await S.modelsOf(agent); }
      catch (e) { this.note = `Couldn't list ${S.agentName(agent)}'s models: ${e?.message ?? e}`; }
      cx.notify();
    });
    cx.notify();
  }

  save(cx) {
    const b = this.bot;
    const file = FILES[this.side];
    if (!b || !file) return;
    const typed = this.editor.value();
    const text = typed.endsWith("\n") || !typed ? typed : `${typed}\n`;
    const key = `${b.slug}/${this.side}`, still = () => `${this.bot?.slug}/${this.side}` === key; // the page may have been left by the time it is written
    this.saving = true;
    cx.spawn(async (cx) => {
      try {
        if (file === "MEMORY.md") await M.ownerWrite(b, text); // the owner's own removals stand
        else await S.put(`${b.home}/${file}`, text);
        if (still()) { this.disk = text; this.editor.set_value(text); this.note = null; }
      }
      catch (e) { this.note = `Couldn't save: ${e?.message ?? e}`; }
      this.saving = false;
      cx.notify();
    });
  }

  // The owner's answer to Claude Code's "trust this folder?" in one of the bot's terminals.
  answerTrust(address, yes, cx) {
    cx.spawn(async (cx) => {
      try {
        if (yes) await S.trustAt(address);
        else { await exec("hc", ["kill", address]); this.msg.set_value(this.pending.map((p) => p.text).join("\n")); this.pending = []; }
        delete this.asks[address]; delete this.firstSeen[address];
      } catch (e) { this.note = String(e?.message ?? e); }
      cx.notify();
    });
  }

  peek(address) { run("terminal.peek", { terminal: address }); }

  // Asks first (Herdr's own confirm dialog), then runs "bots.<command>", which comes back to this copy.
  confirm(b, title, detail, command) {
    this.confirmFor = b.slug; this.more = false;
    // A height, so the dialog's detail text has room: it sizes itself to nothing otherwise.
    openOverlay({ mod: "confirm", kind: "dialog", width: 440, height: 168, props: { title, detail, command: { name: `bots.${command}`, args: {} } } });
  }

  remove(b, cx) {
    cx.spawn(async (cx) => {
      try {
        await S.removeBot(b);
        this.sel = null; this.items = []; this.pending = [];
        if (shared("bots.shown") === b.slug) setShared("bots.shown", null);
        await this.reload(cx);
        if (!this.bots.length && this.inView) closeView();
      } catch (e) { this.note = `Couldn't delete ${b.name}: ${e?.message ?? e}`; }
      cx.notify();
    });
  }

  // Start on a suggestion: its ask goes into the Home Chat's message box, unsent, for the owner to read and send.
  startSuggestion(b, sug, cx) {
    this.selectChat(S.HOME, cx);
    this.msg.set_value(sug.ask); this.msg.focus();
    this.glow = Date.now() + 1600;
    cx.timer.after(1650, (cx) => cx.notify());
    this.act(cx, () => W.resolveSuggestion(b, sug.id, true));
  }

  freshChat(b, cx) {
    const chat = this.chat;
    cx.spawn(async (cx) => {
      try { await S.newChat(b, chat); this.items = []; this.pending = []; this.turns = {}; this.note = null; } catch (e) { this.note = String(e?.message ?? e); }
      cx.notify();
    });
  }

  cancelStale(b, cx) {
    const stale = (this.itemsBy[b.slug] ?? []).filter((i) => i.stale);
    this.act(cx, () => S.setItemStatus(b, stale, "canceled", `No activity for ${S.staleDays(b)} days.`));
  }

  render() {
    const t = theme();
    if (this.role === "sidebar") return renderSidebar(this, t);
    if (DIALOGS.includes(this.role)) return renderDialog(this, t);
    const list = shared("bots.sidebar") !== shared("layout");
    // Shown before its pick has been taken, the view draws nothing of the bot it showed last.
    const pick = shared("bots.pick");
    const stale = this.inView && pick && pick.n !== this.pickN && Date.now() - pick.n < 15000;
    if (this.inView && !viewOpen()) this.anim = 0;
    const on = this.anim && !stale ? 1 : 0, move = on ? FADE : this.leaving ? QUICK : 1;
    return h_flex().id("bots").relative().size_full().bg(t.background).text_color(t.foreground).text_size(13)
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
    return v_flex().w(220).flex_none().h_full().bg(t.chrome).border_r(1).border_color(t.border)
      .child(h_flex().h(40).pl(14).pr(10).flex_none().items_center().justify_between()
        .child(div().text_size(12).font_semibold().text_color(t.muted).child("Bots"))
        .child(iconButton("new-bot", "plus", t, () => newBotDialog())))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(8).gap(2)
        .children(this.bots.map((b) => {
          const on = b.slug === this.sel;
          return h_flex().id(`bot-${b.slug}`).h(44).pl(6).pr(8).gap(8).flex_none().items_center().rounded(8).cursor_pointer()
            .bg(on ? t.selected : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover))
            .on_click((_e, cx) => this.pick(b.slug, cx))
            .child(this.avatar(b, t, 32, t.chrome))
            .child(v_flex().flex_1().min_w(0)
              .child(div().text_size(13).font_medium().truncate().child(b.name))
              .child(div().text_size(12).child(this.line(b, t))));
        })));
  }
}

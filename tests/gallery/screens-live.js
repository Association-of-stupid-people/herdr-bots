// The three screens on the real modules and real files of a THROWAWAY home, for driving them by
// hand (screens-setup.mjs --page live). Nothing is started: a run or an open is only written to the log.
import { home, props, closeOverlay } from "herdr";
import * as S from "./store.js";
import * as R from "./runs.js";
import * as Sched from "./schedule.js";
import * as History from "./history.js";
import * as Find from "./find.js";
import * as Trash from "./trash.js";
import { forget } from "./keeper.js";
import { findState, findReset, findView } from "./findview.js";
import { autoState, autoView } from "./autoview.js";
import { chatsState, chatsView } from "./chatsview.js";

const log = (...a) => console.log(`LIVE ${a.join(" ")}`);
const scout = async () => (await S.listBots()).find((b) => b.slug === "scout");

export function live(view, what, cx) {
  view.data = what === "find" ? { indexed: null, recent: {} } : { slug: "scout", name: "Scout" };
  const close = () => { log("close"); if (props()?.block === "over") closeOverlay(props().overlay); };
  // As the join will: what was deleted long enough ago goes when a screen opens.
  const sweep = async () => Trash.sweep(await S.listBots(), { forget: (b, chat, end) => forget(b, chat, { end }) });
  const spawned = (cx, work) => cx.spawn(async (cx) => { try { await work(cx); } catch (e) { log("error", String(e?.message ?? e), String(e?.stack ?? "")); } cx.notify(); });
  if (what === "find") {
    view.state = findState(cx);
    view.on = {
      run: (e, cx) => spawned(cx, async () => { log("run", `bots.${e.command}`); view.data = { ...view.data, recent: await Find.picked(e.id) }; findReset(view.state); }),
      close: () => { findReset(view.state); close(); },
      retry: () => {},
    };
    spawned(cx, async () => {
      const from = Date.now(), bots = await S.listBots(), items = await Find.itemsOf(bots), recent = await Find.loadRecent();
      view.data = { indexed: Find.index(Find.entries({ bots, items, shortcuts: { new: "ctrl-shift-n" } })), recent };
      log("indexed", `${view.data.indexed.length} in ${Date.now() - from}ms`);
    });
    view.draw = (t) => findView(t, view.state, view.data, view.on);
  } else if (what === "auto") {
    view.state = autoState(cx);
    const load = async () => { const b = await scout(); view.b = b; view.data = { slug: b.slug, name: b.name, paused: b.paused, autos: await R.listAutomations(b), runs: await Sched.history(b), deleted: await Trash.deletedAutomations(b), now: Date.now() }; };
    const done = (name) => async (...a) => { log(name); await load(); };
    view.on = {
      save: async (form) => { const file = await Sched.save(view.b, form); log("saved", file); await load(); },
      run: async (a) => { log("run", a.file); },
      pause: async (a, enabled) => { await R.saveAutomation(view.b, { ...a, enabled }); await done("pause")(); },
      remove: async (a, at) => { await Trash.deleteAutomation(view.b, a, at); log("deleted", a.file); await load(); },
      restore: async (entry) => { const file = await Trash.restoreAutomation(view.b, entry); log("restored", file); await load(); return file; },
      open: (run) => log("open", run.session ?? run.chat ?? ""),
      close,
      retry: (cx) => spawned(cx, load),
    };
    spawned(cx, async () => { await sweep(); await load(); });
    cx.timer.every(2000, (cx) => spawned(cx, load));
    view.draw = (t) => autoView(t, view.state, view.data, view.on);
  } else {
    view.state = chatsState(cx);
    const load = async () => {
      const b = await scout(), from = Date.now(), rows = await History.list(b);
      view.b = b;
      view.data = { slug: b.slug, name: b.name, claude: true, rows, previews: await History.previews(rows.slice(0, 30)), deleted: Trash.deletedChats(b), now: Date.now() };
      log("listed", `${rows.length} in ${Date.now() - from}ms`);
    };
    view.on = {
      open: (chat, id, cx, draft) => log("open", chat, id ?? "-", draft ?? ""),
      search: async (text, o) => { const from = Date.now(), got = await History.search(view.b, text, o); log("search", text, `${got.rows.length} rows, ${got.searched}/${got.total} in ${Date.now() - from}ms`); return got; },
      more: (next, cx) => spawned(cx, async () => { for (const [k, v] of await History.previews(next)) view.data.previews.set(k, v); }),
      rename: async (chat, title) => { await History.rename(view.b, chat, title); log("renamed", chat, title); await load(); },
      messages: (chat) => History.messages(view.b, chat),
      fork: async (chat, id) => { const made = await History.fork(view.b, chat, id); log("forked", chat, id, made.chat); await load(); return made; },
      export: async (chat, _cx, opts) => { const made = await History.exportTo(view.b, chat, `${home()}/out`, opts); log("exported", made.path); return made; },
      remove: async (chat, at) => { await Trash.deleteChat(view.b, chat, at); log("deleted", chat); await load(); },
      restore: async (entry) => { await Trash.restoreChat(view.b, entry); log("restored", entry.key); await load(); },
      close,
      retry: (cx) => spawned(cx, load),
    };
    spawned(cx, async () => { await sweep(); await load(); });
    view.draw = (t) => chatsView(t, view.state, view.data, view.on);
  }
}

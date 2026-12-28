// Random turns of typing, switching chats, adding files, pasting, sending, queueing, failing and
// editing what waits. Afterwards every word and every file is in exactly one place: sent once, in its
// own chat's box, or waiting in its own chat's queue.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot, idle, createContext, walk, TextareaState } from "./support/harness.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

globalThis.window = { viewport_size: () => ({ width: 1200, height: 900 }) };

const [Composer, D, Queue, Q, S] = await Promise.all(["chatcomposer", "drafts", "chatqueue", "queue", "store"].map((n) => mod(`bots/${n}.js`)));
const T = { foreground: "#111111", background: "#ffffff", accent: "#2563eb", border: "#dddddd" };

const seeded = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const CHATS = ["home", "c1"];
const idOf = (e) => String(e.$calls.find(([n]) => n === "id")?.[1][0] ?? "");
const click = (el, id, cx) => { const found = el && walk(el).find((e) => idOf(e) === id); if (found?.$on.on_click) { found.$on.on_click({}, cx); return true; } return false; };

for (const seed of [7, 2026]) {
  test(`every word ends up sent once or where its person can see it (seed ${seed})`, async () => {
    reset();
    await makeBot("scout", { first: false, chats: [{ id: "home" }, { id: "c1", title: "Side" }] });
    const b = (await S.listBots())[0], cx = createContext(), random = seeded(seed);
    const pick = (list) => list[Math.floor(random() * list.length)];
    const breathe = async () => { for (let i = 0; i < 4; i++) { await idle(); await new Promise((r) => setTimeout(r, 5)); } if (cx.failures.length) throw cx.failures[0]; };

    const area = TextareaState.new({ value: "" });
    area.selected_range = () => ({ start: area.value().length, end: area.value().length });
    const state = Composer.composerState(cx, { area, sources: () => ({ agent: "claude", bots: [], items: [] }), index: { search: async () => ({ entries: [], loading: false }) } });

    const sent = []; // [chat, text] that went
    const pending = []; // sends that are still out: { go(), fail() }
    const out = (chat, text) => new Promise((done, fail) => pending.push({ go: () => { sent.push([chat, text]); done(); }, fail: () => fail(new Error("It did not go.")) }));
    let now = 1e12;
    const queue = Q.createQueue({ send: (_b, text, chat) => out(chat, text), now: () => now, seen: async () => 0, session: async () => null });
    const strips = Object.fromEntries(CHATS.map((c) => [c, Queue.queueState(cx)]));
    const lists = {};
    const refresh = async (chat) => { lists[chat] = await queue.list(b, chat); };
    const on = (chat) => ({ chat, changed: () => refresh(chat), keep: (text) => Composer.addText(state, b, chat, text, cx),
      edit: (id, text) => queue.edit(b, chat, id, text), hold: (id, v) => queue.hold(b, chat, id, v), remove: (id) => queue.remove(b, chat, id), move: (id, to) => queue.move(b, chat, id, to),
      sendNow: (id) => queue.sendNow(b, chat, id, { status: "idle" }), resend: (id) => queue.resend(b, chat, id), resume: () => queue.resume(b, chat) });
    const strip = (chat) => Queue.queueStrip(T, lists[chat], strips[chat], on(chat), { high: 2000 });

    const words = [], files = [];
    let shown = "home", n = 0;
    Composer.openDraft(state, b, shown, cx);
    await breathe();
    for (const chat of CHATS) await refresh(chat);

    const word = (chat) => { const w = `w${seed}x${++n}x`; words.push([chat, w]); return w; };
    const file = (chat) => {
      const name = `f${seed}x${++n}x.ts`;
      mkdirSync(join(fake.temp, "in"), { recursive: true });
      writeFileSync(join(fake.temp, "in", name), name);
      files.push([chat, name]);
      return join(fake.temp, "in", name).replaceAll("\\", "/");
    };
    const type = () => { area.set_value(`${area.value()}${area.value() ? " " : ""}${word(shown)}`); area.fire("change", {}, cx); };
    const room = () => state.draft.attachments.length + state.draft.busy < 6;

    const ops = [
      ["type", 9, () => type()],
      ["switch", 3, () => { shown = pick(CHATS); Composer.openDraft(state, b, shown, cx); }],
      ["attach", 2, () => { if (room()) Composer.addFiles(state, [file(shown)], cx); }],
      ["paste", 2, () => { if (!room()) return; const path = file(shown); Composer.addFiles(state, () => new Promise((r) => setTimeout(() => r([path]), 30)), cx); }],
      ["send", 5, () => { Composer.submit(state, cx, (text, to) => out(to.chat, text)); }],
      ["queue", 2, () => { const bad = random() < 0.3; Composer.submit(state, cx, async (text, to) => { if (bad) throw new Error("The queue can't be written."); await queue.add(to.b, to.chat, text); await refresh(to.chat); }); }],
      ["arrive", 6, () => { if (pending.length) pending.splice(Math.floor(random() * pending.length), 1)[0].go(); }],
      ["fail", 2, () => { if (pending.length) pending.splice(Math.floor(random() * pending.length), 1)[0].fail(); }],
      ["pump", 3, async () => { now += Q.SETTLE + 1; const chat = pick(CHATS); queue.pump(b, chat, { status: "idle" }).then(() => refresh(chat)); }],
      ["edit", 3, async () => {
        const chat = pick(CHATS), s = strips[chat], item = lists[chat].items[0];
        if (s.editing || !item) return;
        if (click(strip(chat), `queued-${item.id}-edit`, cx)) { await breathe(); if (s.editing) s.input.set_value(`${s.input.value()} ${word(chat)}`); }
      }],
      ["save", 3, async () => {
        const chat = pick(CHATS), s = strips[chat];
        if (!s.editing) return;
        const drawn = strip(chat), id = s.editing.id;
        if (!click(drawn, `queued-${id}-save`, cx)) click(drawn, `queued-${id}-keep`, cx);
      }],
      ["again", 2, () => { const chat = pick(CHATS), item = lists[chat].items.find((i) => i.state !== "waiting" && i.state !== "sending"); if (item) click(strip(chat), `queued-${item.id}-again`, cx); }],
    ];
    const bag = ops.flatMap(([name, weight, run]) => Array(weight).fill([name, run]));
    for (let step = 0; step < 110; step++) {
      const [name, run] = pick(bag);
      await run();
      if (random() < 0.6) await breathe();
    }
    // Everything still out is settled, and each editor is closed by putting its words somewhere.
    for (let round = 0; round < 12; round++) {
      await breathe();
      while (pending.length) pending.shift()[random() < 0.7 ? "go" : "fail"]();
      await breathe();
      for (const chat of CHATS) {
        const s = strips[chat];
        await refresh(chat);
        if (!s.editing) continue;
        const drawn = strip(chat), id = s.editing?.id;
        if (id && !click(drawn, `queued-${id}-save`, cx)) click(drawn, `queued-${id}-keep`, cx);
      }
    }
    await breathe();
    await state.drafts.flush({ all: true });

    const boxes = {}, waiting = {};
    for (const chat of CHATS) {
      const draft = await D.createDrafts().load(b, chat);
      boxes[chat] = `${draft.text}\n${draft.attachments.map((a) => a.name).join("\n")}`;
      waiting[chat] = (await queue.list(b, chat)).items.map((i) => i.text).join("\n");
    }
    const places = (needle) => [
      ...sent.filter(([, text]) => text.includes(needle)).map(([chat]) => `sent:${chat}`),
      ...CHATS.filter((c) => boxes[c].includes(needle)).map((c) => `box:${c}`),
      ...CHATS.filter((c) => waiting[c].includes(needle)).map((c) => `queue:${c}`),
    ];
    for (const [chat, needle] of [...words, ...files]) {
      const found = places(needle);
      assert.equal(found.length, 1, `${needle} of ${chat} is in: ${found.join(", ") || "nowhere"}`);
      assert.ok(found[0].endsWith(`:${chat}`), `${needle} of ${chat} is in ${found[0]}`);
    }
    assert.ok(words.length > 20 && sent.length > 5, `${words.length} words, ${sent.length} sends: the run did something`);
  });
}

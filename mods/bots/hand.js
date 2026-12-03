// The Hand to bot dialog (Orca: hand-to-bot/HandToBotFlow.tsx): the space's agents, a list of bots with a
// "New bot…" row, a filter once there are many, what the bot should do with it, who has it now, a failure line.
// The mod can't move a space under a bot's folder (Herdr's Spaces list is not the mod's), so the space stays
// where it is; who it was handed to is kept in bots-state/hands.json (items.js) for the "Has it now" tag.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { checking, spaces, panes, terminals, knownAgents } from "herdr";
import * as S from "./store.js";
import { mail } from "./mail.js";
import { createBot } from "./create.js";
import { readHands, writeHand } from "./items.js";
import { CLEAR, MASCOTS, TILES, ic, picture, button, lookOf } from "./ui.js";

const FILTER_FROM = 6;
const GOAL_MAX = 500;

export function initHand(v, cx, p) {
  v.all = []; v.to = p.space?.bot ?? null; v.space = spaces().find((s) => s.active)?.id ?? spaces()[0]?.id ?? null; v.busy = false;
  v.hands = {}; v.step = "pick"; v.agentKeys = ["claude"]; v.note = null;
  v.goal = InputState.new({ placeholder: "e.g. get it merged by Friday", value: "" });
  v.hFilter = InputState.new({ placeholder: "Filter bots", value: "" });
  v.hFilter.on("change", (_e, cx) => cx.notify());
  v.hName = InputState.new({ placeholder: "Name", value: "" });
  v.hName.on("change", (_e, cx) => cx.notify());
  v.hName.on("submit", (_e, cx) => makeAndHand(v, cx));
  v.hAbout = InputState.new({ placeholder: "What it looks after", value: "" });
  v.hAbout.on("change", (_e, cx) => cx.notify());
  if (checking()) return;
  cx.spawn(async (cx) => {
    try { v.all = await S.listBots(); for (const b of v.all) v.purpose[b.slug] = await S.purposeOf(b); } catch {}
    try { v.hands = await readHands(); } catch {}
    try { const found = (await knownAgents()).filter((a) => a.installed).map((a) => a.key); if (found.length) v.agentKeys = found; } catch {}
    if (!v.to) v.to = v.all.find((b) => v.hands[v.space] !== b.slug)?.slug ?? null;
    cx.notify();
  });
  cx.timer.after(400, (cx) => cx.notify());
}

// The space being handed over, as the dialog and the message describe it.
function handed(v) {
  const space = spaces().find((s) => s.id === v.space) ?? null;
  const tabs = new Set((space?.tabs ?? []).map((c) => c.id));
  const agents = panes().filter((p) => tabs.has(p.tab) && p.program?.agent).map((p) => ({ name: p.program.name, address: p.terminal, title: String(p.title ?? "").replace(/^[^\p{L}\p{N}]+/u, ""), status: terminals().find((x) => x.address === p.terminal)?.status ?? "open" }));
  return { space, agents, folder: panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space?.folder || "" };
}

/** The bot that has the space now, if any (or null). */
const ownerOf = (v) => v.all.find((b) => b.slug === v.hands[v.space]) ?? null;

/** Hands the picked space to the picked bot: the bot is told what it now looks after, and its view opens. `close`, `open`: dialogs.js. */
export function handOver(v, cx, { close, open }, bot) {
  const { space, agents, folder } = handed(v), to = bot ?? v.all.find((b) => b.slug === v.to) ?? null;
  if (!space || !to || v.busy) return;
  const was = ownerOf(v);
  v.busy = true; v.note = null;
  cx.spawn(async (cx) => {
    try {
      const goal = v.goal.value().trim();
      const list = agents.map((a) => `- ${a.name}${a.title ? ` "${a.title.slice(0, 80)}"` : ""} (${a.status}), terminal ${a.address}`).join("\n");
      await mail(to, `[Herdr handed over] ${space.name}\n[Herdr: your owner just ${was && was.slug !== to.slug ? `took the workspace ${JSON.stringify(space.name)} from ${was.name} and gave` : "handed"} you the workspace ${JSON.stringify(space.name)}${folder ? ` (folder ${folder}${space.machine ? `, on the machine ${space.machine}` : ""})` : ""}. It stays where it is; it is yours to look after now.${agents.length ? ` Its agents keep running:\n${list}\nTo see what one is doing, run \`hc read <terminal> --lines 80\`; to tell it something, \`hc send -- <terminal> "<your message>"\`.` : " It has no agents running."} Add an item for it.]\n\n${goal ? `Your owner's words:\n\n${goal}` : `Reply exactly: "I've taken over ${space.name} (${agents.length} ${agents.length === 1 ? "agent" : "agents"}). What should I do with it?"`}`);
      try { await writeHand(space.id, to.slug); } catch {}
      if (was && was.slug !== to.slug) { try { await mail(was, `[Herdr: your owner moved the workspace ${JSON.stringify(space.name)} to ${to.name}. It is no longer yours to look after.]\n\nReply exactly: "Understood."`); } catch {} }
      close(); open({ slug: to.slug }, to.name);
      return;
    } catch (e) { v.note = String(e?.message ?? e); }
    v.busy = false; cx.notify();
  });
  cx.notify();
}

// A bot made here for this space, which takes it over at once; when that fails the list comes back with the reason.
function makeAndHand(v, cx, env) {
  const name = v.hName.value().trim();
  if (!name || v.busy) return;
  v.busy = true; v.note = null;
  cx.spawn(async (cx) => {
    try {
      const slug = await createBot({ name, about: v.hAbout.value().trim(), agent: v.agentKeys[0] ?? "claude", mascot: MASCOTS[Math.floor(Math.random() * MASCOTS.length)], color: TILES[0][1] }, v.all);
      v.all = await S.listBots();
      const made = v.all.find((b) => b.slug === slug);
      v.busy = false; v.step = "pick";
      if (made) { v.to = made.slug; handOver(v, cx, env ?? v.env, made); }
    } catch (e) { v.note = `Couldn't create the bot: ${e?.message ?? e}`; v.busy = false; }
    cx.notify();
  });
  cx.notify();
}

const field = (state, t, h = 34) => div().h(h).px(10).flex().items_center().rounded(8).border_1().border_color(t.input).bg(t.background).child(Input.new(state).h_full().w_full().text_size(13));

export function renderHand(v, t, env) {
  const { frame, head, close } = env;
  v.env = env;
  const { space, agents } = handed(v), name = space?.name ?? "a space";
  if (v.step === "new") {
    return frame("bots-hand", t)
      .child(head("New bot", t, `From ${name}. It takes the workspace over when you create it.`))
      .child(v_flex().px(20).pt(8).gap(4).flex_1().min_h(0)
        .child(div().pb(2).text_size(11.5).text_color(t.dim).child("Name"))
        .child(field(v.hName, t))
        .child(div().pt(10).pb(2).text_size(11.5).text_color(t.dim).child("What it looks after"))
        .child(field(v.hAbout, t))
        .when(Boolean(v.note), (el) => el.child(div().pt(6).text_size(12).text_color(t.ansi1).child(v.note))))
      .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().justify_end()
        .child(button("hand-back", "Back", t, (cx) => { v.step = "pick"; v.note = null; cx.notify(); }))
        .child(button("hand-make", v.busy ? "Creating…" : "Create bot", t, (cx) => makeAndHand(v, cx, env), true).when(!v.hName.value().trim() || v.busy, (el) => el.opacity(0.45))));
  }
  const q = v.hFilter.value().trim().toLowerCase(), owner = ownerOf(v), picked = v.all.find((b) => b.slug === v.to) ?? null;
  const shown = v.all.filter((b) => !q || b.name.toLowerCase().includes(q));
  const about = !agents.length ? "It has no agents running." : agents.length === 1 ? "Its agent keeps running and works for the bot." : `Its ${agents.length} agents keep running and work for the bot.`;
  const row = (id, tile, title, detail, on, trailing, action) => h_flex().id(id).h(detail ? 44 : 38).px(6).gap(10).flex_none().items_center().rounded(8).cursor_pointer().bg(on ? t.selected : CLEAR)
    .hover((s) => s.bg(on ? t.selected : t.hover)).on_click((_e, cx) => action(cx)).child(tile)
    .child(v_flex().flex_1().min_w(0).child(div().truncate().child(title)).when(Boolean(detail), (el) => el.child(div().truncate().text_size(11.5).text_color(t.dim).child(detail))))
    .child(trailing ?? div());
  return frame("bots-hand", t)
    .child(head(space ? `Hand ${name} to a bot` : "Hand a space to a bot", t, about))
    .child(v_flex().px(20).pt(8).gap(4).flex_1().min_h(0).overflow_y_scrollbar()
      .when(spaces().length > 1, (el) => el.child(h_flex().flex_wrap().gap(4).children(spaces().slice(0, 12).map((s) => h_flex().id(`hand-space-${s.id}`).h(24).px(10).items_center().rounded(7).cursor_pointer()
        .border_1().border_color(s.id === v.space ? t.accent : t.input).bg(s.id === v.space ? t.selected : CLEAR).text_size(11.5).text_color(s.id === v.space ? t.foreground : t.muted)
        .on_click((_e, cx) => { v.space = s.id; cx.notify(); }).child(s.name)))))
      .when(v.all.length > FILTER_FROM, (el) => el.child(div().pt(6).child(field(v.hFilter, t, 30))))
      .child(row("hand-new", h_flex().size(28).flex_none().items_center().justify_center().rounded(8).border_1().border_color(t.input).child(ic("plus", 14, t.muted)), "New bot…", "Set one up for this workspace", false,
        ic("chevron-right", 16, t.muted), (cx) => { v.step = "new"; v.hName.set_value(name); v.hAbout.set_value(`Looks after ${name}.`); v.hName.focus(); cx.notify(); }))
      .children(shown.map((b) => {
        const has = v.hands[v.space] === b.slug;
        return row(`hand-${b.slug}`, picture(lookOf(b), 28), b.name, v.purpose[b.slug] ?? "", v.to === b.slug, has ? div().flex_none().text_size(11.5).text_color(t.dim).child("Has it now") : v.to === b.slug ? ic("check", 14, t.accent) : null,
          (cx) => { if (!has) { v.to = b.slug; cx.notify(); } });
      }))
      .child(h_flex().pt(10).pb(5).gap(4).text_size(12.5).child(div().font_medium().child("What should it do with this?")).child(div().text_color(t.dim).child("(optional)")))
      .child(field(v.goal, t))
      .when(Boolean(owner && picked), (el) => el.child(h_flex().pt(8).gap(8).items_start()
        .child(picture(lookOf(owner), 16))
        .child(div().flex_1().text_size(11.5).text_color(t.muted).child(`${owner.name} has this workspace now. Handing it over moves it, and its agents, to ${picked.name}.`))))
      .when(Boolean(v.note), (el) => el.child(div().pt(6).text_size(12).text_color(t.ansi1).child(v.note))))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().justify_end()
      .child(button("hand-no", "Cancel", t, () => close()))
      .child(button("hand-yes", v.busy ? "Handing over…" : owner && picked ? `Move to ${picked.name}` : "Hand over", t, (cx) => handOver(v, cx, env), true).when(!picked || v.busy, (el) => el.opacity(0.45))));
}

// A bot's Settings: Orca's root list and its subpages (settings-view/BotSettingsRoot.tsx, BotComputerPage.tsx,
// BotItemsSettingsGroup.tsx, settings/bots/BotGeneralSettings.tsx, BotLookAroundSection.tsx, BotTidyUpSection.tsx).
// The page shown is `v.setPage`: null (the root) | "agent" | "permissions" | "computer" | "look-around" | "tidy-up" | "tools" | "skills".
// Drawn from the state main.js keeps (`v`); the pages for tools and skills are in toolsui.js and skillsui.js.
//
// bot.json fields these write: permission (null = "Same as chats"), paused, muted, notify { needs, done, failed },
// stale, look { on, every, weekdays, focus, since }, tidy ("off" | "nightly" | "weekly"), tidyWas (what On goes back to).
// Shared (all bots): bots.askNewChat, bots.enabled (false pauses every bot: nothing of theirs runs by itself).

import { div } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { exec } from "./win.js";
import { home, shared, setShared } from "herdr";
import * as S from "./store.js";
import * as W from "./work.js";
import { ic, picture, lookOf, dayTime, small } from "./ui.js";
import { picker } from "./pictures.js";
import { reviewDialog } from "./nav.js";
import { tint, toggle, selectBox, group, row, pad, crumb } from "./controls.js";
import { toolsPage, toolsModals, toolsCount } from "./toolsui.js";
import { skillsPage, skillsCount } from "./skillsui.js";

export const NAME_MAX = 64;
const MODE_ICONS = { ask: "shield", edits: "file-pen-line", auto: "shield-check", full: "shield-alert" };
const LOOK_SHORT = { "every-4h": "4h", "every-2h": "2h", "twice-daily": "Twice a day", mornings: "Mornings" };
const TIDY_EVERY = [["nightly", "Each night after 3 AM"], ["weekly", "Once a week, after 3 AM"]];
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ---- what a switch or a select writes ----

const meta = (v, b, patch) => (cx) => v.act(cx, () => S.saveMeta(b, patch));
const lookPatch = (b, patch) => ({ look: { ...(b.look ?? {}), ...patch } });
/** Turning Look around on stamps when, so a slot from before is never caught up; failures from before are forgotten. */
const setLook = (v, b, on, cx) => v.act(cx, async () => {
  await S.saveMeta(b, lookPatch(b, on ? { on, since: Date.now() } : { on }));
  if (on) await W.clearLookFailures(b);
});
const setTidy = (v, b, every, cx) => v.act(cx, async () => {
  await S.saveMeta(b, every === "off" ? { tidy: "off", tidyWas: b.tidy && b.tidy !== "off" ? b.tidy : b.tidyWas } : { tidy: every, tidyWas: every });
  if (every !== "off") await W.clearTidyFailures(b);
});
const copy = (text) => { exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", text]).catch(() => {}); };

/** Saves what is typed in the name and Look for fields (blur, Enter, and leaving the page). */
export function commitSettings(v, b, cx) {
  if (!b) return;
  const name = v.sName.value().trim(), taken = v.bots.some((x) => x !== b && x.name.toLowerCase() === name.toLowerCase());
  if (name && name !== b.name && !taken) v.act(cx, async () => { await S.saveMeta(b, { name }); await S.brief(b); });
  else if (!name || taken) v.sName.set_value(b.name);
  const focus = v.sFocus.value().trim();
  if (focus !== W.lookOf(b).focus) v.act(cx, () => S.saveMeta(b, lookPatch(b, { focus })));
}

const sw = (v, t, id, on, change) => toggle(id, on, t, (next, cx) => change(next, cx));
const link = (id, text, t, act) => div().id(id).cursor_pointer().text_color(t.muted).hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => act(cx)).child(text);
/** A card row of a title, a line under it and a control on its own line (the narrow panel's way of Orca's wrapping row). */
const stack = (t, id, title, detail, control) => pad(t, v_flex().gap(6)
  .child(div().text_size(13).font_medium().child(title)).when(Boolean(detail), (el) => el.child(div().text_size(12).text_color(t.muted).child(detail)))
  .child(control), id);
const note = (t, text, color) => div().px(12).text_size(12).text_color(color ?? t.muted).child(text);

// ---- the root ----

const taken = (v, b) => { const name = v.sName.value().trim(); return Boolean(name) && name !== b.name && v.bots.some((x) => x !== b && x.name.toLowerCase() === name.toLowerCase()); };

function card(v, b, t) {
  const bad = taken(v, b);
  return v_flex().gap(6).flex_none()
    .child(h_flex().p(12).gap(10).items_center().rounded(10).bg(tint(t.foreground, 0.05))
      .child(div().id("set-face").size(32).flex_none().cursor_pointer().rounded(8).tooltip("Change picture").on_click((_e, cx) => { v.picking = !v.picking; cx.notify(); }).child(picture(lookOf(b), 32)))
      .child(div().flex_1().min_w(0).h(28).px(6).flex().items_center().rounded(6).border_1().border_color(bad ? t.ansi1 : tint(t.foreground, 0))
        .child(Input.new(v.sName).w_full().h_full().text_size(14).font_semibold())))
    .when(bad, (el) => el.child(note(t, "Another bot already has that name.", t.ansi1)))
    .when(Boolean(v.picking), (el) => el.child(picker("set", lookOf(b), t, (patch, cx) => v.act(cx, async () => {
      if ("image" in patch) {
        if (patch.image) await S.saveMeta(b, { avatar: "image", picture: patch.image, mascotWas: lookOf(b).mascot });
        else await S.saveMeta(b, { avatar: `mascot:${patch.mascot ?? lookOf(b).mascot}`, picture: null });
      } else if (patch.mascot) await S.saveMeta(b, { avatar: `mascot:${patch.mascot}`, picture: null });
      if (patch.color) await S.saveMeta(b, { color: patch.color });
      if ("outfit" in patch) await S.saveMeta(b, { outfit: patch.outfit || null });
    }), v.pic, b.slug)));
}

/** "Same as chats", the mode's name, or Full access for an agent that asks nothing. */
function permissionValue(b) {
  const modes = S.permissionModes(S.agentOf(b)), c = S.permissionChoice(b);
  return modes === null ? "Full access" : c && modes.includes(c[0]) ? c[1] : "Same as chats";
}

function rootAgentGroup(v, b, t) {
  const open = (page) => (cx) => v.openPage(page, cx);
  return group(t, { title: "Agent", id: "g-agent" }, [
    row(t, { id: "r-agent", icon: "bot", title: "Agent", value: S.agentName(S.agentOf(b)), compact: true, onOpen: open("agent") }),
    row(t, { id: "r-perm", icon: "shield", title: "Permissions", value: permissionValue(b), compact: true, onOpen: open("permissions") }),
    row(t, { id: "r-comp", icon: "laptop", title: "Computer", value: "This computer", compact: true, onOpen: open("computer") }),
    row(t, { id: "r-active", icon: "activity", title: "Active", compact: true, end: sw(v, t, "sw-active", !b.paused, (next, cx) => meta(v, b, { paused: !next })(cx)) }),
  ]);
}

function scheduleGroup(v, b, t) {
  const look = W.lookOf(b), tidy = b.tidy ?? "off", open = (page) => (cx) => v.openPage(page, cx);
  return group(t, { title: "Schedule", id: "g-sched" }, [
    row(t, { id: "r-look", icon: "eye", title: "Look around", value: look.on ? LOOK_SHORT[look.every] : null, compact: true, onOpen: open("look-around"),
      end: sw(v, t, "sw-look", look.on, (next, cx) => setLook(v, b, next, cx)) }),
    row(t, { id: "r-tidy", icon: "moon", title: "Memory upkeep", value: tidy === "nightly" ? "Nightly" : tidy === "weekly" ? "Weekly" : null, compact: true, onOpen: open("tidy-up"),
      end: sw(v, t, "sw-tidy", tidy !== "off", (next, cx) => setTidy(v, b, next ? b.tidyWas ?? "nightly" : "off", cx)) }),
  ]);
}

function notificationsGroup(v, b, t) {
  const n = b.notify ?? {}, flip = (key) => (next, cx) => meta(v, b, { notify: { ...n, [key]: next } })(cx);
  const one = (id, title, key, detail) => row(t, { id, title, detail, end: sw(v, t, `sw-${id}`, n[key] !== false, flip(key)) });
  return group(t, { title: "Notifications", id: "g-notify" }, [
    row(t, { id: "r-mute", title: "Mute notifications", detail: "Stop sending system notifications. Unread indicators still appear.", end: sw(v, t, "sw-mute", b.muted === true, (next, cx) => meta(v, b, { muted: next })(cx)) }),
    one("n-needs", "Needs permission", "needs", "When the bot or a worker needs your approval."),
    one("n-done", "Task complete", "done", "When a thread, automation or worker finishes."),
    one("n-failed", "Couldn’t finish", "failed", "An automation run or worker fails."),
  ]);
}

/** For every bot, as Orca's Settings › Bots: the chat question and the master switch. */
function allBotsGroup(t) {
  const enabled = shared("bots.enabled") !== false;
  return group(t, { title: "All bots", id: "g-all", foot: enabled ? undefined : "Bots are paused: nothing runs by itself, no schedules, Look around or memory upkeep. Their folders, memory and chats stay as they are." }, [
    row(t, { id: "r-asknew", title: "Ask before a new Home Chat", detail: "The conversation it replaces stays in the list as a chat of its own.",
      end: toggle("sw-asknew", shared("bots.askNewChat") !== false, t, (next, cx) => { setShared("bots.askNewChat", next); cx.notify(); }) }),
    row(t, { id: "r-enable", title: "Enable bots", detail: "Lets your bots take messages and run automations. Turning this off pauses them everywhere.",
      end: toggle("sw-enable", enabled, t, (next, cx) => { setShared("bots.enabled", next); cx.notify(); }) }),
  ]);
}

function rootPage(v, b, t) {
  const topics = (v.topics ?? []).filter((f) => f.name !== "archive.md").length, open = (page) => (cx) => v.openPage(page, cx);
  const stale = selectBox(v, "stale", S.STALE_CHOICES.map((d) => [String(d), d ? `${d} days` : "Never"]), String(S.staleDays(b)), (key, cx) => meta(v, b, { stale: Number(key) })(cx), t, { w: 120 });
  return v_flex().gap(16).children([
    card(v, b, t), rootAgentGroup(v, b, t), scheduleGroup(v, b, t),
    group(t, { title: "Items", id: "g-items" }, [row(t, { id: "r-stale", icon: "hourglass", title: "Stale after", compact: true, end: stale })]),
    group(t, { title: "Soul and memory", id: "g-soul" }, [
      row(t, { id: "r-soul", icon: "smile", title: "Soul", compact: true, onOpen: (cx) => v.tab("soul", cx) }),
      row(t, { id: "r-mem", icon: "brain", title: "Memory", value: plural(topics + 1, "file", "files"), compact: true, onOpen: (cx) => v.tab("memory", cx) })]),
    group(t, { title: "Access", id: "g-access" }, [
      row(t, { id: "r-tools", icon: "wrench", title: "Tools", value: toolsCount(v), compact: true, onOpen: open("tools") }),
      row(t, { id: "r-skills", icon: "puzzle", title: "Skills", value: skillsCount(v), compact: true, onOpen: open("skills") })]),
    notificationsGroup(v, b, t), allBotsGroup(t), deleteButton(v, b, t),
  ]);
}

function deleteButton(v, b, t) {
  return h_flex().child(h_flex().id("set-delete").h(28).px(10).gap(6).items_center().rounded(7).text_size(13).text_color(t.ansi1).cursor_pointer().hover((s) => s.bg(tint(t.ansi1, 0.1)))
    .on_click(() => v.confirm(b, `Delete ${b.name}?`, `Its folder is moved to ${S.removedDir().replace(home(), "~")}, with its soul and memory. Nothing is erased.`, "deleteyes"))
    .child(ic("trash", 14, t.ansi1)).child("Delete bot…"));
}

// ---- subpages ----

function agentPage(v, b, t) {
  const agent = S.agentOf(b), models = v.models[agent] ?? S.AGENTS[agent]?.models ?? [["", "Default"]], efforts = S.AGENTS[agent]?.efforts ?? null;
  const pick = (patch) => (_key, cx) => v.configure(b, patch(_key), cx);
  return group(t, { id: "g-agent-page", foot: "Used for bot conversations and automations. A new model applies to new conversations; the Home Chat keeps its current one." }, [
    stack(t, "a-agent", "Agent", null, selectBox(v, "pick-agent", v.agents.map((key) => [key, S.agentName(key)]), agent, (key, cx) => v.switchAgent(b, key, cx), t, { w: 250, trigW: 250 })),
    S.driverOf(b) !== "screen" ? stack(t, "a-model", "Model", null, selectBox(v, "pick-model", models, b.model ?? "", pick((model) => ({ model })), t, { w: 250, trigW: 250 })) : null,
    efforts ? stack(t, "a-effort", "Effort", null, selectBox(v, "pick-effort", efforts, b.effort ?? "", pick((effort) => ({ effort })), t, { w: 250, trigW: 250 })) : null,
  ]);
}

function permissionsPage(v, b, t) {
  const modes = S.permissionModes(S.agentOf(b)), asksNone = modes === null, cur = S.permissionChoice(b)?.[0] ?? null;
  const list = asksNone ? ["full"] : modes;
  const choice = (key, icon, title, detail, on, set) => row(t, { id: `perm-${key ?? "same"}`, icon, title, detail, wrap: true, onOpen: asksNone ? undefined : set,
    end: on ? ic("check", 16, t.foreground) : div().size(16) });
  const rows = [
    asksNone ? null : choice(null, null, "Same as chats", "Starts like any new chat, from your chat permission setting.", !cur || !modes.includes(cur), (cx) => v.configure(b, { permission: null }, cx)),
    ...list.map((key) => { const [, label, detail] = S.PERMISSIONS.find(([k]) => k === key); return choice(key, MODE_ICONS[key], label, detail, asksNone || cur === key, (cx) => v.configure(b, { permission: key }, cx)); }),
  ];
  return group(t, { id: "g-perm", foot: asksNone ? undefined : "The starting permission for new sessions. Anything beyond it asks in the session." }, rows);
}

function computerPage(v, b, t) {
  const path = b.home;
  return group(t, { id: "g-comp", foot: "Its connectors, tools and files live on this computer." }, [
    row(t, { id: "c-comp", icon: "laptop", title: "This computer", detail: "This computer" }),
    row(t, { id: "c-folder", icon: "folder", title: "Folder", detail: path.replace(home(), "~"), wrap: false,
      end: h_flex().gap(4).child(small("c-copy", v.copied === "path" ? "Path copied" : "Copy path", t, (cx) => { copy(path); v.copied = "path"; cx.timer.after(1600, (cx) => { v.copied = null; cx.notify(); }); cx.notify(); }))
        .child(small("c-open", "Open", t, () => { exec("open", [path]).catch(() => {}); })) }),
    row(t, { id: "c-export", icon: "upload", title: "Export", detail: v.said ?? "Its soul, picture, skills, notes and schedules (no memory, items or chats).", wrap: true,
      end: small("c-export-go", "Export…", t, (cx) => v.act(cx, async () => { v.said = `Exported to ${(await W.exportBot(b, v.purpose[b.slug] ?? "")).replace(home(), "~")}.`; })) }),
  ]);
}

/** "Today, 12:04 PM · took 3 min · 4 suggestions", or when the first look comes (Orca's lastLookedText). */
function lastLooked(b, s) {
  if (!s.looked) { const next = W.nextLook({ ...b, look: { ...(b.look ?? {}), on: true } }); return next ? `First look: ${dayTime(next)}` : "The first look comes a few hours after your first conversation."; }
  const min = Math.max(1, Math.round((s.took ?? 0) / 60000));
  return [dayTime(s.looked), `took ${min} min`, plural(s.found ?? 0, "suggestion", "suggestions")].join(" · ");
}

function lookAroundPage(v, b, t) {
  const look = W.lookOf(b), s = v.sugg ?? {}, running = v.running?.[b.slug] === "look";
  const head = row(t, { id: "l-on", title: "Look around", detail: look.on ? undefined : "Reads connected apps and projects to suggest next steps. Read-only; it can’t post or change files.", wrap: true,
    end: sw(v, t, "sw-look-page", look.on, (next, cx) => setLook(v, b, next, cx)) });
  const turnedOff = s.turnedOff ? note(t, `Turned off after 10 looks in a row failed. Last: ${s.turnedOff}`, t.ansi1) : null;
  if (!look.on) return v_flex().gap(8).child(group(t, { id: "g-look" }, [head])).when(Boolean(turnedOff), (el) => el.child(turnedOff));
  const every = stack(t, "l-every", "How often", `Each look uses your ${S.agentName(S.agentOf(b))} plan, like a short chat.`,
    selectBox(v, "look-every", W.LOOK_PRESETS.map(([key, label]) => [key, label]), look.every, (key, cx) => meta(v, b, lookPatch(b, { every: key }))(cx), t, { w: 250, trigW: 250 }));
  const weekdays = row(t, { id: "l-weekdays", title: "Weekdays only", end: sw(v, t, "sw-weekdays", look.weekdays, (next, cx) => meta(v, b, lookPatch(b, { weekdays: next }))(cx)) });
  const focus = stack(t, "l-focus", "Look for", "Optional. Leave empty to look for anything waiting on you.",
    h_flex().h(32).px(8).items_center().rounded(6).border_1().border_color(t.input).bg(t.surface).child(Input.new(v.sFocus).w_full().text_size(12.5)));
  const lines = [lastLooked(b, s), ...(s.lastFailure ? [s.lastFailure] : []), "Herdr must be running on this computer."];
  const last = row(t, { id: "l-last", title: "Last looked", wrap: true, detail: v_flex().gap(2).children(lines.map((x, i) => div().text_color(i === 1 && s.lastFailure ? t.ansi1 : t.muted).child(x))),
    end: running ? div().text_size(12).text_color(t.muted).child("Looking…") : small("l-now", "Look now", t, (cx) => (b.paused ? v.tell("Turn the bot on to look around.", cx) : v.background(b, "look", cx))) });
  return group(t, { id: "g-look" }, [head, every, weekdays, focus, last]);
}

function tidyUpPage(v, b, t) {
  const tidy = b.tidy ?? "off", st = v.tidy ?? {}, running = v.running?.[b.slug] === "tidy";
  const head = row(t, { id: "t-on", title: "Memory upkeep", wrap: true,
    detail: tidy !== "off" ? undefined : "Merges repeats, marks facts that changed, files details into topic files and moves old lines to memory/archive.md. Changes memory files only; it can’t post or touch projects.",
    end: sw(v, t, "sw-tidy-page", tidy !== "off", (next, cx) => setTidy(v, b, next ? b.tidyWas ?? "nightly" : "off", cx)) });
  const off = st.turnedOff ? note(t, `Turned off after 10 tidy-ups in a row failed. Last: ${st.turnedOff}`, t.ansi1) : null;
  if (tidy === "off") return v_flex().gap(8).child(group(t, { id: "g-tidy" }, [head])).when(Boolean(off), (el) => el.child(off));
  const every = stack(t, "t-every", "How often", `If this computer is asleep then, it runs once it is awake. Only after nights with new chats. Each tidy-up uses your ${S.agentName(S.agentOf(b))} plan, like a short chat.`,
    selectBox(v, "tidy-every", TIDY_EVERY, tidy, (key, cx) => setTidy(v, b, key, cx), t, { w: 250, trigW: 250 }));
  const lastLine = st.last ? h_flex().gap(4).items_center().child(`${dayTime(st.last)} · ${plural(st.changes ?? 0, "change", "changes")} ·`)
    .child(link("t-review", "Review", t, () => reviewDialog(b.slug))) : "Not yet. The first comes after a night with new chats.";
  const lines = [lastLine, ...(st.note && !st.turnedOff ? [st.note] : []), "Herdr must be running on this computer."];
  const last = row(t, { id: "t-last", title: "Last tidied", wrap: true, detail: v_flex().gap(2).children(lines.map((x) => div().text_color(t.muted).child(x))),
    end: running ? div().text_size(12).text_color(t.muted).child("Tidying…") : small("t-now", "Tidy now", t, (cx) => v.background(b, "tidy", cx)) });
  return v_flex().gap(8).child(group(t, { id: "g-tidy" }, [head, every, last])).when(Boolean(off), (el) => el.child(off));
}

const PAGES = {
  agent: ["Agent", agentPage], permissions: ["Permissions", permissionsPage], computer: ["Computer", computerPage],
  "look-around": ["Look around", lookAroundPage], "tidy-up": ["Memory upkeep", tidyUpPage], tools: ["Tools", toolsPage], skills: ["Skills", skillsPage],
};

/** The Settings tab: the crumb, then the root or the page `v.setPage` names. */
export function settingsTab(v, b, t) {
  const page = PAGES[v.setPage] ? v.setPage : null, [title, draw] = page ? PAGES[page] : [null, rootPage];
  const dialog = page === "tools" ? toolsModals(v, b, t) : null;
  const go = (to, cx) => (to === "exit" ? v.tab("home", cx) : v.openPage(null, cx));
  return v_flex().flex_1().min_h(0).relative()
    .child(crumb(v, b, page, title, t, go))
    .when(Boolean(v.note), (el) => el.child(div().px(14).pt(8).text_size(12).text_color(t.ansi1).child(v.note)))
    .child(v_flex().id("settings-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(14).child(draw(v, b, t)))
    .when(Boolean(dialog), (el) => el.child(dialog));
}

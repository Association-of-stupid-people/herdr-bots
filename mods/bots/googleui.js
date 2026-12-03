// Google inside Add apps (and from a bot's Tools page): set up the owner's Google app, sign in, which accounts and services a bot may use, and the
// Gmail and Calendar triggers. After Orca's renderer/.../bots/google/ (BotGoogleCard, GoogleAccountSettings, GoogleServicePicker,
// GoogleSignInWaiting, GoogleSignInTrouble, google-copy.ts, setup-cards/) with the pasted-address route in place of a loopback port.
// The calls are in google.js; the bot reaches Google through the CLI that file writes.
//
// State on the dialog's `v.ap.g`: { loaded, client, check, accounts, def, picked (the choices ticked), attempt (the sign-in under way), paste (InputState),
// err, busy, note, confirm (an email asked about), tr (the trigger being edited), triggers, who (bot access editor open) }

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, TextareaState, Textarea } from "gpui-base";
import { exec } from "./win.js";
import { pickFiles, readTextFile } from "herdr";
import * as G from "./google.js";
import { ic, spinner, small, pills, dayTime } from "./ui.js";
import { tint, toggle, group, row } from "./controls.js";
import { logo, stepHeader, stepButton, heading, outcome, inputBox, link, pill } from "./appkit.js";

// Only https pages open: an address that came from a server is not trusted to be a web page.
const open = (url) => { if (/^https:\/\//i.test(String(url))) exec("open", [url]).catch(() => {}); };
const copy = (text) => { exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", text]).catch(() => {}); };
const words = (e) => String(e?.message ?? e);
const input = (placeholder, value = "") => { const s = InputState.new({ placeholder, value }); s.on("change", (_e, cx) => cx.notify()); return s; };
const state = (v) => (v.ap.g ??= { loaded: false, client: null, check: null, accounts: [], def: null, picked: ["gmail", "calendar", "files"], attempt: null, paste: null, err: null, busy: false, note: null, confirm: null, tr: null, triggers: [], who: false });

/** Reads the client, the accounts and the bot's rules. */
export async function readGoogle(v, ctx) {
  const g = state(v);
  g.client = await G.readClient(); g.accounts = await G.accounts(); g.def = await G.defaultAccount();
  g.triggers = await G.listTriggers(ctx.bot());
  g.loaded = true;
}
const reread = (v, ctx, cx) => cx.spawn(async (cx) => { try { await readGoogle(v, ctx); } catch {} cx.notify(); });
const run = (v, cx, work, ctx) => { const g = state(v); if (g.busy) return; g.busy = true; g.err = null; cx.notify(); cx.spawn(async (cx) => { try { await work(cx); } catch (e) { g.err = words(e); } g.busy = false; if (ctx) { try { await readGoogle(v, ctx); } catch {} } cx.notify(); }); };
/** Every bot with Google on gets its CLI rewritten (the default account, or an account's removal, changes what it bakes in). */
async function rewrite(ctx) { for (const x of await ctx.bots()) if (x.google === true) { try { await G.writeCli(x); } catch {} } }

// ---- the sign-in ----

function connect(v, ctx, cx, picked, hint) {
  const g = state(v);
  run(v, cx, async (cx) => {
    const attempt = await G.begin(picked, hint);
    g.attempt = attempt; g.paste = input("http://127.0.0.1:53683/google/callback?…"); g.page = "waiting";
    g.paste.on("submit", (_e, cx) => finish(v, ctx, cx));
    open(attempt.authorizeUrl);
  }, ctx);
}
function finish(v, ctx, cx) {
  const g = state(v), text = g.paste?.value().trim();
  if (!text || g.busy) return;
  run(v, cx, async (cx) => {
    const account = await G.finish(g.attempt, text);
    g.attempt = null; g.page = null; g.note = `${account?.email ?? "Your account"} is connected.`;
    const b = ctx.bot();
    if (b.google !== true) await G.setBot(b, { google: true }); else await G.writeCli(b);
    await rewrite(ctx);
    await ctx.refresh(cx);
  }, ctx);
}

// ---- pieces ----

const mark = (t, size = "lg") => logo(t, "google", size);
const check = (t, on) => div().size(16).flex_none().flex().items_center().justify_center().rounded(4).border_1().border_color(on ? t.solid : t.input).bg(on ? t.solid : "#00000000").when(on, (el) => el.child(ic("check", 11, t.solid_foreground)));
const choiceRow = (t, g, [key, label, line]) => {
  const on = g.picked.includes(key);
  return h_flex().id(`gc-${key}`).min_h(48).px(12).py(8).gap(10).items_center().cursor_pointer().hover((s) => s.bg(tint(t.foreground, 0.04)))
    .on_click((_e, cx) => { g.picked = on ? g.picked.filter((k) => k !== key) : G.choices([...g.picked, key]); cx.notify(); })
    .child(check(t, on)).child(v_flex().flex_1().min_w(0).child(div().text_size(13).font_medium().child(label)).child(div().text_size(12).text_color(t.muted).child(line)));
};
const picker = (t, g) => group(t, { id: "g-choices" }, G.CHOICES.map((c) => choiceRow(t, g, c)));
const err = (t, g) => (g.err ? div().pt(8).text_size(12.5).text_color(t.ansi1).child(g.err) : null);

// ---- the pages ----

function setupPage(v, t, ctx) {
  const g = state(v), services = G.choiceServices(g.picked).filter((s) => s !== "contacts").map((s) => G.INFO[s].label).join(", ") || "Gmail";
  const step = (n, key) => {
    const notes = G.stepNotes(key), url = G.stepUrl(key, g.picked, g.client?.projectId);
    return v_flex().id(`gs-${key}`).px(12).py(10).gap(6)
      .child(h_flex().gap(8).items_center().child(div().size(20).flex_none().flex().items_center().justify_center().rounded(10).bg(tint(t.foreground, 0.1)).text_size(11).font_medium().child(String(n)))
        .child(div().flex_1().min_w(0).text_size(13).font_medium().child(G.stepTitle(key, services))).child(stepButton(t, `gs-open-${key}`, "Open", () => open(url), { outline: true, icon: "external-link" })))
      .child(v_flex().pl(28).gap(2).children(notes.map((n2) => div().text_size(12).text_color(t.muted).child(`${n2.replace(/\*\*/g, "")}`))));
  };
  return v_flex().gap(14)
    .child(heading(t, mark(t), "Set up Google", "Your own Google app, once. About 10 minutes."))
    .child(div().text_size(13).text_color(t.muted).child("Google lets a person sign an app in only through a Desktop app client made in Google Cloud. You make one, download its file, and add it here. What each account allows stays on this computer."))
    .child(div().text_size(12.5).font_medium().child("What should your bots use?"))
    .child(picker(t, g))
    .child(group(t, { id: "g-steps", title: "Steps in Google Cloud" }, G.STEP_LIST.map((k, i) => step(i + 1, k))))
    .child(h_flex().gap(8).items_center()
      .child(stepButton(t, "gs-file", g.busy ? "Reading…" : "Add the client file…", (cx) => addFile(v, ctx, cx), { solid: true, disabled: g.busy }))
      .child(div().flex_1().text_size(12).text_color(t.muted).child("The file Google downloads: client_secret_….json")))
    .when(Boolean(g.err), (el) => el.child(err(t, g)));
}
function addFile(v, ctx, cx) {
  const g = state(v);
  run(v, cx, async (cx) => {
    const files = await pickFiles({ prompt: "Choose the Google client file" });
    if (!files?.length) return;
    const text = await readTextFile(files[0]);
    if (text == null) throw new Error("Couldn’t read that file.");
    const p = G.parseClientFile(text);
    if (!p.ok) throw new Error(G.refusalHeadline(p.message));
    await G.saveClient(text);
    g.page = null; g.note = "Your Google app is added.";
  }, ctx);
}

function connectPage(v, t, ctx) {
  const g = state(v), first = g.accounts.length === 0;
  return v_flex().gap(14)
    .child(heading(t, mark(t), first ? "Connect Google" : "Use another account", first ? "Gmail, Calendar and Drive, as you" : "Sign in with Google, through your Google app"))
    .child(div().text_size(12.5).font_medium().child("What should your bots use?"))
    .child(picker(t, g))
    .child(h_flex().gap(8).items_center()
      .child(stepButton(t, "gc-go", g.busy ? "Opening…" : "Sign in to Google", (cx) => connect(v, ctx, cx, g.picked), { solid: true, disabled: g.busy || !g.picked.length }))
      .when(!first, (el) => el.child(stepButton(t, "gc-cancel", "Cancel", (cx) => { g.page = null; cx.notify(); }))))
    .child(div().text_size(12).text_color(t.muted).child("Your browser opens Google’s page. Pick your account and click Allow. The page that follows won’t load: you paste its address back here."))
    .when(Boolean(g.err), (el) => el.child(err(t, g)));
}

function waitingPage(v, t, ctx) {
  const g = state(v);
  const go = (cx) => finish(v, ctx, cx);
  return v_flex().gap(12)
    .child(heading(t, mark(t), "Finish in your browser", "Finish connecting Google in your browser."))
    .child(h_flex().gap(8).items_center().text_size(13).text_color(t.muted).child(spinner(14, t.muted)).child("Pick your account and click Allow. Google may ask you to confirm first: click Continue."))
    .child(div().text_size(12.5).font_medium().child("The page that won’t load"))
    .child(div().text_size(12).text_color(t.muted).child("After you click Allow, the page won’t load. Paste its address here."))
    .child(inputBox(t, g.paste, null, true))
    .child(h_flex().gap(8).items_center()
      .child(stepButton(t, "gw-finish", g.busy ? "Finishing…" : "Finish sign-in", go, { solid: true, disabled: g.busy || !g.paste.value().trim() }))
      .child(stepButton(t, "gw-again", "Open again", () => open(g.attempt.authorizeUrl), { outline: true, icon: "external-link" }))
      .child(stepButton(t, "gw-cancel", "Cancel", (cx) => { g.attempt = null; g.page = null; g.err = null; cx.notify(); })))
    .when(Boolean(g.err), (el) => el.child(err(t, g)))
    .child(h_flex().gap(4).text_size(12).text_color(t.muted).child("Seeing ‘Access blocked’?").child(link(t, "gw-newapp", "Set up a new Google app", (cx) => { g.attempt = null; g.page = "setup"; g.err = null; cx.notify(); })));
}

const FIX = { "turn-on": "Turn on", "allow-again": "Allow again", "copy-for-admin": "Copy for your admin", "check-again": "Check again" };
function face(r) {
  switch (r.state) {
    case "ready": return ["Ready", null];
    case "api-disabled": return ["Turned off in Google Cloud", "turn-on"];
    case "needs-permission": return ["You didn’t allow it", "allow-again"];
    case "blocked-by-admin": return ["Your company’s Google admin blocked it", "copy-for-admin"];
    default: return [r.detail ?? "Couldn’t check", "check-again"];
  }
}
/** One row per thing the account picked (Drive, Docs and Sheets together), each showing its worst state. */
function readiness(account) {
  const rows = new Map();
  for (const r of account.services) {
    const files = ["drive", "docs", "sheets"].includes(r.service), k = files ? "files" : r.service, cur = rows.get(k);
    if (!cur || (cur.r.state === "ready" && r.state !== "ready")) rows.set(k, { key: k, label: files ? "Drive, Docs and Sheets" : G.serviceLabel(r.service), r });
  }
  return [...rows.values()];
}
function fix(v, ctx, account, r, kind, cx) {
  const g = state(v);
  if (kind === "turn-on") open(r.enableUrl ?? G.apiEnableUrl(r.service, account.projectId));
  else if (kind === "allow-again") connect(v, ctx, cx, account.choices, account.email);
  else if (kind === "copy-for-admin") { copy(G.adminRequest(account.clientId ?? g.client?.clientId ?? "")); g.note = "Copied. Send it to your Google admin."; cx.notify(); }
  else run(v, cx, async () => { await G.checkAccount(account.email); }, ctx);
}

function accountBlock(v, t, ctx, a) {
  const g = state(v), isDef = (g.def ?? "").toLowerCase() === a.email.toLowerCase(), rows = readiness(a);
  const asking = g.confirm === a.email;
  const head = h_flex().id(`ga-${a.email}`).min_h(44).px(12).py(8).gap(10).items_center()
    .child(v_flex().flex_1().min_w(0).child(h_flex().gap(6).items_center().child(div().truncate().text_size(13).font_medium().child(a.email))
      .when(isDef && g.accounts.length > 1, (el) => el.child(div().flex_none().px(6).rounded(4).bg(tint(t.foreground, 0.08)).text_size(10.5).text_color(t.muted).child("Default"))))
      .child(div().text_size(12).text_color(a.status === "connected" ? t.muted : t.ansi1).child(a.status === "connected" ? `Connected${a.checkedAt ? ` · checked ${dayTime(a.checkedAt)}` : ""}` : a.reason ?? "Signed out by Google")))
    .child(h_flex().gap(4).flex_none()
      .when(a.status !== "connected", (el) => el.child(small(`ga-re-${a.email}`, "Reconnect", t, (cx) => connect(v, ctx, cx, a.choices, a.email))))
      .when(a.status === "connected" && !isDef && g.accounts.length > 1, (el) => el.child(small(`ga-def-${a.email}`, "Set as default", t, (cx) => run(v, cx, async () => { await G.setDefaultAccount(a.email); await rewrite(ctx); }, ctx))))
      .child(small(`ga-rm-${a.email}`, "Disconnect", t, (cx) => { g.confirm = asking ? null : a.email; cx.notify(); })));
  const next = g.accounts.find((x) => x.email !== a.email && x.status === "connected");
  const ask = asking ? v_flex().px(12).pb(10).gap(6)
    .child(div().text_size(12.5).font_medium().child(`Disconnect ${a.email}?`))
    .child(div().text_size(12).text_color(t.muted).child(`Bots stop using this account here.${isDef && next ? ` ${next.email} becomes the default.` : ""}`))
    .child(h_flex().gap(6).child(small(`ga-rm1-${a.email}`, "Remove from this computer", t, (cx) => disconnect(v, ctx, a.email, false, cx)))
      .child(small(`ga-rm2-${a.email}`, "Remove and revoke at Google", t, (cx) => disconnect(v, ctx, a.email, true, cx)))
      .child(small(`ga-rm3-${a.email}`, "Cancel", t, (cx) => { g.confirm = null; cx.notify(); }))) : null;
  const list = a.status === "connected" ? v_flex().px(12).pb(8).gap(4).children(rows.map(({ key, label, r }) => { const [text, kind] = face(r); return h_flex().id(`gr-${a.email}-${key}`).min_h(24).gap(8).items_center().text_size(12.5)
    .child(ic(r.state === "ready" ? "circle-check" : "triangle-alert", 13, r.state === "ready" ? "#16a34a" : "#f97316")).child(div().flex_none().font_medium().child(label)).child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(text))
    .when(Boolean(kind), (el) => el.child(small(`gf-${a.email}-${key}`, FIX[kind], t, (cx) => fix(v, ctx, a, r, kind, cx)))); })) : null;
  return v_flex().child(head).when(Boolean(ask), (el) => el.child(ask)).when(Boolean(list), (el) => el.child(list));
}
function disconnect(v, ctx, email, revoke, cx) {
  const g = state(v);
  run(v, cx, async () => {
    await G.disconnect(email, revoke);
    g.confirm = null;
    const b = ctx.bot(), left = (await G.accounts()).length;
    if (!left && b.google === true) await G.setBot(b, { google: false, googleAccounts: undefined });
    await rewrite(ctx);
    g.note = `${email} is disconnected.`;
  }, ctx);
}

// ---- who may use which accounts ----

function botCard(v, t, ctx) {
  const g = state(v), b = ctx.bot(), on = b.google === true, access = G.accessOf(b), connected = g.accounts.filter((a) => a.status === "connected");
  const toggleRow = row(t, { id: "gb-on", title: `Let ${b.name} use Google`, detail: on ? "It can search mail, read your calendar and files, and more, as you. Anyone who can ask it can use it." : "Off: it has no access to your Google account.",
    end: toggle("gb-switch", on, t, (next, cx) => run(v, cx, async () => { if (next && !connected.length) throw new Error("Connect a Google account first."); await G.setBot(b, { google: next }); }, ctx)) });
  const every = access.kind === "all";
  const accountsRow = on && connected.length > 1 ? v_flex().id("gb-accounts").px(12).py(10).gap(6)
    .child(div().text_size(13).font_medium().child(`Accounts ${b.name} can use`))
    .child(pills("gb-who", [["all", "Every account"], ["some", "Only some"]], every ? "all" : "some", t, (k, cx) => run(v, cx, async () => {
      await G.setBot(b, { googleAccounts: k === "all" ? undefined : (b.googleAccounts ?? [g.def ?? connected[0].email]).map((e) => e) });
    }, ctx)))
    .when(!every, (el) => el.child(v_flex().gap(2).children(connected.map((a) => {
      const own = access.accounts.includes(a.email.toLowerCase());
      return h_flex().id(`gb-a-${a.email}`).min_h(28).gap(8).items_center().cursor_pointer().on_click((_e, cx) => run(v, cx, async () => {
        const list = own ? access.accounts.filter((e) => e !== a.email.toLowerCase()) : [...access.accounts, a.email.toLowerCase()];
        await G.setBot(b, { googleAccounts: list });
      }, ctx)).child(check(t, own)).child(div().text_size(12.5).child(a.email));
    })))) : null;
  return group(t, { id: "g-bot", title: "Who can use it" }, [toggleRow, accountsRow]);
}

// ---- triggers ----

const BLANK = (g) => ({ id: null, name: input("Name, like “Mail from my boss”"), prompt: (() => { const s = TextareaState.new({ placeholder: "What should it do? It is told what happened.", value: "" }); s.set_auto_grow(3, 8); s.on("change", (_e, cx) => cx.notify()); return s; })(),
  source: "gmail", from: input("boss@company.com, example.org"), to: input("me@company.com"), subject: input("Text in the subject"), label: input("A Gmail label"), calendar: input("Primary calendar"), minutes: input("10", "10"),
  account: "", enabled: true, err: null });
function editTrigger(g, rule) {
  const f = BLANK(g);
  if (rule) { f.id = rule.id; f.name.set_value(rule.name); f.prompt.set_value(rule.prompt); f.source = rule.source; f.from.set_value((rule.from ?? []).join(", ")); f.to.set_value((rule.to ?? []).join(", ")); f.subject.set_value(rule.subject ?? "");
    f.label.set_value(rule.label ?? ""); f.calendar.set_value(rule.calendar ?? ""); f.minutes.set_value(String(rule.minutesBefore ?? 10)); f.account = rule.account ?? ""; f.enabled = rule.enabled !== false; }
  g.tr = f;
}
const list = (text) => text.split(",").map((x) => x.trim()).filter(Boolean);
function saveTrigger(v, ctx, cx) {
  const g = state(v), f = g.tr, b = ctx.bot();
  const rule = { id: f.id ?? `t${Date.now().toString(36)}`, name: f.name.value().trim(), prompt: f.prompt.value().trim(), enabled: f.enabled, source: f.source, ...(f.account ? { account: f.account } : {}),
    ...(f.source === "gmail" ? { from: list(f.from.value()), to: list(f.to.value()), ...(f.subject.value().trim() ? { subject: f.subject.value().trim() } : {}), ...(f.label.value().trim() ? { label: f.label.value().trim() } : {}) }
      : { ...(f.calendar.value().trim() ? { calendar: f.calendar.value().trim() } : {}), minutesBefore: Number(f.minutes.value().trim()) }) };
  const bad = G.triggerProblem(rule);
  if (bad) { f.err = bad; cx.notify(); return; }
  run(v, cx, async () => { const all = await G.listTriggers(b); await G.saveTriggers(b, f.id ? all.map((r) => (r.id === f.id ? rule : r)) : [...all, rule]); g.tr = null; }, ctx);
}
function triggerEditor(v, t, ctx) {
  const g = state(v), f = g.tr, connected = g.accounts.filter((a) => a.status === "connected");
  const lab = (text, el, hint) => v_flex().gap(4).child(div().text_size(12).font_medium().child(text)).child(el).when(Boolean(hint), (x) => x.child(div().text_size(11.5).text_color(t.muted).child(hint)));
  return v_flex().id("gt-edit").p(12).gap(10)
    .child(lab("Name", inputBox(t, f.name)))
    .child(lab("When", pills("gt-src", [["gmail", "A new email"], ["calendar", "A meeting is about to start"]], f.source, t, (k, cx) => { f.source = k; cx.notify(); })))
    .when(f.source === "gmail", (el) => el.child(lab("From", inputBox(t, f.from), "Addresses or domains, separated by commas. Only mail that passed Gmail’s sender check counts."))
      .child(lab("To", inputBox(t, f.to))).child(lab("Subject contains", inputBox(t, f.subject))).child(lab("Label", inputBox(t, f.label))))
    .when(f.source === "calendar", (el) => el.child(lab("Calendar", inputBox(t, f.calendar), "A calendar id. Empty is the account’s primary calendar."))
      .child(lab("Minutes before it starts", inputBox(t, f.minutes, 90))))
    .when(connected.length > 1, (el) => el.child(lab("Account", pills("gt-acc", [["", "The bot’s default"], ...connected.map((a) => [a.email, a.email])], f.account, t, (k, cx) => { f.account = k; cx.notify(); }))))
    .child(lab("What it should do", div().p(10).rounded(8).border_1().border_color(t.input).bg(t.background).child(Textarea.new(f.prompt).w_full().text_size(13))))
    .when(Boolean(f.err), (el) => el.child(div().text_size(12.5).text_color(t.ansi1).child(f.err)))
    .child(h_flex().gap(8).justify_end().child(stepButton(t, "gt-cancel", "Cancel", (cx) => { g.tr = null; cx.notify(); })).child(stepButton(t, "gt-save", g.busy ? "Saving…" : "Save", (cx) => saveTrigger(v, ctx, cx), { solid: true, disabled: g.busy })));
}
function triggersCard(v, t, ctx) {
  const g = state(v), b = ctx.bot(), on = b.google === true;
  const rows = g.triggers.map((r) => row(t, { id: `gt-${r.id}`, icon: r.source === "calendar" ? "calendar" : "mail", title: r.name, detail: G.triggerSummary(r), onOpen: (cx) => { editTrigger(g, r); cx.notify(); },
    end: h_flex().gap(6).items_center().child(toggle(`gt-on-${r.id}`, r.enabled !== false, t, (next, cx) => run(v, cx, async () => { await G.saveTriggers(b, (await G.listTriggers(b)).map((x) => (x.id === r.id ? { ...x, enabled: next } : x))); }, ctx)))
      .child(small(`gt-del-${r.id}`, "Remove", t, (cx) => run(v, cx, async () => { await G.saveTriggers(b, (await G.listTriggers(b)).filter((x) => x.id !== r.id)); }, ctx))) }));
  return group(t, { id: "g-triggers", title: "Triggers", foot: on ? "Herdr looks at Gmail and Calendar about once a minute while it is open, and tells the bot in its Home Chat, like an automation run." : `Turn Google on for ${b.name} to use triggers.` },
    [...rows, g.tr ? triggerEditor(v, t, ctx) : row(t, { id: "gt-add", icon: "plus", title: "Add a trigger", detail: "Start the bot on a new email or an upcoming meeting", onOpen: on ? (cx) => { editTrigger(g, null); cx.notify(); } : undefined, end: on ? undefined : div() })]);
}

// ---- the app's own key ----

function appCard(v, t, ctx) {
  const g = state(v), c = g.client;
  return group(t, { id: "g-app", title: "Google app" }, [
    row(t, { id: "ga-info", icon: "plug", title: "Your team’s Google app is added", detail: `${c.projectId ?? "Desktop app"} · ${c.clientId.slice(0, 18)}…${g.check === "gone" ? " · Google no longer knows this key" : g.check === "works" ? " · works" : ""}`,
      end: h_flex().gap(4).child(small("ga-check", "Check key", t, (cx) => run(v, cx, async () => { g.check = await G.checkClient(c); }, ctx)))
        .child(small("ga-share", "Share setup", t, (cx) => run(v, cx, async () => { copy(await G.exportClient()); g.note = "Copied the client file. Keep it private."; }, ctx)))
        .child(small("ga-new", "Replace", t, (cx) => { g.page = "setup"; cx.notify(); })) })]);
}

/** The Google step of the Add apps dialog. */
export function renderGoogle(v, t, ctx) {
  const g = state(v);
  const body = !g.loaded ? h_flex().gap(8).items_center().text_color(t.muted).child(spinner(14, t.muted)).child("Reading Google…")
    : g.attempt ? waitingPage(v, t, ctx)
    : !g.client || g.page === "setup" ? setupPage(v, t, ctx)
    : g.page === "connect" || !g.accounts.length ? connectPage(v, t, ctx)
    : v_flex().gap(14)
      .child(heading(t, mark(t), "Google", "Gmail, Calendar and Drive, as you"))
      .when(Boolean(g.note), (el) => el.child(div().text_size(12.5).text_color(t.muted).child(g.note)))
      .when(Boolean(g.err), (el) => el.child(err(t, g)))
      .child(botCard(v, t, ctx))
      .child(group(t, { id: "g-accounts", title: "Accounts", action: small("g-add", "Use another account", t, (cx) => { g.page = "connect"; g.err = null; cx.notify(); }) }, g.accounts.map((a) => accountBlock(v, t, ctx, a))))
      .child(triggersCard(v, t, ctx))
      .child(appCard(v, t, ctx))
      .child(div().px(4).text_size(11.5).text_color(t.muted).child("Herdr keeps each account’s sign-in in a file on this computer, outside the bots’ folders; this app has no keychain. A bot reaches Google through a small command Herdr writes into its folder."));
  return v_flex().size_full().child(stepHeader(t, { back: (cx) => { if (g.attempt || g.page) { g.attempt = null; g.page = null; g.err = null; } else { v.ap.step = null; } cx.notify(); }, close: ctx.close }))
    .child(v_flex().id("google-body").flex_1().min_h(0).overflow_y_scrollbar().px(24).pb(24).child(body));
}
export { outcome, pill };

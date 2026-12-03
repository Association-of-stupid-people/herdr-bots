// "Add apps" for a bot's tools: Orca's catalog dialog (renderer/.../bots/apps/BotAppsCatalog.tsx, AppsCatalogFrame.tsx, BotAppsChips.tsx, BotAppsList.tsx,
// BotAppsRows.tsx, BotAppRow.tsx, BotAppsAdded.tsx, BotAppUrlStep.tsx, BotAppUrlVariableForm.tsx, BotAppToolSignIn.tsx). Apps with a URL are added to the bot's
// tools (store.js), which every agent it runs on reads; a sign-in is toolauth.js; Google is google.js and googleui.js; Composio is composio.js and composioui.js;
// Linear is the owner's API key as the Linear MCP server's Authorization header. The dialog is the overlay role "apps" (dialogs.js).
//
// State on the dialog's `v.ap`: { slug, b (the bot), bots, view ("all" | "mine" | a category id | "composio" | "catalog"), q (the search), tools (the bot's own, store.js listTools),
// auth ({ tool: state }, toolauth.js), step (null, or { kind, ... }: "app" { app, name, url, phase: "form" | "adding" | "signing" | "failed" | "done" | "elsewhere", value, paste, attempt, err },
// "url" { text, err, busy }, "linear" { key, err, busy }, "google", "composio-key", "composio-wait", "composio-done", "composio-manage"), note, ctx }.
// Whatever it changes is announced on shared "bots.tools" { slug, n } so the Settings Tools page of the open view reads its list again.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { exec, IS_WINDOWS } from "./win.js";
import { props, closeOverlay, openOverlay, setShared } from "herdr";
import * as S from "./store.js";
import * as T from "./toolauth.js";
import * as C from "./composio.js";
import * as Co from "./composioui.js";
import { renderGoogle, readGoogle } from "./googleui.js";
import { parseServers } from "./toolparse.js";
import { APPS, CATEGORIES, categoryName, matches, appUrl, appHost, appTag, appOfTool, markOf } from "./appdata.js";
import { ic, spinner, small } from "./ui.js";
import { tint } from "./controls.js";
import { logo, iconTile, toolLogo, withBadge, pill, stepButton, stepHeader, heading, outcome, inputBox, caption, link } from "./appkit.js";

// Only https pages open: an address that came from a server is not trusted to be a web page.
const open = (url) => { if (/^https:\/\//i.test(String(url))) exec("open", [url]).catch(() => {}); };
const words = (e) => String(e?.message ?? e);
const input = (placeholder, value = "") => { const s = InputState.new({ placeholder, value }); s.on("change", (_e, cx) => cx.notify()); return s; };
export const LINEAR = "https://mcp.linear.app/mcp";
const KEYS_PAGE = "https://linear.app/settings/account/security";

/** Opens the dialog for a bot; `{ app: "google" }` goes straight to Google, `{ tool }` to that tool's sign-in. */
export const openApps = (b, opts = {}) => openOverlay({ mod: "bots", props: { role: "apps", slug: b.slug, app: opts.app ?? null, tool: opts.tool ?? null }, kind: "dialog", width: 920, height: 640 });

// ---- starting ----

export function initApps(v, cx) {
  const p = props() ?? {};
  const a = (v.ap = { slug: p.slug, b: null, bots: [], view: "all", q: InputState.new({ placeholder: "Search apps", value: "" }), tools: [], auth: {}, step: null, note: null, loaded: false, ctx: null });
  a.q.on("change", (_e, cx) => cx.notify());
  a.q.on("submit", (_e, cx) => { if (a.view === "catalog") Co.loadCatalog(v, cx, true); });
  a.ctx = {
    bot: () => a.b, bots: () => a.bots, close: () => closeOverlay(props()?.overlay),
    reload: (cx) => reload(v, cx), refresh: (cx) => reload(v, cx),
    grid, manage: (cx) => { a.step = { kind: "composio-manage" }; cx.notify(); },
  };
  if (p.app === "google") a.step = { kind: "google" };
  cx.spawn(async (cx) => {
    try { await load(v); } catch (e) { a.note = words(e); }
    const x = a.tools.find((t) => t.name === p.tool);
    if (x) {
      const app = appOfTool(x.name, x.what) ?? { id: x.name, name: x.name, route: "mcp", signIn: x.remote ? "browser" : "none" };
      a.step = { kind: "app", app, phase: "manage", name: x.name, url: x.what, err: null };
    }
    a.loaded = true;
    cx.notify();
    if (p.app === "google") { try { await readGoogle(v, a.ctx); } catch {} cx.notify(); }
    try { await Co.readComposio(v, a.b); } catch {}
    cx.notify();
  });
}
async function load(v) {
  const a = v.ap;
  a.bots = await S.listBots();
  a.b = a.bots.find((x) => x.slug === a.slug) ?? null;
  if (!a.b) throw new Error("That bot is gone.");
  a.tools = await S.listTools(a.b);
  a.auth = await T.states(a.b);
}
/** Reads the bot's tools again and tells the Settings page. */
async function reload(v, cx) {
  const a = v.ap;
  try { await load(v); } catch (e) { a.note = words(e); }
  try { await Co.readComposio(v, a.b); } catch {}
  setShared("bots.tools", { slug: a.slug, n: Date.now() });
  cx.notify();
}

// ---- what is added ----

const toolOf = (a, app) => a.tools.find((x) => x.remote && appOfTool(x.name, x.what)?.id === app.id) ?? null;
const googleOn = (a) => a.b?.google === true;
const linearOf = (a) => a.tools.find((x) => x.name === "linear" && x.what === LINEAR) ?? null;
const isAdded = (a, app) => (app.route === "google" ? googleOn(a) : app.route === "linear" ? Boolean(linearOf(a)) : Boolean(toolOf(a, app)));
/** The words under a tool that has a sign-in kept: from toolauth.js state. */
function signInWords(a, app, tool) {
  if (!tool || app.signIn === "none") return null;
  const s = a.auth[tool.name];
  return s === "signed-in" ? "Signed in" : s === "limited" ? "Signed in (ends soon)" : s === "lost" ? "Sign-in ended" : s === "signed-out" ? "Signed out" : "Not signed in";
}
const problem = (a, app, tool) => { const s = tool && app.signIn !== "none" ? a.auth[tool.name] : "ok"; return s !== "signed-in" && s !== "limited" && s !== "ok"; };

// ---- adding a URL app ----

/** Adds the app's server to the bot and, if it signs in with a browser, goes on to the sign-in. `app` { id, name, route: "mcp", signIn, url? }. */
async function addMcp(v, cx, app, url) {
  const a = v.ap, st = { kind: "app", app, url, phase: "adding", err: null, name: app.id };
  a.step = st;
  cx.notify();
  try {
    const names = await S.addServers(a.b, [{ name: app.id, url }]);
    st.name = names[0];
    await reload(v, cx);
    if (app.signIn === "none") { st.phase = "done"; return cx.notify(); }
    await beginSignIn(v, cx, st);
  } catch (e) { st.phase = "failed"; st.err = words(e); cx.notify(); }
}
async function beginSignIn(v, cx, st) {
  const a = v.ap;
  st.phase = "signing"; st.err = null; st.paste = input("http://127.0.0.1:53682/callback?…"); st.attempt = null;
  st.paste.on("submit", (_e, cx) => finishBg(v, cx, st));
  cx.notify();
  try {
    st.attempt = await T.begin(a.b, st.name, st.url);
    open(st.attempt.authorizeUrl);
  } catch (e) {
    if (e instanceof T.SignInError && e.code === "none") st.phase = "done";
    else if (e instanceof T.SignInError && e.code === "unsupported") st.phase = "elsewhere";
    else { st.phase = "failed"; st.err = words(e); }
  }
  cx.notify();
}
async function finishSignIn(v, cx, st) {
  const a = v.ap, text = st.paste?.value().trim();
  if (!text || st.busy || !st.attempt) return;
  st.busy = true; st.err = null; cx.notify();
  try { await T.finish(a.b, st.attempt, text); await reload(v, cx); st.phase = "done"; }
  catch (e) { st.err = words(e); if (e instanceof T.SignInError && e.code === "expired") st.phase = "failed"; }
  st.busy = false;
  cx.notify();
}
async function removeMcp(v, cx, name) {
  const a = v.ap;
  try { await S.removeTool(a.b, name); await T.forget(a.b, name); } catch (e) { a.note = words(e); }
  a.step = null;
  await reload(v, cx);
}

// Handlers run these in their own spawn: the work awaits, and a click's cx must not live across an await.
const bg = (work) => (v, cx, ...rest) => { cx.spawn((cx) => work(v, cx, ...rest)); };
async function signOut(v, cx, name) { await T.signOut(v.ap.b, name); await reload(v, cx); }
const addBg = bg(addMcp), beginBg = bg(beginSignIn), finishBg = bg(finishSignIn), removeBg = bg(removeMcp), signOutBg = bg(signOut);

// ---- the rows ----

/** Rows in two columns (one when the dialog is narrow). */
function grid(items) {
  const rows = [];
  for (let i = 0; i < items.length; i += 2) rows.push(h_flex().gap(8).items_start().children([div().flex_1().min_w(0).child(items[i]), div().flex_1().min_w(0).when(Boolean(items[i + 1]), (el) => el.child(items[i + 1]))]));
  return v_flex().gap(2).px(0).children(rows);
}
function appRow(v, t, app) {
  const a = v.ap, added = isAdded(a, app), tool = app.route === "mcp" ? toolOf(a, app) : null, bad = added && app.route === "mcp" && problem(a, app, tool);
  const tag = tool ? appTag(app, tool.what) : null;
  const line = added ? (app.route === "google" ? "On for this bot" : app.route === "linear" ? "Signed in with your key" : signInWords(a, app, tool) ?? app.line) : app.line;
  const go = (cx) => { a.step = stepFor(v, app, cx); cx.notify(); };
  return h_flex().id(`app-${app.id}`).h(60).px(8).gap(12).items_center().min_w(0).rounded(8).hover((s) => s.bg(tint(t.foreground, 0.04)))
    .child(withBadge(logo(t, app.id), added && !bad ? "added" : null, t, true))
    .child(v_flex().flex_1().min_w(0)
      .child(h_flex().gap(6).items_center().min_w(0).child(div().truncate().text_size(13.5).font_medium().child(app.name))
        .when(Boolean(tag), (el) => el.child(div().flex_none().px(6).rounded(4).bg(tint(t.foreground, 0.08)).text_size(10.5).text_color(t.muted).child(tag))))
      .child(div().truncate().text_size(12).text_color(bad ? "#f97316" : t.muted).child(line)))
    .child(pill(t, `app-go-${app.id}`, added ? "Manage" : app.route === "google" ? "Set up" : "Add", go));
}
/** The step an app's Add or Manage opens. */
function stepFor(v, app, cx) {
  const a = v.ap;
  if (app.route === "google") { readGoogle(v, a.ctx).then(() => cx.notify()).catch(() => {}); return { kind: "google" }; }
  if (app.route === "linear") return { kind: "linear", key: (() => { const k = input("lin_api_…"); k.set_masked(true); return k; })(), err: null, busy: false };
  const tool = toolOf(a, app);
  return { kind: "app", app, phase: tool ? "manage" : "form", name: tool?.name ?? app.id, url: tool?.what ?? null,
    value: app.variable ? input(app.variable.placeholder ?? app.variable.default, "") : null, choice: app.variable?.choices ? app.variable.default : null, err: null };
}
/** A tool with no app of its own, as a row of the added list. */
function toolRow(v, t, x) {
  const a = v.ap, s = a.auth[x.name], bad = s === "lost" || s === "signed-out";
  return h_flex().id(`added-${x.name}`).h(60).px(8).gap(12).items_center().min_w(0).rounded(8).hover((s2) => s2.bg(tint(t.foreground, 0.04)))
    .child(toolLogo(t, x.name, x.what, "catalog"))
    .child(v_flex().flex_1().min_w(0).child(div().truncate().text_size(13.5).font_medium().child(x.name))
      .child(div().truncate().text_size(12).text_color(bad ? "#f97316" : t.muted).child(s === "lost" ? "Sign-in ended" : s === "signed-out" ? "Signed out" : x.what)))
    .child(pill(t, `added-m-${x.name}`, "Manage", (cx) => { a.step = { kind: "app", app: { id: x.name, name: x.name, route: "mcp", signIn: x.remote ? "browser" : "none" }, phase: "manage", name: x.name, url: x.what, err: null }; cx.notify(); }));
}

// ---- the list ----

const chip = (t, id, text, on, pick) => h_flex().id(`chip-${id}`).h(28).px(12).flex_none().items_center().rounded(14).text_size(12.5).font_medium().cursor_pointer()
  .bg(on ? t.solid : tint(t.foreground, 0.08)).text_color(on ? t.solid_foreground : t.foreground).hover((s) => s.opacity(0.85)).on_click((_e, cx) => pick(cx)).child(text);

function addedCount(a) {
  const own = a.tools.filter((x) => x.name !== C.TOOL).length;
  return own + (googleOn(a) ? 1 : 0) + (a.tools.some((x) => x.name === C.TOOL) ? 1 : 0);
}
function list(v, t) {
  const a = v.ap, q = a.q.value().trim(), ctx = a.ctx;
  if (!a.loaded) return h_flex().p(24).gap(8).items_center().text_color(t.muted).child(spinner(14, t.muted)).child("Reading its tools…");
  if (a.view === "catalog") return Co.catalog(v, t, ctx);
  if (a.view === "mine") {
    const known = new Set(APPS.filter((x) => isAdded(a, x)).map((x) => x.id));
    const apps = APPS.filter((x) => known.has(x.id) && matches(q, x.name, x.line)).map((x) => appRow(v, t, x));
    const used = new Set(APPS.map((x) => toolOf(a, x)?.name).filter(Boolean).concat([C.TOOL, "linear"]));
    const rest = a.tools.filter((x) => !used.has(x.name) && matches(q, x.name, x.what)).map((x) => toolRow(v, t, x));
    const composio = a.tools.some((x) => x.name === C.TOOL) && matches(q, "composio") ? [composioRow(v, t)] : [];
    const all = [...apps, ...composio, ...rest];
    return v_flex().child(caption(t, "Added", all.length)).child(all.length ? grid(all) : empty(t, "Nothing added yet.", "Pick an app from the list."));
  }
  const shown = APPS.filter((x) => (a.view === "all" || a.view === x.category) && matches(q, x.name, x.line, x.id));
  const composio = a.view === "all" || a.view === "composio";
  const inComposio = composio ? Co.section(v, t, ctx, a.view === "all" && !q) : null;
  const url = matches(q, "add by url", "custom", "mcp", "server");
  if (a.view === "composio") return v_flex().child(inComposio);
  const rows = [...shown.map((x) => appRow(v, t, x)), ...(a.view === "all" && url ? [urlRow(v, t)] : [])];
  return v_flex()
    .when(rows.length > 0, (el) => el.child(caption(t, a.view === "all" ? (q ? "Apps" : "All apps") : categoryName(a.view), shown.length)).child(grid(rows)))
    .when(Boolean(inComposio), (el) => el.child(inComposio))
    .when(!rows.length && !inComposio, (el) => el.child(empty(t, `No apps match “${q}”.`, "Try another word, or add a server by its URL.")));
}
const empty = (t, title, line) => v_flex().items_center().p(32).gap(4).child(div().text_size(14).font_medium().child(title)).child(div().text_size(12.5).text_color(t.muted).child(line));
function urlRow(v, t) {
  const a = v.ap;
  return h_flex().id("app-url").h(60).px(8).gap(12).items_center().min_w(0).rounded(8).hover((s) => s.bg(tint(t.foreground, 0.04)))
    .child(iconTile(t, "link-2", "catalog"))
    .child(v_flex().flex_1().min_w(0).child(div().truncate().text_size(13.5).font_medium().child("Add by URL")).child(div().truncate().text_size(12).text_color(t.muted).child("Any server that speaks MCP over HTTP")))
    .child(pill(t, "app-url-go", "Add", (cx) => { a.step = { kind: "url", text: input("https://example.com/mcp"), err: null, busy: false }; cx.notify(); }));
}
function composioRow(v, t) {
  const a = v.ap;
  return h_flex().id("app-composio").h(60).px(8).gap(12).items_center().min_w(0).rounded(8).hover((s) => s.bg(tint(t.foreground, 0.04)))
    .child(withBadge(logo(t, "composio"), "added", t, true))
    .child(v_flex().flex_1().min_w(0).child(div().truncate().text_size(13.5).font_medium().child("Composio")).child(div().truncate().text_size(12).text_color(t.muted).child(`${a.cx?.conns?.length ?? 0} apps signed in`)))
    .child(pill(t, "app-composio-m", "Manage", (cx) => { a.step = { kind: "composio-manage" }; cx.notify(); }));
}

// ---- the steps ----

const back = (v) => (cx) => { v.ap.step = null; cx.notify(); };

function variableForm(v, t, st) {
  const app = st.app, vr = app.variable;
  const chosen = vr.choices ? vr.choices.find((c) => c.value === st.choice) : null;
  return v_flex().gap(8)
    .child(div().text_size(12.5).font_medium().child(vr.label))
    .when(Boolean(vr.choices), (el) => el.child(h_flex().flex_wrap().gap(6).children(vr.choices.map((c) => chip(t, `${app.id}-${c.value}`, `${c.name} · ${c.place}`, st.choice === c.value, (cx) => { st.choice = c.value; cx.notify(); })))))
    .when(!vr.choices, (el) => el.child(inputBox(t, st.value, null, true)).child(div().text_size(12).text_color(t.muted).child(vr.hint ?? "")))
    .when(Boolean(chosen), (el) => el.child(div().text_size(12).text_color(t.muted).child(`Server: ${appUrl(app, chosen.value)}`)));
}
/** The URL the form describes, or null with the reason in `st.err`. */
function formUrl(st) {
  const app = st.app, vr = app.variable;
  if (!vr) return app.url;
  if (vr.choices) return appUrl(app, st.choice);
  const host = appHost(st.value.value());
  if (host === null) { st.err = "That isn’t a host name. Enter something like gitlab.example.com."; return null; }
  st.err = null;
  return appUrl(app, host);
}

function appStep(v, t) {
  const a = v.ap, st = a.step, app = st.app, b = a.b, mark = (size = "lg") => (app.route === "mcp" && markOf(app.id) ? logo(t, app.id, size) : toolLogo(t, app.name, st.url, size));
  const close = a.ctx.close;
  if (st.phase === "form") {
    return v_flex().size_full().child(stepHeader(t, { back: back(v), close }))
      .child(v_flex().flex_1().min_h(0).px(24).pb(24)
        .child(heading(t, mark(), `Add ${app.name}`, app.line))
        .when(Boolean(app.variable), (el) => el.child(variableForm(v, t, st)))
        .when(!app.variable, (el) => el.child(div().text_size(13).text_color(t.muted).child(app.signIn === "none" ? `${app.name} needs no sign-in. ${b.name} gets it at ${app.url}.` : `${b.name} gets ${app.name} at ${app.url}. You sign in on ${app.name}’s page next.`)))
        .when(Boolean(st.err), (el) => el.child(div().pt(8).text_size(12.5).text_color(t.ansi1).child(st.err)))
        .child(h_flex().pt(18).gap(8).justify_end().child(stepButton(t, "app-cancel", "Cancel", back(v)))
          .child(stepButton(t, "app-add", "Add", (cx) => { const url = formUrl(st); if (url) addBg(v, cx, app, url); else cx.notify(); }, { solid: true }))));
  }
  if (st.phase === "adding") return v_flex().size_full().child(stepHeader(t, { close })).child(outcome(t, { mark: mark(), badge: "waiting", title: `Adding ${app.name}…`, line: `To ${b.name}’s tools.` }));
  if (st.phase === "signing") {
    const go = (cx) => finishBg(v, cx, st);
    return v_flex().size_full().child(stepHeader(t, { back: back(v), backLabel: "Later", close }))
      .child(v_flex().id("app-sign").flex_1().min_h(0).overflow_y_scrollbar().px(24).pb(24)
        .child(heading(t, withBadge(mark(), st.attempt ? null : "waiting", t), `Sign in to ${app.name}`, "Your browser opens its sign-in page."))
        .when(!st.attempt, (el) => el.child(h_flex().gap(8).items_center().text_size(13).text_color(t.muted).child(spinner(14, t.muted)).child("Finding its sign-in…")))
        .when(Boolean(st.attempt), (el) => el
          .child(div().text_size(13).text_color(t.muted).child("Sign in and allow access. The page that follows won’t load: copy its address from the browser’s address bar and paste it here."))
          .child(div().pt(12).pb(6).text_size(12.5).font_medium().child("The page that won’t load"))
          .child(inputBox(t, st.paste, null, true))
          .when(Boolean(st.err), (x) => x.child(div().pt(8).text_size(12.5).text_color(t.ansi1).child(st.err)))
          .child(h_flex().pt(14).gap(8).items_center().child(stepButton(t, "sign-finish", st.busy ? "Finishing…" : "Finish sign-in", go, { solid: true, disabled: st.busy || !st.paste.value().trim() }))
            .child(stepButton(t, "sign-again", "Open again", () => open(st.attempt.authorizeUrl), { outline: true, icon: "external-link" }))
            .child(div().flex_1()).child(link(t, "sign-later", "Do it later", back(v))))));
  }
  if (st.phase === "done") return v_flex().size_full().child(stepHeader(t, { close })).child(outcome(t, { mark: mark(), badge: "done", title: `${app.name} is on ${b.name}`, line: `${b.name} can use its tools from its next turn.`, actions: [stepButton(t, "app-done", "Done", close, { solid: true })] }));
  if (st.phase === "elsewhere") return v_flex().size_full().child(stepHeader(t, { close })).child(outcome(t, { mark: mark(), badge: "done", title: `${app.name} is added`,
    line: `Its sign-in isn’t one Herdr can do. Sign in in ${S.agentName(S.agentOf(b))} or ask ${app.name} for a key, then add it as a header under Edit on the Tools page.`, actions: [stepButton(t, "app-done", "Done", close, { solid: true })] }));
  if (st.phase === "failed") return v_flex().size_full().child(stepHeader(t, { back: back(v), close })).child(outcome(t, { mark: mark(), badge: "failed", title: `Couldn’t finish ${app.name}`, line: st.err ?? "Something went wrong.",
    actions: [stepButton(t, "app-close", "Close", close), stepButton(t, "app-retry", "Try again", (cx) => { if (st.name && a.tools.some((x) => x.name === st.name)) beginBg(v, cx, st); else addBg(v, cx, app, st.url ?? app.url); }, { solid: true })] }));
  // manage
  const s = a.auth[st.name], tool = a.tools.find((x) => x.name === st.name), browser = app.signIn !== "none" && tool?.remote;
  const stateLine = !browser ? "Needs no sign-in" : s === "signed-in" ? "Signed in" : s === "limited" ? "Signed in. Herdr can’t renew it, so it ends soon." : s === "lost" ? "The sign-in ended. Sign in again." : s === "signed-out" ? "Signed out" : "Not signed in";
  return v_flex().size_full().child(stepHeader(t, { back: back(v), close }))
    .child(v_flex().flex_1().min_h(0).px(24).pb(24)
      .child(heading(t, mark(), app.name, tool?.what ?? st.url))
      .child(div().pb(14).text_size(13).text_color(t.muted).child(stateLine))
      .when(Boolean(a.note), (el) => el.child(div().pb(8).text_size(12.5).text_color(t.ansi1).child(a.note)))
      .child(h_flex().gap(8).items_center().flex_wrap()
        .when(browser, (el) => el.child(stepButton(t, "mg-in", s === "signed-in" || s === "limited" ? "Sign in again" : "Sign in", (cx) => beginBg(v, cx, st), { solid: true, icon: "log-in" })))
        .when(browser && (s === "signed-in" || s === "limited"), (el) => el.child(stepButton(t, "mg-out", "Sign out", (cx) => { signOutBg(v, cx, st.name); }, { outline: true })))
        .child(stepButton(t, "mg-rm", `Remove from ${b.name}`, (cx) => removeBg(v, cx, st.name), { outline: true }))));
}

function urlStep(v, t) {
  const a = v.ap, st = a.step, close = a.ctx.close, b = a.b;
  const go = (cx) => {
    if (st.busy) return;
    st.err = null;
    let list;
    try { list = parseServers(st.text.value().trim(), IS_WINDOWS); } catch (e) { st.err = words(e); return cx.notify(); }
    const srv = list.find((x) => x.url);
    if (!srv) { st.err = "Only a server URL works here. To run a command, use Add a tool on the Tools page."; return cx.notify(); }
    addBg(v, cx, { id: srv.name, name: srv.name, route: "mcp", signIn: "browser", line: srv.url, url: srv.url }, srv.url);
  };
  st.text.on("submit", (_e, cx) => go(cx));
  return v_flex().size_full().child(stepHeader(t, { back: back(v), close }))
    .child(v_flex().flex_1().min_h(0).px(24).pb(24)
      .child(heading(t, iconTile(t, "link-2", "lg"), "Add by URL", `Any MCP server over HTTP, for ${b.name}.`))
      .child(div().pb(6).text_size(12.5).font_medium().child("Server URL")).child(inputBox(t, st.text, null, true))
      .when(Boolean(st.err), (el) => el.child(div().pt(8).text_size(12.5).text_color(t.ansi1).child(st.err)))
      .child(div().pt(8).text_size(12).text_color(t.muted).child("If the server asks you to sign in, Herdr does that next."))
      .child(h_flex().pt(18).gap(8).justify_end().child(stepButton(t, "url-cancel", "Cancel", back(v))).child(stepButton(t, "url-add", "Add", go, { solid: true, disabled: !st.text.value().trim() }))));
}

function linearStep(v, t) {
  const a = v.ap, st = a.step, close = a.ctx.close, b = a.b, have = linearOf(a);
  const go = (cx) => {
    const key = st.key.value().trim();
    if (!key || st.busy) return;
    st.busy = true; st.err = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (have) await S.setToolHeader(b, "linear", "Authorization", key.startsWith("Bearer ") ? key : `Bearer ${key}`);
        else await S.addServers(b, [{ name: "linear", url: LINEAR, headers: { Authorization: key.startsWith("Bearer ") ? key : `Bearer ${key}` } }]);
        await reload(v, cx);
        a.step = { kind: "linear-done" };
      } catch (e) { st.err = words(e); }
      st.busy = false;
      cx.notify();
    });
  };
  st.key.on("submit", (_e, cx) => go(cx));
  return v_flex().size_full().child(stepHeader(t, { back: back(v), close }))
    .child(v_flex().flex_1().min_h(0).px(24).pb(24)
      .child(heading(t, logo(t, "linear", "lg"), have ? "Change your Linear key" : "Add Linear", "Assigned issues and mentions, with your own API key."))
      .child(div().pb(6).text_size(12.5).font_medium().child("Linear API key"))
      .child(h_flex().gap(8).items_center().child(div().flex_1().min_w(0).child(inputBox(t, st.key, null, true))).child(stepButton(t, "lin-get", "Get a key", () => open(KEYS_PAGE), { outline: true, icon: "external-link" })))
      .child(div().pt(8).text_size(12).text_color(st.err ? t.ansi1 : t.muted).child(st.err ?? `Kept on this computer outside ${b.name}’s folder, and sent only to ${LINEAR}.`))
      .child(h_flex().pt(18).gap(8).justify_end()
        .when(Boolean(have), (el) => el.child(stepButton(t, "lin-rm", `Remove from ${b.name}`, (cx) => removeBg(v, cx, "linear"), { outline: true })))
        .child(stepButton(t, "lin-cancel", "Cancel", back(v)))
        .child(stepButton(t, "lin-add", st.busy ? "Adding…" : have ? "Replace key" : "Add", go, { solid: true, disabled: st.busy || !st.key.value().trim() }))));
}

/** Composio's own page of the bot: the apps it is signed in to (Sign out each), the key (Change, Remove), and removing Composio from the bot. */
function manageStep(v, t) {
  const a = v.ap, c = a.cx, b = a.b, close = a.ctx.close, conns = c?.conns ?? [];
  const act = (cx, work) => cx.spawn(async (cx) => { try { await work(); } catch (e) { a.note = words(e); } await reload(v, cx); });
  const rows = conns.map((x) => h_flex().id(`cm-${x.id}`).h(44).px(12).gap(10).items_center()
    .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().child(`${x.app}${x.label ? ` · ${x.label}` : ""}`))
    .child(div().text_size(12).text_color(x.status === "active" ? t.muted : "#f97316").child(x.status === "active" ? "Signed in" : "Expired"))
    .child(small(`cm-out-${x.id}`, "Sign out", t, (cx) => act(cx, () => C.disconnect(b, x.id)))));
  return v_flex().size_full().child(stepHeader(t, { back: back(v), close }))
    .child(v_flex().id("cm-body").flex_1().min_h(0).overflow_y_scrollbar().px(24).pb(24)
      .child(heading(t, logo(t, "composio", "lg"), "Composio", `What ${b.name} can use through your Composio account.`))
      .when(Boolean(Co.problemLine(a)), (el) => el.child(div().pb(10).text_size(12.5).text_color("#f97316").child(Co.problemLine(a))))
      .when(Boolean(a.note), (el) => el.child(div().pb(10).text_size(12.5).text_color(t.ansi1).child(a.note)))
      .child(conns.length ? v_flex().rounded(10).overflow_hidden().bg(tint(t.foreground, 0.05)).children(rows) : div().text_size(13).text_color(t.muted).child("No apps signed in yet. Pick one under With Composio."))
      .child(h_flex().pt(16).gap(8).items_center().flex_wrap()
        .child(stepButton(t, "cm-key", "Change key", (cx) => { a.ck = null; a.step = { kind: "composio-key" }; cx.notify(); }, { outline: true }))
        .child(stepButton(t, "cm-key-rm", "Forget key", (cx) => act(cx, async () => { await C.removeKey(a.bots); a.step = null; }), { outline: true }))
        .child(stepButton(t, "cm-rm", `Remove from ${b.name}`, (cx) => act(cx, async () => { await C.removeFromBot(b); a.step = null; }), { outline: true }))));
}

function stepBody(v, t) {
  const a = v.ap, k = a.step.kind;
  if (k === "app") return appStep(v, t);
  if (k === "url") return urlStep(v, t);
  if (k === "linear") return linearStep(v, t);
  if (k === "linear-done") return v_flex().size_full().child(stepHeader(t, { close: a.ctx.close })).child(outcome(t, { mark: logo(t, "linear", "lg"), badge: "done", title: `Linear is on ${a.b.name}`, line: `${a.b.name} can use it from its next turn.`, actions: [stepButton(t, "lin-done", "Done", a.ctx.close, { solid: true })] }));
  if (k === "google") return renderGoogle(v, t, a.ctx);
  if (k === "composio-key") return Co.keyStep(v, t, a.ctx);
  if (k === "composio-wait") return Co.waitStep(v, t, a.ctx);
  if (k === "composio-done") return Co.doneStep(v, t, a.ctx);
  if (k === "composio-manage") return manageStep(v, t);
  return null;
}

// ---- the dialog ----

export function renderApps(v, t) {
  const a = v.ap, root = v_flex().id("bots-apps").size_full().bg(t.surface).text_color(t.foreground).text_size(13);
  if (a.step) return root.child(stepBody(v, t));
  const n = a.loaded ? addedCount(a) : 0, close = a.ctx.close;
  const chips = [["all", "All"], ...CATEGORIES, ["composio", "Composio"]];
  return root
    .child(h_flex().h(60).px(20).gap(10).flex_none().items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(16).font_semibold().child(a.b ? `Add apps to ${a.b.name}` : "Add apps"))
      .when(n > 0, (el) => el.child(pill(t, "apps-added", a.view === "mine" ? "All apps" : `${n} added`, (cx) => { a.view = a.view === "mine" ? "all" : "mine"; cx.notify(); })))
      .child(h_flex().id("apps-close").size(28).items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Close").on_click((_e, cx) => close(cx)).child(ic("x", 15, t.muted))))
    .child(h_flex().px(20).pb(10).gap(8).flex_none().items_center()
      .child(div().flex_1().min_w(0).child(inputBox(t, a.q, null)))
      .child(stepButton(t, "apps-url", "Add by URL", (cx) => { a.step = { kind: "url", text: input("https://example.com/mcp"), err: null, busy: false }; cx.notify(); }, { outline: true, icon: "link-2" })))
    .when(a.view !== "mine", (el) => el.child(h_flex().id("apps-chips").px(20).pb(10).gap(6).flex_none().flex_wrap().children(chips.map(([k, text]) => chip(t, k, text, a.view === k || (k === "composio" && a.view === "catalog"), (cx) => { a.view = k; cx.notify(); })))))
    .when(Boolean(a.note), (el) => el.child(div().px(20).pb(6).text_size(12.5).text_color(t.ansi1).child(a.note)))
    .child(v_flex().id("apps-list").flex_1().min_h(0).overflow_y_scrollbar().px(12).pb(16).child(list(v, t)));
}

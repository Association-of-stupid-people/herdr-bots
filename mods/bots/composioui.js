// Composio inside Add apps: the "With Composio" section, the full catalog, the key step and the wait on an app's sign-in. After Orca's
// renderer/.../apps/BotAppComposio.tsx, BotAppSteps.tsx (ComposioAccountStep), composio/ComposioCatalog.tsx, ComposioKeyForm.tsx,
// ComposioSignInWait.tsx and BotComposioAppRow.tsx. The calls are in composio.js; this is what the owner sees and presses.
//
// State on the dialog's `v.ap`: ck { key: InputState, busy, err, app?, replacing } the key step; cw { app, url, id, err, attempt, phase }
// the wait on a sign-in; cat { apps, next, busy, err, seq } the full catalog (Composio's own list, searched there); cx { key, hint, limit, conns, err }
// what the key and the bot's sign-ins are.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { exec } from "./win.js";
import * as C from "./composio.js";
import { COMPOSIO_APPS, COMPOSIO_FIRST_LOOK, curatedComposio, composioName, matches, markOf } from "./appdata.js";
import { ic, spinner } from "./ui.js";
import { tint } from "./controls.js";
import { pill, stepButton, stepHeader, heading, outcome, inputBox, caption, withBadge, toolLogo, letterTile, link, iconTile } from "./appkit.js";

// Only https pages open: an address that came from a server is not trusted to be a web page.
const open = (url) => { if (/^https:\/\//i.test(String(url))) exec("open", [url]).catch(() => {}); };
const words = (e) => String(e?.message ?? e);
/** A Composio app's tile: its brand mark when one is bundled, else its first letter (Composio's own logos are web images, which a mod can't draw). */
const logoOf = (t, slug, name, size = "catalog") => (markOf(slug) ? toolLogo(t, slug, undefined, size) : markOf(name) ? toolLogo(t, name, undefined, size) : letterTile(t, name, size));

/** What the key and the bot's sign-ins are now; read again after anything that changes them. */
export async function readComposio(v, b) {
  const a = v.ap, c = (a.cx ??= { key: "none", hint: null, limit: null, conns: null, err: null });
  Object.assign(c, await C.keyInfo());
  c.err = null; c.conns = null;
  if (c.key !== "ok") return;
  try { if (await C.hasTool(b)) c.conns = (await C.connections(b)).filter((x) => x.status === "active" || x.status === "expired"); else c.conns = []; } catch (e) { c.err = words(e); }
}
/** The apps the bot is signed in to through Composio: Map slug -> { label, status }. */
export const signedIn = (a) => new Map((a.cx?.conns ?? []).map((x) => [x.app, x]));

// ---- rows ----

function row(t, a, { id, slug, name, line, action, tag }) {
  return h_flex().id(`cr-${id}`).h(60).px(8).gap(12).items_center().min_w(0).rounded(8).hover((s) => s.bg(tint(t.foreground, 0.04)))
    .child(withBadge(logoOf(t, slug, name), signedIn(a).get(slug)?.status === "active" ? "added" : null, t, true))
    .child(v_flex().flex_1().min_w(0)
      .child(h_flex().gap(6).items_center().min_w(0).child(div().truncate().text_size(13.5).font_medium().child(name))
        .when(Boolean(tag), (el) => el.child(div().flex_none().px(6).rounded(4).bg(tint(t.foreground, 0.08)).text_size(10.5).text_color(t.muted).child(tag))))
      .child(div().truncate().text_size(12).text_color(t.muted).child(line)))
    .child(action);
}
function appRow(v, t, ctx, app, tag) {
  const a = v.ap, mine = signedIn(a).get(app.slug), waiting = a.cw?.app?.slug === app.slug && a.cw.phase === "waiting";
  const action = waiting ? pill(t, `cw-${app.slug}`, "Signing in", (cx) => { a.step = { kind: "composio-wait" }; cx.notify(); })
    : mine ? pill(t, `cm-${app.slug}`, "Manage", (cx) => ctx.manage(cx)) : pill(t, `ca-${app.slug}`, "Add", (cx) => addApp(v, ctx, app, cx));
  return row(t, a, { id: app.slug, slug: app.slug, name: app.name, line: mine ? mine.label ?? "Signed in" : app.line, action, tag });
}

/** The "With Composio" section of All apps (a first look, then "Browse Composio apps"), or all of the curated ones under the Composio chip. */
export function section(v, t, ctx, preview) {
  const a = v.ap, have = new Set(signedIn(a).keys()), q = a.q.value().trim(), all = curatedComposio(have).filter((x) => matches(q, x.name, x.slug, x.line)), shown = preview ? all.slice(0, COMPOSIO_FIRST_LOOK) : all;
  const mineRows = [...signedIn(a).values()].map((x) => ({ slug: x.app, name: composioName(x.app), line: x.label ?? "Signed in", signed: true })).filter((x) => matches(q, x.name, x.slug));
  const rows = [...(preview ? [] : mineRows), ...shown];
  return v_flex().id("composio-section").child(caption(t, "With Composio"))
    .child(div().px(8).pb(4).text_size(12).text_color(t.muted).child("Signs in through your Composio account."))
    .child(ctx.grid(rows.map((x) => (x.signed ? appRow(v, t, ctx, { slug: x.slug, name: x.name, line: x.line }) : appRow(v, t, ctx, x)))))
    .child(h_flex().px(8).pt(6).child(pill(t, "composio-browse", preview ? "Browse Composio apps" : all.length > shown.length ? "Show more" : "Browse Composio apps", (cx) => browse(v, ctx, cx))));
}

/** The full catalog: Composio's own list, searched there. */
export function catalog(v, t, ctx) {
  const a = v.ap, c = a.cat ??= { apps: [], next: null, busy: false, err: null, seq: 0, q: null };
  const q = a.q.value().trim();
  const shown = c.apps.filter((x) => !q || matches(q, x.name, x.slug, x.line));
  return v_flex().id("composio-catalog").child(caption(t, q ? "Composio apps" : "All Composio apps", shown.length))
    .when(Boolean(c.err), (el) => el.child(h_flex().px(8).py(8).gap(8).items_center().text_size(12.5).text_color(t.muted).child(`Couldn’t load Composio’s apps. ${c.err}`).child(stepButton(t, "cat-retry", "Check again", (cx) => loadCatalog(v, cx, true), { outline: true }))))
    .when(c.busy && !c.apps.length, (el) => el.child(h_flex().px(8).py(12).gap(8).items_center().text_size(12.5).text_color(t.muted).child(spinner(14, t.muted)).child("Reading Composio’s apps…")))
    .child(ctx.grid(shown.map((x) => appRow(v, t, ctx, x))))
    .when(Boolean(c.next), (el) => el.child(h_flex().px(8).pt(8).child(pill(t, "cat-more", c.busy ? "Reading…" : "Show more", (cx) => { if (!c.busy) loadCatalog(v, cx, false, true); }))));
}
/** Reads a page of Composio's catalog (the typed search goes to Composio; more = the next page). */
export function loadCatalog(v, cx, reset = false, more = false) {
  const a = v.ap, c = a.cat ??= { apps: [], next: null, busy: false, err: null, seq: 0, q: null };
  const q = a.q.value().trim(), seq = ++c.seq;
  c.busy = true; c.err = null; if (reset || !more) { c.apps = []; c.next = null; } c.q = q;
  cx.notify();
  cx.spawn(async (cx) => {
    try { const page = await C.apps({ search: q, cursor: more ? c.next : undefined }); if (seq === c.seq) { c.apps = more ? [...c.apps, ...page.apps] : page.apps; c.next = page.next; } } catch (e) { if (seq === c.seq) c.err = words(e); }
    if (seq === c.seq) c.busy = false;
    cx.notify();
  });
}
function browse(v, ctx, cx) {
  const a = v.ap;
  a.q.set_value("");
  if (a.cx?.key === "ok") { a.view = "catalog"; loadCatalog(v, cx, true); } else a.step = { kind: "composio-key" };
  cx.notify();
}

// ---- adding an app ----

/** Add on a Composio app: the key first, then how the app signs in decides (the owner's own developer app, none, or Composio's page). */
export async function addApp(v, ctx, app, cx) {
  const a = v.ap;
  if (a.cx?.key !== "ok") { a.ck = null; a.step = { kind: "composio-key", app }; cx.notify(); return; }
  cx.spawn(async (cx) => {
    try {
      const signIn = app.signIn ?? (await C.app(app.slug)).signIn;
      if (signIn === "own") { open(C.PAGES.authConfigs); a.note = `${app.name} needs your own developer app first: add it under Auth Configs in Composio, then add ${app.name} here.`; }
      else if (signIn === "none") { await C.ensureTool(ctx.bot()); await ctx.reload(cx); a.step = { kind: "composio-done", app }; }
      else await connect(v, ctx, app, cx);
    } catch (e) { a.note = words(e); }
    cx.notify();
  });
}
/** Gets the sign-in link at Composio, opens it and waits for the sign-in to end. */
export async function connect(v, ctx, app, cx, attempt = 1) {
  const a = v.ap, b = ctx.bot();
  a.cw = { app, attempt, phase: "waiting", err: null, url: null, id: null };
  a.step = { kind: "composio-wait" };
  cx.notify();
  try {
    const link = await C.connect(b, app.slug);
    if (a.cw.attempt !== attempt) return;
    a.cw.url = link.url; a.cw.id = link.accountId;
    open(link.url);
    cx.notify();
    // Composio ends the account itself (active, failed or expired); the wait ends with it, or in ten minutes.
    const until = Date.now() + 10 * 60000;
    while (Date.now() < until && a.cw?.attempt === attempt && a.cw.phase === "waiting") {
      await exec("sleep", ["2"]);
      const c = await C.connection(link.accountId).catch(() => null);
      if (!c || c.status === "pending") continue;
      if (a.cw?.attempt !== attempt) return;
      if (c.status === "active") { await C.dropOthers(b, c); a.cw.phase = "done"; await ctx.reload(cx); } else { a.cw.phase = "failed"; }
      cx.notify();
      return;
    }
    if (a.cw?.attempt === attempt && a.cw.phase === "waiting") { a.cw.phase = "failed"; cx.notify(); }
  } catch (e) {
    if (a.cw?.attempt === attempt) { a.cw.phase = "failed"; a.cw.err = words(e); a.cw.kind = e.kind; cx.notify(); }
  }
}

// ---- the steps ----

/** The key step: Composio API key, "Get a key", Add key and continue. */
export function keyStep(v, t, ctx) {
  const a = v.ap;
  if (!a.ck) { const key = InputState.new({ placeholder: "Paste your key", value: "" }); key.on("change", (_e, cx) => cx.notify()); key.set_masked(true); a.ck = { key, busy: false, err: null }; }
  const k = a.ck, app = a.step.app, replacing = a.cx?.key === "ok" || a.cx?.key === "rejected";
  const go = (cx) => {
    const text = k.key.value().trim();
    if (!text || k.busy) return;
    k.busy = true; k.err = null; cx.notify();
    cx.spawn(async (cx) => {
      try { await C.saveKey(text, await ctx.bots()); await readComposio(v, ctx.bot()); a.ck = null; if (app) { await addApp(v, ctx, app, cx); if (a.step.kind === "composio-key") a.step = null; } else { a.step = null; a.view = "catalog"; loadCatalog(v, cx, true); } }
      catch (e) { k.err = words(e); k.busy = false; }
      cx.notify();
    });
  };
  return v_flex().size_full().child(stepHeader(t, { back: (cx) => { a.step = null; a.ck = null; cx.notify(); }, close: ctx.close }))
    .child(v_flex().id("ck-body").flex_1().min_h(0).overflow_y_scrollbar().px(24).pb(24)
      .child(heading(t, logoOf(t, "composio", "Composio", "lg"), replacing ? "Change your Composio key" : "Connect your Composio account",
        replacing ? `Replaces ${a.cx?.hint ? `the key ending in ${a.cx.hint}` : "your saved key"}, for all your bots.` : app ? `Once, for all your bots. Then you sign in to ${app.name} on Composio’s page.` : "Once, for all your bots. Then pick from all of Composio’s apps."))
      .child(div().pb(6).text_size(12.5).font_medium().child("Composio API key"))
      .child(h_flex().gap(8).items_center().child(div().flex_1().min_w(0).child(inputBox(t, k.key, null, true))).child(stepButton(t, "ck-get", "Get a key", () => open(C.PAGES.apiKeys), { outline: true, icon: "external-link" })))
      .child(div().pt(8).text_size(12).text_color(k.err ? t.ansi1 : t.muted).child(k.err ?? "Stored on this computer; bots never see it. Composio holds your app sign-ins."))
      .child(h_flex().pt(18).justify_end().gap(8)
        .child(stepButton(t, "ck-go", k.busy ? "Checking…" : replacing ? "Replace key and continue" : "Add key and continue", go, { solid: true, disabled: !k.key.value().trim() || k.busy }))));
}

/** Finish on Composio's page: a sign-in under way, or it ended. */
export function waitStep(v, t, ctx) {
  const a = v.ap, w = a.cw;
  if (!w) return null;
  const mark = logoOf(t, w.app.slug, w.app.name, "lg");
  const close = (cx) => { ctx.close(cx); };
  const header = stepHeader(t, { back: w.phase === "waiting" ? (cx) => { a.step = null; cx.notify(); } : undefined, close });
  if (w.phase === "done") return v_flex().size_full().child(stepHeader(t, { close })).child(outcome(t, { mark, badge: "done", title: `${w.app.name} is on ${ctx.bot().name}`, line: `${ctx.bot().name} can use its tools from its next turn.`,
    actions: [stepButton(t, "cw-done", "Done", close, { solid: true })] }));
  if (w.phase === "failed") {
    const key = w.kind === "key" || w.kind === "scope";
    return v_flex().size_full().child(header).child(outcome(t, { mark, badge: "failed", title: w.err ? `Couldn’t connect ${w.app.name}` : `Couldn’t sign in to ${w.app.name}`,
      line: w.err ?? "The sign-in was turned down, failed, or took too long.",
      actions: [stepButton(t, "cw-close", "Close", close), ...(key ? [stepButton(t, "cw-key", "Change key", (cx) => { a.ck = null; a.step = { kind: "composio-key", app: w.app }; cx.notify(); }, { outline: true })] : []),
        stepButton(t, "cw-retry", "Try again", (cx) => { cx.spawn((cx) => connect(v, ctx, w.app, cx, w.attempt + 1)); }, { solid: true })] }));
  }
  return v_flex().size_full().child(header).child(outcome(t, { mark, title: "Finish in your browser",
    line: h_flex().gap(6).items_center().justify_center().child(spinner(14, t.muted)).child(`Sign in to ${w.app.name} on Composio’s page.`),
    actions: [stepButton(t, "cw-close", "Close", close), stepButton(t, "cw-again", "Open page again", () => w.url && open(w.url), { outline: true, disabled: !w.url, icon: "external-link" })],
    footer: "Close leaves the sign-in running; Herdr keeps waiting for it." }));
}
/** The app added with no sign-in. */
export function doneStep(v, t, ctx) {
  const app = v.ap.step.app;
  return v_flex().size_full().child(stepHeader(t, { close: ctx.close })).child(outcome(t, { mark: logoOf(t, app.slug, app.name, "lg"), badge: "done", title: `${app.name} is on ${ctx.bot().name}`,
    line: `${ctx.bot().name} can use its tools from its next turn.`, actions: [stepButton(t, "cd-done", "Done", ctx.close, { solid: true })] }));
}

/** The key's state strip for a Tools page row or the Composio chip: "Key not accepted", a limit, or null. */
export function problemLine(a) {
  const c = a.cx;
  if (!c) return null;
  if (c.key === "rejected") return "Composio no longer accepts the saved key. Paste a new one.";
  if (c.limit) return c.limit.retryAt === null ? "Composio’s plan limit reached: it stops calls until a new month or plan." : "Composio is limiting calls for now.";
  return c.err;
}
export { iconTile, link };

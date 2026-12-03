// Composio for a bot's tools, with the owner's own Composio project key. After Orca's main/composio/ (composio-api.ts, composio-bots.ts,
// composio-bot-tool.ts, composio-api-answers.ts, -errors.ts) and shared/composio/composio-apps.ts. Composio events (triggers) need Orca
// Cloud's webhook endpoint, so they are not here.
//
// The key is one for all bots: ~/.herdr/bots-state/composio.key (plain text; this app has no keychain). Each bot is its own Composio user
// (`herdr-bot-<slug>`), so each connects its own apps, and its tool is that user's session MCP server added to its tools as "composio".
// Orca's relay adds the key to each call so the bot never holds it; without one the key is the tool's x-api-key header, kept with the
// bot's other tool secrets outside its home (store.js setToolHeader).
//
// State per bot, outside its home: <state>/composio.json  { sessionId, user }

import { exec } from "./win.js";
import { home, readTextFile } from "herdr";
import * as S from "./store.js";
import { call, parse } from "./toolauth.js";

export const TOOL = "composio";
const API = "https://backend.composio.dev/api/v3.1";
const SESSION_URL = /^https:\/\/backend\.composio\.dev\/tool_router\/([\w-]+)\/mcp$/;
// The bot connects apps only through Herdr's own Connect step, and its remote workbench would be a second place code runs with the sign-ins.
const SESSION_SETTINGS = { manage_connections: { enable: false }, workbench: { enable: false } };
export const PAGES = (() => { const p = "https://dashboard.composio.dev/~/project"; return { apiKeys: `${p}/settings/api-keys`, authConfigs: `${p}/auth-configs`, usage: `${p}/settings/usage` }; })();
export const logoUrl = (slug) => `https://logos.composio.dev/api/${encodeURIComponent(slug)}`;
export const guideUrl = (slug) => `https://docs.composio.dev/toolkits/${encodeURIComponent(slug)}`;
const userOf = (b) => `herdr-bot-${b.slug}`;
const keyPath = () => `${home()}/.herdr/bots-state/composio.key`;
const sessionPath = (b) => `${S.stateDir(b)}/composio.json`;

/** Composio's words for what went wrong; `kind`: "key" (refused), "limit", "own" (needs the owner's own developer app), "scope", "down". */
export class ComposioError extends Error { constructor(kind, message, extra = {}) { super(message); this.kind = kind; Object.assign(this, extra); } }

let health = { rejected: false, limit: null };
// ---- the key ----

/** The saved key, or null. */
export async function readKey() { const t = ((await readTextFile(keyPath())) ?? "").trim(); return t || null; }
/** "none" | "ok" | "rejected" (Composio refused it) and the key's last characters. */
export async function keyInfo() { const k = await readKey(); return { key: !k ? "none" : health.rejected ? "rejected" : "ok", hint: k ? k.slice(-4) : null, limit: health.limit }; }

async function api(key, method, path, body) {
  const r = await call(method, `${API}${path}`, { headers: { "x-api-key": key, Accept: "application/json" }, ...(body === undefined ? {} : { json: body }), timeout: 20 });
  if (!r.status) throw new ComposioError("down", "Composio didn’t answer. Check your connection.");
  const json = parse(r.body);
  if (r.status === 401) { health.rejected = true; throw new ComposioError("key", "Composio didn’t accept this key. Copy a project API key from Composio and try again."); }
  if (r.status === 404) throw new ComposioError("gone", "Composio no longer has this.");
  if (r.status >= 400) {
    const e = json?.error ?? {}, slug = e.slug ?? "", msg = e.message ?? "";
    if (r.status === 403 && slug === "APIKey_InsufficientPermissions") {
      const m = /requires "(\w+)" (read|write) access/.exec(msg);
      const label = m ? `${m[1].charAt(0).toUpperCase()}${m[1].slice(1).replace(/_/g, " ")}: ${m[2] === "write" ? "Read and write" : "Read"}` : null;
      throw new ComposioError("scope", label ? `Composio refused this key: it needs the permission “${label}”. Change it in Composio, or paste a new key.` : "Composio refused this key: it was made without a permission this needs.");
    }
    if (slug === "ToolRouterV2_NoManagedAuth") throw new ComposioError("own", "This app needs a one-time setup in Composio: your own developer app, added under Auth Configs.");
    if (r.status === 429 || r.status === 402 || /quota|usage.?limit|plan.?limit|limit.?(exceeded|reached)|rate.?limit/i.test(`${slug} ${msg}`)) {
      const plan = r.status !== 429 || /month|quota/i.test(`${slug} ${msg}`), wait = Number(r.headers?.["retry-after"]);
      health.limit = { retryAt: plan ? null : Date.now() + (Number.isFinite(wait) ? wait * 1000 : 60000) };
      throw new ComposioError("limit", plan ? `Composio’s plan limit is reached${msg ? `: ${msg}` : ""}. Calls resume with a new month or plan.` : "Composio is limiting calls for a moment. Try again shortly.");
    }
    throw new ComposioError("down", msg ? `Composio: ${msg}` : `Composio answered ${r.status}.`);
  }
  health.rejected = false; health.limit = null;
  return json;
}
const withKey = async (fn) => { const key = await readKey(); if (!key) throw new ComposioError("key", "Paste your Composio key."); return fn(key); };

// ---- apps ----

const FORM_SCHEMES = new Set(["API_KEY", "BEARER_TOKEN", "BASIC", "BASIC_WITH_JWT"]);
/** How an app signs in: "composio" (Composio's own sign-in or one the owner added), "key" (Composio's page asks for the app's key), "own" (a developer app first), "none". */
export function signInOf(t) {
  const listed = t.auth_schemes?.length ? t.auth_schemes : (t.auth_config_details ?? []).map((d) => d.mode);
  const schemes = listed.map((s) => String(s).toUpperCase());
  if (t.no_auth || (schemes.length && schemes.every((s) => s === "NO_AUTH"))) return "none";
  if (t.composio_managed_auth_schemes?.length) return "composio";
  return schemes.some((s) => FORM_SCHEMES.has(s)) ? "key" : "own";
}
const lineOf = (t) => {
  const own = String(t.meta?.description ?? "").trim().replace(/\.$/, "");
  if (own && own.length <= 90 && !own.includes("\n")) return own;
  const names = [...new Set((t.meta?.categories ?? []).map((c) => String(c?.name ?? "").trim().replace(/\bai\b/gi, "AI")).filter(Boolean))].slice(0, 3);
  const last = names.pop(), joined = names.length ? `${names.join(", ")} and ${last}` : last ?? "";
  return joined.charAt(0).toUpperCase() + joined.slice(1);
};
const appOf = (t) => ({ slug: t.slug, name: t.name, line: lineOf(t), logo: t.meta?.logo ?? null, signIn: signInOf(t) });

/** Composio's apps by use: { apps: [{ slug, name, line, logo, signIn }], next } (search matches whole words of the name). */
export const apps = ({ search, cursor, limit = 30 } = {}) => withKey(async (key) => {
  const q = new URLSearchParams({ sort_by: "usage", limit: String(limit) });
  if (search?.trim()) q.set("search", search.trim());
  if (cursor) q.set("cursor", cursor);
  const page = await api(key, "GET", `/toolkits?${q}`);
  return { apps: (page?.items ?? []).filter((t) => t.slug !== "composio").map(appOf), next: page?.next_cursor ?? null };
});
export const app = (slug) => withKey(async (key) => appOf(await api(key, "GET", `/toolkits/${encodeURIComponent(slug)}`)));
/** The apps the owner set up a sign-in for under Auth Configs: Map slug -> config id. */
async function authConfigApps(key) {
  const out = new Map();
  let cursor = null;
  for (let i = 0; i < 20; i++) {
    const q = new URLSearchParams({ limit: "100" }); if (cursor) q.set("cursor", cursor);
    const page = await api(key, "GET", `/auth_configs?${q}`);
    for (const c of page?.items ?? []) if (c.status !== "DISABLED" && c.toolkit?.slug && !out.has(c.toolkit.slug)) out.set(c.toolkit.slug, c.id);
    cursor = page?.next_cursor ?? null;
    if (!cursor) break;
  }
  return out;
}

// ---- the bot's tool and its sign-ins ----

const sessionOf = async (b) => parse(await readTextFile(sessionPath(b))) ?? {};
/** Whether the bot has its Composio tool. */
export async function hasTool(b) { return (await S.listTools(b)).some((x) => x.name === TOOL && x.remote && SESSION_URL.test(x.what)); }
/**
 * Makes or fixes the bot's Composio tool: a session for its own Composio user (one Composio no longer has is replaced, keeping the
 * tool's name), added to its tools with the key as its header. Returns the session id.
 */
export async function ensureTool(b) {
  return withKey(async (key) => {
    const saved = await sessionOf(b), tools = await S.listTools(b), have = tools.find((x) => x.name === TOOL && x.remote);
    let id = saved.sessionId ?? null, url = have?.what ?? null;
    if (id) { try { await api(key, "PATCH", `/tool_router/session/${encodeURIComponent(id)}`, SESSION_SETTINGS); } catch (e) { if (e.kind === "gone") id = null; else throw e; } }
    if (!id || !have || !SESSION_URL.test(url ?? "")) {
      const s = await api(key, "POST", "/tool_router/session", { user_id: userOf(b), ...SESSION_SETTINGS });
      id = s?.session_id; url = s?.mcp?.url;
      if (!id || !url) throw new ComposioError("down", "Composio didn’t make a session.");
      await exec("mkdir", ["-p", S.stateDir(b)]);
      await S.put(sessionPath(b), JSON.stringify({ sessionId: id, user: userOf(b) }) + "\n");
      await S.setTool(b, TOOL, { type: "http", url });
    }
    if ((await S.toolHeader(b, TOOL, "x-api-key")) !== key) await S.setToolHeader(b, TOOL, "x-api-key", key);
    return id;
  });
}
/** Takes the Composio tool off the bot; its sign-ins stay at Composio for when it is added back. */
export async function removeFromBot(b) { await S.removeTool(b, TOOL); await exec("rm", ["-f", sessionPath(b)]); }

/** The bot's app sign-ins: [{ id, app, status: "active" | "pending" | "expired" | "failed", label }] (links nobody finished aren't sign-ins). */
export const connections = (b) => withKey(async (key) => {
  const all = [];
  let cursor = null;
  for (let i = 0; i < 20; i++) {
    const q = new URLSearchParams({ user_ids: userOf(b), limit: "100" }); if (cursor) q.set("cursor", cursor);
    const page = await api(key, "GET", `/connected_accounts?${q}`);
    all.push(...(page?.items ?? []));
    cursor = page?.next_cursor ?? null;
    if (!cursor) break;
  }
  return all.map(connectionOf).filter((c) => c.status !== "pending" && c.status !== "failed");
});
function connectionOf(a) {
  const reason = String(a.status_reason ?? "");
  const status = /before authorization/i.test(reason) ? "failed" : ({ ACTIVE: "active", INITIALIZING: "pending", INITIATED: "pending", FAILED: "failed" })[String(a.status).toUpperCase()] ?? "expired";
  return { id: a.id, app: a.toolkit?.slug ?? "", status, label: a.state?.val?.displayName?.trim() || null };
}
/** One sign-in, as it stands now (for the wait on a Connect). */
export const connection = (id) => withKey(async (key) => connectionOf(await api(key, "GET", `/connected_accounts/${encodeURIComponent(id)}`)));

/**
 * Gives the bot its Composio tool if it has none, then a link to the app's sign-in at Composio: { url, accountId }. An app that needs the
 * owner's own developer app uses the owner's auth config when there is one, else throws a ComposioError of kind "own".
 */
export async function connect(b, slug) {
  const session = await ensureTool(b);
  return withKey(async (key) => {
    const path = `/tool_router/session/${encodeURIComponent(session)}`;
    const own = await authConfigApps(key).catch(() => new Map());
    if (own.has(slug)) {
      const cur = await api(key, "GET", path);
      await api(key, "PATCH", path, { auth_configs: { ...(cur?.config?.auth_configs ?? {}), [slug]: own.get(slug) } });
    }
    const link = await api(key, "POST", `${path}/link`, { toolkit: slug });
    if (!/^https:\/\//i.test(String(link?.redirect_url ?? ""))) throw new ComposioError("down", "Composio sent an answer Herdr couldn’t read.");
    return { url: link.redirect_url, accountId: link.connected_account_id };
  });
}
/** Signs an app out at Composio; only one of this bot's own sign-ins. */
export async function disconnect(b, accountId) {
  const mine = await connections(b);
  if (!mine.some((c) => c.id === accountId)) throw new ComposioError("down", "This bot has no such app sign-in.");
  await withKey((key) => api(key, "DELETE", `/connected_accounts/${encodeURIComponent(accountId)}`));
}
/** Signs the app's other sign-ins out, keeping `kept` (a Reconnect replaces the old ones). */
export async function dropOthers(b, kept) { try { for (const c of await connections(b)) if (c.app === kept.app && c.id !== kept.id) await disconnect(b, c.id); } catch {} }

// ---- the key's life ----

/** Checks the key by reading one app and saves it, then gives every bot that has the tool the new key (a key from another project gets new sessions). */
export async function saveKey(text, bots) {
  const key = String(text).trim();
  if (!key) throw new ComposioError("key", "Paste your Composio key.");
  await api(key, "GET", "/toolkits?sort_by=usage&limit=1");
  await exec("mkdir", ["-p", `${home()}/.herdr/bots-state`]);
  await S.putPrivate(keyPath(), key + "\n");
  health = { rejected: false, limit: null };
  for (const b of bots) {
    try { if (await hasTool(b)) { const saved = await sessionOf(b); let live = false; if (saved.sessionId) { try { await api(key, "PATCH", `/tool_router/session/${encodeURIComponent(saved.sessionId)}`, SESSION_SETTINGS); live = true; } catch {} }
      if (!live) await exec("rm", ["-f", sessionPath(b)]); await ensureTool(b); } } catch {}
  }
}
/** Takes the Composio tool off every bot, then forgets the key (sign-ins stay at Composio). Returns the names of bots it couldn't. */
export async function removeKey(bots) {
  const failed = [];
  for (const b of bots) { try { if (await hasTool(b)) await removeFromBot(b); } catch { failed.push(b.name); } }
  if (failed.length) throw new ComposioError("down", `Herdr couldn’t take the Composio tool off ${failed.join(", ")}, so the key is kept. Try again.`);
  await exec("rm", ["-f", keyPath()]);
  health = { rejected: false, limit: null };
}
/** One call past a held limit, as the owner checks whether it lifted. */
export async function checkLimit() { health.limit = null; await withKey((key) => api(key, "GET", "/toolkits?sort_by=usage&limit=1")); }

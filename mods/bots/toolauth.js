// Signing a bot's tool in (an app's MCP server that answers 401): MCP authorization over RFC 9728 protected-resource metadata and
// RFC 8414 / OIDC server metadata, a dynamically registered public client, PKCE S256, then the access token kept as the tool's
// Authorization header. After Orca's main/bots/tool-oauth/ (discovery, sign-in, tokens, lost-login) and BotAppToolSignIn.tsx.
//
// A mod can't listen on a loopback port, so the browser lands on a page that won't load (127.0.0.1) and the owner pastes that address
// back: Orca's own "paste the address" route for a browser on another computer. Every call is made with curl.
//
// State, outside the bot's home: <state>/tool-oauth.json  { name: { url, resource, issuer, tokenUrl, client: { client_id, client_secret? },
//   redirectUri, scope?, tokens?: { access_token, refresh_token?, expires_in? }, obtainedAt?, lost?: "grant" | "client" } }
// The token is also the tool's Authorization header (store.js setToolHeader), so every agent the bot runs on sends it. This app has no
// relay, so a token is renewed when the agent starts (store.js launch hook) and a conversation left open past its hour needs a restart.

import { exec } from "./win.js";
import { readTextFile } from "herdr";
import * as S from "./store.js";

export const REDIRECT = "http://127.0.0.1:53682/callback";
const PROTOCOL = "2025-06-18";
const pathOf = (b) => `${S.stateDir(b)}/tool-oauth.json`;

// ---- small pieces: a request, a hash, a random string ----

/** One HTTP request with curl: { status, headers: { lowercase: value }, body } or { status: 0, error }. Redirects are not followed. */
export async function call(method, url, { headers = {}, json, form, timeout = 20 } = {}) {
  // headers and bodies can hold tokens and client secrets: they go in curl's config file, not on its command line
  const args = ["-sS", "-i", "-m", String(timeout), "-X", method, url], secret = [];
  for (const [k, v] of Object.entries(headers)) secret.push(["header", `${k}: ${v}`]);
  if (json !== undefined) secret.push(["header", "Content-Type: application/json"], ["data", JSON.stringify(json)]);
  if (form) { secret.push(["header", "Content-Type: application/x-www-form-urlencoded"]); for (const [k, v] of Object.entries(form)) secret.push(["data-urlencode", `${k}=${v}`]); }
  let r;
  try { r = await S.curlSecret(args, secret, { timeout: (timeout + 5) * 1000 }); } catch (e) { return { status: 0, error: String(e?.message ?? e) }; }
  if (r.code !== 0) return { status: 0, error: String(r.stderr || "No answer.").trim().split("\n").pop() };
  let text = String(r.stdout), head = "";
  // A 100 Continue or a proxy's line comes first; the last header block before the body is the answer's.
  for (;;) { const at = text.search(/\r?\n\r?\n/); if (at < 0 || !/^HTTP\//.test(text)) break; head = text.slice(0, at); text = text.slice(at).replace(/^\r?\n\r?\n/, ""); if (!/^HTTP\/[\d.]+ 1\d\d/.test(head) && !/^HTTP\/[\d.]+ 200 Connection established/i.test(head)) break; }
  const got = {};
  for (const line of head.split(/\r?\n/).slice(1)) { const i = line.indexOf(":"); if (i > 0) got[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim(); }
  return { status: Number(/^HTTP\/[\d.]+ (\d+)/.exec(head)?.[1] ?? 0), headers: got, body: text };
}
export const parse = (text) => { try { const v = JSON.parse(text ?? ""); return v && typeof v === "object" ? v : null; } catch { return null; } };

const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
/** SHA-256 of a string of ASCII characters, as bytes. */
export function sha256(text) {
  const bytes = [...text].map((c) => c.charCodeAt(0) & 255), bits = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bits >>> (i * 8)) & 255);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], w = new Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < bytes.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = (bytes[o + i * 4] << 24) | (bytes[o + i * 4 + 1] << 16) | (bytes[o + i * 4 + 2] << 8) | bytes[o + i * 4 + 3];
    for (let i = 16; i < 64; i++) { const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10); w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0; }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0, t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0; h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
  }
  return h.flatMap((x) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]);
}
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** Bytes as base64url, no padding. */
export function b64url(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : "") + (i + 2 < bytes.length ? B64[n & 63] : "");
  }
  return out;
}
/** `n` random characters of the url-safe alphabet (the platform's random source when it has one). */
export function random(n) {
  const bytes = new Uint8Array(n);
  try { globalThis.crypto.getRandomValues(bytes); } catch { for (let i = 0; i < n; i++) bytes[i] = Math.floor(Math.random() * 256); }
  return [...bytes].map((x) => B64[x & 63]).join("");
}
/** A PKCE pair: { verifier, challenge }. */
export function pkce() { const verifier = random(64); return { verifier, challenge: b64url(sha256(verifier)) }; }

// ---- what an app's address needs ----

const secure = (url) => { try { const u = new URL(url); return u.protocol === "https:" || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) && u.protocol === "http:"; } catch { return false; } };
/** `scope="..."` and `resource_metadata="..."` of a WWW-Authenticate challenge. */
export function challengeOf(header) {
  const get = (k) => new RegExp(`${k}="([^"]*)"`, "i").exec(header ?? "")?.[1] ?? new RegExp(`${k}=([^\\s,]+)`, "i").exec(header ?? "")?.[1];
  return { resourceMetadata: get("resource_metadata"), scope: get("scope") };
}
const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "Herdr Bots", version: "1" } } };

/** Server metadata for an issuer: its own document, which must name that issuer (RFC 8414 §3.3), else OIDC's. */
async function issuerMetadata(issuer) {
  const u = new URL(issuer), path = u.pathname.replace(/\/+$/, "");
  const tries = [`${u.origin}/.well-known/oauth-authorization-server${path}`, `${u.origin}/.well-known/openid-configuration${path}`, `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`];
  for (const url of tries) {
    const r = await call("GET", url, { headers: { "MCP-Protocol-Version": PROTOCOL, Accept: "application/json" }, timeout: 15 });
    const m = r.status === 200 ? parse(r.body) : null;
    if (m && m.authorization_endpoint && m.token_endpoint && (m.issuer ?? issuer).replace(/\/+$/, "") === issuer.replace(/\/+$/, "")) return m;
  }
  return null;
}
/**
 * What an app's MCP address needs: { kind: "none" } (answers without a sign-in), { kind: "oauth", issuer, meta, resource, scope? },
 * { kind: "unsupported" } (a sign-in this can't make: no dynamic registration, no S256) or { kind: "unavailable" } (no answer worth
 * deciding on). Never registers and never sends a credential (Orca's discoverBotToolAuth).
 */
export async function discover(url) {
  if (!secure(url)) return { kind: "unsupported" };
  const r = await call("POST", url, { headers: { Accept: "application/json, text/event-stream", "MCP-Protocol-Version": PROTOCOL }, json: INIT, timeout: 15 });
  if (!r.status || r.status >= 500 || r.status === 408 || r.status === 429) return { kind: "unavailable" };
  const open = r.status >= 200 && r.status < 300;
  if (!open && r.status !== 401) return { kind: "unavailable" };
  const ch = challengeOf(r.headers?.["www-authenticate"]);
  const u = new URL(url), path = u.pathname.replace(/\/+$/, "");
  const metaUrls = [ch.resourceMetadata, `${u.origin}/.well-known/oauth-protected-resource${path}`, `${u.origin}/.well-known/oauth-protected-resource`].filter(Boolean);
  let resource = null;
  for (const m of metaUrls) { const x = await call("GET", m, { headers: { Accept: "application/json" }, timeout: 15 }); const j = x.status === 200 ? parse(x.body) : null; if (j) { resource = j; break; } }
  const named = resource?.authorization_servers?.[0];
  if (!named && open) return { kind: "none" };
  const issuer = named ?? u.origin;
  if (!secure(issuer)) return { kind: "unsupported" };
  const meta = await issuerMetadata(issuer);
  if (!meta || !meta.registration_endpoint) return { kind: "unsupported" };
  if (Array.isArray(meta.code_challenge_methods_supported) && !meta.code_challenge_methods_supported.includes("S256")) return { kind: "unsupported" };
  const scope = ch.scope ?? (Array.isArray(resource?.scopes_supported) ? resource.scopes_supported.join(" ") : undefined);
  return { kind: "oauth", issuer, meta, resource: resource?.resource ?? `${u.origin}${path}`, ...(scope ? { scope } : {}) };
}

// ---- the stored sign-ins ----

async function readAll(b) { return parse(await readTextFile(pathOf(b))) ?? {}; }
async function writeAll(b, all) { await exec("mkdir", ["-p", S.stateDir(b)]); await S.putPrivate(pathOf(b), JSON.stringify(all, null, 1) + "\n"); }
/** A tool's sign-in as the row shows it: "signed-in" | "limited" (no refresh token) | "lost" | "signed-out"; null when it has none kept. */
export function stateOf(entry) {
  if (!entry) return null;
  if (entry.tokens) return !entry.tokens.refresh_token && expiring(entry, 0) ? "lost" : entry.tokens.refresh_token ? "signed-in" : "limited";
  return entry.lost ? "lost" : "signed-out";
}
export async function entryOf(b, name) { return (await readAll(b))[name] ?? null; }
export async function states(b) { const all = await readAll(b); return Object.fromEntries(Object.entries(all).map(([k, e]) => [k, stateOf(e)])); }
const expiring = (e, ahead = 120000) => Boolean(e.tokens?.expires_in) && (e.obtainedAt ?? 0) + e.tokens.expires_in * 1000 - ahead <= Date.now();

async function keep(b, name, entry) {
  const all = await readAll(b);
  if (entry) all[name] = entry; else delete all[name];
  await writeAll(b, all);
}
/** Makes the tool's Authorization header the stored token (or removes it). */
async function apply(b, name, entry) {
  const token = entry?.tokens?.access_token;
  await S.setToolHeader(b, name, "Authorization", token ? `Bearer ${token}` : null);
}

// ---- signing in ----

export class SignInError extends Error { constructor(code, message) { super(message); this.code = code; } }
const WORDS = {
  unsupported: "This app isn’t supported yet.", unavailable: "Couldn’t reach the app.", denied: "Access wasn’t allowed.", expired: "The sign-in expired.",
  refused: "The app refused the sign-in.", wrong: "That address isn’t from the sign-in Herdr just started. Paste the whole address from the browser.", incomplete: "That address looks incomplete. Paste the whole address from the browser.",
};

/**
 * Starts a sign-in for the bot's tool `name` at `url`: finds the app's sign-in, registers a public client for the paste-back address and builds
 * the page to open. Returns the attempt { name, url, authorizeUrl, state, verifier, client, meta, resource, issuer, scope, expiresAt }; throws SignInError.
 */
export async function begin(b, name, url) {
  const need = await discover(url);
  if (need.kind === "none") throw new SignInError("none", "This app needs no sign-in.");
  if (need.kind === "unavailable") throw new SignInError("unavailable", WORDS.unavailable);
  if (need.kind !== "oauth") throw new SignInError("unsupported", WORDS.unsupported);
  const methods = need.meta.token_endpoint_auth_methods_supported;
  const method = methods?.includes("none") ? "none" : methods?.includes("client_secret_post") && !methods.includes("client_secret_basic") ? "client_secret_post" : undefined;
  const kept = (await readAll(b))[name];
  let client = kept?.client && kept.issuer === need.issuer && kept.redirectUri === REDIRECT ? kept.client : null;
  if (!client) {
    const r = await call("POST", need.meta.registration_endpoint, { json: { client_name: "Herdr Bots", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
      ...(method ? { token_endpoint_auth_method: method } : {}) }, headers: { Accept: "application/json" } });
    const j = r.status >= 200 && r.status < 300 ? parse(r.body) : null;
    if (!j?.client_id) throw new SignInError("unsupported", WORDS.unsupported);
    client = { client_id: j.client_id, ...(j.client_secret ? { client_secret: j.client_secret } : {}) };
  }
  const { verifier, challenge } = pkce(), state = random(32);
  const scopes = need.scope && Array.isArray(need.meta.scopes_supported) && need.meta.scopes_supported.includes("offline_access") && !need.scope.split(/\s+/).includes("offline_access") ? `${need.scope} offline_access` : need.scope;
  const a = new URL(need.meta.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, state, code_challenge: challenge, code_challenge_method: "S256", resource: need.resource, ...(scopes ? { scope: scopes } : {}) })) a.searchParams.set(k, v);
  // Google issues a refresh token only to an offline request with consent.
  if (a.origin === "https://accounts.google.com" && !a.searchParams.has("access_type")) { a.searchParams.set("access_type", "offline"); if (!a.searchParams.has("prompt")) a.searchParams.set("prompt", "consent"); }
  if (!secure(a.href)) throw new SignInError("unsupported", WORDS.unsupported);
  await keep(b, name, { ...(kept ?? {}), url, resource: need.resource, issuer: need.issuer, tokenUrl: need.meta.token_endpoint, client, redirectUri: REDIRECT, ...(scopes ? { scope: scopes } : {}), ...(kept?.tokens ? { tokens: kept.tokens, obtainedAt: kept.obtainedAt } : {}) });
  return { name, url, authorizeUrl: a.href, state, verifier, client, issuer: need.issuer, resource: need.resource, tokenUrl: need.meta.token_endpoint, issParam: need.meta.authorization_response_iss_parameter_supported === true, expiresAt: Date.now() + 10 * 60000 };
}

/** Reads the address the browser ended on and spends its code; stores the tokens and sets the tool's header. Throws SignInError in Orca's words. */
export async function finish(b, attempt, address) {
  let u;
  try { u = new URL(String(address).trim()); } catch { throw new SignInError("incomplete", WORDS.incomplete); }
  const want = new URL(REDIRECT), keys = [...u.searchParams.keys()];
  if (u.origin !== want.origin || u.pathname !== want.pathname || new Set(keys).size !== keys.length || u.searchParams.get("state") !== attempt.state) throw new SignInError("wrong", WORDS.wrong);
  if (u.searchParams.has("error")) throw new SignInError(u.searchParams.get("error") === "access_denied" ? "denied" : "refused", u.searchParams.get("error") === "access_denied" ? WORDS.denied : WORDS.refused);
  const code = u.searchParams.get("code");
  if (!code) throw new SignInError("wrong", WORDS.wrong);
  if (Date.now() > attempt.expiresAt) throw new SignInError("expired", WORDS.expired);
  const iss = u.searchParams.get("iss");
  if (iss ? iss.replace(/\/+$/, "") !== attempt.issuer.replace(/\/+$/, "") : attempt.issParam) throw new SignInError("refused", WORDS.refused);
  const r = await call("POST", attempt.tokenUrl, { headers: { Accept: "application/json" }, form: { grant_type: "authorization_code", code, code_verifier: attempt.verifier, redirect_uri: REDIRECT,
    client_id: attempt.client.client_id, ...(attempt.client.client_secret ? { client_secret: attempt.client.client_secret } : {}), resource: attempt.resource } });
  const t = r.status >= 200 && r.status < 300 ? parse(r.body) : null;
  if (!t?.access_token) throw new SignInError("refused", WORDS.refused);
  const all = await readAll(b);
  const entry = { ...(all[attempt.name] ?? {}), url: attempt.url, resource: attempt.resource, issuer: attempt.issuer, tokenUrl: attempt.tokenUrl, client: attempt.client, redirectUri: REDIRECT,
    tokens: { access_token: t.access_token, ...(t.refresh_token ? { refresh_token: t.refresh_token } : {}), ...(Number(t.expires_in) > 0 ? { expires_in: Number(t.expires_in) } : {}) }, obtainedAt: Date.now() };
  delete entry.lost;
  await keep(b, attempt.name, entry);
  await apply(b, attempt.name, entry);
}

/** Renews a token that is about to end, with its refresh token; a refusal that ends the grant marks the sign-in lost. Returns true when something changed. */
export async function renew(b, name, force = false) {
  const e = (await readAll(b))[name];
  if (!e?.tokens?.refresh_token || !e.tokenUrl || (!force && !expiring(e))) return false;
  const r = await call("POST", e.tokenUrl, { headers: { Accept: "application/json" }, form: { grant_type: "refresh_token", refresh_token: e.tokens.refresh_token, client_id: e.client.client_id,
    ...(e.client.client_secret ? { client_secret: e.client.client_secret } : {}), resource: e.resource } });
  const t = r.status >= 200 && r.status < 300 ? parse(r.body) : null;
  if (t?.access_token) {
    const next = { ...e, tokens: { access_token: t.access_token, refresh_token: t.refresh_token ?? e.tokens.refresh_token, ...(Number(t.expires_in) > 0 ? { expires_in: Number(t.expires_in) } : {}) }, obtainedAt: Date.now() };
    await keep(b, name, next); await apply(b, name, next);
    return true;
  }
  // A timeout or a server error keeps the sign-in for the next try; only a clear refusal ends it.
  const err = parse(r.body)?.error;
  if (err === "invalid_grant" || err === "invalid_client" || err === "unauthorized_client") {
    const { tokens: _t, obtainedAt: _o, ...rest } = e;
    await keep(b, name, { ...rest, lost: err === "invalid_grant" ? "grant" : "client", ...(err === "invalid_grant" ? {} : { client: undefined }) });
    await apply(b, name, null);
    return true;
  }
  return false;
}
/** Every sign-in of the bot, renewed when due: before its agent starts. */
export async function renewAll(b) { for (const name of Object.keys(await readAll(b))) { try { await renew(b, name); } catch {} } }
/** Signs the tool out: its token and header go; the app's registration is kept for the next sign-in. */
export async function signOut(b, name) {
  const e = (await readAll(b))[name];
  if (!e) return;
  const { tokens: _t, obtainedAt: _o, lost: _l, ...rest } = e;
  await keep(b, name, rest);
  await apply(b, name, null);
}
/** Forgets a removed tool's sign-in. */
export async function forget(b, name) { await keep(b, name, null); }
export const failureWords = (code) => WORDS[code] ?? WORDS.refused;

// Before an agent starts, a token that is about to end is renewed (store.js brief).
S.addLaunchHook(renewAll);

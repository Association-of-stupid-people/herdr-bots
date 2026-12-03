// The apps "Add apps" lists for a bot's tools: the vendors' own MCP servers, the ones with a route of their own (Google, Linear),
// and Composio's curated apps. Pure data and URL helpers, no files, no calls.
// After Orca's shared/bots/bot-mcp-apps.ts, renderer/.../apps/bot-app-catalog.ts, bot-app-logo-source.ts, brand-logo-tiles.ts and
// shared/composio/composio-curated-apps.ts (names, lines, categories and their order).
//
// A catalog app is { id, name, line, category, route: "mcp" | "google" | "linear", url?, variable?, signIn?, composio? }.

export const CATEGORIES = [["coding", "Coding"], ["chat", "Chat"], ["monitoring", "Monitoring"], ["docs", "Docs and projects"], ["mail", "Mail and meetings"], ["sales", "Sales and support"], ["design", "Design"]];
export const categoryName = (id) => CATEGORIES.find(([k]) => k === id)?.[1] ?? id;

/** The tile each brand's mark sits on where it isn't white (Orca's LOGO_TILES.brand); a mark is `brands/<id>.svg`. */
export const TILE = { linear: "#1c1c1c", vercel: "#1c1c1c", sentry: "#362d59", context7: "#007a55", neon: "#000000", supabase: "#1c1c1c", granola: "#b2c248", intercom: "#1c1c1c", composio: "#000000" };
const MARKS = new Set(["airtable", "atlassian", "clickup", "cloudflare", "context7", "datadog", "gitlab", "google", "granola", "intercom", "neon", "netlify", "notion", "playwright",
  "posthog", "sentry", "slack", "stripe", "supabase", "todoist", "vercel", "zapier", "linear", "composio"]);
const normalize = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
/** The brand mark file for a tool or app by its name, then its server's host words (Orca's botAppLogoSource); null when none is known. */
export function markOf(name, detail) {
  let host = [];
  try { if (/^https?:\/\//i.test(detail ?? "")) host = new URL(detail).hostname.split(".").slice(0, -1); } catch {}
  for (const word of [name, ...host]) { const key = normalize(word ?? ""); if (key && MARKS.has(key)) return key; }
  return null;
}

const mcp = (id, name, line, category, url, extra = {}) => ({ id, name, line, category, route: "mcp", url, signIn: "browser", ...extra });
export const APPS = [
  { id: "google", name: "Google", line: "Gmail, Calendar and Drive, as you", category: "mail", route: "google", composio: ["gmail"] },
  { id: "linear", name: "Linear", line: "Assigned issues and mentions", category: "docs", route: "linear", composio: ["linear"] },
  mcp("vercel", "Vercel", "Check deployments and read their logs", "coding", "https://mcp.vercel.com"),
  mcp("sentry", "Sentry", "Look into errors and the events behind them", "monitoring", "https://mcp.sentry.dev/mcp", { composio: ["sentry"] }),
  mcp("datadog", "Datadog", "Search logs, metrics and monitors", "monitoring", "https://mcp.{site}/v1/mcp", { variable: { key: "site", label: "Datadog site", default: "datadoghq.com", choices: [
    { name: "US1", place: "US East", value: "datadoghq.com" }, { name: "US3", place: "US West", value: "us3.datadoghq.com" }, { name: "US5", place: "US Central", value: "us5.datadoghq.com" },
    { name: "EU", place: "Europe", value: "datadoghq.eu" }, { name: "AP1", place: "Japan", value: "ap1.datadoghq.com" }, { name: "AP2", place: "Australia", value: "ap2.datadoghq.com" },
    { name: "UK1", place: "United Kingdom", value: "uk1.datadoghq.com" }] } }),
  mcp("posthog", "PostHog", "Query product analytics and feature flags", "monitoring", "https://mcp.posthog.com/mcp"),
  mcp("cloudflare", "Cloudflare", "Manage Workers, DNS and the rest of an account", "coding", "https://mcp.cloudflare.com/mcp"),
  mcp("supabase", "Supabase", "Query databases and manage projects", "coding", "https://mcp.supabase.com/mcp"),
  mcp("neon", "Neon", "Run SQL and manage Postgres branches", "coding", "https://mcp.neon.tech/mcp"),
  mcp("netlify", "Netlify", "Deploy sites and check their builds", "coding", "https://mcp.netlify.com/mcp"),
  mcp("gitlab", "GitLab", "Read and update issues and merge requests", "coding", "https://{host}/api/v4/mcp", { variable: { key: "host", label: "GitLab address (optional)", default: "gitlab.com", placeholder: "gitlab.example.com",
    hint: "For self-managed or Dedicated. Leave empty for GitLab.com." } }),
  mcp("context7", "Context7", "Current docs and examples for code libraries", "coding", "https://mcp.context7.com/mcp", { signIn: "none" }),
  mcp("atlassian", "Atlassian", "Jira issues and Confluence pages", "docs", "https://mcp.atlassian.com/v2/mcp", { composio: ["jira", "confluence"] }),
  mcp("notion", "Notion", "Search, read and edit pages", "docs", "https://mcp.notion.com/mcp", { composio: ["notion"] }),
  mcp("stripe", "Stripe", "Look up payments, customers and subscriptions", "sales", "https://mcp.stripe.com", { composio: ["stripe"] }),
  mcp("clickup", "ClickUp", "Manage tasks, lists and docs", "docs", "https://mcp.clickup.com/mcp", { composio: ["clickup"] }),
  mcp("airtable", "Airtable", "Query and edit bases, tables and records", "docs", "https://mcp.airtable.com/mcp", { composio: ["airtable"] }),
  mcp("todoist", "Todoist", "Add, sort and complete tasks", "docs", "https://ai.todoist.net/mcp", { composio: ["todoist"] }),
  mcp("zapier", "Zapier", "Run actions in the apps you set up in Zapier", "docs", "https://mcp.zapier.com/api/v1/connect"),
  mcp("granola", "Granola", "Search meeting notes and transcripts", "mail", "https://mcp.granola.ai/mcp"),
  mcp("intercom", "Intercom", "Search conversations, contacts and articles", "sales", "https://mcp.{site}/mcp", { variable: { key: "site", label: "Intercom region", default: "intercom.com", choices: [
    { name: "US", place: "United States", value: "intercom.com" }, { name: "EU", place: "Europe", value: "eu.intercom.com" }] }, composio: ["intercom"] }),
];

/** The curated Composio apps (Orca's COMPOSIO_CURATED_APPS), offered before a key: { slug, name, line }. */
export const COMPOSIO_APPS = [["outlook", "Outlook", "Mail, calendar and contacts"], ["microsoft_teams", "Teams", "Chats, channels and meetings"], ["notion", "Notion", "Pages, databases and comments"],
  ["jira", "Jira", "Issues, projects and sprints"], ["hubspot", "HubSpot", "Contacts, companies, deals and tickets"], ["salesforce", "Salesforce", "Accounts, leads and opportunities"],
  ["asana", "Asana", "Tasks, projects and comments"], ["airtable", "Airtable", "Bases, tables and records"], ["zendesk", "Zendesk", "Tickets, users and help center articles"],
  ["figma", "Figma", "Files, comments and components"], ["stripe", "Stripe", "Payments, customers and invoices"], ["dropbox", "Dropbox", "Files and folders"],
  ["one_drive", "OneDrive", "Files and folders"], ["confluence", "Confluence", "Pages, spaces and comments"], ["clickup", "ClickUp", "Tasks, lists and docs"],
  ["monday", "Monday", "Boards, items and updates"], ["intercom", "Intercom", "Conversations, contacts and articles"], ["zoom", "Zoom", "Meetings, recordings and transcripts"],
  ["calendly", "Calendly", "Events, invitees and booking links"], ["trello", "Trello", "Boards, lists and cards"], ["sentry", "Sentry", "Issues, events and releases"],
  ["box", "Box", "Files and folders"], ["miro", "Miro", "Boards, sticky notes and frames"], ["reddit", "Reddit", "Posts, comments and subreddits"]].map(([slug, name, line]) => ({ slug, name, line }));
/** How many curated Composio apps All apps shows before "Browse Composio apps". */
export const COMPOSIO_FIRST_LOOK = 6;
/** Composio slugs that have a direct route in the catalog (listed under Composio only in its full catalog). */
export const DIRECT_COMPOSIO = new Set(APPS.flatMap((a) => a.composio ?? []));
export const composioName = (slug, fallback) => COMPOSIO_APPS.find((a) => a.slug === slug)?.name ?? fallback ?? slug;
/** The Composio apps the section offers: none with a direct route, none the bot already has. */
export const curatedComposio = (have) => COMPOSIO_APPS.filter((a) => !DIRECT_COMPOSIO.has(a.slug) && !have.has(a.slug));

/** A search matches when any text holds it (Orca's matchesAppQuery). */
export const matches = (query, ...texts) => { const q = query.trim().toLowerCase(); return !q || texts.some((t) => String(t ?? "").toLowerCase().includes(q)); };

// ---- an app's URL with its blank ----

/** The app's server URL with its `{key}` blank filled by `value`, or by the default. */
export const appUrl = (app, value) => (app.variable ? app.url.replace(`{${app.variable.key}}`, value || app.variable.default) : app.url);
const webUrl = (text) => { try { const u = new URL(text); return u.protocol === "https:" || u.protocol === "http:" ? u : null; } catch { return null; } };

/** A typed host (or pasted address) as a URL's host and optional port: "" when empty, null for userinfo, another scheme, port 0 or a bad name. */
export function appHost(input) {
  const text = String(input).trim();
  if (!text) return "";
  const scheme = /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^:/?#]+:\d+(?:[/?#]|$)/.test(text);
  if (scheme && !/^https?:/i.test(text)) return null;
  const url = webUrl(scheme ? text.replace(/^https?:/i, "https:") : `https://${text}`);
  if (!url || !url.hostname || url.username || url.password || url.port === "0") return null;
  return url.port ? `${url.hostname}:${url.port}` : url.hostname;
}
/** The site or host an app was added at, and whether it is the default; null for a URL its template doesn't make. */
export function appPlace(app, url) {
  const v = app.variable, parsed = webUrl(url);
  if (!v || !parsed) return null;
  const makes = (value) => webUrl(appUrl(app, value))?.href === parsed.href;
  const named = v.choices ? v.choices.find((c) => makes(c.value))?.name : makes(parsed.host) ? parsed.host : undefined;
  return named === undefined ? null : { name: named, isDefault: makes() };
}
/** The tag a row shows for an app added at another site or host; null at the default. */
export const appTag = (app, url) => { const p = appPlace(app, url); return p && !p.isDefault ? p.name : null; };
/** The app a tool is, by its name and URL (a tool added at another site keeps its app's name). */
export const appOfTool = (name, url) => APPS.find((a) => a.route === "mcp" && a.id === name && (!url || a.variable || appUrl(a) === url || appPlace(a, url))) ?? null;

// What the UI tests share. env.js belongs to another worker and is replaced here by a stand-in the
// tests steer (only for ui.js and main.js; store.js keeps whatever env.js is there).
import { registerHooks } from "node:module";
import { fake, reset, mod, mount, idle } from "./support/harness.mjs";

export const env = { state: null, detects: [], install: async () => ({ terminal: "t-install" }) };
globalThis.uiEnv = env;
const stub = `
export const envNow = () => globalThis.uiEnv.state;
export async function detect(o) { globalThis.uiEnv.detects.push(o); return globalThis.uiEnv.state; }
export async function installTool(key) { return globalThis.uiEnv.install(key); }
`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./env.js" && /\/mods\/bots\/(ui|main)\.js$/.test(context.parentURL ?? "")) return { url: `data:text/javascript,${encodeURIComponent(stub)}`, format: "module", shortCircuit: true };
    return next(specifier, context);
  },
});

export const LAYOUT = { id: "root", children: [{ id: "sidebar", size: { px: 268 } }, { id: "work-stack", children: [{ id: "work-app" }, { id: "bot-view" }] }] };

/** A fresh fake machine and a mounted view. Bots are set on the view itself: no files needed to draw them. */
export async function view(role, options = {}) {
  reset({ layout: LAYOUT, ...options });
  env.state = null; env.detects = []; env.install = async () => ({ terminal: "t-install" });
  fake.shared.set("bots.view", true);
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, role === "sidebar" ? { role, block: "bots" } : { role });
  return { ...m, v: m.view };
}

export const bot = (slug, more = {}) => ({ slug, name: slug[0].toUpperCase() + slug.slice(1), home: `${fake.home}/.herdr/bots/${slug}`, agent: "claude", created: "2026-01-01T00:00:00", ...more });
export const term = (slug, status, labels = {}, address = `t-${slug}-${labels.chat ?? labels.worker ?? "home"}`) => ({ address, state: "live", status, labels: { bot: slug, ...labels } });
export const never = () => new Promise(() => {});
/** What a person typing into the message box of the shown chat does. */
export function type(v, cx, words) {
  v.showBox(cx);
  v.msg.set_value(words);
  v.msg.fire("change", {}, cx);
}
export { idle };

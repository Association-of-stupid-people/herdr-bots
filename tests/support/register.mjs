// Lets Node import the mods: "herdr", "gpui-kit" and "gpui-base" resolve to the stubs here, and
// mods/**/*.js load as ES modules (the mods have no package.json). Import this before any mod,
// and import mods with `await import()`. Needs Node 22.15+.
import { registerHooks } from "node:module";

const stubs = { herdr: "./herdr.mjs", "gpui-kit": "./gpui.mjs", "gpui-base": "./gpui.mjs" };
const mods = new URL("../../mods/", import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    if (stubs[specifier]) return { url: new URL(stubs[specifier], import.meta.url).href, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    return next(url, url.startsWith(mods) && url.split("?")[0].endsWith(".js") ? { ...context, format: "module" } : context);
  },
});

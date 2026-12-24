// Puts the gallery into a THROWAWAY Herdr app home, never the person's own.
//   node tests/gallery/setup.mjs <app home> [--page controls|lists|states|overlays|chat|accents|live|perf]
//                                [--rows <kind>-<count>|1|2|3] [--dark] [--zoom 1.25]
// Then start herdr-app with HERDR_APP_HOME=<app home> (and its own HOME and HC_SESSION, so that
// nothing reaches the running app or core) and take `herdr-app shot`. Running it again with another
// page or theme applies live. The window shows the page at 340 px on the left and wide beside it.
import { cpSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url)), repo = resolve(here, "..", "..");
const [homeArg, ...flags] = process.argv.slice(2);
const flag = (name, fallback) => (flags.includes(name) ? flags[flags.indexOf(name) + 1] : fallback);
if (!homeArg) { console.error("usage: node tests/gallery/setup.mjs <app home> [--page controls] [--rows kit] [--dark]"); process.exit(2); }
const app = resolve(homeArg);
if (!/scratch|tmp|temp/i.test(app) || app.toLowerCase() === join(homedir(), ".config", "herdr-app").toLowerCase()) {
  console.error(`${app} doesn't look like a throwaway app home (its path should name a temporary folder).`);
  process.exit(2);
}
const put = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2)); };

// The mod's own modules and icons, then the gallery as a second mod built from the same modules.
for (const to of ["bots", "bots-gallery"]) {
  rmSync(`${app}/mods/${to}`, { recursive: true, force: true });
  cpSync(join(repo, "mods", "bots"), `${app}/mods/${to}`, { recursive: true });
}
cpSync(join(here, "main.js"), `${app}/mods/bots-gallery/main.js`);
put(`${app}/mods/bots-gallery/mod.json`, { place: "none", title: "Gallery" });

const props = { page: flag("--page", "controls"), rows: flag("--rows", "kit") };
const block = (id, more) => ({ id, type: "block", content: { mod: "bots-gallery", props: { ...props, block: id } }, ...more });
put(`${app}/layouts/gallery.json`, { id: "root", type: "row", divider: { width: 1, color: "border" }, children: [block("narrow", { size: { px: 340 } }), block("wide", { size: { weight: 1 } })] });
put(`${app}/shared.json`, { "frame.welcomed": "skipped", layout: "gallery" });
put(`${app}/settings.json`, { appearance: flags.includes("--dark") ? "dark" : "light", zoom: Number(flag("--zoom", 1)) });
console.log(`gallery: ${props.page}, ${flags.includes("--dark") ? "dark" : "light"} in ${app}`);

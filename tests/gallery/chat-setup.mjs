// Puts the chat gallery into a THROWAWAY Herdr app home, never the person's own.
//   node tests/gallery/chat-setup.mjs <app home> [--page steps|asks|composer|live] [--rows …]
//        [--dark] [--zoom 1.25] [--width 340]
// Then start herdr-app with HERDR_APP_HOME=<app home> (and its own HOME and HC_SESSION) and take
// `herdr-app shot`. Running it again with another page or theme applies live.
import { cpSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { deflateSync, crc32 } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url)), repo = resolve(here, "..", "..");
const [homeArg, ...flags] = process.argv.slice(2);
const flag = (name, fallback) => (flags.includes(name) ? flags[flags.indexOf(name) + 1] : fallback);
if (!homeArg) { console.error("usage: node tests/gallery/chat-setup.mjs <app home> [--page steps] [--rows open] [--dark]"); process.exit(2); }
const app = resolve(homeArg);
if (!/scratch|tmp|temp/i.test(app) || app.toLowerCase() === join(homedir(), ".config", "herdr-app").toLowerCase()) {
  console.error(`${app} doesn't look like a throwaway app home (its path should name a temporary folder).`);
  process.exit(2);
}
const put = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2)); };

const mod = `${app}/mods/bots-chat`;
rmSync(mod, { recursive: true, force: true });
cpSync(join(repo, "mods", "bots"), mod, { recursive: true });
cpSync(join(here, "chat.js"), `${mod}/main.js`);
// The icons are asked for by their path under mods/bots.
cpSync(join(repo, "mods", "bots", "icons"), `${app}/mods/bots/icons`, { recursive: true });
put(`${mod}/mod.json`, { place: "none", title: "Chat gallery" });

// Four small pictures, one colour each, for the image chips and their preview.
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
};
const png = ([r, g, b], w = 320, h = 200) => {
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const line = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_v, i) => [r, g, b][i % 3])]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array(h).fill(line)))), chunk("IEND", Buffer.alloc(0))]);
};
mkdirSync(`${app}/pictures`, { recursive: true });
[[70, 120, 200], [220, 120, 60], [80, 160, 110], [150, 90, 180]].forEach((colour, i) => writeFileSync(`${app}/pictures/shot-${i}.png`, png(colour)));

const props = { page: flag("--page", "steps"), rows: flag("--rows", ""), pictures: `${app.replace(/\\/g, "/")}/pictures` };
const block = (id, more) => ({ id, type: "block", content: { mod: "bots-chat", props: { ...props, block: id } }, ...more });
put(`${app}/layouts/gallery.json`, { id: "root", type: "row", divider: { width: 1, color: "border" }, children: [block("narrow", { size: { px: Number(flag("--width", 340)) } }), block("wide", { size: { weight: 1 } })] });
put(`${app}/shared.json`, { "frame.welcomed": "skipped", layout: "gallery" });
put(`${app}/settings.json`, { appearance: flags.includes("--dark") ? "dark" : "light", zoom: Number(flag("--zoom", 1)) });
console.log(`chat gallery: ${props.page} ${props.rows}, ${flags.includes("--dark") ? "dark" : "light"} in ${app}`);

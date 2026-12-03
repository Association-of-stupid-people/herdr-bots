// The command palette's Bots entries (Orca: bots/bot-palette-source.tsx). Herdr reads `palette` from mod.json each time
// the palette opens, and the list is static, so the mod writes one "Open {bot}" entry per bot into its own mod.json
// when a bot is added, renamed or removed (and never otherwise: saving mod.json reloads every copy of the mod).
//
// mod.json: the fixed entries (New bot, Browse bot templates, New group, Bots) come first, then "Open {bot}" for each
// bot in the order the sidebar lists them. Each runs "bots.open-<slug>", which the sidebar's copy answers.

import { appHome, checking, readTextFile, writeTextFile } from "herdr";

const FIXED = [
  { title: "New bot", command: "bots.new", group: "Bots", words: "create bot agent teammate" },
  { title: "Browse bot templates", command: "bots.templates", group: "Bots", words: "bot templates catalog" },
  { title: "New group", command: "bots.newgroup", group: "Bots", words: "group bots room" },
  { title: "Bots", command: "mod.open", args: { name: "bots" }, group: "Bots", words: "bots home chats" },
];

/** The palette entries for these bots: the fixed ones, then one "Open {bot}" each. Purposes are left out of `words`: a change to one would reload the mod. */
export function entriesFor(bots) {
  return [...FIXED, ...bots.map((b) => ({ title: `Open ${b.name}`, command: `bots.open-${b.slug}`, group: "Bots", words: b.name }))];
}

let last = "";
/** Rewrites mod.json's palette when the bots changed. Only the copy that leads the bots calls this. */
export async function syncPalette(bots) {
  if (checking()) return;
  const palette = entriesFor(bots), key = JSON.stringify(palette);
  if (key === last) return;
  const path = `${appHome()}/mods/bots/mod.json`;
  const now = await readTextFile(path);
  if (now == null) return; // no mod.json (a copy that is not installed): none is made
  let mod = {};
  try { mod = JSON.parse(now); } catch { return; }
  if (JSON.stringify(mod.palette ?? []) !== key) await writeTextFile(path, `${JSON.stringify({ ...mod, palette }, null, 2)}\n`, now);
  last = key; // only once it is in the file
}

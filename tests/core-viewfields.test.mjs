// One class is the view of every role (main.js), and other modules keep state on it: two of them
// taking one name for two things breaks whatever was drawn from the first (nav.js once kept a
// confirmation's word where main.js keeps the card of what a bot asks).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../mods/bots/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".js"));
const source = Object.fromEntries(files.map((f) => [f, readFileSync(new URL(f, dir), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/([;{}]) \/\/ .*$/gm, "$1")]));

// What a module other than main.js calls the view it is given. (kit.js calls its own records `view`.)
const VIEW = { "kit.js": "v", default: "v|view|asker" };
const writes = (text, who) => [...text.matchAll(new RegExp(
  `(?<![\\w.$])(?:${who})\\??\\.([A-Za-z_]\\w*)\\s*(?:=(?![=>])|\\?\\?=|\\|\\|=|&&=|\\+=|-=|\\+\\+|--)|(?:\\+\\+|--|delete )(?:${who})\\.([A-Za-z_]\\w*)(?![\\w.\\[])`, "g"))].map((m) => m[1] ?? m[2]);
const writers = new Map(); // field -> the modules that write it
for (const f of files) for (const field of writes(source[f], f === "main.js" ? "this" : VIEW[f] ?? VIEW.default)) {
  if (!writers.has(field)) writers.set(field, new Set());
  writers.get(field).add(f.replace(/\.js$/, ""));
}

// State shared on purpose: one thing under one name, in every module listed. A new writer of a name is
// added here only after looking that it means that same thing; anything else takes a name of its own.
const SHARED = {
  agents: "dialogs main", bots: "dialogs main", group: "dialogs main", models: "dialogs main", pic: "dialogs main",
  picking: "dialogs files home main",
  chatLimit: "main panel", disk: "files main", dragged: "main side", factEdit: "files main", factPage: "files main", fileError: "files main",
  hideAsk: "home main", historyLimit: "files main", listError: "main side", listMax: "main side", matches: "home main", memTab: "files main panel",
  more: "home main", multi: "home main", note: "dialogs files main screens side", readError: "main panel", roomLimit: "main room", said: "files main",
  searchAt: "main side", seek: "main panel", side: "main panel", soulEdit: "files main", staleAsk: "home main", theirs: "files main", unreadFrom: "main panel",
  chatHigh: "panel room", drawn: "panel room", narrowPanel: "home panel",
};

test("no two modules write one field name on the view, unless it is one thing they share", () => {
  const found = Object.fromEntries([...writers].filter(([, m]) => m.size > 1).map(([field, m]) => [field, [...m].sort().join(" ")]));
  assert.deepEqual(found, SHARED);
});

test("every module the view is handed to calls it by a name the check above reads", () => {
  const main = source["main.js"], seen = [];
  const imported = new Map([...main.matchAll(/import \{([^}]*)\} from "\.\/([\w.]+)"/g)].flatMap((m) => m[1].split(",").map((n) => [n.trim(), m[2]])));
  for (const [, name, before] of main.matchAll(/(?<![\w.])([A-Za-z_]\w*)\(((?:[^()]*, )?)this(?=[,)])/g)) {
    const file = imported.get(name);
    if (!file) continue;
    const at = before.split(",").length - 1;
    const params = new RegExp(`(?:function ${name}|const ${name} = (?:async )?)\\(([^)]*)\\)`).exec(source[file])?.[1];
    assert.ok(params != null, `${file}: ${name}`);
    assert.match(params.split(",")[at].trim(), /^(v|view|asker)$/, `${file}: ${name} is given the view`);
    seen.push(name);
  }
  assert.ok(seen.includes("sureDialog") && seen.includes("renderSidebar") && seen.length > 8, seen.join(" "));
});

test("the view has one method of each name: a second one takes the first one's place, and says nothing", () => {
  const names = [...source["main.js"].matchAll(/^  (?:async |static )?([A-Za-z_]\w*)\([^)]*\) \{/gm)].map((m) => m[1]);
  assert.deepEqual(names.filter((n, at) => names.indexOf(n) !== at), []);
});

test("no module puts a field where the view has a method", () => {
  const methods = new Set([...source["main.js"].matchAll(/^  (?:async |static )?([A-Za-z_]\w*)\([^)]*\) \{/gm)].map((m) => m[1]));
  assert.ok(methods.has("slow") && methods.has("confirm"));
  assert.deepEqual([...writers.keys()].filter((f) => methods.has(f)), []);
  for (const f of files) if (f !== "main.js") assert.doesNotMatch(source[f], /Object\.assign\((v|view|asker)\s*,/, f);
});

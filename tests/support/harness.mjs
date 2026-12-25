// What a test imports: the hooks, the fake runtime, and helpers to load, mount and draw a mod.
//
//   import { fake, reset, mod, mount, makeBot } from "./support/harness.mjs";
//   const S = await mod("bots/store.js");
import "./register.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fake, idle } from "./herdr.mjs";
import { createContext } from "./gpui.mjs";

export * from "./herdr.mjs";
export * from "./gpui.mjs";

/**
 * A module of mods/, e.g. mod("bots/store.js"). `copy`: a number for another copy of the mod, with
 * modules of its own over the same machine (mod("bots/main.js", 2) is a second window's).
 */
export const mod = (path, copy) => import(new URL(`../../mods/${path}${copy ? `?copy=${copy}` : ""}`, import.meta.url).href);

/** Makes ~/.herdr/bots/<slug> in the fake home. `meta` goes into bot.json. */
export async function makeBot(slug, meta = {}) {
  const dir = join(fake.home, ".herdr", "bots", slug);
  await mkdir(join(dir, "items"), { recursive: true });
  await mkdir(join(dir, "memory"), { recursive: true });
  await writeFile(join(dir, "bot.json"), JSON.stringify({ name: slug[0].toUpperCase() + slug.slice(1), agent: "claude", created: "2026-01-01T00:00:00", ...meta }));
  await writeFile(join(dir, "SOUL.md"), `# ${slug}\n\nA test bot.\n`);
  await writeFile(join(dir, "MEMORY.md"), "# Memory\n");
  // Made as the app makes one: once it has taken the bots over, a new one comes with its rights.
  const state = join(fake.home, ".herdr", "bots-state");
  if (existsSync(join(state, "rights-adopted"))) {
    await mkdir(join(state, slug), { recursive: true });
    await writeFile(join(state, slug, "rights.json"), JSON.stringify({ agent: "claude", model: "", effort: "", ...meta, permission: meta.permission ?? "edits" }));
  }
  return dir;
}

/** Makes a view with these props, waits for its loading to finish, and draws it. */
export async function mount(View, props = {}) {
  fake.props = props;
  const cx = createContext(), view = new View();
  view.init?.(props, cx);
  // In the app, what runs after a first wait may find another copy's props there.
  fake.props = { role: "another-copy" };
  await idle();
  fake.props = props;
  const draw = () => { fake.props = props; return view.render(cx); };
  if (cx.failures.length) throw cx.failures[0];
  return { view, cx, draw, el: draw() };
}

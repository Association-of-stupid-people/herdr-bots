import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { fake, reset, mod, mount, makeBot, idle, texts, renderOps, resetOps } from "./support/harness.mjs";

const root = new URL("../mods/", import.meta.url);
const files = readdirSync(root, { recursive: true }).map((f) => f.replaceAll("\\", "/")).filter((f) => f.endsWith(".js"));

test("every module of the mods imports", async () => {
  assert.ok(files.length > 20);
  for (const f of files) await assert.doesNotReject(mod(f), f);
});

const layout = { id: "root", children: [{ id: "sidebar", size: { px: 268 } }, { id: "work-stack", children: [{ id: "work-app" }, { id: "bot-view" }] }] };
const roles = [
  ["sidebar", { role: "sidebar", block: "bots" }],
  ["view", { role: "view" }],
  ["new", { role: "new" }],
  ["templates", { role: "templates" }],
  ["menu", { role: "menu", items: [["Open", "open-scout"], ["Delete", "delete-scout", true]] }],
];

for (const count of [0, 3]) {
  for (const [name, props] of roles) {
    test(`the bots view draws as "${name}" with ${count} bots`, async () => {
      reset({ layout });
      fake.shared.set("bots.view", true);
      const slugs = ["scout", "clerk", "smith"].slice(0, count);
      for (const slug of slugs) await makeBot(slug);
      const { default: Bots } = await mod("bots/main.js");
      resetOps();
      const { draw, cx } = await mount(Bots, props);
      // The first ticks of its timers, then a second drawing with what they loaded.
      cx.tick();
      await idle();
      assert.deepEqual(cx.failures, []);
      const el = draw();
      assert.ok(renderOps() > 0);
      const shown = texts(el).join("\n");
      if (name === "sidebar") {
        assert.match(shown, count ? /Scout/ : /Your AI teammate/);
        for (const slug of slugs) assert.match(shown, new RegExp(slug, "i"));
      }
      if (name === "view" && count) assert.match(shown, /Scout|Smith|Clerk/);
      if (name === "menu") assert.match(shown, /Delete/);
    });
  }
}

for (const name of ["bots-agents", "bots-spaces"]) {
  test(`${name} draws with nothing open`, async () => {
    reset({ layout });
    const { default: View } = await mod(`${name}/main.js`);
    const { el, cx } = await mount(View);
    assert.ok(el);
    assert.deepEqual(cx.failures, []);
  });
}

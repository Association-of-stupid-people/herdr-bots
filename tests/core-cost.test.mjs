// What the mod starts: on Windows each program costs 50-200 ms, so the passes that repeat must not
// start more the more bots there are.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, reset, mod, mount, makeBot, idle } from "./support/harness.mjs";

test("folders are listed by one process, and idle bots cost none of their own", async () => {
  const layout = { id: "root", children: [{ id: "sidebar", size: { px: 268 } }] };
  const passes = [];
  for (const n of [1, 6]) {
    reset({ layout });
    for (let i = 0; i < n; i++) await makeBot(`bot${i}`);
    fake.commands.hc = () => ({ code: 0, stdout: "{}", stderr: "" });
    const { default: Bots } = await mod("bots/main.js");
    const { cx } = await mount(Bots, { role: "sidebar", block: "bots" });
    for (const pass of [30000, 60000]) { cx.tick(pass); await idle(); } // the first of each makes what is missing
    const counts = [];
    // (The keeper looks every two seconds in the app, so that it knows it leads when a pass comes.)
    for (const pass of [30000, 60000]) { cx.tick(2000); await idle(); const at = fake.log.exec.length; cx.tick(pass); await idle(); counts.push(fake.log.exec.length - at); }
    passes.push(counts);
  }
  assert.deepEqual(passes[1], passes[0], "six bots cost what one does");
  assert.ok(passes[1][0] <= 2 && passes[1][1] <= 3, String(passes[1]));
});

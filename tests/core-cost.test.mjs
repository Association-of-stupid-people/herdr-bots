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
    // On a busy machine a program can start a while after what asked for it: each step is waited out.
    const settled = async () => { for (let n = -1; n !== fake.log.exec.length;) { n = fake.log.exec.length; await new Promise((d) => setTimeout(d, 200)); await idle(); } };
    // (The keeper looks every two seconds in the app, so that it knows it leads when a pass comes.)
    const run = async (pass) => { await settled(); cx.tick(2000); await idle(); const at = fake.log.exec.length; cx.tick(pass); await settled(); return fake.log.exec.length - at; };
    // The first passes make what is missing, and one that comes before the keeper leads does nothing:
    // what counts is what the passes cost once two rounds running cost the same.
    let counts = [], before = "";
    for (let round = 0; round < 8; round++) {
      counts = [await run(30000), await run(60000)];
      if (counts[0] > 0 && JSON.stringify(counts) === before) break;
      before = JSON.stringify(counts);
    }
    passes.push(counts);
  }
  assert.deepEqual(passes[1], passes[0], "six bots cost what one does");
  assert.ok(passes[1][0] >= 1 && passes[1][0] <= 2 && passes[1][1] <= 3, String(passes[1]));
});

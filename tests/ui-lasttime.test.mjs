import test from "node:test"; import assert from "node:assert/strict"; import { mkdirSync, writeFileSync } from "node:fs"; import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, idle } from "./support/harness.mjs"; import { LAYOUT } from "./ui-helpers.mjs";
const S = await mod("bots/store.js"), settle = async () => { for (let i = 0; i < 14; i++) await idle(); };
let turn = 0;
async function open(homeAgo, last) {
  const H = `66666666-6666-6666-6666-0000000001${++turn}0`, C = `66666666-6666-6666-6666-0000000002${turn}0`;
  reset({ layout: LAYOUT }); await makeBot("scout", { first: false }); fake.shared.set("bots.view", true);
  const { default: Bots } = await mod("bots/main.js"); const { view: v, cx } = await mount(Bots, { role: "view" });
  const [b] = await S.listBots(), now = Date.now();
  await S.saveMeta(b, { session: H, chats: [{ id: "side", title: "Side", session: C }] });
  const dir = join(fake.home, ".claude", "projects", "p"); mkdirSync(dir, { recursive: true });
  const put = (id, ago, text) => writeFileSync(join(dir, `${id}.jsonl`), [["user", "q", 1000], ["assistant", text, 0]].map(([type, t, d], n) => JSON.stringify({ type, uuid: `${id}-${n}`, timestamp: new Date(now - ago - d).toISOString(), message: { role: type, content: [{ type: "text", text: t }] } })).join("\n") + "\n");
  put(H, homeAgo, "home answer"); put(C, 5000, "just now");
  v.bots = await S.listBots(); v.pick("scout", cx); v.selectChat("side", cx); await settle(); v.loadChat(cx); await settle();
  // What a finished turn in the side chat writes (main.js, "if (said)").
  fake.shared.set("bots.last", last ? { scout: { text: last.text, at: now - last.ago } } : {});
  v.selectChat("home", cx); await settle(); v.loadChat(cx); await settle();
  const z = fake.shared.get("bots.last")?.scout; return { ...z, ago: Math.round((now - z?.at) / 1000) };
}
test("opening an older Home Chat does not make the bot's row older", async () => {
  const z = await open(3600000, { text: "Side · just now", ago: 5000 }); assert.equal(z.ago, 5, JSON.stringify(z)); assert.equal(z.text, "Side · just now");
});
test("a newer line in Home still takes the row", async () => {
  const z = await open(2000, { text: "Side · just now", ago: 5000 }); assert.equal(z.text, "home answer"); assert.equal(z.ago, 2);
});
test("a bot with nothing known yet gets Home's last line", async () => { const z = await open(3600000, null); assert.equal(z.text, "home answer"); assert.equal(z.ago, 3600); });

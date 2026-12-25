// Where the new chat and the rebuilt screens meet: the boxes' focus, drafts, a search hit, replies,
// and what the last review of the dialogs left.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, idle, walk, fire, texts } from "./support/harness.mjs";
import { view, bot, LAYOUT, type } from "./ui-helpers.mjs";

const S = await mod("bots/store.js"), G = await mod("bots/groups.js"), T = await mod("bots/trash.js"), H = await mod("bots/history.js");
const botDir = (slug) => join(fake.home, ".herdr", "bots", slug);
const settle = async () => { for (let i = 0; i < 12; i++) await idle(); };

/** A view over the real bot "scout". */
async function scout() {
  reset({ layout: LAYOUT });
  fake.shared.set("bots.view", true);
  await makeBot("scout", { first: false });
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, { role: "view" });
  const [b] = await S.listBots();
  const v = m.view;
  v.bots = [b];
  v.pick("scout", m.cx);
  await settle();
  return { v, cx: m.cx, b, draw: () => v.render(m.cx) };
}

test("the message boxes keep hearing their own focus and blur, and are where the keyboard goes back to", async () => {
  const { v, cx } = await scout();
  for (const [field, box] of [["msg", "box"], ["roomMsg", "roomBox"]]) {
    v[field].fire("focus", {}, cx);
    assert.equal(v[box].focused, true, `${field}: its box knows it is typed in`);
    assert.equal(v.fieldNow(), v[field], field);
    v[field].fire("blur", {}, cx);
    assert.equal(v[box].focused, false, field);
    assert.equal(v.fieldNow(), null, field);
  }
  type(v, cx, "half a thought");
  v.msg.fire("focus", {}, cx);
  v.msg.fire("blur", {}, cx);
  await settle();
  const file = join(fake.home, ".herdr", "bots-state", "scout", "draft-home.json");
  assert.match(existsSync(file) ? readFileSync(file, "utf8") : "", /half a thought/, "leaving the box writes its draft");
});

test("the fields of a chat's cards and of the queue's editor get the keyboard back too", async () => {
  const { v, cx } = await scout();
  for (const field of [v.asking.words[1], v.asking.reply, v.queueUi.input]) {
    field.fire("focus", {}, cx);
    assert.equal(v.fieldNow(), field);
    field.fire("blur", {}, cx);
    assert.equal(v.fieldNow(), null);
  }
});

const drawn = (el) => walk(el).flatMap((e) => e.$calls.filter(([name]) => name === "id").map(([, a]) => String(a[0])));

/** The Home Chat on a session file of `n` messages: longer than what the panel reads. */
async function long(n) {
  const made = await scout();
  const id = `55555555-5555-5555-5555-${String(n).padStart(12, "0")}`; // (the store remembers where a session is)
  await S.saveMeta(made.b, { session: id });
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  const line = (i) => JSON.stringify({ type: "user", uuid: `u${i}`, timestamp: "2026-01-01T10:00:00Z", message: { content: `message ${i}` } });
  writeFileSync(join(dir, `${id}.jsonl`), Array.from({ length: n }, (_, i) => `${line(i)}\n`).join(""));
  made.v.bots = await S.listBots();
  made.v.loadChat(made.cx);
  await settle();
  assert.equal(made.v.items[0]?.id, `u${Math.max(0, n - 400)}`, "only the last 400 lines are read");
  made.draw();
  const pick = async (message) => {
    fake.shared.set("bots.pick", { slug: "scout", chat: "home", message, n: Date.now() + Math.random() });
    made.v.quick(made.cx);
    await settle();
  };
  return { ...made, pick };
}

test("a search hit older than what the panel reads is read back to, and stays through the next read", async () => {
  const { v, cx, draw, pick } = await long(900);
  await pick("u20");
  v.loadChat(cx); // one more read lands before the panel is drawn
  await settle();
  assert.ok(drawn(draw()).includes("msg-u20"), "its row is drawn");
  assert.equal(v.at.following, false);
  v.loadChat(cx);
  await settle();
  assert.ok(drawn(draw()).includes("msg-u20"), "still there after another read");
});

test("a search hit that is not in the conversation any more is said, not passed over", async () => {
  const { v, draw, pick } = await long(500);
  await pick("gone-1");
  draw();
  assert.match(v.note ?? "", /further back|too far back|isn't in/);
  assert.equal(v.seek, null, "and it is not looked for again");
});

test("a search hit is shown at its message, also one far above the newest", async () => {
  const { v, draw, pick } = await long(200);
  await pick("u20");
  const el = draw();
  assert.ok(drawn(el).includes("msg-u20"), "its row is drawn");
  const at = v.at.handle.scrolled.at(-1);
  assert.equal(typeof at, "number", "scrolled to a row, not to the end");
  assert.ok(at < 20, `near the top of what is drawn, was ${at}`);
  assert.equal(v.at.following, false, "and the reader stays there");
  const again = v.at.handle.scrolled.length;
  draw();
  assert.ok(!v.at.handle.scrolled.slice(again).includes(at), "once");
});

test("a hit picked on the chats screen carries its message to the view", async () => {
  reset({ layout: LAYOUT });
  fake.shared.set("bots.view", true);
  await makeBot("scout", { first: false });
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, { overlay: "o1", role: "chats", slug: "scout" });
  await settle();
  m.view.screen.state.text = "twenty";
  m.view.screen.state.found = { rows: [{ chat: "home", title: "Home Chat", closed: false, at: 1, ranges: null, hits: [{ id: "u20", role: "user", at: 1, snippet: "twenty", ranges: [] }] }], searching: false, searched: 1, total: 1 };
  const row = walk(m.view.render(m.cx)).find((e) => e.$calls.some(([name, a]) => name === "id" && String(a[0]).startsWith("chat-hit-home-u20")));
  fire(row, "on_click", {}, m.cx);
  await settle();
  assert.equal(fake.shared.get("bots.pick")?.message, "u20");
});

test("a reply mode picked in one window's room changes only that room", async () => {
  const side = await view("sidebar");
  await makeBot("ann"); await makeBot("bob");
  const bots = await S.listBots();
  const one = await G.createGroup("One", bots), two = await G.createGroup("Two", bots);
  const list = await G.listGroups();
  const { default: Bots } = await mod("bots/main.js");
  const views = [];
  for (const g of [one, two]) {
    const { view: v, cx } = await mount(Bots, { role: "view" });
    Object.assign(v, { bots, groups: list, group: list.find((x) => x.id === g.id), room: g.id });
    views.push({ v, cx });
  }
  side.v.bots = bots;
  const before = list.find((x) => x.id === two.id).reply.kind;
  views[0].v.setReplies("all", views[0].cx);
  await settle();
  const kinds = Object.fromEntries((await G.listGroups()).map((g) => [g.id, g.reply?.kind]));
  assert.deepEqual([kinds[one.id], kinds[two.id]], ["all", before]);
});

test("the New bot dialog names the folder the bot will really get", async () => {
  reset({ layout: LAYOUT });
  await makeBot("ann");
  await T.deleteBot((await S.listBots())[0], Date.now());
  mkdirSync(join(fake.home, ".herdr", "bots-state", "ann-2"), { recursive: true });
  const { default: Bots } = await mod("bots/main.js");
  const m = await mount(Bots, { overlay: "o1", role: "new" });
  await settle();
  m.view.fName.set_value("Ann");
  m.view.fName.fire("change", {}, m.cx);
  await settle();
  assert.match(texts(m.view.render(m.cx)).join("\n"), /Folder: ~\/\.herdr\/bots\/ann-3\b/);
});

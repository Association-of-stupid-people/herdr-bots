// find.js: one list to search, with or without Vietnamese accents, recent and likely things first.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";

const F = await mod("bots/find.js");
const S = await mod("bots/store.js");

const entry = (id, title, more = {}) => ({ id, kind: "chat", title, subtitle: "", command: "x", shortcut: "", at: 0, urgent: false, ...more });
const titles = (list, text, options) => F.search(F.index(list), text, options).map((r) => r.entry.title);

test("Vietnamese is found with and without its accents, and the accents typed count", () => {
  const list = ["Hoa don thang 3", "Hóa đơn tháng 3", "Hoà giải", "Má Năm", "Ma quỷ", "Đường đi"].map((t, i) => entry(`e${i}`, t));
  assert.deepEqual(titles(list, "hoa don").slice(0, 2).sort(), ["Hoa don thang 3", "Hóa đơn tháng 3"]);
  assert.equal(titles(list, "hóa đơn")[0], "Hóa đơn tháng 3");
  assert.equal(titles(list, "hoá đơn")[0], "Hóa đơn tháng 3", "the other way of placing a tone");
  assert.equal(titles(list, "hóa don")[0], "Hóa đơn tháng 3", "half of the accents typed");
  assert.equal(titles(list, "má")[0], "Má Năm");
  assert.deepEqual(titles(list, "ma").slice(0, 2).sort(), ["Ma quỷ", "Má Năm"]);
  assert.equal(titles(list, "duong")[0], "Đường đi", "d finds đ");
  assert.equal(titles(list, "DƯỜNG").length, 1);
  assert.deepEqual(titles(list, "zzz"), []);
});

test("the ranges mark the words in the title as it is written", () => {
  const made = F.index([entry("a", "Sửa lỗi đăng nhập")]);
  const [hit] = F.search(made, "dang nhap");
  assert.deepEqual(hit.ranges.map(([a, z]) => hit.entry.title.normalize().slice(a, z)), ["đăng", "nhập"]);
  // The same title written in parts (as macOS writes file names).
  const split = F.index([entry("b", "Sửa lỗi đăng nhập".normalize("NFD"))]);
  assert.deepEqual(F.search(split, "loi")[0].ranges.map(([a, z]) => split[0].made.title.slice(a, z)), ["lỗi"]);
});

test("a start beats a middle, initials and the subtitle are found, and every word must be somewhere", () => {
  const list = [entry("1", "Review pull requests"), entry("2", "Pull request review"), entry("3", "Spreadsheet"), entry("4", "Notes", { subtitle: "Scout" })];
  assert.equal(titles(list, "pull")[0], "Pull request review");
  assert.equal(titles(list, "prr")[0], "Pull request review");
  assert.equal(titles(list, "scout")[0], "Notes");
  assert.deepEqual(titles(list, "review notes"), []);
});

test("with nothing typed: what was picked lately, then what needs the owner; templates and settings wait to be asked", () => {
  const now = Date.now(), list = [entry("old", "Old chat", { at: now - 9e8 }), entry("new", "New chat", { at: now }), entry("i", "Item", { kind: "item", urgent: true }),
    entry("template:x", "A template", { kind: "template" }), entry("setting:x", "Settings", { kind: "setting" }), entry("picked", "Picked before")];
  assert.deepEqual(titles(list, "", { now, recent: { picked: now - 1000 } }), ["Picked before", "Item", "New chat", "Old chat"]);
  assert.equal(titles(list, "template", { now })[0], "A template");
});

test("thousands of entries are searched at once", () => {
  const made = F.index(Array.from({ length: 5000 }, (_, i) => entry(`e${i}`, `Đoạn chat số ${i} về hóa đơn và báo cáo tuần`)));
  const t = Date.now();
  for (const q of ["h", "ho", "hoa", "hoa d", "hóa đơn 4999"]) F.search(made, q);
  assert.ok(Date.now() - t < 2000, `${Date.now() - t} ms for five keys`);
  assert.equal(F.search(made, "hoa don 4999")[0].entry.id, "e4999");
});

test("the entries are what there is: bots, chats, items, groups, templates, settings and actions", async () => {
  reset();
  const dir = await makeBot("scout", { chats: [{ id: "c1", title: "Báo cáo tuần", session: "s" }], closed: [{ id: "c2", title: "Cũ", session: "t", agent: "claude" }] });
  writeFileSync(join(dir, "items", "1.json"), JSON.stringify({ title: "Gửi hóa đơn", status: "needs_you", ask: { question: "?" } }));
  writeFileSync(join(dir, "items", "2.json"), "{ broken");
  const bots = await S.listBots(), items = await F.itemsOf(bots);
  const list = F.entries({ bots, items, groups: [{ id: "g1", name: "Sáng", members: ["scout"] }], templates: [{ id: "pr", name: "Pull request review" }], shortcuts: { new: "ctrl-alt-n" } });
  const by = new Map(list.map((e) => [e.id, e]));
  assert.equal(by.size, list.length, "every id once");
  assert.deepEqual([by.get("chat:scout/c1").command, by.get("chat:scout/c2").command, by.get("bot:scout").command], ["chatopen-scout~c1", "reopen-scout~c2", "open-scout"]);
  assert.deepEqual([by.get("item:scout#1").title, by.get("item:scout#1").urgent, by.get("item:scout#2")], ["#1 Gửi hóa đơn", true, undefined]);
  assert.deepEqual([by.get("group:g1").command, by.get("template:pr").command, by.get("setting:scout").command, by.get("action:new").shortcut], ["groupopen-g1", "templates", "settings-scout", "ctrl-alt-n"]);
});

test("what was picked is kept, the newest fifty, and a broken file is not in the way", async () => {
  reset();
  mkdirSync(join(fake.home, ".herdr", "bots-state"), { recursive: true });
  writeFileSync(join(fake.home, ".herdr", "bots-state", "find.json"), "[not json");
  assert.deepEqual(await F.loadRecent(), {});
  for (let i = 1; i <= 55; i++) await F.picked(`e${i}`, i * 1000);
  const recent = await F.loadRecent();
  assert.equal(Object.keys(recent).length, 50);
  assert.ok(recent.e55 && !recent.e5);
});

test("with nothing typed, bots, chats and what needs the owner lead; finished and canceled items are only searched for", async () => {
  reset();
  await makeBot("scout", { chats: [{ id: "c1", title: "Plans", session: "00000000-0000-4000-8000-000000000001", created: "2026-11-01T00:00:00" }] });
  const now = Date.now(), item = (n, title, status) => ({ n, title, status, mtime: now });
  const made = (F.entries({ bots: await S.listBots(), groups: [{ id: "g", name: "Room", members: ["scout"] }],
    items: { scout: [item(1, "Open one", "planned"), item(2, "Asks", "needs_you"), item(3, "Finished", "done"), item(4, "Dropped", "canceled")] } }));
  const shown = titles(made, "", { now });
  assert.equal(shown[0], "#2 Asks");
  assert.deepEqual(shown.slice(1, 4), ["Scout", "Plans", "Room"]);
  assert.ok(shown.indexOf("#1 Open one") > 3, String(shown));
  assert.ok(!shown.some((x) => /Finished|Dropped/.test(x)), String(shown));
  assert.ok(!titles(made, "", { now, recent: { "item:scout#3": now } }).includes("#3 Finished"), "not for having been picked");
  assert.equal(titles(made, "finished", { now })[0], "#3 Finished");
  assert.equal(titles(made, "dropped", { now })[0], "#4 Dropped");
});

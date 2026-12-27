// What really can't be read, on this machine's own sh: it is an error, never "nothing there".
// Its own file, so that the bot list starts cold.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fake, mod, makeBot, texts, byId, walk, idle } from "./support/harness.mjs";
import { view } from "./ui-helpers.mjs";

/** Takes the right to read `path` away. Returns what gives it back. */
function lock(path) {
  if (process.platform === "win32") {
    execFileSync("icacls", [path, "/deny", `${process.env.USERNAME}:(RD)`], { stdio: "ignore" });
    return () => execFileSync("icacls", [path, "/remove:d", process.env.USERNAME], { stdio: "ignore" });
  }
  chmodSync(path, 0o000);
  return () => chmodSync(path, 0o700);
}
// Some accounts read what they are denied: root, and a Windows administrator run elevated (CI's runner),
// for whom Git's tools open anything. Nothing can be locked for them, so there is nothing to show.
function readsAnyway() {
  if (process.platform !== "win32") return process.getuid?.() === 0;
  const dir = mkdtempSync(join(tmpdir(), "herdr-bots-lock-")), unlock = lock(dir);
  try {
    execFileSync(join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "usr", "bin", "ls.exe"), [dir], { stdio: "ignore" });
    return true;
  } catch { return false; } finally { unlock(); rmdirSync(dir); }
}
const root = readsAnyway() && "this account reads what it is denied, so nothing can be made unreadable";
const textOf = (el) => texts(el).join("\n");

test("a bots folder that can't be listed is an error, not a first run", { skip: root }, async () => {
  for (const role of ["view", "sidebar"]) {
    const m = await view(role);
    assert.match(textOf(m.draw()), /Your AI teammate/, `${role}: really none yet`);
    await makeBot("scout");
    const unlock = lock(`${fake.home}/.herdr/bots`);
    try {
      await m.v.reload(m.cx);
      await idle();
      const shown = textOf(m.draw());
      assert.match(shown, /Couldn't read the bots folder/, role);
      assert.doesNotMatch(shown, /Your AI teammate/, role);
      // A long path in the error wraps or is cut; it does not widen the view past the window.
      if (role === "view") {
        // the column that holds the placeholder itself, not any wrapper further out
        const has = (e, name) => e.$calls?.some(([n]) => n === name);
        const column = walk(m.draw()).find((e) => e.$kids.some((box) => box.$kids?.some((k) => k.$calls?.some(([n, a]) => n === "id" && a[0] === "read-error"))));
        assert.ok(has(column, "min_w"));
      }
    } finally { unlock(); }
  }
});

test("a conversation file that can't be read is an error, not an empty chat", { skip: root }, async () => {
  const m = await view("view");
  const { v, cx, draw } = m;
  const S = await mod("bots/store.js");
  const session = "00000000-0000-4000-8000-000000000001";
  await makeBot("scout", { chats: [{ id: "c1", title: "Side", session }] });
  await mkdir(`${fake.home}/.claude/projects/p`, { recursive: true });
  const file = `${fake.home}/.claude/projects/p/${session}.jsonl`;
  await writeFile(file, `${JSON.stringify({ type: "user", uuid: "u1", timestamp: "2026-01-01T10:00:00Z", message: { content: "what was said" } })}\n`);
  assert.deepEqual((await S.claudeTranscript(session, 400, true)).map((i) => i.text), ["what was said"]);
  const unlock = lock(file);
  try {
    await assert.rejects(S.claudeTranscript(session, 400, true));
    v.bots = await S.listBots(); v.listed = true; v.itemsBy.scout = []; v.workersBy.scout = [];
    v.pick("scout", cx, "c1");
    await idle();
    const el = draw();
    assert.ok(byId(el, "read-error"));
    assert.doesNotMatch(textOf(el), /A side chat/);
  } finally { unlock(); }
});

test("an items or automations folder that can't be listed says so, and calls nothing empty", { skip: root }, async () => {
  const m = await view("view");
  const { v, cx, draw } = m;
  const dir = await makeBot("shut", { first: false });
  await mkdir(`${dir}/automations`, { recursive: true });
  const S = await mod("bots/store.js");
  const locks = [lock(`${dir}/items`), lock(`${dir}/automations`)];
  try {
    await v.reload(cx); await idle();
    v.pick("shut", cx); await idle();
    let shown = textOf(draw());
    assert.match(shown, /Couldn't read the items: .*shut\/items can't be listed\./s);
    assert.match(shown, /Couldn't read the automations: .*shut\/automations can't be listed\./s);
    assert.doesNotMatch(shown, /Items appear here when/);
    assert.equal((await S.listDirs([`${dir}/items`, `${dir}/memory`])).get(`${dir}/items`), null);
  } finally { for (const unlock of locks) unlock(); }
  await writeFile(`${dir}/items/1.json`, JSON.stringify({ n: 1, title: "Back again", status: "working" }));
  await v.reload(cx); await idle();
  const shown = textOf(draw());
  assert.doesNotMatch(shown, /can't be listed/);
  assert.match(shown, /Back again/);
});

// The test machine itself: nothing a test does reaches the desktop of whoever runs it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fake, reset, mod, mount, makeBot, createContext, div, InputState, ScrollHandle } from "./support/harness.mjs";

test("what a test copies on Windows lands in the test's own clipboard, never the real one", { skip: process.platform !== "win32" && "only Windows has its own clip.exe on PATH" }, async () => {
  reset();
  const { exec } = await mod("bots/win.js");
  const fwd = (p) => p.replaceAll("\\", "/").toLowerCase();
  const which = fwd((await exec("sh", ["-c", "command -v clip.exe"])).stdout.trim());
  assert.equal(which, fwd(join(fake.bin, "clip.exe"))); // nothing is piped before this holds
  assert.equal((await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", "Tiếng Việt"])).code, 0);
  assert.equal(await readFile(join(fake.home, "clipboard"), "utf8"), "Tiếng Việt");
  // PowerShell, which holds the other ways to it (and the dialogs), is not there at all.
  assert.equal((await exec("powershell.exe", ["-NoProfile", "-Command", "exit 0"])).code, 127);
});

// What so far only the app showed, and the fake host now does as the app does.
test("a timer's context is dead once its callback has returned", () => {
  const cx = createContext();
  let kept;
  cx.timer.after(10, (c) => { kept = c; c.notify(); });
  cx.tick();
  assert.throws(() => kept.notify(), /no longer valid/);
});

test("a field that is given a second handler for the same event says so: in the app it would replace the first", () => {
  const field = InputState.new();
  field.on("focus", () => {});
  field.on("blur", () => {});
  assert.throws(() => field.on("focus", () => {}), /replaces/);
});

test("a scroll handle that was released cannot be used", () => {
  const handle = ScrollHandle.new();
  handle.scroll_to_item(1);
  handle.release();
  for (const use of [() => handle.offset(), () => handle.scroll_to_item(0), () => handle.viewport_size(), () => handle.content_size(), () => handle.scroll_to_bottom()]) assert.throws(use, /released/);
});

test("a second copy of the mod has a module of its own, over the same disk and shared values", async () => {
  reset();
  const one = await mod("bots/win.js"), same = await mod("bots/win.js"), other = await mod("bots/win.js", 2);
  assert.equal(one, same);
  assert.notEqual(one.exec, other.exec);
  // What it imports is its own too: state.js of the second copy is not the first's.
  const S = await mod("bots/store.js"), S2 = await mod("bots/store.js", 2);
  assert.notEqual(S.listBots, S2.listBots);
  await makeBot("scout");
  assert.deepEqual((await S2.listBots()).map((b) => b.slug), ["scout"]);
});

test("props read after a first wait are another copy's", async () => {
  reset();
  const { props } = await import("./support/herdr.mjs");
  let early, late;
  class Reads { init() { early = props().slug; Promise.resolve().then(() => { late = props()?.slug; }); } render() { return div(); } }
  const m = await mount(Reads, { slug: "mine" });
  assert.equal(early, "mine");
  assert.notEqual(late, "mine");
  m.draw();
});

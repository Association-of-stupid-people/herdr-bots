// schedule.js: the form of an automation, to and from what runs.js reads, over the clock changes too.
process.env.TZ = "America/New_York";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { reset, mod, makeBot } from "./support/harness.mjs";

const C = await mod("bots/schedule.js");
const R = await mod("bots/runs.js");
const S = await mod("bots/store.js");
const cron = await mod("bots/cron.js");

const form = (when, more = {}) => ({ ...C.blank(), name: "Báo cáo sáng", prompt: "Tóm tắt", ...more, when: { ...C.blank().when, ...when } });
const at = (text) => new Date(text).getTime();

test("each kind of schedule becomes its cron line and comes back as itself", () => {
  for (const [when, line] of [
    [{ kind: "minutes", every: 15 }, "*/15 * * * *"], [{ kind: "minutes", every: 1 }, "* * * * *"],
    [{ kind: "hours", every: 2, minute: 5 }, "5 */2 * * *"], [{ kind: "hours", every: 1, minute: 0 }, "0 * * * *"],
    [{ kind: "daily", time: "18:30" }, "30 18 * * *"], [{ kind: "weekdays", time: "09:00" }, "0 9 * * 1-5"],
    [{ kind: "weekly", days: [0, 6], time: "10:00" }, "0 10 * * 0,6"], [{ kind: "monthly", day: 31, time: "07:00" }, "0 7 31 * *"],
    [{ kind: "custom", cron: "0 9 1-7 * 1" }, "0 9 1-7 * 1"],
  ]) {
    assert.equal(C.cronOf({ ...C.blank().when, ...when }), line);
    const back = C.whenOf(line);
    assert.equal(back.kind, when.kind, line);
    assert.equal(C.cronOf(back), line);
  }
  for (const [line, kind] of [["0 9 * * 1,2,3,4,5", "weekdays"], ["0 9 * * 7", "weekly"], ["0 9 * 3 *", "custom"], ["0,30 9 * * *", "custom"], ["junk", "custom"]]) assert.equal(C.whenOf(line).kind, kind, line);
});

test("what is wrong is said in words, and what only surprises is a warning", () => {
  const texts = (f, o) => { const r = C.check(f, o); return [r.errors.map((e) => e.field), r.warnings.map((e) => e.field)]; };
  assert.deepEqual(texts(form({})), [[], []]);
  assert.deepEqual(texts({ ...form({}), name: " ", prompt: "" }), [["name", "prompt"], []]);
  assert.deepEqual(texts(form({ kind: "minutes", every: 7 })), [[], ["every"]]);
  assert.deepEqual(texts(form({ kind: "minutes", every: 0 })), [["every"], []]);
  assert.deepEqual(texts(form({ kind: "daily", time: "25:00" })), [["time"], []]);
  assert.deepEqual(texts(form({ kind: "weekly", days: [] })), [["days"], []]);
  assert.deepEqual(texts(form({ kind: "monthly", day: 30 })), [[], ["day"]]);
  assert.deepEqual(texts(form({ kind: "custom", cron: "0 9 31 2 *" })), [["cron"], []]);
  assert.deepEqual(texts(form({ kind: "once", date: "2027-02-30", time: "09:00" }), { now: at("2027-01-01T00:00") }), [["date"], []]);
  assert.deepEqual(texts(form({ kind: "once", date: "2026-12-31", time: "09:00" }), { now: at("2027-01-01T00:00") }), [["date"], []]);
  assert.deepEqual(texts(form({}), { paused: true }), [[], ["enabled"]]);
});

test("the preview is what the runner will do when the clocks go forward: the skipped run is made at once after", () => {
  const now = at("2027-03-12T12:00"), rows = C.preview(form({ kind: "daily", time: "02:30" }), now);
  assert.deepEqual(rows.map((r) => r.text), ["Sat, Mar 13, 2:30 AM", "Sun, Mar 14, 3:00 AM", "Mon, Mar 15, 2:30 AM", "Tue, Mar 16, 2:30 AM", "Wed, Mar 17, 2:30 AM"]);
  assert.match(rows[1].note, /2:30 AM doesn't exist: it runs at 3:00 AM/);
  // runs.js's own rule, minute by minute, gives the same runs.
  const ran = [];
  for (let last = now, t = now; t <= rows.at(-1).at; t += 60000) { const due = cron.latestDue("30 2 * * *", last, t, 722); if (due) ran.push(due); last = t; }
  assert.deepEqual(ran, rows.map((r) => r.at));
  // A run that doesn't fall in the skipped hour says nothing about it.
  assert.ok(C.preview(form({ kind: "weekly", days: [3], time: "02:30" }), now).every((r) => !r.note));
  assert.ok(C.preview(form({ kind: "minutes", every: 30 }), at("2027-03-14T01:15"), 3).every((r) => !r.note));
});

test("when the clocks go back a run is made once, and the preview says so", () => {
  const now = at("2027-11-05T12:00"), rows = C.preview(form({ kind: "daily", time: "01:30" }), now, 3);
  assert.deepEqual(rows.map((r) => r.text), ["Sat, Nov 6, 1:30 AM", "Sun, Nov 7, 1:30 AM", "Mon, Nov 8, 1:30 AM"]);
  const often = C.preview(form({ kind: "minutes", every: 30 }), at("2027-11-07T00:45"), 4);
  assert.deepEqual(often.map((r) => r.text), ["Sun, Nov 7, 1:00 AM", "Sun, Nov 7, 1:30 AM", "Sun, Nov 7, 2:00 AM", "Sun, Nov 7, 2:30 AM"]);
  assert.match(often[2].note, /clocks went back/);
});

test("once: a time that passed, or that the night skips, is said", () => {
  const now = at("2027-03-01T00:00");
  assert.match(C.preview(form({ kind: "once", date: "2027-03-14", time: "02:30" }), now)[0].note, /doesn't exist: it runs at 3:30 AM/);
  assert.match(C.preview(form({ kind: "once", date: "2027-02-01", time: "09:00" }), now)[0].note, /passed/);
  assert.equal(C.preview(form({ kind: "once", date: "2027-04-01", time: "09:00" }), now)[0].note, "");
});

test("saving never replaces another automation, and what is saved reads back as the form", async () => {
  reset();
  await makeBot("scout");
  const [b] = await S.listBots();
  assert.equal(await C.save(b, form({ kind: "weekdays", time: "08:00" })), "bao-cao-sang.json");
  assert.equal(await C.save(b, form({ kind: "once", date: "2099-01-02", time: "07:05" }, { name: "Bao cao sang" })), "bao-cao-sang-2.json");
  const all = await R.listAutomations(b);
  assert.deepEqual(all.map((a) => [a.file, a.cron, a.atText]).sort(), [["bao-cao-sang-2.json", "", "2099-01-02T07:05"], ["bao-cao-sang.json", "0 8 * * 1-5", ""]]);
  const first = C.formOf(all.find((a) => a.file === "bao-cao-sang.json"));
  assert.deepEqual([first.name, first.when.kind, first.when.time], ["Báo cáo sáng", "weekdays", "08:00"]);
  // Edited under another name, it stays the same file.
  assert.equal(await C.save(b, { ...first, name: "Khác" }), "bao-cao-sang.json");
  assert.equal((await R.listAutomations(b)).length, 2);
  const once = C.formOf(all.find((a) => a.atText));
  assert.deepEqual([once.when.kind, once.when.date, once.when.time], ["once", "2099-01-02", "07:05"]);
  await assert.rejects(C.save(b, form({ kind: "weekly", days: [] })), /at least one day/);
});

test("the history is what runs.js wrote: newest first, with when, how long, what came and where", async () => {
  reset();
  await makeBot("scout");
  const [b] = await S.listBots();
  mkdirSync(S.stateDir(b), { recursive: true });
  const file = (name, rows) => writeFileSync(join(S.stateDir(b), name), rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n");
  file("run-history.jsonl", [{ at: 1000, name: "A", outcome: "skipped", note: "Scout is paused." }, "{ torn", { at: 9000, name: "B", outcome: "completed", note: "short", session: "s-b", took: 4000 }, { at: 7000, name: "C", outcome: "started", note: "In the Home Chat." }, { at: 8000, name: "D", outcome: "failed", note: "ran too long", session: "s-d", took: 100 }]);
  file("results.jsonl", [{ id: "1", at: 9000, name: "B", outcome: "finished", text: "the whole result", session: "s-b" }]);
  writeFileSync(join(S.stateDir(b), "runs.json"), JSON.stringify([{ id: "r", name: "E", session: "s-e", at: 9500 }]));
  const rows = await C.history(b);
  assert.deepEqual(rows.map((r) => [r.name, r.outcome, r.at, r.took, r.text, r.session, r.chat]), [
    ["E", "running", 9500, null, "", "s-e", null], ["D", "failed", 7900, 100, "ran too long", "s-d", null], ["C", "started", 7000, null, "In the Home Chat.", null, "home"],
    ["B", "finished", 5000, 4000, "the whole result", "s-b", null], ["A", "skipped", 1000, null, "Scout is paused.", null, null]]);
  assert.equal((await C.history(b, 2)).length, 2);
});

test("a day that comes only every few years is found, and saved", () => {
  const now = at("2026-12-25T12:00");
  assert.equal(cron.next("0 9 29 2 *", now), at("2028-02-29T09:00"));
  assert.equal(cron.next("0 9 29 2 *", at("2096-03-01T00:00")), at("2104-02-29T09:00"));
  assert.equal(cron.next("0 9 30 2 *", now), null);
  assert.deepEqual(C.check(form({ kind: "custom", cron: "0 9 29 2 *" }), { now }).errors, []);
  assert.deepEqual(C.check(form({ kind: "custom", cron: "0 9 30 2 *" }), { now }).errors.map((e) => e.field), ["cron"]);
});

test("a line the plain form can't hold stays as written, and can be saved unchanged", () => {
  for (const line of ["*/60 * * * *", "0 */24 * * *", "0 */30 * * *", "*/90 * * * *"]) {
    const when = C.whenOf(line);
    assert.equal(when.kind, "custom", line);
    assert.equal(C.cronOf(when), line);
    assert.deepEqual(C.check(form(when)).errors, [], line);
  }
});

test("an automation file that can't be read is not written over", async () => {
  reset();
  await makeBot("scout", { first: false });
  const [b] = await S.listBots();
  mkdirSync(join(b.home, "automations"), { recursive: true });
  const torn = join(b.home, "automations", "bao-cao-sang.json");
  writeFileSync(torn, '{"name": "Báo');
  assert.equal(await C.save(b, form({ kind: "daily", time: "09:00" })), "bao-cao-sang-2.json");
  assert.equal(readFileSync(torn, "utf8"), '{"name": "Báo');
});

test("a passed one time says the same in the preview as on saving", () => {
  const now = at("2027-03-01T00:00"), past = form({ kind: "once", date: "2027-02-01", time: "09:00" });
  assert.equal(C.preview(past, now)[0].note, C.check(past, { now }).errors[0].text);
});

test("a history too long to be read whole still shows its newest rows", async () => {
  reset();
  await makeBot("scout", { first: false });
  const [b] = await S.listBots();
  mkdirSync(S.stateDir(b), { recursive: true });
  writeFileSync(join(S.stateDir(b), "run-history.jsonl"), `${JSON.stringify({ at: 9000, name: "B", outcome: "completed", note: "short", session: "s-b" })}\n`);
  writeFileSync(join(S.stateDir(b), "results.jsonl"), `${JSON.stringify({ id: "0", text: "x".repeat(900000), session: "s-a" })}\n${JSON.stringify({ id: "1", at: 9000, text: "the whole result", session: "s-b" })}\n`);
  let asked = 0;
  const tooBig = async () => { asked++; throw new Error("The file is over 1 MiB."); };
  const [row] = await C.history(b, 10, { read: tooBig });
  assert.ok(asked >= 2);
  assert.deepEqual([row.name, row.text], ["B", "the whole result"]);
});

test("the schedule in words writes its times as the app does", () => {
  const words = (when) => C.summary({ ...C.blank().when, ...when });
  assert.equal(words({ kind: "daily", time: "18:30" }), "Every day at 6:30 PM");
  assert.equal(words({ kind: "weekdays", time: "09:00" }), "Monday to Friday at 9:00 AM");
  assert.equal(words({ kind: "monthly", day: 3, time: "00:05" }), "Every month on day 3 at 12:05 AM");
  assert.equal(words({ kind: "once", date: "2027-04-01", time: "14:00" }), "Once, Thu, Apr 1, 2027 at 2:00 PM");
});

test("a run in another year says which", () => {
  const f = form({ kind: "custom", cron: "0 9 1 1 *" });
  const [first] = C.preview(f, at("2027-05-10T12:00:00"), 1);
  assert.match(first.text, /Jan 1, 2028/);
});

test("a time is typed as the app writes it, or on a 24-hour clock", () => {
  for (const [typed, cron] of [["9:00 AM", "0 9 * * *"], ["9:30 pm", "30 21 * * *"], ["12:00 AM", "0 0 * * *"], ["12:15 PM", "15 12 * * *"], ["21:30", "30 21 * * *"]])
    assert.equal(C.cronOf({ kind: "daily", time: typed }), cron, typed);
  for (const typed of ["13:00 PM", "0:30 AM", "9 AM", "25:00"]) assert.equal(C.cronOf({ kind: "daily", time: typed }), null, typed);
  assert.equal(C.typed("18:05"), "6:05 PM");
});

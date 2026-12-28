// cron.js over the clock changes: a time the clocks jump over runs once, at the first time there is
// after it; a time that comes twice runs once.
import test from "node:test";
import assert from "node:assert/strict";
import { mod } from "./support/harness.mjs";

process.env.TZ = "America/New_York"; // 2027: forward 14 March 02:00 -> 03:00, back 7 November 02:00 -> 01:00
const { next, latestDue } = await mod("bots/cron.js");

const two = (n) => String(n).padStart(2, "0");
const shown = (ms) => { const d = new Date(ms); return `${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const at = (text) => new Date(text).getTime(); // with an offset where the time comes twice

// The times `next` gives.
function coming(cron, from, n) {
  const out = [];
  for (let t = from; out.length < n;) out.push((t = next(cron, t)));
  return out;
}
// What the runner does: it looks now and then, and runs what is due since it last looked.
function ran(cron, from, to, every = 60000) {
  const out = [];
  let last = from;
  for (let now = from + every; now <= to; now += every) { const due = latestDue(cron, last, now, 722); if (due != null) out.push(due); last = now; }
  return out;
}
const both = (cron, from, to) => {
  const runs = ran(cron, from, to);
  assert.deepEqual(coming(cron, from, runs.length).map(shown), runs.map(shown), `${cron}: what is shown is what runs`);
  return runs.map(shown);
};

test("a time the clocks jump over runs once, at the next there is", () => {
  const from = at("2027-03-13T12:00");
  assert.deepEqual(both("30 2 * * *", from, at("2027-03-16T12:00")), ["14 03:00", "15 02:30", "16 02:30"]);
  // Weekly on that Sunday, and monthly on that day.
  assert.deepEqual(both("15 2 * * 0", from, at("2027-03-21T12:00")), ["14 03:00", "21 02:15"]);
  assert.deepEqual(both("45 2 14 * *", from, at("2027-03-15T12:00")), ["14 03:00"]);
  // A day it isn't due on gets nothing.
  assert.deepEqual(both("30 2 * * 1", from, at("2027-03-15T12:00")), ["15 02:30"]);
});

test("never twice: what also matches the first time after the jump runs once there", () => {
  const night = at("2027-03-14T00:45"), end = at("2027-03-14T04:00");
  assert.deepEqual(both("*/30 * * * *", night, end), ["14 01:00", "14 01:30", "14 03:00", "14 03:30", "14 04:00"]);
  assert.deepEqual(both("0 * * * *", night, end), ["14 01:00", "14 03:00", "14 04:00"]);
  assert.deepEqual(both("0,30 2,3 * * *", night, end), ["14 03:00", "14 03:30"]);
});

test("a computer that wakes after the jump still sees what was due before it", () => {
  const before = at("2027-03-13T12:00"), woke = at("2027-03-14T04:10");
  assert.equal(shown(latestDue("30 1 * * *", before, woke, 722)), "14 01:30");
  assert.equal(shown(latestDue("30 2 * * *", before, woke, 722)), "14 03:00");
  assert.equal(shown(latestDue("0 23 * * *", before, woke, 722)), "13 23:00");
  assert.equal(latestDue("30 2 * * *", at("2027-03-14T03:00"), woke, 722), null, "it ran at 03:00");
});

test("a time that comes twice runs once, the first time", () => {
  const from = at("2027-11-06T12:00"), end = at("2027-11-08T12:00");
  assert.deepEqual(both("30 1 * * *", from, end), ["7 01:30", "8 01:30"]);
  const first = at("2027-11-07T01:30:00-04:00"), again = at("2027-11-07T01:45:00-05:00");
  assert.equal(coming("30 1 * * *", from, 1)[0], first);
  assert.equal(latestDue("30 1 * * *", first, again, 722), null, "woke in the repeated hour, already run");
  assert.equal(latestDue("30 1 * * *", from, again, 722), first, "woke there, not yet run: the one run");
  // Every minute: the repeated hour adds none.
  const minutes = ran("* * * * *", at("2027-11-07T00:59:00-04:00"), at("2027-11-07T02:02:00-05:00"));
  assert.equal(minutes.length, 60 + 3);
  assert.equal(new Set(minutes.map(shown)).size, minutes.length);
});

test("a night that skips midnight, and a jump of half an hour", () => {
  process.env.TZ = "America/Havana"; // 14 March 2027: 00:00 -> 01:00
  assert.deepEqual(both("30 0 * * *", at("2027-03-13T12:00"), at("2027-03-15T12:00")), ["14 01:00", "15 00:30"]);
  assert.deepEqual(both("0 0 * * 0", at("2027-03-13T12:00"), at("2027-03-15T12:00")), ["14 01:00"]);
  process.env.TZ = "Australia/Lord_Howe"; // 3 October 2027: 02:00 -> 02:30
  assert.deepEqual(both("15 2 * * *", at("2027-10-02T12:00"), at("2027-10-04T12:00")), ["3 02:30", "4 02:15"]);
  process.env.TZ = "America/New_York";
});

test("a jump in the middle of an hour is not stepped over", () => {
  process.env.TZ = "Pacific/Chatham"; // 26 September 2027: 02:45 -> 03:45
  const from = at("2027-09-25T12:00"), to = at("2027-09-27T12:00");
  assert.deepEqual(both("0 3 * * *", from, to), ["26 03:45", "27 03:00"]);
  assert.deepEqual(both("50 2 * * *", from, to), ["26 03:45", "27 02:50"]);
  process.env.TZ = "America/New_York";
});

test("nothing depends on how the engine reads a local time back", () => {
  // Some engines take the offset at the instant with the same figures in UTC, which is wrong for some
  // hours before a change east of Greenwich.
  const Real = Date;
  globalThis.Date = class extends Real {
    constructor(...a) {
      if (a.length < 2) return super(...a);
      const utc = Real.UTC(...a);
      super(utc + new Real(utc).getTimezoneOffset() * 60000);
    }
  };
  try {
    process.env.TZ = "Australia/Sydney"; // 3 October 2027: 02:00 -> 03:00
    const from = Real.parse("2027-10-02T12:00"), to = Real.parse("2027-10-04T12:00");
    assert.deepEqual(both("30 1 * * *", from, to), ["3 01:30", "4 01:30"]);
    assert.deepEqual(both("30 2 * * *", from, to), ["3 03:00", "4 02:30"]);
  } finally { globalThis.Date = Real; process.env.TZ = "America/New_York"; }
});

test("looking far back or far ahead costs little", () => {
  const now = at("2027-06-01T12:00");
  let made = 0;
  const Real = Date;
  globalThis.Date = class extends Real { constructor(...a) { super(...a); made++; } };
  try {
    assert.equal(latestDue("0 0 30 2 *", now - 4e10, now, 60 * 24 * 400), null);
    assert.equal(next("0 0 30 2 *", now), null);
  } finally { globalThis.Date = Real; }
  assert.ok(made < 60000, `${made} dates made`);
});

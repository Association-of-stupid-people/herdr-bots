// An automation's row on Home says its schedule in a few words, whole at the panel's width; the next
// run, the full words and the last run are on hover.

import test from "node:test";
import assert from "node:assert/strict";
import { fake, mod, byId, texts } from "./support/harness.mjs";
import { view, bot } from "./ui-helpers.mjs";

const C = await mod("bots/schedule.js");

test("the short form of each kind of schedule", () => {
  const short = (cron) => C.short(C.whenOf(cron));
  assert.equal(short("0 8 * * *"), "Daily 8:00 AM");
  assert.equal(short("30 18 * * 1-5"), "Weekdays 6:30 PM");
  assert.equal(short("0 9 * * 1"), "Mondays 9:00 AM");
  assert.equal(short("0 9 * * 1,3,5"), "Mon, Wed, Fri 9:00 AM");
  assert.equal(short("*/30 * * * *"), "Every 30 min");
  assert.equal(short("5 * * * *"), "Hourly");
});

test("a row carries the short form and the whole of it on hover", async () => {
  const { v, cx, draw } = await view("view");
  v.bots = [bot("scout")]; v.sel = "scout"; v.listed = true; v.size = 1400; v.side = "home";
  v.autos = [{ file: "a.json", name: "Morning", cron: "0 8 * * *", enabled: true, valid: true }];
  const row = byId(draw(), "auto-a.json");
  assert.ok(texts(row).includes("Daily 8:00 AM"), texts(row).join("|"));
  const tip = row.$calls.find(([n]) => n === "tooltip")?.[1][0];
  assert.match(tip, /^Next: .+ · Every day at 8:00 AM$/);
});

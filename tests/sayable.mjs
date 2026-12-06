// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// Dates said for the ear (speech.mjs, sayable): "2026-12-06" was read out as "two thousand six…".  TZ=America/New_York node tests/sayable.mjs
import assert from "node:assert/strict";
import { sayable } from "../speech.mjs";

const now = new Date("2026-12-06T12:00:00");
const cases = [
  ["The task is due 2026-12-06, which is today.", "The task is due December 6th, which is today."],
  ["Due 2027-01-01.", "Due January 1st, 2027."],
  ["On 2026-03-22 and 2026-11-13.", "On March 22nd and November 13th."],
  ["2026-12-06 09:00 then", "December 6th at 9 AM then"],
  ["2026-12-06T17:45 sharp", "December 6th at 5:45 PM sharp"],
  ["No date in 9999-13-01 or 2026-02-40.", "No date in 9999-13-01 or 2026-02-40."],
];
for (const [given, said] of cases) assert.equal(sayable(given, now), said);
if (process.env.TZ === "America/New_York") assert.equal(sayable("2026-12-06T19:30:00Z", now), "December 6th at 2:30 PM");
console.log(`ok   ${cases.length} dates said for the ear`);

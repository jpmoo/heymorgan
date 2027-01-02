// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// Dates said for the ear (speech.mjs, sayable): "2026-12-06" was read out as "two thousand six…".  TZ=America/New_York node tests/sayable.mjs
import assert from "node:assert/strict";
import { sayable } from "../speech.mjs";

const now = new Date("2026-12-06T12:00:00");
const cases = [
  ["The task is due 2026-12-06, which is today.", "The task is due December 6th, which is today."],
  ["Due 2027-01-01.", "Due January 1st, twenty twenty-seven."],
  ["On 2026-03-22 and 2026-11-13.", "On March 22nd and November 13th."],
  ["2026-12-06 09:00 then", "December 6th at 9 AM then"],
  ["2026-12-06T17:45 sharp", "December 6th at 5:45 PM sharp"],
  ["No date in 9999-13-01 or 2026-02-40.", "No date in 9999-13-01 or 2026-02-40."],
  // Scores and ranges said "to"; sizes said "by".
  ["They won 27-0.", "They won 27 to 0."],
  ["Final score 27 - 0, a rout.", "Final score 27 to 0, a rout."],
  ["Bake 5–10 minutes.", "Bake 5 to 10 minutes."],
  ["A 4x4 and a 2 x 6, and a 1920×1080 screen.", "A 4 by 4 and a 2 by 6, and a 1920 by 1080 screen."],
  ["Call 555-1234 or 1-800-555-0199.", "Call 555-1234 or 1-800-555-0199."],
  ["COVID-19, 0x1F, and 2x faster.", "COVID-19, 0x1F, and 2x faster."],
  // Centuries and decades.
  ["In the 1800s, and the mid-1900s.", "In the eighteen hundreds, and the mid-nineteen hundreds."],
  ["The 1980s, the 2010's, the ’90s and the 2000s.", "The nineteen eighties, the twenty tens, the nineties and the two thousands."],
  ["For 60s, $1800s, 1000s of them.", "For 60s, $1800s, 1000s of them."],
  // Years.
  ["In 1850, 1905 and 1900; by 2026.", "In eighteen fifty, nineteen oh five and nineteen hundred; by twenty twenty-six."],
  ["From 1861-1865 (the 2000 census, 2009).", "From eighteen sixty-one to eighteen sixty-five (the two thousand census, two thousand nine)."],
  ["On July 4, 1776, in mid-1812.", "On July 4, seventeen seventy-six, in mid-eighteen twelve."],
  ["In 1850 people left; 1850 people left.", "In eighteen fifty people left; 1850 people left."],
  ["$1850, 1,850, 1850.5, 1850%, #1850, 1850 miles, 1999 kcal.", "$1850, 1,850, 1850.5, 1850%, #1850, 1850 miles, 1999 kcal."],
  ["Call 800-555-1234 or 555-1999.", "Call 800-555-1234 or 555-1999."],
  ["Up 3.5-4.2 percent.", "Up 3.5 to 4.2 percent."],
];
for (const [given, said] of cases) assert.equal(sayable(given, now), said);
if (process.env.TZ === "America/New_York") assert.equal(sayable("2026-12-06T19:30:00Z", now), "December 6th at 2:30 PM");
console.log(`ok   ${cases.length} dates, scores, ranges, sizes and decades said for the ear`);

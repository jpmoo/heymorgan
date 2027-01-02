#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// The day's tasks, as the briefing is given them (briefing.mjs).  node tests/briefing.mjs
import assert from "node:assert/strict";
import { dayTasks } from "../briefing.mjs";

const today = `Today is Saturday, January 2, 2027 (2027-01-02).
3 task(s):
- Renew the car (To do; available 2026-12-20; due 2026-12-30 OVERDUE; project Home) [e_1]
- Call the dentist (To do; due 2027-01-02; #calls) [e_2]
- Water the plants (due 2027-01-02T09:00) [e_3]`;
const available = `Today is Saturday, January 2, 2027 (2027-01-02).
3 task(s):
- Renew the car (To do; available 2026-12-20; due 2026-12-30 OVERDUE; project Home) [e_1]
- Draft the talk (To do; available 2027-01-01; due 2027-01-09) [e_4]
- Sort photos (To do; available 2026-11-01) [e_5]`;
const said = dayTasks(today, available, "2027-01-02");
assert.match(said, /^Overdue \(1\):\n- Renew the car .*\n\nDue today \(2\):\n- Call the dentist.*\n- Water the plants.*\n\nAvailable to work on, not due today \(2\):\n- Draft the talk.*\n- Sort photos/);
assert.ok(!/e_\d|COULD NOT/.test(said));
assert.match(dayTasks("No tasks match.", "No tasks match.", "2027-01-02"), /Overdue \(0\):\n- none/);
// What failed is said to have, and the rest stands: never an empty list for one that could not be read.
const half = dayTasks("The tool failed: Talaris is not running", available, "2027-01-02");
assert.match(half, /COULD NOT BE READ: The tool failed/);
assert.match(half, /Draft the talk/);
const many = Array.from({ length: 20 }, (_, n) => `- Task ${n} (To do; available 2027-01-01) [e_x${n}]`).join("\n");
assert.match(dayTasks("No tasks match.", many, "2027-01-02"), /not due today \(20\)[\s\S]*- and 5 more/);
console.log("ok   the day's tasks, sorted for the briefing");

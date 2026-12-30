#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// What a model wrote before it went round and round (lib.mjs, unlooped), and the day as it is told (reminders.mjs, now).
//
//   node tests/unlooped.mjs
import assert from "node:assert/strict";
import { unlooped } from "../lib.mjs";
import { now } from "../reminders.mjs";

const once = "A scan of a letter. It is signed by the clerk.";
assert.equal(unlooped(` ${once} `), once, "one that ended by itself is left as it is");
assert.equal(unlooped(`${once} ${"It is signed by the clerk. ".repeat(40)}It is si`, true), once, "to where it began again");
assert.equal(unlooped("A map of the lake. The road goes no", true), "A map of the lake.", "to its last whole sentence");
assert.equal(unlooped("the the the the the", true), "", "nothing whole in it");
assert.equal(unlooped(undefined), "");

const said = now(new Date(2026, 11, 29, 18, 22).getTime());
assert.match(said, /Tuesday, December 29, 2026/);
assert.match(said, /Today is Tuesday\./);
assert.doesNotMatch(said, /Wednesday/);
console.log("ok");

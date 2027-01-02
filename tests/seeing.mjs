#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// Whose face it is, and "Who is that?" (seeing.mjs), with made-up faces and people.  node tests/seeing.mjs
//   node tests/seeing.mjs <ollama url> <model>   what people say back, read by the real model
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "seeing-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
process.env.HEYMORGAN_MEMORY = join(dir, "memory");
process.env.HEYMORGAN_KEY_FILE = join(dir, "key");
writeFileSync(join(dir, "key"), randomBytes(32).toString("base64") + "\n", { mode: 0o600 });
const { Seeing, eventsIn, faceStore, namedIn } = await import("../seeing.mjs");

let seed = 7;
const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const person = () => unit(Array.from({ length: 128 }, random));
const seen = (who, blur = 0.05) => Array.from({ length: 4 }, () => unit(who.map((x) => x + random() * blur)));
const CARDS = "- Lorraine Leddy (person) [e_1]\n- Lorraine Kim (person, work) [e_2]\n- Ben Ortiz (person) [e_3]\n- Jeff Moore (person) [e_9]\n- Lorraine's party (event, 2027-01-09) [e_4]";
const real = process.argv[2];
const model = async (system, user, format) => JSON.parse((await (await fetch(`${real}/api/chat`, { method: "POST", body: JSON.stringify({ model: process.argv[3], stream: false, think: false, format, options: { temperature: 0 }, messages: [{ role: "system", content: system }, { role: "user", content: user }] }) })).json()).message.content);

const PLAIN = /^y/i;
if (real) {
  const asked = async (line, offered, said) => {
    let got = null; const s = new Seeing({ store: { known: [] }, read: async (...a) => (got = await model(...a)), find: async () => "" });
    s.learn = s.who = s.again = () => ""; s.wondering = { device: "d", prints: [], stage: "who", line, choices: offered.map((name, n) => ({ name, id: `e_${n}` })), base: "", t: Date.now() };
    let kind = ""; s.again = (_w, line) => { kind = /Which|Who is it\?/.test(line) ? "yes" : "no"; return line; }; s.learn = () => { kind = "yes"; return ""; }; s.drop = () => { kind = "no"; return ""; };
    await s.answer("d", said); return got ?? { kind: kind || (PLAIN.test(said) ? "yes" : "no"), name: "" };
  };
  const cases = [["Who is that?", [], "That's Lorraine.", "name", "Lorraine"], ["Who is that?", [], "Oh, that's my sister Ann Marie", "name", "Ann Marie"], ["Who is that?", [], "It's me, Morgan", "me"], ["Who is that?", [], "Never mind", "drop"],
    ["Who is that?", [], "Just the plumber", "drop"], ["Who is that?", [], "What time is it?", "other"], ["Lorraine Leddy?", ["Lorraine Leddy"], "Yes, that's her", "yes"], ["Lorraine Leddy?", ["Lorraine Leddy"], "No", "no"],
    ["Lorraine Leddy, or Lorraine Kim?", ["Lorraine Leddy", "Lorraine Kim"], "The second one", "name", "Lorraine Kim"], ["Lorraine Leddy, or Lorraine Kim?", ["Lorraine Leddy", "Lorraine Kim"], "Leddy", "name", "Leddy"],
    ["Is that you, Jeff?", [], "Yep", "yes"], ["Is that you, Jeff?", [], "No, that's Ben", "name", "Ben"], ["Who is that?", [], "Set a timer for ten minutes", "other"]];
  let wrong = 0;
  for (const [line, offered, said, kind, name] of cases) {
    const got = await asked(line, offered, said);
    const ok = got.kind === kind && (!name || got.name.includes(name));
    if (!ok) wrong++;
    console.log(`${ok ? "ok  " : "X   "} ${line} "${said}" → ${got.kind} ${got.name}`);
  }
  process.exit(wrong ? 1 : 0);
}

// The answers as the model would read them, so the talk itself is what is tried.
const replies = [];
let clock = 1_000_000;
const made = (cards = CARDS) => new Seeing({ store: faceStore(join(dir, `faces-${Math.random()}`)), read: async () => replies.shift(), find: async () => cards, user: () => "Jeff Moore", now: () => clock });
const say = (s, kind, name = "") => { replies.push({ kind, name }); return s.answer("laptop", "…"); };
const jeff = person(), lorraine = person(), ben = person();

assert.deepEqual(namedIn(CARDS, "Lorraine").map((p) => p.id), ["e_1", "e_2"]);
assert.deepEqual(namedIn(CARDS, "lorraine leddy").map((p) => p.id), ["e_1"]);
assert.deepEqual(namedIn(CARDS, "Ann"), []);

// Nobody known: the one in front is asked after as the user, and known from then on, on any device.
let s = made();
assert.equal(s.arrived("laptop", { id: 1, prints: seen(jeff) }).ask, "Is that you, Jeff?");
assert.equal(await say(s, "yes"), "Hello, Jeff. I'll know you now.");
assert.equal(s.store.known[0].person, "e_9", "tied to their own card");
assert.equal(s.arrived("deck", { id: 1, prints: seen(jeff) }).who, "Jeff Moore");

// "Who is that?" "That's Lorraine." "Lorraine Leddy, or Lorraine Kim?" "Leddy."
clock += 600_000;
assert.equal(s.arrived("laptop", { id: 2, prints: seen(lorraine) }).ask, "Who is that?");
assert.deepEqual(s.inView("laptop"), { names: ["Jeff Moore"], strangers: 1 });
assert.equal(await say(s, "name", "Lorraine"), "Lorraine Leddy, or Lorraine Kim?");
assert.equal(await say(s, "name", "Leddy"), "Got it. I'll know Lorraine next time.");
assert.equal(s.store.known.find((f) => f.name === "Lorraine Leddy").person, "e_1");
assert.deepEqual(s.inView("laptop").names, ["Jeff Moore", "Lorraine Leddy"]);
clock += 5000;
assert.equal(s.left("laptop", { id: 2 }).who, "Lorraine Leddy");
clock += 3600_000;
const back = s.arrived("laptop", { id: 3, prints: seen(lorraine) });
assert.equal(back.who, "Lorraine Leddy");
assert.equal(back.away, 3600);

// One card that fits: asked by its whole name, as "Lorraine Leddy?"; no, and the last name is asked for.
assert.equal(s.arrived("laptop", { id: 4, prints: seen(ben) }).ask, "Who is that?");
assert.equal(await say(s, "name", "Ben"), "Ben Ortiz?");
assert.equal(await say(s, "yes"), "Got it. I'll know Ben next time.");
s = made();
s.store.learn({ name: "Jeff Moore", person: "e_9" }, seen(jeff));
s.arrived("laptop", { id: 1, prints: seen(ben) });
await say(s, "name", "Ben");
assert.equal(await say(s, "no"), "What's Ben's last name?");
assert.equal(await say(s, "name", "Ashe"), "Got it. I'll know Ben next time. There's no card for that name in Talaris.");
assert.equal(s.store.known.find((f) => f.name === "Ben Ashe").person, "");

// Not said who: not kept, and not asked about again. Something else said is left for her to answer.
clock += 600_000;
const plumber = person();
assert.equal(s.arrived("laptop", { id: 5, prints: seen(plumber) }).ask, "Who is that?");
assert.equal(await say(s, "drop"), "Okay.");
assert.equal(s.store.known.length, 2);
clock += 600_000;
s.left("laptop", { id: 5 });
assert.equal(s.arrived("laptop", { id: 6, prints: seen(plumber) }).ask, undefined);
assert.equal(s.arrived("laptop", { id: 7, prints: seen(person()) }, { mayAsk: false }).ask, undefined);
assert.equal(s.arrived("laptop", { id: 8, prints: seen(person()) }).ask, "Who is that?");
assert.equal(await say(s, "other"), null);
assert.equal(s.wondering, null);
// Asked, and answered minutes later, or from another room: not an answer.
clock += 600_000;
s.arrived("laptop", { id: 9, prints: seen(person()) });
assert.equal(await s.answer("deck", "Ann"), null);

// Forgotten, they are a stranger again; and nothing of them is on the disk.
assert.ok(s.store.forget("Ben Ashe"));
assert.equal(s.store.known.length, 1);
// What is coming up, as calendar_events says it.
const nine = new Date(2027, 0, 2, 9, 0);
assert.deepEqual(eventsIn("Calendar 2027-01-02:\n- all day — Birthday [x]\n- 8:00 AM — Early call [Work]\n- 12:00 PM — Lunch [Work] (ev_1)\n- 2:30\u202fPM — Budget review @ Room 4 [Work]\n\nNOTE: x", nine).map((e) => [e.title, e.said]),
  [["Lunch", "12 noon"], ["Budget review", "2:30"]]);
console.log("ok   whose face it is, and who is that");

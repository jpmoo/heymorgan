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
const nineAm = () => new Date(2027, 0, 2, 9, 0);
const { Seeing, faceStore, greeting, guestInstructions, namedIn } = await import("../seeing.mjs");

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
    s.learn = s.who = s.claimed = s.again = () => ""; s.wondering = { device: "d", prints: [], stage: "who", line, choices: offered.map((name, n) => ({ name, id: `e_${n}` })), base: "", t: Date.now() };
    let kind = ""; s.again = (_w, line) => { kind = /Which|Who is it\?/.test(line) ? "yes" : "no"; return line; }; s.learn = () => { kind = "yes"; return ""; }; s.drop = () => { kind = "no"; return ""; };
    await s.answer("d", said, { name: "Jeff", sure: true, taught: true }); return got ?? { kind: kind || (PLAIN.test(said) ? "yes" : "no"), name: "" };
  };
  const cases = [["Who is that?", [], "That's Lorraine.", "name", "Lorraine"], ["Who is that?", [], "Oh, that's my sister Ann Marie", "name", "Ann Marie"], ["Who is that?", [], "It's me, Morgan", "me"], ["Who is that?", [], "Never mind", "drop"],
    ["Who is that?", [], "Just the plumber", "drop"], ["Who is that?", [], "What time is it?", "other"], ["Lorraine Leddy?", ["Lorraine Leddy"], "Yes, that's her", "yes"], ["Lorraine Leddy?", ["Lorraine Leddy"], "No", "no"],
    ["Lorraine Leddy, or Lorraine Kim?", ["Lorraine Leddy", "Lorraine Kim"], "The second one", "name", "Lorraine Kim"], ["Lorraine Leddy, or Lorraine Kim?", ["Lorraine Leddy", "Lorraine Kim"], "Leddy", "name", "Leddy"],
    ["Is that you, Jeff? I don't think I've seen your face before. How are you?", [], "I'm doing well, just having some coffee.", "me"], ["Is that you, Jeff? I don't think I've seen your face before. How are you?", [], "What's the weather today?", "other"], ["Is that you, Jeff?", [], "Yep", "yes"], ["Is that you, Jeff?", [], "No, that's Ben", "name", "Ben"], ["Who is that?", [], "Set a timer for ten minutes", "other"]];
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
const ME = { name: "Jeff", sure: true, taught: true }, NOBODY = { name: null, sure: false, taught: true };
const say = (s, kind, name = "", voice = ME) => { replies.length = 0; replies.push({ kind, name }); return s.answer("laptop", "…", voice); };
const jeff = person(), lorraine = person(), ben = person();

assert.deepEqual(namedIn(CARDS, "Lorraine").map((p) => p.id), ["e_1", "e_2"]);
assert.deepEqual(namedIn(CARDS, "lorraine leddy").map((p) => p.id), ["e_1"]);
assert.deepEqual(namedIn(CARDS, "Ann"), []);

// Nobody known: the one in front is asked after as the user, and known from then on, on any device.
let s = made();
assert.equal(s.arrived("laptop", { id: 1, prints: seen(jeff) }).ask, "Is that you, Jeff? I don't think I've seen your face before. How are you?");
assert.equal(await say(s, "yes"), "There you are, Jeff. I'll know your face now.");
assert.equal(s.store.known[0].person, "e_9", "tied to their own card");
assert.equal(s.arrived("deck", { id: 1, prints: seen(jeff) }).who, "Jeff Moore");

// "Who is that?" "That's Lorraine." "Lorraine Leddy, or Lorraine Kim?" "Leddy."
clock += 600_000;
assert.equal(s.arrived("laptop", { id: 2, prints: seen(lorraine) }).ask, "Who is that?");
assert.deepEqual(s.inView("laptop"), { names: ["Jeff Moore"], strangers: 1, me: true });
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
assert.equal(s.arrived("deck", { id: 9, prints: seen(lorraine) }).away, 0, "in view on another device: not just come in");
s.left("deck", { id: 9 });
// Somewhat like someone known: asked by that name; no, and who it is, then.
{
  const g = made();
  g.store.learn({ name: "Lorraine Leddy", person: "e_1" }, seen(lorraine));
  const away = person().map((x, i) => x - lorraine[i] * person().reduce((sum, y, k) => sum + y * lorraine[k] * 0, 0));
  const mix = lorraine.map((x, i) => x * 0.37 + away[i] * 0.93), size = Math.hypot(...mix);
  const half = Array(4).fill(mix.map((x) => x / size));
  const got = g.arrived("laptop", { id: 1, prints: half });
  if (got.score > 0.28 && got.score < 0.42) { assert.equal(got.ask, "Is that Lorraine?"); assert.equal(await say(g, "no"), "Who is it, then?"); g.unsaid(); assert.equal(g.arrived("laptop", { id: 1, prints: half }).ask, "Is that Lorraine?", "never said, asked again"); } else throw new Error(`not half like: ${got.score}`);
}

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
// "It's me", of a face not seen before: only in the user's own voice, plainly; asked for a sentence or two, and then let be.
{
  const c = made();
  const come = (id, who) => { clock += 600_000; return c.arrived("laptop", { id, prints: seen(who) }).ask; };
  const stranger = person();
  assert.equal(come(1, stranger), "Is that you, Jeff? I don't think I've seen your face before. How are you?");
  assert.match(await say(c, "yes", "", NOBODY), /sure of your voice/);
  assert.match(await say(c, "other", "", NOBODY), /a little more/);
  assert.match(await say(c, "other", "", NOBODY), /can't be sure/);
  assert.equal(c.store.known.length, 0, "not the user's voice, not the user's face");
  c.left("laptop", { id: 1 });
  come(2, jeff);
  assert.match(await say(c, "me", "", { ...ME, sure: false }), /sure of your voice/, "a word or two is not enough to go by");
  assert.equal(await say(c, "other"), "There you are, Jeff. I'll know your face now.");
  c.left("laptop", { id: 2 });
  come(3, stranger);
  assert.match(await say(c, "name", "Jeff", NOBODY), /sure of your voice/, "nor by name");
  c.drop(); c.left("laptop", { id: 3 });
  come(4, person());
  assert.match(await say(c, "me", "", { name: null, sure: false, taught: false }), /don't know your voice yet/);
  // Someone else in their own voice, not known: met, with nobody of Talaris's spoken of, and nothing added to a face known.
  come(5, lorraine);
  assert.equal(await say(c, "name", "Lorraine", NOBODY), "Nice to meet you, Lorraine.");
  assert.equal(c.store.known.find((f) => f.name === "Lorraine").person, "");
  come(6, person());
  const kept = c.store.known.length;
  assert.equal(await say(c, "name", "Lorraine", NOBODY), "Nice to meet you, Lorraine.");
  assert.equal(c.store.known.length, kept);
}
// The user known only as "Jeff", with more than one Jeff in Talaris: never asked which; and one kept before it was marked is, by their voice.
{
  const two = "- Jeff Moore (person) [e_9]\n- Jeff Bender (person) [e_8]";
  const c = new Seeing({ store: faceStore(join(dir, "faces-one-name")), read: async () => replies.shift(), find: async () => two, user: () => "Jeff", now: () => clock, word: async (line) => (line.endsWith("?") ? "So?" : "Snow and all, there you are, Jeff!") });
  clock += 600_000;
  c.arrived("laptop", { id: 1, prints: seen(jeff) });
  assert.equal(await say(c, "me"), "Snow and all, there you are, Jeff!");
  assert.ok(c.inView("laptop").me);
  const o = new Seeing({ store: faceStore(join(dir, "faces-before")), read: async () => null, find: async () => two, user: () => "Jeff", now: () => clock });
  o.store.learn({ name: "Jeff Moore", person: "e_9" }, seen(jeff));
  o.arrived("laptop", { id: 1, prints: seen(jeff) });
  assert.ok(!o.inView("laptop").me);
  o.heard("laptop", { ...ME, sure: false });
  assert.ok(!o.inView("laptop").me);
  o.heard("laptop", ME);
  assert.ok(o.inView("laptop").me && o.store.known.length === 1 && o.store.known[0].me && o.store.known[0].prints.length === seen(jeff).length);
}
// Or said by hand, in Settings: that face, in view at once, and no other; and its samples are kept.
{
  const h = new Seeing({ store: faceStore(join(dir, "faces-by-hand")), read: async () => null, find: async () => "", user: () => "Jeff", now: () => clock });
  h.store.learn({ name: "Jeff Moore", person: "e_9" }, seen(jeff));
  h.store.learn({ name: "Ben" }, seen(ben));
  const id = (name) => h.store.known.find((f) => f.name === name).file;
  h.arrived("laptop", { id: 1, prints: seen(jeff) });
  assert.ok(!h.ownFace("nobody.face") && !h.inView("laptop").me);
  assert.ok(h.ownFace(id("Ben")) && !h.inView("laptop").me);
  assert.ok(h.ownFace(id("Jeff Moore")) && h.inView("laptop").me);
  assert.deepEqual(h.store.known.map((f) => [f.name, f.person, Boolean(f.me), f.prints.length]), [["Ben", "", false, seen(ben).length], ["Jeff Moore", "e_9", true, seen(jeff).length]]);
}
assert.match(greeting("Jeff Moore", nineAm(), 0.5), /^Good morning, Jeff\.$/);
console.log("ok   whose face it is, and who is that");

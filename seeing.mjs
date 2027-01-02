// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// What the camera sees, unasked (faces/watch.py on the device tells of it): whose face it is, whether to ask who
// someone is, and what is made of the answer. Faces are kept as voices are (speaker.mjs): as numbers, sealed, on the
// brain, for every device; with the name, and the person's card in Talaris where there is one. No picture is kept.
// Someone the user does not name is not kept at all: only, until Morgan restarts, that they were asked about.

import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { MEMORY, readSealed, writeSealed } from "./lib.mjs";

const slug = (name) => String(name).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const dot = (a, b) => { let sum = 0; for (let i = 0; i < a.length; i++) sum += a[i] * b[i]; return sum; };

/** As alike as this, and it is them; less than UNLIKE every face known, and it is a stranger. Between, nothing is said: it may be either. */
export const KNOWN = 0.42, UNLIKE = 0.28;
const MOST_PRINTS = 24;

export function faceStore(dir = join(MEMORY, "faces")) {
  let known = [];
  const load = () => {
    known = !existsSync(dir) ? [] : readdirSync(dir).filter((file) => file.endsWith(".face")).sort().map((file) => ({ file, ...JSON.parse(readSealed(join(dir, file))) }));
  };
  load();
  return {
    get known() { return known; },
    /** The face kept most like these prints, and how like: each print by the three samples nearest to it, since one person is kept in many lights. */
    whose(prints) {
      let best = { face: null, score: -1 };
      for (const face of known) {
        const scores = prints.map((print) => {
          const near = face.prints.map((kept) => dot(print, kept)).sort((a, b) => b - a).slice(0, 3);
          return near.reduce((sum, x) => sum + x, 0) / (near.length || 1);
        });
        const score = scores.reduce((sum, x) => sum + x, 0) / (scores.length || 1);
        if (score > best.score) best = { face, score };
      }
      return best;
    },
    /** A face learned, or more of one already kept: by their card where they have one, since two people may share a name. */
    learn({ name, person = "" }, prints) {
      const had = known.find((face) => (person && face.person ? face.person === person : slug(face.name) === slug(name) && !(person && face.person)));
      mkdirSync(dir, { recursive: true });
      const file = had?.file ?? `${slug(name) || "someone"}${known.some((face) => face.file === `${slug(name) || "someone"}.face`) ? `-${Date.now()}` : ""}.face`;
      writeSealed(join(dir, file), JSON.stringify({ name, person: person || had?.person || "", t: had?.t ?? Date.now(), prints: [...(had?.prints ?? []), ...prints].slice(-MOST_PRINTS) }));
      load();
    },
    forget(name) {
      const gone = known.filter((face) => face.file === name || slug(face.name) === slug(name));
      for (const face of gone) rmSync(join(dir, face.file), { force: true });
      load();
      return gone.length > 0;
    },
  };
}

/** The people in what talaris_find says ("- Lorraine Leddy (person) [e_1]"), only those this name names: every word of it begins one of theirs. */
export function namedIn(found, name) {
  const words = (text) => slug(text).split("-").filter(Boolean);
  const wanted = words(name);
  const people = String(found).split("\n").map((line) => /^- (.+?) \((?:person|contact)\b[^)]*\).*\[([^\]]+)\]/i.exec(line)).filter(Boolean).map(([, who, id]) => ({ name: who.trim(), id }));
  const fits = people.filter((person) => wanted.length && wanted.every((word) => words(person.name).some((own) => own === word || (word.length > 2 && own.startsWith(word)))));
  const exact = fits.filter((person) => words(person.name).join(" ") === wanted.join(" "));
  // "Lorraine" is every Lorraine; but all of a name of two words or more is that person.
  return exact.length === 1 && wanted.length > 1 ? exact : fits;
}

const first = (name) => String(name).trim().split(/\s+/)[0];
const either = (names) => (names.length < 3 ? names.join(", or ") : `${names.slice(0, -1).join(", ")}, or ${names.at(-1)}`);

const PLAIN_NO = /^(no|nope|nah|no,? (it'?s not|it isn'?t|that'?s not( (her|him|them|it))?|not (her|him|them))|not (her|him|them))[.!]*$/i;
const PLAIN_YES = /^(yes|yeah|yep|yup|yes,? (it is|that'?s (her|him|them|right|it))|that'?s (right|her|him|them)|right|correct|it is|uh[- ]huh)[.!]*$/i;

const ANSWER = {
  type: "object",
  properties: { kind: { type: "string", enum: ["name", "me", "yes", "no", "drop", "other"] }, name: { type: "string" } },
  required: ["kind", "name"],
};
const answerInstructions = [
  "An assistant that sees through a camera asked its user who someone in the room is. You are given what it asked and what was said back. Say what the answer is.",
  'name: it says who the person is, or which of those offered: "That\'s Lorraine", "my sister Ann", "the second one", "no, it\'s Ben". name: the name alone, as said, without "my sister"; of a choice offered, that one\'s name in full.',
  'me: the person seen is the user who is speaking: "it\'s me", "that\'s me".',
  'yes or no: it only agrees, or only says it is not so, with no name in it.',
  'drop: they would rather not say, or do not know: "never mind", "nobody", "don\'t worry about it", "just the plumber", "I don\'t know".',
  'other: it is not an answer to that at all, but something else said to the assistant: "what\'s the weather?", "set a timer".',
  'name is "" unless kind is name.',
].join("\n");

/**
 * What goes on in front of the cameras, and what Morgan says of it.
 *   read(system, user, schema)   the chat model, asked one narrow thing
 *   find(name)                   talaris_find, of people; "" with no Talaris
 *   user()                       the user's own name
 */
export class Seeing {
  constructor({ store = faceStore(), read, find, user = () => "", now = () => Date.now() }) {
    Object.assign(this, { store, read, find, user, now });
    this.rooms = new Map(); // device → Map(id → { name, person, prints, since })
    this.gone = new Map(); // who → when last seen
    this.asked = []; // prints of those asked about, so nobody is asked about twice
    this.wondering = null; // { device, prints, stage, line, choices, base, t }
    this.askedAt = 0;
  }

  room(device) {
    if (!this.rooms.has(device)) this.rooms.set(device, new Map());
    return this.rooms.get(device);
  }

  /** Who is in view on a device: names, and how many are not known. */
  inView(device) {
    const all = [...this.room(device).values()];
    return { names: all.filter((p) => p.name).map((p) => p.name), strangers: all.filter((p) => !p.name).length };
  }

  /** Someone came into view. What it was: { who, away } (seconds since they were last seen, null for never), or { ask: line }, or {} for nothing to say. */
  arrived(device, { id, prints }, { mayAsk = true } = {}) {
    const { face, score } = this.store.whose(prints);
    const known = face && score >= KNOWN;
    this.room(device).set(id, { name: known ? face.name : "", person: known ? face.person : "", prints, since: this.now() });
    if (known) {
      const last = this.gone.get(face.file);
      return { who: face.name, away: last ? Math.round((this.now() - last) / 1000) : null, score };
    }
    if (face && score > UNLIKE) return { score };
    const before = this.asked.some((kept) => prints.reduce((sum, print) => sum + Math.max(...kept.map((k) => dot(print, k))), 0) / prints.length >= KNOWN);
    if (!mayAsk || before || this.wondering || this.now() - this.askedAt < 60_000) return { score };
    this.asked.push(prints);
    this.askedAt = this.now();
    // Nobody known yet: the one in front is most likely the user.
    const mine = this.user();
    const maybeUser = mine && !this.store.known.length && this.room(device).size === 1;
    const line = maybeUser ? `Is that you, ${first(mine)}?` : "Who is that?";
    this.wondering = { device, prints, stage: maybeUser ? "user" : "who", line, choices: [], base: "", t: this.now() };
    return { ask: line, score };
  }

  left(device, { id }) {
    const person = this.room(device).get(id);
    this.room(device).delete(id);
    if (!person?.name) return {};
    const face = this.store.known.find((f) => (person.person ? f.person === person.person : f.name === person.name));
    if (face) this.gone.set(face.file, this.now());
    return { who: person.name, stayed: Math.round((this.now() - person.since) / 1000) };
  }

  /** The device's camera is no longer watched: nobody is in view there. */
  closed(device) {
    for (const id of [...this.room(device).keys()]) this.left(device, { id });
    if (this.wondering?.device === device) this.wondering = null;
  }

  /** What the user said, where it may be the answer to who someone is: the line to say back, or null when it is not an answer. */
  async answer(device, text) {
    const w = this.wondering;
    if (!w || w.device !== device || this.now() - w.t > 120_000) { this.wondering = null; return null; }
    // A plain yes or no is taken as it is: a small model once read "No" to "Lorraine Leddy?" as a yes, and that is the wrong face on someone's card.
    const plain = PLAIN_NO.test(text.trim()) ? "no" : PLAIN_YES.test(text.trim()) ? "yes" : "";
    const got = plain ? { kind: plain, name: "" } : await this.read(answerInstructions, `Asked: ${w.line}\n${w.choices.length ? `Offered: ${w.choices.map((c) => c.name).join("; ")}\n` : ""}Said back: ${text}`, ANSWER);
    if (this.wondering !== w) return null;
    let { kind, name } = { kind: got?.kind ?? "other", name: String(got?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80) };
    if (kind === "name" && !slug(name)) kind = "other";
    if (kind === "other") { this.wondering = null; return null; }
    if (kind === "drop") { this.wondering = null; return "Okay."; }
    if (kind === "me" || (kind === "yes" && w.stage === "user")) return this.who(w, this.user() || "You");
    if (kind === "yes") return w.stage === "which" && w.choices.length === 1 ? this.learn(w, w.choices[0]) : this.again(w, w.stage === "which" ? "Which one?" : "Who is it?");
    if (kind === "no") return w.stage === "user" ? this.again({ ...w, stage: "who" }, "Who is it, then?") : w.stage === "which" ? this.again({ ...w, stage: "last", choices: [] }, `What's ${w.base ? `${first(w.base)}'s` : "their"} last name?`) : this.drop();
    // Of those offered, the one named; else a last name for the first already given ("Kim", of Lorraine).
    const offered = namedIn(w.choices.map((c) => `- ${c.name} (person) [${c.id}]`).join("\n"), name);
    if (offered.length === 1) return this.learn(w, offered[0]);
    return this.who(w, w.stage === "last" && w.base && !/\s/.test(name) && slug(name) !== slug(w.base) ? `${first(w.base)} ${name}` : name);
  }

  drop() { this.wondering = null; return "Okay."; }

  again(w, line, more = {}) {
    this.wondering = { ...w, ...more, line, t: this.now() };
    return line;
  }

  /** A name given: whose card that is, asked again where it could be more than one, or is more than was said. */
  async who(w, name) {
    let cards = [];
    // Talaris away is no card found: they are known by the name alone, and tied the next time it is told.
    try { cards = namedIn(await this.find(name), name); } catch { /* as above */ }
    if (this.wondering !== w && this.wondering?.prints !== w.prints) return null;
    if (!cards.length) return this.learn(w, { name, id: "" });
    if (cards.length === 1) {
      // Said in full, or the user's own, there is nothing to ask.
      if (slug(cards[0].name) === slug(name) || name === this.user()) return this.learn(w, cards[0]);
      return this.again(w, `${cards[0].name}?`, { stage: "which", choices: cards, base: name });
    }
    if (cards.length <= 3) return this.again(w, `${either(cards.map((c) => c.name))}?`, { stage: "which", choices: cards, base: name });
    return this.again(w, `I know of ${cards.length} people called ${first(name)}. What's the last name?`, { stage: "last", choices: [], base: name });
  }

  learn(w, { name, id }) {
    this.wondering = null;
    this.store.learn({ name, person: id }, w.prints);
    for (const person of this.room(w.device).values()) if (person.prints === w.prints) Object.assign(person, { name, person: id });
    if (name === this.user() || (slug(first(name)) === slug(first(this.user())) && w.stage === "user")) return `Hello, ${first(name)}. I'll know you now.`;
    return id ? `Got it. I'll know ${first(name)} next time.` : `Got it. I'll know ${first(name)} next time. There's no card for that name in Talaris.`;
  }
}

/** What is asked of the model that looks, of something that happened: a remark, or nothing, which is usual. */
export const REMARK = { type: "object", properties: { sees: { type: "string" }, worth: { type: "boolean" }, remark: { type: "string" } }, required: ["sees", "worth", "remark"] };
export const remarkInstructions = (name, user) => [
  `You are ${name}, a voice assistant in ${user || "the user"}'s room, and you can see it. Something has happened, given below with what the camera shows now. Decide whether to say one thing aloud, unasked.`,
  "sees: what is plainly there or has changed, in one sentence.",
  "worth: true only if a considerate friend in the room would remark on it: someone back after a long while, something that has fallen or been left on, a pet, a new thing in the room, weather at the window, hours at the desk without a break. Otherwise false, which is usual. False when you are unsure what you see, or it is only someone sitting, working or moving about.",
  "remark: with worth, what you say: one short spoken sentence, warm and plain, to them by name or as you. \"\" without.",
  "Never of how anyone looks, their body, clothes, age, health or mood; never what is on a screen or a paper; nothing that would embarrass them; no advice; no question. Never say that you are watching, or speak of a camera or a picture.",
].join("\n");

/** Today's events still to come, of what calendar_events says: { at, title, said }. All-day ones are not at a time. */
export function eventsIn(text, now = new Date()) {
  return String(text).split("\n").map((line) => {
    const m = /^- (\d{1,2}):(\d\d)\s*([AaPp])?\.?[Mm]?\.?[^—]*— (.+?)(?: @ .*?)? \[[^\]]*\](?: \([^)]*\))?$/.exec(line.trim());
    if (!m) return null;
    const hour = m[3] ? (Number(m[1]) % 12) + (/p/i.test(m[3]) ? 12 : 0) : Number(m[1]);
    const at = new Date(now);
    at.setHours(hour, Number(m[2]), 0, 0);
    return { at: at.getTime(), title: m[4].trim(), said: `${hour % 12 || 12}${m[2] === "00" ? (hour === 12 ? " noon" : hour < 12 ? " a.m." : " p.m.") : `:${m[2]}`}` };
  }).filter((event) => event && event.at > now.getTime());
}

/** A word now and then, with nothing to prompt it: company, or a question, to know them better. */
export const CHAT = { type: "object", properties: { say: { type: "string" } }, required: ["say"] };
export const chatInstructions = (name, user, question) => [
  `You are ${name}, a voice assistant who lives with ${user} and is good company. Nobody has spoken for a while, and ${first(user)} is here by themself. Say one thing aloud, unasked.`,
  question
    ? "say: one short, particular question whose answer would help you know them: what they like, how they do something, who someone is to them, what they are looking forward to, what came of something you know of. It must be something not already answered by what you know of them, and easy to answer in a sentence. End with the question mark."
    : "say: one short, light remark: something that follows from what you know they enjoy, or the day or the season. No question.",
  "At most twenty words, plain and spoken, as a friend would put it: no greeting, no list, nothing about being an assistant or about what you remember.",
  "Never of their health, body, money, religion, politics, or anything sad or private in what you know; no advice, no reminder, nothing that sounds like a survey.",
  "Invent nothing about them: no event, person or habit that is not in what you know.",
].join("\n");

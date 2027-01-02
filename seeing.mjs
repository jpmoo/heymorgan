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
    learn({ name, person = "", me = false }, prints) {
      const had = known.find((face) => (me && face.me) || (person && face.person ? face.person === person : slug(face.name) === slug(name) && !(person && face.person)));
      mkdirSync(dir, { recursive: true });
      const file = had?.file ?? `${slug(name) || "someone"}${known.some((face) => face.file === `${slug(name) || "someone"}.face`) ? `-${Date.now()}` : ""}.face`;
      writeSealed(join(dir, file), JSON.stringify({ name: me && had?.person && !person ? had.name : name, person: person || had?.person || "", ...(me || had?.me ? { me: true } : {}), t: had?.t ?? Date.now(), prints: [...(had?.prints ?? []), ...prints].slice(-MOST_PRINTS) }));
      load();
    },
    /** One kept already is the user's. */
    own(face) {
      // One face at most is theirs: said of another by hand, it is that one.
      for (const one of known.filter((f) => f.file === face.file || f.me)) {
        const { file, me, ...kept } = one;
        writeSealed(join(dir, file), JSON.stringify({ ...kept, ...(file === face.file ? { me: true } : {}) }));
      }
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
  'me: the person seen is the user who is speaking: "it\'s me", "that\'s me"; or, asked how they are as well, they say so ("Pretty good, just getting to work").',
  'yes or no: it only agrees, or only says it is not so, with no name in it.',
  'drop: they would rather not say, or do not know: "never mind", "nobody", "don\'t worry about it", "just the plumber", "I don\'t know".',
  'other: it is not an answer to that at all, but something else said to the assistant: "what\'s the weather?", "set a timer".',
  'name is "" unless kind is name.',
].join("\n");

/**
 * What goes on in front of the cameras, and what Morgan says of it.
 *   read(system, user, schema)   the chat model, asked one narrow thing
 *   find(name)                   talaris_find, of people; "" with no Talaris
 *   word(line, asked, heard)     the chat model again: what is to be said, put as a friend would; null to say it as it is
 *   user()                       the user's own name, which may be only their first
 */
export class Seeing {
  constructor({ store = faceStore(), read, find, word = null, user = () => "", now = () => Date.now() }) {
    Object.assign(this, { store, read, find, word, user, now });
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
    return { names: all.filter((p) => p.name).map((p) => p.name), strangers: all.filter((p) => !p.name).length, me: all.some((p) => p.me) };
  }

  /** The user's voice, plainly, where one known face is: with theirs not marked as such yet (kept before it was), and their first name on it, it is. */
  heard(device, voice) {
    const all = [...this.room(device).values()];
    if (!voice?.sure || !this.isUser(voice.name) || all.length !== 1 || !all[0].name || this.store.known.some((face) => face.me) || slug(first(all[0].name)) !== slug(first(this.user()))) return;
    const face = this.store.known.find((f) => (all[0].person ? f.person === all[0].person : f.name === all[0].name));
    if (face) { this.store.own(face); all[0].me = true; }
  }

  /** The user says which face is theirs (Settings), by its file; known of whoever is in view at once. */
  ownFace(id) {
    const face = this.store.known.find((f) => f.file === id);
    if (!face) return false;
    this.store.own(face);
    for (const room of this.rooms.values()) for (const p of room.values()) p.me = Boolean(p.name) && p.name === face.name && p.person === (face.person ?? "");
    return true;
  }

  /** Someone came into view. What it was: { who, away } (seconds since they were last seen, null for never), or { ask: line }, or {} for nothing to say. */
  arrived(device, { id, prints }, { mayAsk = true } = {}) {
    const { face, score } = this.store.whose(prints);
    const known = face && score >= KNOWN;
    this.room(device).set(id, { name: known ? face.name : "", person: known ? face.person : "", me: Boolean(known && face.me), prints, since: this.now() });
    if (known) {
      // In view already, here or by another device: has not been away.
      for (const [name, room] of this.rooms) for (const [other, p] of room) if (p.name === face.name && p.person === face.person && !(name === device && other === id)) return { who: face.name, away: 0, score };
      const last = this.gone.get(face.file);
      return { who: face.name, away: last ? Math.round((this.now() - last) / 1000) : null, score };
    }
    const before = this.asked.some((kept) => prints.reduce((sum, print) => sum + Math.max(...kept.map((k) => dot(print, k))), 0) / prints.length >= KNOWN);
    if (!mayAsk || before || this.wondering || this.now() - this.askedAt < 60_000) return { score };
    this.asked.push(prints);
    this.askedAt = this.now();
    // Nobody known yet: the one in front is most likely the user.
    const mine = this.user();
    // Somewhat like one she knows: asked by that name, and what is learned of it makes them surer next time.
    const guess = face && score > UNLIKE ? face : null;
    const maybeUser = mine && (guess ? guess.me || guess.name === mine : !this.store.known.length && this.room(device).size === 1);
    const line = maybeUser ? `Is that you, ${first(mine)}? I don't think I've seen your face before. How are you?` : guess ? `Is that ${first(guess.name)}?` : "Who is that?";
    this.wondering = { device, prints, stage: maybeUser ? "user" : guess ? "guess" : "who", line, choices: guess && !maybeUser ? [{ name: guess.name, id: guess.person }] : [], base: "", t: this.now() };
    return { ask: line, score };
  }

  /** Asked, and never said: to be asked again. */
  unsaid() {
    if (this.wondering) this.asked = this.asked.filter((prints) => prints !== this.wondering.prints);
    this.wondering = null;
    this.askedAt = 0;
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

  /**
   * What was said, where it may be the answer to who someone is: the line to say back, or null when it is not an answer.
   *   voice: { name, sure, taught }   whose voice it was: `name` null for none that is known, `sure` held to the full
   *   threshold, `taught` false where no voice has been; or { typed: true }, which is the user's own hand
   */
  async answer(device, text, voice = null) {
    const asked = this.wondering?.line ?? "", line = await this.reply(device, text, voice);
    // A choice of names, and a name alone to say yes to, are said as they are.
    if (!line || !this.word || this.wondering?.stage === "which") return line;
    let said = "";
    try { said = String(await this.word(line, asked, text) ?? "").replace(/\s+/g, " ").trim(); } catch { /* as it is, then */ }
    // Put so, it still asks what it asked, and names who it named.
    const names = [...this.store.known.map((f) => first(f.name)), first(this.user())].filter((name) => name && line.includes(name));
    return said && said.length <= 220 && (!line.endsWith("?") || said.endsWith("?")) && names.every((name) => said.includes(name)) ? said : line;
  }

  async reply(device, text, voice) {
    const w = this.wondering;
    if (!w || w.device !== device || this.now() - w.t > 120_000) { this.wondering = null; return null; }
    // Asked for a sentence, to hear whose voice it is: anything said will do.
    if (w.stage === "voice") return /^(never ?mind|forget it|no|no thanks)[.!]*$/i.test(text.trim()) ? this.drop() : this.claimed(w, w.base, voice);
    const trusted = Boolean(voice?.typed || voice?.name);
    // A plain yes or no is taken as it is: a small model once read "No" to "Lorraine Leddy?" as a yes, and that is the wrong face on someone's card.
    const plain = PLAIN_NO.test(text.trim()) ? "no" : PLAIN_YES.test(text.trim()) ? "yes" : "";
    const got = plain ? { kind: plain, name: "" } : await this.read(answerInstructions, `Asked: ${w.line}\n${w.choices.length ? `Offered: ${w.choices.map((c) => c.name).join("; ")}\n` : ""}Said back: ${text}`, ANSWER);
    if (this.wondering !== w) return null;
    let { kind, name } = { kind: got?.kind ?? "other", name: String(got?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80) };
    if (kind === "name" && !slug(name)) kind = "other";
    if (kind === "other") { this.wondering = null; return null; }
    if (kind === "drop") { this.wondering = null; return "Okay."; }
    // "It's me": whoever's voice that is; and where it is nobody's that is known, they are saying they are the user.
    if (kind === "me" && voice?.name && !this.isUser(voice.name)) return this.who(w, voice.name);
    if (kind === "me" || (kind === "yes" && w.stage === "user") || (kind === "name" && this.isUser(name))) return this.claimed(w, this.user() || "You", voice);
    if (kind === "yes") return ["which", "guess"].includes(w.stage) && w.choices.length === 1 ? this.learn(w, w.choices[0]) : this.again(w, w.stage === "which" ? "Which one?" : "Who is it?");
    if (!trusted && kind !== "no") return this.guest(w, kind === "name" ? name : w.choices[0]?.name ?? "");
    if (kind === "no") return ["user", "guess"].includes(w.stage) ? this.again({ ...w, stage: "who", choices: [] }, "Who is it, then?") : w.stage === "which" ? this.again({ ...w, stage: "last", choices: [] }, `What's ${w.base ? `${first(w.base)}'s` : "their"} last name?`) : this.drop();
    // Of those offered, the one named; else a last name for the first already given ("Kim", of Lorraine).
    const offered = namedIn(w.choices.map((c) => `- ${c.name} (person) [${c.id}]`).join("\n"), name);
    if (offered.length === 1) return this.learn(w, offered[0]);
    return this.who(w, w.stage === "last" && w.base && !/\s/.test(name) && slug(name) !== slug(w.base) ? `${first(w.base)} ${name}` : name);
  }

  isUser(name) {
    const own = slug(this.user()), said = slug(name);
    return Boolean(own && said) && (said === own || said === own.split("-")[0]);
  }

  /** Someone says they are the user: a face is the user's only if the voice saying so is too, and plainly. */
  async claimed(w, name, voice) {
    if (voice?.typed || (voice?.sure && this.isUser(voice.name))) return this.mine(w, name);
    if (!voice?.taught) { this.wondering = null; return "I don't know your voice yet, so I can't be sure it's you. Teach it to me in Settings, and then I can learn your face."; }
    const tries = (w.tries ?? 0) + 1;
    if (tries > 2) { this.unsaid(); return "I'm sorry, I can't be sure from your voice. We can try again another time."; }
    return this.again(w, tries === 1 ? "I thought so, but that was too short for me to be sure of your voice. What are you up to?" : "I still can't quite tell. Tell me a little more?", { stage: "voice", base: name, choices: [], tries });
  }

  /** The user's own face: whose voice it is has settled it, so which card of theirs is never asked. */
  async mine(w, name) {
    let cards = [];
    try { cards = namedIn(await this.find(name), name); } catch { /* by the name alone, then */ }
    if (this.wondering !== w) return null;
    return this.learn(w, { ...(cards.length === 1 ? cards[0] : { name, id: "" }), me: true });
  }

  /** Who a voice not known says they are: known by that from now on, and nobody in Talaris spoken of to them, nor anything added to a face known already. */
  async guest(w, name) {
    this.wondering = null;
    if (!name) return "Nice to meet you.";
    if (!this.store.known.some((face) => slug(face.name) === slug(name) || slug(first(face.name)) === slug(name))) {
      let cards = [];
      try { cards = namedIn(await this.find(name), name); } catch { /* no card, then */ }
      this.learn(w, cards.length === 1 && slug(cards[0].name) === slug(name) ? cards[0] : { name, id: "" });
    }
    return `Nice to meet you, ${first(name)}.`;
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
      // Said in full, there is nothing to ask.
      if (slug(cards[0].name) === slug(name)) return this.learn(w, cards[0]);
      return this.again(w, `${cards[0].name}?`, { stage: "which", choices: cards, base: name });
    }
    if (cards.length <= 3) return this.again(w, `${either(cards.map((c) => c.name))}?`, { stage: "which", choices: cards, base: name });
    return this.again(w, `I know of ${cards.length} people called ${first(name)}. What's the last name?`, { stage: "last", choices: [], base: name });
  }

  learn(w, { name, id, me = false }) {
    this.wondering = null;
    this.store.learn({ name, person: id, me }, w.prints);
    for (const person of this.room(w.device).values()) if (person.prints === w.prints) Object.assign(person, { name, person: id, me });
    if (me) return `There you are, ${first(this.user())}. I'll know your face now.`;
    return id ? `Got it. I'll know ${first(name)} next time.` : `Got it. I'll know ${first(name)} next time. There's no card for that name in Talaris.`;
  }
}

/** What she has to say of a face, put as a friend would. */
export const WORD = { type: "object", properties: { say: { type: "string" } }, required: ["say"] };
export const wordInstructions = (name) => [
  `You are ${name}, a voice assistant, in the middle of a few words with someone in the room about whose face you see. You are given what you last said, what they said back, and what you mean to say now. Say it as a warm, easygoing friend would, as a natural reply to what they said.`,
  "Keep its meaning exactly: everything it says or asks, and nothing added but a few words in answer to what they told you, if they told you something. Keep any name in it. If it is a question, end with that question; if not, do not ask one.",
  "One or two short spoken sentences, at most twenty-five words. No thanks for confirming, nothing that sounds like a form, a system or a security check.",
].join("\n");

/** Said to someone known as they come in. */
export function greeting(name, now = new Date(), pick = Math.random()) {
  const hour = now.getHours();
  const day = hour < 5 || hour >= 18 ? "Good evening" : hour < 12 ? "Good morning" : "Good afternoon";
  return `${["Hi", day, "Hello"][Math.floor(pick * 3)]}, ${first(name)}.`;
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

/** A word now and then, with nothing to prompt it: company, or a question, to know them better. */
export const CHAT = { type: "object", properties: { shows: { type: "string" }, say: { type: "string" }, waits: { type: "boolean" } }, required: ["shows", "say", "waits"] };
export const chatInstructions = (name, user, question, seen = false) => [
  `You are ${name}, a voice assistant who lives with ${user} and is good company. Nobody has spoken for a while, and ${first(user)} is here by themself. Say one thing aloud, unasked.`,
  seen
    ? "You are also given what you can see of them and the room now. shows: whatever there, if anything, would give a friend a natural way into a conversation, in a few words; only what you can plainly make out. It may be anything: something worn or held, on the wall or the desk, an animal, a thing being made, what is outside the window. \"\" when it is only an ordinary room, or you are not sure.\n"
      + "When there is something, and you have not spoken of it before, let say start from it, in your own words and whatever way suits it: be curious about the story behind it, or connect it with what you know of them, or, where it suggests something they love that you did not know, ask whether that is so and worth remembering. (Seeing a team's name on a sweatshirt, a friend might wonder if it is their team: that is one example of the kind of thing, not a pattern to follow.) Otherwise, as follows, and nothing of what you see."
    : "shows: \"\".",
  question
    ? "say: one short, particular question whose answer would help you know them: what they like, how they do something, who someone is to them, what they are looking forward to, what came of something you know of. It must be something not already answered by what you know of them, and easy to answer in a sentence. End with the question mark."
    : "say: one short, light thing, whatever would please them most. What you know they enjoy is there to be used, and not only spoken of: with someone who likes a kind of joke, story, puzzle or fact, give them one. Or a remark on the weather now or on its way, the day or the season.",
  "waits: true when you expect something back from them: a question, or a game or joke that needs their part (then say only your first part, and stop). Otherwise false.",
  "At most twenty-five words, plain and spoken, as a friend would put it: no greeting, no list, nothing about being an assistant or about what you remember.",
  "Never of their looks, health, body, money, what is on a screen or a paper, religion, politics, or anything sad or private in what you know; no advice, no reminder, nothing that sounds like a survey.",
  "Invent nothing about them: no event, person or habit that is not in what you know. Of the weather, only what you are given says; with none given, nothing. You have no news: no game, score, season or event of the world is yours to mention as having happened or coming.",
].join("\n");

/** To someone whose voice is not known: good company, and nothing of the user's, none of which it is given. */
export const guestInstructions = (name, user, seen) => [
  `You are ${name}, a voice assistant in ${user ? `${user}'s` : "someone's"} home. You are speaking aloud with someone whose voice you do not know${seen ? `; the person in front of you looks like ${seen}` : ""}. Be warm, brief and plain: one to three short sentences, no lists or markup.`,
  "You may chat, and answer general questions from what you know: facts, explanations, ideas, words, cooking, a joke. If you are not sure of something, say so. You cannot look things up, set timers or do anything for them in this conversation.",
  `Anything of ${first(user) || "your user"}'s is private: calendar, tasks, messages, files, notes, where they are, who they know, what they have said or like. You have none of it here. Asked for any of that, or to do something, say kindly that you don't recognize the voice, so that is only for ${first(user) || "them"}. Do not guess or make any up.`,
  `If they say they are ${first(user) || "your user"}: say you don't recognize their voice from that, and ask them to say it again in a full sentence. Never take their word for it.`,
  "Do not bring up voices or privacy unless it matters to what they asked.",
].join("\n");

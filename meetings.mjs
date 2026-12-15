// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// The meetings the user has had, as a client reviewed and approved them (protocol 1.25, `meeting`'s `keep`): each its
// when, title, who was there and what it came to, embedded, so that a turn about one brings it back unasked, as an
// earlier conversation is. Kept by the client's id: kept again (a meeting gone on with after a break), it is replaced;
// dropped, it is gone. Sealed, one line each, written whole on every change — there are few, and each is short.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seal, unseal } from "./lib.mjs";

const words = (text) => new Set(text.toLowerCase().match(/[a-z0-9']{4,}/g) ?? []);
/** The most of a meeting kept, and shown: its summary and the rest are what was approved, cut here if long. */
const MOST = 6000;

export class Meetings {
  /** `embed(text)`: a unit vector, by the model server memory uses (history.mjs's). */
  constructor({ dir, embed, model }) {
    this.file = join(dir, "meetings.sealed");
    this.embed = embed;
    this.model = model;
    mkdirSync(dir, { recursive: true });
    this.list = existsSync(this.file) ? readFileSync(this.file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(unseal(line))) : [];
    for (const m of this.list) {
      // Another model's vectors cannot be compared with this one's: made again (reindex).
      m.v = m.vector && m.m === model ? new Float32Array(new Uint8Array(Buffer.from(m.vector, "base64")).buffer) : null;
    }
  }

  save() {
    const lines = this.list.map(({ v, ...m }) => seal(JSON.stringify({ ...m, ...(v ? { vector: Buffer.from(v.buffer).toString("base64"), m: this.model } : { vector: undefined }) })));
    writeFileSync(`${this.file}.new`, lines.join("\n") + (lines.length ? "\n" : ""), { mode: 0o600 });
    renameSync(`${this.file}.new`, this.file);
  }

  /** One kept, or kept again in place of what it was. On disk before it is embedded: a failed embedding is tried later. */
  async keep({ id, at, title, people, text }) {
    const m = { id: String(id).slice(0, 80), at: Number(at) || Date.now(), title: String(title ?? "").trim().slice(0, 200) || "Meeting",
      people: (Array.isArray(people) ? people : []).map((p) => String(p).trim().slice(0, 80)).filter(Boolean).slice(0, 40), text: String(text ?? "").trim().slice(0, MOST), v: null };
    this.list = [...this.list.filter((x) => x.id !== m.id), m];
    this.save();
    try { await this.index(m); } catch (error) { console.error(`meetings: ${error.message}`); }
    return m;
  }

  drop(id) {
    const before = this.list.length;
    this.list = this.list.filter((x) => x.id !== String(id));
    if (this.list.length !== before) this.save();
    return before - this.list.length;
  }

  async index(m) {
    const v = await this.embed(`search_document: ${m.title}\n${m.people.join(", ")}\n${m.text}`);
    // Dropped, or kept again, while it was being embedded.
    if (!this.list.includes(m)) return;
    m.v = v;
    this.save();
  }

  /** Whatever has no vector: an embedding that failed, or all after a change of model. */
  async reindex() {
    for (const m of this.list.filter((x) => !x.v)) {
      try { await this.index(m); } catch (error) { console.error(`meetings: ${error.message}`); return; }
    }
  }

  /** The meetings nearest in meaning to what was said, with a little for words shared (names, above all). */
  async search(query, { limit = 2 } = {}) {
    if (!this.list.length || !String(query ?? "").trim()) return [];
    let vector = null;
    try { vector = await this.embed(`search_query: ${query}`); } catch (error) { console.error(`meetings: ${error.message}`); }
    const wanted = words(query);
    return this.list.map((m) => {
      let meaning = 0;
      if (vector && m.v) for (let i = 0; i < vector.length; i++) meaning += vector[i] * m.v[i];
      const have = words(`${m.title} ${m.people.join(" ")} ${m.text}`);
      let shared = 0;
      for (const w of wanted) if (have.has(w)) shared++;
      const wording = wanted.size ? shared / wanted.size : 0;
      return { meeting: m, score: vector && m.v ? meaning + 0.15 * wording : 0.75 * wording };
    }).sort((a, b) => b.score - a.score).slice(0, limit);
  }
}

/** A meeting as the model is shown it: when, what, who, and what it came to. */
export function describeMeeting({ meeting: m }, limit = 1500) {
  const when = new Date(m.at).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const text = m.text.length > limit ? `${m.text.slice(0, limit)}…` : m.text;
  return `[${when}] ${m.title}${m.people.length ? ` (with ${m.people.join(", ")})` : ""}:\n${text}`;
}

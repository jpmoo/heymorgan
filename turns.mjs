// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// Who is speaking, cut where it changes: a stretch of sound in which several people spoke, one after another with no
// pause between, as one piece for each turn. By voiceprint alone: at each half second, the two seconds before are set
// beside the two after; where they are least alike, the speaker changed, and the cut is made at the quietest moment
// near it. Two pieces alike after all are joined again.
//
//   turnsOf(pcm, embed) -> [{ from, to }], in bytes of the 16 kHz 16-bit mono sound given
//
// Measured on made-up meetings of Kokoro's voices in a room (2 to 11 people): speech put with the right person went
// from 72–85% by whole stretches to 95–99% by turns (grouped as Talaris's core does), and in a very echoing room with
// 11, from 48% to 70%.

const RATE = 16000;
const SIDE = 2 * RATE;          // how much is heard on each side of a moment
const STEP = RATE / 2;
const APART = 0.45;             // less alike than this, a change of speaker
const ALIKE = 0.52;             // pieces this alike, one speaker after all
const LEAST = RATE;             // a piece is no shorter than this
const WORTH = 2.4 * RATE;       // shorter than this in all, not looked into
const AT_ONCE = 4;

const cos = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

export async function turnsOf(pcm, embed) {
  const n = Math.floor(pcm.length / 2);
  const whole = [{ from: 0, to: n * 2 }];
  if (n < WORTH) return whole;
  const made = new Map();
  // Too short for a print (the voice model wants some frames of it): like nothing, and joined to a neighbor below.
  const print = (a, b) => {
    if (b - a < RATE / 2) return Promise.resolve([]);
    const key = `${a}:${b}`;
    if (!made.has(key)) made.set(key, embed(pcm.subarray(a * 2, b * 2)));
    return made.get(key);
  };
  const moments = [];
  for (let c = RATE; c <= n - RATE; c += STEP) moments.push({ c, like: 1 });
  let next = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < moments.length) {
      const m = moments[next++];
      const [before, after] = await Promise.all([print(Math.max(0, m.c - SIDE), m.c), print(m.c, Math.min(n, m.c + SIDE))]);
      m.like = cos(before, after);
    }
  }));
  // The quietest fiftieth of a second (with its neighbors) within half a second of a moment.
  const frame = RATE / 50;
  const loud = [];
  for (let i = 0; i + frame <= n; i += frame) {
    let s = 0;
    for (let k = 0; k < frame; k++) { const x = pcm.readInt16LE((i + k) * 2); s += x * x; }
    loud.push(Math.sqrt(s / frame));
  }
  const quietest = (c) => {
    let best = c, least = Infinity;
    for (let f = Math.max(1, Math.floor((c - RATE / 2) / frame)); f <= Math.min(loud.length - 2, (c + RATE / 2) / frame); f++) {
      const level = loud[f - 1] + loud[f] + loud[f + 1];
      if (level < least) { least = level; best = f * frame + frame / 2; }
    }
    return best;
  };
  const cuts = [];
  for (const m of [...moments].sort((a, b) => a.like - b.like)) {
    if (m.like >= APART) break;
    if (cuts.every((c) => Math.abs(c - m.c) >= LEAST)) cuts.push(m.c);
  }
  const at = [0, ...cuts.map(quietest).sort((a, b) => a - b), n].filter((c, i, all) => !i || c > all[i - 1]);
  const pieces = at.slice(1).map((to, i) => [at[i], to]);
  // Joined again: one too short to be anyone's, to the neighbor most like it; and two alike, the likeliest first.
  while (pieces.length > 1) {
    const like = await Promise.all(pieces.slice(1).map((p, i) => Promise.all([print(...pieces[i]), print(...p)]).then(([a, b]) => cos(a, b))));
    const short = pieces.findIndex(([a, b]) => b - a < LEAST * 0.7);
    let join = like.indexOf(Math.max(...like));
    if (short >= 0) join = short === 0 ? 0 : short === pieces.length - 1 ? short - 1 : like[short - 1] >= like[short] ? short - 1 : short;
    else if (like[join] < ALIKE) break;
    pieces.splice(join, 2, [pieces[join][0], pieces[join + 1][1]]);
  }
  return pieces.map(([a, b]) => ({ from: a * 2, to: b * 2 }));
}
